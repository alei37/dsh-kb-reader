/**
 * scripts/test-ai.mjs — lib/ai.js 的独立单测。
 *
 * 两条主线：
 * 1. 截断 JSON 的修复（含 `\"` 转义引号）—— 这个 bug 会让带读卡片静默变空；
 * 2. createAi() 的完整生命周期 —— 初始化 / 可用性 / 模型标签 / 翻译 / 带读 /
 *    限流与超时映射 / 无默认模型降级。全部用 mock llm.stream，不联网、不依赖 DSH。
 */
import assert from 'node:assert/strict';

import {
  AiError,
  EFFORTS,
  MAX_TEXT,
  TEMPERATURE,
  TIMEOUT_MS,
  closeBrackets,
  createAi,
  resolve,
  tryParseJson,
} from '../lib/ai.js';

// ── 1. closeBrackets：转义引号 ─────────────────────────────────────────────
// 曾经的 bug：源码里写成 `ch === '\\\\'`，比较的是两个反斜杠的字符串，
// 永远不成立，于是 `\"` 被当成「字符串结束」，截断 JSON 再也补不回来。
{
  const raw = '{"s":"a \\"b';
  const fixed = closeBrackets(raw);
  assert.equal(fixed, '{"s":"a \\"b"}', 'escaped quote must keep the string open');
  assert.deepEqual(JSON.parse(fixed), { s: 'a "b' });

  const double = tryParseJson('{"quote":"He said \\"hello\\"","note":"cut');
  assert.ok(double, 'truncated JSON with escaped quotes must be salvaged');
  assert.equal(double.quote, 'He said "hello"');
  assert.equal(double.note, 'cut');
}

// 未转义的引号仍然要正常收尾；不能因为修 bug 把正常 JSON 改坏。
{
  assert.deepEqual(tryParseJson('{"a":1}'), { a: 1 });
  assert.deepEqual(tryParseJson('```json\n{"a":[1,2]}\n```'), { a: [1, 2] });
  const cut = tryParseJson('{"a":"x","b":["y"');
  assert.deepEqual(cut, { a: 'x', b: ['y'] });
  // 非对象/纯文本不硬补。
  assert.equal(tryParseJson('抱歉，我无法完成'), null);
}

// ── 2. 基础常量、错误类型与 resolve 兼容层 ─────────────────────────────────
assert.equal(TIMEOUT_MS, 60_000);
assert.equal(TEMPERATURE, 0.2);
assert.deepEqual(EFFORTS, ['low', 'medium', 'high']);
assert.equal(MAX_TEXT, 8000);

{
  const cause = new Error('root');
  const error = new AiError('AI_TIMEOUT', '超时了', cause);
  assert.ok(error instanceof Error);
  assert.equal(error.name, 'AiError');
  assert.equal(error.code, 'AI_TIMEOUT');
  assert.equal(error.message, '超时了');
  assert.equal(error.cause, cause);
  assert.equal(new AiError('AI_X', 'msg').cause, undefined);
}

{
  assert.equal(resolve({ stream() {} }).stream instanceof Function, true);
  const service = { stream() {} };
  assert.equal(resolve(() => service), service, 'zero-arg getter should be called');
  assert.equal(resolve(() => { throw new Error('boom'); }), null, 'throwing getter must degrade');
  assert.equal(resolve(null), null);
}

// ── 3. mock llm / agentDefaultModel ────────────────────────────────────────
function chunks(text, finish = { type: 'finish', reason: 'stop' }) {
  return [{ type: 'text-delta', text }, finish];
}

function makeLlm(script, { resolveModelInfo } = {}) {
  const calls = [];
  return {
    calls,
    async *stream(options) {
      calls.push(options);
      const next = typeof script === 'function' ? script(options) : script;
      if (next instanceof Error) throw next;
      yield* next;
    },
    ...(resolveModelInfo ? { resolveModelInfo } : {}),
  };
}

const MODEL = { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) };

// 初始化 + 可用性 + 模型标签：对象形态。
{
  const llm = makeLlm(chunks('你好，世界'));
  const ai = createAi({ llm, agentDefaultModel: MODEL });
  assert.equal(ai.available(), true);
  assert.equal(ai.modelLabel(), 'deepseek/deepseek-chat');
  assert.equal(typeof ai.AiError, 'function');
  assert.equal(ai.AiError, AiError);
}

// 初始化：无参 getter 形态（DSH 注入的 service 可能包成函数）。
{
  const llm = makeLlm(chunks('ok'));
  const ai = createAi({ llm: () => llm, agentDefaultModel: () => MODEL });
  assert.equal(ai.available(), true);
  assert.equal(await ai.translate('hello'), 'ok');
}

// ── 4. translate() ─────────────────────────────────────────────────────────
{
  const llm = makeLlm(chunks('你好，世界'));
  const ai = createAi({ llm, agentDefaultModel: MODEL });

  assert.equal(await ai.translate('   '), '', 'blank input should not call the model');
  assert.equal(llm.calls.length, 0);

  const translation = await ai.translate('Hello world', 'en');
  assert.equal(translation, '你好，世界');
  assert.equal(llm.calls.length, 1);

  const options = llm.calls[0];
  assert.equal(options.provider, 'deepseek');
  assert.equal(options.model, 'deepseek-chat');
  assert.equal(options.temperature, TEMPERATURE);
  assert.equal(options.maxTokens, 2048);
  assert.equal(options.reasoningEffort, 'low', 'no declared effort -> low first');
  assert.match(options.messages[0].id, /^[0-9a-f-]{36}$/i, 'message id must be a randomUUID');
  assert.equal(options.messages[0].content[0].text.includes('Hello world'), true);
  assert.equal(options.messages[0].content[0].text.includes('English'), true, 'to=en maps to English instruction');
}

// 模型声明的 reasoning effort 优先；不在 EFFORTS 里的值不往上送。
{
  const llm = makeLlm(chunks('translated'), {
    resolveModelInfo: async () => ({ reasoning: { efforts: [{ id: 'high' }, { id: 'turbo' }] } }),
  });
  const ai = createAi({ llm, agentDefaultModel: MODEL });
  assert.equal(await ai.translate('x'), 'translated');
  assert.equal(llm.calls[0].reasoningEffort, 'high');
}

// ── 5. guide() ─────────────────────────────────────────────────────────────
{
  const card = { what: '讲什么', method: '方法', findings: '结论', limits: '局限' };
  const llm = makeLlm(chunks(JSON.stringify(card)));
  const ai = createAi({ llm, agentDefaultModel: MODEL });
  const result = await ai.guide({
    title: 'A Paper',
    summary: 'A summary',
    pages: [{ page: 1, text: 'page one text' }],
    related: ['other-paper'],
  });
  assert.deepEqual(result, card);
  const prompt = llm.calls[0].messages[0].content[0].text;
  assert.ok(prompt.includes('A Paper'));
  assert.ok(prompt.includes('page one text'));
  assert.equal(llm.calls[0].maxTokens, 1536);
}

// 模型输出纯文本（非 JSON）也要降级成单段，而不是抛错。
{
  const llm = makeLlm(chunks('这段材料主要讨论剪切波分裂。'));
  const ai = createAi({ llm, agentDefaultModel: MODEL });
  const result = await ai.guide({ title: 'T', summary: '', pages: [], related: [] });
  assert.equal(result.what, '这段材料主要讨论剪切波分裂。');
  assert.equal(result.method, '');
}

// 模型返回空字符串：整条链路判坏响应，而不是给用户空卡片。
{
  const llm = makeLlm(chunks(''));
  const ai = createAi({ llm, agentDefaultModel: MODEL });
  await assert.rejects(ai.guide({ title: 'T', summary: '', pages: [], related: [] }),
    (error) => error instanceof AiError && error.code === 'AI_BAD_RESPONSE');
}

// ── 6. 错误映射：限流 / 超时 ────────────────────────────────────────────────
{
  const rate = new Error('429 Too Many Requests');
  rate.code = 'RATE_LIMIT';
  const ai = createAi({ llm: makeLlm(rate), agentDefaultModel: MODEL });
  await assert.rejects(ai.translate('x'),
    (error) => error instanceof AiError && error.code === 'AI_RATE_LIMITED');
}

{
  const timeout = new Error('The operation was aborted');
  timeout.name = 'AbortError';
  const ai = createAi({ llm: makeLlm(timeout), agentDefaultModel: MODEL });
  await assert.rejects(ai.translate('x'),
    (error) => error instanceof AiError && error.code === 'AI_TIMEOUT');
}

// 普通失败（非参数错误）映射成 AI_FAILED。
{
  const ai = createAi({ llm: makeLlm(new Error('socket hang up')), agentDefaultModel: MODEL });
  await assert.rejects(ai.translate('x'),
    (error) => error instanceof AiError && error.code === 'AI_FAILED');
}

// ── 7. 无默认模型 / 无 llm：降级而不是崩 ───────────────────────────────────
{
  for (const agentDefaultModel of [
    undefined,
    { currentSelection: () => null },
    { currentSelection: () => ({ provider: '', model: 'x' }) },
    { currentSelection: () => { throw new Error('not ready'); } },
  ]) {
    const ai = createAi({ llm: makeLlm(chunks('x')), agentDefaultModel });
    assert.equal(ai.available(), false, 'no selection -> unavailable');
    assert.equal(ai.modelLabel(), '');
    await assert.rejects(ai.translate('x'),
      (error) => error instanceof AiError && error.code === 'AI_UNAVAILABLE');
    await assert.rejects(ai.guide({ title: 'T', summary: '', pages: [], related: [] }),
      (error) => error instanceof AiError && error.code === 'AI_UNAVAILABLE');
  }

  const ai = createAi({ agentDefaultModel: MODEL });
  assert.equal(ai.available(), false, 'no llm -> unavailable');
  await assert.rejects(ai.translate('x'),
    (error) => error instanceof AiError && error.code === 'AI_UNAVAILABLE');
}

console.log('ai tests passed');

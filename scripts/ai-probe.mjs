/**
 * scripts/ai-probe.mjs — 用真实模型跑一次「带读」与「划词翻译」，
 * 确认剩下的两条 prompt 在真实笔记上产出可用结果。
 *
 * 默认打本地 xps-qwen4（OpenAI 兼容），因为它就在同一台网里、可以随便跑。
 * DSH 内的 workbuddy provider 走的是 Host 里的 llm 服务，脚本里够不到。
 */
import { scanPapers, readPaperDetail } from '../lib/kb.js';
import { createAi } from '../lib/ai.js';

const KB = '/home/ljl/dsh/knowledge_base';
const BASE = process.env.LLM_BASE || 'http://192.168.236.161:8081/v1';
const KEY = process.env.LLM_KEY || 'local-xps';
const MODEL = process.env.LLM_MODEL || 'Qwen4-35B-A3B';

// 最小 llm 替身：把 createAi 期望的 stream() 接口映射到 OpenAI SSE。
async function* streamOpenAi(opts) {
  const messages = [];
  if (opts.system) messages.push({ role: 'system', content: opts.system });
  for (const message of opts.messages) {
    messages.push({ role: message.role, content: message.content.map((c) => c.text).join('') });
  }
  const res = await fetch(BASE + '/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + KEY },
    body: JSON.stringify({
      model: MODEL, messages, temperature: opts.temperature || 0.2,
      max_tokens: opts.maxTokens || 2048, stream: true,
    }),
  });
  if (!res.ok || !res.body) throw new Error('HTTP ' + res.status + ' ' + (await res.text().catch(() => '')));
  let buffer = '';
  for await (const chunk of res.body) {
    buffer += new TextDecoder().decode(chunk, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const payload = line.slice(6).trim();
      if (payload === '[DONE]') { yield { type: 'finish', reason: 'stop' }; return; }
      let json = null;
      try { json = JSON.parse(payload); } catch { continue; }
      const delta = json.choices?.[0]?.delta?.content;
      if (typeof delta === 'string' && delta) yield { type: 'text-delta', text: delta };
    }
  }
  yield { type: 'finish', reason: 'stop' };
}

const ai = createAi({
  llm: { stream: streamOpenAi },
  agentDefaultModel: { currentSelection: () => ({ provider: 'xps-qwen4', model: MODEL }) },
});
console.error('available:', ai.available(), ai.modelLabel());

const id = '2021-wang-tengchong-near-source-s-splitting';
const paper = scanPapers(KB).papers.find((item) => item.id === id);
if (!paper) throw new Error('paper not found: ' + id);
console.error('picked:', paper.id);

const detail = readPaperDetail(KB, paper.id, paper);
const pages = (detail.pages || []).slice(0, 3);

// 1) 带读卡片：真实笔记 + 前几页正文
{
  const started = Date.now();
  try {
    const result = await ai.guide({
      title: paper.title,
      summary: paper.summary,
      pages,
      related: paper.related || [],
    });
    console.log('=== guide (' + (Date.now() - started) + 'ms) ===');
    console.log(JSON.stringify(result, null, 2).slice(0, 2000));
  } catch (error) {
    console.log('=== guide FAILED (' + (Date.now() - started) + 'ms) ===');
    console.log(error.code || error.name, error.message);
  }
  console.log();
}

// 2) 划词翻译：拿首页第一段当样本
{
  const sample = String((pages[0] && pages[0].text) || '').slice(0, 400).trim();
  const started = Date.now();
  try {
    const result = await ai.translate(sample, 'zh-CN');
    console.log('=== translate (' + (Date.now() - started) + 'ms) ===');
    console.log(String(result || '').slice(0, 1200));
  } catch (error) {
    console.log('=== translate FAILED (' + (Date.now() - started) + 'ms) ===');
    console.log(error.code || error.name, error.message);
  }
  console.log();
}

/**
 * scripts/test-find.mjs — 单篇全文检索（lib/find.js）的独立测试。
 *
 * 单独成文件而不是塞进 test-host.mjs：这条链路要单独跑，
 * 而且检索语义（整词 / 子串 / AND / NFKC）是最容易被后来人改坏的部分，
 * 必须有一组断言钉住。
 */
import assert from 'node:assert/strict';

import { findInPaper } from '../lib/find.js';

// —— 中文子串命中 ——
// 中文查询绝大多数是词组（「各向异性」），子串命中才符合直觉。
const cnPages = [
  { page: 1, text: '本文讨论腾冲地区的各向异性特征，裂隙成因假设。' },
  { page: 2, text: '快波方向主要集中于 NE30°~55°，各向异性在各向异性介质中体现。' },
];
const cn = findInPaper(cnPages, '各向异性');
assert.equal(cn.total, 2, '两页都该命中');
assert.deepEqual(cn.hits.map((h) => h.page), [1, 2], '命中按页码升序');
assert.equal(cn.hits[0].count, 1, '第 1 页出现 1 次');
assert.equal(cn.hits[1].count, 2, '第 2 页出现 2 次');
assert.ok(cn.hits[0].snippet.includes('各向异性'), '片段里要含命中词');

// —— 非 ASCII 词按子串，不要求整词边界 ——
// 中文紧挨数字/英文字母时也必须命中；只有 ASCII 词才走整词。
const mixedPages = [
  { page: 1, text: '3各向异性介质' },
  { page: 2, text: '关于各向异性的研究' },
];
const mixed = findInPaper(mixedPages, '各向异性');
assert.equal(mixed.total, 2, 'CJK terms must match as substrings even next to ASCII letters/digits');

// —— 英文整词命中 ——
// shear 不该命中 shearwave：否则英文检索会被词根噪声淹没。
const shearPages = [
  { page: 1, text: 'We observed shearwave arrivals and shear wave splitting in the crust.' },
];
const shear = findInPaper(shearPages, 'shear');
assert.equal(shear.total, 1);
assert.equal(shear.hits[0].count, 1, 'shearwave 不算整词命中，只有独立的 shear 算');

// —— 整词找不到时退回子串 ——
// 整篇一个整词命中都没有（PDF 把词拆开了、或词形变化）才放宽，
// 否则用户会得到一个空结果。
const onlyRoot = findInPaper([{ page: 1, text: 'The shearwave coda is strong.' }], 'shear');
assert.equal(onlyRoot.total, 1, '没有整词命中时应退回子串');
assert.equal(onlyRoot.hits[0].count, 1);

// —— 多词 AND ——
// 整页必须同时出现才算命中：判断的是「这一页有没有在讲这件事」。
const andPages = [
  { page: 1, text: 'Shear wave splitting is observed here.' },
  { page: 2, text: 'Shear wave arrivals are strong but the fast direction is unknown.' },
  { page: 3, text: 'Nothing relevant on this page.' },
];
const and = findInPaper(andPages, 'shear wave splitting');
assert.equal(and.total, 1, '只有第 1 页同时含三个词');
assert.equal(and.hits[0].page, 1);

// —— 无命中 ——
const none = findInPaper(cnPages, '海底扩张');
assert.equal(none.total, 0);
assert.deepEqual(none.hits, []);

// —— 空查询不抛错 ——
// UI 里用户刚点开搜索框还没打字，这是最常见的路径。
for (const empty of ['', '   ', '\n\t ']) {
  const result = findInPaper(cnPages, empty);
  assert.equal(result.total, 0, '空查询没有命中');
  assert.deepEqual(result.hits, []);
}
assert.deepEqual(findInPaper(cnPages, ''), { query: '', total: 0, hits: [] }, '空查询原样回显');

// —— limit 截断 hits，total 仍是全量命中页数 ——
const many = [
  { page: 1, text: '各向异性' },
  { page: 2, text: '各向异性' },
  { page: 3, text: '各向异性' },
  { page: 4, text: '各向异性' },
];
const limited = findInPaper(many, '各向异性', { limit: 2 });
assert.equal(limited.hits.length, 2, 'hits 被 limit 截断');
assert.equal(limited.total, 4, 'total 仍是全量命中页数');
assert.deepEqual(limited.hits.map((h) => h.page), [1, 2]);

// —— snippet 带上下文与截断标记 ——
const padding = 'x'.repeat(200);
const long = [{ page: 1, text: padding + ' 快波方向 ' + padding }];
const snip = findInPaper(long, '快波方向');
assert.equal(snip.total, 1);
assert.ok(snip.hits[0].snippet.includes('快波方向'), '片段含命中词');
assert.ok(snip.hits[0].snippet.startsWith('…'), '左侧被截断要有省略号');
assert.ok(snip.hits[0].snippet.endsWith('…'), '右侧被截断要有省略号');
assert.ok(snip.hits[0].snippet.length < 200, '片段只留命中前后有限长度');

// 命中在开头时左边不该有多余省略号。
const atStart = findInPaper([{ page: 1, text: '快波方向是本文的核心结论。' }], '快波方向');
assert.ok(atStart.hits[0].snippet.startsWith('快波方向'), '片段从头开始');
assert.ok(!atStart.hits[0].snippet.startsWith('…'), '开头没有截断就不该有省略号');

// —— NFKC 归一化 ——
// 全角半角不影响命中：中文库里全角标点/字母很常见，
// 用户复制来的查询也是全角的。
const fullWidth = findInPaper([{ page: 1, text: 'Ｓhear wave splitting is observed.' }], 'shear');
assert.equal(fullWidth.total, 1, '正文里的全角 S 要能匹配半角查询');
const fullWidthQuery = findInPaper([{ page: 1, text: 'Shear wave splitting is observed.' }], 'ｓhear');
assert.equal(fullWidthQuery.total, 1, '全角查询要能匹配半角正文');
const fullWidthCn = findInPaper([{ page: 1, text: '各向异性（裂隙）' }], '各向异性');
assert.equal(fullWidthCn.total, 1);

// —— 片段里的原文不转义 ——
// 原文里的 < > & 应当原样出现：转义是渲染那一侧的事。
const raw = findInPaper([{ page: 1, text: 'a < b && c > d 各向异性' }], '各向异性');
assert.ok(raw.hits[0].snippet.includes('< b && c > d'), '片段里的原文不能被转义');

// —— 边界输入不炸 ——
assert.equal(findInPaper([], '各向异性').total, 0);
assert.equal(findInPaper(null, '各向异性').total, 0);
assert.equal(findInPaper(undefined, '各向异性').total, 0);
assert.equal(findInPaper(cnPages, undefined).total, 0);
assert.equal(findInPaper(cnPages, null).total, 0);
assert.equal(findInPaper([{ page: 1, text: '' }], '各向异性').total, 0);

// —— 硬换行劈开的词组也要能匹配 ——
// PDF 抽取的正文常在词组中间换行，压平空白后才能命中。
const wrapped = findInPaper([{ page: 1, text: 'Shear wave\nsplitting is observed.' }], 'shear wave splitting');
assert.equal(wrapped.total, 1, '跨行的词组也算命中');

console.log('find tests passed');

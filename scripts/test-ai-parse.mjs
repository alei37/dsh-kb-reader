import { tryParseJson } from '../lib/ai.js';
import assert from 'node:assert/strict';

// 真实模型撞上 maxTokens 时，JSON 会停在半路。这些样本就是从探针里抓的。
// 救不回来就等于「带读卡片永远是空的」——所以这段必须有断言。
const truncated = [
  '{"a":[1,2,3],"b":"x","c":["p","q',
  '{"section":"标题","gaps":["第一","第二","第三',
  '{"claims":[{"claim":"甲","evidence":["x"],"cite":"p1"},{"claim":"乙","eviden',
];
for (const raw of truncated) {
  const parsed = tryParseJson(raw);
  assert.ok(parsed, 'truncated JSON must be salvaged: ' + raw);
}

// 救回来的内容要保留已经完整的部分，不能是空对象。
const saved = tryParseJson('{"section":"标题","questions":["问题一","问题二"]}');
assert.equal(saved.section, '标题');
assert.equal(saved.questions.length, 2);

const cut = tryParseJson('{"section":"标题","questions":["问题一","问题二","问题三');
assert.equal(cut.section, '标题');
assert.ok(Array.isArray(cut.questions), 'partial array preserved');

// 正常 JSON 与围栏形式不能被改坏。
assert.equal(tryParseJson('{"a":1}').a, 1);
assert.equal(tryParseJson('```json\n{"a":1}\n```').a, 1);

// 非对象/纯文本必须返回 null，不能瞎补出一个对象。
assert.equal(tryParseJson('抱歉，我无法完成'), null);
assert.equal(tryParseJson('[1,2,3]'), null);
assert.equal(tryParseJson(''), null);
assert.equal(tryParseJson(null), null);

// 括号不匹配时退回「截到最后一个完整元素」：这是有意的取舍。
// 截断的流和真正损坏的 JSON 在字节层面无法区分，而截断远更常见
// （模型撞 maxTokens），所以宁可保住前半段也不整体判失败。
// 代价是末尾那个不完整的元素会被丢掉 —— 这里 2 就没了。
const mismatched = tryParseJson('{"a": [1, 2}');
assert.deepEqual(mismatched, { a: [1] });

console.log('ai parse tests passed');
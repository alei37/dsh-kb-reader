/**
 * lib/find.js — 单篇论文内的全文检索（Host 端）。
 *
 * 为什么要有它：页内查找只翻「当前这一页」，而文献检索的心智模型是
 * 「搜整篇 → 命中按页列出来 → 点一下跳过去」（Zotero、PDF 阅读器都这样）。
 * 客户端手里只有当前页的词框，整篇文本只在 Host 的 _raw/text/ 里，
 * 所以这条链路只能放在 Host。
 *
 * 匹配语义的取舍（都是被真实库逼出来的）：
 * - 中文查询绝大多数是词组（「快波方向」「各向异性」），子串匹配最直觉；
 *   英文若也走子串，shear 会命中 shearwave，检索结果会被噪声淹没，
 *   所以 ASCII 词按整词匹配。
 * - 整词在整篇里一个都匹配不上时（多半是 PDF 把词拆开了，如 OCR 的
 *   "L AYER"），该词退回子串：宁可给粗一点的结果，也不要给空结果。
 * - 空格分隔的多词按 AND：整页必须同时出现才算命中，判断的是
 *   「这一页有没有在讲这件事」，而不是「这几个词挨着出现过」。
 * - 库里的 _raw/text 大量是 OCR / 双栏 pdftotext 产物：页眉会在页间重复、
 *   一个词组会被硬换行劈开。所以先把空白压成单空格再匹配，否则
 *   "shear wave splitting" 这种查询会因为落在换行处而永远匹配不上。
 */

const SNIPPET_RADIUS = 60;
const ASCII_TERM_RE = /^[\x20-\x7E]+$/;
const WORD_CHAR_RE = /[A-Za-z0-9_]/;

/**
 * 搜整篇论文。
 *
 * @param {Array<{page:number,text:string}>} pages 逐页文本（lib/kb.js 的 parseTextPages 形状）
 * @param {string} query 查询串，空格分隔按 AND
 * @param {{limit?:number}} options limit 截断 hits，total 始终是全量命中页数
 * @returns {{query:string,total:number,hits:Array<{page:number,count:number,snippet:string}>}}
 */
export function findInPaper(pages, query, { limit = 100 } = {}) {
  const queryText = query == null ? '' : String(query);
  const terms = splitTerms(queryText);
  // 空查询不是错误：UI 里用户刚点开搜索框还没打字，这是最常见的路径。
  if (terms.length === 0) return { query: queryText, total: 0, hits: [] };

  const prepared = preparePages(pages);
  if (prepared.length === 0) return { query: queryText, total: 0, hits: [] };

  // 每个词先按严格模式找：ASCII 词整词、其它子串。
  const entries = terms.map((term) => ({
    term,
    whole: isAsciiTerm(term),
    // 只有纯 ASCII 词才按整词找；中文没有词边界，必须按子串。
    positions: matchTerm(prepared, term, isAsciiTerm(term)),
  }));
  // 整篇找不到整词命中的词降级成子串（只放宽这一个词，其余词照旧）。
  for (const entry of entries) {
    if (!entry.whole) continue;
    let found = 0;
    for (const list of entry.positions.values()) found += list.length;
    if (found === 0) entry.positions = matchTerm(prepared, entry.term, false);
  }

  const hits = [];
  // count = 这一页里各查询词命中次数之和（单词查询就是该词的出现次数）。
  // 多词是 AND 语义、词可以散落在页内各处，没有「整条查询出现了几次」
  // 的说法，所以用各词次数之和 —— 渲染侧想显示得更克制可以只显单词查询。
  for (let index = 0; index < prepared.length; index += 1) {
    const page = prepared[index];
    let count = 0;
    let firstAt = Infinity;
    let firstLen = 0;
    let matchedAll = true;
    for (const entry of entries) {
      const positions = entry.positions.get(index);
      if (!positions || positions.length === 0) { matchedAll = false; break; }
      count += positions.length;
      if (positions[0] < firstAt) {
        firstAt = positions[0];
        firstLen = entry.term.length;
      }
    }
    if (!matchedAll) continue;
    hits.push({
      page: page.page,
      count,
      snippet: buildSnippet(page.hay, firstAt, firstLen),
    });
  }
  hits.sort((a, b) => a.page - b.page);

  const max = Number.isFinite(Number(limit)) ? Math.max(0, Math.floor(Number(limit))) : 100;
  return { query: queryText, total: hits.length, hits: hits.slice(0, max) };
}

/** 查询切词：空白分隔即 AND。词本身做 NFKC + 小写，和正文用同一套归一化。 */
function splitTerms(queryText) {
  const terms = [];
  for (const piece of String(queryText).split(/\s+/)) {
    if (!piece) continue;
    const term = lowerWithMap(piece.normalize('NFKC')).text;
    if (term) terms.push(term);
  }
  return terms;
}

/** ASCII 词按整词匹配（shear 不该命中 shearwave）；含非 ASCII 的一律按子串。 */
function isAsciiTerm(term) {
  return ASCII_TERM_RE.test(term) && /[A-Za-z0-9]/.test(term);
}

function preparePages(pages) {
  const list = Array.isArray(pages) ? pages : [];
  const prepared = [];
  for (const entry of list) {
    if (!entry) continue;
    const hay = buildHaystack(entry.text);
    if (!hay.search) continue;
    const number = Number(entry.page);
    prepared.push({ page: Number.isFinite(number) ? number : 0, hay });
  }
  return prepared;
}

/**
 * 把一页正文做成两套：search 是用来匹配的（小写），display 是给人看的
 * （保留大小写）。两者长度不同时用映射表把命中位置换算回 display，
 * 这样片段里的原文大小写不会因为匹配而丢掉。
 */
function buildHaystack(text) {
  const normalized = String(text == null ? '' : text).normalize('NFKC');
  const display = normalized.replace(/\s+/g, ' ').trim();
  const folded = lowerWithMap(display);
  return { display, search: folded.text, start: folded.start, end: folded.end };
}

/**
 * 小写化并保留位置映射。绝大多数字符折叠后长度不变，映射就是恒等的；
 * 只有 U+0130 这类会变长的字符才需要逐码点建映射 —— 否则命中位置会
 * 整体错位，片段就取到了别的地方去。
 */
function lowerWithMap(display) {
  const lower = display.toLowerCase();
  if (lower.length === display.length) {
    const start = new Array(lower.length);
    const end = new Array(lower.length);
    for (let i = 0; i < lower.length; i += 1) {
      start[i] = i;
      end[i] = i + 1;
    }
    return { text: lower, start, end };
  }
  let text = '';
  const start = [];
  const end = [];
  for (let i = 0; i < display.length;) {
    const point = display.codePointAt(i);
    const ch = String.fromCodePoint(point);
    const size = ch.length;
    const folded = ch.toLowerCase();
    for (let k = 0; k < folded.length; k += 1) {
      text += folded[k];
      start.push(i);
      end.push(i + size);
    }
    i += size;
  }
  return { text, start, end };
}

function matchTerm(prepared, needle, whole) {
  const perPage = new Map();
  for (let index = 0; index < prepared.length; index += 1) {
    const hay = prepared[index].hay.search;
    const positions = whole ? findWholeWord(hay, needle) : findSubstring(hay, needle);
    if (positions.length > 0) perPage.set(index, positions);
  }
  return perPage;
}

/** 子串命中（不重叠计数，和 str.count 之类一致）。 */
function findSubstring(haystack, needle) {
  const out = [];
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) break;
    out.push(at);
    from = at + needle.length;
  }
  return out;
}

/**
 * 整词命中：命中位置左右不能紧挨着 ASCII 字母/数字/下划线。
 * 只把 ASCII 当词字符 —— 中文紧挨英文（"S波"）不该被判成半个词。
 */
function findWholeWord(haystack, needle) {
  const out = [];
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) break;
    const leftOk = at === 0 || !WORD_CHAR_RE.test(haystack[at - 1]);
    const rightOk = at + needle.length >= haystack.length
      || !WORD_CHAR_RE.test(haystack[at + needle.length]);
    if (leftOk && rightOk) {
      out.push(at);
      from = at + needle.length;
    } else {
      from = at + 1;
    }
  }
  return out;
}

/**
 * 取命中前后的上下文。原文不转义 —— 这段文本最后是走 JSON 给客户端，
 * 转义应该由渲染那一侧做，Host 提前转义会把原文弄脏。
 */
function buildSnippet(hay, at, length) {
  if (at < 0 || at >= hay.search.length) return '';
  const from = hay.start[at];
  const to = hay.end[Math.min(hay.end.length - 1, at + Math.max(1, length) - 1)];
  let start = Math.max(0, from - SNIPPET_RADIUS);
  let end = Math.min(hay.display.length, to + SNIPPET_RADIUS);
  // 别把代理对劈成两半（emoji / 少见的生僻字）。
  if (start > 0) {
    if (isLowSurrogate(hay.display.charCodeAt(start)) && isHighSurrogate(hay.display.charCodeAt(start - 1))) start -= 1;
  }
  if (end < hay.display.length && end > 0) {
    if (isHighSurrogate(hay.display.charCodeAt(end)) && isLowSurrogate(hay.display.charCodeAt(end - 1))) end += 1;
  }
  const body = hay.display.slice(start, end);
  return (start > 0 ? '…' : '') + body + (end < hay.display.length ? '…' : '');
}

function isHighSurrogate(code) {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code) {
  return code >= 0xdc00 && code <= 0xdfff;
}

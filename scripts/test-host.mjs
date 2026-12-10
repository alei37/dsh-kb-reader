/**
 * Host-side smoke test — Node 原生 assert，无外部依赖，不碰真实库的写操作。
 * 用临时 fixture 验证 kb 解析 / state / routes 信封 + 写回冲突检测。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PAGE_RE, isValidId, parseFrontmatter, parseTextPages, readPaperDetail, scanPapers } from '../lib/kb.js';
import { createState } from '../lib/state.js';
import { registerRoutes, parseWordBBox, parseByteRange, ROUTE_PREFIX } from '../lib/routes.js';
import { registerTools } from '../lib/tools.js';
import { createPaperCache } from '../lib/papers.js';
import { createLruCache } from '../lib/lru.js';
import { apply, NAME, resolveDataDir, resolveKbPath } from '../index.js';
import {
  bibKey, buildMatrix, firstAuthorName, reviewHealth, snowball, toBibtex, toCsv, toMarkdown,
} from '../lib/review.js';
import { createSearchIndex, splitPages, tokenize } from '../lib/search.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kbr-test-'));
const kbPath = path.join(tmp, 'kb');
const dataDir = path.join(tmp, 'data');
const id = '2020-test-paper';

function makeFixture() {
  fs.mkdirSync(path.join(kbPath, 'topic', 'notes'), { recursive: true });
  fs.mkdirSync(path.join(kbPath, '_raw', 'text'), { recursive: true });
  fs.mkdirSync(path.join(kbPath, '_raw', 'figures', id), { recursive: true });
  fs.mkdirSync(path.join(kbPath, 'topic', 'raw'), { recursive: true });
  const note = `---
id: ${id}
title: A Test Paper
authors: [Doe, Jane]
year: 2020
source: ../raw/${id}.pdf
tags: [test, demo]
summary: >-
  A folded summary
  over two lines.
---

# Notes

Some body text.
`;
  fs.writeFileSync(path.join(kbPath, 'topic', 'notes', `${id}.md`), note, 'utf8');
  fs.writeFileSync(path.join(kbPath, '_raw', 'text', `${id}.txt`),
    // 正文里塞两行标题：outline 路由靠它验证「抽得出、页码对得上」
    '=== [page 1] ===\nfirst page text\n1. Introduction\n2. Method\n'
    + '=== [page 2] ===\n3. Results\nsecond page text\n', 'utf8');
  fs.writeFileSync(path.join(kbPath, '_raw', 'figures', id, 'p01.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
  fs.writeFileSync(path.join(kbPath, 'topic', 'raw', `${id}.pdf`), '%PDF-1.4\n%%EOF\n', 'ascii');
  // 旧版页标记（`===== PAGE 3 =====`）：全库检索必须认，否则旧格式文献整篇丢页码。
  fs.writeFileSync(path.join(kbPath, '_raw', 'text', 'legacy-format-paper.txt'),
    '===== PAGE 3 =====\nlegacy uniqueword page three\n', 'utf8');
}

function makeRes() {
  const chunks = [];
  return {
    statusCode: 200,
    headers: {},
    writeHead(status, headers) { this.statusCode = status; Object.assign(this.headers, headers); },
    setHeader(key, value) { this.headers[key] = value; },
    write(chunk) { chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)); return true; },
    end(body) { if (body !== undefined) chunks.push(Buffer.isBuffer(body) ? body : Buffer.from(body)); },
    get raw() { return Buffer.concat(chunks); },
    get body() { return Buffer.concat(chunks).toString('utf8'); },
    get json() { return JSON.parse(this.body); },
  };
}

function makeWebServer() {
  const routes = [];
  return {
    routes,
    register({ kind, path: prefix, handler }) {
      const route = { kind, path: prefix, handler };
      routes.push(route);
      return () => { const i = routes.indexOf(route); if (i >= 0) routes.splice(i, 1); };
    },
  };
}

async function call(router, method, urlPath, body, extraHeaders = {}) {
  const res = makeRes();
  const headers = { host: 'localhost:3080', 'content-type': 'application/json', ...extraHeaders };
  const req = body === undefined ? { method, url: urlPath, headers } : {
    method, url: urlPath, headers,
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body), 'utf8'); },
  };
  await router.handler(req, res);
  return res;
}

async function main() {
  makeFixture();

  // -- kb parser ------------------------------------------------------------
  assert.equal(isValidId(id), true);
  assert.equal(isValidId('../escape'), false);
  const parsed = parseFrontmatter(fs.readFileSync(path.join(kbPath, 'topic', 'notes', `${id}.md`), 'utf8'));
  assert.equal(parsed.fields.id, id);
  assert.deepEqual(parsed.fields.authors, ['Doe', 'Jane']);
  // 真实笔记里 authors 常是 ["Crampin, S."] 这种"引号内含逗号"的流式数组，
  // 按逗号裸切会把它拆成两条残片（曾影响大量条目）。
  const quoted = parseFrontmatter('---\nauthors: ["Crampin, S.", "Hess, H. H."]\n---\n');
  assert.deepEqual(quoted.fields.authors, ['Crampin, S.', 'Hess, H. H.']);
  const bare = parseFrontmatter("---\ntopic: [a, 'b, c', d]\n---\n");
  assert.deepEqual(bare.fields.topic, ['a', 'b, c', 'd']);
  assert.equal(parsed.fields.summary, 'A folded summary over two lines.');
  const pages = parseTextPages('=== [page 1] ===\na\n=== [page 2] ===\nb\n');
  assert.equal(pages.length, 2);
  assert.equal(pages[1].page, 2);
  assert.equal(pages[1].text, 'b');
  // 旧版页标记必须同样认：库里有 34 篇 `===== PAGE N =====`，不认就整篇丢页码。
  assert.equal(PAGE_RE.test('=== [page 7] ==='), true);
  assert.equal(PAGE_RE.test('===== PAGE 7 ====='), true);
  const legacyPages = parseTextPages('===== PAGE 1 =====\nold one\n===== PAGE 4 =====\nold four\n');
  assert.deepEqual(legacyPages.map((page) => page.page), [1, 4]);
  assert.equal(legacyPages[1].text, 'old four');

  // -- state ----------------------------------------------------------------
  const state = createState({ dataDir, logger: console });
  state.markRead(id);
  state.addTranslation(id, 2, { text: 'hi', result: '你好' });
  state.addTranslation(id, 2, { text: 'hi', result: '你好' });
  assert.equal(state.get().translations[id]['2'].length, 1, 'same pinned translation must be idempotent');
  assert.equal(state.get().read.includes(id), true);
  assert.equal(state.get().translations[id]['2'][0].result, '你好');
  state.unmarkRead(id);
  assert.equal(state.get().read.length, 0);
  // 连续 flush 不能留下任何临时文件；临时名必须是唯一的（pid+counter+uuid）。
  for (let i = 0; i < 5; i += 1) state.flush();
  assert.deepEqual(
    fs.readdirSync(dataDir).filter((name) => name.includes('.tmp-')),
    [],
    'state flush must not leave temp files behind',
  );
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8')).read.length, 0);

  // 坏 state.json 必须先备份再降级，否则下一次 flush 会把用户笔记/标注覆盖掉。
  {
    const corruptDir = path.join(tmp, 'corrupt-state');
    fs.mkdirSync(corruptDir, { recursive: true });
    fs.writeFileSync(path.join(corruptDir, 'state.json'), '{"read":[', 'utf8');
    const recovered = createState({ dataDir: corruptDir, logger: null });
    assert.deepEqual(recovered.get().read, []);
    assert.equal(
      fs.readdirSync(corruptDir).some((name) => name.startsWith('state.json.corrupt-')),
      true,
      'corrupt state must leave a backup before being overwritten',
    );
  }

  // 老 state 里的集合环必须被拆开，否则前端树没有根、整枝消失。
  {
    const cycleDir = path.join(tmp, 'cycle-state');
    fs.mkdirSync(cycleDir, { recursive: true });
    fs.writeFileSync(path.join(cycleDir, 'state.json'), JSON.stringify({
      read: [],
      collections: [
        { id: 'a', name: 'A', parentId: 'b' },
        { id: 'b', name: 'B', parentId: 'a' },
      ],
    }), 'utf8');
    const cyclic = createState({ dataDir: cycleDir, logger: null });
    const list = cyclic.listCollections();
    assert.equal(list.length, 2);
    assert.ok(list.some((item) => item.parentId === null), 'cyclic collection tree must be broken into a root');
  }

  // 多进程共享 dataDir：另一个进程改过 state.json 后，本进程 flush 不能静默覆盖。
  {
    const sharedDir = path.join(tmp, 'shared-state');
    const first = createState({ dataDir: sharedDir, logger: null });
    first.markRead(id);
    fs.appendFileSync(path.join(sharedDir, 'state.json'), '\n', 'utf8');
    first.markRead('another-paper');
    assert.equal(
      fs.readdirSync(sharedDir).some((name) => name.startsWith('state.json.conflict-')),
      true,
      'flush must back up a state.json changed by another process before overwriting',
    );
  }

  const lru = createLruCache(2);
  lru.set('a', 1);
  lru.set('b', 2);
  assert.equal(lru.get('a'), 1, 'hit should refresh recency');
  lru.set('c', 3);
  assert.equal(lru.has('b'), false, 'least recently used entry evicted');
  assert.equal(lru.get('a'), 1);
  assert.equal(lru.get('c'), 3);
  assert.equal(lru.size, 2);

  // -- routes ---------------------------------------------------------------
  const webServer = makeWebServer();
  const paperCache = createPaperCache({ kbPath, state, logger: console });
  const searchIndex = createSearchIndex({ kbPath });
  const ai = {
    available: () => false,
    modelLabel: () => null,
    translate: async () => { throw new Error('no ai'); },
    guide: async () => { throw new Error('no ai'); },
  };
  const service = {
    kbPath,
    state,
    ai,
    paperCache,
    searchIndex,
    getPapers: () => paperCache.get(),
    invalidatePapers: () => paperCache.invalidate(),
    updatePaperState: (paperId) => paperCache.updateState(paperId),
  };
  const dispose = registerRoutes({ webServer, service, logger: console });
  assert.equal(webServer.routes.length, 1);
  assert.equal(ROUTE_PREFIX, '/lectero/api', 'route prefix should be /lectero/api');
  assert.equal(webServer.routes[0].path, ROUTE_PREFIX);

  const base = ROUTE_PREFIX;
  // 词层几何：pdfinfo 报的 page 尺寸必须原样透传，写死 612 会算错占位比例。
  const bboxXml = '<page width="485.100000" height="718.080000">'
    + '<word xMin="46.000000" yMin="40.869000" xMax="53.000000" yMax="48.905000">第</word>'
    + '</page>';
  const geom = parseWordBBox(bboxXml, 718.08, 485.1);
  assert.equal(geom.width, 485.1);
  assert.equal(geom.height, 718.08);
  assert.equal(geom.words.length, 1);
  assert.equal(geom.words[0].text, '第');
  assert.equal(parseWordBBox('<page></page>', null, null).width, 612); // 老 PDF 缺 page 属性时兜底
  assert.equal(parseByteRange(undefined, 100), null);
  assert.deepEqual(parseByteRange('bytes=0-4', 100), { start: 0, end: 4, length: 5 });
  assert.deepEqual(parseByteRange('bytes=95-', 100), { start: 95, end: 99, length: 5 });
  assert.deepEqual(parseByteRange('bytes=-10', 100), { start: 90, end: 99, length: 10 });
  assert.deepEqual(parseByteRange('bytes=999-', 100), { unsatisfied: true });
  assert.deepEqual(parseByteRange('bytes=5-2', 100), { unsatisfied: true });
  assert.deepEqual(parseByteRange('items=0-1', 100), { unsatisfied: true });

  let res = await call(webServer.routes[0], 'GET', `${base}/health`);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.data.paperCount, 1);

  res = await call(webServer.routes[0], 'GET', `${base}/papers`);
  assert.equal(res.json.data[0].id, id);

  res = await call(webServer.routes[0], 'GET', `${base}/papers/${id}`);
  assert.equal(res.json.data.pages.length, 2);
  const noteMtime = res.json.data.paper.noteMtime;

  res = await call(webServer.routes[0], 'GET', `${base}/papers/${id}/figure?page=1`);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'image/png');
  assert.equal(res.raw.length, 8, 'figure bytes must be streamed verbatim');
  assert.equal(res.headers['content-length'], 8);

  // PDF：流式 + Range/ETag。fixture 里的“PDF”只要字节正确即可验证头与切片。
  const fixturePdf = fs.readFileSync(path.join(kbPath, 'topic', 'raw', `${id}.pdf`));
  res = await call(webServer.routes[0], 'GET', `${base}/papers/${id}/pdf`);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'application/pdf');
  assert.equal(res.headers['accept-ranges'], 'bytes');
  assert.match(res.headers.etag, /^"[0-9a-f]+-[0-9a-f]+"$/);
  assert.ok(res.raw.equals(fixturePdf), 'full pdf must stream byte-for-byte');
  const pdfEtag = res.headers.etag;

  res = await call(webServer.routes[0], 'GET', `${base}/papers/${id}/pdf`, undefined, { range: 'bytes=0-3' });
  assert.equal(res.statusCode, 206);
  assert.equal(res.headers['content-range'], `bytes 0-3/${fixturePdf.length}`);
  assert.equal(res.headers['content-length'], 4);
  assert.equal(res.raw.toString('latin1'), '%PDF');

  res = await call(webServer.routes[0], 'GET', `${base}/papers/${id}/pdf`, undefined, { range: 'bytes=-4' });
  assert.equal(res.statusCode, 206);
  assert.equal(res.raw.toString('latin1'), fixturePdf.subarray(-4).toString('latin1'));

  res = await call(webServer.routes[0], 'GET', `${base}/papers/${id}/pdf`, undefined, { range: 'bytes=999-' });
  assert.equal(res.statusCode, 416);
  assert.equal(res.headers['content-range'], `bytes */${fixturePdf.length}`);
  assert.equal(res.json.error.code, 'invalid_request');

  res = await call(webServer.routes[0], 'GET', `${base}/papers/${id}/pdf`, undefined, { 'if-none-match': pdfEtag });
  assert.equal(res.statusCode, 304);
  assert.equal(res.raw.length, 0, '304 must not carry a body');

  res = await call(webServer.routes[0], 'GET', `${base}/papers/${id}/words?page=1`);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.data.fallback, true); // fixture PDF 不是真 PDF → 降级

  res = await call(webServer.routes[0], 'GET', `${base}/state`);
  assert.equal(res.json.data.paperMtimes[id], noteMtime);

  // 续读位置：写进去要能读回，非法值要拒掉。
  res = await call(webServer.routes[0], 'POST', `${base}/state`, { op: 'setPage', id, page: 7 });
  assert.equal(res.json.ok, true);
  assert.equal(res.json.data.page, 7);
  res = await call(webServer.routes[0], 'GET', `${base}/state`);
  assert.equal(res.json.data.progress[id].page, 7);

  // scoped /state：客户端只查进度/写回时间戳/单篇译文时不应拖整个 state。
  res = await call(webServer.routes[0], 'GET', `${base}/state?scope=progress`);
  assert.equal(res.json.data.progress[id].page, 7);
  assert.equal(res.json.data.read, undefined, 'scoped progress must not include full state');
  res = await call(webServer.routes[0], 'GET', `${base}/state?scope=paperMtimes`);
  assert.equal(res.json.data.paperMtimes[id], noteMtime);
  assert.equal(res.json.data.read, undefined);
  res = await call(webServer.routes[0], 'GET', `${base}/state?scope=translations&paperId=${encodeURIComponent(id)}`);
  assert.equal(res.json.data.translations[id]['2'][0].result, '你好');
  assert.equal(res.json.data.read, undefined);
  res = await call(webServer.routes[0], 'GET', `${base}/state?scope=translations&paperId=nope`);
  assert.equal(res.json.error.code, 'not_found');

  res = await call(webServer.routes[0], 'POST', `${base}/state`, { op: 'setPage', id, page: 0 });
  assert.equal(res.json.ok, false);
  assert.equal(res.json.error.code, 'invalid_request');

  res = await call(webServer.routes[0], 'POST', `${base}/state`, { op: 'markRead', id });
  assert.equal(res.json.ok, true);
  assert.deepEqual(res.json.data.read, [id], 'markRead should return only the read list');
  assert.equal(res.json.data.guideCache, undefined, 'markRead must not echo the whole state');
  assert.equal(
    paperCache.peek()?.papers.find((paper) => paper.id === id)?.read,
    true,
    'markRead must patch the live snapshot instead of throwing it away',
  );

  res = await call(webServer.routes[0], 'POST', `${base}/writeback`, {
    id, page: 2, note: '结论需要核对', text: 'second page text', expectedMtime: noteMtime,
  });
  assert.equal(res.json.ok, true);
  assert.equal(res.json.data.verifyHint, false);
  const noteAfter = fs.readFileSync(path.join(kbPath, 'topic', 'notes', `${id}.md`), 'utf8');
  assert.ok(noteAfter.includes('## AI 助读摘录'));
  assert.ok(noteAfter.includes('[p2] 结论需要核对'));
  assert.deepEqual(
    fs.readdirSync(path.join(kbPath, 'topic', 'notes')).filter((name) => name.includes('.tmp-')),
    [],
    'atomic writeback must clean its temp file',
  );

  res = await call(webServer.routes[0], 'POST', `${base}/writeback`, {
    id, page: 2, note: 'stale write', text: 'x', expectedMtime: noteMtime,
  });
  assert.equal(res.json.ok, false);
  assert.equal(res.json.error.code, 'note_changed');

  res = await call(webServer.routes[0], 'POST', `${base}/writeback`, {
    id, page: 2, note: 'x'.repeat(4001), text: 'x', expectedMtime: fs.statSync(
      path.join(kbPath, 'topic', 'notes', `${id}.md`),
    ).mtimeMs,
  });
  assert.equal(res.json.ok, false);
  assert.equal(res.json.error.code, 'invalid_request', 'writeback note must be length-capped');

  // 畸形 percent 编码不能把 URIError 抛出处理器，必须是一个普通 400。
  res = await call(webServer.routes[0], 'GET', `${base}/papers/%E0%A4%A`);
  assert.equal(res.statusCode, 400);
  assert.equal(res.json.error.code, 'invalid_request');

  // -- 论文快照：TTL 内复用同一个对象；invalidate 之后立刻重建 ----------------
  {
    const noteFile = path.join(kbPath, 'topic', 'notes', `${id}.md`);
    const originalNote = fs.readFileSync(noteFile, 'utf8');
    const cache = createPaperCache({ kbPath, state, logger: console });
    const first = cache.get();
    assert.equal(cache.get(), first, 'TTL cache must reuse the same snapshot object');
    fs.writeFileSync(noteFile, originalNote.replace('A Test Paper', 'A Renamed Paper'), 'utf8');
    assert.equal(cache.get().papers[0].title, 'A Test Paper', 'TTL must not rescan within 5s');
    cache.invalidate();
    assert.equal(cache.get().papers[0].title, 'A Renamed Paper', 'invalidate must force a rescan');
    fs.writeFileSync(noteFile, originalNote, 'utf8');
    cache.invalidate();
    // 路由用的是 service 上的共享缓存，测试改过文件后要让它也失效。
    service.invalidatePapers();
  }

  // -- review: 矩阵 / 导出 / 雪球 -----------------------------------------
  // 多行 flow 数组是真实笔记最常见的写法（大量条目），解析不出来就等于
  // 把 related 这条边全丢了；这条断言盯的就是它。
  const multiline = parseFrontmatter('---\nrelated: [a, b,\n          c]\ntags: [x]\n---\n');
  assert.deepEqual(multiline.fields.related, ['a', 'b', 'c']);
  const unterminated = parseFrontmatter('---\nrelated: [a, b\n---\n');
  assert.deepEqual(unterminated.fields.related, ['a', 'b']);
  // 跨行 flow 数组的收尾行带 # 注释：真实笔记有这种写法，注释不能吃掉右括号。
  const commentedClose = parseFrontmatter('---\nrelated: [a, b,\n          c]   # trailing comment\ntags: [x]\n---\n');
  assert.deepEqual(commentedClose.fields.related, ['a', 'b', 'c']);

  // notes 目录后面还有同级目录时，扫描不能提前 return（Zotero 迁移写在 zotero/notes）。
  {
    const scanRoot = path.join(tmp, 'scan-siblings');
    fs.mkdirSync(path.join(scanRoot, 'notes'), { recursive: true });
    fs.mkdirSync(path.join(scanRoot, 'zotero', 'notes'), { recursive: true });
    fs.writeFileSync(path.join(scanRoot, 'notes', 'sib-a.md'), '---\nid: sib-a\ntitle: A\n---\nbody\n', 'utf8');
    fs.writeFileSync(path.join(scanRoot, 'zotero', 'notes', 'sib-b.md'), '---\nid: sib-b\ntitle: B\n---\nbody\n', 'utf8');
    const scan = scanPapers(scanRoot);
    assert.deepEqual(scan.papers.map((paper) => paper.id).sort(), ['sib-a', 'sib-b'], 'sibling directory after notes must be scanned');
  }

  // 文献图是稀疏页码；页数取最大图页码，不是图数量。
  {
    const detailRoot = path.join(tmp, 'detail-sparse');
    fs.mkdirSync(path.join(detailRoot, '_raw', 'figures', 'sparse'), { recursive: true });
    for (const name of ['p1.png', 'p3.png', 'p10.png']) {
      fs.writeFileSync(path.join(detailRoot, '_raw', 'figures', 'sparse', name), 'x', 'utf8');
    }
    const detail = readPaperDetail(detailRoot, 'sparse', { id: 'sparse', textPages: 0 });
    assert.equal(detail.pageCount, 10, 'pageCount must use the largest figure page number');
  }

  const fakePapers = [
    {
      id: 'p1', title: 'Shear-wave splitting in Tibet', authors: ['Crampin, S.'], year: 2010,
      journal: 'GJI', type: 'article', topic: ['splitting'], region: ['tibet'], method: ['mfast'],
      dataType: ['local'], reliability: 'verified', interpretation: '原文自述',
      depthRange: [0, 20], summary: 'delta t 0.2 s', related: ['p2'], read: true, hasPdf: true,
      doi: '10.1/x',
    },
    {
      id: 'p2', title: 'Pms splitting in Yunnan', authors: ['Sun, X.'], year: 2015,
      journal: 'JGR', type: 'article', topic: ['splitting'], region: ['yunnan'], method: ['pms'],
      dataType: ['receiver-function'], reliability: 'single-pass', interpretation: '本库推断',
      depthRange: [0, 60], summary: 'crustal anisotropy', related: [], read: false, hasPdf: false,
      doi: '',
    },
  ];

  const matrix = buildMatrix(fakePapers, { columns: ['year', 'title', 'reliability'], filter: { topic: ['splitting'] } });
  assert.equal(matrix.total, 2);
  assert.deepEqual(matrix.columns, ['year', 'title', 'reliability']);
  assert.equal(matrix.rows[0].year, '2015', 'matrix must sort newest first');
  const md = toMarkdown(matrix);
  assert.ok(md.startsWith('| 年份 | 标题 | 可靠性 |'));
  assert.ok(md.includes('| 2015 |'));
  const csv = toCsv(matrix);
  assert.ok(csv.startsWith('\uFEFF'), 'csv needs BOM for Excel');
  assert.ok(csv.includes('年份,标题,可靠性'));

  const bib = toBibtex(fakePapers);
  assert.ok(bib.includes('@article{crampin2010shear,'));
  assert.ok(bib.includes('author = {Crampin, S.}'));
  // 同年同姓两篇必须拿到不同 key，否则 BibTeX 直接报重复。
  const dup = toBibtex([
    { id: 'a', title: 'Alpha beta', authors: ['Li, A.'], year: 2020, type: 'article' },
    { id: 'b', title: 'Alpha gamma', authors: ['Li, A.'], year: 2020, type: 'article' },
  ]);
  const bibKeys = [...dup.matchAll(/^@\w+\{([^,]+),/gm)].map((m) => m[1]);
  assert.equal(new Set(bibKeys).size, 2, 'bibtex keys must be unique');
  // 大量同名同姓同年冲突时，后缀必须是合法 cite-key 字符（不能出现 { } | 等）。
  const many = toBibtex(Array.from({ length: 30 }, (_, index) => ({
    id: 'x' + index, title: 'Alpha beta', authors: ['Li, A.'], year: 2020, type: 'article',
  })));
  const manyKeys = [...many.matchAll(/^@\w+\{([^,]+),/gm)].map((m) => m[1]);
  assert.equal(new Set(manyKeys).size, 30, '30 duplicate bibtex keys must all be unique');
  assert.ok(manyKeys.every((key) => /^[A-Za-z0-9]+$/.test(key)), 'bibtex key suffix must stay alphanumeric');

  assert.equal(firstAuthorName(['Crampin, S.']), 'Crampin');
  assert.equal(bibKey({ authors: ['Crampin, S.'], year: 2010, title: 'Shear waves' }), 'crampin2010shear');

  const ball = snowball(fakePapers, 'p2');
  assert.equal(ball.backward.length, 0);
  assert.equal(ball.forward.length, 1, 'p1 relates to p2 -> forward edge');
  assert.equal(ball.forward[0].id, 'p1');
  assert.equal(snowball(fakePapers, 'nope'), null);

  const health = reviewHealth(fakePapers);
  assert.equal(health.total, 2);
  assert.equal(health.byReliability.verified, 1);
  assert.equal(health.unread, 1);

  // -- search: 切词与分页 ----------------------------------------------------
  assert.ok(tokenize('shear wave splitting').includes('splitting'));
  assert.ok(tokenize('各向异性').includes('各向'), '中文按 2 字滑窗切词');
  assert.ok(!tokenize('the of and').includes('the'), 'stopwords dropped');
  const split = splitPages('=== [page 1] ===\nalpha\n=== [page 3] ===\nbeta\n');
  assert.equal(split.length, 2);
  assert.equal(split[1].page, 3);
  const noMarkers = splitPages('just one blob\nof text');
  assert.equal(noMarkers.length, 1);
  assert.equal(noMarkers[0].page, 1);
  const legacySplit = splitPages('===== PAGE 2 =====\nold alpha\n');
  assert.equal(legacySplit.length, 1);
  assert.equal(legacySplit[0].page, 2, 'search must reuse kb PAGE_RE so old markers keep their page number');
  assert.equal(legacySplit[0].text, 'old alpha');

  const index = createSearchIndex({ kbPath });
  const found = index.search('second page');
  assert.equal(found.hits.length >= 1, true);
  assert.equal(found.hits[0].id, id);
  assert.equal(found.hits[0].page, 2);
  assert.ok(found.hits[0].snippet.length > 0);

  const legacyFound = index.search('uniqueword');
  assert.equal(legacyFound.hits.length, 1);
  assert.equal(legacyFound.hits[0].id, 'legacy-format-paper');
  assert.equal(legacyFound.hits[0].page, 3, 'old `===== PAGE N =====` text must keep its page number');

  // 原地重写已有 txt 不改父目录 mtime：只按目录签名会让索引静默陈旧。
  {
    const textDir = path.join(kbPath, '_raw', 'text');
    const legacyFile = path.join(textDir, 'legacy-format-paper.txt');
    const dirMtime = fs.statSync(textDir).mtimeMs;
    fs.appendFileSync(legacyFile, '===== PAGE 4 =====\nrefreshneedle only on page four\n', 'utf8');
    assert.equal(fs.statSync(textDir).mtimeMs, dirMtime, 'fixture must reproduce unchanged-directory-mtime case');
    const refreshed = index.search('refreshneedle');
    assert.equal(refreshed.hits.length, 1);
    assert.equal(refreshed.hits[0].id, 'legacy-format-paper');
    assert.equal(refreshed.hits[0].page, 4, 'rewriting an existing txt must invalidate the search index');
  }

  // -- review HTTP -----------------------------------------------------------
  const row = webServer.routes[0];
  res = await call(row, 'GET', base + '/review/columns');
  assert.ok(Array.isArray(res.json.data.columns));
  assert.ok(res.json.data.columns.some((column) => column.key === 'reliability'));

  res = await call(row, 'GET', base + '/papers-search?q=' + encodeURIComponent('second page'));
  assert.equal(res.json.ok, true);
  assert.equal(res.json.data.hits[0].id, id);

  res = await call(row, 'POST', base + '/review/matrix', {
    columns: ['year', 'title', 'reliability'], format: 'markdown',
  });
  assert.equal(res.json.ok, true);
  assert.ok(res.json.data.text.includes('| 年份 |'));

  // 勾了论文就该只导出那几篇——否则面板上的勾选框是个谎话。
  res = await call(row, 'POST', base + '/review/matrix', { format: 'csv', ids: [id] });
  assert.equal(res.json.ok, true);
  assert.equal(res.json.data.total, 1, 'ids must narrow the matrix');
  res = await call(row, 'POST', base + '/review/matrix', { format: 'csv', ids: ['no-such-paper'] });
  assert.equal(res.json.data.total, 0);

  res = await call(row, 'POST', base + '/review/matrix', { format: 'bibtex' });
  assert.equal(res.json.ok, true);
  assert.ok(res.json.data.text.includes('@article{'));

  res = await call(row, 'GET', base + '/review/health');
  assert.equal(res.json.data.total, 1);

  res = await call(row, 'GET', base + '/review/snowball/' + id);
  assert.equal(res.json.ok, true);

  // -- find / thumb / shelf HTTP --------------------------------------------------
  // 整篇检索：这篇 fixture 的正文里有一行 'second page text'，搜得到。
  res = await call(row, 'GET', base + '/papers/' + encodeURIComponent(id) + '/find?q=' + encodeURIComponent('second page'));
  assert.equal(res.json.ok, true);
  assert.equal(res.json.data.total, 1, 'find should hit the page that contains the phrase');
  assert.equal(res.json.data.hits[0].page, 2, 'find should report the page number');
  assert.ok(res.json.data.hits[0].snippet.includes('second page'), 'snippet should carry the matched text');

  res = await call(row, 'GET', base + '/papers/' + encodeURIComponent(id) + '/find?q=' + encodeURIComponent('量子纠缠'));
  assert.equal(res.json.data.total, 0, 'no match should be zero, not an error');

  res = await call(row, 'GET', base + '/papers/' + encodeURIComponent(id) + '/find?q=');
  assert.equal(res.json.data.total, 0, 'empty query should not throw');

  res = await call(row, 'GET', base + '/papers/nope/find?q=x');
  assert.equal(res.json.error.code, 'not_found');

  // 缩略图：fixture 论文没有 PDF，必须优雅失败而不是 500。
  res = await call(row, 'GET', base + '/papers/' + encodeURIComponent(id) + '/thumb?page=1');
  assert.equal(res.json.error.code, 'not_found', 'thumb of a paper without PDF should fail cleanly');
  res = await call(row, 'GET', base + '/papers/' + encodeURIComponent(id) + '/thumb?page=0');
  assert.equal(res.json.error.code, 'invalid_request');

  // 核心参考架：标上、取回、取消。
  res = await call(row, 'POST', base + '/shelf', { paperId: id });
  assert.equal(res.json.data.starred, true);
  res = await call(row, 'GET', base + '/shelf');
  assert.equal(res.json.data.total, 1);
  assert.equal(res.json.data.shelf[0].paperId, id);
  res = await call(row, 'POST', base + '/shelf', { paperId: id, starred: false });
  assert.equal(res.json.data.starred, false);
  res = await call(row, 'GET', base + '/shelf');
  assert.equal(res.json.data.total, 0);
  res = await call(row, 'POST', base + '/shelf', { paperId: 'nope' });
  assert.equal(res.json.error.code, 'not_found');

  // -- collections HTTP ------------------------------------------------------
  // 集合 = 只读文献库之上的一层私有归类：树 + 多对多，删集合不删文献。
  res = await call(row, 'GET', base + '/collections');
  assert.equal(res.json.ok, true);
  assert.deepEqual(res.json.data.collections, []);
  assert.deepEqual(res.json.data.items, {});

  res = await call(row, 'POST', base + '/collections', { name: '构造地质' });
  assert.equal(res.json.ok, true);
  const rootCollection = res.json.data;
  assert.ok(rootCollection.id, 'collection id missing');
  assert.equal(rootCollection.name, '构造地质');
  assert.equal(rootCollection.parentId, null);
  assert.ok(rootCollection.createdAt > 0);

  res = await call(row, 'POST', base + '/collections', { name: '青藏高原', parentId: rootCollection.id });
  assert.equal(res.json.ok, true);
  const childCollection = res.json.data;
  assert.equal(childCollection.parentId, rootCollection.id);

  // 空名和不存在父级都要挡住，别在树里塞空节点。
  res = await call(row, 'POST', base + '/collections', { name: '   ' });
  assert.equal(res.json.error.code, 'invalid_request');
  res = await call(row, 'POST', base + '/collections', { name: '孤儿', parentId: 'no-such-collection' });
  assert.equal(res.json.error.code, 'not_found');

  res = await call(row, 'PATCH', base + '/collections', { id: childCollection.id, name: '青藏高原-东' });
  assert.equal(res.json.data.name, '青藏高原-东');
  res = await call(row, 'PATCH', base + '/collections', { id: rootCollection.id, name: '  ' });
  assert.equal(res.json.error.code, 'invalid_request');
  // 环：不能把父级移动到自己的子级下。
  res = await call(row, 'PATCH', base + '/collections', { id: rootCollection.id, parentId: childCollection.id });
  assert.equal(res.json.error.code, 'invalid_request');
  assert.equal(res.json.error.message.includes('子集合'), true);
  res = await call(row, 'PATCH', base + '/collections', { id: 'nope', name: 'x' });
  assert.equal(res.json.error.code, 'not_found');

  // 一篇论文可以同时属于多个集合；三种写法都要按语义生效。
  res = await call(row, 'POST', base + '/collections/assign', {
    paperId: id, collectionIds: [rootCollection.id, childCollection.id],
  });
  assert.equal(res.json.ok, true);
  assert.deepEqual(res.json.data.collectionIds.sort(), [rootCollection.id, childCollection.id].sort());
  res = await call(row, 'GET', base + '/collections');
  assert.equal(res.json.data.counts[rootCollection.id], 1);
  assert.equal(res.json.data.counts[childCollection.id], 1);
  assert.equal(res.json.data.collections.length, 2, 'assign must not create collections');
  assert.deepEqual(res.json.data.items[rootCollection.id], [id]);

  // add / remove 是增量：前端勾选框用它，避免回传全量。
  res = await call(row, 'POST', base + '/collections/assign', { paperId: id, remove: [rootCollection.id] });
  assert.deepEqual(res.json.data.collectionIds, [childCollection.id]);
  res = await call(row, 'POST', base + '/collections/assign', { paperId: id, add: [rootCollection.id] });
  assert.deepEqual(res.json.data.collectionIds.sort(), [rootCollection.id, childCollection.id].sort());
  res = await call(row, 'POST', base + '/collections/assign', { paperId: id, collectionIds: [] });
  assert.deepEqual(res.json.data.collectionIds, []);
  res = await call(row, 'GET', base + '/collections');
  assert.deepEqual(res.json.data.items, {});

  res = await call(row, 'POST', base + '/collections/assign', { paperId: 'nope', collectionIds: [] });
  assert.equal(res.json.error.code, 'not_found');
  res = await call(row, 'POST', base + '/collections/assign', { paperId: id, collectionIds: ['no-such-collection'] });
  assert.equal(res.json.error.code, 'not_found');
  res = await call(row, 'POST', base + '/collections/assign', { paperId: id, collectionIds: 'not-an-array' });
  assert.equal(res.json.error.code, 'invalid_request');

  // 删父集合要级联删子集合，但文献本体必须还在。
  res = await call(row, 'POST', base + '/collections/assign', {
    paperId: id, collectionIds: [childCollection.id],
  });
  assert.equal(res.json.ok, true);
  res = await call(row, 'DELETE', base + '/collections?id=' + encodeURIComponent(rootCollection.id));
  assert.equal(res.json.ok, true);
  assert.deepEqual(res.json.data.deletedIds.sort(), [rootCollection.id, childCollection.id].sort());
  res = await call(row, 'GET', base + '/collections');
  assert.deepEqual(res.json.data.collections, []);
  assert.deepEqual(res.json.data.items, {});
  res = await call(row, 'GET', base + '/papers');
  assert.equal(res.json.data.some((paper) => paper.id === id), true, 'deleting collections must not delete papers');
  res = await call(row, 'DELETE', base + '/collections?id=nope');
  assert.equal(res.json.error.code, 'not_found');

  // -- 旧 state.json 向后兼容 ------------------------------------------------
  // 旧文件里没有 collections/collectionItems 字段，加载后必须是空集合而不是崩。
  const legacyDir = path.join(tmp, 'legacy-data');
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.writeFileSync(path.join(legacyDir, 'state.json'), JSON.stringify({
    read: [id], shelf: [{ paperId: id, addedAt: 1 }], notes: [], highlights: [], translations: {}, progress: {},
  }), 'utf8');
  const legacyState = createState({ dataDir: legacyDir, logger: console });
  assert.deepEqual(legacyState.get().collections, [], 'legacy state must default collections to []');
  assert.deepEqual(legacyState.get().collectionItems, {}, 'legacy state must default collectionItems to {}');
  assert.equal(legacyState.get().read.includes(id), true);
  const legacyCreated = legacyState.createCollection({ name: '旧库新集合' });
  assert.ok(legacyCreated);
  assert.equal(legacyState.assignPaperCollections(id, { collectionIds: [legacyCreated.id] }).collectionIds.length, 1);
  const reloaded = createState({ dataDir: legacyDir, logger: console });
  assert.equal(reloaded.get().collections.length, 1, 'collections must persist to state.json');
  assert.equal(reloaded.get().collections[0].name, '旧库新集合');
  assert.deepEqual(reloaded.get().collectionItems[legacyCreated.id], [id]);
  // 脏数据：父级不存在时降级成根节点，而不是把整棵树渲染成孤儿。
  fs.writeFileSync(path.join(legacyDir, 'state.json'), JSON.stringify({
    collections: [
      { id: 'c1', name: '正常', parentId: null },
      { id: 'c2', name: '父级飞了', parentId: 'gone' },
      { id: 'c1', name: '重复 id' },
      null, { name: '' },
    ],
    collectionItems: { c1: [id, id, ''], missing: [id] },
  }), 'utf8');
  const sanitized = createState({ dataDir: legacyDir, logger: console });
  assert.equal(sanitized.get().collections.length, 2);
  assert.equal(sanitized.get().collections.find((item) => item.id === 'c2').parentId, null);
  assert.deepEqual(sanitized.get().collectionItems, { c1: [id] });

  // -- outline HTTP ----------------------------------------------------------
  // 目录是「点标题跳到那页」的依据，所以除了抽得出，还要核对页码是不是落在
  // 标题所在的那一页上（印刷目录页的页码和 PDF 页序常差一截，这里不能取错）。
  res = await call(row, 'GET', base + '/papers/' + encodeURIComponent(id) + '/outline');
  assert.equal(res.json.ok, true);
  assert.equal(res.json.data.total, 3, 'outline 应该抽出 fixture 里的三行标题');
  assert.deepEqual(res.json.data.outline.map((item) => item.title), ['Introduction', 'Method', 'Results']);
  assert.deepEqual(res.json.data.outline.map((item) => item.page), [1, 1, 2]);
  assert.ok(res.json.data.outline.every((item) => item.level === 1));

  res = await call(row, 'GET', base + '/papers/' + encodeURIComponent(id) + '/outline');
  assert.equal(res.headers['content-type'].includes('application/json'), true);

  res = await call(row, 'GET', base + '/papers/nope/outline');
  assert.equal(res.statusCode, 404);
  assert.equal(res.json.error.code, 'not_found');

  // -- notes HTTP ------------------------------------------------------------
  // 笔记进的是插件自己的 state.json，不碰库文件；增改删都要能往返。
  res = await call(row, 'POST', base + '/notes', {
    paperId: id, page: 2, quote: 'second page text', text: '这是我自己记的一句话', tags: ['检索'],
  });
  assert.equal(res.json.ok, true);
  const noteId = res.json.data.id;
  assert.ok(noteId, 'note id missing');
  assert.equal(res.json.data.page, 2);

  res = await call(row, 'GET', base + '/notes');
  assert.equal(res.json.data.total, 1);
  assert.equal(res.json.data.notes[0].id, noteId);

  res = await call(row, 'GET', base + '/notes?paperId=' + encodeURIComponent(id));
  assert.equal(res.json.data.total, 1);
  res = await call(row, 'GET', base + '/notes?paperId=nope');
  assert.equal(res.json.data.total, 0);

  res = await call(row, 'GET', base + '/notes?q=' + encodeURIComponent('自己记的'));
  assert.equal(res.json.data.total, 1);
  res = await call(row, 'GET', base + '/notes?q=' + encodeURIComponent('不存在的词'));
  assert.equal(res.json.data.total, 0);

  res = await call(row, 'PATCH', base + '/notes', { id: noteId, text: '改过的一句话' });
  assert.equal(res.json.ok, true);
  assert.equal(res.json.data.text, '改过的一句话');

  res = await call(row, 'PATCH', base + '/notes', { id: 'nope', text: 'x' });
  assert.equal(res.json.error.code, 'not_found');

  // 空笔记没有意义，存进去只会污染列表。
  res = await call(row, 'POST', base + '/notes', { paperId: id, page: 1, text: '  ', quote: '' });
  assert.equal(res.json.error.code, 'invalid_request');

  res = await call(row, 'POST', base + '/notes', { paperId: 'nope', page: 1, text: 'x' });
  assert.equal(res.json.error.code, 'not_found');

  res = await call(row, 'DELETE', base + '/notes?id=' + encodeURIComponent(noteId));
  assert.equal(res.json.data.deleted, true);
  res = await call(row, 'GET', base + '/notes');
  assert.equal(res.json.data.total, 0);

  res = await call(row, 'DELETE', base + '/notes?id=nope');
  assert.equal(res.json.error.code, 'not_found');

  // DELETE 也必须带 JSON content-type：客户端一旦漏带，写闸门会先 415，
  // 用户看到的是「删除失败」而不是「笔记不存在」，很难查。
  {
    const raw = makeRes();
    await row.handler({
      method: 'DELETE', url: base + '/notes?id=whatever',
      headers: { host: 'localhost:3080' },
    }, raw);
    assert.equal(raw.statusCode, 415, 'write requests without JSON content-type must be rejected');
  }

  // -- annotations HTTP ------------------------------------------------------
  // 标注 = 原文一句 + 颜色 + 可选评论。和笔记一样只写 state.json。
  res = await call(row, 'POST', base + '/annotations', {
    paperId: id, page: 2, quote: 'second page text', color: 'green', note: '这条别忘',
  });
  assert.equal(res.json.ok, true);
  const annotId = res.json.data.id;
  assert.ok(annotId, 'annotation id missing');
  assert.equal(res.json.data.color, 'green');
  assert.equal(res.json.data.page, 2);

  // 同一页同一句重复高亮视为改色，而不是堆第二条。
  res = await call(row, 'POST', base + '/annotations', {
    paperId: id, page: 2, quote: 'second page text', color: 'red',
  });
  assert.equal(res.json.data.id, annotId, 're-highlighting the same quote must update it');
  assert.equal(res.json.data.color, 'red');

  res = await call(row, 'GET', base + '/annotations?paperId=' + encodeURIComponent(id));
  assert.equal(res.json.data.total, 1);
  assert.equal(res.json.data.annotations[0].color, 'red');
  assert.equal(res.json.data.annotations[0].note, '这条别忘', 'colour change must not drop the comment');

  res = await call(row, 'PATCH', base + '/annotations', { id: annotId, note: '改过的评论' });
  assert.equal(res.json.data.note, '改过的评论');
  res = await call(row, 'PATCH', base + '/annotations', { id: 'nope', note: 'x' });
  assert.equal(res.json.error.code, 'not_found');

  // 没有原文就不是标注：颜色块必须有个话可指。
  res = await call(row, 'POST', base + '/annotations', { paperId: id, page: 1, quote: '   ' });
  assert.equal(res.json.error.code, 'invalid_request');
  res = await call(row, 'POST', base + '/annotations', { paperId: 'nope', page: 1, quote: 'x' });
  assert.equal(res.json.error.code, 'not_found');

  res = await call(row, 'GET', base + '/annotations');
  assert.equal(res.json.data.total, 1);

  res = await call(row, 'DELETE', base + '/annotations?id=' + encodeURIComponent(annotId));
  assert.equal(res.json.data.deleted, true);
  res = await call(row, 'GET', base + '/annotations');
  assert.equal(res.json.data.total, 0);
  res = await call(row, 'DELETE', base + '/annotations?id=nope');
  assert.equal(res.json.error.code, 'not_found');

  // 写作端点已删除：留着会让人以为还能让模型代笔。
  res = await call(row, 'POST', base + '/review/outline', { topic: 'test', ids: [id] });
  assert.equal(res.json.error.code, 'not_found');

  // -- Agent 工具：直接复用 service 的论文缓存与全文索引 ---------------------
  {
    const toolDefs = new Map();
    const fakeTools = {
      register(definition) {
        toolDefs.set(definition.name, definition);
        return () => {};
      },
    };
    let getPapersCalls = 0;
    let searchCalls = 0;
    const toolService = {
      ...service,
      getPapers: () => { getPapersCalls += 1; return service.getPapers(); },
      searchIndex: {
        search: (query, options) => { searchCalls += 1; return service.searchIndex.search(query, options); },
      },
    };
    const disposeTools = registerTools({ tools: fakeTools, service: toolService, logger: console });
    assert.deepEqual([...toolDefs.keys()].sort(),
      ['kb_paper_list', 'kb_paper_search', 'kb_paper_text']);

    const list = await toolDefs.get('kb_paper_list').run({ query: 'test', limit: -5 });
    assert.equal(list.total, 1);
    assert.equal(list.papers.length, 1, 'negative limit must be clamped, not slice(0, -N)');
    assert.equal(getPapersCalls, 1, 'kb_paper_list must use the shared paper cache');

    const text = await toolDefs.get('kb_paper_text').run({ id, pages: '2' });
    assert.equal(text.pages.length, 1);
    assert.equal(text.pages[0].page, 2);
    assert.equal(getPapersCalls, 2, 'kb_paper_text must use the shared paper cache');
    assert.equal((await toolDefs.get('kb_paper_text').run({ id, pages: 'nonsense' })).error !== undefined, true);

    const hit = await toolDefs.get('kb_paper_search').run({ query: 'second page', limit: 5 });
    assert.equal(searchCalls, 1, 'kb_paper_search must use the shared search index');
    assert.equal(hit.hits[0].id, id);
    assert.equal(hit.hits[0].page, 2);
    assert.equal(hit.hits[0].title, 'A Test Paper');

    const legacyHit = await toolDefs.get('kb_paper_search').run({ query: 'uniqueword' });
    assert.equal(legacyHit.hits[0].page, 3, 'tool must surface old-marker page numbers too');
    assert.equal((await toolDefs.get('kb_paper_search').run({ query: '  ' })).error, 'query 不能为空');
    disposeTools();
  }

  dispose();

  // -- 升级兼容：旧环境变量 / 旧数据目录仍在，但要给新名字让路 -------------
  assert.equal(NAME, 'dsh-lectero');
  const envSaved = {
    LECTERO_LIB_PATH: process.env.LECTERO_LIB_PATH,
    KB_READER_KB: process.env.KB_READER_KB,
    DSH_HOME: process.env.DSH_HOME,
  };
  try {
    const libNew = path.join(tmp, 'lib-new');
    const libOld = path.join(tmp, 'lib-old');
    const libCfg = path.join(tmp, 'lib-cfg');
    fs.mkdirSync(libNew, { recursive: true });
    fs.mkdirSync(libOld, { recursive: true });
    fs.mkdirSync(libCfg, { recursive: true });

    // 环境变量优先级：LECTERO_LIB_PATH > KB_READER_KB > config.libPath > config.kbPath
    process.env.LECTERO_LIB_PATH = libNew;
    process.env.KB_READER_KB = libOld;
    assert.equal(resolveKbPath({ kbPath: libCfg }), libNew, 'LECTERO_LIB_PATH must win');
    delete process.env.LECTERO_LIB_PATH;
    assert.equal(resolveKbPath({ kbPath: libCfg }), libOld, 'KB_READER_KB should still work');
    delete process.env.KB_READER_KB;
    assert.equal(resolveKbPath({ libPath: libCfg, kbPath: libOld }), libCfg, 'config.libPath should win over kbPath');
    assert.equal(resolveKbPath({ kbPath: libOld }), libOld, 'config.kbPath should still work');

    // 数据目录：新装用 lectero；新目录不存在但旧 kb-reader 存在时复用旧目录并打日志。
    const home = path.join(tmp, 'dsh-home');
    fs.mkdirSync(home, { recursive: true });
    process.env.DSH_HOME = home;
    assert.equal(resolveDataDir({}, console), path.join(home, 'lectero'), 'default dir should be lectero');
    fs.mkdirSync(path.join(home, 'kb-reader'), { recursive: true });
    const infos = [];
    assert.equal(resolveDataDir({}, { info: (message) => infos.push(message) }),
      path.join(home, 'kb-reader'), 'legacy kb-reader dir should be reused');
    assert.ok(infos.some((message) => message.includes('kb-reader')), 'legacy data dir reuse should log info');
    fs.mkdirSync(path.join(home, 'lectero'), { recursive: true });
    assert.equal(resolveDataDir({}, console), path.join(home, 'lectero'),
      'existing lectero dir should win over legacy');
    assert.equal(resolveDataDir({ dataDir: path.join(tmp, 'custom-data') }, console),
      path.join(tmp, 'custom-data'), 'config.dataDir should still win');

    // apply() 的 tab 注册与旧别名：用最小 ctx 装一次，确认注册的 route 前缀是新名字。
    const seen = [];
    const fakeCtx = {
      logger: { info: () => {}, warn: () => {} },
      inject(deps, factory) {
        if (deps.includes('webServer')) {
          factory({ get: (name) => (name === 'webServer'
            ? { register: (entry) => { seen.push(entry); return () => {}; } }
            : undefined) });
        }
        if (deps.includes('tools')) factory({ get: () => null });
        if (deps.includes('llm')) factory({ get: () => undefined });
        return () => {};
      },
    };
    const disposeApply = apply(fakeCtx, { kbPath: libNew, dataDir: path.join(tmp, 'apply-data') });
    assert.equal(typeof disposeApply, 'function');
    assert.equal(seen.length, 1, 'apply should register one route set');
    assert.equal(seen[0].path, '/lectero/api');
  } finally {
    for (const [key, value] of Object.entries(envSaved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  process.stdout.write('host smoke tests passed\n');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

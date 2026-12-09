/**
 * scripts/live-check.mjs — 在真实库上跑新路由的端到端检查。
 *
 * 为什么不直接打 3081：那台 dsh web 跑在同一个终端 scope 里，重启它会带走当前会话。
 * 这里用 index.js 的 apply() 装同一份 registerRoutes，只把 webServer / tools / llm
 * 换成最小替身，走的是完全相同的代码路径。
 */
import http from 'node:http';
import fs from 'node:fs';
import { apply } from '../index.js';

// 0.4.0 品牌/包名回归：包清单、路由前缀、tab 标识必须是 Lectero 的新名字。
const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
if (pkg.name !== 'dsh-lectero') throw new Error('unexpected package name: ' + pkg.name);
if (pkg.repository?.url !== 'https://github.com/alei37/dsh-lectero.git') throw new Error('repository url not updated');
const sharedSource = fs.readFileSync(new URL('../src/client/parts/10-shared.js', import.meta.url), 'utf8');
for (const needle of [
  "const LIBRARY_TAB_KIND = 'lectero.library';",
  "const READER_TAB_KIND = 'lectero.paper';",
  "const ADDRESS_PREFIX = 'dsh-resource://lectero-paper/';",
  "const API_BASE = '/lectero/api';",
]) {
  if (!sharedSource.includes(needle)) throw new Error('client identifier missing: ' + needle);
}

const kbPath = process.env.LECTERO_LIB_PATH || process.env.KB_PATH || '/home/ljl/dsh/knowledge_base';
const registrations = [];

const fakeCtx = {
  logger: { info: () => {}, warn: (...a) => console.error('[warn]', ...a) },
  inject(deps, factory) {
    if (deps.includes('webServer')) {
      factory({
        get: (name) => (name === 'webServer' ? {
          register(entry) { registrations.push(entry); return () => {}; },
        } : undefined),
      });
    }
    if (deps.includes('tools')) factory({ get: () => null });
    // 不提供 llm → AI 相关路由应当返回 503，这本身也是要验的行为。
    if (deps.includes('llm')) factory({ get: () => undefined });
    return () => {};
  },
};

apply(fakeCtx, { libPath: kbPath });
if (registrations.length !== 1) throw new Error('expected one route registration, got ' + registrations.length);
const { path: prefix, handler } = registrations[0];
if (prefix !== '/lectero/api') throw new Error('unexpected route prefix: ' + prefix);

const server = http.createServer((req, res) => handler(req, res));
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}${prefix}`;

async function call(method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', 'x-lectero': '1' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json };
}

const out = {};

const cols = await call('GET', '/review/columns');
out.columns = { status: cols.status, count: cols.json?.data?.columns?.length };

const t0 = Date.now();
const search = await call('GET', '/papers-search?q=' + encodeURIComponent('cycle skipping') + '&limit=5');
out.search = {
  status: search.status,
  ms: Date.now() - t0,
  total: search.json?.data?.total,
  firstId: search.json?.data?.hits?.[0]?.id,
  firstPage: search.json?.data?.hits?.[0]?.page,
};

const matrix = await call('POST', '/review/matrix', { columns: ['year', 'firstAuthor', 'title', 'reliability'], limit: 5 });
out.matrix = { status: matrix.status, total: matrix.json?.data?.total, rows: matrix.json?.data?.rows?.length };

const md = await call('POST', '/review/matrix', { format: 'markdown', limit: 3 });
out.matrixMarkdown = { status: md.status, head: String(md.json?.data?.text || '').slice(0, 100) };

const csv = await call('POST', '/review/matrix', { format: 'csv', limit: 3 });
const csvText = String(csv.json?.data?.text || '');
out.matrixCsv = { status: csv.status, hasBom: csvText.charCodeAt(0) === 0xFEFF, lines: csvText.split('\n').filter(Boolean).length };

const bib = await call('POST', '/review/matrix', { format: 'bibtex', limit: 3 });
const bibText = String(bib.json?.data?.text || '');
out.matrixBibtex = { status: bib.status, entries: (bibText.match(/^@/gm) || []).length, head: bibText.slice(0, 80) };

const health = await call('GET', '/review/health');
out.health = { status: health.status, keys: Object.keys(health.json?.data || {}).join(',') };

const snow = await call('GET', '/review/snowball/' + encodeURIComponent('1991-silver-shear-wave-splitting-subcontinental-deformation'));
out.snowball = {
  status: snow.status,
  backward: snow.json?.data?.backward?.length,
  forward: snow.json?.data?.forward?.length,
};

// 本轮新增的三个端点：整篇检索 / 缩略图 / 核心参考架。
const findRes = await call('GET', '/papers/' + encodeURIComponent('1991-silver-shear-wave-splitting-subcontinental-deformation') + '/find?q=' + encodeURIComponent('shear wave splitting'));
out.find = {
  status: findRes.status,
  total: findRes.json?.data?.total,
  firstPage: findRes.json?.data?.hits?.[0]?.page,
  snippet: String(findRes.json?.data?.hits?.[0]?.snippet || '').slice(0, 70),
};
const findOld = await call('GET', '/papers/' + encodeURIComponent('1988-kaneshima-shear-wave-splitting-geothermal-area-japan') + '/find?q=' + encodeURIComponent('shear wave splitting'));
// 这篇用的是旧式 ===== PAGE N ===== 标记，不认就整篇搜不了（0 命中）。
out.findOldMarker = { status: findOld.status, total: findOld.json?.data?.total };
const findZero = await call('GET', '/papers/' + encodeURIComponent('1991-silver-shear-wave-splitting-subcontinental-deformation') + '/find?q=' + encodeURIComponent('量子纠缠'));
out.findNoMatch = { status: findZero.status, total: findZero.json?.data?.total };

// 缩略图是二进制，call() 走 JSON 解析拿不到，得单独抓一次字节。
const thumbUrl = base + '/papers/' + encodeURIComponent('1988-kaneshima-shear-wave-splitting-geothermal-area-japan') + '/thumb?page=1&width=96';
const thumbRes = await fetch(thumbUrl, { headers: { 'x-lectero': '1' } });
const thumbBytes = Buffer.from(await thumbRes.arrayBuffer());
out.thumb = {
  status: thumbRes.status,
  contentType: thumbRes.headers.get('content-type'),
  isPng: thumbBytes.slice(0, 4).toString('hex') === '89504e47',
  bytes: thumbBytes.length,
};

// PDF：流式 + Range/ETag。真库 PDF 才能验证 200/206/304 三段。
const pdfUrl = base + '/papers/' + encodeURIComponent('1988-kaneshima-shear-wave-splitting-geothermal-area-japan') + '/pdf';
const pdfFull = await fetch(pdfUrl, { headers: { 'x-lectero': '1' } });
const pdfBytes = Buffer.from(await pdfFull.arrayBuffer());
const pdfEtag = pdfFull.headers.get('etag');
const pdfRangeRes = await fetch(pdfUrl, { headers: { 'x-lectero': '1', range: 'bytes=0-4' } });
const pdfRangeBytes = Buffer.from(await pdfRangeRes.arrayBuffer());
const pdfCachedRes = await fetch(pdfUrl, { headers: { 'x-lectero': '1', 'if-none-match': pdfEtag || '' } });
out.pdf = {
  status: pdfFull.status,
  contentType: pdfFull.headers.get('content-type'),
  acceptRanges: pdfFull.headers.get('accept-ranges'),
  etag: Boolean(pdfEtag),
  magic: pdfBytes.subarray(0, 4).toString('latin1'),
  bytes: pdfBytes.length,
  rangeStatus: pdfRangeRes.status,
  rangeBytes: pdfRangeBytes.length,
  rangeHeader: pdfRangeRes.headers.get('content-range'),
  cachedStatus: pdfCachedRes.status,
};

const shelfPut = await call('POST', '/shelf', { paperId: '1991-silver-shear-wave-splitting-subcontinental-deformation' });
const shelfGet = await call('GET', '/shelf');
const shelfDel = await call('POST', '/shelf', { paperId: '1991-silver-shear-wave-splitting-subcontinental-deformation', starred: false });
out.shelf = {
  put: shelfPut.status,
  starred: shelfPut.json?.data?.starred,
  listed: shelfGet.json?.data?.total,
  removed: shelfDel.json?.data?.starred,
};
// 笔记：写入一条 -> 列出来 -> 改 -> 删。用真实库跑，确认 state.json 往返正常。
const note = await call('POST', '/notes', {
  paperId: '1991-silver-shear-wave-splitting-subcontinental-deformation',
  page: 1,
  quote: 'live-check quote',
  text: 'live-check note',
  tags: ['live-check'],
});
const noteId = note.json?.data?.id;
out.noteCreate = { status: note.status, id: Boolean(noteId) };
const listed = await call('GET', '/notes?q=live-check');
out.noteList = { status: listed.status, total: listed.json?.data?.total };
const patched = await call('PATCH', '/notes', { id: noteId, text: 'live-check note v2' });
out.notePatch = { status: patched.status, text: patched.json?.data?.text };
const removed = await call('DELETE', '/notes?id=' + encodeURIComponent(noteId));
out.noteDelete = { status: removed.status, deleted: removed.json?.data?.deleted };

// 标注：划一句 -> 上色 -> 同句再标（应改色不新增）-> 列表 -> 改评论 -> 删。
const sampleId = '1991-silver-shear-wave-splitting-subcontinental-deformation';
const annot1 = await call('POST', '/annotations', {
  paperId: sampleId, page: 2, quote: 'live-check highlight', color: 'green', note: 'live-check comment',
});
out.annotCreate = { status: annot1.status, id: Boolean(annot1.json?.data?.id), color: annot1.json?.data?.color };
const annotId = annot1.json?.data?.id;
const annot2 = await call('POST', '/annotations', {
  paperId: sampleId, page: 2, quote: 'live-check highlight', color: 'red',
});
out.annotRecolor = {
  status: annot2.status,
  sameId: annot2.json?.data?.id === annotId,
  color: annot2.json?.data?.color,
  keptNote: annot2.json?.data?.note === 'live-check comment',
};
const annotList = await call('GET', '/annotations?paperId=' + encodeURIComponent(sampleId));
out.annotList = { status: annotList.status, total: annotList.json?.data?.total };
const annotPatch = await call('PATCH', '/annotations', { id: annotId, note: 'live-check comment v2' });
out.annotPatch = { status: annotPatch.status, note: annotPatch.json?.data?.note };
const annotDel = await call('DELETE', '/annotations?id=' + encodeURIComponent(annotId));
out.annotDelete = { status: annotDel.status, deleted: annotDel.json?.data?.deleted };

// 目录：从真实文本页抽小节标题。抽不出来也该是 200 + 空数组，不是 500。
for (const id of ['2014-wang-weilai-southwest-china-s-wave-velocity-rf', '2020-yang-li-tengchong-3d-relocation']) {
  const r = await call('GET', '/papers/' + id + '/outline');
  const items = r.json?.data?.outline || [];
  out['outline:' + id.slice(0, 12)] = {
    status: r.status,
    total: r.json?.data?.total,
    monotonic: items.every((item, index) => index === 0 || item.page >= items[index - 1].page),
    first: items.slice(0, 3).map((item) => 'L' + item.level + ' p' + item.page + ' ' + item.title),
  };
}

// 兜底：删失败时留下的垃圾笔记（历史 bug 留下的 415）不要污染真库状态。
const stale = await call('GET', '/notes?q=live-check');
for (const note of (stale.json?.data?.notes || [])) {
  await call('DELETE', '/notes?id=' + encodeURIComponent(note.id));
}
out.noteCleanup = { left: (await call('GET', '/notes?q=live-check')).json?.data?.total };

// 写作端点已删：留着会让人以为还能让模型代笔。
const outline = await call('POST', '/review/outline', { topic: 'x', ids: [] });
out.outlineRemoved = { status: outline.status, code: outline.json?.error?.code };

server.close();
console.log(JSON.stringify(out, null, 2));
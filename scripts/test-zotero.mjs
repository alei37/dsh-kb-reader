/**
 * scripts/test-zotero.mjs — lib/zotero.js 迁移引擎 + HTTP 接口的端到端测试。
 *
 * 用 node:sqlite 在临时目录造一个最小 Zotero 库：2 篇正常文献、1 篇回收站
 * 文献、2 层嵌套集合、1 个 PDF 附件、2 条高亮批注、1 条子笔记。全流程只碰
 * 临时目录，不读写任何真实 Zotero / 文献库。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  importFromZotero, mapZoteroColor, resolveZoteroDir, scanZotero, ZOTERO_DIR_ENV,
} from '../lib/zotero.js';
import { registerRoutes, ROUTE_PREFIX } from '../lib/routes.js';
import { createState } from '../lib/state.js';

const logger = { warn() {}, info() {}, error() {} };
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lectero-zotero-test-'));
const zoteroDir = path.join(tmpRoot, 'Zotero');
const kbPath = path.join(tmpRoot, 'kb');
const dataDir = path.join(tmpRoot, 'data');

/** 拼一份最小合法单页 PDF（参考 scripts/test-thumbs.mjs 的做法）。 */
function buildPdf() {
  const content = 'BT /F1 12 Tf 20 150 Td (Hello Zotero) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] '
      + '/Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

function createZoteroFixture() {
  fs.mkdirSync(path.join(zoteroDir, 'storage', 'PDFAAAA1'), { recursive: true });
  fs.writeFileSync(path.join(zoteroDir, 'storage', 'PDFAAAA1', 'paper.pdf'), buildPdf());

  const db = new DatabaseSync(path.join(zoteroDir, 'zotero.sqlite'));
  try {
    db.exec(`
      CREATE TABLE itemTypes (itemTypeID INTEGER PRIMARY KEY, typeName TEXT NOT NULL);
      CREATE TABLE items (itemID INTEGER PRIMARY KEY, itemTypeID INTEGER, key TEXT NOT NULL, version INTEGER DEFAULT 0);
      CREATE TABLE fields (fieldID INTEGER PRIMARY KEY, fieldName TEXT NOT NULL);
      CREATE TABLE itemDataValues (valueID INTEGER PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE itemData (itemID INTEGER, fieldID INTEGER, valueID INTEGER);
      CREATE TABLE creators (creatorID INTEGER PRIMARY KEY, firstName TEXT, lastName TEXT, fieldMode INTEGER DEFAULT 0);
      CREATE TABLE itemCreators (itemID INTEGER, creatorID INTEGER, orderIndex INTEGER, creatorTypeID INTEGER);
      CREATE TABLE itemAttachments (itemID INTEGER PRIMARY KEY, parentItemID INTEGER, linkMode INTEGER, contentType TEXT, path TEXT);
      CREATE TABLE itemAnnotations (itemID INTEGER PRIMARY KEY, parentItemID INTEGER, type TEXT, text TEXT, comment TEXT, color TEXT, pageLabel TEXT, sortIndex TEXT, position TEXT);
      CREATE TABLE itemNotes (itemID INTEGER PRIMARY KEY, parentItemID INTEGER, note TEXT, title TEXT);
      CREATE TABLE collections (collectionID INTEGER PRIMARY KEY, collectionName TEXT, parentCollectionID INTEGER, key TEXT);
      CREATE TABLE collectionItems (collectionID INTEGER, itemID INTEGER);
      CREATE TABLE deletedItems (itemID INTEGER PRIMARY KEY, dateDeleted TEXT);
      CREATE TABLE tags (tagID INTEGER PRIMARY KEY, name TEXT);
      CREATE TABLE itemTags (itemID INTEGER, tagID INTEGER);
    `);
    db.exec(`
      INSERT INTO itemTypes VALUES
        (1, 'journalArticle'), (2, 'book'), (3, 'attachment'), (4, 'annotation'), (5, 'note');
      INSERT INTO items (itemID, itemTypeID, key, version) VALUES
        (1, 1, 'AAAA1111', 11),
        (2, 2, 'BBBB2222', 22),
        (3, 1, 'TRASH333', 33),
        (4, 3, 'PDFAAAA1', 0),
        (5, 4, 'ANN00001', 0),
        (6, 4, 'ANN00002', 0),
        (7, 5, 'NOTE0001', 0),
        (9, 1, '../EVIL', 0);
      INSERT INTO deletedItems VALUES (3, '2024-01-01');
      INSERT INTO fields VALUES
        (1, 'title'), (2, 'date'), (3, 'abstractNote'), (4, 'DOI'), (5, 'publicationTitle'), (6, 'bookTitle');
      INSERT INTO itemDataValues VALUES
        (1, 'Paper One'), (2, '2021-03-01'), (3, 'First abstract about shear waves.'), (4, '10.1000/one'),
        (5, 'Journal of Tests'), (6, 'Paper Two'), (7, '2019'), (8, 'Second abstract.');
      INSERT INTO itemData VALUES
        (1, 1, 1), (1, 2, 2), (1, 3, 3), (1, 4, 4), (1, 5, 5),
        (2, 1, 6), (2, 2, 7), (2, 3, 8), (2, 6, 5);
      INSERT INTO creators VALUES (1, 'S.', 'Crampin', 0), (2, 'John', 'Smith', 0);
      INSERT INTO itemCreators VALUES (1, 1, 0, 1), (2, 2, 0, 1);
      INSERT INTO collections VALUES
        (1, 'Root Collection', NULL, 'ROOTCOLL'),
        (2, 'Child Collection', 1, 'CHILDCOL');
      INSERT INTO collectionItems VALUES (1, 1), (2, 1), (2, 2);
      INSERT INTO itemAttachments VALUES (4, 1, 0, 'application/pdf', 'storage:paper.pdf');
      INSERT INTO itemAnnotations VALUES
        (5, 4, 1, 'first highlight', 'note one', '#ffd400', '1', '00000',
         '{"pageIndex":0,"rects":[[10,20,30,40],[50,20,70,40]]}'),
        (6, 4, 5, 'second highlight', '', '#2ea8e5', '3', '00001',
         '{"pageIndex":2,"rects":[[5,6,15,16]]}');
      INSERT INTO itemNotes VALUES (7, 1, '<p>child note</p>', 'Child note');
      INSERT INTO tags VALUES (1, 'migration');
      INSERT INTO itemTags VALUES (1, 1);
    `);
  } finally {
    db.close();
  }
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
      return () => {};
    },
  };
}

async function call(router, method, urlPath, body) {
  const res = makeRes();
  const headers = { host: 'localhost:3080', 'content-type': 'application/json' };
  const req = body === undefined
    ? { method, url: urlPath, headers }
    : { method, url: urlPath, headers, async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body), 'utf8'); } };
  await router.handler(req, res);
  return res;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function noteFile(paperId) {
  return path.join(kbPath, 'zotero', 'notes', `${paperId}.md`);
}

async function main() {
  // ---- 路径探测 ----------------------------------------------------------
  assert.equal(resolveZoteroDir('~/Zotero'), path.join(os.homedir(), 'Zotero'));
  assert.equal(resolveZoteroDir(zoteroDir), path.resolve(zoteroDir));
  const savedEnv = process.env[ZOTERO_DIR_ENV];
  process.env[ZOTERO_DIR_ENV] = zoteroDir;
  try {
    assert.equal(resolveZoteroDir(''), path.resolve(zoteroDir), 'env var should be the default');
  } finally {
    if (savedEnv === undefined) delete process.env[ZOTERO_DIR_ENV];
    else process.env[ZOTERO_DIR_ENV] = savedEnv;
  }

  createZoteroFixture();
  fs.mkdirSync(kbPath, { recursive: true });

  // ---- state.batch：一批只落盘一次（同步 / 异步 / 嵌套 / 无写入 / 抛错） ----
  {
    const batchDir = path.join(tmpRoot, 'data-batch');
    const batchState = createState({ dataDir: batchDir, logger });
    const originalFsync = fs.fsyncSync;
    let fsyncs = 0;
    fs.fsyncSync = (...args) => { fsyncs += 1; return originalFsync.apply(fs, args); };
    try {
      fsyncs = 0;
      batchState.batch(() => {
        batchState.markRead('p1');
        batchState.markRead('p2');
      });
      assert.equal(fsyncs, 1, 'sync batch must flush exactly once');
      assert.deepEqual(
        JSON.parse(fs.readFileSync(path.join(batchDir, 'state.json'), 'utf8')).read,
        ['p1', 'p2'],
      );

      fsyncs = 0;
      await batchState.batch(async () => {
        batchState.markRead('p3');
        await sleep(5);
        batchState.markRead('p4');
      });
      assert.equal(fsyncs, 1, 'async batch must flush exactly once after it settles');

      fsyncs = 0;
      batchState.batch(() => {
        batchState.batch(() => batchState.markRead('p5'));
        batchState.markRead('p6');
      });
      assert.equal(fsyncs, 1, 'nested batches must only flush at the outermost level');

      fsyncs = 0;
      batchState.batch(() => {});
      assert.equal(fsyncs, 0, 'a batch without writes must not fsync');

      fsyncs = 0;
      assert.throws(() => batchState.batch(() => {
        batchState.markRead('p7');
        throw new Error('boom');
      }), /boom/);
      assert.equal(fsyncs, 1, 'a throwing batch must still persist writes before rethrowing');
    } finally {
      fs.fsyncSync = originalFsync;
      batchState.flush();
    }
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(batchDir, 'state.json'), 'utf8')).read,
      ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'],
    );
  }

  // ---- scanZotero --------------------------------------------------------
  const scan = await scanZotero(zoteroDir);
  assert.equal(scan.found, true);
  assert.equal(scan.zoteroDir, path.resolve(zoteroDir));
  assert.equal(scan.stats.papers, 2, 'recycle-bin item and path-traversal key must not be counted as papers');
  assert.equal(scan.stats.withPdf, 1);
  assert.equal(scan.stats.collections, 2);
  assert.equal(scan.stats.annotations, 2);
  assert.equal(scan.stats.notes, 1);
  assert.equal(scan.stats.trash, 1);
  assert.equal(scan.collections.length, 2);
  const child = scan.collections.find((entry) => entry.key === 'CHILDCOL');
  assert.equal(child.parentKey, 'ROOTCOLL');
  assert.equal(child.itemCount, 2);
  assert.equal(scan.collectionTree[0].children[0].key, 'CHILDCOL');
  await assert.rejects(scanZotero(path.join(tmpRoot, 'missing')), (error) => error.code === 'zotero_not_found');
  assert.equal(mapZoteroColor('#ffd400'), 'yellow');
  assert.equal(mapZoteroColor('#2ea8e5'), 'blue');
  assert.equal(mapZoteroColor(''), 'yellow');

  // ---- HTTP 全流程：scan -> start -> status ------------------------------
  const state = createState({ dataDir, logger });
  const webServer = makeWebServer();
  const service = {
    kbPath,
    state,
    ai: {
      available: () => false,
      modelLabel: () => null,
      translate: async () => { throw new Error('no ai'); },
      guide: async () => { throw new Error('no ai'); },
    },
  };
  const dispose = registerRoutes({ webServer, service, logger });
  const router = webServer.routes[0];
  assert.equal(router.path, ROUTE_PREFIX);
  const base = ROUTE_PREFIX;

  let res = await call(router, 'POST', `${base}/import/zotero/scan`, { zoteroDir });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json.data.found, true);
  assert.equal(res.json.data.stats.papers, 2);

  res = await call(router, 'POST', `${base}/import/zotero/scan`, { zoteroDir: path.join(tmpRoot, 'missing') });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json.data.found, false);

  res = await call(router, 'POST', `${base}/import/zotero/start`, {
    zoteroDir,
    options: { pdfMode: 'copy', importCollections: true, importAnnotations: true },
  });
  assert.equal(res.statusCode, 200);
  const jobId = res.json.data.jobId;
  assert.ok(jobId, 'start must return a jobId');

  let statusBody = null;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const statusRes = await call(router, 'GET', `${base}/import/zotero/status?jobId=${encodeURIComponent(jobId)}`);
    assert.equal(statusRes.statusCode, 200);
    statusBody = statusRes.json.data;
    if (statusBody.status !== 'running') break;
    await sleep(25);
  }
  assert.equal(statusBody.status, 'done', JSON.stringify(statusBody));
  assert.equal(statusBody.total, 2);
  assert.equal(statusBody.processed, 2);
  assert.equal(statusBody.imported, 2);
  assert.equal(statusBody.skipped, 0);
  assert.equal(statusBody.failed, 0);
  assert.equal(statusBody.summary.annotations, 2);
  assert.equal(statusBody.summary.collections, 2);
  assert.equal(statusBody.summary.pdfs, 1);

  // ---- 首次导入落盘结果 --------------------------------------------------
  const noteA = noteFile('zot-AAAA1111');
  const noteB = noteFile('zot-BBBB2222');
  assert.ok(fs.existsSync(noteA));
  assert.ok(fs.existsSync(noteB));
  const contentA = fs.readFileSync(noteA, 'utf8');
  assert.match(contentA, /zoteroKey: "AAAA1111"/);
  assert.match(contentA, /source: "\.\.\/raw\/zot-AAAA1111\.pdf"/);
  assert.match(contentA, /title: "Paper One"/);
  assert.ok(fs.existsSync(path.join(kbPath, 'zotero', 'raw', 'zot-AAAA1111.pdf')));
  assert.equal(fs.readFileSync(path.join(kbPath, 'zotero', 'raw', 'zot-AAAA1111.pdf')).subarray(0, 4).toString('latin1'), '%PDF');

  const collections = state.listCollections();
  assert.deepEqual(collections.map((entry) => entry.id).sort(), ['zot-CHILDCOL', 'zot-ROOTCOLL']);
  assert.equal(collections.find((entry) => entry.id === 'zot-CHILDCOL').parentId, 'zot-ROOTCOLL');
  assert.deepEqual(state.collectionsOfPaper('zot-AAAA1111').sort(), ['zot-CHILDCOL', 'zot-ROOTCOLL']);
  assert.deepEqual(state.collectionsOfPaper('zot-BBBB2222'), ['zot-CHILDCOL']);

  const highlights = state.listHighlights('zot-AAAA1111');
  assert.equal(highlights.length, 2);
  assert.equal(highlights[0].page, 1);
  assert.equal(highlights[0].color, 'yellow');
  assert.equal(highlights[1].color, 'blue');
  assert.equal(highlights[1].page, 3);
  assert.equal(highlights[0].bbox.origin, 'pdf-bottom-left');
  assert.equal(highlights[0].bbox.rects.length, 2);

  // ---- pdfMode=symlink + 指定集合：只迁 CHILDCOL，但父集合也要建出来 ------
  {
    const symlinkKb = path.join(tmpRoot, 'kb-symlink');
    const symlinkState = createState({ dataDir: path.join(tmpRoot, 'data-symlink'), logger });
    const symlinkSummary = await importFromZotero({
      zoteroDir, kbPath: symlinkKb, state: symlinkState, logger,
      options: { pdfMode: 'symlink', collectionKeys: ['CHILDCOL'], importAnnotations: false },
    });
    assert.equal(symlinkSummary.imported, 2);
    assert.equal(symlinkSummary.annotations, 0);
    const symlinkPdf = path.join(symlinkKb, 'zotero', 'raw', 'zot-AAAA1111.pdf');
    assert.equal(fs.lstatSync(symlinkPdf).isSymbolicLink(), true, 'pdfMode=symlink must create a symlink');
    assert.equal(path.resolve(path.dirname(symlinkPdf), fs.readlinkSync(symlinkPdf)),
      path.resolve(zoteroDir, 'storage', 'PDFAAAA1', 'paper.pdf'));
    assert.deepEqual(symlinkState.listCollections().map((entry) => entry.id).sort(), ['zot-CHILDCOL', 'zot-ROOTCOLL']);
    symlinkState.flush();
  }

  // ---- 只勾父集合：子集合也要建出来，子集合论文归属不能丢 ----------------
  {
    const parentKb = path.join(tmpRoot, 'kb-parent');
    const parentState = createState({ dataDir: path.join(tmpRoot, 'data-parent'), logger });
    const parentSummary = await importFromZotero({
      zoteroDir, kbPath: parentKb, state: parentState, logger,
      options: { collectionKeys: ['ROOTCOLL'], pdfMode: 'copy', importAnnotations: false },
    });
    assert.equal(parentSummary.imported, 2, 'parent collection scope must include child collection papers');
    assert.equal(parentSummary.collections, 2, 'child collection must be created when parent is selected');
    const parentCollections = parentState.listCollections();
    assert.deepEqual(parentCollections.map((entry) => entry.id).sort(), ['zot-CHILDCOL', 'zot-ROOTCOLL']);
    assert.equal(parentCollections.find((entry) => entry.id === 'zot-CHILDCOL').parentId, 'zot-ROOTCOLL');
    assert.equal(parentState.collectionCounts()['zot-ROOTCOLL'], 1);
    assert.equal(parentState.collectionCounts()['zot-CHILDCOL'], 2);
    assert.deepEqual(parentState.collectionsOfPaper('zot-AAAA1111').sort(), ['zot-CHILDCOL', 'zot-ROOTCOLL']);
    assert.deepEqual(parentState.collectionsOfPaper('zot-BBBB2222'), ['zot-CHILDCOL']);
    parentState.flush();
  }

  // ---- 重复导入：跳过笔记，只补「新增」的高亮 ----------------------------
  // 模拟用户在 Zotero 里又标了一句：第二次迁移应该只加这 1 条。
  {
    const db = new DatabaseSync(path.join(zoteroDir, 'zotero.sqlite'));
    try {
      db.exec(`
        INSERT INTO items (itemID, itemTypeID, key, version) VALUES (8, 4, 'ANN00003', 0);
        INSERT INTO itemAnnotations VALUES
          (8, 4, 1, 'third highlight', 'new note', '#5fb236', '2', '00002',
           '{"pageIndex":1,"rects":[[20,30,40,50]]}');
      `);
    } finally {
      db.close();
    }
  }
  const statBefore = fs.statSync(noteA);
  const second = await importFromZotero({
    zoteroDir, kbPath, state, logger, options: { extractText: true },
  });
  assert.equal(second.imported, 0);
  assert.equal(second.skipped, 2);
  assert.equal(second.failed, 0);
  assert.equal(second.annotations, 1, 'only the newly added highlight should be imported');
  assert.equal(second.annotationsSkipped, 2);
  assert.equal(second.collections, 2);
  assert.equal(fs.readFileSync(noteA, 'utf8'), contentA, 'second import must not rewrite notes');
  assert.equal(fs.statSync(noteA).mtimeMs, statBefore.mtimeMs, 'note mtime must stay untouched');
  const highlightsAfter = state.listHighlights('zot-AAAA1111');
  assert.equal(highlightsAfter.length, 3);
  assert.equal(highlightsAfter.find((entry) => entry.id === 'zot-ANN00003')?.color, 'green');
  assert.equal(state.listCollections().length, 2);
  const extractedText = path.join(kbPath, '_raw', 'text', 'zot-AAAA1111.txt');
  if (fs.existsSync(extractedText)) {
    assert.match(fs.readFileSync(extractedText, 'utf8'), /=== \[page 1\] ===/);
  }

  // ---- 未知任务 / 非法路径 ------------------------------------------------
  res = await call(router, 'GET', `${base}/import/zotero/status?jobId=not-a-job`);
  assert.equal(res.statusCode, 404);
  res = await call(router, 'POST', `${base}/import/zotero/start`, { zoteroDir: path.join(tmpRoot, 'missing') });
  assert.equal(res.statusCode, 404);
  assert.equal(res.json.error.code, 'zotero_not_found');

  dispose();
  state.flush();
}

try {
  await main();
  console.log('zotero tests passed');
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

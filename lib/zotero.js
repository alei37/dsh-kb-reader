/**
 * lib/zotero.js — 本地 Zotero 只读迁移引擎。
 *
 * 设计约束：
 * 1. 绝不直接打开用户的 zotero.sqlite：先把库文件（含 WAL/SHM）复制到
 *    os.tmpdir() 的唯一目录，再用 node:sqlite 的 readOnly 连接读取，读完删掉。
 * 2. 写操作只发生在 Lectero 自己的 kbPath / state 里：笔记文件原子 rename，
 *    PDF 复制或软链，集合/高亮写 state。
 * 3. 幂等：笔记 frontmatter 里的 zoteroKey 是去重键。第二次迁移只补集合、
 *    补新增高亮，不重写已有笔记。
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';

import { parseFrontmatter } from './kb.js';

const execFileAsync = promisify(execFile);

// Zotero 的 item/collection/attachment key 正常是 8 位大写字母数字。
// key 会拼进笔记文件名（zot-<key>.md）和 PDF 路径，必须先过白名单；
// 数据库损坏或被构造时，'../..' 之类不能变成目录穿越。
const ZOTERO_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;

function safeZoteroKey(value) {
  const key = String(value == null ? '' : value).trim();
  return ZOTERO_KEY_RE.test(key) ? key : '';
}

function assertInside(baseDir, target) {
  const rel = path.relative(path.resolve(baseDir), path.resolve(target));
  if (rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel))) return true;
  throw new Error('目标路径越出文献库目录');
}

export const ZOTERO_DIR_ENV = 'LECTERO_ZOTERO_DIR';
export const DEFAULT_ZOTERO_DIR = '~/Zotero';
const PAGE_TYPES = new Set(['attachment', 'note', 'annotation', 'collection', 'search']);
// Zotero 7 的 itemAnnotations.type 是整数枚举（1=highlight, 5=underline），
// 老数据/测试里也可能直接写字符串；两种都认。
const ANNOTATION_TYPE_NAMES = new Map([[1, 'highlight'], [5, 'underline']]);
const MAX_ANNOTATION_QUOTE = 600;
const MAX_ANNOTATION_NOTE = 4000;
const TEXT_EXTRACT_MAX_BUFFER = 64 * 1024 * 1024;

/**
 * node:sqlite 在 Node 22.5 才加入，且早期版本要 --experimental-sqlite。
 * 这里延迟到真正迁移时再加载：老 Node 上插件照常启动，只是 Zotero 迁移
 * 返回一个可读的错误，而不是把整个 Host 拖崩。
 */
let sqliteModulePromise = null;

async function loadSqlite() {
  if (!sqliteModulePromise) {
    sqliteModulePromise = import('node:sqlite').catch((error) => {
      sqliteModulePromise = null;
      throw new ZoteroError(
        'zotero_unavailable',
        `当前 Node（${process.version}）不支持 node:sqlite，请把 Node 升级到 22.13+ 后再试`,
        { cause: error?.message || String(error) },
      );
    });
  }
  return sqliteModulePromise;
}

export class ZoteroError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'ZoteroError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asText(value) {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}

function asNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function compact(value) {
  return asText(value).replace(/\s+/g, ' ').trim();
}

/** 展开 `~` 并解析成绝对路径；空值用默认目录。 */
export function resolveZoteroDir(input) {
  const raw = asText(input).trim() || asText(process.env[ZOTERO_DIR_ENV]).trim() || DEFAULT_ZOTERO_DIR;
  const expanded = raw === '~' ? os.homedir()
    : raw.startsWith('~/') || raw.startsWith('~\\') ? path.join(os.homedir(), raw.slice(2))
      : raw;
  return path.resolve(expanded);
}

// 语义化别名：有的调用方习惯叫 detectZoteroDir。
export const detectZoteroDir = resolveZoteroDir;

export function zoteroDbPath(zoteroDir) {
  return path.join(resolveZoteroDir(zoteroDir), 'zotero.sqlite');
}

/** 目录是否像一个 Zotero 数据目录（只校验 zotero.sqlite 存在，不打开它）。 */
export function hasZoteroDatabase(zoteroDir) {
  try {
    return fs.statSync(zoteroDbPath(zoteroDir)).isFile();
  } catch {
    return false;
  }
}

function tableExists(db, name) {
  try {
    const row = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name);
    return Boolean(row);
  } catch {
    return false;
  }
}

function columnsOf(db, table) {
  try {
    return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name));
  } catch {
    return new Set();
  }
}

function rows(db, sql, ...params) {
  return db.prepare(sql).all(...params);
}

function row(db, sql, ...params) {
  return db.prepare(sql).get(...params);
}

/**
 * 复制 zotero.sqlite（以及 -wal/-shm/-journal）到临时目录后只读打开。
 * 复制期间 Zotero 可能仍在写；这是业界常见的「尽量一致」快照方案：WAL/SHM
 * 一起复制，SQLite 打开时能回放已提交事务。
 */
async function withSnapshot(zoteroDir, fn) {
  const dir = resolveZoteroDir(zoteroDir);
  const source = path.join(dir, 'zotero.sqlite');
  let stat;
  try {
    stat = await fsp.stat(source);
  } catch {
    throw new ZoteroError('zotero_not_found', `未找到 Zotero 数据库：${source}`);
  }
  if (!stat.isFile()) throw new ZoteroError('zotero_not_found', `Zotero 数据库不是文件：${source}`);

  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'lectero-zotero-'));
  const target = path.join(tmpDir, 'zotero.sqlite');
  try {
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      const from = source + suffix;
      try {
        await fsp.copyFile(from, target + suffix);
      } catch (error) {
        if (suffix === '' || error?.code !== 'ENOENT') {
          if (suffix === '') throw error;
        }
      }
    }
    let db;
    try {
      const { DatabaseSync } = await loadSqlite();
      db = new DatabaseSync(target, { readOnly: true });
    } catch (error) {
      throw new ZoteroError('zotero_unreadable', `无法只读打开 Zotero 数据库：${error?.message || error}`, { zoteroDir: dir });
    }
    try {
      return await fn(db, { zoteroDir: dir, snapshotPath: target });
    } finally {
      try { db.close(); } catch { /* ignore */ }
    }
  } finally {
    try { await fsp.rm(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

// ---------------------------------------------------------------------------
// 读取库结构
// ---------------------------------------------------------------------------

function readDeletedItemIds(db, hasDeleted) {
  const set = new Set();
  if (!hasDeleted) return set;
  for (const entry of rows(db, 'SELECT itemID FROM deletedItems')) set.add(asNumber(entry.itemID, -1));
  return set;
}

function readDeletedCollectionIds(db) {
  const set = new Set();
  if (!tableExists(db, 'deletedCollections')) return set;
  try {
    for (const entry of rows(db, 'SELECT collectionID FROM deletedCollections')) set.add(asNumber(entry.collectionID, -1));
  } catch { /* 老版本没有这张表 */ }
  return set;
}

/**
 * 一次性读出 scan/import 都需要的最小结构，避免两条路径各写一遍 SQL。
 * 返回的对象全部是普通 JS 值，数据库连接随快照关闭后仍可用。
 */
function readLibrarySnapshot(db) {
  if (!tableExists(db, 'items')) throw new ZoteroError('zotero_schema', '不是有效的 Zotero 数据库（缺少 items 表）');
  if (!tableExists(db, 'itemTypes')) throw new ZoteroError('zotero_schema', '不是有效的 Zotero 数据库（缺少 itemTypes 表）');

  const deletedItems = readDeletedItemIds(db, tableExists(db, 'deletedItems'));
  const deletedCollections = readDeletedCollectionIds(db);

  const typeRows = rows(db, 'SELECT itemTypeID, typeName FROM itemTypes');
  const typeById = new Map(typeRows.map((entry) => [asNumber(entry.itemTypeID), asText(entry.typeName)]));

  const itemColumns = columnsOf(db, 'items');
  const versionSelect = itemColumns.has('version') ? 'version' : 'NULL AS version';
  const itemRows = rows(db, `SELECT itemID, key, itemTypeID, ${versionSelect} FROM items`);
  const items = [];
  for (const entry of itemRows) {
    const itemID = asNumber(entry.itemID, -1);
    const typeName = typeById.get(asNumber(entry.itemTypeID)) || '';
    if (itemID < 0 || deletedItems.has(itemID) || PAGE_TYPES.has(typeName.toLowerCase())) continue;
    const key = safeZoteroKey(entry.key);
    if (!key) continue;
    items.push({
      itemID,
      key,
      typeName: typeName || 'article',
      version: asNumber(entry.version, 0),
    });
  }
  const itemById = new Map(items.map((entry) => [entry.itemID, entry]));

  // 集合树：只保留非回收站集合和可解析的父引用。
  const collections = [];
  if (tableExists(db, 'collections')) {
    const collectionRows = rows(db, 'SELECT collectionID, collectionName, parentCollectionID, key FROM collections');
    const byId = new Map();
    for (const entry of collectionRows) {
      const collectionID = asNumber(entry.collectionID, -1);
      if (collectionID < 0 || deletedCollections.has(collectionID)) continue;
      const key = safeZoteroKey(entry.key) || `col-${collectionID}`;
      byId.set(collectionID, {
        collectionID,
        key,
        name: compact(entry.collectionName) || key,
        parentCollectionID: entry.parentCollectionID == null ? null : asNumber(entry.parentCollectionID),
      });
    }
    for (const entry of byId.values()) {
      const parent = entry.parentCollectionID == null ? null : byId.get(entry.parentCollectionID);
      collections.push({
        key: entry.key,
        name: entry.name,
        parentKey: parent ? parent.key : null,
      });
    }
  }
  collections.sort((a, b) => a.name.localeCompare(b.name, 'zh'));

  // 集合 ↔ 文献：拦掉回收站文献和已删除集合。
  const collectionItems = [];
  if (tableExists(db, 'collectionItems')) {
    const collectionIdByKey = new Map();
    if (tableExists(db, 'collections')) {
      for (const entry of rows(db, 'SELECT collectionID, key FROM collections')) {
        collectionIdByKey.set(asNumber(entry.collectionID), safeZoteroKey(entry.key) || `col-${asNumber(entry.collectionID)}`);
      }
    }
    for (const entry of rows(db, 'SELECT collectionID, itemID FROM collectionItems')) {
      const collectionKey = collectionIdByKey.get(asNumber(entry.collectionID));
      const itemID = asNumber(entry.itemID, -1);
      if (!collectionKey || !itemById.has(itemID)) continue;
      collectionItems.push({ collectionKey, itemID });
    }
  }

  // PDF 附件：一个父条目可能有多份 PDF，取第一份能解析出路径的。
  // real Zotero 里高亮 itemAnnotations.parentItemID 指向的是 PDF 附件（不是
  // 顶层文献），所以这里同时记一张「附件 → 文献」的反查表。
  const attachmentsByParent = new Map();
  const attachmentOwner = new Map();
  if (tableExists(db, 'itemAttachments')) {
    const attachmentColumns = columnsOf(db, 'itemAttachments');
    const contentTypeSelect = attachmentColumns.has('contentType') ? 'a.contentType' : 'NULL AS contentType';
    const attachmentRows = rows(db, `
      SELECT a.itemID AS itemID, a.parentItemID AS parentItemID,
             ${contentTypeSelect}, a.path AS path, ai.key AS attachmentKey
      FROM itemAttachments a
      LEFT JOIN items ai ON ai.itemID = a.itemID
    `);
    for (const entry of attachmentRows) {
      const parentItemID = asNumber(entry.parentItemID, -1);
      if (!itemById.has(parentItemID) || deletedItems.has(asNumber(entry.itemID, -1))) continue;
      const contentType = asText(entry.contentType).toLowerCase();
      const rawPath = asText(entry.path);
      if (contentType !== 'application/pdf' && !/\.pdf$/i.test(rawPath)) continue;
      attachmentOwner.set(asNumber(entry.itemID, -1), parentItemID);
      const list = attachmentsByParent.get(parentItemID) || [];
      list.push({
        itemID: asNumber(entry.itemID, -1),
        key: safeZoteroKey(entry.attachmentKey) || `att-${entry.itemID}`,
        contentType: asText(entry.contentType),
        path: rawPath,
      });
      attachmentsByParent.set(parentItemID, list);
    }
  }

  // 高亮/下划线。pageIndex 在 position JSON 里，是 0 基。
  const annotationsByParent = new Map();
  let annotationCount = 0;
  if (tableExists(db, 'itemAnnotations')) {
    const annotationColumns = columnsOf(db, 'itemAnnotations');
    const pageLabelSelect = annotationColumns.has('pageLabel') ? 'an.pageLabel' : 'NULL AS pageLabel';
    const sortIndexSelect = annotationColumns.has('sortIndex') ? 'an.sortIndex' : 'NULL AS sortIndex';
    const annotationRows = rows(db, `
      SELECT an.itemID AS itemID, an.parentItemID AS parentItemID, an.type AS type,
             an.text AS text, an.comment AS comment, an.color AS color,
             ${pageLabelSelect}, ${sortIndexSelect}, an.position AS position,
             ai.key AS annotationKey
      FROM itemAnnotations an
      LEFT JOIN items ai ON ai.itemID = an.itemID
    `);
    for (const entry of annotationRows) {
      const parentItemID = asNumber(entry.parentItemID, -1);
      const itemID = asNumber(entry.itemID, -1);
      if (deletedItems.has(itemID)) continue;
      // Zotero 7：高亮的父亲是 PDF 附件；兜底也接受直接挂顶层文献的旧数据。
      const ownerItemID = itemById.has(parentItemID) ? parentItemID : attachmentOwner.get(parentItemID);
      if (!ownerItemID || !itemById.has(ownerItemID)) continue;
      const type = normalizeAnnotationType(entry.type);
      if (!type) continue;
      const annotation = parseAnnotation(entry, type);
      const list = annotationsByParent.get(ownerItemID) || [];
      list.push(annotation);
      annotationsByParent.set(ownerItemID, list);
      annotationCount += 1;
    }
  }

  let noteCount = 0;
  if (tableExists(db, 'itemNotes')) {
    for (const entry of rows(db, 'SELECT itemID FROM itemNotes')) {
      const itemID = asNumber(entry.itemID, -1);
      if (itemID >= 0 && !deletedItems.has(itemID)) noteCount += 1;
    }
  }

  return {
    items,
    itemById,
    collections,
    collectionItems,
    attachmentsByParent,
    annotationsByParent,
    annotationCount,
    noteCount,
    deletedCount: deletedItems.size,
  };
}

function normalizeAnnotationType(raw) {
  if (typeof raw === 'number') return ANNOTATION_TYPE_NAMES.get(raw) || null;
  const text = asText(raw).toLowerCase();
  if (text === 'highlight' || text === '1') return 'highlight';
  if (text === 'underline' || text === '5') return 'underline';
  return null;
}

function parseRects(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const rect of value) {
    if (Array.isArray(rect) && rect.length >= 4) {
      const [x1, y1, x2, y2] = rect.map((n) => Number(n));
      if ([x1, y1, x2, y2].every(Number.isFinite)) out.push([x1, y1, x2, y2]);
    } else if (isRecord(rect)) {
      const x1 = Number(rect.xMin ?? rect.x1);
      const y1 = Number(rect.yMin ?? rect.y1);
      const x2 = Number(rect.xMax ?? rect.x2);
      const y2 = Number(rect.yMax ?? rect.y2);
      if ([x1, y1, x2, y2].every(Number.isFinite)) out.push([x1, y1, x2, y2]);
    }
  }
  return out;
}

function parsePosition(raw) {
  if (isRecord(raw)) return raw;
  if (Buffer.isBuffer(raw)) return JSON.parse(raw.toString('utf8'));
  if (typeof raw === 'string' && raw.trim() !== '') return JSON.parse(raw);
  return {};
}

function pageIndexFromLabel(label) {
  const match = /(\d+)\s*$/.exec(asText(label).trim());
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isInteger(n) && n >= 1 ? n - 1 : null;
}

function parseAnnotation(entry, type) {
  let position = {};
  try { position = parsePosition(entry.position); } catch { position = {}; }
  let pageIndex = Number.isInteger(Number(position.pageIndex)) ? Number(position.pageIndex) : null;
  if (pageIndex === null || pageIndex < 0) pageIndex = pageIndexFromLabel(entry.pageLabel);
  const rects = parseRects(position.rects);
  return {
    itemID: asNumber(entry.itemID, -1),
    key: asText(entry.annotationKey).trim() || `ann-${entry.itemID}`,
    type,
    quote: asText(entry.text).slice(0, MAX_ANNOTATION_QUOTE),
    note: asText(entry.comment).slice(0, MAX_ANNOTATION_NOTE),
    color: asText(entry.color),
    page: (pageIndex === null ? 0 : pageIndex) + 1,
    rects,
    sortIndex: asText(entry.sortIndex),
  };
}

// ---------------------------------------------------------------------------
// 扫描（预览）
// ---------------------------------------------------------------------------

function buildCollectionTree(collections, itemCounts) {
  const byKey = new Map(collections.map((entry) => [entry.key, entry]));
  const children = new Map();
  const roots = [];
  for (const entry of collections) {
    const parentExists = entry.parentKey && byKey.has(entry.parentKey) && entry.parentKey !== entry.key;
    if (parentExists) {
      const list = children.get(entry.parentKey) || [];
      list.push(entry.key);
      children.set(entry.parentKey, list);
    } else {
      roots.push(entry.key);
    }
  }
  const visited = new Set();
  const build = (key) => {
    if (visited.has(key)) return null;
    visited.add(key);
    const entry = byKey.get(key);
    return {
      key: entry.key,
      name: entry.name,
      itemCount: itemCounts.get(entry.key) || 0,
      children: (children.get(key) || [])
        .map((childKey) => build(childKey))
        .filter(Boolean),
    };
  };
  return roots.map((key) => build(key)).filter(Boolean);
}

function buildScanResult(zoteroDir, snapshot) {
  const itemCounts = new Map();
  const topIds = new Set(snapshot.items.map((entry) => entry.itemID));
  for (const relation of snapshot.collectionItems) {
    if (!topIds.has(relation.itemID)) continue;
    itemCounts.set(relation.collectionKey, (itemCounts.get(relation.collectionKey) || 0) + 1);
  }
  const collections = snapshot.collections.map((entry) => ({
    key: entry.key,
    name: entry.name,
    parentKey: entry.parentKey,
    itemCount: itemCounts.get(entry.key) || 0,
  }));
  const withPdf = Array.from(snapshot.attachmentsByParent.keys()).filter((itemID) => topIds.has(itemID)).length;
  const stats = {
    papers: snapshot.items.length,
    paperCount: snapshot.items.length,
    items: snapshot.items.length,
    withPdf,
    withPdfCount: withPdf,
    collections: collections.length,
    collectionCount: collections.length,
    annotations: snapshot.annotationCount,
    annotationCount: snapshot.annotationCount,
    notes: snapshot.noteCount,
    noteCount: snapshot.noteCount,
    trash: snapshot.deletedCount,
  };
  return {
    zoteroDir,
    found: true,
    stats,
    // 兼容不同调用方的命名习惯；stats 是权威结构。
    paperCount: stats.papers,
    withPdfCount: stats.withPdf,
    annotationCount: stats.annotations,
    noteCount: stats.notes,
    collections,
    collectionTree: buildCollectionTree(collections, itemCounts),
  };
}

/** 快速扫描：文献数、含 PDF 数、集合树、高亮数、笔记数。 */
export async function scanZotero(zoteroDir, { logger } = {}) {
  const dir = resolveZoteroDir(zoteroDir);
  if (!hasZoteroDatabase(dir)) {
    throw new ZoteroError('zotero_not_found', `未找到 Zotero 数据目录：${dir}（缺少 zotero.sqlite）`);
  }
  try {
    return await withSnapshot(dir, (db, meta) => buildScanResult(meta.zoteroDir, readLibrarySnapshot(db)));
  } catch (error) {
    if (logger?.warn) logger.warn('[lectero] Zotero 扫描失败', error?.message || error);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// 迁移
// ---------------------------------------------------------------------------

function normalizeOptions(options) {
  const raw = isRecord(options) ? options : {};
  const collectionKeys = Array.isArray(raw.collectionKeys)
    ? Array.from(new Set(raw.collectionKeys.map((key) => asText(key).trim()).filter(Boolean)))
    : [];
  return {
    collectionKeys,
    pdfMode: raw.pdfMode === 'symlink' ? 'symlink' : 'copy',
    importCollections: raw.importCollections !== false,
    importAnnotations: raw.importAnnotations !== false,
    extractText: raw.extractText === true,
  };
}

/** state.batch 是 0.5.0 才有的批量落盘；mock state 没有时退回直接执行。 */
function withStateBatch(state, fn) {
  if (state && typeof state.batch === 'function') return state.batch(fn);
  return fn();
}

/** 同步版：mock state / 老版本没有 batch 时直接执行。 */
function batchStateSync(state, fn) {
  if (state && typeof state.batch === 'function') return state.batch(fn);
  return fn();
}

function yamlScalar(value) {
  return JSON.stringify(compact(value));
}

function yamlArray(values) {
  return JSON.stringify(values.map((value) => compact(value)).filter(Boolean));
}

const TYPE_MAP = new Map([
  ['journalarticle', 'article'],
  ['magazinearticle', 'article'],
  ['newspaperarticle', 'article'],
  ['book', 'book'],
  ['booksection', 'chapter'],
  ['conferencepaper', 'conference'],
  ['thesis', 'thesis'],
  ['report', 'report'],
  ['webpage', 'web'],
  ['manuscript', 'manuscript'],
]);

function mapItemType(typeName) {
  return TYPE_MAP.get(asText(typeName).toLowerCase()) || 'article';
}

function noteBody(metadata) {
  const lines = [`# ${metadata.title}`, '', '> 从 Zotero 本地库迁移（只读导入）。'];
  if (metadata.summary) lines.push('', '## 摘要', '', metadata.summary);
  return lines.join('\n') + '\n';
}

function buildNoteContent(metadata, sourceRel) {
  const lines = ['---'];
  lines.push(`id: ${metadata.id}`);
  lines.push(`title: ${yamlScalar(metadata.title)}`);
  lines.push(`authors: ${yamlArray(metadata.authors)}`);
  if (metadata.year) lines.push(`year: ${metadata.year}`);
  lines.push(`type: ${metadata.type}`);
  if (metadata.journal) lines.push(`journal: ${yamlScalar(metadata.journal)}`);
  if (metadata.doi) lines.push(`doi: ${yamlScalar(metadata.doi)}`);
  if (metadata.tags.length > 0) lines.push(`tags: ${yamlArray(metadata.tags)}`);
  if (metadata.summary) lines.push(`summary: ${yamlScalar(metadata.summary)}`);
  lines.push(`source: ${sourceRel == null ? 'null' : yamlScalar(sourceRel)}`);
  lines.push(`zoteroKey: ${yamlScalar(metadata.zoteroKey)}`);
  lines.push(`zoteroItemType: ${yamlScalar(metadata.zoteroItemType)}`);
  if (metadata.zoteroVersion) lines.push(`zoteroVersion: ${metadata.zoteroVersion}`);
  lines.push('---', '', noteBody(metadata));
  return lines.join('\n');
}

async function writeFileAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  await fsp.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(filePath)}.${randomUUID()}.tmp`);
  try {
    await fsp.writeFile(tmp, content, { encoding: 'utf8', mode: 0o600 });
    await fsp.rename(tmp, filePath);
  } finally {
    try { await fsp.unlink(tmp); } catch { /* already renamed */ }
  }
}

/** 扫描 kbPath 下所有 notes/*.md，按 frontmatter.zoteroKey 建索引。 */
function collectExistingZoteroNotes(kbPath) {
  const byZoteroKey = new Map();
  const byId = new Map();
  const skipDirs = new Set(['.git', 'node_modules', '_raw', '.preview']);
  const visit = (dir, depth) => {
    if (depth > 8) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (!entry.isDirectory() || skipDirs.has(entry.name) || entry.name.startsWith('.')) continue;
      const child = path.join(dir, entry.name);
      if (entry.name === 'notes') {
        let files;
        try { files = fs.readdirSync(child, { withFileTypes: true }); } catch { continue; }
        for (const file of files) {
          if (!file.isFile() || !file.name.endsWith('.md')) continue;
          const notePath = path.join(child, file.name);
          let parsed;
          try { parsed = parseFrontmatter(fs.readFileSync(notePath, 'utf8')); } catch { continue; }
          const fields = parsed.fields || {};
          const zoteroKey = asText(fields.zoteroKey).trim();
          const id = asText(fields.id).trim() || file.name.slice(0, -3);
          if (zoteroKey) byZoteroKey.set(zoteroKey, { id, notePath });
          byId.set(id, { zoteroKey, notePath });
        }
        continue;
      }
      visit(child, depth + 1);
    }
  };
  visit(kbPath, 0);
  return { byZoteroKey, byId };
}

function loadFields(db, itemID) {
  if (!tableExists(db, 'itemData') || !tableExists(db, 'fields') || !tableExists(db, 'itemDataValues')) return {};
  const fields = {};
  const statement = db.prepare(`
    SELECT f.fieldName AS name, v.value AS value
    FROM itemData d
    JOIN fields f ON f.fieldID = d.fieldID
    JOIN itemDataValues v ON v.valueID = d.valueID
    WHERE d.itemID = ?
  `);
  for (const entry of statement.all(itemID)) fields[asText(entry.name)] = asText(entry.value);
  return fields;
}

function loadCreators(db, itemID) {
  if (!tableExists(db, 'itemCreators') || !tableExists(db, 'creators')) return [];
  try {
    const creatorColumns = columnsOf(db, 'creators');
    const fieldModeSelect = creatorColumns.has('fieldMode') ? 'c.fieldMode' : '0 AS fieldMode';
    const statement = db.prepare(`
      SELECT c.firstName AS firstName, c.lastName AS lastName, ${fieldModeSelect},
             ic.orderIndex AS orderIndex
      FROM itemCreators ic
      JOIN creators c ON c.creatorID = ic.creatorID
      WHERE ic.itemID = ?
      ORDER BY ic.orderIndex
    `);
    return statement.all(itemID).map((entry) => {
      const first = compact(entry.firstName);
      const last = compact(entry.lastName);
      if (asNumber(entry.fieldMode) === 1 || !last) return first || last;
      return last && first ? `${last}, ${first}` : (last || first);
    }).filter(Boolean);
  } catch {
    return [];
  }
}

function loadTags(db, itemID) {
  if (!tableExists(db, 'itemTags') || !tableExists(db, 'tags')) return [];
  try {
    const statement = db.prepare(`
      SELECT t.name AS name
      FROM itemTags it
      JOIN tags t ON t.tagID = it.tagID
      WHERE it.itemID = ?
    `);
    return statement.all(itemID).map((entry) => compact(entry.name)).filter(Boolean);
  } catch {
    return [];
  }
}

function loadMetadata(db, item, fields) {
  const year = (() => {
    const match = /(1[5-9]\d{2}|20\d{2})/.exec(asText(fields.date));
    return match ? Number(match[1]) : null;
  })();
  return {
    itemKey: item.key,
    zoteroItemType: item.typeName,
    zoteroVersion: item.version || 0,
    title: compact(fields.title) || `Zotero ${item.key}`,
    authors: (() => {
      const creators = loadCreators(db, item.itemID);
      return creators.length > 0 ? creators : [];
    })(),
    year,
    type: mapItemType(item.typeName),
    journal: compact(fields.publicationTitle || fields.bookTitle || fields.proceedingsTitle || fields.websiteTitle || fields.repository),
    doi: compact(fields.DOI),
    summary: compact(fields.abstractNote),
    tags: loadTags(db, item.itemID),
  };
}

function resolveAttachmentPath(zoteroDir, attachment) {
  const raw = asText(attachment?.path).trim();
  if (!raw || /^https?:/i.test(raw)) return null;
  if (raw.startsWith('storage:')) {
    const stored = raw.slice('storage:'.length);
    // storage: 只接受一个文件名；Zotero 的附件本身不会在 storage 里再套子目录。
    if (stored === '' || stored === '.' || stored === '..' || /[\\/]/.test(stored)) return null;
    return path.join(zoteroDir, 'storage', safeZoteroKey(attachment.key) || '', stored);
  }
  if (path.isAbsolute(raw)) return raw;
  const candidates = [
    path.join(zoteroDir, raw),
    path.join(zoteroDir, 'storage', attachment.key || '', raw),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch { /* continue */ }
  }
  return candidates[0];
}

function pickPdfAttachment(zoteroDir, attachments) {
  for (const attachment of attachments || []) {
    const resolved = resolveAttachmentPath(zoteroDir, attachment);
    if (!resolved) continue;
    try {
      if (fs.statSync(resolved).isFile()) return { ...attachment, resolvedPath: resolved };
    } catch { /* continue */ }
  }
  return null;
}

async function linkPdf(attachment, destination, mode) {
  try {
    const sourceStat = await fsp.stat(attachment.resolvedPath);
    let existing = null;
    try { existing = await fsp.lstat(destination); } catch { /* missing */ }
    if (mode === 'symlink') {
      if (existing?.isSymbolicLink()) {
        const current = await fsp.readlink(destination).catch(() => '');
        if (path.resolve(path.dirname(destination), current) === path.resolve(attachment.resolvedPath)) {
          return { linked: true, bytes: sourceStat.size };
        }
      }
      const tmp = `${destination}.${randomUUID()}.tmp`;
      await fsp.mkdir(path.dirname(destination), { recursive: true });
      await fsp.symlink(attachment.resolvedPath, tmp, 'file');
      await fsp.rename(tmp, destination);
      return { linked: true, bytes: sourceStat.size };
    }
    if (existing?.isFile() && existing.size === sourceStat.size) return { linked: true, bytes: sourceStat.size };
    const tmp = `${destination}.${randomUUID()}.tmp`;
    await fsp.mkdir(path.dirname(destination), { recursive: true });
    await fsp.copyFile(attachment.resolvedPath, tmp);
    await fsp.rename(tmp, destination);
    return { linked: true, bytes: sourceStat.size };
  } catch (error) {
    if (error?.code === 'EEXIST') return { linked: true, bytes: 0 };
    throw error;
  }
}

async function commandAvailable(command, args) {
  try {
    await execFileAsync(command, args, { timeout: 5000, windowsHide: true });
    return true;
  } catch (error) {
    return error?.code !== 'ENOENT';
  }
}

async function extractPdfText(pdfPath, textPath) {
  try {
    await fsp.stat(textPath);
    return false;
  } catch { /* needs extraction */ }
  const { stdout } = await execFileAsync('pdftotext', ['-enc', 'UTF-8', pdfPath, '-'], {
    maxBuffer: TEXT_EXTRACT_MAX_BUFFER,
    windowsHide: true,
    // 坏 PDF 可能让 pdftotext 卡住；30s 必须杀掉，否则后台迁移任务永远 running。
    timeout: 30_000,
    killSignal: 'SIGKILL',
  });
  const pages = String(stdout).split('\f');
  if (pages.length > 0 && pages[pages.length - 1].trim() === '') pages.pop();
  const content = pages.map((text, index) => `=== [page ${index + 1}] ===\n${text.trimEnd()}\n`).join('\n');
  await writeFileAtomic(textPath, content);
  return true;
}

function colorDistance(a, b) {
  return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
}

function parseHexColor(value) {
  const text = asText(value).trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(text)) {
    return [0, 1, 2].map((index) => parseInt(text[index] + text[index], 16));
  }
  if (/^[0-9a-f]{6}$/i.test(text)) {
    return [0, 2, 4].map((index) => parseInt(text.slice(index, index + 2), 16));
  }
  return null;
}

const LECTERO_COLORS = [
  ['yellow', [250, 204, 21]],
  ['red', [248, 113, 113]],
  ['green', [74, 222, 128]],
  ['blue', [96, 165, 250]],
  ['purple', [192, 132, 252]],
];

export function mapZoteroColor(value) {
  const rgb = parseHexColor(value);
  if (!rgb) return 'yellow';
  let best = LECTERO_COLORS[0];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of LECTERO_COLORS) {
    const distance = colorDistance(rgb, candidate[1]);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  return best[0];
}

function annotationBbox(annotation) {
  return {
    rects: annotation.rects,
    // PDF 原生坐标：左下角原点。阅读器据此直接走 viewport 转换，不再翻 y。
    rectsOrigin: 'pdf-bottom-left',
    origin: 'pdf-bottom-left',
    coordinateOrigin: 'bottom-left',
    coordinateSystem: 'zotero-pdf-bottom-left',
    mark: annotation.type === 'underline' ? 'underline' : 'highlight',
    zoteroKey: annotation.key,
  };
}

function collectionAncestors(collectionsByKey, key) {
  const out = [];
  const seen = new Set();
  let cursor = key;
  while (cursor && collectionsByKey.has(cursor) && !seen.has(cursor)) {
    seen.add(cursor);
    out.push(cursor);
    cursor = collectionsByKey.get(cursor).parentKey;
  }
  return out;
}

function collectionDescendants(collectionsByKey, keys) {
  const children = new Map();
  for (const entry of collectionsByKey.values()) {
    if (!entry.parentKey) continue;
    const list = children.get(entry.parentKey) || [];
    list.push(entry.key);
    children.set(entry.parentKey, list);
  }
  const out = new Set();
  const visit = (key) => {
    if (out.has(key)) return;
    out.add(key);
    for (const child of children.get(key) || []) visit(child);
  };
  for (const key of keys) visit(key);
  return out;
}

function ensureCollections(state, collectionsByKey, wantedTreeKeys) {
  const ordered = Array.from(wantedTreeKeys)
    .map((key) => ({ key, depth: collectionAncestors(collectionsByKey, key).length }))
    .sort((a, b) => a.depth - b.depth);
  let ensured = 0;
  for (const { key } of ordered) {
    const source = collectionsByKey.get(key);
    if (!source) continue;
    const id = `zot-${key}`;
    const parentSource = source.parentKey && wantedTreeKeys.has(source.parentKey)
      ? collectionsByKey.get(source.parentKey)
      : null;
    const parentId = parentSource ? `zot-${parentSource.key}` : null;
    if (state.getCollection(id)) {
      state.updateCollection(id, { name: source.name, parentId });
    } else {
      state.createCollection({ id, name: source.name, parentId });
    }
    ensured += 1;
  }
  return ensured;
}

function itemCollectionKeys(snapshot, itemID) {
  const keys = [];
  for (const relation of snapshot.collectionItems) {
    if (relation.itemID === itemID) keys.push(relation.collectionKey);
  }
  return keys;
}

/**
 * 执行迁移。
 * @param {{zoteroDir?: string, kbPath: string, state: object, options?: object,
 *          onProgress?: Function, logger?: object}} params
 */
export async function importFromZotero({ zoteroDir, kbPath, state, options, onProgress, logger } = {}) {
  if (typeof kbPath !== 'string' || kbPath.trim() === '') throw new ZoteroError('invalid_request', 'kbPath 不能为空');
  if (!state || typeof state.getCollection !== 'function') throw new ZoteroError('invalid_request', 'state 不可用');
  const dir = resolveZoteroDir(zoteroDir);
  if (!hasZoteroDatabase(dir)) throw new ZoteroError('zotero_not_found', `未找到 Zotero 数据目录：${dir}（缺少 zotero.sqlite）`);
  const opts = normalizeOptions(options);

  return withSnapshot(dir, async (db, meta) => {
    const snapshot = readLibrarySnapshot(db);
    const zoteroRoot = path.join(kbPath, 'zotero');
    const notesDir = path.join(zoteroRoot, 'notes');
    const rawDir = path.join(zoteroRoot, 'raw');
    await fsp.mkdir(notesDir, { recursive: true });
    await fsp.mkdir(rawDir, { recursive: true });

    const collectionsByKey = new Map(snapshot.collections.map((entry) => [entry.key, entry]));
    const selectedKeys = opts.collectionKeys.filter((key) => collectionsByKey.has(key));
    // 选了集合就按「所选集合 + 全部后代」取论文；注意父集合被选中时，
    // 子集合里的论文也在迁移范围内，因此子集合同样要建出来（见 wantedTreeKeys）。
    const itemScopeKeys = opts.collectionKeys.length > 0
      ? collectionDescendants(collectionsByKey, selectedKeys)
      : null;
    let wantedTreeKeys;
    if (opts.collectionKeys.length > 0) {
      // 建树需要 itemScopeKeys 里的每个集合及其全部祖先：父集合被选中时，
      // 后代子集合必须出现在 state 里，否则子集合里的论文会丢归属。
      wantedTreeKeys = new Set();
      for (const key of itemScopeKeys) {
        for (const ancestor of collectionAncestors(collectionsByKey, key)) wantedTreeKeys.add(ancestor);
      }
    } else {
      wantedTreeKeys = new Set(collectionsByKey.keys());
    }

    const candidates = snapshot.items.filter((item) => {
      if (!itemScopeKeys) return true;
      return itemCollectionKeys(snapshot, item.itemID).some((key) => itemScopeKeys.has(key));
    });

    const existing = collectExistingZoteroNotes(kbPath);
    const existingHighlightIds = new Map();
    const total = candidates.length;
    const errors = [];
    const summary = {
      total,
      imported: 0,
      skipped: 0,
      failed: 0,
      pdfs: 0,
      pdfMissing: 0,
      collections: 0,
      collectionAssignments: 0,
      annotations: 0,
      annotationsSkipped: 0,
      textExtracted: 0,
      textFailed: 0,
    };

    if (opts.importCollections && wantedTreeKeys.size > 0) {
      try {
        summary.collections = await withStateBatch(
          state,
          () => ensureCollections(state, collectionsByKey, wantedTreeKeys),
        );
      } catch (error) {
        logger?.warn?.('[lectero] Zotero 集合导入失败', error?.message || error);
      }
    }

    const pdftotextAvailable = opts.extractText ? await commandAvailable('pdftotext', ['-v']) : false;
    let processed = 0;
    const report = (extra = {}) => {
      if (typeof onProgress !== 'function') return;
      try {
        onProgress({ processed, total, ...summary, errors: errors.slice(0, 50), ...extra });
      } catch { /* 进度回调不能拖垮迁移 */ }
    };
    report();

    // 每 25 篇包一个 state.batch：期间集合归属/高亮只改内存，批末统一落盘一次，
    // 大库迁移不会为每条高亮都 fsync。
    const STATE_BATCH_SIZE = 25;
    for (let chunkStart = 0; chunkStart < candidates.length; chunkStart += STATE_BATCH_SIZE) {
      const chunk = candidates.slice(chunkStart, chunkStart + STATE_BATCH_SIZE);
      // 只包住同步的 state 变更，不把 linkPdf / pdftotext / 写笔记这些 I/O
      // 包进 batch：否则一次迁移可以把 batch 持续几分钟，期间 reader 的
      // markRead/进度/笔记接口返回 200 但只在内存里，Host 崩溃就丢了。
      {
        for (const item of chunk) {
          try {
            const fields = loadFields(db, item.itemID);
            const metadata = loadMetadata(db, item, fields);
            const note = existing.byZoteroKey.get(item.key);
            let paperId;
            let created = false;
            let notePath = null;

            if (note) {
              paperId = note.id;
              summary.skipped += 1;
            } else {
              paperId = `zot-${item.key}`;
              notePath = path.join(notesDir, `${paperId}.md`);
              assertInside(notesDir, notePath);
              if (fs.existsSync(notePath)) {
                // 理论上不会撞：同 key 的笔记会被 byZoteroKey 找到。留个保险，别覆盖别人的文件。
                let suffix = 2;
                while (fs.existsSync(path.join(notesDir, `${paperId}-${suffix}.md`))) suffix += 1;
                paperId = `${paperId}-${suffix}`;
                notePath = path.join(notesDir, `${paperId}.md`);
              }
            }

            let sourceRel = null;
            const attachments = snapshot.attachmentsByParent.get(item.itemID) || [];
            const pdf = pickPdfAttachment(meta.zoteroDir, attachments);
            if (pdf) {
              if (!note) {
                const destination = path.join(rawDir, `${paperId}.pdf`);
                assertInside(rawDir, destination);
                try {
                  await linkPdf(pdf, destination, opts.pdfMode);
                  summary.pdfs += 1;
                  sourceRel = path.relative(notesDir, destination).split(path.sep).join('/');
                } catch (error) {
                  errors.push({ itemKey: item.key, message: `PDF 复制失败：${error?.message || error}` });
                  summary.pdfMissing += 1;
                }
              }
              if (pdftotextAvailable) {
                try {
                  const textPath = path.join(kbPath, '_raw', 'text', `${paperId}.txt`);
                  assertInside(path.join(kbPath, '_raw', 'text'), textPath);
                  if (await extractPdfText(pdf.resolvedPath, textPath)) summary.textExtracted += 1;
                } catch (error) {
                  summary.textFailed += 1;
                  logger?.warn?.('[lectero] Zotero 文本提取失败', item.key, error?.message || error);
                }
              }
            } else {
              summary.pdfMissing += 1;
            }

            if (!note) {
              const content = buildNoteContent({
                id: paperId,
                zoteroKey: item.key,
                zoteroItemType: metadata.zoteroItemType,
                zoteroVersion: metadata.zoteroVersion,
                title: metadata.title,
                authors: metadata.authors,
                year: metadata.year,
                type: metadata.type,
                journal: metadata.journal,
                doi: metadata.doi,
                tags: metadata.tags,
                summary: metadata.summary,
              }, sourceRel);
              await writeFileAtomic(notePath, content);
              summary.imported += 1;
              created = true;
            }

            if (opts.importCollections && wantedTreeKeys.size > 0) {
              const collectionIds = itemCollectionKeys(snapshot, item.itemID)
                .filter((key) => wantedTreeKeys.has(key))
                .map((key) => `zot-${key}`);
              if (collectionIds.length > 0) {
                batchStateSync(state, () => state.assignPaperCollections(paperId, { add: collectionIds }));
                summary.collectionAssignments += 1;
              }
            }

            if (opts.importAnnotations) {
              const annotations = snapshot.annotationsByParent.get(item.itemID) || [];
              const knownIds = existingHighlightIds.get(paperId)
                || new Set(state.listHighlights(paperId).map((entry) => entry.id));
              existingHighlightIds.set(paperId, knownIds);
              for (const annotation of annotations) {
                const id = `zot-${annotation.key}`;
                if (knownIds.has(id)) {
                  summary.annotationsSkipped += 1;
                  continue;
                }
                try {
                  batchStateSync(state, () => state.addHighlight(paperId, annotation.page, {
                    id,
                    quote: annotation.quote,
                    note: annotation.note,
                    color: mapZoteroColor(annotation.color),
                    bbox: annotationBbox(annotation),
                  }));
                  knownIds.add(id);
                  summary.annotations += 1;
                } catch (error) {
                  errors.push({ itemKey: item.key, message: `高亮导入失败：${error?.message || error}` });
                }
              }
            }
            if (created) {
              // no-op：created 只为可读性保留
            }
          } catch (error) {
            summary.failed += 1;
            errors.push({ itemKey: item.key, message: error?.message || String(error) });
            logger?.warn?.('[lectero] Zotero 条目迁移失败', item.key, error?.message || error);
          }
          processed += 1;
          report();
        }
      }
    }

    summary.errors = errors.length;
    return {
      zoteroDir: meta.zoteroDir,
      ...summary,
      errors: errors.slice(0, 50),
      options: opts,
    };
  });
}

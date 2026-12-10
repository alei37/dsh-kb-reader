/**
 * lib/routes.js — Host HTTP API（webServer prefix 路由）。
 * 契约见 docs/CONTRACT.md §2。库只读；写操作只落插件数据目录 / 追加笔记小节。
 */

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { isValidId, readPaperDetail } from './kb.js';
import { extractOutline } from './outline.js';
import {
  buildMatrix, reviewHealth, snowball, toBibtex, toCsv, toMarkdown, MATRIX_COLUMNS,
} from './review.js';
import { createSearchIndex } from './search.js';
import { createPaperCache } from './papers.js';
import { createLruCache } from './lru.js';
import { createThumbnailer } from './thumbs.js';
import { findInPaper } from './find.js';
import {
  hasZoteroDatabase, importFromZotero, resolveZoteroDir, scanZotero, ZoteroError,
} from './zotero.js';

const execFileAsync = promisify(execFile);
export const ROUTE_PREFIX = '/lectero/api';

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertWriteRequest(req) {
  const headers = req?.headers;
  if (!headers || typeof headers !== 'object' || Object.keys(headers).length === 0) return;
  const host = headers['x-forwarded-host'] || headers.host || '';
  const origin = headers.origin;
  const referer = headers.referer;
  if (origin || referer) {
    let sourceHost = '';
    try { sourceHost = new URL(origin || referer).host; } catch {
      throw new HttpError(403, 'invalid_request', '跨站请求被拒绝');
    }
    if (sourceHost !== host) throw new HttpError(403, 'invalid_request', '跨站请求被拒绝');
  } else {
    const site = headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') {
      throw new HttpError(403, 'invalid_request', '跨站请求被拒绝');
    }
  }
  const contentType = headers['content-type'];
  if (typeof contentType !== 'string' || !contentType.trim().toLowerCase().startsWith('application/json')) {
    throw new HttpError(415, 'invalid_request', '写接口需要 Content-Type: application/json');
  }
}

async function readJsonBody(req) {
  const provided = req?.body;
  if (provided !== undefined && provided !== null) {
    if (typeof provided === 'string') return parseJsonText(provided);
    if (Buffer.isBuffer(provided)) {
      if (provided.length > MAX_BODY_BYTES) throw new HttpError(413, 'limit_exceeded', '请求体过大');
      return parseJsonText(provided.toString('utf8'));
    }
    if (isRecord(provided)) return provided;
    throw new HttpError(400, 'invalid_request', '请求体必须是 JSON 对象');
  }
  if (!req || typeof req[Symbol.asyncIterator] !== 'function') return {};
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > MAX_BODY_BYTES) throw new HttpError(413, 'limit_exceeded', '请求体过大');
    chunks.push(buffer);
  }
  return parseJsonText(Buffer.concat(chunks).toString('utf8'));
}

function parseJsonText(text) {
  if (text === '') return {};
  let value;
  try { value = JSON.parse(text); } catch {
    throw new HttpError(400, 'invalid_request', '请求体必须是合法 JSON');
  }
  if (!isRecord(value)) throw new HttpError(400, 'invalid_request', '请求体必须是 JSON 对象');
  return value;
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body, 'utf8'),
  };
  if (typeof res.writeHead === 'function') res.writeHead(status, headers);
  else {
    res.statusCode = status;
    if (typeof res.setHeader === 'function') {
      for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
    }
  }
  res.end(body);
}

function sendOk(res, data) {
  sendJson(res, 200, { ok: true, data: data === undefined ? null : data });
}

function sendError(res, error) {
  if (abortStream(res, error)) return;
  const status = error instanceof HttpError ? error.status : 500;
  const code = error instanceof HttpError ? error.code : 'internal';
  const message = error instanceof Error ? error.message : String(error);
  const details = error instanceof HttpError ? error.details : undefined;
  const body = { code, message };
  if (details !== undefined) body.details = details;
  sendJson(res, status, { ok: false, error: body });
}

function writeResponseHead(res, status, headers) {
  if (typeof res.writeHead === 'function') res.writeHead(status, headers);
  else {
    res.statusCode = status;
    if (typeof res.setHeader === 'function') {
      for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
    }
  }
}

/** 文件 ETag：大小 + mtime 的十六进制，足够区分 PDF 更新；客户端可用 If-None-Match。 */
function etagFor(stat) {
  return `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
}

/**
 * 解析单段 bytes Range。返回 null 表示没带 Range；{unsatisfied:true} 表示
 * 语法/范围不合法（调用方回 416）；否则 {start,end,length}。
 * 多段 Range（bytes=0-1,3-4）不做分片，直接按不合法处理：浏览器读 PDF
 * 只会发单段，支持多段只会让代码变复杂。
 */
export function parseByteRange(header, size) {
  if (typeof header !== 'string' || header.trim() === '') return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return { unsatisfied: true };
  const [, rawStart, rawEnd] = match;
  if (rawStart === '' && rawEnd === '') return { unsatisfied: true };
  let start;
  let end;
  if (rawStart === '') {
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0 || size <= 0) return { unsatisfied: true };
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(rawStart);
    if (!Number.isFinite(start) || start < 0 || start >= size) return { unsatisfied: true };
    end = rawEnd === '' ? size - 1 : Number(rawEnd);
    if (!Number.isFinite(end) || end < start) return { unsatisfied: true };
    end = Math.min(end, size - 1);
  }
  return { start, end, length: end - start + 1 };
}

/** 等 drain；客户端 abort 时 close/error 也要 settle，否则这个 promise 永不返回、fd 泄漏。 */
function waitForDrain(res) {
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      if (typeof res.removeListener === 'function') {
        res.removeListener('drain', done);
        res.removeListener('close', done);
        res.removeListener('error', done);
      }
      resolve();
    };
    if (typeof res.once !== 'function') { done(); return; }
    res.once('drain', done);
    res.once('close', done);
    res.once('error', done);
  });
}

/** 异步流式输出：大 PDF 不再 readFileSync 整个读进内存。 */
async function sendFileStream(res, filePath, { status = 200, headers = {}, start, end } = {}) {
  const options = start === undefined ? {} : { start, end };
  // 单测/自定义 server 的响应对象可能只有 end() 没有 write()：退回一次性 buffer，
  // 生产环境的 ServerResponse 始终有 write，会走真正的流式分支。
  if (typeof res.write !== 'function') {
    const full = fs.readFileSync(filePath);
    const buffer = options.start === undefined ? full : full.subarray(options.start, options.end + 1);
    writeResponseHead(res, status, { ...headers, 'content-length': buffer.length });
    res.end(buffer);
    return;
  }
  const stream = fs.createReadStream(filePath, options);
  writeResponseHead(res, status, headers);
  try {
    for await (const chunk of stream) {
      if (res.destroyed || res.writableEnded) break;
      if (res.write(chunk) === false && typeof res.once === 'function') {
        await waitForDrain(res);
      }
    }
  } finally {
    if (typeof stream.destroy === 'function') stream.destroy();
  }
  if (!res.destroyed && !res.writableEnded) res.end();
}

/** 流式读取失败时别再往已发出的响应里塞 JSON。 */
function abortStream(res, error) {
  if (res.headersSent || res.writableEnded) {
    try { if (typeof res.destroy === 'function') res.destroy(error); } catch { /* ignore */ }
    return true;
  }
  return false;
}

function pageNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 1 && n <= 10000 ? Math.floor(n) : null;
}

/** 解析 pdftotext -bbox 的 XHTML，输出 72dpi 词框。（导出仅供测试） */
export function parseWordBBox(xml, pageHeight, pageWidth) {
  const words = [];
  const re = /<word\s+([^>]*?)>([\s\S]*?)<\/word>/gi;
  let match;
  while ((match = re.exec(xml)) !== null) {
    const attrs = match[1];
    const num = (name) => {
      const found = new RegExp(`${name}="([^"]+)"`).exec(attrs);
      return found ? Number(found[1]) : null;
    };
    const xMin = num('xMin');
    const yMin = num('yMin');
    const xMax = num('xMax');
    const yMax = num('yMax');
    if ([xMin, yMin, xMax, yMax].some((v) => !Number.isFinite(v))) continue;
    const text = match[2]
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .trim();
    if (text === '') continue;
    words.push({ text, xMin, yMin, xMax, yMax });
  }
  // 页宽必须取 PDF 真实 page 尺寸：期刊版式从 432pt 到 612pt 都有，
  // 写死 612 会让「页图还没加载完」时的占位比例算错，词层先跳到错误的框里。
  return {
    words,
    width: Number.isFinite(pageWidth) && pageWidth > 0 ? pageWidth : 612,
    height: Number.isFinite(pageHeight) && pageHeight > 0 ? pageHeight : 792,
  };
}

export function registerRoutes({ webServer, service, logger }) {
  const { kbPath, state, ai } = service;
  // 有界 LRU：词层数据每页约 2–5KB，没上限时翻几百页 PDF 就能把 Host 涨几十 MB。
  const WORDS_CACHE_LIMIT = 200;
  const wordsCache = createLruCache(WORDS_CACHE_LIMIT);

  // 缓存/索引优先用 service 上共享的那一份（index.js 挂载，HTTP 与 Agent 工具共用）；
  // 单元测试只传 kbPath/state 时退回本文件内的独立实例，保证注册函数仍自洽。
  const paperCache = typeof service.getPapers === 'function'
    ? null
    : createPaperCache({ kbPath, state, logger });
  const getPapers = typeof service.getPapers === 'function' ? service.getPapers : () => paperCache.get();
  const invalidatePapers = typeof service.invalidatePapers === 'function'
    ? service.invalidatePapers
    : () => { if (paperCache) paperCache.invalidate(); };
  // 已读/进度/译文这类纯 state 写操作优先 patch 快照，避免整库重扫。
  const updatePaperState = typeof service.updatePaperState === 'function'
    ? service.updatePaperState
    : (paperCache ? (id) => paperCache.updateState(id) : null);
  const searchIndex = service.searchIndex || createSearchIndex({ kbPath, logger });

  function findPaper(id) {
    if (!isValidId(id)) return null;
    return getPapers().papers.find((paper) => paper.id === id) || null;
  }

  /** 缩略图渲染器：mutool 渲小图落盘缓存，路由层只负责把文件读出去。 */
  const thumbnailer = createThumbnailer({ dataDir: service?.dataDir, logger });


  /** 按 id 挑论文；没给 id 就按「可靠性优先 + 年份新」取前 N 篇当默认材料。 */
  function pickPapers(ids, papers, limit) {
    const max = Math.max(1, Math.min(Number(limit) || 12, 50));
    if (Array.isArray(ids) && ids.length > 0) {
      const byId = new Map(papers.map((paper) => [paper.id, paper]));
      return ids.map((id) => byId.get(String(id))).filter(Boolean).slice(0, max);
    }
    const rank = { verified: 0, 'single-pass': 1, derived: 2 };
    return papers
      .filter((paper) => paper.type !== 'synthesis')
      .slice()
      .sort((a, b) => {
        const ra = rank[a.reliability];
        const rb = rank[b.reliability];
        return (ra === undefined ? 3 : ra) - (rb === undefined ? 3 : rb) || (b.year || 0) - (a.year || 0);
      })
      .slice(0, max);
  }

  /** 取这批论文的前两页正文（有 _raw/text 才取，没有就空）。 */
  function pagesFor(papers) {
    const out = {};
    for (const paper of papers) {
      try {
        out[paper.id] = readPaperDetail(kbPath, paper.id, paper).pages;
      } catch {
        out[paper.id] = [];
      }
    }
    return out;
  }

  function brief(paper) {
    return {
      id: paper.id,
      title: paper.title,
      year: paper.year,
      reliability: paper.reliability || '',
      type: paper.type || '',
    };
  }

  // ---- Zotero 迁移任务（内存任务表；同一时间只允许一个迁移在跑） ----------
  const importJobs = new Map();
  const MAX_IMPORT_JOBS = 20;
  let activeImportJob = null;

  /**
   * 任务缓存只保留最近 20 条，防止长期运行 Host 无限增长。
   * 按 Map 插入顺序淘汰最旧的非 running 任务；绝不淘汰 activeImportJob。
   */
  function pruneImportJobs() {
    while (importJobs.size > MAX_IMPORT_JOBS) {
      let victim = null;
      for (const entry of importJobs.values()) {
        if (entry === activeImportJob || entry.status === 'running') continue;
        victim = entry;
        break;
      }
      if (!victim) return;
      importJobs.delete(victim.jobId);
    }
  }

  function zoteroHttpError(error) {
    if (error instanceof ZoteroError) {
      const status = error.code === 'zotero_not_found' ? 404 : 400;
      return new HttpError(status, error.code, error.message, error.details);
    }
    return error;
  }

  function publicImportJob(job) {
    return {
      jobId: job.jobId,
      status: job.status,
      total: job.total,
      processed: job.processed,
      imported: job.imported,
      skipped: job.skipped,
      failed: job.failed,
      errors: job.errors.slice(0, 50),
      summary: job.summary,
      startedAt: job.startedAt,
      endedAt: job.endedAt || null,
      error: job.error || null,
    };
  }

  function aiHttpError(error) {
    const code = error?.code === 'AI_TIMEOUT' ? 504
      : error?.code === 'AI_RATE_LIMITED' ? 429
        : error?.code === 'AI_UNAVAILABLE' ? 503 : 502;
    return new HttpError(code, String(error?.code || 'ai_failed').toLowerCase(), error?.message || 'AI 失败');
  }

  async function handlerChain(req, res) {
    const rawUrl = String(req?.url || '');
    const url = new URL(rawUrl, 'http://localhost');
    let routePath;
    try {
      routePath = decodeURIComponent(url.pathname);
    } catch {
      // 畸形 percent 编码（例如 /papers/%E0%A4%A）不能把 URIError 抛出
      // handlerChain 之外；那会变成 Host 的未处理异常，而不是一个 400。
      return sendError(res, new HttpError(400, 'invalid_request', 'URL 路径编码无效'));
    }
    const prefix = ROUTE_PREFIX;
    if (!routePath.startsWith(prefix + '/') && routePath !== prefix) {
      return undefined;
    }
    routePath = routePath.slice(prefix.length) || '/';

    const method = String(req?.method || 'GET').toUpperCase();
    const isWrite = WRITE_METHODS.has(method);
    if (isWrite) {
      try { assertWriteRequest(req); } catch (error) { return sendError(res, error); }
    }

    const json = (status, data) => sendJson(res, status, data);
    const route = (pattern) => {
      const match = pattern.exec(routePath);
      return match ? match.slice(1).map((v) => { try { return decodeURIComponent(v); } catch { return v; } }) : null;
    };

    try {
      // ---- GET /health ----
      if (method === 'GET' && routePath === '/health') {
        return sendOk(res, {
          status: 'ok',
          kbPath,
          paperCount: getPapers().papers.length,
          noteCount: getPapers().noteCount,
          userNoteCount: state.get().notes.length,
          aiAvailable: ai.available(),
          modelLabel: ai.modelLabel(),
        });
      }

      // ---- GET /papers ----
      if (method === 'GET' && routePath === '/papers') {
        return sendOk(res, getPapers().papers);
      }

      // ---- GET /papers/:id/figure?page=N ----
      let params = route(/^\/papers\/([^/]+)\/figure$/);
      if (method === 'GET' && params) {
        const [id] = params;
        const paper = findPaper(id);
        if (!paper) throw new HttpError(404, 'not_found', '论文不存在');
        const page = pageNumber(url.searchParams.get('page'));
        if (!page) throw new HttpError(400, 'invalid_request', 'page 参数无效');
        const digits = String(page).padStart(2, '0');
        const figure = path.join(kbPath, '_raw', 'figures', id, `p${digits}.png`);
        let figureStat;
        try {
          figureStat = fs.statSync(figure);
          if (!figureStat.isFile()) throw new Error('not a file');
        } catch {
          throw new HttpError(404, 'not_found', `第 ${page} 页图不存在`);
        }
        await sendFileStream(res, figure, {
          headers: {
            'content-type': 'image/png',
            'content-length': figureStat.size,
            'cache-control': 'no-store',
            etag: etagFor(figureStat),
          },
        });
        return undefined;
      }

      // ---- GET /papers/:id/thumb?page=N&width=W ----
      // 页面缩略图：Host 用 mutool 渲小图（浏览器拉 150dpi 整页再缩小太浪费）。
      params = route(/^\/papers\/([^/]+)\/thumb$/);
      if (method === 'GET' && params) {
        const [id] = params;
        const paper = findPaper(id);
        if (!paper) throw new HttpError(404, 'not_found', '论文不存在');
        const page = pageNumber(url.searchParams.get('page'));
        if (!page) throw new HttpError(400, 'invalid_request', 'page 参数无效');
        const width = Math.min(320, Math.max(48, Number(url.searchParams.get('width')) || 96));
        // routes 层拿到的 paper.source 是相对 kbPath 的（见 getPapers 的 path.relative），
        // 渲染器要绝对路径，这里自己拼回去——跟 /papers/:id/pdf 一个写法。
        const pdfPath = paper.source ? path.join(kbPath, paper.source) : null;
        if (!pdfPath) throw new HttpError(404, 'not_found', '该笔记没有 PDF');
        const result = await thumbnailer.render({ ...paper, source: pdfPath }, page, { width });
        if (!result.ok) throw new HttpError(404, 'not_found', '缩略图不可用：' + result.reason);
        let thumbStat;
        try {
          thumbStat = fs.statSync(result.pngPath);
          if (!thumbStat.isFile()) throw new Error('not a file');
        } catch {
          throw new HttpError(404, 'not_found', '缩略图读取失败');
        }
        await sendFileStream(res, result.pngPath, {
          headers: {
            'content-type': 'image/png',
            'content-length': thumbStat.size,
            'cache-control': 'no-store',
            etag: etagFor(thumbStat),
          },
        });
        return undefined;
      }
      // ---- GET /papers/:id/pdf ----
      // 流式输出 + 单段 Range：PDF.js 是按 Range 拉字节的，整包 readFileSync
      // 在几十 MB 的扫描件上会同时吃内存和首字节延迟。
      params = route(/^\/papers\/([^/]+)\/pdf$/);
      if (method === 'GET' && params) {
        const [id] = params;
        const paper = findPaper(id);
        if (!paper) throw new HttpError(404, 'not_found', '论文不存在');
        if (!paper.source) throw new HttpError(404, 'not_found', '该笔记没有 PDF');
        const pdfPath = path.join(kbPath, paper.source);
        let pdfStat;
        try {
          pdfStat = fs.statSync(pdfPath);
          if (!pdfStat.isFile()) throw new Error('not a file');
        } catch {
          throw new HttpError(404, 'not_found', 'PDF 读取失败');
        }
        const etag = etagFor(pdfStat);
        const baseHeaders = {
          'content-type': 'application/pdf',
          'cache-control': 'no-store',
          'accept-ranges': 'bytes',
          etag,
          'content-disposition': `inline; filename="${id}.pdf"`,
        };
        const ifNoneMatch = req?.headers?.['if-none-match'];
        if (typeof ifNoneMatch === 'string'
          && ifNoneMatch.split(',').some((value) => value.trim() === etag)) {
          writeResponseHead(res, 304, { 'cache-control': 'no-store', 'accept-ranges': 'bytes', etag });
          res.end();
          return undefined;
        }
        const range = parseByteRange(req?.headers?.range, pdfStat.size);
        if (range && range.unsatisfied) {
          const body = JSON.stringify({
            ok: false,
            error: { code: 'invalid_request', message: 'Range 请求不合法' },
          });
          writeResponseHead(res, 416, {
            'content-type': 'application/json; charset=utf-8',
            'content-length': Buffer.byteLength(body, 'utf8'),
            'cache-control': 'no-store',
            'accept-ranges': 'bytes',
            'content-range': `bytes */${pdfStat.size}`,
            etag,
          });
          res.end(body);
          return undefined;
        }
        if (range) {
          await sendFileStream(res, pdfPath, {
            status: 206,
            start: range.start,
            end: range.end,
            headers: {
              ...baseHeaders,
              'content-length': range.length,
              'content-range': `bytes ${range.start}-${range.end}/${pdfStat.size}`,
            },
          });
          return undefined;
        }
        await sendFileStream(res, pdfPath, {
          headers: { ...baseHeaders, 'content-length': pdfStat.size },
        });
        return undefined;
      }

      // ---- GET /papers/:id/words?page=N ----
      params = route(/^\/papers\/([^/]+)\/words$/);
      if (method === 'GET' && params) {
        const [id] = params;
        const paper = findPaper(id);
        if (!paper) throw new HttpError(404, 'not_found', '论文不存在');
        const page = pageNumber(url.searchParams.get('page'));
        if (!page) throw new HttpError(400, 'invalid_request', 'page 参数无效');
        if (!paper.source) {
          const fallback = { page, width: 1000, height: 1400, words: [], fallback: true };
          return sendOk(res, fallback);
        }
        const pdfPath = path.join(kbPath, paper.source);
        // 词框来自 pdftotext 对当前 PDF 的解释；PDF 被替换后旧缓存必须失效。
        let pdfVersion = 'nofile';
        try {
          const pdfStat = fs.statSync(pdfPath);
          pdfVersion = `${pdfStat.size}:${Math.floor(pdfStat.mtimeMs)}`;
        } catch { /* 交给下面的 pdftotext 报错并降级 */ }
        const key = `${id}:${page}:${pdfVersion}`;
        const cachedWords = wordsCache.get(key);
        if (cachedWords !== undefined) return sendOk(res, cachedWords);
        try {
          const { stdout } = await execFileAsync('pdftotext', ['-bbox', '-f', String(page), '-l', String(page), pdfPath, '-'], {
            maxBuffer: 12 * 1024 * 1024,
            timeout: 30_000,
          });
          const pageTag = /<page\s+([^>]*)>/i.exec(stdout);
          const attrNum = (name) => {
            const found = pageTag ? new RegExp(`${name}="([\\d.]+)"`).exec(pageTag[1]) : null;
            return found ? Number(found[1]) : null;
          };
          const result = parseWordBBox(stdout, attrNum('height'), attrNum('width'));
          result.page = page;
          result.fallback = false;
          wordsCache.set(key, result);
          return sendOk(res, result);
        } catch (error) {
          if (logger?.warn) logger.warn('[lectero] pdftotext 失败', id, page, error.message);
          return sendOk(res, { page, width: 1000, height: 1400, words: [], fallback: true });
        }
      }

      // ---- GET /papers/:id ----
      params = route(/^\/papers\/([^/]+)$/);
      if (method === 'GET' && params) {
        const [id] = params;
        const paper = findPaper(id);
        if (!paper) throw new HttpError(404, 'not_found', '论文不存在');
        return sendOk(res, readPaperDetail(kbPath, id, paper));
      }

      // ---- GET /state ----
      // 完整 state 可能到 MB 级；客户端查进度/单篇译文/写回时间戳时不该
      // 每次都拖整个对象。scope 是可选优化，不带 scope 仍返回完整 state（兼容旧客户端）。
      if (method === 'GET' && routePath === '/state') {
        const scope = String(url.searchParams.get('scope') || '').trim();
        if (scope === 'progress') {
          return sendOk(res, { progress: state.get().progress });
        }
        if (scope === 'paperMtimes') {
          return sendOk(res, { paperMtimes: getPapers().paperMtimes });
        }
        if (scope === 'translations') {
          const paperId = String(url.searchParams.get('paperId') || '').trim();
          if (!isValidId(paperId)) throw new HttpError(400, 'invalid_request', 'paperId 无效');
          if (!findPaper(paperId)) throw new HttpError(404, 'not_found', '论文不存在');
          const translations = state.get().translations?.[paperId];
          return sendOk(res, { translations: translations ? { [paperId]: translations } : {} });
        }
        return sendOk(res, { ...state.get(), paperMtimes: getPapers().paperMtimes });
      }

      // ---- POST /translate ----
      if (method === 'POST' && routePath === '/translate') {
        const body = await readJsonBody(req);
        if (typeof body.text !== 'string' || body.text.trim() === '') {
          throw new HttpError(400, 'invalid_request', 'text 不能为空');
        }
        if (!ai.available()) throw new HttpError(503, 'ai_unavailable', 'AI 不可用：请配置默认模型');
        try {
          const translation = await ai.translate(body.text, body.to || 'zh-CN');
          return sendOk(res, { translation });
        } catch (error) {
          const code = error?.code === 'AI_TIMEOUT' ? 504
            : error?.code === 'AI_RATE_LIMITED' ? 429
              : error?.code === 'AI_UNAVAILABLE' ? 503 : 502;
          throw new HttpError(code, String(error?.code || 'ai_failed').toLowerCase(), error.message);
        }
      }

      // ---- POST /guide ----
      if (method === 'POST' && routePath === '/guide') {
        const body = await readJsonBody(req);
        const paper = findPaper(body.id);
        if (!paper) throw new HttpError(404, 'not_found', '论文不存在');
        const cached = state.get().guideCache[paper.id];
        if (!body.force && cached) {
          return sendOk(res, {
            id: paper.id,
            card: cached.card,
            related: cached.related,
            generatedAt: cached.generatedAt,
            fromCache: true,
            aiAvailable: ai.available(),
          });
        }
        if (!ai.available()) {
          return sendOk(res, {
            id: paper.id,
            card: null,
            related: paper.related,
            generatedAt: null,
            fromCache: false,
            aiAvailable: false,
          });
        }
        const detail = readPaperDetail(kbPath, paper.id, paper);
        try {
          const card = await ai.guide({
            title: paper.title,
            summary: paper.summary,
            pages: detail.pages,
            related: paper.related,
          });
          const saved = state.cacheGuide(paper.id, card, paper.related);
          return sendOk(res, {
            id: paper.id,
            card: saved.card,
            related: saved.related,
            generatedAt: saved.generatedAt,
            fromCache: false,
            aiAvailable: true,
          });
        } catch (error) {
          const code = error?.code === 'AI_TIMEOUT' ? 504
            : error?.code === 'AI_RATE_LIMITED' ? 429 : 502;
          throw new HttpError(code, String(error?.code || 'ai_failed').toLowerCase(), error.message);
        }
      }

      // ---- POST /state ----
      if (method === 'POST' && routePath === '/state') {
        const body = await readJsonBody(req);
        const op = String(body.op || '');
        if (op === 'markRead' || op === 'unmarkRead') {
          const paper = findPaper(body.id);
          if (!paper) throw new HttpError(404, 'not_found', '论文不存在');
          const next = op === 'markRead' ? state.markRead(paper.id) : state.unmarkRead(paper.id);
          if (updatePaperState) updatePaperState(paper.id);
          else invalidatePapers();
          // 只回已读数组：以前回整个 state，一次标记已读会把 guideCache/
          // translations 全量序列化给客户端（可达 MB 级），而调用方并不用。
          return sendOk(res, { read: Array.isArray(next.read) ? next.read : [] });
        }
        if (op === 'addTranslation' || op === 'addHighlight') {
          const paper = findPaper(body.id);
          if (!paper) throw new HttpError(404, 'not_found', '论文不存在');
          const page = pageNumber(body.page);
          if (!page || !isRecord(body.item)) throw new HttpError(400, 'invalid_request', 'page/item 无效');
          if (op === 'addTranslation') {
            const saved = state.addTranslation(paper.id, page, body.item);
            if (updatePaperState) updatePaperState(paper.id);
            return sendOk(res, saved);
          }
          // 老客户端只会发 {text, bbox}：补成一条正常标注，别让它丢。
          return sendOk(res, state.addHighlight(paper.id, page, {
            quote: body.item.quote || body.item.text,
            color: body.item.color,
            note: body.item.note,
            bbox: body.item.bbox,
          }));
        }
        if (op === 'setPage') {
          const paper = findPaper(body.id);
          if (!paper) throw new HttpError(404, 'not_found', '论文不存在');
          const page = pageNumber(body.page);
          if (!page) throw new HttpError(400, 'invalid_request', 'page 无效');
          const saved = state.setProgress(paper.id, page);
          if (updatePaperState) updatePaperState(paper.id);
          return sendOk(res, saved);
        }
        if (op === 'clearGuide') {
          const paper = findPaper(body.id);
          if (!paper) throw new HttpError(404, 'not_found', '论文不存在');
          return sendOk(res, state.clearGuide(paper.id));
        }
        throw new HttpError(400, 'invalid_request', '未知 op');
      }

      // ---- POST /writeback ----
      if (method === 'POST' && routePath === '/writeback') {
        const body = await readJsonBody(req);
        const paper = findPaper(body.id);
        if (!paper) throw new HttpError(404, 'not_found', '论文不存在');
        const page = pageNumber(body.page);
        if (!page) throw new HttpError(400, 'invalid_request', 'page 无效');
        const note = typeof body.note === 'string' ? body.note.trim() : '';
        if (note === '') throw new HttpError(400, 'invalid_request', '笔记内容不能为空');
        // 每条摘录是一两句话；4000 和 state.addNote 的上限一致。无上限时
        // 2 MB 请求体可以把一整篇笔记塞进这个小节。
        if (note.length > 4000) throw new HttpError(400, 'invalid_request', '笔记内容过长（最多 4000 字符）');
        const expected = Number(body.expectedMtime);
        if (!Number.isFinite(expected)) throw new HttpError(400, 'invalid_request', 'expectedMtime 无效');

        const notePath = path.join(kbPath, paper.notePath);
        let current;
        try { current = fs.readFileSync(notePath, 'utf8'); } catch {
          throw new HttpError(404, 'not_found', '笔记文件读取失败');
        }
        let mtime;
        try { mtime = fs.statSync(notePath).mtimeMs; } catch { mtime = null; }
        if (mtime === null || Math.abs(mtime - expected) > 1) {
          throw new HttpError(409, 'note_changed', '笔记已在别处修改，请刷新后再写');
        }
        const original = String(body.text || '').replace(/\s+/g, ' ').trim().slice(0, 80);
        const entry = `- [p${page}] ${note.replace(/\s*\n\s*/g, ' ').trim()}${original ? `（原文：${original}）` : ''}`;
        const marker = '## AI 助读摘录';
        let updated;
        const index = current.indexOf(marker);
        if (index === -1) {
          updated = `${current.replace(/\s*$/, '')}\n\n${marker}\n\n${entry}\n`;
        } else {
          const insertAt = index + marker.length;
          updated = `${current.slice(0, insertAt)}\n\n${entry}${current.slice(insertAt)}`;
        }
        // 同目录唯一临时文件 + rename：写到一半断电/被杀时，原笔记仍是完整的一份。
        const tmpNote = path.join(path.dirname(notePath), `.${path.basename(notePath)}.tmp-${randomUUID()}`);
        try {
          fs.writeFileSync(tmpNote, updated, 'utf8');
          fs.renameSync(tmpNote, notePath);
        } catch (error) {
          try { fs.rmSync(tmpNote, { force: true }); } catch { /* ignore */ }
          throw new HttpError(500, 'internal', `写回失败：${error.message}`);
        }
        invalidatePapers();
        const newMtime = fs.statSync(notePath).mtimeMs;
        return sendOk(res, {
          mtime: newMtime,
          snippet: entry,
          verifyHint: /\d/.test(note),
        });
      }

      // ================= 综述工作面 =================
      // 这一组接口的存在理由只有一个：把「读完了」变成「能写出可比的一节」。
      // 全部只读 KB；产物只在响应里给，落盘由客户端决定。

      // ---- GET /review/columns ----
      if (method === 'GET' && routePath === '/review/columns') {
        return sendOk(res, { columns: MATRIX_COLUMNS });
      }

      // ---- GET /papers-search?q=… ----
      // 全文检索落在 _raw/text 的逐页文本上，返回页级命中 + 语境片段。
      if (method === 'GET' && routePath === '/papers-search') {
        const query = String(url.searchParams.get('q') || '').trim();
        if (query === '') throw new HttpError(400, 'invalid_request', 'q 不能为空');
        // search() 自己会夹到 80，但路由没必要把一个任意大的 limit 传进去。
        const limit = Math.min(80, pageNumber(url.searchParams.get('limit')) || 30);
        const result = searchIndex.search(query, { limit });
        // 附上题名，免得客户端还要再拉一次 /papers。
        const byId = new Map(getPapers().papers.map((paper) => [paper.id, paper]));
        return sendOk(res, {
          ...result,
          hits: result.hits.map((hit) => ({
            ...hit,
            title: byId.get(hit.id)?.title || hit.id,
            year: byId.get(hit.id)?.year || null,
            reliability: byId.get(hit.id)?.reliability || '',
          })),
          index: searchIndex.stats(),
        });
      }

      // ---- POST /review/matrix ----
      if (method === 'POST' && routePath === '/review/matrix') {
        const body = await readJsonBody(req);
        const filter = Object.assign({}, body.filter);
        // 面板里勾了论文就只导出这几篇：ids 走 filter，对 MD / CSV / BibTeX 一视同仁。
        if (Array.isArray(body.ids) && body.ids.length > 0) filter.ids = body.ids;
        const matrix = buildMatrix(getPapers().papers, {
          columns: body.columns,
          filter,
          sort: body.sort,
          limit: body.limit,
          offset: body.offset,
        });
        const format = String(body.format || 'json');
        if (format === 'markdown') {
          return sendOk(res, { total: matrix.total, format, text: toMarkdown(matrix), columns: matrix.columns });
        }
        if (format === 'csv') {
          return sendOk(res, { total: matrix.total, format, text: toCsv(matrix), columns: matrix.columns });
        }
        if (format === 'bibtex') {
          const selected = getPapers().papers.filter((paper) => matrix.rows.some((row) => row.id === paper.id));
          return sendOk(res, { total: selected.length, format, text: toBibtex(selected) });
        }
        return sendOk(res, { ...matrix, format: 'json' });
      }

      // ---- 标注（高亮） ---------------------------------------------------
      // 和笔记一样只写 state.json。差别：笔记是「我想说的」，标注是「原文
      // 那一句 + 颜色」，所以可以没有文字，只有颜色。
      if (method === 'GET' && routePath === '/annotations') {
        const paperId = String(url.searchParams.get('paperId') || '').trim();
        if (paperId && !findPaper(paperId)) throw new HttpError(404, 'not_found', '论文不存在');
        const rows = state.listHighlights(paperId || null);
        return sendOk(res, { total: rows.length, annotations: rows });
      }

      if (method === 'POST' && routePath === '/annotations') {
        const body = await readJsonBody(req);
        const paper = findPaper(body.paperId);
        if (!paper) throw new HttpError(404, 'not_found', '论文不存在');
        const page = pageNumber(body.page);
        if (!page) throw new HttpError(400, 'invalid_request', 'page 无效');
        const quote = String(body.quote || '').trim();
        if (quote === '') throw new HttpError(400, 'invalid_request', '高亮必须带原文');
        const saved = state.addHighlight(paper.id, page, {
          quote,
          color: body.color,
          note: body.note,
          bbox: body.bbox,
        });
        return sendOk(res, saved);
      }

      if (method === 'PATCH' && routePath === '/annotations') {
        const body = await readJsonBody(req);
        const id = String(body.id || '');
        if (id === '') throw new HttpError(400, 'invalid_request', 'id 无效');
        const updated = state.updateHighlight(id, { color: body.color, note: body.note });
        if (!updated) throw new HttpError(404, 'not_found', '标注不存在');
        return sendOk(res, updated);
      }

      if (method === 'DELETE' && routePath === '/annotations') {
        const id = String(url.searchParams.get('id') || '');
        if (id === '') throw new HttpError(400, 'invalid_request', 'id 无效');
        if (!state.deleteHighlight(id)) throw new HttpError(404, 'not_found', '标注不存在');
        return sendOk(res, { id, deleted: true });
      }

      // ---- GET /papers/:id/find?q=&limit= ----
      // 整篇检索：页内查找只能看当前页，Zotero / PDF 阅读器都是搜整篇。
      // 文本页已经在 _raw/text 里切好了，扫一遍即可，不必再动 PDF。
      params = route(/^\/papers\/([^/]+)\/find$/);
      if (method === 'GET' && params) {
        const [id] = params;
        const paper = findPaper(id);
        if (!paper) throw new HttpError(404, 'not_found', '论文不存在');
        const query = String(url.searchParams.get('q') || '');
        const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 100));
        const { pages } = readPaperDetail(kbPath, id, paper);
        if (pages.length === 0) {
          // 这篇没有可按页切分的文本（早期扫描件）：直说，别让用户以为「没搜到」。
          return sendOk(res, { query, total: 0, hits: [], noText: true });
        }
        const result = findInPaper(pages, query, { limit });
        return sendOk(res, { ...result, noText: false });
      }
      // ---- GET /papers/:id/outline ----
      // 目录从已抽好的纯文本页里现推，不额外建索引：一页页扫的代价在几十毫秒量级，
      // 比维护一份会跟文献库不同步的缓存划算。
      params = route(/^\/papers\/([^/]+)\/outline$/);
      if (method === 'GET' && params) {
        const [id] = params;
        if (!isValidId(id)) throw new HttpError(400, 'invalid_request', 'id 无效');
        const paper = findPaper(id);
        if (!paper) throw new HttpError(404, 'not_found', '论文不存在');
        const { pages } = readPaperDetail(kbPath, id, paper);
        const items = extractOutline(pages);
        return sendOk(res, { total: items.length, outline: items });
      }

      // ---- 笔记 ----------------------------------------------------------
      // 笔记只写插件的 state.json，不碰文献库文件：读的时候记一句，
      // 不满意随时改删。要落到笔记文件里是另一件事（/writeback）。
      if (method === 'GET' && routePath === '/notes') {
        const query = String(url.searchParams.get('q') || '').trim().toLowerCase();
        const paperId = String(url.searchParams.get('paperId') || '').trim();
        let notes = state.get().notes.slice();
        if (paperId) notes = notes.filter((note) => note.paperId === paperId);
        if (query) {
          notes = notes.filter((note) => [
            note.text || '', note.quote || '', ...(Array.isArray(note.tags) ? note.tags : []),
          ].join(' ').toLowerCase().includes(query));
        }
        notes.sort((a, b) => (b.at || 0) - (a.at || 0));
        return sendOk(res, { total: notes.length, notes });
      }

      if (method === 'POST' && routePath === '/notes') {
        const body = await readJsonBody(req);
        const paper = findPaper(body.paperId);
        if (!paper) throw new HttpError(404, 'not_found', '论文不存在');
        const text = String(body.text || '').trim();
        const quote = String(body.quote || '').trim();
        if (text === '' && quote === '') throw new HttpError(400, 'invalid_request', '笔记内容不能为空');
        const page = pageNumber(body.page);
        if (!page) throw new HttpError(400, 'invalid_request', 'page 无效');
        const saved = state.addNote({
          id: body.id || 'n-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7),
          paperId: paper.id,
          page,
          quote,
          text,
          bbox: body.bbox,
          tags: body.tags,
        });
        return sendOk(res, saved);
      }

      if (method === 'PATCH' && routePath === '/notes') {
        const body = await readJsonBody(req);
        const id = String(body.id || '');
        if (id === '') throw new HttpError(400, 'invalid_request', 'id 无效');
        const updated = state.updateNote(id, { text: body.text, tags: body.tags });
        if (!updated) throw new HttpError(404, 'not_found', '笔记不存在');
        return sendOk(res, updated);
      }

      if (method === 'DELETE' && routePath === '/notes') {
        const id = String(url.searchParams.get('id') || '');
        if (id === '') throw new HttpError(400, 'invalid_request', 'id 无效');
        if (!state.deleteNote(id)) throw new HttpError(404, 'not_found', '笔记不存在');
        return sendOk(res, { id, deleted: true });
      }

      // ---- 自定义集合（Zotero Collections） --------------------------------
      // 集合是叠加在只读文献库上的私有归类层：state.json 里存树 + 多对多映射。
      // 所有接口都只动 state.json，删集合/删归类都不会碰任何文献文件。
      if (method === 'GET' && routePath === '/collections') {
        const collections = state.listCollections();
        return sendOk(res, {
          collections,
          items: state.get().collectionItems,
          counts: state.collectionCounts(),
        });
      }

      if (method === 'POST' && routePath === '/collections') {
        const body = await readJsonBody(req);
        const name = String(body.name || '').trim();
        if (name === '') throw new HttpError(400, 'invalid_request', '集合名称不能为空');
        let parentId = null;
        if (body.parentId !== undefined && body.parentId !== null && body.parentId !== '') {
          parentId = String(body.parentId);
          if (!state.getCollection(parentId)) throw new HttpError(404, 'not_found', '上级集合不存在');
        }
        const created = state.createCollection({ name, parentId, color: body.color });
        if (!created) throw new HttpError(400, 'invalid_request', '集合名称不能为空');
        return sendOk(res, created);
      }

      if (method === 'PATCH' && routePath === '/collections') {
        const body = await readJsonBody(req);
        const id = String(body.id || '').trim();
        if (id === '') throw new HttpError(400, 'invalid_request', 'id 无效');
        const current = state.getCollection(id);
        if (!current) throw new HttpError(404, 'not_found', '集合不存在');
        if (body.name !== undefined && String(body.name || '').trim() === '') {
          throw new HttpError(400, 'invalid_request', '集合名称不能为空');
        }
        if (body.parentId !== undefined && body.parentId !== null && body.parentId !== '') {
          const parentId = String(body.parentId);
          if (!state.getCollection(parentId)) throw new HttpError(404, 'not_found', '上级集合不存在');
          // 环检查要在写之前做：落到 state 里被静默回退，前端会以为移动成功。
          if (parentId === id || state.isCollectionDescendant(id, parentId)) {
            throw new HttpError(400, 'invalid_request', '不能把集合移动到自己或自己的子集合下');
          }
        }
        // 只把请求里真带了的字段交给 state：undefined 也会覆盖成空值，
        // 之前只改 parentId 时 name 被当成空名，更新直接失败。
        const patch = {};
        if (Object.prototype.hasOwnProperty.call(body, 'name')) patch.name = body.name;
        if (Object.prototype.hasOwnProperty.call(body, 'color')) patch.color = body.color;
        if (Object.prototype.hasOwnProperty.call(body, 'parentId')) patch.parentId = body.parentId;
        const updated = state.updateCollection(id, patch);
        if (!updated) throw new HttpError(400, 'invalid_request', '集合更新失败');
        return sendOk(res, updated);
      }

      if (method === 'DELETE' && routePath === '/collections') {
        const id = String(url.searchParams.get('id') || '').trim();
        if (id === '') throw new HttpError(400, 'invalid_request', 'id 无效');
        const result = state.deleteCollection(id);
        if (!result) throw new HttpError(404, 'not_found', '集合不存在');
        return sendOk(res, result);
      }

      if (method === 'POST' && routePath === '/collections/assign') {
        const body = await readJsonBody(req);
        const paper = findPaper(body.paperId);
        if (!paper) throw new HttpError(404, 'not_found', '论文不存在');
        const validateIds = (value) => {
          if (value === undefined) return undefined;
          if (!Array.isArray(value)) throw new HttpError(400, 'invalid_request', 'collectionIds 必须是数组');
          return value.map((item) => String(item || '').trim()).filter(Boolean);
        };
        const targets = validateIds(body.collectionIds);
        const add = validateIds(body.add);
        const remove = validateIds(body.remove);
        if (targets === undefined && add === undefined && remove === undefined) {
          throw new HttpError(400, 'invalid_request', 'collectionIds/add/remove 至少给一个');
        }
        for (const id of [...(targets || []), ...(add || []), ...(remove || [])]) {
          if (!state.getCollection(id)) throw new HttpError(404, 'not_found', '集合不存在：' + id);
        }
        const result = state.assignPaperCollections(paper.id, {
          collectionIds: targets,
          add,
          remove,
        });
        return sendOk(res, result);
      }

      // ---- 核心参考架 --------------------------------------------------------
      // 写综述时最要紧的是分清「必须引的核心」和「读过了但用不上」。
      // 矩阵里的选区是临时的（刷新就没），所以核心参考单独存一份。
      if (method === 'GET' && routePath === '/shelf') {
        const rows = state.listShelf();
        return sendOk(res, { total: rows.length, shelf: rows });
      }

      if (method === 'POST' && routePath === '/shelf') {
        const body = await readJsonBody(req);
        const paperId = String(body.paperId || '').trim();
        if (!isValidId(paperId)) throw new HttpError(400, 'invalid_request', 'id 无效');
        if (!findPaper(paperId)) throw new HttpError(404, 'not_found', '论文不存在');
        // 不传 starred 就是开关：点一下星标，再点一下取消。
        if (body.starred === false) {
          state.removeFromShelf(paperId);
          return sendOk(res, { paperId, starred: false });
        }
        const saved = state.addToShelf(paperId, body.label);
        return sendOk(res, { paperId, starred: true, label: saved?.label || '' });
      }

      if (method === 'DELETE' && routePath === '/shelf') {
        const paperId = String(url.searchParams.get('paperId') || '').trim();
        if (paperId === '') throw new HttpError(400, 'invalid_request', 'paperId 无效');
        if (!state.removeFromShelf(paperId)) throw new HttpError(404, 'not_found', '不在核心参考架里');
        return sendOk(res, { paperId, deleted: true });
      }

      // ---- Zotero 迁移：扫描预览 / 启动 / 状态 --------------------------------
      if (method === 'POST' && routePath === '/import/zotero/scan') {
        const body = await readJsonBody(req);
        const dir = resolveZoteroDir(body.zoteroDir);
        if (!hasZoteroDatabase(dir)) {
          return sendOk(res, {
            zoteroDir: dir,
            found: false,
            stats: {
              papers: 0, paperCount: 0, items: 0, withPdf: 0, withPdfCount: 0,
              collections: 0, collectionCount: 0, annotations: 0, annotationCount: 0,
              notes: 0, noteCount: 0, trash: 0,
            },
            paperCount: 0,
            withPdfCount: 0,
            annotationCount: 0,
            noteCount: 0,
            collections: [],
            collectionTree: [],
            message: '未找到 zotero.sqlite；可手动填写 Zotero 数据目录后重新扫描',
          });
        }
        try {
          return sendOk(res, await scanZotero(dir));
        } catch (error) {
          throw zoteroHttpError(error);
        }
      }

      if (method === 'POST' && routePath === '/import/zotero/start') {
        const body = await readJsonBody(req);
        const dir = resolveZoteroDir(body.zoteroDir);
        if (!hasZoteroDatabase(dir)) {
          throw new HttpError(404, 'zotero_not_found', `未找到 Zotero 数据目录：${dir}（缺少 zotero.sqlite）`);
        }
        if (activeImportJob && activeImportJob.status === 'running') {
          throw new HttpError(409, 'import_running', '已有迁移任务正在运行，请等它结束', { jobId: activeImportJob.jobId });
        }
        const options = isRecord(body.options) ? body.options : body;
        const jobId = randomUUID();
        const job = {
          jobId,
          status: 'running',
          total: 0,
          processed: 0,
          imported: 0,
          skipped: 0,
          failed: 0,
          errors: [],
          summary: null,
          startedAt: Date.now(),
          endedAt: null,
        };
        importJobs.set(jobId, job);
        activeImportJob = job;
        pruneImportJobs();
        const run = async () => {
          try {
            const summary = await importFromZotero({
              zoteroDir: dir,
              kbPath,
              state,
              options,
              logger,
              onProgress: (progress) => {
                job.total = Number(progress?.total) || job.total;
                job.processed = Number(progress?.processed) || 0;
                job.imported = Number(progress?.imported) || 0;
                job.skipped = Number(progress?.skipped) || 0;
                job.failed = Number(progress?.failed) || 0;
                job.errors = Array.isArray(progress?.errors) ? progress.errors.slice(0, 50) : job.errors;
              },
            });
            job.status = 'done';
            job.summary = summary;
            job.total = Number(summary.total) || job.total;
            job.processed = job.total;
            job.imported = Number(summary.imported) || 0;
            job.skipped = Number(summary.skipped) || 0;
            job.failed = Number(summary.failed) || 0;
            job.errors = Array.isArray(summary.errors) ? summary.errors.slice(0, 50) : [];
            job.endedAt = Date.now();
            // 迁移落的是笔记文件 + state；缓存/索引必须失效，清单才能立刻看到新论文。
            invalidatePapers();
            try { service.scanCache?.clear?.(); } catch { /* 兼容旧 service 形态 */ }
            try { searchIndex.invalidate?.(); } catch { /* 索引重扫失败不影响迁移结果 */ }
          } catch (error) {
            job.status = 'error';
            job.error = error?.message || String(error);
            job.errors = job.errors.concat([{ itemKey: '', message: job.error }]).slice(0, 50);
            job.endedAt = Date.now();
            // 迁移可能已经写了一半（笔记已落盘），失败也要让缓存失效，避免清单显示旧数据。
            invalidatePapers();
            try { service.scanCache?.clear?.(); } catch { /* ignore */ }
            try { searchIndex.invalidate?.(); } catch { /* ignore */ }
            logger?.warn?.('[lectero] Zotero 迁移失败', error?.message || error);
          } finally {
            if (activeImportJob === job) activeImportJob = null;
          }
        };
        void run();
        return sendOk(res, { jobId, status: 'running' });
      }

      if (method === 'GET' && routePath === '/import/zotero/status') {
        const requested = String(url.searchParams.get('jobId') || '').trim();
        let job = requested ? importJobs.get(requested) : null;
        if (!job && !requested) {
          job = activeImportJob || Array.from(importJobs.values()).pop() || null;
        }
        if (!job) throw new HttpError(404, 'not_found', '迁移任务不存在');
        return sendOk(res, publicImportJob(job));
      }

      // ---- GET /review/health ----
      if (method === 'GET' && routePath === '/review/health') {
        return sendOk(res, reviewHealth(getPapers().papers));
      }

      // ---- GET /review/snowball/:id ----
      params = route(/^\/review\/snowball\/([^/]+)$/);
      if (method === 'GET' && params) {
        const [id] = params;
        if (!isValidId(id)) throw new HttpError(400, 'invalid_request', 'id 无效');
        const result = snowball(getPapers().papers, id);
        if (!result) throw new HttpError(404, 'not_found', '论文不存在');
        return sendOk(res, result);
      }

      throw new HttpError(404, 'not_found', '未知路由');
    } catch (error) {
      if (logger?.warn) logger.warn('[lectero] 请求失败', req?.method, routePath, error?.message || error);
      try { sendError(res, error); } catch { /* response already sent */ }
    }
  }

  return webServer.register({
    kind: 'prefix',
    path: ROUTE_PREFIX,
    handler: handlerChain,
  });
}

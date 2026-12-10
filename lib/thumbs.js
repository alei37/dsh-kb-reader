/**
 * lib/thumbs.js — 页面缩略图渲染（Host 端）。
 *
 * 浏览器直接拉 150dpi 整页 PNG 再缩小太浪费，改由 Host 用 mutool draw
 * 渲出小图落盘缓存，路由层再把这个本地文件当 image/png 读出去。
 *
 * 任何一步失败（没有 PDF / PDF 坏 / mutool 不在 / 页码越界）都只返回
 * { ok:false, reason }，绝不抛错 —— 缩略图是锦上添花，不能把请求带崩。
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

// 论文 id 要拼进文件系统路径，先过白名单：绝不能让 ../ 逃出缓存目录。
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// mutool 的常见安装位置。插件跑在 Host 上，PATH 里不一定有它；但也不能像
// 以前那样写死 /usr/bin/mutool（macOS/Homebrew、conda、snap 都会装到别处）。
const MUTOOL_CANDIDATES = [
  '/usr/bin/mutool',
  '/usr/local/bin/mutool',
  '/opt/homebrew/bin/mutool',
  '/opt/local/bin/mutool',
  '/snap/bin/mutool',
];

/**
 * 找 mutool：环境变量（新名优先，旧名兼容）→ 常见绝对路径 → PATH 里的名字。
 * 找不到返回 null；调用方据此返回 { ok:false, reason:'mutool_missing' }。
 */
export function resolveMutool() {
  const configured = process.env.LECTERO_MUTOOL || process.env.KB_READER_MUTOOL;
  if (typeof configured === 'string' && configured.trim() !== '') return configured.trim();

  for (const candidate of MUTOOL_CANDIDATES) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch { /* 继续探下一个 */ }
  }

  const pathValue = process.env.PATH || '';
  for (const dir of pathValue.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, 'mutool');
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch { /* 继续探下一个 */ }
  }
  return null;
}

// 论文页宽未知（KB 里没有版式元数据），按常见 612pt（8.5 英寸）估算。
const ASSUMED_PAGE_WIDTH_PT = 612;
const DEFAULT_WIDTH = 96;
const MIN_DPI = 10;
const MAX_DPI = 72;

// mutool 偶尔会卡在畸形 PDF 上，超时砍掉，别让请求一直挂着。
const TIMEOUT_MS = 20_000;
const MAX_BUFFER = 8 * 1024 * 1024;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/**
 * 目标缩略图宽度（像素）→ 渲染 dpi。
 * 页宽按 612pt 估：dpi = width / (612/72)，再夹到 [10, 72]。
 */
export function dpiForWidth(width = DEFAULT_WIDTH) {
  const pixels = Number(width);
  const safe = Number.isFinite(pixels) && pixels > 0 ? pixels : DEFAULT_WIDTH;
  const inches = ASSUMED_PAGE_WIDTH_PT / 72;
  return clamp(Math.round(safe / inches), MIN_DPI, MAX_DPI);
}

export function createThumbnailer({ dataDir, logger, mutoolBin } = {}) {
  const mutool = mutoolBin === undefined ? resolveMutool() : mutoolBin;
  // 缓存落在插件自己的数据目录里：<dataDir>/thumbs/<paperId>/pNN.png
  const cacheDir = path.join(dataDir || path.join(os.tmpdir(), 'dsh-lectero'), 'thumbs');

  // 同一页并发请求去重：只渲一次，后来的直接等前一个 Promise。
  const inflight = new Map(); // `${paperId}:${page}` → Promise
  // 同一份 PDF 的页数只问一次 mutool。
  const pageCounts = new Map(); // pdfPath → Promise<number|null>
  let tmpCounter = 0;

  function fail(reason) {
    return { ok: false, reason };
  }

  async function fileSize(file) {
    try {
      const stat = await fsp.stat(file);
      return stat.isFile() ? stat.size : 0;
    } catch {
      return 0;
    }
  }

  async function removeQuietly(file) {
    try {
      await fsp.rm(file, { force: true });
    } catch {
      /* 临时文件删不掉就算了，下次渲染会覆盖 */
    }
  }

  /**
   * 这份 PDF 有几页。
   * 必须先知道真实页数：mutool draw 遇到越界页码会静默夹到最后一页并 exit 0
   * （实测 page=9999 渲染出来的是末页），只看退出码会把 page=9999 当成功。
   */
  async function pageCount(pdfPath) {
    // 以 mtime+size 作为 key：PDF 被替换/重导后，旧页数不能继续命中。
    let stat;
    try {
      stat = await fsp.stat(pdfPath);
    } catch {
      return null;
    }
    const key = `${pdfPath}:${stat.mtimeMs}:${stat.size}`;
    const cached = pageCounts.get(key);
    if (cached) return cached;
    const job = (async () => {
      try {
        const { stdout } = await execFileAsync(mutool, ['pages', pdfPath], {
          timeout: TIMEOUT_MS,
          maxBuffer: MAX_BUFFER,
        });
        const count = (stdout.match(/<page\s+pagenum=/g) || []).length;
        return count > 0 ? count : null;
      } catch (error) {
        if (logger?.warn) logger.warn('[lectero] mutool pages 失败', pdfPath, error.message);
        return null;
      }
    })();
    pageCounts.set(key, job);
    const count = await job;
    // 坏 PDF 不缓存结果：文件可能正在被修好，下次还能再试一次。
    if (count == null) pageCounts.delete(key);
    else if (pageCounts.size > 200) {
      const oldest = pageCounts.keys().next().value;
      if (oldest !== undefined && oldest !== key) pageCounts.delete(oldest);
    }
    return count;
  }

  async function renderPage({ paperId, pageNo, pdfPath, outPath, dpi }) {
    try {
      const total = await pageCount(pdfPath);
      if (total == null) return fail('pdf_unreadable');
      if (pageNo > total) return fail('page_out_of_range');

      await fsp.mkdir(path.dirname(outPath), { recursive: true });

      // 先渲到临时文件再改名：中途崩了也不会留下半个 PNG 冒充缓存命中。
      const tmpPath = `${outPath}.tmp-${process.pid}-${tmpCounter++}.png`;
      try {
        await execFileAsync(
          mutool,
          ['draw', '-q', '-r', String(dpi), '-o', tmpPath, '-F', 'png', pdfPath, String(pageNo)],
          { timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER },
        );
        const bytes = await fileSize(tmpPath);
        if (!bytes) {
          await removeQuietly(tmpPath);
          return fail('render_empty');
        }
        await fsp.rename(tmpPath, outPath);
        return { ok: true, pngPath: outPath, bytes };
      } catch (error) {
        await removeQuietly(tmpPath);
        if (logger?.warn) logger.warn('[lectero] 缩略图渲染失败', paperId, pageNo, error.message);
        return fail(error?.code === 'ENOENT' ? 'mutool_missing' : 'render_failed');
      }
    } catch (error) {
      if (logger?.warn) logger.warn('[lectero] 缩略图渲染异常', paperId, pageNo, error?.message);
      return fail('render_failed');
    }
  }

  /**
   * 渲染一页缩略图。
   * @param {{ id: string, source: string|null }} paper lib/kb.js 的论文对象
   * @param {number} page 页码，从 1 开始
   * @param {{ width?: number }} options width 是目标缩略图宽度（像素）
   * @returns {Promise<{ ok: true, pngPath: string, bytes: number } | { ok: false, reason: string }>}
   */
  async function render(paper, page, { width = DEFAULT_WIDTH } = {}) {
    const rawId = paper?.id;
    const paperId = typeof rawId === 'string'
      ? rawId
      : (typeof rawId === 'number' && Number.isFinite(rawId) ? String(rawId) : '');
    if (!ID_RE.test(paperId)) return fail('invalid_id');

    const pageNo = Number(page);
    if (!Number.isInteger(pageNo) || pageNo < 1) return fail('invalid_page');

    const source = paper?.source;
    if (typeof source !== 'string' || source === '') return fail('no_pdf');
    const pdfPath = path.resolve(source);

    // 数据错误优先于环境错误：PDF 不存在时告诉调用方 pdf_missing，
    // 不要因为恰好没装 mutool 就误报成 mutool_missing。
    let pdfStat;
    try {
      pdfStat = await fsp.stat(pdfPath);
      if (!pdfStat.isFile()) return fail('pdf_missing');
    } catch {
      return fail('pdf_missing');
    }
    if (!mutool) return fail('mutool_missing');

    // 缓存名带 dpi：默认宽度仍是 pNN.png（兼容旧缓存），其它宽度单独一份。
    // 以前固定用 pNN.png，第一次请求 48px 后，再要 320px 也只会拿到 48px。
    const dpi = dpiForWidth(width);
    const widthSuffix = dpi === dpiForWidth(DEFAULT_WIDTH) ? '' : `-w${dpi}dpi`;
    const outPath = path.join(cacheDir, paperId, `p${pageNo}${widthSuffix}.png`);

    // 缓存命中：直接给路径，不重新渲染。但 PDF 被重导/替换后旧 PNG 必须失效，
    // 否则缩略图会一直停在旧页面；输出文件比源 PDF 旧就删掉重渲。
    let cachedStat = null;
    try { cachedStat = await fsp.stat(outPath); } catch { /* miss */ }
    if (cachedStat && cachedStat.size > 0 && cachedStat.mtimeMs >= pdfStat.mtimeMs) {
      return { ok: true, pngPath: outPath, bytes: cachedStat.size };
    }
    if (cachedStat) await removeQuietly(outPath);

    const key = `${paperId}:${pageNo}:${dpi}`;
    const pending = inflight.get(key);
    if (pending) return pending;

    const job = renderPage({ paperId, pageNo, pdfPath, outPath, dpi });
    inflight.set(key, job);
    try {
      return await job;
    } finally {
      inflight.delete(key);
    }
  }

  return { render, cacheDir };
}

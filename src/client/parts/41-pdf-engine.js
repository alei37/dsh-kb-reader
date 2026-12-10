// ===========================================================================
// 41-pdf-engine — PDF.js chunk 加载、文档缓存、坐标换算、目录/查找/链接。
//
// v2 的核心变化：不再把 PDF 当 150dpi 页图看，而是用 PDF.js 在浏览器里
// 重新排一遍。文字是文字，缩放是重渲染，目录/链接/查找都来自 PDF 本身。
//
// Host 侧完全不动：PDF 从 /papers/:id/pdf 拿，标注/笔记仍走旧接口。
// ===========================================================================

const PDF_CHUNK = './client.pdf.js';
const PDF_DOC_LIMIT = 2;
const PDF_RELEASE_DELAY = 60 * 1000;
const PDF_MAX_MATCHES = 300;

let pdfEnginePromise = null;

/** 懒加载 PDF.js chunk；第一次打开有 PDF 的论文才付这 6.8MB 的代价。 */
function loadPdfEngine() {
  if (pdfEnginePromise) return pdfEnginePromise;
  if (typeof require === 'undefined' || !require || typeof require.async !== 'function') {
    return Promise.reject(new Error('PDF engine is unavailable in this environment'));
  }
  pdfEnginePromise = require.async(PDF_CHUNK).then((mod) => {
    if (!mod || typeof mod.openPdf !== 'function') throw new Error('PDF engine export missing');
    const lib = typeof globalThis !== 'undefined' ? globalThis.pdfjsLib : null;
    if (!lib) throw new Error('pdfjsLib global missing');
    return { openPdf: mod.openPdf, lib };
  }).catch((error) => {
    pdfEnginePromise = null;
    throw error;
  });
  return pdfEnginePromise;
}

function pdfEngineAvailable() {
  return typeof require !== 'undefined' && require && typeof require.async === 'function';
}

// ---------------------------------------------------------------------------
// 文档缓存：两个 tab 同时开同一篇时共用一个 PDFDocument；关闭后延迟释放。
// PDF 文档体积大，缓存 2 篇足够在 tab 之间来回切，又不至于把内存吃满。
// ---------------------------------------------------------------------------
const pdfDocCache = new Map();

function acquirePdfDocument(id, onState) {
  let record = pdfDocCache.get(id);
  if (!record) {
    const controller = new AbortController();
    const entry = {
      id,
      refs: 0,
      controller,
      timer: null,
      disposed: false,
      pageSizes: null,
      textCache: new Map(),
      promise: null,
      doc: null,
      session: null,
    };
    entry.promise = (async () => {
      const url = `${API_BASE}/papers/${encodeURIComponent(id)}/pdf`;
      const response = await fetch(url, {
        signal: controller.signal,
        credentials: 'same-origin',
        headers: { accept: 'application/pdf' },
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new Error(detail || `PDF HTTP ${response.status}`);
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (onState) onState({ phase: 'engine' });
      const engine = await loadPdfEngine();
      if (controller.signal.aborted) throw new DOMException('aborted', 'AbortError');
      if (onState) onState({ phase: 'open', bytes: bytes.byteLength });
      const session = engine.openPdf(bytes, controller.signal, (error) => {
        if (onState) onState({ phase: 'worker-error', error });
      });
      const doc = await session.document;
      entry.doc = doc;
      entry.session = session;
      entry.lib = engine.lib;
      if (entry.disposed) {
        try { session.dispose(); } catch { /* ignore */ }
      }
      return entry;
    })();
    entry.promise.catch(() => {
      if (pdfDocCache.get(id) === entry) pdfDocCache.delete(id);
    });
    pdfDocCache.set(id, entry);
    // 新条目先记一次引用再 prune：否则 prune 看到 refs=0/lastUsed 未设，
    // 会把这个刚注册的条目当最旧项 dispose 掉，下一行 get(id) 就是 undefined。
    entry.refs = 1;
    entry.lastUsed = Date.now();
    prunePdfCache();
    record = entry;
  } else {
    record.refs += 1;
    record.lastUsed = Date.now();
    if (record.timer) { clearTimeout(record.timer); record.timer = null; }
  }
  return record.promise.then((entry) => {
    let released = false;
    return {
      id,
      doc: entry.doc,
      lib: entry.lib,
      pageSizes: entry.pageSizes,
      textCache: entry.textCache,
      entry,
      release() {
        if (released) return;
        released = true;
        entry.refs = Math.max(0, entry.refs - 1);
        if (entry.refs === 0 && !entry.timer) {
          entry.timer = setTimeout(() => disposePdfEntry(entry), PDF_RELEASE_DELAY);
        }
      },
    };
  }, (error) => {
    // 加载失败也要把 acquire 时加的 ref 还回去，否则条目会永远 refs>0。
    record.refs = Math.max(0, record.refs - 1);
    throw error;
  });
}

function disposePdfEntry(entry) {
  entry.timer = null;
  if (entry.refs > 0) return;
  entry.disposed = true;
  if (pdfDocCache.get(entry.id) === entry) pdfDocCache.delete(entry.id);
  try { entry.session?.dispose(); } catch { /* ignore */ }
  entry.doc = null;
  entry.textCache?.clear();
}

function prunePdfCache() {
  if (pdfDocCache.size <= PDF_DOC_LIMIT) return;
  const idle = [...pdfDocCache.values()]
    .filter((entry) => entry.refs === 0)
    .sort((a, b) => (a.lastUsed || 0) - (b.lastUsed || 0));
  while (pdfDocCache.size > PDF_DOC_LIMIT && idle.length) {
    const victim = idle.shift();
    if (victim.timer) { clearTimeout(victim.timer); victim.timer = null; }
    disposePdfEntry(victim);
  }
}

/** 预扫描所有页的 72dpi 尺寸：连续滚动需要先有 shell 高度，滚动条才不跳。 */
async function readPdfPageSizes(doc) {
  const count = Number(doc?.numPages) || 0;
  const sizes = new Array(count + 1);
  if (count === 0) return sizes;
  let next = 1;
  const workers = Array.from({ length: Math.min(8, count) }, async () => {
    while (next <= count) {
      const pageNo = next;
      next += 1;
      try {
        const page = await doc.getPage(pageNo);
        const viewport = page.getViewport({ scale: 1, rotation: totalPageRotation(page, 0) });
        sizes[pageNo] = { width: viewport.width, height: viewport.height };
      } catch {
        sizes[pageNo] = { width: 612, height: 792 };
      }
    }
  });
  await Promise.all(workers);
  return sizes;
}

/** 页面尺寸只扫一次；连续滚动和 fit-page 都靠它。 */
async function ensurePdfPageSizes(entry) {
  const internal = entry?.entry || entry;
  if (!internal || !internal.doc) return null;
  if (!internal.pageSizesPromise) {
    internal.pageSizesPromise = readPdfPageSizes(internal.doc).catch((error) => {
      internal.pageSizesPromise = null;
      throw error;
    });
  }
  internal.pageSizes = await internal.pageSizesPromise;
  if (entry && entry !== internal) entry.pageSizes = internal.pageSizes;
  return internal.pageSizes;
}

// ---------------------------------------------------------------------------
// 坐标：对外 bbox 一律是「72dpi、左上角原点」。PDF.js 的 viewport 是
// 「CSS px、按 rotation 转好的左上角原点」，convertToViewportPoint 收的却是
// PDF 原生左下角坐标，所以进出都要翻一次 y。
// ---------------------------------------------------------------------------

/** CropBox 的 yMin 不一定是 0；翻 y 时要用 viewBox 的 yMax，而不是页高。 */
function viewportBaseY(viewport, pageHeight) {
  const box = viewport && viewport.viewBox;
  if (box && typeof box.length === 'number' && box.length === 4 && Number.isFinite(Number(box[3]))) return Number(box[3]);
  return pageHeight;
}

function pdfRectToCss(viewport, pageHeight, rect) {
  if (!rect || !viewport) return null;
  const x1 = Number(rect.xMin);
  const x2 = Number(rect.xMax);
  const y1 = Number(rect.yMin);
  const y2 = Number(rect.yMax);
  if (![x1, x2, y1, y2].every(Number.isFinite)) return null;
  const baseY = viewportBaseY(viewport, pageHeight);
  // 旧数据存的是「左上角原点」，先翻成 PDF 原生左下角；Zotero 导入的 rects
  // 本来就是 PDF 原生坐标（bbox.origin === 'pdf-bottom-left'），直接用。
  const native = rect.origin === 'pdf-bottom-left'
    ? [[x1, y1], [x2, y1], [x1, y2], [x2, y2]]
    : [[x1, baseY - y1], [x2, baseY - y1], [x1, baseY - y2], [x2, baseY - y2]];
  const points = native.map(([x, y]) => viewport.convertToViewportPoint(x, y));
  const xs = points.map((point) => point[0]);
  const ys = points.map((point) => point[1]);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return {
    left,
    top,
    width: Math.max(1, Math.max(...xs) - left),
    height: Math.max(1, Math.max(...ys) - top),
  };
}

function cssRectToPdf(viewport, pageHeight, rect) {
  if (!rect || !viewport) return null;
  const x1 = Number(rect.left);
  const y1 = Number(rect.top);
  const x2 = x1 + Number(rect.width);
  const y2 = y1 + Number(rect.height);
  if (![x1, x2, y1, y2].every(Number.isFinite)) return null;
  const baseY = viewportBaseY(viewport, pageHeight);
  const points = [
    [x1, y1],
    [x2, y1],
    [x1, y2],
    [x2, y2],
  ].map(([x, y]) => {
    const point = viewport.convertToPdfPoint(x, y);
    return [point[0], baseY - point[1]];
  });
  const xs = points.map((point) => point[0]);
  const ys = points.map((point) => point[1]);
  return {
    xMin: Math.min(...xs),
    yMin: Math.min(...ys),
    xMax: Math.max(...xs),
    yMax: Math.max(...ys),
  };
}

/** PDF 页自身的 /Rotate 必须叠加用户旋转；否则 90° 横页会显示反。 */
function totalPageRotation(page, userRotation = 0) {
  const pageRotate = Number(page?.rotate) || 0;
  const user = Number(userRotation) || 0;
  return ((pageRotate + user) % 360 + 360) % 360;
}

function pageHeightOf(page) {
  try {
    const view = page.view;
    if (Array.isArray(view) && view.length === 4) return Math.abs(view[3] - view[1]);
  } catch { /* ignore */ }
  return 792;
}

/** 把一次 DOM Range 选区拆成每行一个 PDF 矩形。 */
function selectionToPdfRects(range, pageEl, viewport, pageHeight) {
  if (!range || !pageEl || !viewport) return [];
  const pageRect = pageEl.getBoundingClientRect();
  let rects;
  try { rects = range.getClientRects(); } catch { return []; }
  const out = [];
  for (const raw of rects) {
    if (!raw || raw.width < 0.5 || raw.height < 0.5) continue;
    const rect = {
      left: raw.left - pageRect.left,
      top: raw.top - pageRect.top,
      width: raw.width,
      height: raw.height,
    };
    // 只保留真正落在本页内的部分，避免跨页选区把别的页坐标带进来。
    if (rect.top + rect.height < 0 || rect.top > pageRect.height) continue;
    const box = cssRectToPdf(viewport, pageHeight, rect);
    if (box) out.push(box);
  }
  return mergePdfRects(out);
}

/** 同一行的多个小矩形并成一个，减少标注层节点。 */
function mergePdfRects(rects) {
  if (!Array.isArray(rects) || rects.length < 2) return rects || [];
  const sorted = rects.slice().sort((a, b) => (a.yMin - b.yMin) || (a.xMin - b.xMin));
  const out = [];
  for (const rect of sorted) {
    const last = out[out.length - 1];
    const sameLine = last
      && Math.abs(last.yMin - rect.yMin) < Math.max(2, (last.yMax - last.yMin) * 0.45)
      && Math.abs(last.yMax - rect.yMax) < Math.max(2, (last.yMax - last.yMin) * 0.45);
    const closeX = last && rect.xMin - last.xMax < Math.max(6, (last.yMax - last.yMin) * 0.8);
    if (sameLine && closeX) {
      last.xMax = Math.max(last.xMax, rect.xMax);
      last.yMin = Math.min(last.yMin, rect.yMin);
      last.yMax = Math.max(last.yMax, rect.yMax);
    } else {
      out.push({ ...rect });
    }
  }
  return out;
}

function bboxOrigin(bbox) {
  const raw = String(bbox?.rectsOrigin || bbox?.origin || '').toLowerCase();
  return raw === 'pdf-bottom-left' || raw === 'bottom-left' || raw === 'zotero' ? 'pdf-bottom-left' : 'top-left';
}

function bboxRects(bbox) {
  if (!bbox || typeof bbox !== 'object') return [];
  if (Array.isArray(bbox.rects) && bbox.rects.length) {
    const origin = bboxOrigin(bbox);
    const out = [];
    for (const rect of bbox.rects) {
      // Zotero 的 position.rects 是数字数组 [x1,y1,x2,y2]（PDF 左下角原点）。
      if (Array.isArray(rect) && rect.length >= 4) {
        const [xMin, yMin, xMax, yMax] = rect.map((value) => Number(value));
        if ([xMin, yMin, xMax, yMax].every(Number.isFinite)) out.push({ xMin, yMin, xMax, yMax, origin });
        continue;
      }
      if (rect && Number.isFinite(Number(rect.xMin)) && Number.isFinite(Number(rect.xMax))
        && Number.isFinite(Number(rect.yMin)) && Number.isFinite(Number(rect.yMax))) {
        out.push({ ...rect, xMin: Number(rect.xMin), yMin: Number(rect.yMin), xMax: Number(rect.xMax), yMax: Number(rect.yMax), origin });
      }
    }
    return out;
  }
  if (Number.isFinite(Number(bbox.xMin)) && Number.isFinite(Number(bbox.xMax))
    && Number.isFinite(Number(bbox.yMin)) && Number.isFinite(Number(bbox.yMax))) {
    return [{ ...bbox, xMin: Number(bbox.xMin), yMin: Number(bbox.yMin), xMax: Number(bbox.xMax), yMax: Number(bbox.yMax), origin: bboxOrigin(bbox) }];
  }
  // 极老的 bbox 用 x/y/w/h；顺手兼容一下。
  if (Number.isFinite(Number(bbox.x)) && Number.isFinite(Number(bbox.y))
    && Number.isFinite(Number(bbox.w)) && Number.isFinite(Number(bbox.h))) {
    return [{
      xMin: Number(bbox.x),
      yMin: Number(bbox.y),
      xMax: Number(bbox.x) + Number(bbox.w),
      yMax: Number(bbox.y) + Number(bbox.h),
      origin: 'top-left',
    }];
  }
  return [];
}

function bboxMark(bbox) {
  const mark = String(bbox?.mark || bbox?.kind || 'highlight').toLowerCase();
  return mark === 'underline' || mark === 'strikeout' ? mark : 'highlight';
}

// ---------------------------------------------------------------------------
// 文本与查找
// ---------------------------------------------------------------------------

async function getPageTextItems(doc, pageNo, cache) {
  if (cache && cache.has(pageNo)) return cache.get(pageNo);
  const page = await doc.getPage(pageNo);
  const content = await page.getTextContent({ includeMarkedContent: false });
  const items = Array.isArray(content?.items) ? content.items.filter((item) => item && typeof item.str === 'string') : [];
  if (cache) cache.set(pageNo, items);
  return items;
}

/**
 * PDF 的 text item 经常不带空格：标题可能被拆成单个字母，正文又可能按词切。
 * 有几何信息时看字距；没有时用「两个多字符词」做保守判断，避免 F A S T。
 */
function normalizeSnippetText(value) {
  const raw = String(value || '');
  // PDF.js 遇到字距很大的标题会输出 "FA S T" / "T R A C K"；这是排版空格，
  // 不是词间空格。全部 1–2 字母的 3 段以上 token 直接拼回去。
  const tokens = raw.trim().split(/\s+/);
  if (tokens.length >= 3 && tokens.every((token) => /^[A-Za-z]{1,2}$/.test(token))) {
    return tokens.join('');
  }
  return raw;
}

function joinTextItems(items) {
  let out = '';
  let prevItem = null;
  for (const item of items || []) {
    const text = normalizeSnippetText(item?.str || '');
    if (!text) continue;
    if (!out) { out = text; prevItem = item; continue; }
    const prevChar = out[out.length - 1];
    const nextChar = text[0];
    const cjk = /[\u3400-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/;
    let needSpace = /\s$/.test(out) || /^\s/.test(text);
    if (!needSpace && !cjk.test(prevChar) && !cjk.test(nextChar)) {
      const prevText = normalizeSnippetText(prevItem?.str || '');
      const prevLen = prevText.trim().length;
      const nextLen = text.trim().length;
      const alnum = /[A-Za-z0-9]$/.test(prevChar) && /^[A-Za-z0-9]/.test(nextChar);
      if (alnum && (prevLen > 1 || nextLen > 1)) needSpace = true;
      try {
        const p = prevItem?.transform;
        const n = item?.transform;
        if (p && n) {
          const size = Math.hypot(p[2], p[3]) || 10;
          const prevEnd = Number(p[4]) + (Number(prevItem.width) || 0);
          const gap = Number(n[4]) - prevEnd;
          const lineY = Math.abs(Number(n[5]) - Number(p[5]));
          if (gap > size * 0.18 || lineY > size * 0.5) needSpace = true;
        }
      } catch { /* ignore */ }
    }
    out += (needSpace ? ' ' : '') + text;
    prevItem = item;
  }
  return out.replace(/\s+/g, ' ').trim();
}

function normalizeQuery(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

/**
 * 在页文本里找所有命中。PDF 的 text item 经常把一行拆成很多段（尤其中文），
 * 所以先拼成无空格串再匹配，query 里的空格也去掉；返回 item 区间，供画框。
 *
 * 英文额外做整词判断：`shear` 不命中 `shearwave`，但 `shear wave` 仍能命中
 * `Shear-wave` 和跨行拆开的 `shear` / `wave`。
 */
const PDF_SEARCH_INDEX = new WeakMap();

/** 一页的 compact 文本只拼一次：全文反复搜同一篇时不必每次重建字符表。 */
function pdfSearchIndexFor(items) {
  if (PDF_SEARCH_INDEX.has(items)) return PDF_SEARCH_INDEX.get(items);
  const chars = [];
  for (let index = 0; index < items.length; index += 1) {
    const text = String(items[index]?.str || '');
    for (let cursor = 0; cursor < text.length; cursor += 1) {
      chars.push({ ch: text[cursor], item: index });
    }
  }
  const isWordChar = (ch) => /[A-Za-z0-9_]/.test(ch || '');
  let compact = '';
  const map = [];
  const startBoundary = [];
  const endBoundary = [];
  for (let index = 0; index < chars.length; index += 1) {
    const ch = chars[index].ch;
    if (/[\s-]/.test(ch)) continue;
    compact += ch.toLowerCase();
    map.push(chars[index].item);
    startBoundary.push(index === 0 || !isWordChar(chars[index - 1].ch));
    endBoundary.push(index === chars.length - 1 || !isWordChar(chars[index + 1].ch));
  }
  const index = { compact, map, startBoundary, endBoundary };
  PDF_SEARCH_INDEX.set(items, index);
  return index;
}

function searchPdfItems(items, query, limit = PDF_MAX_MATCHES) {
  const needle = normalizeQuery(query).replace(/[\s-]+/g, '').toLowerCase();
  if (!needle || !Array.isArray(items) || items.length === 0) return [];
  const haystack = pdfSearchIndexFor(items);
  if (!haystack.compact) return [];
  const isWordQuery = /^[\x00-\x7F]+$/.test(needle) && /[A-Za-z0-9]/.test(needle);
  const out = [];
  let from = 0;
  while (out.length < limit) {
    const at = haystack.compact.indexOf(needle, from);
    if (at < 0) break;
    const end = at + needle.length - 1;
    if (isWordQuery && (!haystack.startBoundary[at] || !haystack.endBoundary[end])) {
      from = at + 1;
      continue;
    }
    const fromItem = haystack.map[at] ?? 0;
    const toItem = haystack.map[Math.min(haystack.map.length - 1, end)] ?? fromItem;
    out.push({ fromItem, toItem, at, length: needle.length });
    from = at + Math.max(1, needle.length);
  }
  return out;
}

function itemCssRect(item, viewport, lib) {
  if (!item || !viewport) return null;
  try {
    const transform = lib.Util.transform(viewport.transform, item.transform);
    const fontHeight = Math.hypot(transform[2], transform[3]) || 10;
    const left = transform[4];
    const top = transform[5] - fontHeight;
    const width = Math.max(1, (Number(item.width) || 0) * viewport.scale);
    return { left, top, width, height: fontHeight };
  } catch {
    return null;
  }
}

/** 把 item 命中区间变成页面 CSS 矩形（每行一个，合并相邻段）。 */
function matchToCssRects(match, items, viewport, lib) {
  const rects = [];
  for (let index = match.fromItem; index <= match.toItem; index += 1) {
    const rect = itemCssRect(items[index], viewport, lib);
    if (rect && String(items[index]?.str || '').trim()) rects.push(rect);
  }
  if (rects.length === 0) return [];
  // 同一行合并，避免一句话被画成十几个小方块。
  const sorted = rects.sort((a, b) => (a.top - b.top) || (a.left - b.left));
  const out = [];
  for (const rect of sorted) {
    const last = out[out.length - 1];
    const sameLine = last
      && Math.abs(last.top - rect.top) < Math.max(3, last.height * 0.5)
      && rect.left - (last.left + last.width) < Math.max(8, last.height * 0.9);
    if (sameLine) {
      const right = Math.max(last.left + last.width, rect.left + rect.width);
      last.width = right - last.left;
      last.height = Math.max(last.height, rect.height);
    } else {
      out.push({ ...rect });
    }
  }
  return out;
}

function matchSnippet(items, match, radius = 44) {
  const startItem = items[match.fromItem];
  const endItem = items[match.toItem];
  if (!startItem || !endItem) return '';
  const hit = joinTextItems(items.slice(match.fromItem, match.toItem + 1));
  const before = joinTextItems(items.slice(Math.max(0, match.fromItem - 6), match.fromItem));
  const after = joinTextItems(items.slice(match.toItem + 1, match.toItem + 7));
  const left = before.slice(-radius);
  const right = after.slice(0, radius);
  return [left, hit, right].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * 客户端整篇检索兜底：Host 没有该文可切分文本时（扫描件/新版 PDF），
 * 用 PDF.js 逐页取文本。并发 4，避免一次把 200 页全塞进 worker。
 */
async function searchPdfPaper(doc, cache, query, limit = 100, onProgress, signal) {
  const count = Number(doc?.numPages) || 0;
  const needle = normalizeQuery(query).replace(/[\s-]+/g, '');
  const hits = [];
  if (!needle) return { total: 0, hits, hasText: false };
  let hasText = false;
  let next = 1;
  let scanned = 0;
  const workers = Array.from({ length: Math.min(4, count) }, async () => {
    while (next <= count && hits.length < limit && !signal?.aborted) {
      const pageNo = next;
      next += 1;
      try {
        const items = await getPageTextItems(doc, pageNo, cache);
        if (signal?.aborted) return;
        if (items.some((item) => String(item.str || '').trim())) hasText = true;
        const matches = searchPdfItems(items, query, 50);
        if (matches.length) {
          hits.push({
            page: pageNo,
            count: matches.length,
            snippet: matchSnippet(items, matches[0]),
          });
        }
      } catch { /* 跳过坏页 */ }
      scanned += 1;
      try { onProgress?.(scanned, count); } catch { /* ignore */ }
    }
  });
  await Promise.all(workers);
  hits.sort((a, b) => a.page - b.page);
  return { total: hits.length, hits: hits.slice(0, limit), hasText };
}

// ---------------------------------------------------------------------------
// 目录 / 链接
// ---------------------------------------------------------------------------

async function resolveDestPage(doc, dest) {
  let value = dest;
  try {
    if (typeof value === 'string') value = await doc.getDestination(value);
    if (!Array.isArray(value) || value.length === 0) return 0;
    const ref = value[0];
    if (typeof ref === 'number') return Math.max(1, Math.floor(ref) + 1);
    if (ref && typeof ref === 'object') {
      const index = await doc.getPageIndex(ref);
      return Math.max(1, Number(index) + 1);
    }
  } catch { /* ignore */ }
  return 0;
}

async function readPdfOutline(doc, limit = 200) {
  let raw = null;
  try { raw = await doc.getOutline(); } catch { raw = null; }
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out = [];
  const walk = async (items, level) => {
    for (const item of items) {
      if (!item || out.length >= limit) continue;
      const page = await resolveDestPage(doc, item.dest);
      const title = String(item.title || '').replace(/\s+/g, ' ').trim();
      if (page > 0 && title) out.push({ level, title, page });
      if (Array.isArray(item.items) && item.items.length && out.length < limit) {
        await walk(item.items, Math.min(6, level + 1));
      }
    }
  };
  await walk(raw, 1);
  return out;
}

async function readPdfLinks(doc, pageNo, viewport) {
  let annotations = [];
  try {
    const page = await doc.getPage(pageNo);
    annotations = await page.getAnnotations({ intent: 'display' });
  } catch { return []; }
  if (!Array.isArray(annotations) || annotations.length === 0) return [];
  const links = [];
  for (const annotation of annotations) {
    if (!annotation || annotation.subtype !== 'Link') continue;
    let rect;
    try {
      const raw = viewport.convertToViewportRectangle(annotation.rect);
      const left = Math.min(raw[0], raw[2]);
      const top = Math.min(raw[1], raw[3]);
      rect = {
        left,
        top,
        width: Math.max(1, Math.abs(raw[2] - raw[0])),
        height: Math.max(1, Math.abs(raw[3] - raw[1])),
      };
    } catch { continue; }
    const url = typeof annotation.url === 'string' && /^https?:/i.test(annotation.url) ? annotation.url : '';
    let page = 0;
    if (!url && annotation.dest) page = await resolveDestPage(doc, annotation.dest);
    if (!url && !page) continue;
    links.push({ rect, url, page, title: annotation.title || annotation.contents || '' });
  }
  return links;
}

// ---------------------------------------------------------------------------
// 给测试/preview 用的纯函数：不依赖 PDFDocument，只测坐标与文本语义。
// ---------------------------------------------------------------------------

function _pdfRectToCssForTest(viewport, pageHeight, rect) {
  return pdfRectToCss(viewport, pageHeight, rect);
}

function _bboxRectsForTest(bbox) {
  return bboxRects(bbox);
}

function _searchPdfItemsForTest(items, query) {
  return searchPdfItems(items, query);
}

function _mergePdfRectsForTest(rects) {
  return mergePdfRects(rects);
}

function _totalPageRotationForTest(page, userRotation) {
  return totalPageRotation(page, userRotation);
}

function _searchPdfPaperForTest(doc, cache, query, limit, onProgress, signal) {
  return searchPdfPaper(doc, cache, query, limit, onProgress, signal);
}

function _joinTextItemsForTest(items) {
  return joinTextItems(items);
}
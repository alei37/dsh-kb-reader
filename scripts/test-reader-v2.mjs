// ===========================================================================
// 41-pdf-engine 的纯函数单测：不启动浏览器，不依赖 PDF.js。
//
// 重点覆盖：
// - 多词查询跨 text item（PDF 常把一行拆成很多段）；
// - 英文整词边界（shear 不命中 shearwave）；
// - 中文子串；
// - 同行多矩形合并；
// - 72dpi 左上坐标 ↔ CSS 的翻转。
// ===========================================================================

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/client/parts/41-pdf-engine.js', import.meta.url), 'utf8');
const context = vm.createContext({
  console,
  Map,
  Set,
  Number,
  String,
  Array,
  Object,
  Math,
  JSON,
  Promise,
  setTimeout,
  clearTimeout,
  AbortController,
});
vm.runInContext(source, context, { filename: '41-pdf-engine.js' });
const pageSource = readFileSync(new URL('../src/client/parts/42-pdf-page.js', import.meta.url), 'utf8');
vm.runInContext(pageSource, context, { filename: '42-pdf-page.js' });
const readerSource = readFileSync(new URL('../src/client/parts/43-reader-v2.js', import.meta.url), 'utf8');
vm.runInContext(readerSource, context, { filename: '43-reader-v2.js' });
const store = new Map();
context.window = {
  localStorage: {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
  },
};
const bookmarkSource = readFileSync(new URL('../src/client/parts/44-reader-bookmarks.js', import.meta.url), 'utf8');
vm.runInContext(bookmarkSource, context, { filename: '44-reader-bookmarks.js' });

const search = context._searchPdfItemsForTest;
const merge = context._mergePdfRectsForTest;
const toCss = context._pdfRectToCssForTest;
const bboxRects = context._bboxRectsForTest;
const pageRotation = context._totalPageRotationForTest;
const searchPaper = context._searchPdfPaperForTest;
const safeUrl = context._safePdfExternalUrlForTest;
const joinItems = context._joinTextItemsForTest;
const pageLabelAt = context._pageLabelAtForTest;
const resolvePageLabel = context._resolvePageLabelForTest;
const nextZoom = context._nextZoomStepForTest;
const initialPageJump = context._initialPageJumpForTest;
const pageAtOffset = context._pageAtOffsetForTest;
const captureAnchor = context._captureScrollAnchorForTest;
const scrollTarget = context._scrollTargetForAnchorForTest;
const mergePrefs = context._mergeReaderPrefsForTest;
const readGlobalPrefs = context._readGlobalReaderPrefsForTest;
const writeGlobalPrefs = context._writeGlobalReaderPrefsForTest;
const readBookmarks = context.readBookmarks;
const writeBookmarks = context.writeBookmarks;
assert.equal(typeof search, 'function', 'search helper missing');
assert.equal(typeof merge, 'function', 'merge helper missing');
assert.equal(typeof toCss, 'function', 'coordinate helper missing');
assert.equal(typeof pageRotation, 'function', 'rotation helper missing');
assert.equal(typeof searchPaper, 'function', 'paper search helper missing');
assert.equal(typeof safeUrl, 'function', 'safe URL helper missing');
assert.equal(typeof joinItems, 'function', 'snippet join helper missing');
assert.equal(typeof pageLabelAt, 'function', 'page label helper missing');
assert.equal(typeof readBookmarks, 'function', 'bookmark reader missing');
assert.equal(typeof writeBookmarks, 'function', 'bookmark writer missing');
assert.equal(typeof resolvePageLabel, 'function', 'page label resolver missing');
assert.equal(pageLabelAt(['i', 'ii', 'iii'], 2), 'ii');
assert.equal(pageLabelAt(['i', '', 'iii'], 2), '2');
assert.equal(resolvePageLabel('ii', 9, ['i', 'ii', 'iii']), 2);
assert.equal(resolvePageLabel('4', 9, ['i', 'ii', 'iii']), 4);
assert.equal(resolvePageLabel('nope', 9, ['i', 'ii', 'iii']), 0);

// 同一篇 tab 参数页码变化：只在真的换页时跳，避免重挂载闪屏。
assert.equal(initialPageJump(0, 5, 1), 5);
assert.equal(initialPageJump(5, 5, 1), 0, 'same parameter should not re-jump');
assert.equal(initialPageJump(3, 5, 5), 0, 'already on that page should not jump');
assert.equal(initialPageJump(5, 0, 1), 0);
assert.equal(initialPageJump(0, 0, 1), 0);

// 缩放档位：只走到存在的档，边界不越界。
assert.equal(nextZoom(100, 1), 125);
assert.equal(nextZoom(100, -1), 75);
assert.equal(nextZoom(50, -1), 50);
assert.equal(nextZoom(400, 1), 400);

// 连续滚动：页位置二分（offsetTop 相对 stage，页间有 gap）。
const positions = [
  { page: 1, top: 0, left: 0, width: 600, height: 800 },
  { page: 2, top: 814, left: 0, width: 600, height: 800 },
  { page: 3, top: 1628, left: 0, width: 600, height: 800 },
];
assert.equal(pageAtOffset(positions, 0), 1);
assert.equal(pageAtOffset(positions, 813), 1);
assert.equal(pageAtOffset(positions, 814), 2);
assert.equal(pageAtOffset(positions, 2000), 3);
assert.equal(pageAtOffset([], 100), 0);
assert.equal(pageAtOffset(positions, -5), 1);

// 缩放锚点：视口中心落在页内的比例，缩放后按同一比例还原。
const anchor = captureAnchor(positions, 1000, 400, 0, 300);
assert.equal(anchor.page, 2);
assert.ok(Math.abs(anchor.ratioY - ((1000 + 400 - 814) / 800)) < 1e-9);
const target = scrollTarget(positions, anchor);
assert.ok(Math.abs(target.top - 1000) < 1e-9);
assert.ok(Math.abs(target.left - 0) < 1e-9, 'horizontal anchor should round-trip');

// 偏好：连续滚动默认开；全局偏好压过单篇旧字段。
const defaults = mergePrefs({}, {});
assert.equal(defaults.scrollMode, true);
assert.equal(defaults.zoomMode, 'fit-width');
assert.equal(defaults.zoomPct, 100);
assert.equal(defaults.dark, false);
assert.equal(mergePrefs({ scrollMode: false }, { scrollMode: true }).scrollMode, false);
assert.equal(mergePrefs({}, { scrollMode: false, zoomMode: 'custom', zoomPct: 150 }).scrollMode, false);
assert.equal(mergePrefs({}, { zoomMode: 'custom', zoomPct: 150 }).zoomPct, 150);
assert.equal(mergePrefs({ dark: true }, {}).dark, true);

// 旧前缀的阅读偏好/书签要能无损迁移到 dsh-lectero:*。
store.set('dsh-kb-reader:reader:global', JSON.stringify({ scrollMode: false, dark: true, zoomPct: 88 }));
const migratedGlobal = readGlobalPrefs();
assert.equal(migratedGlobal.scrollMode, false, 'legacy reader prefs should be readable');
assert.equal(migratedGlobal.dark, true);
assert.ok(store.has('dsh-lectero:reader:global'), 'legacy reader prefs should be copied to the new key');

writeGlobalPrefs({ scrollMode: false, zoomPct: 125 });
const globalRoundTrip = readGlobalPrefs();
assert.equal(globalRoundTrip.scrollMode, false);
assert.equal(globalRoundTrip.zoomPct, 125);

writeBookmarks('p1', [
  { page: 3, label: 'methods', createdAt: 2 },
  { page: 1, label: '', createdAt: 1 },
  { page: 3, label: 'duplicate', createdAt: 3 },
  { page: 0, label: 'bad', createdAt: 4 },
]);
const bm = readBookmarks('p1');
assert.equal(bm.length, 2);
assert.equal(bm[0].page, 1);
assert.equal(bm[0].label, '');
assert.equal(bm[1].label, 'methods');
assert.equal(readBookmarks('missing').length, 0);
store.set('dsh-kb-reader:bookmarks:legacy-paper', JSON.stringify([{ page: 5, label: 'old', createdAt: 1 }]));
const migratedBookmarks = readBookmarks('legacy-paper');
assert.equal(migratedBookmarks.length, 1, 'legacy bookmarks should be readable');
assert.equal(migratedBookmarks[0].label, 'old');
assert.ok(store.has('dsh-lectero:bookmarks:legacy-paper'), 'legacy bookmarks should migrate to the new key');
assert.equal(joinItems([{ str: 'FAST' }, { str: 'TRACK' }, { str: 'PAPER' }]), 'FAST TRACK PAPER');
assert.equal(joinItems([{ str: '剪切' }, { str: '波' }]), '剪切波');
assert.equal(joinItems([{ str: 'F' }, { str: 'A' }, { str: 'S' }, { str: 'T' }]), 'FAST');
assert.equal(joinItems([{ str: 'FA S T' }, { str: 'T R A C K' }, { str: 'PA P E R' }]), 'FAST TRACK PAPER');
assert.equal(joinItems([
  { str: 'FAST', transform: [1, 0, 0, 1, 0, 0], width: 20 },
  { str: 'TRACK', transform: [1, 0, 0, 1, 24, 0], width: 25 },
]), 'FAST TRACK');
assert.equal(joinItems([
  { str: 'F', transform: [1, 0, 0, 1, 0, 0], width: 5 },
  { str: 'A', transform: [1, 0, 0, 1, 5, 0], width: 5 },
]), 'FA');
assert.equal(safeUrl('https://example.com/x'), 'https://example.com/x');
assert.equal(safeUrl('//example.com/x'), 'https://example.com/x');
assert.equal(safeUrl('javascript:alert(1)'), '');
assert.equal(safeUrl('data:text/html,x'), '');
assert.equal(safeUrl('/relative'), '');
assert.equal(pageRotation({ rotate: 90 }, 0), 90, 'intrinsic page rotation must be preserved');
assert.equal(pageRotation({ rotate: 90 }, 90), 180, 'user rotation must add to intrinsic rotation');
assert.equal(pageRotation({ rotate: 270 }, 180), 90, 'rotation must wrap at 360');

const items = [
  { str: 'Shear' },
  { str: ' wave' },
  { str: ' splitting' },
  { str: ' above small earthquakes' },
];

assert.equal(search(items, 'shear wave splitting').length, 1, 'multi-word query should span items');
assert.equal(search(items, 'shear wave splitting')[0].fromItem, 0);
assert.equal(search(items, 'shear wave splitting')[0].toItem, 2);
assert.equal(search([{ str: 'Shear-wave splitting' }], 'shear wave').length, 1, 'hyphen should be ignored as a separator');
assert.equal(search([{ str: 'shearwave' }], 'shear').length, 0, 'whole-word English must not match inside a word');
assert.equal(search([{ str: 'a shear wave' }], 'shear').length, 1, 'whole-word English must match a standalone word');
assert.equal(search([{ str: '剪切波' }, { str: '分裂' }], '波分').length, 1, 'Chinese substring should match across items');
assert.equal(search([{ str: 'nothing here' }], 'zzz').length, 0);

const sameLine = merge([
  { xMin: 10, yMin: 10, xMax: 20, yMax: 20 },
  { xMin: 21, yMin: 10, xMax: 40, yMax: 20 },
]);
assert.equal(sameLine.length, 1, 'adjacent same-line rects should merge');
assert.equal(sameLine[0].xMax, 40);
const differentLine = merge([
  { xMin: 10, yMin: 10, xMax: 20, yMax: 20 },
  { xMin: 10, yMin: 30, xMax: 20, yMax: 40 },
]);
assert.equal(differentLine.length, 2, 'different-line rects must not merge');

const viewport = {
  convertToViewportPoint: (x, y) => [x * 2, y * 2],
};
const css = toCss(viewport, 100, { xMin: 10, yMin: 10, xMax: 20, yMax: 20 });
assert.ok(css, 'coordinate conversion should return a box');
assert.equal(css.left, 20);
assert.equal(css.top, 160);
assert.equal(css.width, 20);
assert.equal(css.height, 20);

// CropBox 的 yMin 不为 0 时，翻转基准应是 viewBox[3]，不是页高。
const offsetViewport = {
  viewBox: [0, 10, 100, 110],
  convertToViewportPoint: (x, y) => [x, y],
};
const offsetCss = toCss(offsetViewport, 100, { xMin: 0, yMin: 10, xMax: 10, yMax: 20 });
assert.equal(offsetCss.top, 90, 'CropBox y offset should use viewBox yMax');
assert.equal(offsetCss.height, 10);

// 整篇搜索：进度回调、跨页命中、abort。
const fakePages = [1, 2, 3].map((page) => ({
  getTextContent: async () => ({ items: [{ str: page === 2 ? 'nothing here' : 'shear wave' }] }),
}));
const fakeDoc = {
  numPages: 3,
  getPage: async (page) => fakePages[page - 1],
};
const progress = [];
const paperResult = await searchPaper(fakeDoc, new Map(), 'shear wave', 100, (done, total) => progress.push([done, total]));
assert.equal(paperResult.total, 2);
assert.equal(paperResult.hits.map((hit) => hit.page).join(','), '1,3');
assert.ok(progress.length >= 2, 'progress callback should fire');
assert.equal(progress[progress.length - 1][1], 3, 'progress total should be page count');

const ac = new AbortController();
ac.abort();
const aborted = await searchPaper(fakeDoc, new Map(), 'shear wave', 100, null, ac.signal);
assert.equal(aborted.total, 0, 'aborted search should stop before scanning');

// Zotero 高亮：rects 是数字数组、PDF 左下角原点；旧数据仍是左上角对象。
{
  const side = 300;
  const viewport = {
    viewBox: [0, 0, side, side],
    convertToViewportPoint: (x, y) => [x, side - y],
  };
  const topLeft = toCss(viewport, side, { xMin: 10, yMin: 20, xMax: 30, yMax: 40 });
  assert.equal(topLeft.top, 20, 'legacy top-left bbox keeps its old flip');
  const native = toCss(viewport, side, {
    xMin: 10, yMin: 20, xMax: 30, yMax: 40, origin: 'pdf-bottom-left',
  });
  assert.equal(native.top, 260, 'zotero bottom-left bbox must not be flipped twice');
  const rects = bboxRects({ rects: [[1, 2, 3, 4]], rectsOrigin: 'pdf-bottom-left' });
  assert.deepEqual(JSON.parse(JSON.stringify(rects)), [{ xMin: 1, yMin: 2, xMax: 3, yMax: 4, origin: 'pdf-bottom-left' }]);
  assert.equal(bboxRects({ rects: [] }).length, 0);
}

console.log('reader v2 pure-function tests passed');

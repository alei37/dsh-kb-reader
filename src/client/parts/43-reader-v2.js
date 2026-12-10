// ===========================================================================
// 43-reader-v2 — PDF 原生阅读器。
//
// 这一版把「页图 + 词框」换成 PDF.js canvas + TextLayer，并保留 v1 作为
// 兜底：测试环境没有 require.async、PDF 坏了、老 Host 没有 PDF 时，退回
// LegacyReaderPanel，而不是白屏。
//
// 交互目标是对标 Zotero 阅读器：任意缩放清晰、划词是真文本、目录/链接/
// 查找来自 PDF、标注直接落在页面上、键盘能读完一篇。
// ===========================================================================

const READER_PREFS_PREFIX = 'dsh-lectero:reader:';
const LEGACY_READER_PREFS_PREFIX = 'dsh-kb-reader:reader:';
const READER_GLOBAL_PREFS_KEY = READER_PREFS_PREFIX + 'global';
const LEGACY_READER_GLOBAL_PREFS_KEY = LEGACY_READER_PREFS_PREFIX + 'global';

// 独立于 10-shared 的 localStorage 小工具：本文件在 test-reader-v2 里单独跑，
// 不能依赖共享闭包里的 readStorage。读新 key，读不到回退旧 dsh-kb-reader:*
// 并顺手迁移，保证阅读偏好不丢。
function readStorageValue(key, legacyKey) {
  try {
    const store = window.localStorage;
    if (!store) return null;
    const current = store.getItem(key);
    if (current != null) return current;
    const legacy = store.getItem(legacyKey);
    if (legacy == null) return null;
    try { store.setItem(key, legacy); } catch { /* 配额满也先用旧值 */ }
    return legacy;
  } catch { return null; }
}

function writeStorageValue(key, value) {
  try { window.localStorage?.setItem(key, value); } catch { /* 隐私模式/配额满：不阻断阅读 */ }
}
const PDF_ZOOM_STEPS = [50, 75, 100, 125, 150, 200, 300, 400];
const PDF_GUTTER = 16;
const PDF_FIND_DEBOUNCE = 150;
const PDF_DEFAULT_SCROLL_MODE = true;
const PDF_EMPTY_LIST = [];

/** 单篇偏好：旋转/专注，以及旧版本写在这里的缩放字段（迁移用）。 */
function readReaderPrefs(id) {
  try {
    const raw = readStorageValue(READER_PREFS_PREFIX + id, LEGACY_READER_PREFS_PREFIX + id);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch { return {}; }
}

function writeReaderPrefs(id, prefs) {
  if (!id) return;
  writeStorageValue(READER_PREFS_PREFIX + id, JSON.stringify(prefs));
}

/** 全局偏好：连续滚动/缩放/夜间，所有论文共用一份，像 Zotero 的 View 菜单。 */
function readGlobalReaderPrefs() {
  try {
    const raw = readStorageValue(READER_GLOBAL_PREFS_KEY, LEGACY_READER_GLOBAL_PREFS_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch { return {}; }
}

function writeGlobalReaderPrefs(prefs) {
  writeStorageValue(READER_GLOBAL_PREFS_KEY, JSON.stringify(prefs || {}));
}

function mergeReaderPrefs(globalPrefs, localPrefs) {
  const global = globalPrefs && typeof globalPrefs === 'object' ? globalPrefs : {};
  const local = localPrefs && typeof localPrefs === 'object' ? localPrefs : {};
  // 旧版本把缩放/滚动写在单篇 key 下：本地字段只是迁移来源，全局字段优先。
  return {
    zoomMode: global.zoomMode || local.zoomMode || 'fit-width',
    zoomPct: Number(global.zoomPct) || Number(local.zoomPct) || 100,
    scrollMode: global.scrollMode === undefined
      ? (local.scrollMode === undefined ? PDF_DEFAULT_SCROLL_MODE : Boolean(local.scrollMode))
      : Boolean(global.scrollMode),
    dark: global.dark === undefined ? Boolean(local.dark) : Boolean(global.dark),
    rotation: Number(local.rotation) || 0,
    focus: Boolean(local.focus),
  };
}

function nextZoomStep(currentPct, direction) {
  if (direction > 0) {
    return PDF_ZOOM_STEPS.find((value) => value > currentPct + 2) ?? PDF_ZOOM_STEPS[PDF_ZOOM_STEPS.length - 1];
  }
  const lower = PDF_ZOOM_STEPS.filter((value) => value < currentPct - 2);
  return lower.length ? lower[lower.length - 1] : PDF_ZOOM_STEPS[0];
}

/**
 * 连续滚动时页的位置缓存。offsetTop 相对 stage，页尺寸由 shell 固定，
 * 缩放/旋转/页数变化后才需要重新量一次；滚动时只做二分，不再逐页
 * getBoundingClientRect()。
 */
function pageAtOffset(positions, y) {
  if (!Array.isArray(positions) || positions.length === 0) return 0;
  let lo = 0;
  let hi = positions.length - 1;
  let found = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (Number(positions[mid].top) <= y) { found = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  return Number(positions[found].page) || 0;
}

/** 记录「视口参考点在当前页里的相对位置」，缩放/旋转后用同一比例还原。 */
function captureScrollAnchor(positions, scrollTop, viewY, scrollLeft, viewX) {
  if (!Array.isArray(positions) || positions.length === 0) return null;
  const page = pageAtOffset(positions, scrollTop + viewY) || Number(positions[0].page) || 1;
  const entry = positions.find((item) => Number(item.page) === page) || positions[0];
  const width = Math.max(1, Number(entry.width) || 1);
  const height = Math.max(1, Number(entry.height) || 1);
  return {
    page: Number(entry.page) || 1,
    ratioY: (scrollTop + viewY - Number(entry.top || 0)) / height,
    ratioX: (scrollLeft + viewX - Number(entry.left || 0)) / width,
    viewY,
    viewX,
  };
}

function scrollTargetForAnchor(positions, anchor) {
  if (!anchor || !Array.isArray(positions) || positions.length === 0) return null;
  const entry = positions.find((item) => Number(item.page) === Number(anchor.page));
  if (!entry) return null;
  const width = Math.max(1, Number(entry.width) || 1);
  const height = Math.max(1, Number(entry.height) || 1);
  return {
    top: Math.max(0, Number(entry.top || 0) + anchor.ratioY * height - anchor.viewY),
    left: Math.max(0, Number(entry.left || 0) + anchor.ratioX * width - anchor.viewX),
  };
}

function pdfPctToScale(pct) {
  const value = Number(pct);
  const safe = Number.isFinite(value) ? Math.min(800, Math.max(10, value)) : 100;
  return (safe / 100) * (96 / 72);
}

function pdfScaleToPct(scale) {
  const value = Number(scale);
  if (!Number.isFinite(value) || value <= 0) return 100;
  return Math.max(10, Math.min(800, Math.round(value * (72 / 96) * 100)));
}

function useElementBox(ref, token) {
  const [box, setBox] = kbrUseState({ width: 0, height: 0 });
  kbrUseEffect(() => {
    const node = ref.current;
    if (!node) return undefined;
    let frame = 0;
    const measure = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = 0;
        const width = node.clientWidth;
        const height = node.clientHeight;
        if (width <= 0 && height <= 0) return;
        setBox((prev) => (
          Math.abs(prev.width - width) < 0.5 && Math.abs(prev.height - height) < 0.5
            ? prev
            : { width, height }
        ));
      });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      if (typeof window !== 'undefined') window.addEventListener('resize', measure);
      return () => {
        if (frame) cancelAnimationFrame(frame);
        if (typeof window !== 'undefined') window.removeEventListener('resize', measure);
      };
    }
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [ref, token]);
  return box;
}

function ReaderBoot({ t }) {
  return h('div', { className: 'kbr-root kbr-reader kbr-reader-boot' },
    h('div', { className: 'kbr-boot-head' },
      h(Icon, { name: 'loader', size: 15 }),
      h('span', null, t('loading'))),
    h('div', { className: 'kbr-boot-page' },
      h(KbrSkeleton, { rows: 10 })));
}

function pageLabelAt(pageLabels, page) {
  const label = Array.isArray(pageLabels) ? pageLabels[Number(page) - 1] : null;
  return label == null || String(label).trim() === '' ? String(page) : String(label);
}

function resolvePageLabel(raw, pageCount, pageLabels) {
  const text = String(raw || '').trim();
  if (!text) return 0;
  const numeric = Number(text);
  if (Number.isInteger(numeric) && numeric >= 1 && numeric <= (pageCount || numeric)) return numeric;
  const needle = text.toLowerCase();
  const labels = Array.isArray(pageLabels) ? pageLabels : [];
  for (let index = 0; index < labels.length; index += 1) {
    if (String(labels[index] || '').trim().toLowerCase() === needle) return index + 1;
  }
  return 0;
}

/**
 * ReaderBody 的 key 固定为论文 id 后，tab 参数里的页码变化走这里判断：
 * 只有「真的变了」且「不是当前页」才跳，避免首次挂载/重复参数触发多余 goto。
 */
function initialPageJump(previousPage, nextPage, currentPage) {
  const next = Number(nextPage) || 0;
  const previous = Number(previousPage) || 0;
  const current = Number(currentPage) || 0;
  if (!next || next === previous || next === current) return 0;
  return next;
}

function PdfPageInput({ t, page, pageCount, pageLabels, onGoto }) {
  const display = pageLabelAt(pageLabels, page);
  const [draft, setDraft] = kbrUseState(display);
  kbrUseEffect(() => { setDraft(display); }, [display]);
  const commit = () => {
    const next = resolvePageLabel(draft, pageCount, pageLabels);
    if (next >= 1) onGoto(next);
    else setDraft(display);
  };
  const printed = Array.isArray(pageLabels) && pageLabels.length > 0
    ? pageLabelAt(pageLabels, page) + ' · ' + page + '/' + (pageCount || '?')
    : t('pageJump');
  return h('div', { className: 'kbr-pagegroup', title: printed },
    h('input', {
      className: 'kbr-pageinput',
      value: draft,
      inputMode: 'text',
      maxLength: 12,
      'aria-label': t('pageJump'),
      onChange: (event) => setDraft(event.target.value.slice(0, 12)),
      onBlur: commit,
      onKeyDown: (event) => {
        if (event.key === 'Enter') { event.preventDefault(); commit(); }
      },
    }),
    h('span', { className: 'kbr-pagetotal' }, '/ ' + (pageCount || '?')));
}

/**
 * 工具栏：只留高频动作，一行放得下就不要再占第二行。
 * 目录 / 页码 / 缩放 / 查找 / 标注 / 「···」；单页连续、旋转、夜间、专注、
 * 缩略图、书签、相关论文、外部打开都收进「···」，把高度还给正文。
 */
function PdfToolbar(props) {
  const {
    t, page, pageCount, pageLabels, zoomLabel, scrollMode, dark, rotation, focusMode,
    tocOpen, findOpen, thumbsOpen, bookmarksOpen, bookmarkCount, relatedOpen,
    drawerOpen, annotCount, hasPdf, read, starred,
    onGoto, onZoomIn, onZoomOut, onToggleToc, onToggleFind, onToggleDrawer,
    onFitWidth, onFitPage, onToggleScroll, onToggleDark, onRotate, onToggleFocus,
    onToggleThumbs, onToggleBookmarks, onToggleRelated, onOpenPdf,
    onToggleRead, onToggleStar,
  } = props;
  const [moreOpen, setMoreOpen] = kbrUseState(false);
  const moreRef = kbrUseRef(null);
  kbrUseEffect(() => {
    if (!moreOpen) return undefined;
    const onDown = (event) => {
      if (moreRef.current && !moreRef.current.contains(event.target)) setMoreOpen(false);
    };
    const onKey = (event) => { if (event.key === 'Escape') setMoreOpen(false); };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [moreOpen]);
  const progress = pageCount ? Math.max(1, Math.min(100, Math.round((page / pageCount) * 100))) : 0;
  const menuItem = (key, icon, label, onClick, active) => h('button', {
    key,
    type: 'button',
    className: 'kbr-pdf-more-item' + (active ? ' on' : ''),
    onClick: () => { setMoreOpen(false); onClick(); },
  }, h(Icon, { name: icon, size: 13 }), h('span', null, label), active ? h(Icon, { name: 'check', size: 12 }) : null);
  return h('div', { className: 'kbr-pdf-toolbar' },
    h('div', { className: 'kbr-pdf-tb-row kbr-pdf-tb-single' },
      h(KbrIconButton, { icon: 'toc', label: t('toc'), active: tocOpen, onClick: onToggleToc }),
      h('span', { className: 'kbr-tool-sep' }),
      h(KbrIconButton, { icon: 'chevronLeft', label: t('prevPage'), disabled: page <= 1, onClick: () => onGoto(page - 1) }),
      h(PdfPageInput, { t, page, pageCount, pageLabels, onGoto }),
      h(KbrIconButton, { icon: 'chevronRight', label: t('nextPage'), disabled: pageCount ? page >= pageCount : true, onClick: () => onGoto(page + 1) }),
      h('span', { className: 'kbr-grow' }),
      h(KbrIconButton, { icon: 'minus', label: t('zoomOut'), onClick: onZoomOut }),
      h('span', { className: 'kbr-zoomlabel' }, zoomLabel + '%'),
      h(KbrIconButton, { icon: 'plus', label: t('zoomIn'), onClick: onZoomIn }),
      h('span', { className: 'kbr-tool-sep' }),
      h(KbrIconButton, { icon: 'search', label: t('findInPage'), active: findOpen, onClick: onToggleFind }),
      h('span', { className: 'kbr-pdf-iconwrap' },
        h(KbrIconButton, { icon: 'highlight', label: t('hlDrawer'), active: drawerOpen, onClick: onToggleDrawer }),
        annotCount > 0 ? h('span', { className: 'kbr-pdf-iconbadge' }, String(annotCount > 99 ? '99+' : annotCount)) : null),
      h('span', { className: 'kbr-pdf-morewrap', ref: moreRef },
        h(KbrIconButton, {
          icon: 'more',
          label: t('moreActions'),
          active: moreOpen,
          'aria-expanded': moreOpen,
          onClick: () => setMoreOpen((value) => !value),
        }),
        moreOpen
          ? h('div', { className: 'kbr-pdf-more', role: 'menu' },
            menuItem('scroll', 'scroll', t('scrollOn'), onToggleScroll, scrollMode),
            // 已读/星标放进 ···：阅读器里顺手就能标记，清单那边通过事件同步。
            menuItem('read', read ? 'check' : 'book', read ? t('unmarkRead') : t('markRead'), onToggleRead, Boolean(read)),
            menuItem('star', 'star', starred ? t('unstar') : t('star'), onToggleStar, Boolean(starred)),
            menuItem('fitWidth', 'fit', t('zoomFit'), onFitWidth),
            menuItem('fitPage', 'fitPage', t('zoomFitPage'), onFitPage),
            menuItem('rotate', 'rotate', t('rotatePage') + ' ' + rotation + '°', onRotate),
            menuItem('dark', dark ? 'sun' : 'moon', t('pdfDarkName'), onToggleDark, dark),
            menuItem('focus', 'eye', focusMode ? t('focusExit') : t('focusMode'), onToggleFocus, focusMode),
            menuItem('thumbs', 'grid', t('thumbsTitle'), onToggleThumbs, thumbsOpen),
            menuItem('bookmarks', 'bookmark', t('bookmarks'), onToggleBookmarks, bookmarksOpen),
            menuItem('related', 'link', t('relatedTitle'), onToggleRelated, relatedOpen),
            hasPdf ? menuItem('external', 'external', t('openPdf'), onOpenPdf) : null)
          : null)),
    h('div', { className: 'kbr-pdf-progress', 'aria-hidden': 'true' },
      h('span', { style: { width: progress + '%' } })));
}

/**
 * 划词浮条：一个浮层，上排标记类型 + 颜色（点色即落标注），下排读的动作。
 * v2 早期是「颜色条 + 动作条」两个 fixed 浮层，位置各算各的，窄侧栏里
 * 经常互相压住；Zotero 的做法是一条紧凑工具条，这里照做。
 */
function PdfSelectionBubble({ t, anchor, busy, mode, onMode, onPick, onAction }) {
  if (!anchor) return null;
  const full = 340;
  const paneLeft = Number.isFinite(anchor.paneLeft) ? anchor.paneLeft : 0;
  const paneWidth = Number.isFinite(anchor.paneWidth) && anchor.paneWidth > 0
    ? anchor.paneWidth
    : (typeof window === 'undefined' ? 400 : window.innerWidth);
  const width = Math.min(full, Math.max(236, paneWidth - 12));
  const left = Math.max(paneLeft + 6, Math.min(anchor.left - 8, paneLeft + paneWidth - width - 6));
  const below = anchor.top < 132;
  const top = below ? anchor.bottom + 8 : Math.max(8, anchor.top - 116);
  const modes = [
    ['highlight', 'markHighlight', 'highlight'],
    ['underline', 'markUnderline', 'underline'],
    ['strikeout', 'markStrikeout', 'strike'],
  ];
  const actions = [
    ['translate', 'translate', 'translate'],
    ['ask', 'chat', 'askAi'],
    ['note', 'pencil', 'noteAction'],
    ['copy', 'copy', 'copy'],
  ];
  return h('div', {
    className: 'kbr-selbubble' + (below ? ' below' : ''),
    style: { left, top, width },
    role: 'dialog',
    'aria-label': t('hlColor'),
    onMouseDown: (event) => event.preventDefault(),
  },
    h('div', { className: 'kbr-selbubble-row kbr-selbubble-colors' },
      h('span', { className: 'kbr-markmodes' },
        modes.map(([key, labelKey, icon]) => h('button', {
          key,
          type: 'button',
          className: 'kbr-markmode' + ((mode || 'highlight') === key ? ' on' : ''),
          title: t(labelKey),
          'aria-label': t(labelKey),
          'aria-pressed': (mode || 'highlight') === key,
          disabled: busy,
          onClick: () => onMode(key),
        }, h(Icon, { name: icon, size: 12 })))),
      h('span', { className: 'kbr-selbubble-sep' }),
      HL_COLORS.map((color) => h('button', {
        key: color.key,
        type: 'button',
        className: 'kbr-swatch',
        title: t(color.labelKey),
        'aria-label': t(color.labelKey),
        'data-color': color.key,
        style: { '--sw-fill': color.fill, '--sw-ink': color.ink },
        disabled: busy,
        onClick: () => onPick(color.key),
      }, h('span', { className: 'kbr-swatch-dot' })))),
    h('div', { className: 'kbr-selbubble-row kbr-selbubble-actions' },
      actions.map(([key, icon, labelKey]) => h('button', {
        key,
        type: 'button',
        className: 'kbr-selbubble-act' + (key === 'ask' ? ' primary' : ''),
        title: t(labelKey),
        disabled: busy && key !== 'copy',
        onClick: () => onAction(key),
      }, h(Icon, { name: icon, size: 13 }), h('span', null, t(labelKey))))));
}

function PdfAnnotationPopover(props) {
  const { t, item, anchor, busy, onClose, onRecolor, onComment, onDelete, onCopyCitation } = props;
  const [draft, setDraft] = kbrUseState(item?.note || '');
  kbrUseEffect(() => { setDraft(item?.note || ''); }, [item?.id, item?.note]);
  if (!item || !anchor) return null;
  const full = 302;
  const paneLeft = Number.isFinite(anchor.paneLeft) ? anchor.paneLeft : 0;
  const paneWidth = Number.isFinite(anchor.paneWidth) && anchor.paneWidth > 0
    ? anchor.paneWidth
    : (typeof window === 'undefined' ? 400 : window.innerWidth);
  const width = Math.min(full, Math.max(220, paneWidth - 16));
  const left = Math.max(paneLeft + 6, Math.min(anchor.left - 12, paneLeft + paneWidth - width - 6));
  const top = Math.max(8, Math.min((anchor.bottom || anchor.top || 0) + 8, (typeof window === 'undefined' ? 800 : window.innerHeight) - 260));
  const markLabel = item.bbox && bboxMark(item.bbox) === 'underline'
    ? t('markUnderline')
    : (item.bbox && bboxMark(item.bbox) === 'strikeout' ? t('markStrikeout') : t('markHighlight'));
  return h('div', {
    className: 'kbr-pdf-pop',
    style: { left, top, width },
    role: 'dialog',
    'aria-label': t('hlDrawer'),
    onMouseDown: (event) => event.stopPropagation(),
  },
    h('div', { className: 'kbr-pdf-pop-head' },
      h('span', { className: 'kbr-pill' }, 'p' + item.page),
      h('span', { className: 'kbr-pdf-pop-kind' }, markLabel),
      h('span', { className: 'kbr-grow' }),
      h(KbrIconButton, { icon: 'close', label: t('close'), onClick: onClose })),
    h('div', { className: 'kbr-pdf-pop-quote' }, truncate(item.quote || '', 180)),
    h('div', { className: 'kbr-pdf-pop-colors' },
      HL_COLORS.map((color) => h('button', {
        key: color.key,
        type: 'button',
        className: 'kbr-swatch' + (item.color === color.key ? ' on' : ''),
        title: t(color.labelKey),
        'aria-label': t(color.labelKey),
        'data-color': color.key,
        style: { '--sw-fill': color.fill, '--sw-ink': color.ink },
        disabled: busy,
        onClick: () => onRecolor(item.id, color.key),
      }, h('span', { className: 'kbr-swatch-dot' })))),
    h('textarea', {
      className: 'kbr-pdf-pop-note',
      value: draft,
      placeholder: t('hlCommentPlaceholder'),
      onChange: (event) => setDraft(event.target.value),
      onKeyDown: (event) => {
        if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') onComment(item.id, draft.trim());
        if (event.key === 'Escape') onClose();
      },
    }),
    h('div', { className: 'kbr-pdf-pop-foot' },
      h(KbrButton, { size: 'sm', variant: 'primary', icon: 'check', disabled: busy, onClick: () => onComment(item.id, draft.trim()) }, t('save')),
      h(KbrButton, { size: 'sm', icon: 'copy', onClick: () => onCopyCitation(item) }, t('hlCopyCitation')),
      h(KbrButton, { size: 'sm', variant: 'ghost', icon: 'trash', disabled: busy, onClick: () => onDelete(item.id) }, t('delete'))));
}

/** 标注抽屉的筛选条：全部 / 标注 / 笔记 / 本页 + 五色。 */
function PdfAnnotationFilters({ t, filter, color, pageOnly, onFilter, onColor, onPageOnly }) {
  return h('div', { className: 'kbr-rv-filters kbr-pdf-annot-filters' },
    [['all', t('rvFilterAll')], ['hl', t('rvFilterAnnots')], ['note', t('rvFilterNotes')]].map(([key, label]) => h('button', {
      key,
      type: 'button',
      className: 'kbr-rv-chip' + (filter === key ? ' on' : ''),
      'aria-pressed': filter === key,
      onClick: () => onFilter(key),
    }, label)),
    h('button', {
      type: 'button',
      className: 'kbr-rv-chip' + (pageOnly ? ' on' : ''),
      'aria-pressed': pageOnly,
      onClick: () => onPageOnly(!pageOnly),
    }, t('filterThisPage')),
    h('span', { className: 'kbr-rv-colors' },
      HL_COLORS.map((entry) => h('button', {
        key: entry.key,
        type: 'button',
        className: 'kbr-swatch' + (color === entry.key ? ' on' : ''),
        title: t(entry.labelKey),
        'aria-label': t(entry.labelKey),
        'data-color': entry.key,
        style: { '--sw-fill': entry.fill, '--sw-ink': entry.ink },
        onClick: () => onColor(color === entry.key ? null : entry.key),
      }, h('span', { className: 'kbr-swatch-dot' })))));
}

function PdfReaderPanel({ t, id, initialPage, face, title }) {
  // 全局偏好（连续/缩放/夜间）所有论文共用；旋转/专注按篇记录。
  const [prefs] = kbrUseState(() => mergeReaderPrefs(readGlobalReaderPrefs(), readReaderPrefs(id)));
  const faceRef = kbrUseRef(face);
  faceRef.current = face;
  const currentIdRef = kbrUseRef(id);
  currentIdRef.current = id;

  const [page, setPage] = kbrUseState(() => Math.max(1, Number(initialPage) || 1));
  const [pageCount, setPageCount] = kbrUseState(0);
  const [detail, setDetail] = kbrUseState(null);
  const [reloadTick, setReloadTick] = kbrUseState(0);
  const [docState, setDocState] = kbrUseState({ status: 'idle', error: '' });
  const [docEntry, setDocEntry] = kbrUseState(null);
  const [pageSizes, setPageSizes] = kbrUseState(null);
  const [doc, setDoc] = kbrUseState(null);
  const [lib, setLib] = kbrUseState(null);
  const [error, setError] = kbrUseState('');

  const [guide, setGuide] = kbrUseState(null);
  const [translations, setTranslations] = kbrUseState([]);
  const [notes, setNotes] = kbrUseState([]);
  const [annotations, setAnnotations] = kbrUseState([]);
  const [notesOpen, setNotesOpen] = kbrUseState(false);
  const [currentTranslation, setCurrentTranslation] = kbrUseState(null);
  const [translationsOpen, setTranslationsOpen] = kbrUseState(false);
  const [selection, setSelection] = kbrUseState(null);
  const [anchor, setAnchor] = kbrUseState(null);
  const [markMode, setMarkMode] = kbrUseState('highlight');
  const [modal, setModal] = kbrUseState(false);
  const [busy, setBusy] = kbrUseState(false);
  const [toast, setToast] = kbrUseState('');
  const [activeAnnotId, setActiveAnnotId] = kbrUseState('');
  const [annotAnchor, setAnnotAnchor] = kbrUseState(null);
  const [annotFilter, setAnnotFilter] = kbrUseState('all');
  const [annotColor, setAnnotColor] = kbrUseState(null);
  const [pageOnly, setPageOnly] = kbrUseState(false);

  const [zoomMode, setZoomMode] = kbrUseState(prefs.zoomMode || 'fit-width');
  const [zoomPct, setZoomPct] = kbrUseState(Number(prefs.zoomPct) || 100);
  const [scrollMode, setScrollMode] = kbrUseState(Boolean(prefs.scrollMode));
  const [rotation, setRotation] = kbrUseState(Number(prefs.rotation) || 0);
  const [dark, setDark] = kbrUseState(Boolean(prefs.dark));
  const [focusMode, setFocusMode] = kbrUseState(Boolean(prefs.focus));
  const [spaceHeld, setSpaceHeld] = kbrUseState(false);
  const [panning, setPanning] = kbrUseState(false);

  const [tocOpen, setTocOpen] = kbrUseState(false);
  const [pageLabels, setPageLabels] = kbrUseState([]);
  const [bookmarks, setBookmarks] = kbrUseState(() => readBookmarks(id));
  const [bookmarksOpen, setBookmarksOpen] = kbrUseState(false);
  const [recent, setRecent] = kbrUseState([]);
  const [toc, setToc] = kbrUseState(null);
  const [tocBusy, setTocBusy] = kbrUseState(false);
  const [thumbsOpen, setThumbsOpen] = kbrUseState(false);
  const [relatedOpen, setRelatedOpen] = kbrUseState(false);
  const [related, setRelated] = kbrUseState(null);

  const [findOpen, setFindOpen] = kbrUseState(false);
  const [findText, setFindText] = kbrUseState('');
  const [findScope, setFindScope] = kbrUseState('page');
  const [findStep, setFindStep] = kbrUseState(0);
  const [findBusy, setFindBusy] = kbrUseState(false);
  const [pageMatches, setPageMatches] = kbrUseState([]);
  const [paperHits, setPaperHits] = kbrUseState([]);
  const [paperBusy, setPaperBusy] = kbrUseState(false);
  const [paperProgress, setPaperProgress] = kbrUseState({ done: 0, total: 0 });
  const [paperNoText, setPaperNoText] = kbrUseState(false);
  // 阅读器里也能改已读/星标；和清单双向同步靠 kbrBus。
  const [starred, setStarred] = kbrUseState(false);

  const rootRef = kbrUseRef(null);
  const stageRef = kbrUseRef(null);
  const toastTimer = kbrUseRef(null);
  // 同一标注的改色/评论/删除请求去重：连点两次 Save 或连点两个颜色时，
  // 后一个请求可能先返回，旧响应把界面颜色改回去。
  const annotInflightRef = kbrUseRef(new Set());
  const pageRef = kbrUseRef(page);
  pageRef.current = page;
  const resumedRef = kbrUseRef('');
  const stageHoverRef = kbrUseRef(false);
  const pageTopsRef = kbrUseRef(PDF_EMPTY_LIST);
  const pendingAnchorRef = kbrUseRef(null);
  const scrollRafRef = kbrUseRef(0);
  const spaceRef = kbrUseRef(false);
  const panRef = kbrUseRef(null);
  const keyRef = kbrUseRef(null);
  const scaleRef = kbrUseRef(1);
  const firstGeometry = kbrUseRef(true);
  const lastPointerRef = kbrUseRef(null);
  const pendingScrollPageRef = kbrUseRef(0);
  const stageBox = useElementBox(stageRef, detail && docState.status === 'ready' ? 1 : 0);

  const notify = kbrUseCallback((message) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 1900);
  }, []);
  kbrUseEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);
  kbrUseEffect(() => {
    setBookmarks(readBookmarks(id));
    setRecent([]);
    setBookmarksOpen(false);
  }, [id]);

  // 星标状态：清单里标过核心的，阅读器打开时就该是选中态。
  kbrUseEffect(() => {
    let alive = true;
    const fn = faceRef.current?.listShelf;
    if (typeof fn !== 'function') return () => { alive = false; };
    Promise.resolve()
      .then(() => fn.call(faceRef.current))
      .then((data) => {
        if (!alive || !Array.isArray(data?.shelf)) return;
        setStarred(data.shelf.some((item) => String(item.paperId) === String(id)));
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [id, face]);

  // 清单那边改了同一篇的已读/星标，阅读器开着的这一份也要跟上。
  kbrUseEffect(() => kbrBus.on((kind, payload) => {
    if (!payload) return;
    const target = String(payload.id || payload.paperId || '');
    if (target !== String(id)) return;
    if (kind === 'read') {
      setDetail((prev) => (prev ? { ...prev, paper: { ...prev.paper, read: Boolean(payload.read) } } : prev));
    } else if (kind === 'star') {
      setStarred(Boolean(payload.starred));
    }
  }), [id]);

  // 阅读器内标记：先等 Host 成功再改本地，失败给出错误而不是假装成功。
  const toggleReadState = () => {
    const next = !detail?.paper?.read;
    Promise.resolve()
      .then(() => faceRef.current?.setRead?.(id, next))
      .then(() => {
        setDetail((prev) => (prev ? { ...prev, paper: { ...prev.paper, read: next } } : prev));
        notify(next ? t('readToast') : t('unreadToast'));
      })
      .catch((err) => setError(err?.message || t('loadError')));
  };

  const toggleStarState = () => {
    const fn = faceRef.current?.toggleShelf;
    if (typeof fn !== 'function') return;
    const next = !starred;
    Promise.resolve()
      .then(() => fn.call(faceRef.current, id, next))
      .then((res) => {
        setStarred(Boolean(res?.starred ?? next));
        notify(next ? t('starToast') : t('unstarToast'));
      })
      .catch((err) => setError(err?.message || t('loadError')));
  };

  kbrUseEffect(() => {
    let alive = true;
    if (!doc || docState.status !== 'ready') {
      setPageLabels([]);
      return () => { alive = false; };
    }
    Promise.resolve()
      .then(() => (typeof doc.getPageLabels === 'function' ? doc.getPageLabels() : []))
      .then((labels) => { if (alive) setPageLabels(Array.isArray(labels) ? labels : []); })
      .catch(() => { if (alive) setPageLabels([]); });
    return () => { alive = false; };
  }, [doc, docState.status, id]);

  const persistBookmarks = (next) => {
    setBookmarks(next);
    writeBookmarks(id, next);
  };

  const addBookmark = (rawLabel) => {
    const total = pageCount || Number(page) || 1;
    const target = Math.min(Math.max(1, Number(page) || 1), total);
    const label = String(rawLabel || '').trim().slice(0, 80);
    const existing = bookmarks.find((item) => Number(item.page) === target);
    const next = existing
      ? bookmarks.map((item) => (Number(item.page) === target ? { ...item, label } : item))
      : [...bookmarks, { page: target, label, createdAt: Date.now() }];
    next.sort((a, b) => (a.page - b.page) || (a.createdAt - b.createdAt));
    persistBookmarks(next.slice(0, 40));
    notify(t('bookmarkAdded'));
  };

  const removeBookmark = (target) => {
    persistBookmarks(bookmarks.filter((item) => Number(item.page) !== Number(target)));
    notify(t('bookmarkDeleted'));
  };

  const toggleBookmarks = () => {
    const next = !bookmarksOpen;
    setBookmarksOpen(next);
    if (next) { setTocOpen(false); setThumbsOpen(false); setRelatedOpen(false); }
  };

  // ---------------------------------------------------------------- load detail
  const loadNotes = kbrUseCallback(() => {
    const fn = faceRef.current?.listNotes;
    if (typeof fn !== 'function') return Promise.resolve();
    return Promise.resolve()
      .then(() => fn.call(faceRef.current, { paperId: id }))
      .then((data) => {
        if (currentIdRef.current !== id) return;
        setNotes(Array.isArray(data?.notes) ? data.notes : []);
      })
      .catch(() => {});
  }, [id]);

  const loadAnnotations = kbrUseCallback(() => {
    const fn = faceRef.current?.listAnnotations;
    if (typeof fn !== 'function') return Promise.resolve();
    return Promise.resolve()
      .then(() => fn.call(faceRef.current, id))
      .then((data) => {
        if (currentIdRef.current !== id) return;
        setAnnotations(Array.isArray(data?.annotations) ? data.annotations : []);
      })
      .catch(() => {});
  }, [id]);

  const loadTranslations = kbrUseCallback(() => {
    const fn = faceRef.current?.getTranslations;
    if (typeof fn !== 'function') return Promise.resolve();
    return Promise.resolve()
      .then(() => fn.call(faceRef.current, id))
      .then((items) => {
        if (currentIdRef.current !== id) return;
        setTranslations(Array.isArray(items) ? items : []);
      })
      .catch(() => {});
  }, [id]);

  kbrUseEffect(() => {
    let alive = true;
    setDetail(null);
    setPageCount(0);
    setDocState({ status: 'idle', error: '' });
    setDoc(null);
    setLib(null);
    setDocEntry(null);
    setPageSizes(null);
    setPageLabels([]);
    setError('');
    setAnnotations([]);
    setNotes([]);
    setTranslations([]);
    setSelection(null);
    setAnchor(null);
    setActiveAnnotId('');
    setAnnotAnchor(null);
    setPageMatches([]);
    setPaperHits([]);
    setToc(null);
    setRelated(null);
    setGuide({ loading: true });
    Promise.resolve()
      .then(() => faceRef.current?.loadDetail?.(id))
      .then((data) => {
        if (!alive || !data) return;
        setDetail(data);
        const fallbackCount = Math.max(
          Number(data?.pageCount) || 0,
          Array.isArray(data?.pages) ? data.pages.length : 0,
          Array.isArray(data?.figures) ? data.figures.length : 0,
        );
        setPageCount(fallbackCount);
      })
      .catch((err) => { if (alive) setError(err?.message || t('loadError')); });
    Promise.resolve()
      .then(() => faceRef.current?.loadGuide?.(id))
      .then((data) => { if (alive) setGuide({ ...(data || {}), loading: false }); })
      .catch(() => { if (alive) setGuide({ card: null, related: [], loading: false, failed: true }); });
    loadTranslations();
    loadNotes();
    loadAnnotations();
    return () => { alive = false; };
  }, [id, reloadTick, loadTranslations, loadNotes, loadAnnotations, t]);

  // ---------------------------------------------------------------- PDF doc
  kbrUseEffect(() => {
    if (!detail) return undefined;
    if (!detail?.paper?.hasPdf) {
      setDocState({ status: 'abstract', error: '' });
      return undefined;
    }
    let alive = true;
    let release = null;
    setDocState({ status: 'loading', phase: 'fetch', error: '' });
    setDoc(null);
    setLib(null);
    setDocEntry(null);
    acquirePdfDocument(id, (state) => {
      if (!alive) return;
      if (state.phase === 'open') setDocState({ status: 'loading', phase: 'open', error: '' });
    }).then((entry) => {
      if (!alive) { entry.release(); return; }
      release = entry.release;
      setDocEntry(entry);
      setDoc(entry.doc);
      setLib(entry.lib);
      setPageCount(Number(entry.doc?.numPages) || 0);
      setDocState({ status: 'ready', error: '' });
      ensurePdfPageSizes(entry).then((sizes) => {
        if (alive && sizes) setPageSizes(sizes);
      }).catch(() => {});
    }).catch((err) => {
      if (!alive) return;
      if (err?.name === 'AbortError') return;
      setDocState({ status: 'legacy', error: err?.message || 'PDF unavailable' });
    });
    return () => {
      alive = false;
      if (typeof release === 'function') release();
    };
  // 只依赖 id 和 hasPdf：detail 的 read 字段会随「标记已读」被换成新对象，
  // 如果这里盯 detail 本身，每次已读切换都会释放并重开 PDF，滚动位置被重置。
  }, [id, detail?.paper?.hasPdf]);

  // 续读：首次进入没有显式页码时回到上次位置。
  kbrUseEffect(() => {
    if (!detail) return undefined;
    if (resumedRef.current === id) return undefined;
    resumedRef.current = id;
    if (Number(initialPage) > 1) {
      const target = Math.max(1, Number(initialPage));
      // 单页模式直接渲染目标页，不需要 scrollToPage；留下 pending 会在
      // 后来切到连续滚动时把读者拽回这个旧页码。
      if (scrollMode) pendingScrollPageRef.current = target;
      setPage(target);
      return undefined;
    }
    let alive = true;
    Promise.resolve()
      .then(() => faceRef.current?.getProgress?.())
      .then((map) => {
        const saved = Number(map?.[id]?.page);
        if (!alive || !Number.isFinite(saved) || saved < 2) return;
        const total = pageCount || 0;
        if (total && saved > total) return;
        // 续读只在页码变的时候滚动；等 doc/pageCount ready 后由下面的 effect 落位。
        if (scrollMode) pendingScrollPageRef.current = saved;
        setPage(saved);
        notify(t('resumed') + saved + t('resumedEnd'));
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [detail, id, initialPage, face, notify, t]);

  kbrUseEffect(() => {
    if (pageCount > 0 && page > pageCount) setPage(pageCount);
  }, [pageCount, page]);

  // 翻页/滚页都记进度：本地立即写，Host 节流 700ms。
  kbrUseEffect(() => {
    if (!detail) return undefined;
    writeLocalProgress(id, page);
    const timer = setTimeout(() => {
      Promise.resolve().then(() => faceRef.current?.setProgress?.(id, page)).catch(() => {});
    }, 700);
    return () => clearTimeout(timer);
  }, [detail, id, page]);

  kbrUseEffect(() => {
    writeGlobalReaderPrefs({ scrollMode, zoomMode, zoomPct, dark });
    writeReaderPrefs(id, { rotation, focus: focusMode });
  }, [id, zoomMode, zoomPct, scrollMode, dark, rotation, focusMode]);

  // ---------------------------------------------------------------- outline
  kbrUseEffect(() => {
    if (!doc) return undefined;
    let alive = true;
    setTocBusy(true);
    readPdfOutline(doc).then((items) => {
      if (!alive) return;
      if (items.length) {
        setToc(items);
        setTocBusy(false);
        return;
      }
      return Promise.resolve()
        .then(() => faceRef.current?.paperOutline?.(id))
        .then((fallback) => {
          if (!alive) return;
          setToc(Array.isArray(fallback) ? fallback : (fallback?.outline || []));
          setTocBusy(false);
        })
        .catch(() => { if (alive) { setToc([]); setTocBusy(false); } });
    }).catch(() => {
      if (!alive) return;
      setToc([]);
      setTocBusy(false);
    });
    return () => { alive = false; };
  }, [doc, id]);

  // ---------------------------------------------------------------- geometry
  const sizeFor = (pageNo) => pageSizes?.[pageNo] || pageSizes?.[1] || { width: 612, height: 792 };
  const currentSize = sizeFor(page);
  const rotated = rotation % 180 !== 0;
  const currentW = rotated ? currentSize.height : currentSize.width;
  const currentH = rotated ? currentSize.width : currentSize.height;
  const availW = Math.max(100, (stageBox.width || 360) - PDF_GUTTER * 2);
  const availH = Math.max(100, (stageBox.height || 600) - PDF_GUTTER * 2);
  const fitWidthScale = Math.max(0.12, availW / Math.max(1, currentW));
  const fitPageScale = Math.max(0.12, Math.min(fitWidthScale, availH / Math.max(1, currentH)));
  const scale = zoomMode === 'custom'
    ? pdfPctToScale(zoomPct)
    : ((zoomMode === 'fit-page' && !scrollMode) ? fitPageScale : fitWidthScale);
  const zoomLabel = pdfScaleToPct(scale);
  const dimsFor = (pageNo) => {
    const size = sizeFor(pageNo);
    const width = rotated ? size.height : size.width;
    const height = rotated ? size.width : size.height;
    return {
      width: Math.max(1, width * scale),
      height: Math.max(1, height * scale),
      pageHeight: size.height,
    };
  };

  const pageDims = dimsFor(page);
  const totalWidth = Math.max(1, pageDims.width);
  const totalHeight = Math.max(1, pageDims.height);

  // 页位置缓存：缩放/旋转/页数变化后才重新量；滚动只做二分。
  scaleRef.current = scale;

  const measurePageTops = kbrUseCallback(() => {
    const node = stageRef.current;
    if (!node) return PDF_EMPTY_LIST;
    const out = [];
    const nodes = node.querySelectorAll?.('[data-page]') || [];
    for (const el of nodes) {
      const pageNo = Number(el.getAttribute('data-page')) || out.length + 1;
      out.push({
        page: pageNo,
        top: el.offsetTop,
        left: el.offsetLeft,
        width: el.offsetWidth,
        height: el.offsetHeight,
      });
    }
    pageTopsRef.current = out;
    return out;
  }, []);

  kbrUseEffect(() => {
    if (docState.status !== 'ready' || !scrollMode) return undefined;
    const raf = requestAnimationFrame(() => { measurePageTops(); });
    return () => cancelAnimationFrame(raf);
  }, [docState.status, scrollMode, scale, rotation, pageCount, pageSizes, measurePageTops]);

  const dropOverlays = kbrUseCallback(() => {
    setSelection(null);
    setAnchor(null);
    setActiveAnnotId('');
    setAnnotAnchor(null);
    try { window.getSelection()?.removeAllRanges(); } catch { /* ignore */ }
  }, []);

  /** 记录视口参考点（鼠标或视口中心）落在当前页里的相对比例。 */
  const captureAnchorAt = kbrUseCallback((viewY, viewX) => {
    const node = stageRef.current;
    if (!node) return null;
    const positions = pageTopsRef.current.length ? pageTopsRef.current : measurePageTops();
    return captureScrollAnchor(
      positions,
      node.scrollTop,
      viewY === undefined ? node.clientHeight / 2 : viewY,
      node.scrollLeft,
      viewX === undefined ? node.clientWidth / 2 : viewX,
    );
  }, [measurePageTops]);

  const scrollToPage = kbrUseCallback((target) => {
    const node = stageRef.current;
    if (!node) return;
    if (!scrollMode) { node.scrollTop = 0; node.scrollLeft = 0; return; }
    const positions = pageTopsRef.current.length ? pageTopsRef.current : measurePageTops();
    const entry = positions.find((item) => Number(item.page) === Number(target));
    if (!entry) { node.scrollTop = 0; return; }
    node.scrollTop = Math.max(0, entry.top - 8);
    node.scrollLeft = 0;
  }, [scrollMode, measurePageTops]);

  /** 连续模式下的键盘滚动：不依赖 stage 有没有焦点。 */
  const scrollStageBy = kbrUseCallback((ratio) => {
    const node = stageRef.current;
    if (!node) return;
    const step = Math.max(120, node.clientHeight * Math.abs(ratio));
    const delta = ratio < 0 ? -step : step;
    node.scrollTop = Math.max(0, Math.min(node.scrollHeight - node.clientHeight, node.scrollTop + delta));
  }, []);

  const applyZoomPct = kbrUseCallback((nextPct, point) => {
    const pct = Math.max(10, Math.min(800, Math.round(Number(nextPct) || 100)));
    dropOverlays();
    pendingAnchorRef.current = captureAnchorAt(point?.y, point?.x);
    setZoomMode('custom');
    setZoomPct(pct);
  }, [captureAnchorAt, dropOverlays]);

  // 缩放到下一个/上一个档位：先记锚点再改状态，等重排后按比例还原。
  const stepZoom = kbrUseCallback((direction) => {
    const currentPct = pdfScaleToPct(scaleRef.current);
    const next = nextZoomStep(currentPct, direction);
    if (next === currentPct) return;
    applyZoomPct(next);
  }, [applyZoomPct]);

  const setZoomPreset = kbrUseCallback((mode) => {
    pendingAnchorRef.current = captureAnchorAt();
    dropOverlays();
    setZoomMode(mode);
  }, [captureAnchorAt, dropOverlays]);

  kbrUseEffect(() => {
    if (!scrollMode) { pendingAnchorRef.current = null; return undefined; }
    if (!stageRef.current) return undefined;
    if (firstGeometry.current) { firstGeometry.current = false; return undefined; }
    const raf = requestAnimationFrame(() => {
      const node = stageRef.current;
      if (!node) return;
      const positions = measurePageTops();
      const anchor = pendingAnchorRef.current;
      pendingAnchorRef.current = null;
      const target = anchor ? scrollTargetForAnchor(positions, anchor) : null;
      if (!target) return;
      node.scrollTop = target.top;
      node.scrollLeft = target.left;
    });
    return () => cancelAnimationFrame(raf);
  }, [scale, rotation, scrollMode, measurePageTops]);

  const goto = kbrUseCallback((next) => {
    const total = pageCount || 1;
    const target = Math.min(Math.max(1, Number(next) || 1), total);
    const from = Number(pageRef.current) || 1;
    if (from !== target) {
      setRecent((prev) => [{ page: from }, ...prev.filter((item) => item.page !== from)].slice(0, 6));
    }
    setPage(target);
    setFindStep(0);
    setActiveAnnotId('');
    setAnnotAnchor(null);
    setSelection(null);
    setAnchor(null);
    try { window.getSelection()?.removeAllRanges(); } catch { /* ignore */ }
    scrollToPage(target);
  }, [pageCount, scrollToPage]);

  // 切到连续滚动时，先回到当前页；否则会从第 1 页开始。
  kbrUseEffect(() => {
    if (!scrollMode) return undefined;
    const raf = requestAnimationFrame(() => scrollToPage(pageRef.current));
    return () => cancelAnimationFrame(raf);
  }, [scrollMode, pageCount, scrollToPage]);

  // 续读/首次带页码打开时，等页 shell 和页码都就绪后再滚到目标页。
  kbrUseEffect(() => {
    if (!scrollMode || docState.status !== 'ready') return undefined;
    const pending = pendingScrollPageRef.current;
    if (!pending) return undefined;
    pendingScrollPageRef.current = 0;
    const raf = requestAnimationFrame(() => scrollToPage(pending));
    return () => cancelAnimationFrame(raf);
  }, [scrollMode, docState.status, pageCount, page, scrollToPage]);

  // tab 参数里的页码变了（同一篇被再次打开/点引用跳页）：在组件内跳，
  // 不再靠 ReaderBody 的 key 变化把整棵树卸载重建。
  const initialPageRef = kbrUseRef(Number(initialPage) || 0);
  kbrUseEffect(() => {
    const next = Number(initialPage) || 0;
    const previous = initialPageRef.current;
    initialPageRef.current = next;
    const jump = initialPageJump(previous, next, pageRef.current);
    if (jump) goto(jump);
  }, [initialPage, goto]);

  const onStageScroll = () => {
    // 只收起浮层，不动选区：拖选到边缘时浏览器会自动滚动，清掉选区会让
    // 「选到一半突然没了」。
    if (anchor) setAnchor(null);
    if (activeAnnotId) { setActiveAnnotId(''); setAnnotAnchor(null); }
    if (!scrollMode) return;
    if (scrollRafRef.current) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = 0;
      const node = stageRef.current;
      if (!node) return;
      const positions = pageTopsRef.current.length ? pageTopsRef.current : measurePageTops();
      const next = pageAtOffset(positions, node.scrollTop + 24);
      if (next && next !== pageRef.current) setPage(next);
    });
  };

  kbrUseEffect(() => () => {
    if (scrollRafRef.current) cancelAnimationFrame(scrollRafRef.current);
    scrollRafRef.current = 0;
  }, []);

  // Ctrl/Cmd + 滚轮缩放：必须用非 passive 的原生监听，否则 preventDefault 无效，
  // 浏览器会把整个页面一起缩放。
  kbrUseEffect(() => {
    if (docState.status !== 'ready' || typeof window === 'undefined') return undefined;
    const node = stageRef.current;
    if (!node) return undefined;
    const onWheel = (event) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      const rect = node.getBoundingClientRect();
      const currentPct = pdfScaleToPct(scaleRef.current);
      const next = nextZoomStep(currentPct, event.deltaY < 0 ? 1 : -1);
      if (next === currentPct) return;
      applyZoomPct(next, { y: event.clientY - rect.top, x: event.clientX - rect.left });
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, [docState.status, applyZoomPct]);

  // 按住 Space 进入平移模式（Zotero / Acrobat 的习惯）：放大后横向滚动条难看懂时，
  // 直接按住左键拖画布。
  kbrUseEffect(() => {
    if (docState.status !== 'ready' || typeof window === 'undefined') return undefined;
    const onMove = (event) => { lastPointerRef.current = { x: event.clientX, y: event.clientY }; };
    document.addEventListener('pointermove', onMove, { passive: true });
    const isTyping = (el) => {
      const tag = String(el?.tagName || '').toLowerCase();
      return tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(el?.isContentEditable);
    };
    const down = (event) => {
      if (event.key !== ' ' && event.code !== 'Space') return;
      const root = rootRef.current;
      if (!root) return;
      const active = document.activeElement;
      if (isTyping(active)) return;
      // 焦点在阅读器里的按钮/链接上时，Space 是「按下这个键」，别抢。
      const activeInRoot = root.contains(active);
      if (activeInRoot && /^(button|a|summary)$/.test(String(active?.tagName || '').toLowerCase())) return;
      const activeIsBody = active === document.body || active === document.documentElement;
      const pointer = lastPointerRef.current;
      const pointerInRoot = Boolean(pointer && root.contains(document.elementFromPoint(pointer.x, pointer.y)));
      // 刚打开阅读器时焦点常常还停在清单行上；只要鼠标在 PDF 上，Space 就应该进平移。
      if (!activeIsBody && !activeInRoot && !pointerInRoot && !stageHoverRef.current) return;
      event.preventDefault();
      spaceRef.current = true;
      setSpaceHeld(true);
    };
    const up = (event) => {
      if (event.key !== ' ' && event.code !== 'Space') return;
      spaceRef.current = false;
      setSpaceHeld(false);
    };
    const blur = () => {
      spaceRef.current = false;
      setSpaceHeld(false);
      panRef.current = null;
      setPanning(false);
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      document.removeEventListener('pointermove', onMove);
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, [docState.status]);

  const onStageMouseDown = (event) => {
    if (!spaceRef.current || event.button !== 0) return;
    const node = stageRef.current;
    if (!node) return;
    if (node.scrollWidth <= node.clientWidth + 1 && node.scrollHeight <= node.clientHeight + 1) return;
    event.preventDefault();
    panRef.current = {
      x: event.clientX,
      y: event.clientY,
      left: node.scrollLeft,
      top: node.scrollTop,
    };
    setPanning(true);
  };

  kbrUseEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const move = (event) => {
      const pan = panRef.current;
      if (!pan) return;
      const node = stageRef.current;
      if (!node) return;
      event.preventDefault();
      node.scrollLeft = pan.left - (event.clientX - pan.x);
      node.scrollTop = pan.top - (event.clientY - pan.y);
    };
    const up = () => {
      if (!panRef.current) return;
      panRef.current = null;
      setPanning(false);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    return () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
  }, []);

  // ---------------------------------------------------------------- find
  const textCache = docEntry?.entry?.textCache || null;
  kbrUseEffect(() => {
    if (!findOpen || !doc || !findText.trim()) {
      setPageMatches((prev) => (prev.length ? [] : prev));
      setFindBusy(false);
      return undefined;
    }
    let alive = true;
    setFindBusy(true);
    const timer = setTimeout(async () => {
      try {
        const items = await getPageTextItems(doc, page, textCache);
        const matches = searchPdfItems(items, findText);
        const pageObj = await doc.getPage(page);
        const viewport = pageObj.getViewport({ scale, rotation: totalPageRotation(pageObj, rotation) });
        const next = matches.map((match) => ({
          rects: matchToCssRects(match, items, viewport, lib),
          snippet: matchSnippet(items, match),
        })).filter((item) => item.rects.length > 0);
        if (!alive) return;
        setPageMatches(next);
        setFindBusy(false);
      } catch {
        if (alive) { setPageMatches([]); setFindBusy(false); }
      }
    }, PDF_FIND_DEBOUNCE);
    return () => { alive = false; clearTimeout(timer); };
  }, [findOpen, findText, page, doc, lib, scale, rotation, textCache]);

  const findCount = pageMatches.length;
  const activeMatch = findCount ? ((findStep % findCount) + findCount) % findCount : 0;
  const findRects = kbrUseMemo(() => {
    const out = [];
    pageMatches.forEach((match, matchIndex) => {
      for (const rect of match.rects) out.push({ ...rect, matchIndex });
    });
    return out;
  }, [pageMatches]);

  kbrUseEffect(() => {
    if (!findOpen || !findRects.length) return;
    const stage = stageRef.current;
    const node = stage?.querySelector?.('.kbr-pdf-find.cur');
    if (!stage || !node) return;
    const host = stage.getBoundingClientRect();
    const mark = node.getBoundingClientRect();
    const next = {
      top: Math.max(0, stage.scrollTop + (mark.top - host.top) - (stage.clientHeight - mark.height) / 2),
      behavior: 'smooth',
    };
    // 只在标记横向超出可视区时才动 scrollLeft。否则 100% 缩放搜一个右侧
    // 命中会把整页往左推，标题被裁掉。
    if (mark.left < host.left + 2 || mark.right > host.right - 2) {
      next.left = Math.max(0, stage.scrollLeft + (mark.left - host.left) - (stage.clientWidth - mark.width) / 2);
    }
    stage.scrollTo(next);
  }, [findOpen, findStep, findRects, scale, page]);

  kbrUseEffect(() => {
    if (!findOpen || findScope !== 'paper' || !findText.trim()) {
      setPaperHits((prev) => (prev.length ? [] : prev));
      setPaperNoText(false);
      setPaperBusy(false);
      setPaperProgress({ done: 0, total: 0 });
      return undefined;
    }
    let alive = true;
    let shownProgress = 0;
    const controller = new AbortController();
    setPaperBusy(true);
    setPaperProgress({ done: 0, total: Number(doc?.numPages) || 0 });
    const timer = setTimeout(async () => {
      try {
        let data = null;
        if (doc) {
          // v2 有 PDF.js 文档时直接扫文本：Host 的 pdftotext 可能没装，
          // 而且客户端结果和页内高亮用的是同一套坐标。
          const fallback = await searchPdfPaper(
            doc,
            textCache,
            findText,
            100,
            (done, total) => {
              if (!alive) return;
              // 1000 页文档不要每页都 setState；每 4 页或最后一页刷新一次。
              if (done === total || done - shownProgress >= 4) {
                shownProgress = done;
                setPaperProgress({ done, total });
              }
            },
            controller.signal,
          );
          data = {
            hits: fallback.hits,
            total: fallback.total,
            noText: !fallback.hasText,
          };
        } else {
          const fn = faceRef.current?.findInPaper;
          if (typeof fn === 'function') {
            data = await fn.call(faceRef.current, id, findText);
          }
        }
        if (!alive) return;
        setPaperHits(Array.isArray(data?.hits) ? data.hits : []);
        setPaperNoText(Boolean(data?.noText));
        setPaperBusy(false);
      } catch {
        if (alive) { setPaperHits([]); setPaperNoText(false); setPaperBusy(false); }
      }
    }, 250);
    return () => {
      alive = false;
      controller.abort();
      clearTimeout(timer);
    };
  }, [findOpen, findScope, findText, id, doc, textCache]);

  // ---------------------------------------------------------------- selection
  const clearSelection = kbrUseCallback(() => {
    setSelection(null);
    setAnchor(null);
    try { window.getSelection()?.removeAllRanges(); } catch { /* ignore */ }
  }, []);

  const handleSelect = kbrUseCallback((payload) => {
    setActiveAnnotId('');
    setAnnotAnchor(null);
    setSelection(payload);
    setAnchor(payload.anchor);
  }, []);

  // 连续模式下每页都会拿到这几个回调；必须是稳定引用，否则 memo 失效。
  const handleBlank = kbrUseCallback(() => {
    setSelection(null);
    setAnchor(null);
    setActiveAnnotId('');
    setAnnotAnchor(null);
  }, []);

  const runAction = async (action) => {
    if (action === 'copy') {
      const text = selection?.text || '';
      try { await navigator.clipboard?.writeText(text); notify(t('copiedToast')); } catch { notify(t('loadError')); }
      clearSelection();
      return;
    }
    if (!selection) return;
    if (action === 'ask') {
      const question = `${id} p${selection.page}：「${truncate(selection.text, 400)}」`;
      try {
        await faceRef.current?.ask?.(question);
        notify(t('askSent'));
        clearSelection();
      } catch (err) { setError(err?.message || t('loadError')); }
      return;
    }
    if (action === 'note') { setModal(true); return; }
    setBusy(true);
    setError('');
    try {
      const result = await faceRef.current?.translate?.(selection.text, action === 'explain' ? 'explain' : 'zh-CN');
      setCurrentTranslation({
        label: action === 'explain' ? t('explain') : t('translate'),
        text: String(result || ''),
        page: selection.page,
        source: selection.text,
        pin: true,
      });
      setTranslationsOpen(true);
      clearSelection();
    } catch (err) {
      setError(err?.message || t('loadError'));
    } finally {
      setBusy(false);
    }
  };

  const addHighlight = async (color) => {
    if (!selection || busy) return;
    setBusy(true);
    try {
      const saved = await faceRef.current?.addAnnotation?.({
        paperId: id,
        page: selection.page,
        quote: selection.text,
        color,
        bbox: { ...selection.bbox, mark: markMode },
      });
      if (saved && saved.id) {
        setAnnotations((prev) => prev.filter((item) => item.id !== saved.id).concat([saved]).sort((a, b) => (a.page - b.page) || (a.at - b.at)));
      } else {
        await loadAnnotations();
      }
      clearSelection();
      notify(t('hlAdded'));
    } catch (err) {
      setError(err?.message || t('loadError'));
    } finally {
      setBusy(false);
    }
  };

  const recolorAnnotation = (annotId, color) => runAnnotMutation(annotId, () =>
    faceRef.current?.updateAnnotation?.(annotId, { color }).then((saved) => {
      setAnnotations((prev) => prev.map((item) => (item.id === annotId ? { ...item, ...saved } : item)));
    }));

  const commentAnnotation = (annotId, note) => runAnnotMutation(annotId, () =>
    faceRef.current?.updateAnnotation?.(annotId, { note }).then((saved) => {
      setAnnotations((prev) => prev.map((item) => (item.id === annotId ? { ...item, ...saved } : item)));
      notify(t('hlUpdated'));
    }));

  const copyCitation = async (item) => {
    if (!item) return;
    const paper = detail?.paper || {};
    const first = Array.isArray(paper.authors) && paper.authors.length
      ? String(paper.authors[0]).split(',')[0].trim()
      : '';
    const year = paper.year ? String(paper.year) : '';
    const who = first ? (paper.authors.length > 1 ? first + ' 等' : first) : (paper.title || id);
    const text = [who, year, 'p' + item.page].filter(Boolean).join(', ') + (item.quote ? '：' + item.quote : '');
    try {
      await navigator.clipboard?.writeText(text);
      notify(t('hlCitation'));
    } catch { notify(t('loadError')); }
  };

  const exportAllAnnotations = async () => {
    const rows = (annotations || []).slice().sort((a, b) => (a.page - b.page) || ((a.at || 0) - (b.at || 0)));
    if (rows.length === 0) return;
    const paper = detail?.paper || {};
    const head = [paper.title || id, Array.isArray(paper.authors) ? paper.authors.join('; ') : '', paper.year || '', paper.journal || '']
      .filter(Boolean).join('. ');
    const body = rows.map((item) => 'p' + item.page + ' — ' + (item.quote || '') + (item.note ? String.fromCharCode(10) + '   > ' + item.note : ''));
    try {
      await navigator.clipboard?.writeText([head, '', ...body].join(String.fromCharCode(10)));
      notify(t('hlExported'));
    } catch { notify(t('loadError')); }
  };

  const exportMarkdown = () => {
    const paper = detail?.paper || { id };
    const markdown = annotationsToMarkdown(paper, annotations, notes);
    const name = String(paper.id || id).replace(/[^A-Za-z0-9._-]/g, '-') + '-annotations.md';
    if (downloadTextFile(name, markdown)) notify(t('exportMdDone'));
    else notify(t('loadError'));
  };

  const openAnnotation = kbrUseCallback((item, at) => {
    if (!item) return;
    setActiveAnnotId(item.id);
    setAnnotAnchor(at || null);
  }, []);

  const runAnnotMutation = (annotId, runner) => {
    if (!annotId || annotInflightRef.current.has(annotId)) return;
    annotInflightRef.current.add(annotId);
    Promise.resolve()
      .then(runner)
      .catch((err) => setError(err?.message || t('loadError')))
      .finally(() => { annotInflightRef.current.delete(annotId); });
  };

  const removeAnnotation = (annotId) => {
    if (!annotId || annotInflightRef.current.has(annotId)) return;
    annotInflightRef.current.add(annotId);
    Promise.resolve()
      .then(() => faceRef.current?.deleteAnnotation?.(annotId))
      .then(() => {
        setAnnotations((prev) => prev.filter((item) => item.id !== annotId));
        setActiveAnnotId('');
        setAnnotAnchor(null);
        notify(t('hlRemoved'));
      })
      .catch((err) => setError(err?.message || t('loadError')))
      .finally(() => { annotInflightRef.current.delete(annotId); });
  };

  const pinCurrent = async (item) => {
    try {
      await faceRef.current?.addTranslation?.(id, item.page, { text: item.source, result: item.text });
      setCurrentTranslation(null);
      loadTranslations();
      notify(t('pinToast'));
    } catch (err) { setError(err?.message || t('loadError')); }
  };

  const saveNote = async (text, tags) => {
    if (!selection) return;
    setBusy(true);
    try {
      await faceRef.current?.addNote?.({
        paperId: id,
        page: selection.page,
        quote: selection.text,
        bbox: selection.bbox,
        text,
        tags,
      });
      // 笔记已经落盘，先关弹窗再补「标已读」：补丁失败不能把弹窗留着，
      // 否则用户再点一次保存会生成重复笔记。
      setModal(false);
      clearSelection();
      notify(t('noteToast'));
      loadNotes();
      Promise.resolve().then(() => faceRef.current?.setRead?.(id, true)).catch(() => {});
    } catch (err) {
      setError(err?.message || t('loadError'));
    } finally {
      setBusy(false);
    }
  };

  const submitWriteback = async (note) => {
    if (!selection) return;
    setBusy(true);
    try {
      await faceRef.current?.writeback?.(id, selection.page, note, selection.text);
      setModal(false);
      clearSelection();
      notify(t('writebackToast'));
      Promise.resolve().then(() => faceRef.current?.setRead?.(id, true)).catch(() => {});
    } catch (err) {
      setError(err?.code === 'note_changed' ? t('writebackConflict') : (err?.message || t('loadError')));
    } finally {
      setBusy(false);
    }
  };

  const removeNote = (noteId) => {
    Promise.resolve()
      .then(() => faceRef.current?.deleteNote?.(noteId))
      .then(() => {
        setNotes((prev) => prev.filter((note) => note.id !== noteId));
        notify(t('noteDeleted'));
      })
      .catch((err) => setError(err?.message || t('loadError')));
  };

  const generateGuide = async (targetId, force) => {
    setGuide((prev) => ({ ...(prev || {}), loading: true }));
    try {
      const data = await faceRef.current?.generateGuide?.(targetId, force);
      setGuide({ ...(data || {}), loading: false });
    } catch (err) {
      setGuide((prev) => ({ ...(prev || {}), loading: false }));
      setError(err?.message || t('loadError'));
    }
  };

  const openToc = () => {
    const next = !tocOpen;
    setTocOpen(next);
    if (next && toc === null && !tocBusy) setToc([]);
  };

  const openRelated = () => {
    const next = !relatedOpen;
    setRelatedOpen(next);
    if (!next || related !== null) return;
    Promise.resolve()
      .then(() => faceRef.current?.paperRelated?.(id))
      .then((data) => { if (currentIdRef.current === id) setRelated(data || {}); })
      .catch(() => { if (currentIdRef.current === id) setRelated({}); });
  };

  // ---------------------------------------------------------------- keyboard
  const handleKeyDown = (event) => {
    const target = event.target;
    const tag = String(target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return;
    const mod = event.ctrlKey || event.metaKey;
    if (mod && String(event.key).toLowerCase() === 'f') {
      event.preventDefault();
      setFindOpen(true);
      return;
    }
    // 其余快捷键不带 Ctrl/Cmd；否则 Ctrl+D 收藏、Ctrl+Home 等会被抢。
    if (mod) return;
    if (event.key === 'Escape') {
      if (activeAnnotId) { setActiveAnnotId(''); setAnnotAnchor(null); return; }
      if (tocOpen) { setTocOpen(false); return; }
      if (bookmarksOpen) { setBookmarksOpen(false); return; }
      if (thumbsOpen) { setThumbsOpen(false); return; }
      if (relatedOpen) { setRelatedOpen(false); return; }
      if (findOpen) { setFindOpen(false); setFindText(''); return; }
      if (modal) { setModal(false); return; }
      clearSelection();
      return;
    }
    if (scrollMode) {
      // 连续滚动：方向键/翻页键滚 stage，而不是要求先点进画布抢焦点。
      if (event.key === 'ArrowDown') { event.preventDefault(); scrollStageBy(0.16); return; }
      if (event.key === 'ArrowUp') { event.preventDefault(); scrollStageBy(-0.16); return; }
      if (event.key === 'PageDown') { event.preventDefault(); scrollStageBy(0.9); return; }
      if (event.key === 'PageUp') { event.preventDefault(); scrollStageBy(-0.9); return; }
    }
    if (event.key === 'ArrowLeft' && !scrollMode) { event.preventDefault(); goto(page - 1); return; }
    if (event.key === 'ArrowRight' && !scrollMode) { event.preventDefault(); goto(page + 1); return; }
    if (event.key === 'PageUp' || event.key === 'PageDown') {
      event.preventDefault();
      goto(page + (event.key === 'PageDown' ? 1 : -1));
      return;
    }
    if (event.key === 'Home') { event.preventDefault(); goto(1); return; }
    if (event.key === 'End') { event.preventDefault(); goto(pageCount || 1); return; }
    if (event.key === '+' || event.key === '=') { event.preventDefault(); stepZoom(1); return; }
    if (event.key === '-') { event.preventDefault(); stepZoom(-1); return; }
    if (event.key === '0') { event.preventDefault(); setZoomPreset('fit-width'); return; }
    if (event.key === 'f') { event.preventDefault(); dropOverlays(); setFocusMode((value) => !value); return; }
    if (event.key === 'd') { event.preventDefault(); setDark((value) => !value); }
    if (event.key === 'b') { event.preventDefault(); toggleBookmarks(); }
  };

  // 阅读器不再在 mousedown 时抢焦点（会打断拖选）。鼠标点进 PDF 后
  // activeElement 通常是 body，所以键盘兜底放到 document 上：只有焦点在
  // 阅读器内、或停在 body 时才接管，聊天输入框/正文编辑器不受影响。
  keyRef.current = handleKeyDown;
  kbrUseEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const onKey = (event) => {
      const target = event.target;
      const tag = String(target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return;
      const root = rootRef.current;
      if (!root || !root.isConnected) return;
      if (root.contains(target)) return; // root 自己的 onKeyDown 已处理
      // 阅读器不可见（别的 tab 在前台）时不抢键盘。
      const rect = root.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      // 全局兜底只在「鼠标正停在阅读器上」时生效。否则用户在会话区点一下
      // 后（activeElement 变成 body），方向键/翻页键会被 PDF 抢走并 preventDefault。
      const pointer = lastPointerRef.current;
      const pointerInRoot = Boolean(pointer) && typeof document.elementFromPoint === 'function'
        && root.contains(document.elementFromPoint(pointer.x, pointer.y));
      if (!pointerInRoot && !stageHoverRef.current) return;
      const handler = keyRef.current;
      if (typeof handler === 'function') handler(event);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // ---------------------------------------------------------------- drawer filter
  const filteredAnnotations = kbrUseMemo(() => {
    let rows = annotations;
    if (pageOnly) rows = rows.filter((item) => Number(item.page) === Number(page));
    if (annotColor) rows = rows.filter((item) => (item.color || 'yellow') === annotColor);
    return rows;
  }, [annotations, pageOnly, page, annotColor]);
  const filteredNotes = kbrUseMemo(() => {
    let rows = notes;
    if (pageOnly) rows = rows.filter((item) => Number(item.page) === Number(page));
    return rows;
  }, [notes, pageOnly, page]);
  const drawerAnnotations = annotFilter === 'note' ? [] : filteredAnnotations;
  const drawerNotes = annotFilter === 'hl' ? [] : filteredNotes;

  const activeAnnot = annotations.find((item) => item.id === activeAnnotId) || null;
  const annotationsByPage = kbrUseMemo(() => {
    const map = new Map();
    for (const item of annotations) {
      const key = Number(item.page) || 0;
      const list = map.get(key);
      if (list) list.push(item);
      else map.set(key, [item]);
    }
    return map;
  }, [annotations]);
  const pageAnnotations = annotationsByPage.get(Number(page)) || PDF_EMPTY_LIST;

  const view = !detail
    ? 'loading'
    : (!detail.paper?.hasPdf ? 'abstract' : (docState.status === 'legacy' ? 'legacy' : 'pages'));

  if (view === 'legacy') {
    // LegacyReaderPanel 自己会渲染 fallback banner；不要再套一层 root。
    return h(LegacyReaderPanel, { ...props, fallbackNote: docState.error });
  }

  if (view === 'loading') {
    if (!error) return h(ReaderBoot, { t });
    return h('div', { className: 'kbr-root kbr-reader' },
      h('div', { className: 'kbr-empty' },
        h('div', { className: 'kbr-empty-title' }, t('loadError')),
        h('div', { className: 'kbr-empty-hint' }, error),
        h(KbrButton, { icon: 'refresh', onClick: () => { setError(''); setReloadTick((value) => value + 1); } }, t('retry'))));
  }

  const guideNode = h(GuideCard, {
    t, id, guide, guideLoading: guide?.loading, generateGuide, openPaper: face?.openPaper,
  });

  if (view === 'abstract') {
    return h('div', { className: 'kbr-root kbr-reader' },
      guideNode,
      h('div', { className: 'kbr-readwrap' },
        h('div', { className: 'kbr-stage' }, h(AbstractView, { t, paper: detail.paper }))),
      h(AnnotationsDrawer, {
        t,
        open: notesOpen,
        onToggle: () => setNotesOpen((value) => !value),
        annotations,
        notes,
        busy,
        totalCount: annotations.length + notes.length,
        onJump: goto,
        onRemove: removeAnnotation,
        onRecolor: recolorAnnotation,
        onComment: commentAnnotation,
        onRemoveNote: removeNote,
        onCopyCitation: copyCitation,
        onExportAll: exportAllAnnotations,
        onExportMd: exportMarkdown,
        focusId: activeAnnotId,
        onFocusHandled: () => setActiveAnnotId(''),
      }),
      h(TranslationDrawer, {
        t,
        open: translationsOpen,
        onToggle: () => setTranslationsOpen((value) => !value),
        items: translations,
        current: currentTranslation,
        onPin: pinCurrent,
        onClearCurrent: () => setCurrentTranslation(null),
      }),
      toast ? h('div', { className: 'kbr-toast' }, h(Icon, { name: 'check', size: 12 }), h('span', null, toast)) : null);
  }

  const pages = [];
  for (let n = 1; n <= pageCount; n += 1) pages.push(n);

  const stageContent = scrollMode
    ? pages.map((pageNo) => {
      const dims = dimsFor(pageNo);
      return h(PdfPageView, {
        key: pageNo,
        doc,
        lib,
        pageNo,
        scale,
        rotation,
        width: dims.width,
        height: dims.height,
        pageHeight: dims.pageHeight,
        dark,
        annotations: annotationsByPage.get(pageNo) || PDF_EMPTY_LIST,
        findRects: pageNo === page ? findRects : null,
        activeFind: pageNo === page ? activeMatch : 0,
        markBbox: pageNo === page && selection?.page === page ? selection.bbox : null,
        markMode,
        eager: pageNo === page,
        activeAnnotId,
        onSelect: handleSelect,
        onAnnotClick: openAnnotation,
        onLink: goto,
        onBlank: handleBlank,
      });
    })
    : h(PdfPageView, {
      doc,
      lib,
      pageNo: page,
      scale,
      rotation,
      width: totalWidth,
      height: totalHeight,
      pageHeight: pageDims.pageHeight,
      dark,
      annotations: pageAnnotations,
      findRects,
      activeFind: activeMatch,
      markBbox: selection?.page === page ? selection.bbox : null,
      markMode,
      eager: true,
      activeAnnotId,
      onSelect: handleSelect,
      onAnnotClick: openAnnotation,
      onLink: goto,
      onBlank: handleBlank,
    });

  return h('div', {
    ref: rootRef,
    className: 'kbr-root kbr-reader kbr-reader2' + (focusMode ? ' focus' : '') + (dark ? ' dark-pdf' : ''),
    tabIndex: -1,
    onKeyDown: handleKeyDown,
  },
    guideNode,
    h(PdfToolbar, {
      t,
      page,
      pageCount,
      pageLabels,
      zoomLabel,
      dark,
      rotation,
      scrollMode,
      focusMode,
      tocOpen,
      findOpen,
      thumbsOpen,
      bookmarksOpen,
      bookmarkCount: bookmarks.length,
      relatedOpen,
      drawerOpen: notesOpen,
      annotCount: annotations.length,
      hasPdf: Boolean(detail?.paper?.hasPdf),
      read: Boolean(detail?.paper?.read),
      starred,
      onToggleRead: toggleReadState,
      onToggleStar: toggleStarState,
      onGoto: goto,
      onZoomIn: () => stepZoom(1),
      onZoomOut: () => stepZoom(-1),
      onFitWidth: () => setZoomPreset('fit-width'),
      onFitPage: () => { setZoomPreset('fit-page'); setScrollMode(false); },
      onToggleDark: () => setDark((value) => !value),
      onRotate: () => {
        pendingAnchorRef.current = captureAnchorAt();
        dropOverlays();
        setRotation((value) => (value + 90) % 360);
      },
      onToggleScroll: () => {
        dropOverlays();
        const next = !scrollMode;
        setScrollMode(next);
        if (next && zoomMode === 'fit-page') setZoomPreset('fit-width');
        if (!next && stageRef.current) { stageRef.current.scrollTop = 0; stageRef.current.scrollLeft = 0; }
      },
      onToggleFocus: () => { dropOverlays(); setFocusMode((value) => !value); },
      onToggleToc: openToc,
      onToggleFind: () => setFindOpen((value) => !value),
      onToggleThumbs: () => setThumbsOpen((value) => !value),
      onToggleBookmarks: toggleBookmarks,
      onToggleRelated: openRelated,
      onToggleDrawer: () => setNotesOpen((value) => !value),
      onOpenPdf: () => {
        try { window.open(`${API_BASE}/papers/${encodeURIComponent(id)}/pdf`, '_blank', 'noopener'); } catch { setError(t('loadError')); }
      },
    }),
    findOpen ? h(FindBar, {
      t,
      value: findText,
      scope: findScope,
      page,
      hits: findCount,
      active: activeMatch,
      busy: findBusy,
      paperHits,
      paperBusy,
      paperProgress,
      noText: paperNoText,
      onChange: (next) => { setFindText(next); setFindStep(0); },
      onStep: (direction) => setFindStep((value) => value + direction),
      onScope: (next) => { setFindScope(next); setFindStep(0); },
      onPickPage: (target) => { goto(target); setFindStep(0); },
      onClose: () => { setFindOpen(false); setFindText(''); },
    }) : null,
    thumbsOpen ? h(ThumbStrip, {
      t, id, page, pageCount, doc, lib,
      annotatedPages: new Set(annotations.map((item) => Number(item.page))),
      thumbUrl: (target) => (typeof face?.paperThumbUrl === 'function'
        ? face.paperThumbUrl(id, target, 96)
        : API_BASE + '/papers/' + encodeURIComponent(id) + '/thumb?page=' + target + '&width=96'),
      onPick: (target) => { goto(target); setThumbsOpen(false); },
      onClose: () => setThumbsOpen(false),
    }) : null,
    error ? h(KbrError, null, error) : null,
    h('div', { className: 'kbr-readwrap' },
      docState.status === 'ready'
        ? h('div', {
          className: 'kbr-pdf-stage' + (scrollMode ? ' scroll' : '')
            + (focusMode ? ' focus' : '')
            + (spaceHeld ? ' pan-ready' : '')
            + (panning ? ' panning' : ''),
          ref: stageRef,
          onScroll: onStageScroll,
          onMouseDown: onStageMouseDown,
          onPointerEnter: () => { stageHoverRef.current = true; },
          onPointerLeave: () => { stageHoverRef.current = false; },
          tabIndex: 0,
        }, stageContent)
        : h('div', { className: 'kbr-pdf-stage loading' },
          h('div', { className: 'kbr-boot-page' }, h(KbrSkeleton, { rows: 12 })),
          h('div', { className: 'kbr-pdf-loadhint' },
            h(Icon, { name: 'loader', size: 13 }),
            h('span', null, t('pdfOpening')))),
      bookmarksOpen ? h(BookmarkPanel, {
        t, page, pageCount, pageLabels, bookmarks, recent,
        onAdd: addBookmark,
        onJump: (target) => { goto(target); setBookmarksOpen(false); },
        onRemove: removeBookmark,
        onClose: () => setBookmarksOpen(false),
      }) : null,
      relatedOpen ? h(RelatedPanel, {
        t, data: related,
        onOpen: (target) => { setRelatedOpen(false); if (face?.openPaper) face.openPaper(target, 1); },
        onClose: () => setRelatedOpen(false),
      }) : null,
      tocOpen ? h(OutlinePanel, {
        t,
        open: tocOpen,
        items: toc,
        page,
        busy: tocBusy,
        onPick: (item) => { goto(item.page); setTocOpen(false); },
        onClose: () => setTocOpen(false),
      }) : null,
      focusMode ? h('button', {
        type: 'button',
        className: 'kbr-focus-exit',
        title: t('focusExit'),
        'aria-label': t('focusExit'),
        onClick: () => setFocusMode(false),
      }, h(Icon, { name: 'eye', size: 14 })) : null),
    h(AnnotationsDrawer, {
      t,
      open: notesOpen,
      onToggle: () => setNotesOpen((value) => !value),
      annotations: drawerAnnotations,
      notes: drawerNotes,
      busy,
      totalCount: annotations.length + notes.length,
      filters: h(PdfAnnotationFilters, {
        t, filter: annotFilter, color: annotColor, pageOnly,
        onFilter: setAnnotFilter, onColor: setAnnotColor, onPageOnly: setPageOnly,
      }),
      onJump: goto,
      onRemove: removeAnnotation,
      onRecolor: recolorAnnotation,
      onComment: commentAnnotation,
      onRemoveNote: removeNote,
      onCopyCitation: copyCitation,
      onExportAll: exportAllAnnotations,
      onExportMd: exportMarkdown,
      focusId: activeAnnotId,
      onFocusHandled: () => setActiveAnnotId(''),
    }),
    h(TranslationDrawer, {
      t,
      open: translationsOpen,
      onToggle: () => setTranslationsOpen((value) => !value),
      items: translations,
      current: currentTranslation,
      onPin: pinCurrent,
      onClearCurrent: () => setCurrentTranslation(null),
    }),
    h(PdfSelectionBubble, {
      t,
      anchor,
      busy,
      mode: markMode,
      onMode: setMarkMode,
      onPick: addHighlight,
      onAction: runAction,
    }),
    activeAnnot && annotAnchor
      ? h(PdfAnnotationPopover, {
        t,
        item: activeAnnot,
        anchor: annotAnchor,
        busy,
        onClose: () => { setActiveAnnotId(''); setAnnotAnchor(null); },
        onRecolor: recolorAnnotation,
        onComment: commentAnnotation,
        onDelete: removeAnnotation,
        onCopyCitation: copyCitation,
      })
      : null,
    modal && selection
      ? h(NoteModal, {
        t, text: selection.text, page: selection.page, busy,
        onCancel: () => setModal(false),
        onSubmit: saveNote,
        onWriteback: submitWriteback,
      })
      : null,
    toast ? h('div', { className: 'kbr-toast' }, h(Icon, { name: 'check', size: 12 }), h('span', null, toast)) : null);
}

/**
 * 阅读 tab 的入口：有 PDF.js 就进 v2，没有（测试/preview/加载失败）就退回
 * v1 页图阅读器。这个判断在 render 第一帧完成，测试脚本不用等异步。
 */
function ReaderPanel(props) {
  const [mode, setMode] = kbrUseState(() => (pdfEngineAvailable() ? 'loading' : 'legacy'));
  const [bootError, setBootError] = kbrUseState('');
  kbrUseEffect(() => {
    if (mode !== 'loading') return undefined;
    let alive = true;
    loadPdfEngine().then(() => {
      if (alive) setMode('pdf');
    }).catch((err) => {
      if (alive) {
        setBootError(err?.message || 'PDF engine load failed');
        setMode('legacy');
      }
    });
    return () => { alive = false; };
  }, [mode]);
  if (mode === 'loading') return h(ReaderBoot, { t: props.t });
  if (mode === 'legacy') return h(LegacyReaderPanel, { ...props, fallbackNote: bootError || undefined });
  return h(PdfReaderPanel, props);
}

// 给纯函数单测用。
function _pageLabelAtForTest(pageLabels, page) {
  return pageLabelAt(pageLabels, page);
}

function _resolvePageLabelForTest(raw, pageCount, pageLabels) {
  return resolvePageLabel(raw, pageCount, pageLabels);
}

function _initialPageJumpForTest(previousPage, nextPage, currentPage) {
  return initialPageJump(previousPage, nextPage, currentPage);
}

function _nextZoomStepForTest(currentPct, direction) {
  return nextZoomStep(currentPct, direction);
}

function _pageAtOffsetForTest(positions, y) {
  return pageAtOffset(positions, y);
}

function _captureScrollAnchorForTest(positions, scrollTop, viewY, scrollLeft, viewX) {
  return captureScrollAnchor(positions, scrollTop, viewY, scrollLeft, viewX);
}

function _scrollTargetForAnchorForTest(positions, anchor) {
  return scrollTargetForAnchor(positions, anchor);
}

function _mergeReaderPrefsForTest(globalPrefs, localPrefs) {
  return mergeReaderPrefs(globalPrefs, localPrefs);
}

function _readGlobalReaderPrefsForTest() {
  return readGlobalReaderPrefs();
}

function _writeGlobalReaderPrefsForTest(prefs) {
  return writeGlobalReaderPrefs(prefs);
}

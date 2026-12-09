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

const READER_PREFS_PREFIX = 'dsh-kb-reader:reader:';
const PDF_ZOOM_STEPS = [50, 75, 100, 125, 150, 200, 300, 400];
const PDF_GUTTER = 16;
const PDF_FIND_DEBOUNCE = 150;

function readReaderPrefs(id) {
  try {
    const raw = window.localStorage?.getItem(READER_PREFS_PREFIX + id);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch { return {}; }
}

function writeReaderPrefs(id, prefs) {
  if (!id) return;
  try {
    window.localStorage?.setItem(READER_PREFS_PREFIX + id, JSON.stringify(prefs));
  } catch { /* 隐私模式/配额满：不阻断阅读 */ }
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

function PdfToolbar(props) {
  const {
    t, page, pageCount, pageLabels, zoomLabel, dark, rotation, scrollMode, focusMode,
    tocOpen, findOpen, thumbsOpen, bookmarksOpen, bookmarkCount, relatedOpen,
    drawerOpen, annotCount, hasPdf,
    onGoto, onZoomIn, onZoomOut, onFitWidth, onFitPage, onToggleDark, onRotate,
    onToggleScroll, onToggleFocus, onToggleToc, onToggleFind, onToggleThumbs,
    onToggleBookmarks, onToggleRelated, onToggleDrawer, onOpenPdf,
  } = props;
  const progress = pageCount ? Math.max(1, Math.min(100, Math.round((page / pageCount) * 100))) : 0;
  return h('div', { className: 'kbr-pdf-toolbar' },
    h('div', { className: 'kbr-pdf-tb-row' },
      h('div', { className: 'kbr-tool' },
        h(KbrIconButton, { icon: 'chevronLeft', label: t('prevPage'), disabled: page <= 1, onClick: () => onGoto(page - 1) }),
        h(PdfPageInput, { t, page, pageCount, pageLabels, onGoto }),
        h(KbrIconButton, { icon: 'chevronRight', label: t('nextPage'), disabled: pageCount ? page >= pageCount : true, onClick: () => onGoto(page + 1) })),
      h('span', { className: 'kbr-grow' }),
      h('div', { className: 'kbr-tool' },
        h(KbrIconButton, { icon: 'minus', label: t('zoomOut'), onClick: onZoomOut }),
        h('span', { className: 'kbr-zoomlabel' }, zoomLabel + '%'),
        h(KbrIconButton, { icon: 'plus', label: t('zoomIn'), onClick: onZoomIn })),
      h('div', { className: 'kbr-tool' },
        h(KbrIconButton, { icon: 'fit', label: t('zoomFit'), onClick: onFitWidth }),
        h(KbrIconButton, { icon: 'fitPage', label: t('zoomFitPage'), onClick: onFitPage }))),
    h('div', { className: 'kbr-pdf-tb-row kbr-pdf-tb-actions' },
      h(KbrIconButton, { icon: 'toc', label: t('toc'), active: tocOpen, onClick: onToggleToc }),
      h(KbrIconButton, { icon: 'search', label: t('findInPage'), active: findOpen, onClick: onToggleFind }),
      h(KbrIconButton, { icon: 'grid', label: t('thumbsTitle'), active: thumbsOpen, onClick: onToggleThumbs }),
      h('span', { className: 'kbr-pdf-iconwrap' },
        h(KbrIconButton, { icon: 'bookmark', label: t('bookmarks'), active: bookmarksOpen, onClick: onToggleBookmarks }),
        bookmarkCount > 0 ? h('span', { className: 'kbr-pdf-iconbadge' }, String(bookmarkCount > 99 ? '99+' : bookmarkCount)) : null),
      h('span', { className: 'kbr-pdf-iconwrap' },
        h(KbrIconButton, { icon: 'highlight', label: t('hlDrawer'), active: drawerOpen, onClick: onToggleDrawer }),
        annotCount > 0 ? h('span', { className: 'kbr-pdf-iconbadge' }, String(annotCount > 99 ? '99+' : annotCount)) : null),
      h(KbrIconButton, { icon: 'link', label: t('relatedTitle'), active: relatedOpen, onClick: onToggleRelated }),
      h(KbrIconButton, { icon: dark ? 'sun' : 'moon', label: dark ? t('pdfLight') : t('pdfDark'), active: dark, onClick: onToggleDark }),
      h(KbrIconButton, { icon: 'rotate', label: t('rotatePage') + ' ' + rotation + '°', onClick: onRotate }),
      h(KbrIconButton, { icon: 'eye', label: focusMode ? t('focusExit') : t('focusMode'), active: focusMode, onClick: onToggleFocus }),
      h(KbrIconButton, {
        icon: 'scroll',
        label: scrollMode ? t('scrollOff') : t('scrollOn'),
        active: scrollMode,
        onClick: onToggleScroll,
      }),
      hasPdf ? h(KbrIconButton, { icon: 'external', label: t('openPdf'), onClick: onOpenPdf }) : null),
    h('div', { className: 'kbr-pdf-progress', 'aria-hidden': 'true' },
      h('span', { style: { width: progress + '%' } })));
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
  const prefs = kbrUseState(() => readReaderPrefs(id));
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

  const rootRef = kbrUseRef(null);
  const stageRef = kbrUseRef(null);
  const toastTimer = kbrUseRef(null);
  const pageRef = kbrUseRef(page);
  pageRef.current = page;
  const resumedRef = kbrUseRef('');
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
  }, [id, detail]);

  // 续读：首次进入没有显式页码时回到上次位置。
  kbrUseEffect(() => {
    if (!detail) return undefined;
    if (resumedRef.current === id) return undefined;
    resumedRef.current = id;
    if (Number(initialPage) > 1) {
      setPage(Math.max(1, Number(initialPage)));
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
    writeReaderPrefs(id, {
      zoomMode, zoomPct, scrollMode, dark, rotation, focus: focusMode,
    });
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

  // 缩放/旋转后把当前页送回视口，避免连续模式下「读着读着不知道飘哪去了」。
  const firstGeometry = kbrUseRef(true);
  kbrUseEffect(() => {
    if (!scrollMode || !stageRef.current) return;
    if (firstGeometry.current) { firstGeometry.current = false; return; }
    const node = stageRef.current;
    const el = node.querySelector?.('[data-page="' + pageRef.current + '"]');
    if (el) node.scrollTop = Math.max(0, el.offsetTop - 8);
  }, [scale, rotation, scrollMode]);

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
    const node = stageRef.current;
    if (!node) return;
    if (!scrollMode) { node.scrollTop = 0; return; }
    const el = node.querySelector?.('[data-page="' + target + '"]');
    if (el) node.scrollTop = Math.max(0, el.offsetTop - 8);
    else node.scrollTop = 0;
  }, [pageCount, scrollMode]);

  // 切到连续滚动时，先回到当前页；否则会从第 1 页开始。
  kbrUseEffect(() => {
    if (!scrollMode) return undefined;
    const raf = requestAnimationFrame(() => {
      const node = stageRef.current;
      if (!node) return;
      const el = node.querySelector?.('[data-page="' + pageRef.current + '"]');
      if (el) node.scrollTop = Math.max(0, el.offsetTop - 8);
    });
    return () => cancelAnimationFrame(raf);
  }, [scrollMode, pageCount]);

  const onStageScroll = () => {
    // 只收起浮层，不动选区：拖选到边缘时浏览器会自动滚动，清掉选区会让
    // 「选到一半突然没了」。
    if (anchor) setAnchor(null);
    if (activeAnnotId) { setActiveAnnotId(''); setAnnotAnchor(null); }
    if (!scrollMode) return;
    const node = stageRef.current;
    if (!node) return;
    const nodes = node.querySelectorAll?.('[data-page]') || [];
    if (nodes.length === 0) return;
    const top = node.getBoundingClientRect().top + 24;
    let next = Number(nodes[0].getAttribute('data-page')) || 1;
    for (const item of nodes) {
      const rect = item.getBoundingClientRect();
      if (rect.top <= top) next = Number(item.getAttribute('data-page')) || next;
      else break;
    }
    if (next !== pageRef.current) setPage(next);
  };

  // ---------------------------------------------------------------- zoom
  const dropOverlays = () => {
    setSelection(null);
    setAnchor(null);
    setActiveAnnotId('');
    setAnnotAnchor(null);
    try { window.getSelection()?.removeAllRanges(); } catch { /* ignore */ }
  };

  const stepZoom = (direction) => {
    dropOverlays();
    const currentPct = pdfScaleToPct(scale);
    if (direction > 0) {
      const next = PDF_ZOOM_STEPS.find((value) => value > currentPct + 2) ?? PDF_ZOOM_STEPS[PDF_ZOOM_STEPS.length - 1];
      setZoomMode('custom');
      setZoomPct(next);
    } else {
      const lower = PDF_ZOOM_STEPS.filter((value) => value < currentPct - 2);
      const next = lower.length ? lower[lower.length - 1] : PDF_ZOOM_STEPS[0];
      setZoomMode('custom');
      setZoomPct(next);
    }
  };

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

  const handleSelect = (payload) => {
    setActiveAnnotId('');
    setAnnotAnchor(null);
    setSelection(payload);
    setAnchor(payload.anchor);
  };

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

  const recolorAnnotation = (annotId, color) => {
    Promise.resolve()
      .then(() => faceRef.current?.updateAnnotation?.(annotId, { color }))
      .then((saved) => setAnnotations((prev) => prev.map((item) => (item.id === annotId ? { ...item, ...saved } : item))))
      .catch((err) => setError(err?.message || t('loadError')));
  };

  const commentAnnotation = (annotId, note) => {
    Promise.resolve()
      .then(() => faceRef.current?.updateAnnotation?.(annotId, { note }))
      .then((saved) => {
        setAnnotations((prev) => prev.map((item) => (item.id === annotId ? { ...item, ...saved } : item)));
        notify(t('hlUpdated'));
      })
      .catch((err) => setError(err?.message || t('loadError')));
  };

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

  const openAnnotation = (item, at) => {
    if (!item) return;
    setActiveAnnotId(item.id);
    setAnnotAnchor(at || null);
  };

  const removeAnnotation = (annotId) => {
    Promise.resolve()
      .then(() => faceRef.current?.deleteAnnotation?.(annotId))
      .then(() => {
        setAnnotations((prev) => prev.filter((item) => item.id !== annotId));
        setActiveAnnotId('');
        setAnnotAnchor(null);
        notify(t('hlRemoved'));
      })
      .catch((err) => setError(err?.message || t('loadError')));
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
      await faceRef.current?.setRead?.(id, true);
      setModal(false);
      clearSelection();
      notify(t('noteToast'));
      loadNotes();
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
      await faceRef.current?.setRead?.(id, true);
      setModal(false);
      clearSelection();
      notify(t('writebackToast'));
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
    if (tag === 'input' || tag === 'textarea' || target?.isContentEditable) return;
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
      if (bookmarksOpen) { setBookmarksOpen(false); return; }
      if (findOpen) { setFindOpen(false); setFindText(''); return; }
      if (modal) { setModal(false); return; }
      clearSelection();
      return;
    }
    if (event.key === 'ArrowLeft' && !scrollMode) { event.preventDefault(); goto(page - 1); return; }
    if (event.key === 'ArrowRight' && !scrollMode) { event.preventDefault(); goto(page + 1); return; }
    if (event.key === 'PageUp' || event.key === 'PageDown') {
      if (scrollMode) return; // 连续模式交给浏览器原生滚动
      event.preventDefault();
      goto(page + (event.key === 'PageDown' ? 1 : -1));
      return;
    }
    if (event.key === 'Home') { event.preventDefault(); goto(1); return; }
    if (event.key === 'End') { event.preventDefault(); goto(pageCount || 1); return; }
    if (event.key === '+' || event.key === '=') { event.preventDefault(); stepZoom(1); return; }
    if (event.key === '-') { event.preventDefault(); stepZoom(-1); return; }
    if (event.key === '0') { event.preventDefault(); dropOverlays(); setZoomMode('fit-width'); return; }
    if (event.key === 'f') { event.preventDefault(); dropOverlays(); setFocusMode((value) => !value); return; }
    if (event.key === 'd') { event.preventDefault(); setDark((value) => !value); }
    if (event.key === 'b') { event.preventDefault(); toggleBookmarks(); }
  };

  kbrUseEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const onKey = (event) => {
      if (!(event.ctrlKey || event.metaKey) || String(event.key).toLowerCase() !== 'f') return;
      const root = rootRef.current;
      if (!root) return;
      const active = document.activeElement;
      if (root.contains(active) || active === document.body) {
        event.preventDefault();
        setFindOpen(true);
      }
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
  const pageAnnotations = kbrUseMemo(
    () => annotations.filter((item) => Number(item.page) === Number(page)),
    [annotations, page],
  );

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
        annotations: annotations.filter((item) => Number(item.page) === pageNo),
        findRects: pageNo === page ? findRects : null,
        activeFind: pageNo === page ? activeMatch : 0,
        markBbox: pageNo === page && selection?.page === page ? selection.bbox : null,
        markMode,
        eager: pageNo === page,
        activeAnnotId,
        onSelect: handleSelect,
        onAnnotClick: openAnnotation,
        onLink: goto,
        onBlank: () => {
          setSelection(null);
          setAnchor(null);
          setActiveAnnotId('');
          setAnnotAnchor(null);
        },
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
      onBlank: () => {
        setSelection(null);
        setAnchor(null);
        setActiveAnnotId('');
        setAnnotAnchor(null);
      },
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
      onGoto: goto,
      onZoomIn: () => stepZoom(1),
      onZoomOut: () => stepZoom(-1),
      onFitWidth: () => { dropOverlays(); setZoomMode('fit-width'); },
      onFitPage: () => { dropOverlays(); setScrollMode(false); setZoomMode('fit-page'); },
      onToggleDark: () => setDark((value) => !value),
      onRotate: () => { dropOverlays(); setRotation((value) => (value + 90) % 360); },
      onToggleScroll: () => {
        dropOverlays();
        const next = !scrollMode;
        setScrollMode(next);
        if (next && zoomMode === 'fit-page') setZoomMode('fit-width');
        if (!next && stageRef.current) stageRef.current.scrollTop = 0;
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
          className: 'kbr-pdf-stage' + (scrollMode ? ' scroll' : '') + (focusMode ? ' focus' : ''),
          ref: stageRef,
          onScroll: onStageScroll,
          onMouseDown: () => { if (rootRef.current) rootRef.current.focus?.(); },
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
    h(BubbleColors, {
      t, anchor, busy, mode: markMode, onMode: setMarkMode, onPick: addHighlight,
    }),
    h(BubbleMenu, {
      t, anchor, count: selection ? Array.from(selection.text).length : 0, busy, onAction: runAction,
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

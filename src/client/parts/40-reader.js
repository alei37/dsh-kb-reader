// ===========================================================================
// 40-reader — 「论文阅读」主体。
// 层叠顺序（自上而下）：带读卡片 → 工具条 → 页面舞台 → 译文抽屉 → 浮层。
// 页面：150dpi 页图 + 72dpi 词框透明层（划词即真文本）；缩放以「适应宽度」为基准。
// ===========================================================================

/** 把划选的文字映射回词框数组（用于高亮与写回时的 bbox）。 */
function findWordsForText(selectedText, words) {
  if (!selectedText || !Array.isArray(words)) return [];
  const needle = selectedText.replace(/\s+/g, '').slice(0, 30);
  if (!needle) return [];
  const texts = words.map((word) => String(word.text || '').replace(/\s+/g, ''));
  let from = -1;
  let to = -1;
  for (let i = 0; i < texts.length; i += 1) {
    let probe = '';
    for (let j = i; j < Math.min(texts.length, i + 60); j += 1) {
      probe += texts[j];
      if (probe.includes(needle)) { from = i; to = j; break; }
    }
    if (from !== -1) break;
  }
  if (from === -1) return [];
  return words.slice(from, to + 1);
}

const BUBBLE_ACTIONS = [
  { key: 'translate', icon: 'translate', labelKey: 'translate' },
  { key: 'explain', icon: 'bulb', labelKey: 'explain' },
  { key: 'ask', icon: 'chat', labelKey: 'askAi', primary: true },
  { key: 'copy', icon: 'copy', labelKey: 'copy' },
  { key: 'note', icon: 'pencil', labelKey: 'noteAction' },
];

/**
 * 划词浮条。侧栏可能只有 340–400px 宽，所以宽度要跟着容器算：
 * 够宽时「图标 + 文字」，不够宽就退化成纯图标（tooltip 仍有 label），
 * 并且左右边界夹在侧栏内，不能按 window.innerWidth 定位。
 */
function BubbleMenu({ t, anchor, count, busy, onAction }) {
  if (!anchor) return null;
  const full = 384;
  const paneLeft = Number.isFinite(anchor.paneLeft) ? anchor.paneLeft : 0;
  const paneWidth = Number.isFinite(anchor.paneWidth) && anchor.paneWidth > 0
    ? anchor.paneWidth
    : (typeof window === 'undefined' ? 400 : window.innerWidth);
  const available = Math.max(180, paneWidth - 12);
  // 侧栏窄时铺满侧栏宽度，并省掉分隔线与字数（五个动作的文字标签始终保留）。
  const compact = available < full;
  const width = compact ? available : full;
  const minLeft = paneLeft + 6;
  const maxLeft = paneLeft + paneWidth - width - 6;
  const left = Math.max(minLeft, Math.min(anchor.left, maxLeft));
  const below = anchor.top < 74;
  const top = below ? anchor.bottom + 8 : Math.max(8, anchor.top - 44);
  return h('div', {
    className: `kbr-bubble${compact ? ' compact' : ''}`,
    style: { left, top, width },
    onMouseDown: (event) => event.preventDefault(),
    role: 'toolbar',
    'aria-label': t('reader'),
  },
    BUBBLE_ACTIONS.map((action, index) => [
      index === 3 && !compact ? h('span', { className: 'kbr-bubble-sep', key: 'sep' }) : null,
      h('button', {
        key: action.key,
        type: 'button',
        className: `kbr-act${action.primary ? ' primary' : ''}`,
        title: t(action.labelKey),
        disabled: busy && action.key !== 'copy',
        onClick: () => onAction(action.key),
      },
        h(Icon, { name: action.icon, size: 13 }),
        h('span', null, t(action.labelKey))),
    ]),
    !compact && count > 1 ? h('span', { className: 'kbr-bubble-sep' }) : null,
    !compact && count > 1
      ? h('span', { className: 'kbr-bubble-count' }, `${count}${t('chars')}`)
      : null);
}

// 记笔记：把「划线的那句话」和「你想说的那句话」一起存下来。
// 存插件自己的 state（可改可删），另给一条「追加到库笔记」的路径给想留档的人。
function NoteModal({ t, text, page, busy, onCancel, onSubmit, onWriteback }) {
  const [note, setNote] = kbrUseState('');
  const [tags, setTags] = kbrUseState('');
  const submit = () => {
    if (busy) return;
    const body = note.trim();
    const tagList = tags.split(/[,，\s]+/).map((tag) => tag.trim()).filter(Boolean);
    if (!body && tagList.length === 0) return;
    onSubmit(body, tagList);
  };
  const writeback = () => {
    if (busy || !note.trim()) return;
    onWriteback(note.trim());
  };
  return h('div', {
    className: 'kbr-modal',
    onMouseDown: (event) => { if (event.target === event.currentTarget) onCancel(); },
  },
    h('div', { className: 'kbr-modcard', role: 'dialog', 'aria-modal': 'true' },
      h('h4', { className: 'kbr-modtitle' }, t('noteTitle') + ' · p' + page),
      h('div', {
        className: 'kbr-trans-src',
        style: { padding: '6px 8px', background: 'var(--kbr-sunken)', borderRadius: 6 },
      }, truncate(text, 120)),
      h('textarea', {
        value: note,
        autoFocus: true,
        placeholder: t('notePlaceholder'),
        onChange: (event) => setNote(event.target.value),
        onKeyDown: (event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') submit();
          if (event.key === 'Escape') onCancel();
        },
      }),
      h('input', {
        className: 'kbr-input',
        value: tags,
        placeholder: t('noteTags'),
        onChange: (event) => setTags(event.target.value),
      }),
      h('div', { className: 'kbr-modhint' }, t('noteHint')),
      h('div', { className: 'kbr-modfoot' },
        h(KbrButton, { variant: 'ghost', onClick: onCancel }, t('close')),
        h(KbrButton, { variant: 'ghost', disabled: busy || !note.trim(), onClick: writeback }, t('noteWriteback')),
        h(KbrButton, { variant: 'primary', icon: 'check', disabled: busy || (!note.trim() && !tags.trim()), onClick: submit },
          t('noteSave')))));
}
function ReaderToolbar({ t, page, pageCount, zoomLabel, pureImage, scrollMode, tocOpen, hasPdf, findOpen, thumbsOpen, focusMode, relatedOpen, onGoto, onZoom, onFit, onToggleLayer, onToggleScroll, onToggleToc, onOpenPdf, onToggleFind, onToggleThumbs, onToggleFocus, onToggleRelated }) {
  const [draft, setDraft] = kbrUseState(String(page));
  kbrUseEffect(() => { setDraft(String(page)); }, [page]);
  const commit = () => {
    const next = Number(draft);
    if (Number.isFinite(next) && next >= 1) onGoto(next);
    else setDraft(String(page));
  };
  return h('div', { className: 'kbr-toolbar' },
    h('div', { className: 'kbr-tool' },
      h(KbrIconButton, { icon: 'chevronLeft', label: t('prevPage'), disabled: page <= 1, onClick: () => onGoto(page - 1) }),
      h('div', { className: 'kbr-pagegroup' },
        h('input', {
          className: 'kbr-pageinput',
          value: draft,
          inputMode: 'numeric',
          'aria-label': t('pageJump'),
          onChange: (event) => setDraft(event.target.value.replace(/[^\d]/g, '')),
          onBlur: commit,
          onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); commit(); } },
        }),
        h('span', { className: 'kbr-pagetotal' }, `/ ${pageCount || '?'}`)),
      h(KbrIconButton, { icon: 'chevronRight', label: t('nextPage'), disabled: pageCount ? page >= pageCount : true, onClick: () => onGoto(page + 1) })),
    h('div', { className: 'kbr-tool grow' },
      h(KbrIconButton, { icon: 'minus', label: t('zoomOut'), onClick: () => onZoom(-1) }),
      h('span', { className: 'kbr-zoomlabel' }, `${zoomLabel}%`),
      h(KbrIconButton, { icon: 'plus', label: t('zoomIn'), onClick: () => onZoom(1) }),
      h(KbrIconButton, { icon: 'fit', label: t('zoomFit'), onClick: onFit })),
    h('div', { className: 'kbr-tool' },
      h(KbrIconButton, { icon: 'toc', label: t('toc'), active: tocOpen, onClick: onToggleToc }),
      h(KbrIconButton, { icon: 'search', label: t('findInPage'), active: findOpen, onClick: onToggleFind }),
      h(KbrIconButton, { icon: 'grid', label: t('thumbsTitle'), active: thumbsOpen, onClick: onToggleThumbs }),
      h(KbrIconButton, { icon: 'link', label: t('relatedTitle'), active: relatedOpen, onClick: onToggleRelated }),
      h(KbrIconButton, { icon: 'eye', label: focusMode ? t('focusExit') : t('focusMode'), active: focusMode, onClick: onToggleFocus }),
      h(KbrIconButton, {
        icon: pureImage ? 'image' : 'layers',
        label: pureImage ? t('textLayer') : t('pureImage'),
        active: !pureImage,
        onClick: onToggleLayer,
      }),
      h(KbrIconButton, {
        icon: 'scroll',
        label: scrollMode ? t('scrollOff') : t('scrollOn'),
        active: scrollMode,
        onClick: onToggleScroll,
      }),
      hasPdf
        ? h(KbrIconButton, { icon: 'external', label: t('openPdf'), onClick: onOpenPdf })
        : null));
}

/**
 * 页内查找。侧栏窄，所以做成独立一行贴在工具条下面，而不是浮层。
 * 只搜当前页（词框就在手边，不用去扫全文 PDF），命中词直接高亮。
 */

function TranslationDrawer({ t, open, onToggle, items, current, onPin, onClearCurrent }) {
  const count = items.length + (current ? 1 : 0);
  if (!open && count === 0) return null;
  return h('div', { className: 'kbr-drawer' },
    h('button', { type: 'button', className: 'kbr-drawer-head', onClick: onToggle, 'aria-expanded': open },
      h(Icon, { name: 'translate', size: 13 }),
      h('span', { className: 'kbr-drawer-name' }, t('translations')),
      count > 0 ? h('span', { className: 'kbr-drawer-count' }, `(${count})`) : null,
      h('span', { style: { flex: 1 } }),
      h(Icon, { name: 'chevronDown', size: 13, className: `kbr-caret${open ? ' up' : ''}` })),
    open
      ? h('div', { className: 'kbr-drawer-body' },
        current
          ? h('div', { className: 'kbr-result-card' },
            h('div', { className: 'kbr-result-head' },
              h(Icon, { name: 'sparkles', size: 12 }),
              h('span', { className: 'kbr-grow' }, current.label || t('translate')),
              h(KbrIconButton, { icon: 'close', label: t('closeDrawer'), onClick: onClearCurrent })),
            h('div', { className: 'kbr-result-text' }, current.text),
            h('div', { className: 'kbr-result-actions' },
              h(KbrButton, {
                size: 'sm',
                icon: 'copy',
                onClick: () => { copyToClipboard(current.text).catch(() => { /* 无权限时静默失败 */ }); },
              }, t('copy')),
              current.pin
                ? h(KbrButton, { size: 'sm', variant: 'primary', icon: 'plus', onClick: () => onPin(current) }, t('addTranslation'))
                : null))
          : null,
        items.length === 0 && !current
          ? h(KbrEmpty, { icon: 'translate', title: t('drawerEmpty'), hint: null })
          : items.map((item, index) => h('div', { key: `${item.page}-${index}`, className: 'kbr-trans' },
            h('div', { className: 'kbr-trans-src' },
              h('span', { className: 'kbr-pill' }, `p${item.page}`),
              h('span', { style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                truncate(item.text || '', 56))),
            h('div', { className: 'kbr-trans-out' }, String(item.result ?? item.translation ?? '')))))
      : null);
}

// 这篇论文的笔记，折叠在阅读页底部。记完一句不用切 tab 就能看见，
// 也回答「这篇我上次读到哪、当时想了什么」。
function NotesDrawer({ t, open, onToggle, notes, onRemove }) {
  if (!open && notes.length === 0) return null;
  // 独立类名：阅读页底部有两个抽屉（笔记 / 译文），样式共用但选择器要分得开。
  return h('div', { className: 'kbr-drawer kbr-notes-drawer' },
    h('button', { type: 'button', className: 'kbr-drawer-head', onClick: onToggle, 'aria-expanded': open },
      h(Icon, { name: 'note', size: 13 }),
      h('span', { className: 'kbr-drawer-name' }, t('notesForPaper')),
      notes.length > 0 ? h('span', { className: 'kbr-drawer-count' }, '(' + notes.length + ')') : null,
      h('span', { style: { flex: 1 } }),
      h(Icon, { name: 'chevronDown', size: 13, className: 'kbr-caret' + (open ? ' up' : '') })),
    open
      ? h('div', { className: 'kbr-drawer-body' },
        notes.length === 0
          ? h(KbrEmpty, { icon: 'note', title: t('ntEmptyTitle'), hint: t('ntEmptyHint') })
          : notes.map((note) => h('div', { key: note.id, className: 'kbr-trans' },
            h('div', { className: 'kbr-trans-src' },
              h('span', { className: 'kbr-pill' }, 'p' + note.page),
              h('span', { style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                truncate(note.quote || note.text || '', 54)),
              h(KbrIconButton, { icon: 'trash', label: t('delete'), onClick: () => onRemove(note.id) })),
            h('div', { className: 'kbr-trans-out' }, String(note.text || '')))))
      : null);
}
function AbstractView({ t, paper }) {
  if (!paper) {
    return h('div', { className: 'kbr-abs' }, h(KbrSkeleton, { rows: 4 }));
  }
  const summary = String(paper.summary || '').trim();
  const paras = summary
    ? summary.split(/\n+/).map((line) => line.trim()).filter(Boolean)
    : [];
  const authors = Array.isArray(paper.authors) ? paper.authors.filter(Boolean) : [];
  const topics = Array.isArray(paper.topic) ? paper.topic.filter(Boolean) : [];
  const meta = [];
  if (paper.journal) meta.push(h('span', { key: 'j' }, String(paper.journal)));
  if (paper.year) meta.push(h('span', { key: 'y' }, String(paper.year)));
  if (paper.type) meta.push(h('span', { key: 't' }, String(paper.type)));
  return h('div', { className: 'kbr-abs' },
    h('div', { className: 'kbr-abs-kicker' },
      h(Icon, { name: 'file', size: 12 }),
      h('span', null, t('absTitle'))),
    h('h2', { className: 'kbr-abs-title' }, String(paper.title || paper.id || '')),
    authors.length
      ? h('div', { className: 'kbr-abs-meta' }, h('span', null, authorsText(authors, 4)))
      : null,
    meta.length ? h('div', { className: 'kbr-abs-meta' }, meta) : null,
    paper.doi
      ? h('div', { className: 'kbr-abs-meta kbr-abs-doi' },
        h('b', null, 'DOI'),
        h('span', null, String(paper.doi)))
      : null,
    topics.length
      ? h('div', { className: 'kbr-chips' },
        topics.slice(0, 8).map((topic, index) => h('span', {
          key: index, className: 'kbr-chip', style: { cursor: 'default' },
        }, String(topic))))
      : null,
    h('div', { className: 'kbr-abs-body' },
      paras.length
        ? paras.map((para, index) => h('p', { key: index, className: 'kbr-abs-p' }, para))
        : h('p', { className: 'kbr-abs-p' }, t('emptyHint'))),
    h('div', { className: 'kbr-abs-note' },
      h(Icon, { name: 'alert', size: 12 }),
      h('span', null, t('noPdfHint'))));
}

function LegacyReaderPanel({ t, id, initialPage, face, fallbackNote }) {
  const [page, setPage] = kbrUseState(Math.max(1, Number(initialPage) || 1));
  const [pageCount, setPageCount] = kbrUseState(0);
  const [detail, setDetail] = kbrUseState(null);
  const [words, setWords] = kbrUseState(null);
  // 连续滚动模式要一次装好几页的词层。按页缓存，翻回来不重拉。
  const [wordsMap, setWordsMap] = kbrUseState({});
  const [guide, setGuide] = kbrUseState(null);
  const [translations, setTranslations] = kbrUseState([]);
  const [notes, setNotes] = kbrUseState([]);
  const [annotations, setAnnotations] = kbrUseState([]);
  const [notesOpen, setNotesOpen] = kbrUseState(false);
  const [current, setCurrent] = kbrUseState(null);
  const [drawerOpen, setDrawerOpen] = kbrUseState(false);
  const [selection, setSelection] = kbrUseState(null);
  const [anchor, setAnchor] = kbrUseState(null);
  const [modal, setModal] = kbrUseState(false);
  const [busy, setBusy] = kbrUseState(false);
  const [toast, setToast] = kbrUseState('');
  const [error, setError] = kbrUseState('');
  const [pureImage, setPureImage] = kbrUseState(false);
  // 连续滚动：一次铺全篇、往下滚。默认关——单页模式在窄侧栏里定位更准，
  // 但读正文时连续滚动省掉每页一次翻页点击。
  const [scrollMode, setScrollMode] = kbrUseState(false);
  // 目录：默认收起，看一眼就够；抽不出来时也不能挡住阅读。
  const [tocOpen, setTocOpen] = kbrUseState(false);
  const [toc, setToc] = kbrUseState(null);
  const [tocBusy, setTocBusy] = kbrUseState(false);
  // 页面上点开的那条标注：抽屉里对应行直接进编辑态。
  const [editingAnnot, setEditingAnnot] = kbrUseState('');
  const [zoom, setZoom] = kbrUseState(null); // null = 适应宽度
  const [findOpen, setFindOpen] = kbrUseState(false);
  const [findText, setFindText] = kbrUseState('');
  const [findStep, setFindStep] = kbrUseState(0);
  // 查找范围：'page' 只搜当前页（词框精确到字），'paper' 搜整篇。
  const [findScope, setFindScope] = kbrUseState('page');
  const [paperHits, setPaperHits] = kbrUseState([]);
  const [paperBusy, setPaperBusy] = kbrUseState(false);
  const [paperNoText, setPaperNoText] = kbrUseState(false);
  // 缩略图条：横着放一条，一眼扫全文结构（侧栏太窄，立不下一列）。
  const [thumbsOpen, setThumbsOpen] = kbrUseState(false);
  // 专注模式：只留正文，带读卡片与抽屉全收起来。
  const [focusMode, setFocusMode] = kbrUseState(false);
  // 相关论文（库内引文雪球）。
  const [relatedOpen, setRelatedOpen] = kbrUseState(false);
  const [related, setRelated] = kbrUseState(null);
  const [imgSize, setImgSize] = kbrUseState(null);
  const stageRef = kbrUseRef(null);
  const toastTimer = kbrUseRef(null);
  const annotInflightRef = kbrUseRef(new Set());
  // detail 到位后 stage 才挂载，用它的出现作为重新测量的信号。
  const stageWidth = useElementWidth(stageRef, detail ? 1 : 0);

  const notify = kbrUseCallback((message) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 1900);
  }, []);

  kbrUseEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);

  const loadNotes = kbrUseCallback(() => {
    if (typeof face.listNotes !== 'function') return;
    Promise.resolve()
      .then(() => face.listNotes({ paperId: id }))
      .then((data) => setNotes(Array.isArray(data?.notes) ? data.notes : []))
      .catch(() => {});
  }, [face, id]);

  // 标注按论文一次拉全：一篇论文几十条，比按页拉更省往返，
  // 也让底部清单能按页排好（Zotero 的 annotation pane 就是全篇一张表）。
  const loadAnnotations = kbrUseCallback(() => {
    if (typeof face.listAnnotations !== 'function') return;
    Promise.resolve()
      .then(() => face.listAnnotations(id))
      .then((data) => setAnnotations(Array.isArray(data?.annotations) ? data.annotations : []))
      .catch(() => {});
  }, [face, id]);

  const loadTranslations = kbrUseCallback(() => {
    Promise.resolve()
      .then(() => face.getTranslations(id))
      .then((items) => setTranslations(Array.isArray(items) ? items : []))
      .catch(() => {});
  }, [face, id]);

  // 换论文：重置一切页级状态。
  kbrUseEffect(() => {
    setPage(Math.max(1, Number(initialPage) || 1));
    setPageCount(0);
    setDetail(null);
    setWords(null);
    setWordsMap({});
    setImgSize(null);
    setZoom(null);
    setSelection(null);
    setAnchor(null);
    setCurrent(null);
    setError('');
  }, [id, initialPage]);

  kbrUseEffect(() => {
    let alive = true;
    Promise.resolve()
      .then(() => face.loadDetail(id))
      .then((data) => {
        if (!alive) return;
        setDetail(data);
        const count = Math.max(Number(data?.pageCount) || 0, Array.isArray(data?.pages) ? data.pages.length : 0);
        setPageCount(count);
      })
      .catch((err) => { if (alive) setError(err.message || t('loadError')); });
    loadTranslations();
    loadNotes();
    loadAnnotations();
    setGuide({ loading: true });
    Promise.resolve()
      .then(() => face.loadGuide(id))
      .then((data) => { if (alive) setGuide({ ...(data || {}), loading: false }); })
      .catch(() => { if (alive) setGuide({ card: null, related: [], loading: false, failed: true }); });
    return () => { alive = false; };
  }, [id, face, loadTranslations, loadNotes, loadAnnotations, t]);

  kbrUseEffect(() => {
    let alive = true;
    setWords(null);
    setSelection(null);
    setAnchor(null);
    Promise.resolve()
      .then(() => face.loadWords(id, page))
      .then((data) => {
        if (!alive) return;
        const next = data || { words: [], fallback: true };
        setWords(next);
        setWordsMap((prev) => ({ ...prev, [page]: next }));
      })
      .catch(() => {
        if (!alive) return;
        setWords({ words: [], fallback: true, width: 1000, height: 1400 });
      });
    return () => { alive = false; };
  }, [id, page, face]);

  // 连续模式：当前页前后各留一页的词层，滚过去之前就装好。
  kbrUseEffect(() => {
    if (!scrollMode || pageCount === 0) return undefined;
    let alive = true;
    const targets = [page - 1, page + 1].filter((n) => n >= 1 && n <= pageCount && !wordsMap[n]);
    for (const target of targets) {
      Promise.resolve()
        .then(() => face.loadWords(id, target))
        .then((data) => {
          if (!alive || !data) return;
          setWordsMap((prev) => (prev[target] ? prev : { ...prev, [target]: data }));
        })
        .catch(() => {});
    }
    return () => { alive = false; };
  }, [scrollMode, page, pageCount, id, face, wordsMap]);

  // 页内查找：只在当前页的词框里滑窗匹配，命中区间用于高亮和跳转。
  const findMatches = kbrUseMemo(() => {
    const needle = String(findText || '').replace(/\s+/g, '').toLowerCase();
    const words_ = words?.words;
    if (!needle || !Array.isArray(words_) || words_.length === 0) return [];
    const texts = words_.map((word) => String(word.text || '').replace(/\s+/g, '').toLowerCase());
    const out = [];
    let index = 0;
    while (index < texts.length) {
      let probe = '';
      let matched = -1;
      for (let cursor = index; cursor < Math.min(texts.length, index + 80); cursor += 1) {
        probe += texts[cursor];
        if (probe.includes(needle)) { matched = cursor; break; }
      }
      if (matched >= 0) { out.push([index, matched]); index = matched + 1; } else index += 1;
    }
    return out;
  }, [findText, words]);

  // 全文检索：输入停 250ms 再发请求（一个字一个字打就请求一次太吵）。
  //
  // face 放进 ref 而不是进依赖数组：face 就是 props，父组件一重渲染它就是新对象，
  // 放进依赖里会让这个 effect 每次渲染都重跑——而重跑会重置防抖定时器，
  // 请求永远发不出去。用 ref 取函数，依赖只留真正影响查询的三样。
  const findTimer = kbrUseRef(null);
  const findFaceRef = kbrUseRef(face);
  findFaceRef.current = face;
  kbrUseEffect(() => {
    const findFn = findFaceRef.current ? findFaceRef.current.findInPaper : null;
    if (findScope !== 'paper' || !findFn) {
      // 用函数式更新：值没变就返回同一个引用，避免「设成空数组」本身又触发一次渲染。
      setPaperHits((prev) => (prev.length ? [] : prev));
      setPaperNoText((prev) => (prev ? false : prev));
      return undefined;
    }
    const query = String(findText || '').trim();
    if (!query) {
      setPaperHits((prev) => (prev.length ? [] : prev));
      setPaperNoText((prev) => (prev ? false : prev));
      return undefined;
    }
    setPaperBusy(true);
    if (findTimer.current) clearTimeout(findTimer.current);
    findTimer.current = setTimeout(() => {
      Promise.resolve()
        .then(() => findFn(id, query))
        .then((data) => {
          setPaperHits(Array.isArray(data?.hits) ? data.hits : []);
          setPaperNoText(Boolean(data?.noText));
        })
        .catch(() => { setPaperHits([]); setPaperNoText(false); })
        .then(() => setPaperBusy(false));
    }, 250);
    return () => { if (findTimer.current) clearTimeout(findTimer.current); };
  }, [findScope, findText, id]);

  const findIndex = findMatches.length ? ((findStep % findMatches.length) + findMatches.length) % findMatches.length : 0;
  const findRange = findMatches[findIndex] || null;
  const hitWords = kbrUseMemo(() => {
    const set = new Set();
    for (const [from, to] of findMatches) {
      for (let cursor = from; cursor <= to; cursor += 1) set.add(cursor);
    }
    return set;
  }, [findMatches]);

  // 连续滚动时靠滚动位置反推当前页：词层、页码、进度上报都还认「当前页」，
  // 这样切换模式不用改下游任何逻辑。
  const onStageScroll = () => {
    if (anchor) setAnchor(null);
    if (!scrollMode) return;
    const node = stageRef.current;
    if (!node || typeof node.querySelectorAll !== 'function') return;
    const nodes = node.querySelectorAll('[data-page]');
    if (!nodes || nodes.length === 0) return;
    const top = node.getBoundingClientRect().top + 8;
    let next = Number(nodes[0].getAttribute('data-page')) || 1;
    for (const item of nodes) {
      const rect = item.getBoundingClientRect();
      if (rect.top <= top) next = Number(item.getAttribute('data-page')) || next;
      else break;
    }
    if (next !== page) setPage(next);
  };

  const naturalWidth = imgSize?.width
    || (words && !words.fallback ? words.width * SCALE : 0)
    || 900;
  const naturalHeight = imgSize?.height
    || (words && !words.fallback ? words.height * SCALE : 0)
    || Math.round(naturalWidth * 1.414);
  const fitScale = stageWidth ? Math.max(0.2, Math.min(2.4, (stageWidth - 26) / naturalWidth)) : 1;
  const scale = zoom === null ? fitScale : zoom / 100;
  const zoomLabel = Math.round(scale * 100);
  const k = SCALE * scale; // 72dpi 坐标 → 屏幕 px
  const boxWidth = naturalWidth * scale;
  const boxHeight = naturalHeight * scale;

  kbrUseEffect(() => {
    if (!findOpen || !findRange) return;
    const stage = stageRef.current;
    if (!stage || typeof stage.querySelector !== 'function') return;
    const node = stage.querySelector('.kbr-w.cur');
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }, [findOpen, findRange, k]);

  const stepZoom = (direction) => {
    const currentPct = Math.round(scale * 100);
    if (direction > 0) {
      const next = ZOOM_STEPS.find((value) => value > currentPct + 2);
      setZoom(next ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]);
    } else {
      const lower = ZOOM_STEPS.filter((value) => value < currentPct - 2);
      setZoom(lower.length ? lower[lower.length - 1] : ZOOM_STEPS[0]);
    }
  };

  const goto = kbrUseCallback((next) => {
    const total = pageCount || 1;
    const target = Math.min(Math.max(1, Number(next) || 1), total);
    setPage(target);
    const node = stageRef.current;
    if (!node) return;
    if (!scrollMode) { node.scrollTop = 0; return; }
    // 连续模式：把目标页送到视口顶部；找不到就退回顶部（比如页面还没铺开）。
    const el = typeof node.querySelector === 'function' ? node.querySelector('[data-page="' + target + '"]') : null;
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'start' });
    else node.scrollTop = 0;
  }, [pageCount, scrollMode]);

  // 续读：进入论文后拉一次进度；只有用户没显式指定页码时才自动跳回。
  kbrUseEffect(() => {
    if (detail == null) return;
    if (Number(initialPage) > 1) return;
    let alive = true;
    Promise.resolve()
      .then(() => face.getProgress?.())
      .then((map) => {
        const saved = Number(map?.[id]?.page);
        if (!alive || !Number.isFinite(saved) || saved < 2) return;
        const total = pageCount || 0;
        if (total && saved > total) return;
        setPage(saved);
        notify(`${t('resumed')}${saved}${t('resumedEnd')}`);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [detail, id, initialPage, pageCount, face, notify, t]);

  // 翻页就记一笔：本地立刻写（关页面也不丢），上报 Host 节流到 800ms。
  const progressTimer = kbrUseRef(null);
  kbrUseEffect(() => {
    if (detail == null) return undefined;
    writeLocalProgress(id, page);
    if (typeof face.setProgress !== 'function') return undefined;
    if (progressTimer.current) clearTimeout(progressTimer.current);
    progressTimer.current = setTimeout(() => {
      Promise.resolve().then(() => face.setProgress(id, page)).catch(() => {});
    }, 800);
    return () => { if (progressTimer.current) clearTimeout(progressTimer.current); };
  }, [detail, face, id, page]);

  const clearSelection = kbrUseCallback(() => {
    setSelection(null);
    setAnchor(null);
    try { window.getSelection()?.removeAllRanges(); } catch { /* ignore */ }
  }, []);

  const handleSelection = () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
    const text = sel.toString().trim();
    if (!text) return;
    const container = stageRef.current;
    if (!container || !container.contains(sel.anchorNode)) return;
    let range;
    try { range = sel.getRangeAt(0); } catch { return; }
    const rect = range.getBoundingClientRect();
    const stageRect = container.getBoundingClientRect();
    const hits = findWordsForText(text, words?.words);
    setSelection({ text, page, bbox: hits.length ? { xMin: hits[0].xMin, yMin: hits[0].yMin, xMax: hits[hits.length - 1].xMax, yMax: hits[hits.length - 1].yMax } : null });
    setAnchor({
      left: rect.left,
      top: rect.top,
      bottom: rect.bottom,
      paneLeft: stageRect.left,
      paneWidth: stageRect.width || container.clientWidth,
    });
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
        await face.ask(question);
        notify(t('askSent'));
        clearSelection();
      } catch (err) { setError(err.message || t('loadError')); }
      return;
    }
    if (action === 'note') { setModal(true); return; }
    // translate / explain
    const payload = selection;
    setBusy(true);
    setError('');
    try {
      const result = await face.translate(payload.text, action === 'explain' ? 'explain' : 'zh-CN');
      setCurrent({
        label: action === 'explain' ? t('explain') : t('translate'),
        text: String(result || ''),
        page: payload.page,
        source: payload.text,
        pin: true,
      });
      setDrawerOpen(true);
      clearSelection();
    } catch (err) {
      setError(err.message || t('loadError'));
    } finally {
      setBusy(false);
    }
  };

  // 划一句 → 选个颜色：这是读论文最高频的动作，必须一步到位。
  const addHighlight = async (color) => {
    if (!selection || busy) return;
    setBusy(true);
    try {
      const saved = await face.addAnnotation({
        paperId: id,
        page: selection.page,
        quote: selection.text,
        color,
        bbox: selection.bbox,
      });
      if (saved && saved.id) {
        setAnnotations((prev) => {
          const rest = prev.filter((item) => item.id !== saved.id);
          return rest.concat([saved]).sort((a, b) => (a.page - b.page) || (a.at - b.at));
        });
      } else {
        loadAnnotations();
      }
      clearSelection();
      setNotesOpen(true);
      notify(t('hlAdded'));
    } catch (err) {
      setError(err.message || t('loadError'));
    } finally {
      setBusy(false);
    }
  };

  const runAnnotMutation = (annotId, runner) => {
    if (!annotId || annotInflightRef.current.has(annotId)) return;
    annotInflightRef.current.add(annotId);
    Promise.resolve()
      .then(runner)
      .catch((err) => setError(err.message || t('loadError')))
      .finally(() => { annotInflightRef.current.delete(annotId); });
  };

  const recolorAnnotation = (annotId, color) => runAnnotMutation(annotId, () =>
    face.updateAnnotation(annotId, { color }).then((saved) => {
      setAnnotations((prev) => prev.map((item) => (item.id === annotId ? { ...item, ...saved } : item)));
    }));

  const commentAnnotation = (annotId, note) => runAnnotMutation(annotId, () =>
    face.updateAnnotation(annotId, { note }).then((saved) => {
      setAnnotations((prev) => prev.map((item) => (item.id === annotId ? { ...item, ...saved } : item)));
      notify(t('hlUpdated'));
    }));

  // 复制引用：读到一句要引的话，直接得到「作者, 年, pN」。
  // 写综述时真正需要的是这个，而不是把原文再抄一遍。
  const copyCitation = async (item) => {
    if (!item) return;
    const paper = detail?.paper || {};
    // authors 是 'Surname, Given' 的数组：引用里只留姓，全文写进去太啰嗦。
    const first = Array.isArray(paper.authors) && paper.authors.length
      ? String(paper.authors[0]).split(',')[0].trim()
      : '';
    const year = paper.year ? String(paper.year) : '';
    const who = first ? (paper.authors.length > 1 ? first + ' 等' : first) : (paper.title || id);
    const text = [who, year, 'p' + item.page].filter(Boolean).join(', ') + (item.quote ? '：' + item.quote : '');
    try {
      await navigator.clipboard?.writeText(text);
      notify(t('hlCitation'));
    } catch {
      notify(t('loadError'));
    }
  };

  // 整篇导出：写综述时要的是「这篇我标了哪几句」，一条条复制太慢。
  // 按页排好、带上引文，直接能贴进笔记或草稿。
  const exportAllAnnotations = async () => {
    const rows = (annotations || []).slice().sort((a, b) => (a.page - b.page) || ((a.at || 0) - (b.at || 0)));
    if (rows.length === 0) return;
    const paper = detail?.paper || {};
    const head = [paper.title || id, Array.isArray(paper.authors) ? paper.authors.join('; ') : '', paper.year || '', paper.journal || '']
      .filter(Boolean).join('. ');
    const body = rows.map((item) => 'p' + item.page + ' — ' + (item.quote || '') + (item.note ? String.fromCharCode(10) + '   > ' + item.note : ''));
    const text = [head, '', ...body].join(String.fromCharCode(10));
    try {
      await navigator.clipboard?.writeText(text);
      notify(t('hlExported'));
    } catch {
      notify(t('loadError'));
    }
  };

  // 点页面上已有的高亮：直接进编辑态。Zotero 的手感是「标记就在纸上」，
  // 改色、加一句话都从那一块出发，而不是回列表里找。
  const openAnnotation = (item) => {
    setNotesOpen(true);
    setEditingAnnot(item.id);
  };

  const removeAnnotation = (annotId) => {
    if (!annotId || annotInflightRef.current.has(annotId)) return;
    annotInflightRef.current.add(annotId);
    Promise.resolve()
      .then(() => face.deleteAnnotation(annotId))
      .then(() => {
        setAnnotations((prev) => prev.filter((item) => item.id !== annotId));
        notify(t('hlRemoved'));
      })
      .catch((err) => setError(err.message || t('loadError')))
      .finally(() => { annotInflightRef.current.delete(annotId); });
  };

  const pinCurrent = async (item) => {
    try {
      await face.addTranslation(id, item.page, { text: item.source, result: item.text });
      setCurrent(null);
      loadTranslations();
      notify(t('pinToast'));
    } catch (err) { setError(err.message || t('loadError')); }
  };

  // 记笔记：存插件 state，带页码与原文，随时可改可删。
  const saveNote = async (text, tags) => {
    if (!selection) return;
    setBusy(true);
    try {
      await face.addNote({
        paperId: id,
        page: selection.page,
        quote: selection.text,
        bbox: selection.bbox,
        text,
        tags,
      });
      setModal(false);
      clearSelection();
      notify(t('noteToast'));
      loadNotes();
      Promise.resolve().then(() => face.setRead(id, true)).catch(() => {});
    } catch (err) {
      setError(err.message || t('loadError'));
    } finally {
      setBusy(false);
    }
  };

  const submitWriteback = async (note) => {
    if (!selection) return;
    setBusy(true);
    try {
      await face.writeback(id, selection.page, note, selection.text);
      setModal(false);
      clearSelection();
      notify(t('writebackToast'));
      Promise.resolve().then(() => face.setRead(id, true)).catch(() => {});
    } catch (err) {
      setError(err.code === 'note_changed' ? t('writebackConflict') : (err.message || t('loadError')));
    } finally {
      setBusy(false);
    }
  };

  const removeNote = (noteId) => {
    Promise.resolve()
      .then(() => face.deleteNote(noteId))
      .then(() => {
        setNotes((prev) => prev.filter((note) => note.id !== noteId));
        notify(t('noteDeleted'));
      })
      .catch((err) => setError(err.message || t('loadError')));
  };

  const generateGuide = async (targetId, force) => {
    setGuide((prev) => ({ ...(prev || {}), loading: true }));
    try {
      const data = await face.generateGuide(targetId, force);
      setGuide({ ...(data || {}), loading: false });
    } catch (err) {
      setGuide((prev) => ({ ...(prev || {}), loading: false }));
      setError(err.message || t('loadError'));
    }
  };

  // 目录只抽一次：同一篇的标题不会变，重复请求纯浪费。
  const openToc = () => {
    const next = !tocOpen;
    setTocOpen(next);
    if (!next || toc !== null || tocBusy) return;
    if (typeof face.paperOutline !== 'function') { setToc([]); return; }
    setTocBusy(true);
    Promise.resolve()
      .then(() => face.paperOutline(id))
      .then((data) => setToc(Array.isArray(data) ? data : (data?.outline || [])))
      .catch(() => setToc([]))
      .then(() => setTocBusy(false));
  };

  // 相关论文：库内引文雪球。开着才拉，别在每篇论文打开时就发一次请求。
  const openRelated = () => {
    const next = !relatedOpen;
    setRelatedOpen(next);
    if (!next || related !== null) return;
    if (typeof face.paperRelated !== 'function') { setRelated({}); return; }
    Promise.resolve()
      .then(() => face.paperRelated(id))
      .then((data) => setRelated(data || {}))
      .catch(() => setRelated({}));
  };

  // 导出 Markdown：写综述要拿走的是「原文 + 我的批注」这份清单。
  const exportMarkdown = () => {
    const paper = detail && detail.paper ? detail.paper : { id };
    const markdown = annotationsToMarkdown(paper, annotations, notes);
    const name = String(paper.id || id).replace(/[^A-Za-z0-9._-]/g, '-') + '-annotations.md';
    if (downloadTextFile(name, markdown)) notify(t('exportMdDone'));
    else notify(t('loadError'));
  };
  const figureUrl = `${API_BASE}/papers/${encodeURIComponent(id)}/figure?page=${page}`;
  // 当前页的标注：画在页面上，也决定底部清单里的高亮条目。
  const pageAnnotations = kbrUseMemo(
    () => (annotations || []).filter((item) => Number(item.page) === Number(page)),
    [annotations, page],
  );
  const showWords = !pureImage && words && !words.fallback && Array.isArray(words.words) && words.words.length > 0;
  // 三种视图：加载中 / 有页面（stage）/ 只有题录（摘要视图）。
  // 注意不能用 "pageCount>0" 单独判定首帧：detail 还没到时 pageCount 是 0，
  // 若此时不挂载 stage，stageRef 就是 null，useElementWidth 量不到宽度，
  // fitScale 会一直停在 1（100%），页面按原始 1275px 溢出。
  const view = detail == null ? 'loading' : (pageCount > 0 ? 'pages' : 'abstract');

  return h('div', { className: 'kbr-root kbr-reader' + (focusMode ? ' focus' : '') + ' kbr-reader-legacy' },
    fallbackNote
      ? h('div', { className: 'kbr-fallback-banner' },
        h(Icon, { name: 'alert', size: 12 }),
        h('span', null, t('pdfFallback') + ' · ' + String(fallbackNote).slice(0, 80)))
      : null,
    h(GuideCard, {
      t, id, guide, guideLoading: guide?.loading,
      generateGuide, openPaper: face.openPaper,
    }),
    view === 'pages' ? h(ReaderToolbar, {
      t, page, pageCount, zoomLabel, pureImage, scrollMode,
      hasPdf: Boolean(detail?.paper?.hasPdf),
      findOpen,
      onToggleFind: () => setFindOpen((value) => !value),
      onGoto: goto,
      onZoom: stepZoom,
      onFit: () => setZoom(null),
      onToggleLayer: () => setPureImage((value) => !value),
      onToggleScroll: () => setScrollMode((value) => !value),
      scrollMode,
      onToggleToc: openToc,
      tocOpen,
      thumbsOpen,
      onToggleThumbs: () => setThumbsOpen((value) => !value),
      focusMode,
      onToggleFocus: () => setFocusMode((value) => !value),
      relatedOpen,
      onToggleRelated: openRelated,
      onOpenPdf: () => {
        const url = `${API_BASE}/papers/${encodeURIComponent(id)}/pdf`;
        try { window.open(url, '_blank', 'noopener'); } catch { setError(t('loadError')); }
      },
    }) : null,
      view === 'pages' && findOpen
        ? h(FindBar, {
          t,
          value: findText,
          scope: findScope,
          page,
          hits: findMatches.length,
          active: findIndex,
          busy: false,
          paperHits,
          paperBusy,
          noText: paperNoText,
          onChange: (next) => { setFindText(next); setFindStep(0); },
          onStep: (direction) => setFindStep((value) => value + direction),
          onScope: (next) => { setFindScope(next); setFindStep(0); },
          // 全文命中点某一页：跳过去，词层会定位到那一页的首个命中。
          onPickPage: (target) => { goto(target); setFindStep(0); },
          onClose: () => { setFindOpen(false); setFindText(''); },
        })
        : null,
      view === 'pages' && thumbsOpen
        ? h(ThumbStrip, {
          t, id, page, pageCount,
          thumbUrl: (target) => (typeof face.paperThumbUrl === 'function'
            ? face.paperThumbUrl(id, target, 96)
            : API_BASE + '/papers/' + encodeURIComponent(id) + '/thumb?page=' + target + '&width=96'),
          onPick: (target) => { goto(target); setThumbsOpen(false); },
          onClose: () => setThumbsOpen(false),
        })
        : null,
    error ? h(KbrError, null, error) : null,
    h('div', { className: 'kbr-readwrap' },
      view === 'pages' ? (scrollMode ? h('div', {
        className: 'kbr-stage scroll',
        ref: stageRef,
        onMouseUp: handleSelection,
        onTouchEnd: handleSelection,
        onScroll: onStageScroll,
        onKeyDown: (event) => {
          if (event.key === '=' || event.key === '+') { event.preventDefault(); stepZoom(1); }
          else if (event.key === '-') { event.preventDefault(); stepZoom(-1); }
        },
        tabIndex: -1,
      },
        Array.from({ length: pageCount }, (_, index) => index + 1).map((pageNo) => h(ScrollPage, {
          key: pageNo,
          t,
          pageNo,
          width: boxWidth,
          height: boxHeight,
          imgUrl: API_BASE + '/papers/' + encodeURIComponent(id) + '/figure?page=' + pageNo,
          words: wordsMap[pageNo],
          k,
          hitSet: pageNo === page ? hitWords : null,
          findRange: pageNo === page ? findRange : null,
          annotations: (annotations || []).filter((item) => Number(item.page) === pageNo),
          pureImage,
          onPickAnnot: openAnnotation,
          mark: pageNo === page && selection?.bbox ? selection.bbox : null,
          activeId: editingAnnot,
        }))) : h('div', {
        className: 'kbr-stage',
        ref: stageRef,
        onMouseUp: handleSelection,
        onTouchEnd: handleSelection,
        onScroll: () => { if (anchor) setAnchor(null); },
        onKeyDown: (event) => {
          if (event.key === 'ArrowLeft') { event.preventDefault(); goto(page - 1); }
          else if (event.key === 'ArrowRight') { event.preventDefault(); goto(page + 1); }
          else if (event.key === '=' || event.key === '+') { event.preventDefault(); stepZoom(1); }
          else if (event.key === '-') { event.preventDefault(); stepZoom(-1); }
        },
        tabIndex: -1,
      },
        h('div', {
          className: 'kbr-page-box',
          style: { width: boxWidth, height: boxHeight, position: 'relative' },
        },
          h('div', {
            className: 'kbr-page-inner',
            style: { width: boxWidth, height: boxHeight },
          },
            h('img', {
              src: figureUrl,
              alt: `page ${page}`,
              draggable: false,
              onLoad: (event) => {
                const img = event.currentTarget;
                if (img.naturalWidth > 0) setImgSize({ width: img.naturalWidth, height: img.naturalHeight });
              },
              onError: () => setError(t('loadError')),
            }),
            showWords
              ? h('div', { className: 'kbr-words' },
                words.words.map((word, index) => h('span', {
                  key: index,
                  className: `kbr-w${hitWords.has(index) ? ' hit' : ''}${findRange && index >= findRange[0] && index <= findRange[1] ? ' cur' : ''}`,
                  style: {
                    left: `${word.xMin * k}px`,
                    top: `${word.yMin * k}px`,
                    width: `${Math.max(1, (word.xMax - word.xMin) * k)}px`,
                    height: `${Math.max(1, (word.yMax - word.yMin) * k)}px`,
                    fontSize: `${Math.max(5, (word.yMax - word.yMin) * k * 0.86)}px`,
                    lineHeight: `${Math.max(1, (word.yMax - word.yMin) * k)}px`,
                  },
                }, word.text)))
              : null,
            h(HighlightLayer, { items: pageAnnotations, k, onPick: openAnnotation, activeId: editingAnnot }),
            selection?.bbox && showWords
              ? h('span', {
                className: 'kbr-mark',
                style: {
                  left: `${selection.bbox.xMin * k}px`,
                  top: `${selection.bbox.yMin * k}px`,
                  width: `${(selection.bbox.xMax - selection.bbox.xMin) * k}px`,
                  height: `${(selection.bbox.yMax - selection.bbox.yMin) * k}px`,
                },
              })
              : null)),
        words && words.fallback && !pureImage
          ? h('div', { className: 'kbr-note' }, h(Icon, { name: 'alert', size: 13 }), h('span', null, t('noTextLayer')))
          : null))
        : (view === 'abstract'
          ? h(AbstractView, { t, paper: detail.paper })
          : h('div', { className: 'kbr-abs' }, h(KbrSkeleton, { rows: 5 }))),

      view === 'pages' && relatedOpen
        ? h(RelatedPanel, {
          t, data: related,
          onOpen: (target) => { setRelatedOpen(false); if (face.openPaper) face.openPaper(target, 1); },
          onClose: () => setRelatedOpen(false),
        })
        : null,
      focusMode
        ? h('button', {
          type: 'button',
          className: 'kbr-focus-exit',
          title: t('focusExit'),
          'aria-label': t('focusExit'),
          onClick: () => setFocusMode(false),
        }, h(Icon, { name: 'eye', size: 14 }))
        : null,      view === 'pages' && tocOpen
        ? h(OutlinePanel, {
          t,
          open: tocOpen,
          items: toc,
          page,
          busy: tocBusy,
          onPick: (item) => { goto(item.page); setTocOpen(false); },
          onClose: () => setTocOpen(false),
        })
        : null,

    ),
    h(AnnotationsDrawer, {
      t,
      open: notesOpen,
      onToggle: () => setNotesOpen((value) => !value),
      annotations,
      notes,
      busy,
      onJump: goto,
      onRemove: removeAnnotation,
      onRecolor: recolorAnnotation,
      onComment: commentAnnotation,
      onRemoveNote: removeNote,
      onCopyCitation: copyCitation,
      onExportAll: exportAllAnnotations,
      onExportMd: exportMarkdown,
      focusId: editingAnnot,
      onFocusHandled: () => setEditingAnnot(''),
    }),
    h(TranslationDrawer, {
      t,
      open: drawerOpen,
      onToggle: () => setDrawerOpen((value) => !value),
      items: translations,
      current,
      onPin: pinCurrent,
      onClearCurrent: () => setCurrent(null),
    }),
    h(BubbleColors, { t, anchor, busy, onPick: addHighlight }),
    h(BubbleMenu, { t, anchor, count: selection ? Array.from(selection.text).length : 0, busy, onAction: runAction }),
    modal && selection
      ? h(NoteModal, {
        t, text: selection.text, page: selection.page, busy,
        onCancel: () => setModal(false),
        onSubmit: saveNote,
        onWriteback: submitWriteback,
      })
      : null,
    toast ? h('div', { className: 'kbr-toast' }, h(Icon, { name: 'check', size: 12 }), h('span', null, toast)) : null,
  );
}

// ===========================================================================
// 35-review — 「综述工作面」右侧栏 tab。
//
// 读综述真正卡住的不是「没生成」，是：那句话到底在哪一页、几十篇论文怎么摆成
// 一张可比的表、读的时候想到的东西记在哪。所以这一栏只做两件事：
//   检索 —— 全库逐页找那句话；矩阵 —— 把一堆论文摆成可比的一张表；
//   笔记 —— 读的时候顺手记一句，以后按主题找回。
//
// 三个子面板共用一条状态：当前选中的论文 ids（检索点开一篇 / 矩阵勾一行都会
// 进选区）。笔记面板另有一条刷新键，从阅读器记完一句回来能立刻看到。
// ===========================================================================

const RV_PANELS = [
  { key: 'search', labelKey: 'rvSearch' },
  { key: 'matrix', labelKey: 'rvMatrix' },
  { key: 'notes', labelKey: 'rvNotes' },
];

const RV_DEFAULT_COLUMNS = ['year', 'firstAuthor', 'title', 'journal', 'reliability', 'summary'];
// 矩阵一页取多少行：400px 侧栏一屏看得见 6 行左右，取 60 行足够翻好几屏，
// 又不至于一次拉回全库数百行（数百 KB）。
const RV_PAGE = 60;

const RV_PRESETS = [
  { key: 'core', labelKey: 'rvPresetCore', columns: ['year', 'firstAuthor', 'title', 'journal', 'reliability', 'summary'] },
  { key: 'method', labelKey: 'rvPresetMethod', columns: ['year', 'firstAuthor', 'method', 'dataType', 'region', 'depthRange', 'reliability'] },
  { key: 'claim', labelKey: 'rvPresetClaim', columns: ['year', 'firstAuthor', 'title', 'interpretation', 'reliability', 'summary'] },
  { key: 'all', labelKey: 'rvPresetAll', columns: null },
];

function RvTabs({ t, panel, onPanel }) {
  return h('div', { className: 'kbr-rv-tabs', role: 'tablist' },
    RV_PANELS.map((item) => h('button', {
      key: item.key,
      type: 'button',
      role: 'tab',
      'aria-selected': panel === item.key,
      className: 'kbr-rv-tab' + (panel === item.key ? ' on' : ''),
      onClick: () => onPanel(item.key),
    }, t(item.labelKey))));
}

// ---------------------------------------------------------------- 检索
function RvSearch({ t, face, onOpen, onPick, picked }) {
  const [query, setQuery] = kbrUseState('');
  const [busy, setBusy] = kbrUseState(false);
  const [result, setResult] = kbrUseState(null);
  const [error, setError] = kbrUseState('');

  const run = (text) => {
    const needle = String(text == null ? query : text).trim();
    if (needle === '' || busy) return;
    setBusy(true);
    setError('');
    Promise.resolve()
      .then(() => face.searchFulltext(needle))
      .then((data) => setResult(data || { hits: [], total: 0 }))
      .catch((err) => { setError(err.message || t('loadError')); setResult({ hits: [], total: 0 }); })
      .finally(() => setBusy(false));
  };

  const hits = Array.isArray(result && result.hits) ? result.hits : [];

  return h('div', { className: 'kbr-rv-body' },
    h('div', { className: 'kbr-rv-searchrow' },
      h('div', { className: 'kbr-search' },
        h(Icon, { name: 'search', size: 13 }),
        h('input', {
          className: 'kbr-input',
          value: query,
          placeholder: t('rvSearchPlaceholder'),
          spellCheck: false,
          onChange: (event) => setQuery(event.target.value),
          onKeyDown: (event) => { if (event.key === 'Enter') run(); },
        }),
        query ? h(KbrIconButton, { icon: 'close', label: t('clearSearch'), onClick: () => { setQuery(''); setResult(null); } }) : null),
      h(KbrButton, { size: 'sm', variant: 'primary', disabled: busy || !query.trim(), onClick: () => run() },
        busy ? t('generating') : t('rvSearchGo'))),
    busy ? h('div', { className: 'kbr-rv-hint' }, t('rvIndexing')) : null,
    !busy && result
      ? h('div', { className: 'kbr-rv-hint' },
        result.total > hits.length
          ? t('rvHitTotal') + result.total + t('rvHitShown') + hits.length
          : t('rvHitTotal') + result.total)
      : null,
    error ? h(KbrError, null, error) : null,
    h('div', { className: 'kbr-rv-scroll' },
      hits.length === 0
        ? (busy ? h(KbrSkeleton, { rows: 5 }) : h(KbrEmpty, {
          icon: 'search',
          title: result ? t('noPapers') : t('rvSearchHintTitle'),
          hint: result ? t('noMatchHint') : t('rvSearchHint'),
        }))
        : hits.map((hit, index) => h('div', {
          key: hit.id + '-' + hit.page + '-' + index,
          className: 'kbr-rv-hit',
          role: 'button',
          tabIndex: 0,
          title: hit.title,
          onClick: () => onOpen(hit.id, hit.page),
          onKeyDown: (event) => {
            if (event.target !== event.currentTarget) return; // 行内「选入」按钮优先
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen(hit.id, hit.page); }
          },
        },
          h('div', { className: 'kbr-rv-hit-top' },
            h('span', { className: 'kbr-rv-hit-page' }, 'p' + hit.page),
            h('span', { className: 'kbr-rv-hit-title' }, truncate(hit.title || hit.id, 54)),
            hit.reliability === 'verified' ? h('span', { className: 'kbr-rv-rel ok' }, 'V') : null),
          h('div', { className: 'kbr-rv-hit-snippet' }, hit.snippet || ''),
          h('div', { className: 'kbr-rv-hit-foot' },
            h('span', { className: 'kbr-rv-hit-year' }, hit.year ? String(hit.year) : ''),
            h('button', {
              type: 'button',
              className: 'kbr-rv-mini' + (picked.has(hit.id) ? ' on' : ''),
              onClick: (event) => { event.stopPropagation(); onPick(hit.id); },
            }, picked.has(hit.id) ? t('rvPicked') : t('rvPick')))))
    )
  );
}

// ---------------------------------------------------------------- 矩阵
function RvMatrix({ t, face, columns, onColumns, picked, onPick, onOpen }) {
  const [matrix, setMatrix] = kbrUseState(null);
  const [busy, setBusy] = kbrUseState(false);
  const [error, setError] = kbrUseState('');
  const [format, setFormat] = kbrUseState('markdown');
  const [exported, setExported] = kbrUseState('');
  // columns 切换/续页可能并发；旧响应不能覆盖新表（否则列和行对不上）。
  const matrixSeqRef = kbrUseRef(0);

  const load = kbrUseCallback(() => {
    const seq = matrixSeqRef.current + 1;
    matrixSeqRef.current = seq;
    setBusy(true);
    setError('');
    return Promise.resolve()
      .then(() => face.reviewMatrix({ columns, limit: RV_PAGE }))
      .then((data) => {
        if (seq !== matrixSeqRef.current) return;
        setMatrix(data || { rows: [], columns: columns, total: 0 });
      })
      .catch((err) => { if (seq === matrixSeqRef.current) setError(err.message || t('loadError')); })
      .finally(() => { if (seq === matrixSeqRef.current) setBusy(false); });
  }, [face, columns, t]);

  kbrUseEffect(() => { load(); }, [load]);

  // 续页：把已有行接在后面，而不是整表重拉。
  const more = () => {
    const seq = matrixSeqRef.current + 1;
    matrixSeqRef.current = seq;
    const rows = (matrix && matrix.rows) || [];
    setBusy(true);
    setError('');
    Promise.resolve()
      .then(() => face.reviewMatrix({ columns, limit: RV_PAGE, offset: rows.length }))
      .then((data) => {
        if (seq !== matrixSeqRef.current) return;
        setMatrix({
          columns: (data && data.columns) || columns,
          total: (data && data.total) || rows.length,
          rows: rows.concat((data && data.rows) || []),
        });
      })
      .catch((err) => { if (seq === matrixSeqRef.current) setError(err.message || t('loadError')); })
      .finally(() => { if (seq === matrixSeqRef.current) setBusy(false); });
  };

  const doExport = (nextFormat) => {
    setFormat(nextFormat);
    setBusy(true);
    const ids = Array.from(picked);
    Promise.resolve()
      // 导出要全量：不传 limit 就是不截断，否则只会导出当前这一页。
      .then(() => face.reviewMatrix({ columns, format: nextFormat, ids }))
      .then(async (data) => {
        const text = String((data && data.text) || '');
        try {
          await copyToClipboard(text);
          setExported(nextFormat);
        } catch {
          setError(t('rvCopyFail'));
        }
      })
      .catch((err) => setError(err.message || t('loadError')))
      .finally(() => setBusy(false));
  };

  const rows = (matrix && Array.isArray(matrix.rows)) ? matrix.rows : [];
  const activeColumns = (matrix && Array.isArray(matrix.columns)) ? matrix.columns : columns;
  const labels = {};
  COLUMN_LABELS.forEach((item) => { labels[item.key] = t(item.labelKey) || item.fallback; });

  return h('div', { className: 'kbr-rv-body' },
    h('div', { className: 'kbr-rv-chips' },
      RV_PRESETS.map((preset) => h('button', {
        key: preset.key,
        type: 'button',
        className: 'kbr-rv-chip',
        onClick: () => onColumns(preset.columns || []),
      }, t(preset.labelKey)))),
    h('div', { className: 'kbr-rv-colbox' },
      h('div', { className: 'kbr-rv-collabel' }, t('rvColumns')),
      h('div', { className: 'kbr-rv-chips' },
        COLUMN_LABELS.map((item) => {
          const on = columns.indexOf(item.key) !== -1;
          return h('button', {
            key: item.key,
            type: 'button',
            className: 'kbr-rv-col' + (on ? ' on' : ''),
            onClick: () => onColumns(on ? columns.filter((key) => key !== item.key) : columns.concat([item.key])),
          }, t(item.labelKey) || item.fallback);
        }))),
    h('div', { className: 'kbr-rv-matrixbar' },
      h('span', { className: 'kbr-rv-count' }, t('totalPrefix') + ((matrix && matrix.total) || rows.length) + t('totalSuffix')),
      picked.size > 0
        ? h('span', { className: 'kbr-rv-picked-n' }, t('rvPickedN') + picked.size)
        : null,
      h('span', { style: { flex: 1 } }),
      h(KbrButton, {
        size: 'sm', icon: 'copy', disabled: busy,
        title: picked.size > 0 ? t('rvExportPicked') : t('rvExportAll'),
        onClick: () => doExport('markdown'),
      }, 'MD'),
      h(KbrButton, { size: 'sm', icon: 'copy', disabled: busy, onClick: () => doExport('csv') }, 'CSV'),
      h(KbrButton, { size: 'sm', icon: 'copy', disabled: busy, onClick: () => doExport('bibtex') }, 'BibTeX')),
    exported
      ? h('div', { className: 'kbr-rv-toastline' }, t('rvCopied') + exported)
      : null,
    error ? h(KbrError, null, error) : null,
    h('div', { className: 'kbr-rv-scroll matrix' },
      busy && rows.length === 0
        ? h(KbrSkeleton, { rows: 6 })
        : h('table', { className: 'kbr-rv-table' },
          h('thead', null, h('tr', null,
            h('th', { className: 'kbr-rv-th-pick' }, ''),
            activeColumns.map((key) => h('th', { key }, labels[key] || key)))),
          h('tbody', null,
            rows.map((row) => h('tr', { key: row.id },
              h('td', { className: 'kbr-rv-th-pick' },
                h('input', {
                  type: 'checkbox',
                  checked: picked.has(row.id),
                  'aria-label': t('rvPick'),
                  onChange: () => onPick(row.id),
                })),
              activeColumns.map((key) => h('td', {
                key,
                className: 'kbr-rv-td' + (key === 'summary' ? ' wide' : ''),
                title: row[key],
                onClick: () => onOpen(row.id, 1),
              }, row[key])))))),
      // 匹配总数可能几百行：一次只取一页，翻到底再续，
      // 否则打开矩阵就得等整份数据传完。
      rows.length < ((matrix && matrix.total) || 0)
        ? h('div', { className: 'kbr-rv-more' },
          h(KbrButton, { size: 'sm', disabled: busy, onClick: more },
            busy ? t('rvLoading') : (t('rvMore') + ' (' + rows.length + '/' + matrix.total + ')')))
        : null
    )
  );
}

// ---------------------------------------------------------------- 容器
// 拖动面板与「文献库」共用同一个组件：外部传 panel / picked 时按受控处理，
// 不传则自己管（测试与单独渲染走这条）。
function ReviewPanel(props) {
  // slot inject 把 face 的方法摊平到顶层 props（与 ReaderBody 一致）；
  // 测试里可能直接传 face，两种形态都要认。
  const { t } = props;
  const face = props.face || props;
  const openPaper = props.openPaper;
  const [innerPanel, setInnerPanel] = kbrUseState('search');
  const [innerPicked, setInnerPicked] = kbrUseState([]);
  const [columns, setColumns] = kbrUseState(RV_DEFAULT_COLUMNS);

  const panel = props.panel || innerPanel;
  const onPanel = props.onPanel || setInnerPanel;
  const picked = Array.isArray(props.picked) ? props.picked : innerPicked;
  const pickedSet = kbrUseMemo(() => new Set(picked), [picked]);

  const toggle = kbrUseCallback((id) => {
    if (!id) return;
    if (typeof props.onToggle === 'function') { props.onToggle(id); return; }
    setInnerPicked((prev) => (prev.indexOf(id) === -1 ? prev.concat([id]) : prev.filter((item) => item !== id)));
  }, [props.onToggle]);

  const open = kbrUseCallback((id, page) => {
    if (id && !pickedSet.has(id)) toggle(id);
    if (openPaper) openPaper(id, page || 1);
  }, [openPaper, pickedSet, toggle]);

  return h('div', { className: 'kbr-root kbr-rv' },
    props.hideHead ? null : h('div', { className: 'kbr-rv-head' },
      h(RvTabs, { t, panel, onPanel })),
    panel === 'search'
      ? h(RvSearch, { t, face, onOpen: open, onPick: toggle, picked: pickedSet })
      : panel === 'matrix'
        ? h(RvMatrix, { t, face, columns, onColumns: setColumns, picked: pickedSet, onPick: toggle, onOpen: open })
        : h(RvNotes, { t, face, onOpen: open }));
}


// ---------------------------------------------------------------- 工作台容器
// 侧栏只留一张「文献库」入口卡：清单 / 检索 / 矩阵 / 笔记是同一件事的四个视图，
// 拆成两个 tab 只会让人先花时间想「该点哪个」。
const WS_VIEWS = [
  { key: 'library', labelKey: 'library' },
  { key: 'search', labelKey: 'rvSearch' },
  { key: 'matrix', labelKey: 'rvMatrix' },
  { key: 'notes', labelKey: 'rvNotes' },
];

function WorkspacePanel(props) {
  const { t } = props;
  const [view, setView] = kbrUseState('library');
  // 选区提到这一层：从检索切到清单再切回来，勾过的论文还在。
  const [picked, setPicked] = kbrUseState([]);
  // 切走再切回来不重挂：清单要保住滚动位置（否则每次都重拉全库数百篇），
  // 检索也要保住上一次的命中（否则「刚才那条在哪」就得重搜）。
  const [mounted, setMounted] = kbrUseState({});
  const toggle = kbrUseCallback((id) => {
    if (!id) return;
    setPicked((prev) => (prev.indexOf(id) === -1 ? prev.concat([id]) : prev.filter((item) => item !== id)));
  }, []);

  const pick = kbrUseCallback((next) => {
    setView(next);
    if (next !== 'library') setMounted((prev) => (prev[next] ? prev : { ...prev, [next]: true }));
  }, []);

  const pane = (key, node) => h('div', {
    key,
    className: 'kbr-ws-view',
    hidden: view !== key,
  }, node);

  return h('div', { className: 'kbr-root kbr-ws' },
    h('div', { className: 'kbr-ws-head', role: 'tablist' },
      WS_VIEWS.map((item) => h('button', {
        key: item.key,
        type: 'button',
        role: 'tab',
        'aria-selected': view === item.key,
        className: 'kbr-ws-tab' + (view === item.key ? ' on' : ''),
        onClick: () => pick(item.key),
      }, t(item.labelKey)))),
    h('div', { className: 'kbr-ws-body' },
      pane('library', h(LibraryPanel, props)),
      WS_VIEWS.filter((item) => item.key !== 'library').map((item) => (
        mounted[item.key] || view === item.key
          ? pane(item.key, h(ReviewPanel, {
            ...props,
            panel: item.key,
            onPanel: pick,
            hideHead: true,
            picked,
            onToggle: toggle,
          }))
          : null))));
}

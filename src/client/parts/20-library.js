// ===========================================================================
// 20-library — 「论文清单」右侧栏 tab。
// 结构：搜索 → 筛选标签（带计数）→ 今日一篇 → 按年份分组的清单。
// 交互：点行打开阅读器；行尾图标切换已读；回车/空格同样打开。
// ===========================================================================

// 侧栏只有这一个入口，标题就叫「文献阅读」：清单只是它里面的第一屏。
function WorkspaceTitle({ t }) {
  return h('span', null, t('workspace'));
}

function LibraryToolbar({ t, value, onChange }) {
  return h('div', { className: 'kbr-search' },
    h(Icon, { name: 'search', size: 13 }),
    h('input', {
      className: 'kbr-input',
      type: 'text',
      value: value,
      placeholder: t('search'),
      spellCheck: false,
      'aria-label': t('search'),
      onChange: (event) => onChange(event.target.value),
      onKeyDown: (event) => { if (event.key === 'Escape') onChange(''); },
    }),
    value
      ? h(KbrIconButton, { icon: 'close', label: t('clearSearch'), onClick: () => onChange('') })
      : null);
}

/** 筛选标签自带计数，省掉与它重复的一整行统计文案。 */
function LibraryFilters({ t, filter, counts, onFilter }) {
  const items = [
    { key: 'all', label: t('filterAll'), count: counts.all },
    { key: 'reading', label: t('filterReading'), count: counts.reading },
    { key: 'unread', label: t('filterUnread'), count: counts.unread },
    { key: 'pdf', label: t('filterPdf'), count: counts.pdf },
    { key: 'starred', label: t('filterStarred'), count: counts.starred },
  ];
  return h('div', { className: 'kbr-filters' },
    items.map((item) => h('button', {
      key: item.key,
      type: 'button',
      className: `kbr-filter${filter === item.key ? ' on' : ''}`,
      'aria-pressed': filter === item.key,
      onClick: () => onFilter(item.key),
    },
      h('span', null, item.label),
      h('span', { className: 'kbr-filter-n' }, String(item.count)))));
}

/** 今日推荐：整块可点，右上角一个小按钮换一篇。不占按钮行，省出 30px。 */
function TodayCard({ t, paper, onOpen, onShuffle }) {
  if (!paper) return null;
  const meta = [paper.year || '', authorsText(paper.authors, 2), paper.journal || paper.type || '']
    .filter(Boolean);
  // 今日推荐也可能已经读到一半：点开就续读，和第 1 页重头翻的体感差别很大。
  const resume = !paper.read && Number(paper.progressPage) >= 2 ? Number(paper.progressPage) : 1;
  const open = () => onOpen(paper.id, resume, paper.title);
  return h('div', {
    className: 'kbr-today',
    role: 'button',
    tabIndex: 0,
    title: paper.title,
    onClick: open,
    onKeyDown: (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        open();
      }
    },
  },
    h('div', { className: 'kbr-today-top' },
      h('span', { className: 'kbr-today-kicker' },
        h(Icon, { name: 'sparkles', size: 12 }),
        h('span', null, t('todayPick'))),
      h(KbrIconButton, {
        icon: 'refresh',
        label: t('shuffle'),
        onClick: (event) => { event.stopPropagation(); onShuffle(); },
      })),
    h('div', { className: 'kbr-today-title' }, paper.title),
    meta.length ? h('div', { className: 'kbr-today-meta' },
      meta.map((item, index) => h('span', { key: index }, index ? ` · ${item}` : item))) : null,
    h('span', { className: 'kbr-today-go', 'aria-hidden': 'true' }, h(Icon, { name: 'arrowRight', size: 13 })));
}

/** 清单里只有 textPages / figureCount，够算出「读到第几页 / 共几页」。 */
function paperPageCount(paper) {
  return Math.max(Number(paper?.textPages) || 0, Number(paper?.figureCount) || 0);
}

function LibraryRow({ t, paper, onOpen, onToggleRead, onToggleStar, starred }) {
  const meta = [];
  if (paper.year) meta.push(String(paper.year));
  const names = authorsText(paper.authors, 2);
  if (names) meta.push(names);
  const kind = paper.journal || paper.type || '';
  if (kind) meta.push(kind);
  const tags = Array.isArray(paper.tags) ? paper.tags.slice(0, 3) : [];
  // 读到第 2 页以上才算「读过一点」，第 1 页不值得标；
  // 已经标了已读的篇目不再显示进度——否则「已读 + 读到 5/12」自相矛盾。
  const readTo = !paper.read && Number(paper.progressPage) >= 2 ? Number(paper.progressPage) : 0;
  const total = paperPageCount(paper);
  const progressText = readTo
    ? `${t('readingAt')}${readTo}${total ? `${t('readingOf')}${total}` : ''}`
    : '';
  // 点行就回到上次那一页，不用再进阅读器翻一遍。
  const open = () => onOpen(paper.id, readTo || 1, paper.title);

  return h('div', {
    className: `kbr-row${paper.read ? ' done' : ' unread'}${readTo ? ' reading' : ''}${starred ? ' starred' : ''}`,
    role: 'button',
    tabIndex: 0,
    title: readTo ? `${paper.title}\n${t('resumedHint')}` : paper.title,
    onClick: open,
    onKeyDown: (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        open();
      }
    },
  },
    h('span', { className: 'kbr-row-gutter' }),
    h('div', { className: 'kbr-row-main' },
      h('div', { className: 'kbr-row-title' }, paper.title),
      // 作者/期刊这段是唯一可伸缩的部分：窄侧栏时它先被省略，
      // PDF 与图数始终留着——它们最能帮人快速判断要不要点开。
      h('div', { className: 'kbr-row-meta' },
        h('span', { className: 'kbr-row-meta-text' },
          meta.map((item, index) => h('span', { key: `m${index}` }, index ? ` · ${item}` : item))),
        paper.hasPdf ? h('span', { className: 'kbr-badge-pdf' }, 'PDF') : null,
        readTo ? h('span', { className: 'kbr-badge-read' }, progressText) : null,
        paper.figureCount
          ? h('span', { className: 'kbr-meta-dim' }, `${paper.figureCount}${t('figureUnit')}`)
          : null),
      tags.length ? h('div', { className: 'kbr-row-tags' },
        tags.map((tag) => h('span', { className: 'kbr-tag', key: tag }, tag))) : null),
    h('button', {
      type: 'button',
      className: `kbr-starbtn${starred ? ' on' : ''}`,
      title: starred ? t('unstar') : t('star'),
      'aria-label': starred ? t('unstar') : t('star'),
      'aria-pressed': Boolean(starred),
      onClick: (event) => { event.stopPropagation(); onToggleStar(paper); },
    }, h(Icon, { name: 'star', size: 13, className: starred ? 'filled' : '' })),
    h('button', {
      type: 'button',
      className: `kbr-readbtn${paper.read ? ' done' : ''}`,
      title: paper.read ? t('unmarkRead') : t('markRead'),
      'aria-label': paper.read ? t('unmarkRead') : t('markRead'),
      onClick: (event) => { event.stopPropagation(); onToggleRead(paper); },
    }, h(Icon, { name: paper.read ? 'check' : 'book', size: 13 })));
}

/** 按年份倒序分组；无年份的归到「—」组。 */
function groupByYear(papers) {
  const groups = new Map();
  papers.forEach((paper) => {
    const key = paper.year ? String(paper.year) : '—';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(paper);
  });
  return Array.from(groups.entries())
    .sort((a, b) => {
      const na = Number(a[0]);
      const nb = Number(b[0]);
      if (Number.isFinite(na) && Number.isFinite(nb)) return nb - na;
      if (Number.isFinite(na)) return -1;
      if (Number.isFinite(nb)) return 1;
      return a[0].localeCompare(b[0]);
    });
}

function LibraryPanel({ t, loadPapers, openPaper, setRead, getProgress, listShelf, toggleShelf }) {
  const [papers, setPapers] = kbrUseState(null);
  const [query, setQuery] = kbrUseState('');
  const [filter, setFilter] = kbrUseState('all');
  const [salt, setSalt] = kbrUseState(0);
  const [limit, setLimit] = kbrUseState(PAGE_ROWS);
  const [loading, setLoading] = kbrUseState(true);
  const [error, setError] = kbrUseState('');
  const [toast, setToast] = kbrUseState('');
  // 核心参考架：写综述时先圈出「必须引的那几篇」。
  const [shelf, setShelf] = kbrUseState([]);
  const toastTimer = kbrUseRef(null);

  const notify = kbrUseCallback((message) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 1800);
  }, []);

  kbrUseEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);

  // 阅读进度可能来自两处：/papers 里的 progressPage（新版 Host），
  // 或 /state 的 progress 映射（老版 Host）。后者兜底，免得换后端时清单突然没进度。
  const withProgress = (rows, map) => {
    if (!isRecord(map)) return rows;
    return rows.map((paper) => (
      Number(paper.progressPage) >= 2
        ? paper
        : { ...paper, progressPage: Number(map?.[paper.id]?.page) || 0 }
    ));
  };

  const refresh = kbrUseCallback(() => {
    setLoading(true);
    setError('');
    return Promise.resolve()
      .then(() => Promise.all([
        loadPapers(),
        typeof getProgress === 'function'
          ? Promise.resolve().then(() => getProgress()).catch(() => null)
          : Promise.resolve(null),
        typeof listShelf === 'function'
          ? Promise.resolve().then(() => listShelf()).catch(() => null)
          : Promise.resolve(null),
      ]))
      .then(([data, map, shelfData]) => {
        setPapers(withProgress(Array.isArray(data) ? data : [], map));
        setShelf(Array.isArray(shelfData?.shelf) ? shelfData.shelf : []);
      })
      .catch((err) => { setError(err.message || t('loadError')); setPapers((prev) => prev || []); })
      .finally(() => setLoading(false));
  }, [loadPapers, getProgress, listShelf, t]);

  kbrUseEffect(() => { refresh(); }, [refresh]);

  const all = papers || [];
  // 星标集合：清单里点一下星就进来，「核心」筛选与星标按钮共用它。
  const starredIds = kbrUseMemo(() => new Set(shelf.map((item) => item.paperId)), [shelf]);

  const counts = kbrUseMemo(() => ({
    all: all.length,
    reading: all.filter((paper) => Number(paper.progressPage) >= 2 && !paper.read).length,
    unread: all.filter((paper) => !paper.read).length,
    pdf: all.filter((paper) => paper.hasPdf).length,
    starred: all.filter((paper) => starredIds.has(paper.id)).length,
  }), [all, starredIds]);

  const needle = query.trim().toLowerCase();
  const filtered = kbrUseMemo(() => {
    let rows = all;
    if (filter === 'reading') rows = rows.filter((paper) => Number(paper.progressPage) >= 2 && !paper.read);
    else if (filter === 'unread') rows = rows.filter((paper) => !paper.read);
    else if (filter === 'pdf') rows = rows.filter((paper) => paper.hasPdf);
    else if (filter === 'starred') rows = rows.filter((paper) => starredIds.has(paper.id));
    if (needle) {
      rows = rows.filter((paper) => {
        const haystack = [
          paper.title, paper.id, authorsText(paper.authors, 6),
          (paper.tags || []).join(' '), (paper.topic || []).join?.(' ') || paper.topic,
          paper.journal, paper.year,
        ].filter(Boolean).join(' ').toLowerCase();
        return haystack.includes(needle);
      });
    }
    return rows;
  }, [all, filter, needle]);

  // 600+ 篇的库里一次铺满会卡；分批渲染，「显示更多」继续往下加。
  kbrUseEffect(() => { setLimit(PAGE_ROWS); }, [needle, filter]);
  const visible = filtered.slice(0, limit);
  const groups = kbrUseMemo(() => groupByYear(visible), [visible]);
  const pick = kbrUseMemo(() => todayPick(all, salt), [all, salt]);

  const toggleRead = (paper) => {
    const next = !paper.read;
    setRead(paper.id, next)
      .then(() => {
        setPapers((prev) => (prev || []).map((item) => (item.id === paper.id ? { ...item, read: next } : item)));
        notify(next ? t('readToast') : t('unreadToast'));
      })
      .catch((err) => setError(err.message || t('loadError')));
  };

  const toggleStar = (paper) => {
    if (typeof toggleShelf !== 'function') return;
    const next = !starredIds.has(paper.id);
    toggleShelf(paper.id, next)
      .then(() => {
        setShelf((prev) => (next
          ? [{ paperId: paper.id, label: '', addedAt: Date.now() }, ...prev.filter((item) => item.paperId !== paper.id)]
          : prev.filter((item) => item.paperId !== paper.id)));
        notify(next ? t('starToast') : t('unstarToast'));
      })
      .catch((err) => setError(err.message || t('loadError')));
  };

  const showToday = !needle && filter === 'all' && pick && !loading;
  const searching = Boolean(needle);

  return h('div', { className: 'kbr-root' },
    h('div', { className: 'kbr-lib-head' },
      h(LibraryToolbar, { t, value: query, onChange: setQuery }),
      h(LibraryFilters, { t, filter, counts, onFilter: setFilter })),
    showToday ? h(TodayCard, {
      t, paper: pick, onOpen: openPaper, onShuffle: () => setSalt((value) => value + 1),
    }) : null,
    error
      ? h('div', { className: 'kbr-errorbar' },
        h(KbrError, null, error),
        h(KbrButton, { size: 'sm', icon: 'refresh', onClick: refresh }, t('retry')))
      : null,
    loading && all.length === 0
      ? h('div', { className: 'kbr-scroll' }, h(KbrSkeleton, { rows: 7 }))
      : h('div', { className: 'kbr-scroll' },
        visible.length === 0
          ? h(KbrEmpty, {
            icon: searching || filter !== 'all' ? 'search' : 'book',
            title: searching ? t('noPapers') : t('emptyTitle'),
            hint: searching ? t('noMatchHint') : t('emptyHint'),
          })
          : groups.map(([year, rows]) => h('div', { key: year, className: 'kbr-group-wrap' },
            h('div', { className: 'kbr-group' }, h('span', null, year), h('span', { className: 'kbr-group-n' }, String(rows.length))),
            rows.map((paper) => h(LibraryRow, {
              key: paper.id, t, paper, onOpen: openPaper, onToggleRead: toggleRead,
              onToggleStar: toggleStar, starred: starredIds.has(paper.id),
            })))),
        filtered.length > visible.length
          ? h('div', { className: 'kbr-more' },
            h('span', null, `${t('shownOf')}${visible.length} / ${filtered.length}`),
            h(KbrButton, { size: 'sm', icon: 'chevronDown', onClick: () => setLimit((value) => value + PAGE_ROWS) },
              t('showMore')))
          : null),
    toast ? h('div', { className: 'kbr-toast' }, h(Icon, { name: 'check', size: 12 }), h('span', null, toast)) : null);
}

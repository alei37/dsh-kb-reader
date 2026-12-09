// ===========================================================================
// 37-outline — 目录（TOC）。
//
// Zotero 读长文靠的是左边一直挂着一份目录：知道自己在第几节，也知道还剩多少。
// 侧栏只有 400px，塞不下常驻的目录列，所以做成压在页面上的浮层——
// 想看的时候点一下，跳完就收起。
// ===========================================================================

/** 浮在页面上的目录。点标题跳到那一页，然后自己收起（跳完还想看目录是少数）。 */
function OutlinePanel({ t, open, items, page, busy, onPick, onClose }) {
  const [query, setQuery] = kbrUseState('');
  if (!open) return null;
  const rows = Array.isArray(items) ? items : [];
  // 当前页最靠下的那条标题 = 你正在读的那一节。
  let current = -1;
  for (let index = 0; index < rows.length; index += 1) {
    if (Number(rows[index].page) <= Number(page)) current = index;
    else break;
  }
  const needle = query.trim().toLowerCase();
  const visible = needle
    ? rows.map((item, index) => ({ item, index })).filter(({ item }) => String(item?.title || '').toLowerCase().includes(needle))
    : rows.map((item, index) => ({ item, index }));
  return h('div', { className: 'kbr-toc', role: 'dialog', 'aria-label': t('toc') },
    h('div', { className: 'kbr-toc-head' },
      h(Icon, { name: 'toc', size: 13 }),
      h('span', { className: 'kbr-toc-title' }, t('toc')),
      h('span', { className: 'kbr-toc-count' }, needle ? visible.length + '/' + rows.length : String(rows.length)),
      h(KbrIconButton, { icon: 'close', label: t('close'), onClick: onClose })),
    h('div', { className: 'kbr-toc-filterwrap' },
      h(Icon, { name: 'search', size: 12 }),
      h('input', {
        className: 'kbr-toc-filter',
        value: query,
        placeholder: t('tocFilter'),
        'aria-label': t('tocFilter'),
        onChange: (event) => setQuery(event.target.value),
        onKeyDown: (event) => {
          if (event.key === 'Escape') { event.preventDefault(); if (query) setQuery(''); else onClose(); }
        },
      })),
    h('div', { className: 'kbr-toc-body' },
      busy
        ? h(KbrSkeleton, { rows: 6 })
        : (rows.length === 0
          ? h('div', { className: 'kbr-empty' },
            h('div', { className: 'kbr-empty-title' }, t('tocEmptyTitle')),
            h('div', { className: 'kbr-empty-hint' }, t('tocEmptyHint')))
          : (visible.length === 0
            ? h('div', { className: 'kbr-empty' },
              h('div', { className: 'kbr-empty-title' }, t('tocFilterEmpty')))
            : visible.map(({ item, index }) => h('button', {
              key: index,
              type: 'button',
              className: 'kbr-toc-row' + (index === current ? ' on' : ''),
              'data-level': String(Math.min(3, Math.max(1, Number(item.level) || 1))),
              onClick: () => onPick(item),
              title: item.title,
            },
              h('span', { className: 'kbr-toc-text' }, item.title),
              h('span', { className: 'kbr-toc-page' }, String(item.page))))))));
}

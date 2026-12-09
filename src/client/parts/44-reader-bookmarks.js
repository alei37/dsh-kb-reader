// ===========================================================================
// 44-reader-bookmarks — 命名书签 + 最近位置。
//
// 开源阅读器的共同点不是“功能多”，而是“读长文不迷路”：Sioyek/Okular/
// SumatraPDF 都有书签或最近位置；PDF.js 有 history。v2 只有页码和目录，
// 跳到图/参考文献/第二节之后没有低成本回退点。这里把“位置”做成可命名的
// 书签（localStorage，按 paper 隔离）与本次会话的最近跳转，放在一个浮层里，
// 不额外占常驻侧栏。
// ===========================================================================

const BOOKMARKS_PREFIX = 'dsh-lectero:bookmarks:';
const LEGACY_BOOKMARKS_PREFIX = 'dsh-kb-reader:bookmarks:';
const BOOKMARK_MAX = 40;
const BOOKMARK_LABEL_MAX = 80;
const RECENT_MAX = 6;

function readBookmarks(id) {
  if (!id) return [];
  try {
    // 新 key 优先；升级用户的旧书签从 dsh-kb-reader:bookmarks:* 回退并迁移。
    let raw = window.localStorage?.getItem(BOOKMARKS_PREFIX + id);
    if (raw == null) {
      raw = window.localStorage?.getItem(LEGACY_BOOKMARKS_PREFIX + id);
      if (raw != null) {
        try { window.localStorage?.setItem(BOOKMARKS_PREFIX + id, raw); } catch { /* ignore */ }
      }
    }
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    const seen = new Set();
    return parsed
      .map((item) => ({
        page: Math.max(1, Number(item?.page) || 1),
        label: String(item?.label || '').trim().slice(0, BOOKMARK_LABEL_MAX),
        createdAt: Number(item?.createdAt) || Date.now(),
      }))
      .filter((item) => {
        if (!item.page || seen.has(item.page)) return false;
        seen.add(item.page);
        return true;
      })
      .sort((a, b) => (a.page - b.page) || (a.createdAt - b.createdAt))
      .slice(0, BOOKMARK_MAX);
  } catch { return []; }
}

function writeBookmarks(id, rows) {
  if (!id) return;
  try {
    window.localStorage?.setItem(BOOKMARKS_PREFIX + id, JSON.stringify(rows || []));
  } catch { /* 隐私模式/配额满：书签只在本次会话有效 */ }
}

function BookmarkPanel({ t, page, pageCount, pageLabels, bookmarks, recent, onAdd, onJump, onRemove, onClose }) {
  const [label, setLabel] = kbrUseState('');
  const total = Array.isArray(bookmarks) ? bookmarks.length : 0;
  const recentRows = Array.isArray(recent) ? recent : [];
  const labelFor = (target) => pageLabelAt(pageLabels, target);
  const submit = (event) => {
    event.preventDefault();
    onAdd(label);
    setLabel('');
  };
  return h('div', { className: 'kbr-toc kbr-bookmarks', role: 'dialog', 'aria-label': t('bookmarks') },
    h('div', { className: 'kbr-toc-head' },
      h(Icon, { name: 'bookmark', size: 13 }),
      h('span', { className: 'kbr-toc-title' }, t('bookmarks')),
      h('span', { className: 'kbr-toc-count' }, String(total)),
      h(KbrIconButton, { icon: 'close', label: t('close'), onClick: onClose })),
    h('form', { className: 'kbr-bm-add', onSubmit: submit },
      h('input', {
        className: 'kbr-bm-input',
        value: label,
        maxLength: BOOKMARK_LABEL_MAX,
        placeholder: t('bookmarkPlaceholder') + ' p' + page,
        'aria-label': t('bookmarkPlaceholder'),
        onChange: (event) => setLabel(event.target.value),
        onKeyDown: (event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          if (label) setLabel('');
          else onClose();
        },
      }),
      h('button', {
        type: 'submit',
        className: 'kbr-bm-addbtn',
        title: t('bookmarkAdd'),
        'aria-label': t('bookmarkAdd'),
        disabled: !pageCount,
      }, h(Icon, { name: 'plus', size: 13 }))),
    h('div', { className: 'kbr-toc-body' },
      total === 0
        ? h('div', { className: 'kbr-bm-empty' }, t('bookmarkEmpty'))
        : h('div', { className: 'kbr-bm-group' },
          h('div', { className: 'kbr-bm-group-title' }, t('bookmarkSaved')),
          bookmarks.map((item) => h('div', { className: 'kbr-bm-row', key: 'b' + item.page },
            h('button', {
              type: 'button',
              className: 'kbr-bm-main',
              title: t('pageJump'),
              onClick: () => onJump(item.page),
            },
              h('span', { className: 'kbr-bm-page', title: 'p' + item.page }, labelFor(item.page)),
              h('span', { className: 'kbr-bm-label' }, item.label || ('p' + item.page))),
            h(KbrIconButton, {
              icon: 'trash',
              label: t('bookmarkDelete'),
              onClick: () => onRemove(item.page),
            })))),
      recentRows.length > 0
        ? h('div', { className: 'kbr-bm-group' },
          h('div', { className: 'kbr-bm-group-title' }, t('bookmarkRecent')),
          recentRows.map((item) => h('button', {
            type: 'button',
            className: 'kbr-bm-main kbr-bm-recent',
            key: 'r' + item.page,
            title: t('pageJump'),
            onClick: () => onJump(item.page),
          },
            h('span', { className: 'kbr-bm-page', title: 'p' + item.page }, labelFor(item.page)),
            h('span', { className: 'kbr-bm-label' }, t('bookmarkRecentAt') + ' ' + item.page))))
        : null));
}
// ===========================================================================
// 38-annot — 标注（高亮）与「标注 + 笔记」列表。
//
// Zotero 读论文最站得住的一点不是它画得好看，而是：划一句 → 选个颜色 →
// 那句话永远留在页上，底部还有一份按页排好的清单。半年后打开这篇，看到的是
// 「我标过哪几句」，而不是一张白纸。
//
// 所以这里只做三件事：页面上把标注画出来、浮条上给颜色、底部列出来可跳可改可删。
// 全部存插件自己的 state.json，不碰库文件。
// ===========================================================================

// 五个颜色就够了：再多用户要在选颜色上花时间，而颜色本身不携带语义。
const HL_COLORS = [
  { key: 'yellow', labelKey: 'hlYellow', fill: 'rgba(250, 204, 21, .40)', ink: '#a16207' },
  { key: 'red', labelKey: 'hlRed', fill: 'rgba(248, 113, 113, .38)', ink: '#b91c1c' },
  { key: 'green', labelKey: 'hlGreen', fill: 'rgba(74, 222, 128, .38)', ink: '#15803d' },
  { key: 'blue', labelKey: 'hlBlue', fill: 'rgba(96, 165, 250, .38)', ink: '#1d4ed8' },
  { key: 'purple', labelKey: 'hlPurple', fill: 'rgba(192, 132, 252, .38)', ink: '#7e22ce' },
];

function hlColor(key) {
  return HL_COLORS.find((item) => item.key === key) || HL_COLORS[0];
}


/**
 * 页面上的标注层。bbox 是 72dpi 坐标，和词框用同一套换算。
 * 高亮块本身可点：Zotero 里改色/删标注都是点那块高亮，而不是去列表里翻。
 */
function HighlightLayer({ items, k, onPick, activeId }) {
  if (!Array.isArray(items) || items.length === 0) return null;
  return h('div', { className: 'kbr-hls' },
    items.map((item) => (item.bbox
      && Number.isFinite(Number(item.bbox.xMin))
      && Number.isFinite(Number(item.bbox.xMax))
      && Number.isFinite(Number(item.bbox.yMin))
      && Number.isFinite(Number(item.bbox.yMax))
      ? h('span', {
        key: item.id,
        className: 'kbr-hl' + (onPick ? ' clickable' : '') + (activeId === item.id ? ' on' : ''),
        'data-color': item.color || 'yellow',
        onClick: onPick ? (event) => { event.stopPropagation(); onPick(item, event); } : undefined,
        title: item.note || item.quote || '',
        style: {
          left: item.bbox.xMin * k + 'px',
          top: item.bbox.yMin * k + 'px',
          width: Math.max(2, (item.bbox.xMax - item.bbox.xMin) * k) + 'px',
          height: Math.max(2, (item.bbox.yMax - item.bbox.yMin) * k) + 'px',
        },
      })
      : null)));
}

/**
 * 浮条上方的颜色行：点一下就直接把选区标成那个颜色，不再先问「要不要标注」。
 * 位置跟着划词浮条走（同一套侧栏内夹边逻辑），否则窄侧栏里会飘出去。
 */
function BubbleColors({ t, anchor, busy, onPick, mode, onMode }) {
  if (!anchor) return null;
  const width = 5 * 22 + 14 + (onMode ? 78 : 0);
  const paneLeft = Number.isFinite(anchor.paneLeft) ? anchor.paneLeft : 0;
  const paneWidth = Number.isFinite(anchor.paneWidth) && anchor.paneWidth > 0
    ? anchor.paneWidth
    : (typeof window === 'undefined' ? 400 : window.innerWidth);
  const left = Math.max(paneLeft + 6, Math.min(anchor.left, paneLeft + paneWidth - width - 6));
  const below = anchor.top < 116;
  const top = below ? anchor.bottom + 8 : Math.max(8, anchor.top - 78);
  return h('div', {
    className: 'kbr-bubble-colors',
    style: { left, top },
    role: 'group',
    'aria-label': t('hlColor'),
    onMouseDown: (event) => event.preventDefault(),
  },
    onMode
      ? h('span', { className: 'kbr-markmodes' },
        [['highlight', 'markHighlight', 'highlight'], ['underline', 'markUnderline', 'underline'], ['strikeout', 'markStrikeout', 'strike']].map(([key, labelKey, icon]) => h('button', {
          key,
          type: 'button',
          className: 'kbr-markmode' + ((mode || 'highlight') === key ? ' on' : ''),
          title: t(labelKey),
          'aria-label': t(labelKey),
          'aria-pressed': (mode || 'highlight') === key,
          disabled: busy,
          onClick: () => onMode(key),
        }, h(Icon, { name: icon, size: 12 }))))
      : null,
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
    }, h('span', { className: 'kbr-swatch-dot' }))));
}

/**
 * 底部的「标注与笔记」列表。两样东西放一起是因为读论文时它们在同一个动作流里：
 * 先划一句留下高亮，值得说的再补一句自己的话。分两个抽屉反而要来回切。
 */
function AnnotationsDrawer({ t, open, onToggle, annotations, notes, onJump, onRemove, onRecolor, onComment, onRemoveNote, onCopyCitation, onExportAll, onExportMd, focusId, onFocusHandled, busy, filters, totalCount }) {
  const total = Number.isFinite(Number(totalCount)) ? Number(totalCount) : annotations.length + notes.length;
  const rows = [
    ...annotations.map((item) => ({ kind: 'hl', page: item.page, at: item.at || 0, item })),
    ...notes.map((item) => ({ kind: 'note', page: item.page, at: item.at || 0, item })),
  ].sort((a, b) => (a.page - b.page) || (a.at - b.at));
  if (!open && rows.length === 0) return null;

  return h('div', { className: 'kbr-drawer kbr-annot-drawer' },
    h('button', { type: 'button', className: 'kbr-drawer-head', onClick: onToggle, 'aria-expanded': open },
      h(Icon, { name: 'highlight', size: 13 }),
      h('span', { className: 'kbr-drawer-name' }, t('hlDrawer')),
      total > 0 ? h('span', { className: 'kbr-drawer-count' }, '(' + total + ')') : null,
      // 写综述时真正要拿走的是一整篇的标注清单，一条条复制太慢。
      rows.length > 0 && onExportAll
        ? h('span', {
          className: 'kbr-annot-export',
          role: 'button',
          tabIndex: 0,
          title: t('hlExportAll'),
          'aria-label': t('hlExportAll'),
          onClick: (event) => { if (event && event.stopPropagation) event.stopPropagation(); onExportAll(); },
          onKeyDown: (event) => {
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onExportAll(); }
          },
        }, h(Icon, { name: 'copy', size: 12 }))
        : null,
      // 导出 Markdown：复制只能粘一段，存成文件才能整篇贴进综述草稿。
      rows.length > 0 && onExportMd
        ? h('span', {
          className: 'kbr-annot-export',
          role: 'button',
          tabIndex: 0,
          title: t('hlExportMd'),
          'aria-label': t('hlExportMd'),
          onClick: (event) => { if (event && event.stopPropagation) event.stopPropagation(); onExportMd(); },
          onKeyDown: (event) => {
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onExportMd(); }
          },
        }, h(Icon, { name: 'download', size: 12 }))
        : null,
      h('span', { style: { flex: 1 } }),
      h(Icon, { name: 'chevronDown', size: 13, className: 'kbr-caret' + (open ? ' up' : '') })),
    open
      ? h('div', { className: 'kbr-drawer-body' },
        filters || null,
        rows.length === 0
          ? h(KbrEmpty, { icon: 'highlight', title: t('hlEmptyTitle'), hint: t('hlEmptyHint') })
          : rows.map((row) => (row.kind === 'hl'
            ? h(AnnotationRow, {
              key: row.item.id, t, item: row.item, busy,
              onJump, onRemove, onRecolor, onComment, onCopyCitation,
              autoEdit: focusId === row.item.id,
              onEditHandled: onFocusHandled,
            })
            : h(NoteRow, { key: row.item.id, t, item: row.item, onJump, onRemove: onRemoveNote }))))
      : null);
}

function AnnotationRow({ t, item, busy, onJump, onRemove, onRecolor, onComment, onCopyCitation, autoEdit, onEditHandled }) {
  const [editing, setEditing] = kbrUseState(false);
  const [draft, setDraft] = kbrUseState(item.note || '');
  const color = hlColor(item.color);
  kbrUseEffect(() => { setDraft(item.note || ''); }, [item.note]);
  // 从页面上点进来的：这一行直接进编辑态，不用再点一次铅笔。
  kbrUseEffect(() => {
    if (!autoEdit) return;
    setEditing(true);
    if (typeof onEditHandled === 'function') onEditHandled();
  }, [autoEdit, onEditHandled]);
  const save = () => { onComment(item.id, draft); setEditing(false); };
  return h('div', { className: 'kbr-annot', 'data-color': item.color || 'yellow' },
    h('div', { className: 'kbr-annot-head' },
      h('button', {
        type: 'button', className: 'kbr-rv-notepage', title: t('pageJump'),
        onClick: () => onJump(item.page),
      }, 'p' + item.page),
      h('span', { className: 'kbr-annot-swatch', style: { background: color.fill, borderColor: color.ink } }),
      h('span', { className: 'kbr-annot-quote' }, truncate(item.quote, 60)),
      h('span', { style: { flex: 1 } }),
      h(KbrIconButton, { icon: 'quote', label: t('hlCopyCitation'), onClick: () => onCopyCitation(item) }),
      h(KbrIconButton, { icon: 'pencil', label: t('hlComment'), onClick: () => setEditing((v) => !v) }),
      h(KbrIconButton, { icon: 'trash', label: t('hlDelete'), disabled: busy, onClick: () => onRemove(item.id) })),
    editing
      ? h('div', { className: 'kbr-annot-edit' },
        h('textarea', {
          className: 'kbr-rv-noteinput',
          value: draft,
          placeholder: t('hlCommentPlaceholder'),
          onChange: (event) => setDraft(event.target.value),
          onKeyDown: (event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') save();
            if (event.key === 'Escape') setEditing(false);
          },
        }),
        h('div', { className: 'kbr-annot-foot' },
          h('div', { className: 'kbr-swatches' },
            HL_COLORS.map((option) => h('button', {
              key: option.key,
              type: 'button',
              className: 'kbr-swatch' + (option.key === (item.color || 'yellow') ? ' on' : ''),
              title: t(option.labelKey),
              'aria-label': t(option.labelKey),
              'data-color': option.key,
              style: { '--sw-fill': option.fill, '--sw-ink': option.ink },
              onClick: () => onRecolor(item.id, option.key),
            }, h('span', { className: 'kbr-swatch-dot' })))),
          h('span', { style: { flex: 1 } }),
          h(KbrButton, { size: 'sm', icon: 'check', disabled: busy, onClick: save }, t('hlSaveComment'))))
      : (item.note
        ? h('div', { className: 'kbr-annot-note' }, item.note)
        : null));
}

/** 笔记那一行复用标注的排版，只是没有颜色只有「自己的话」。 */
function NoteRow({ t, item, onJump, onRemove }) {
  return h('div', { className: 'kbr-annot kbr-annot-isnote' },
    h('div', { className: 'kbr-annot-head' },
      h('button', {
        type: 'button', className: 'kbr-rv-notepage', title: t('pageJump'),
        onClick: () => onJump(item.page),
      }, 'p' + item.page),
      h(Icon, { name: 'note', size: 12 }),
      h('span', { className: 'kbr-annot-quote' }, truncate(item.quote || item.text, 60)),
      h('span', { style: { flex: 1 } }),
      h(KbrIconButton, { icon: 'trash', label: t('delete'), onClick: () => onRemove(item.id) })),
    item.text ? h('div', { className: 'kbr-annot-note' }, item.text) : null);
}

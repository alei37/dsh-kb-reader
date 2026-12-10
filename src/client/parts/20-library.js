// ===========================================================================
// 20-library — 「文献库」右侧栏 tab 的清单视图。
//
// 结构（自上而下）：
//   搜索 → 分类导航（智能视图 / 文献库文件夹树 / 我的集合 / 标签云，可折叠）
//   → 今日一篇 → 排序/分组 → 按年份或目录分组的清单。
//
// 分类导航区的存在理由：笔记目录是文献库自己的结构（只读，不能改），
// 集合是用户私有的多对多归类（写 state.json），标签来自题录。三者叠在一起，
// 才是 Zotero 那种「按课题找文献」的体感；窄侧栏一列放不下，所以可折叠。
// ===========================================================================

// —— 纯函数：目录树 / 集合树 / 排序 / 分组 --------------------------------

/** 论文笔记所在目录（相对文献库），'' 表示没有笔记路径。 */
function paperNoteDir(paper) {
  const notePath = String(paper?.notePath || '').replace(/\\/g, '/');
  if (!notePath) return '';
  const index = notePath.lastIndexOf('/');
  return index <= 0 ? '' : notePath.slice(0, index);
}

/** 从 notePath 自动构建目录树：每个节点带「子树论文数」。 */
function buildFolderTree(papers) {
  const root = { name: '', path: '', count: 0, children: new Map() };
  for (const paper of papers || []) {
    const dir = paperNoteDir(paper);
    if (!dir) continue;
    const parts = dir.split('/').filter(Boolean);
    let node = root;
    let walked = '';
    root.count += 1;
    for (const part of parts) {
      walked = walked ? `${walked}/${part}` : part;
      if (!node.children.has(part)) {
        node.children.set(part, { name: part, path: walked, count: 0, children: new Map() });
      }
      node = node.children.get(part);
      node.count += 1;
    }
  }
  return root;
}

/** 扁平化目录树（按名字排序），供渲染时递归下标；返回 [{node,depth}]。 */
function flattenFolderTree(root) {
  const rows = [];
  const walk = (node, depth) => {
    const children = Array.from(node.children.values()).sort((a, b) => a.name.localeCompare(b.name, 'zh'));
    for (const child of children) {
      rows.push({ node: child, depth });
      walk(child, depth + 1);
    }
  };
  walk(root, 0);
  return rows;
}

/** 集合树：parentId -> children，同级按名字排。 */
function buildCollectionTree(collections) {
  const byParent = new Map();
  for (const item of collections || []) {
    const key = item.parentId || '';
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(item);
  }
  for (const rows of byParent.values()) rows.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  return byParent;
}

/** 篇目 -> 所属集合 id 列表（多对多映射反过来查）。 */
function mapPaperCollections(items) {
  const map = new Map();
  if (!items || typeof items !== 'object') return map;
  for (const [collectionId, paperIds] of Object.entries(items)) {
    if (!Array.isArray(paperIds)) continue;
    for (const paperId of paperIds) {
      if (!map.has(paperId)) map.set(paperId, []);
      map.get(paperId).push(collectionId);
    }
  }
  return map;
}

function paperFirstAuthor(paper) {
  const first = Array.isArray(paper?.authors) ? paper.authors[0] : '';
  return String(first || '').toLowerCase();
}

function comparePapers(sortBy) {
  return (a, b) => {
    if (sortBy === 'yearAsc') {
      return (Number(a.year) || 0) - (Number(b.year) || 0) || String(a.title || '').localeCompare(String(b.title || ''), 'zh');
    }
    if (sortBy === 'recent') {
      const aa = Number(a.progressAt) || 0;
      const bb = Number(b.progressAt) || 0;
      if (aa !== bb) return bb - aa;
      // 没有阅读时间的（从没打开过）按年份新→旧排在后面。
      return (Number(b.year) || 0) - (Number(a.year) || 0);
    }
    if (sortBy === 'title') {
      return String(a.title || '').localeCompare(String(b.title || ''), 'zh');
    }
    if (sortBy === 'author') {
      return paperFirstAuthor(a).localeCompare(paperFirstAuthor(b), 'zh') || (Number(b.year) || 0) - (Number(a.year) || 0);
    }
    return (Number(b.year) || 0) - (Number(a.year) || 0) || String(a.title || '').localeCompare(String(b.title || ''), 'zh');
  };
}

/** 分组：按年份（跟随排序方向）/ 按目录 / 不分组。 */
function groupRows(rows, mode, sortBy) {
  if (mode === 'none') return [{ key: 'all', label: '', rows }];
  if (mode === 'dir') {
    const map = new Map();
    for (const paper of rows) {
      const dir = paperNoteDir(paper) || '—';
      if (!map.has(dir)) map.set(dir, []);
      map.get(dir).push(paper);
    }
    return Array.from(map.entries())
      .sort((a, b) => a[0].localeCompare(b[0], 'zh'))
      .map(([dir, list]) => ({ key: dir, label: dir === '—' ? '' : dir, rows: list }));
  }
  const map = new Map();
  for (const paper of rows) {
    const key = paper.year ? String(paper.year) : '—';
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(paper);
  }
  const asc = sortBy === 'yearAsc';
  return Array.from(map.entries())
    .sort((a, b) => {
      const na = Number(a[0]);
      const nb = Number(b[0]);
      if (Number.isFinite(na) && Number.isFinite(nb)) return asc ? na - nb : nb - na;
      if (Number.isFinite(na)) return -1;
      if (Number.isFinite(nb)) return 1;
      return asc ? a[0].localeCompare(b[0], 'zh') : b[0].localeCompare(a[0], 'zh');
    })
    .map(([year, list]) => ({ key: year, label: year === '—' ? '' : year, rows: list }));
}

function groupModeLabelKey(mode) {
  if (mode === 'dir') return 'groupDir';
  if (mode === 'none') return 'groupNone';
  return 'groupYear';
}

function nextGroupMode(mode) {
  if (mode === 'year') return 'dir';
  if (mode === 'dir') return 'none';
  return 'year';
}

// —— 小组件 ----------------------------------------------------------------

function WorkspaceTitle({ t }) {
  // title slot 的注入依赖 DSH 版本；拿不到 t 时回退到默认文案而不是抛错。
  return h('span', null, typeof t === 'function' ? t('workspace') : '文献库');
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
      // 行里还有「换一篇」按钮；焦点在按钮上时 Enter/Space 归按钮，
      // 不能冒泡到行上把整篇打开。
      if (event.target !== event.currentTarget) return;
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

/** 导航里的一行（智能视图 / 集合 / 目录共用）。 */
function NavRow(props) {
  const {
    active, icon, twistOpen, onTwist, label, count, depth, onClick, children,
  } = props;
  return h('div', {
    className: `kbr-nav-row${active ? ' on' : ''}`,
    role: 'button',
    tabIndex: 0,
    title: typeof label === 'string' ? label : undefined,
    style: depth ? { paddingLeft: `${6 + depth * 11}px` } : undefined,
    onClick,
    onKeyDown: (event) => {
      if (event.target !== event.currentTarget) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        onClick(event);
      }
    },
  },
    children || null,
    twistOpen === undefined
      ? h('span', { className: 'kbr-nav-spacer' })
      : h('button', {
        type: 'button',
        className: `kbr-nav-twist${twistOpen ? ' open' : ''}`,
        'aria-label': 'toggle',
        onClick: (event) => { event.stopPropagation(); onTwist && onTwist(event); },
      }, h(Icon, { name: 'chevronRight', size: 11 })),
    icon ? h(Icon, { name: icon, size: 12 }) : null,
    h('span', { className: 'kbr-nav-label' }, label),
    count === undefined || count === null ? null : h('span', { className: 'kbr-nav-count' }, String(count)),
    props.actions || null);
}

function NavSection({ title, action, children, className }) {
  return h('div', { className: `kbr-nav-sec${className ? ` ${className}` : ''}` },
    h('div', { className: 'kbr-nav-sechead' },
      h('span', { className: 'kbr-nav-label' }, title),
      action || null),
    children);
}

/** 文献库文件夹树：纯自动生成，点一下按笔记目录过滤。 */
function FolderTree({ t, papers, selectedPath, closedFolders, onToggleFolder, onPickFolder }) {
  const tree = kbrUseMemo(() => buildFolderTree(papers), [papers]);
  const rows = kbrUseMemo(() => flattenFolderTree(tree), [tree]);
  if (rows.length === 0) {
    return h('div', { className: 'kbr-nav-empty' }, t('navNoFolderMatch'));
  }
  return h('div', null, rows.map(({ node, depth }) => {
    const hasChildren = node.children.size > 0;
    const open = !closedFolders.has(node.path);
    const visible = (() => {
      // 父级收起的节点不渲染：flatten 出来的是全量，用路径前缀判断祖先是否展开。
      let parent = node.path;
      while (parent.includes('/')) {
        parent = parent.slice(0, parent.lastIndexOf('/'));
        if (closedFolders.has(parent)) return false;
      }
      return true;
    })();
    if (!visible) return null;
    return h(NavRow, {
      key: node.path,
      depth,
      icon: 'folder',
      twistOpen: hasChildren ? open : undefined,
      onTwist: hasChildren ? () => onToggleFolder(node.path) : undefined,
      label: node.name,
      count: node.count,
      active: selectedPath === node.path,
      onClick: () => onPickFolder(node.path),
    });
  }));
}

/** 集合树：新建/重命名/删除都在这里就地完成，不弹另一个对话框。 */
function CollectionTree(props) {
  const {
    t, collections, items, selectedId, closedCollections, onToggleCollection, onPick,
    renaming, creating, confirmDelete, onStartRename, onRenameChange, onRenameCommit, onRenameCancel,
    onStartDelete, onDeleteConfirm, onDeleteCancel, onStartCreate, onCreateChange, onCreateCommit, onCreateCancel,
    onCreateChild, onToggleAssignNew,
  } = props;
  const byParent = kbrUseMemo(() => buildCollectionTree(collections), [collections]);
  const countFor = (id) => (Array.isArray(items?.[id]) ? items[id].length : 0);
  const renderNode = (node, depth) => {
    const kids = byParent.get(node.id) || [];
    const open = !closedCollections.has(node.id);
    const isRenaming = renaming && renaming.id === node.id;
    const isConfirming = confirmDelete === node.id;
    return h('div', { key: node.id },
      isRenaming
        ? h('div', { className: 'kbr-nav-inputrow', style: { paddingLeft: `${4 + depth * 11}px` } },
          h('input', {
            className: 'kbr-nav-input', type: 'text', value: renaming.value, autoFocus: true,
            'aria-label': t('collectionRename'),
            onChange: (event) => onRenameChange(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter') { event.preventDefault(); onRenameCommit(); }
              if (event.key === 'Escape') { event.preventDefault(); onRenameCancel(); }
            },
          }),
          h(KbrIconButton, { icon: 'check', label: t('save'), onClick: onRenameCommit }),
          h(KbrIconButton, { icon: 'close', label: t('close'), onClick: onRenameCancel }))
        : h(NavRow, {
          depth,
          icon: 'collection',
          twistOpen: kids.length > 0 ? open : undefined,
          onTwist: kids.length > 0 ? () => onToggleCollection(node.id) : undefined,
          label: node.name,
          count: countFor(node.id),
          active: selectedId === node.id,
          onClick: () => onPick(node.id),
          actions: h('span', { className: 'kbr-nav-actions' },
            isConfirming
              ? h('span', { className: 'kbr-nav-confirm' },
                h('button', {
                  type: 'button', className: 'kbr-nav-act danger', title: t('collectionDelete'), 'aria-label': t('collectionDelete'),
                  onClick: (event) => { event.stopPropagation(); onDeleteConfirm(node.id); },
                }, h(Icon, { name: 'check', size: 11 })),
                h('button', {
                  type: 'button', className: 'kbr-nav-act', title: t('close'), 'aria-label': t('close'),
                  onClick: (event) => { event.stopPropagation(); onDeleteCancel(); },
                }, h(Icon, { name: 'close', size: 11 })))
              : [
                h('button', {
                  key: 'add', type: 'button', className: 'kbr-nav-act', title: t('collectionNew'), 'aria-label': t('collectionNew'),
                  onClick: (event) => { event.stopPropagation(); onCreateChild(node.id); },
                }, h(Icon, { name: 'plus', size: 11 })),
                h('button', {
                  key: 'rename', type: 'button', className: 'kbr-nav-act', title: t('collectionRename'), 'aria-label': t('collectionRename'),
                  onClick: (event) => { event.stopPropagation(); onStartRename(node); },
                }, h(Icon, { name: 'pencil', size: 11 })),
                h('button', {
                  key: 'delete', type: 'button', className: 'kbr-nav-act danger', title: t('collectionDelete'), 'aria-label': t('collectionDelete'),
                  onClick: (event) => { event.stopPropagation(); onStartDelete(node.id); },
                }, h(Icon, { name: 'trash', size: 11 })),
              ]),
        }),
      !isRenaming && kids.length > 0 && open
        ? h('div', null, kids.map((kid) => renderNode(kid, depth + 1)))
        : null);
  };
  const roots = byParent.get('') || [];
  return h('div', null,
    roots.length === 0 && !creating
      ? h('div', { className: 'kbr-nav-empty' }, t('navCollectionsEmpty'))
      : null,
    roots.map((node) => renderNode(node, 0)),
    creating
      ? h('div', { className: 'kbr-nav-inputrow', style: { paddingLeft: '4px' } },
        h('input', {
          className: 'kbr-nav-input', type: 'text', value: creating.value, autoFocus: true,
          placeholder: t('collectionNamePlaceholder'), 'aria-label': t('collectionNamePlaceholder'),
          onChange: (event) => onCreateChange(event.target.value),
          onKeyDown: (event) => {
            if (event.key === 'Enter') { event.preventDefault(); onCreateCommit(); }
            if (event.key === 'Escape') { event.preventDefault(); onCreateCancel(); }
          },
        }),
        h(KbrIconButton, { icon: 'check', label: t('save'), onClick: onCreateCommit }),
        h(KbrIconButton, { icon: 'close', label: t('close'), onClick: onCreateCancel }))
      : null);
}

/** 标签云：常用标签 + 计数，多选是 AND（同时含这些标签才留下）。 */
function TagCloud({ t, tags, selected, onToggle, onClear }) {
  if (!tags.length) return h('div', { className: 'kbr-nav-empty' }, t('navNoTags'));
  return h('div', { className: 'kbr-nav-tags' },
    tags.map(({ tag, count }) => h('button', {
      key: tag,
      type: 'button',
      className: `kbr-tagbtn${selected.includes(tag) ? ' on' : ''}`,
      'aria-pressed': selected.includes(tag),
      title: tag,
      onClick: () => onToggle(tag),
    },
      h('span', null, tag),
      h('span', { className: 'kbr-tag-n' }, String(count)))),
    selected.length
      ? h('button', {
        type: 'button', className: 'kbr-tagbtn', title: t('tagFilterClear'),
        onClick: onClear,
      }, h(Icon, { name: 'close', size: 9 }), h('span', null, t('tagFilterClear')))
      : null);
}

/** 面包屑：窄侧栏收起导航后，靠它知道「现在看的是哪一类」。 */
function LibBreadcrumb(props) {
  const {
    t, nav, collections, tagFilter, count, onHome, onPickFolder, onPickCollection, onPickSmart,
  } = props;
  // 导航按钮本身已经说明这是「分类」区，面包屑只放当前路径，避免出现「分类 / 全部文献」的重复。
  const crumbs = [];
  if (nav.kind === 'smart') {
    const smart = LIB_SMART_VIEWS.find((item) => item.key === nav.key);
    crumbs.push({ key: nav.key, label: t(smart ? smart.labelKey : 'navAll'), current: true });
  } else if (nav.kind === 'folder') {
    const parts = String(nav.path || '').split('/').filter(Boolean);
    parts.forEach((part, index) => {
      const path = parts.slice(0, index + 1).join('/');
      crumbs.push({
        key: 'f' + index, label: part, current: index === parts.length - 1,
        onClick: () => onPickFolder(path),
      });
    });
  } else if (nav.kind === 'collection') {
    const byId = new Map(collections.map((item) => [item.id, item]));
    const chain = [];
    let cursor = byId.get(nav.id);
    const seen = new Set();
    while (cursor && !seen.has(cursor.id)) {
      seen.add(cursor.id);
      chain.unshift(cursor);
      cursor = cursor.parentId ? byId.get(cursor.parentId) : null;
    }
    chain.forEach((item, index) => {
      crumbs.push({
        key: item.id, label: item.name, current: index === chain.length - 1,
        onClick: () => onPickCollection(item.id),
      });
    });
  }
  if (tagFilter.length) {
    crumbs.push({ key: 'tags', label: `${t('crumbTags')}: ${tagFilter.join(' + ')}`, current: true });
  }
  return h('div', { className: 'kbr-crumb' },
    crumbs.map((crumb, index) => [
      index ? h('span', { key: `s${index}`, className: 'kbr-crumb-sep' }, '/') : null,
      h('span', {
        key: crumb.key,
        className: `kbr-crumb-item${crumb.current ? ' kbr-crumb-cur' : ''}`,
        title: crumb.label,
        onClick: crumb.onClick,
      }, crumb.label),
    ]),
    h('span', { className: 'kbr-crumb-n' }, `${count}${t('papersUnit')}`));
}

// —— 列表行 ---------------------------------------------------------------

/** 展开后的摘要预览：不打开 PDF 就能看摘要、作者、期刊与已关联集合。 */
function RowPreview({ t, paper, collectionNames, tagFilter, onToggleTag }) {
  const meta = [];
  if (paper.year) meta.push(String(paper.year));
  const names = authorsText(paper.authors, 8);
  if (names) meta.push(names);
  const kind = paper.journal || paper.type || '';
  if (kind) meta.push(kind);
  const summary = String(paper.summary || '').trim();
  const tags = Array.isArray(paper.tags) ? paper.tags : [];
  return h('div', { className: 'kbr-row-detail' },
    h('div', { className: 'kbr-detail-title' }, t('absTitle')),
    h('div', { className: 'kbr-detail-text' }, summary || t('noSummary')),
    meta.length ? h('div', { className: 'kbr-detail-meta' },
      meta.map((item, index) => h('span', { key: index }, item))) : null,
    collectionNames.length
      ? h('div', { className: 'kbr-detail-chips' },
        h('span', { className: 'kbr-detail-title' }, t('rowCollections')),
        collectionNames.map((name) => h('span', { key: name, className: 'kbr-detail-chip accent' }, name)))
      : h('div', { className: 'kbr-detail-meta' }, t('noCollection')),
    tags.length
      ? h('div', { className: 'kbr-detail-chips' },
        tags.map((tag) => h('button', {
          key: tag,
          type: 'button',
          className: `kbr-tag kbr-row-tagbtn${tagFilter.includes(tag) ? ' on' : ''}`,
          onClick: (event) => { event.stopPropagation(); onToggleTag(tag); },
        }, tag)))
      : null);
}

/** 行内「归类到集合」：勾选框直接增删，不必回主列表再操作。 */
function RowAssign(props) {
  const {
    t, paper, collections, items, collectionIds, onToggle, onCreate,
  } = props;
  const [newName, setNewName] = kbrUseState('');
  const checked = new Set(collectionIds || []);
  const countFor = (id) => (Array.isArray(items?.[id]) ? items[id].length : 0);
  const sorted = collections.slice().sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  return h('div', { className: 'kbr-row-detail' },
    h('div', { className: 'kbr-detail-title' }, t('assignTitle')),
    sorted.length
      ? h('div', { className: 'kbr-assignlist' },
        sorted.map((collection) => h('label', {
          key: collection.id,
          className: 'kbr-assignrow',
          onClick: (event) => event.stopPropagation(),
        },
          h('input', {
            type: 'checkbox',
            checked: checked.has(collection.id),
            onChange: () => onToggle(paper, collection.id),
          }),
          h('span', { className: 'kbr-nav-label' }, collection.name),
          h('span', { className: 'kbr-assign-count' }, String(countFor(collection.id))))))
      : h('div', { className: 'kbr-nav-empty' }, t('navCollectionsEmpty')),
    h('div', { className: 'kbr-assignnew', onClick: (event) => event.stopPropagation() },
      h('input', {
        className: 'kbr-input', type: 'text', value: newName,
        placeholder: t('collectionNamePlaceholder'),
        'aria-label': t('collectionNew'),
        onChange: (event) => setNewName(event.target.value),
        onKeyDown: (event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            const name = newName.trim();
            if (name) { onCreate(name); setNewName(''); }
          }
        },
      }),
      h(KbrIconButton, {
        icon: 'plus', label: t('collectionNew'),
        onClick: () => {
          const name = newName.trim();
          if (name) { onCreate(name); setNewName(''); }
        },
      })));
}

function LibraryRow(props) {
  const {
    t, paper, onOpen, onToggleRead, onToggleStar, starred, expanded, collecting, selected,
    onTogglePreview, onToggleCollect, onToggleTag, collections, collectionIds,
    onAssignToggle, onCreateCollection, tagFilter,
  } = props;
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
  const collectionNames = collections
    .filter((collection) => (collectionIds || []).includes(collection.id))
    .map((collection) => collection.name);

  return h('div', { className: `kbr-row-wrap${expanded || collecting ? ' open' : ''}` },
    h('div', {
      className: `kbr-row${paper.read ? ' done' : ' unread'}${readTo ? ' reading' : ''}${starred ? ' starred' : ''}${selected ? ' on' : ''}`,
      role: 'button',
      tabIndex: 0,
      title: readTo ? `${paper.title}\n${t('resumedHint')}` : paper.title,
      onClick: open,
      onKeyDown: (event) => {
        // 行内星标/已读/收集/预览都是 <button>：键盘激活它们时事件会冒泡，
        // 若这里再 preventDefault+open，按 Enter 会打开论文而不是按星标。
        if (event.target !== event.currentTarget) return;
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
          tags.map((tag) => h('button', {
            key: tag,
            type: 'button',
            className: `kbr-tag kbr-row-tagbtn${tagFilter.includes(tag) ? ' on' : ''}`,
            onClick: (event) => { event.stopPropagation(); onToggleTag(tag); },
          }, tag))) : null),
      h('div', { className: 'kbr-row-actions' },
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
        }, h(Icon, { name: paper.read ? 'check' : 'book', size: 13 })),
        h('button', {
          type: 'button',
          className: `kbr-row-actbtn kbr-collectbtn${collecting ? ' on' : ''}`,
          title: t('rowCollect'),
          'aria-label': t('rowCollect'),
          'aria-expanded': Boolean(collecting),
          onClick: (event) => { event.stopPropagation(); onToggleCollect(paper.id); },
        }, h(Icon, { name: 'folderPlus', size: 13 })),
        h('button', {
          type: 'button',
          className: `kbr-row-actbtn kbr-previewbtn${expanded ? ' on' : ''}`,
          title: expanded ? t('rowCollapse') : t('rowPreview'),
          'aria-label': expanded ? t('rowCollapse') : t('rowPreview'),
          'aria-expanded': Boolean(expanded),
          onClick: (event) => { event.stopPropagation(); onTogglePreview(paper.id); },
        }, h(Icon, { name: expanded ? 'chevronDown' : 'eye', size: 13 })))),
    expanded
      ? h(RowPreview, { t, paper, collectionNames, tagFilter, onToggleTag })
      : null,
    collecting
      ? h(RowAssign, {
        t, paper, collections, items: props.items || {}, collectionIds,
        onToggle: onAssignToggle, onCreate: onCreateCollection,
      })
      : null);
}

// —— 面板 ------------------------------------------------------------------

// 阅读 tab 可能把清单卸载重挂；记住刚点开的论文，回来仍能高亮那一行。
let kbrLastOpenedPaper = '';

const LIB_SMART_VIEWS = [
  { key: 'all', labelKey: 'navAll', icon: 'layers' },
  { key: 'reading', labelKey: 'navReading', icon: 'scroll' },
  { key: 'unread', labelKey: 'navUnread', icon: 'book' },
  { key: 'starred', labelKey: 'navStarred', icon: 'star' },
  { key: 'uncategorized', labelKey: 'navUncategorized', icon: 'tag' },
];


/**
 * 从 Zotero 迁移的 3 步向导。
 * 只做 UI 编排：扫描/启动/轮询都走后端 /import/zotero/*，迁移本身在 Host 侧执行，
 * 关掉弹窗也不会中断已经开始的任务（向导只负责展示）。
 */
function ZoteroImportWizard(props) {
  const {
    t, scanZotero, startZoteroImport, zoteroStatus, onClose, onImported,
  } = props;
  const supported = typeof scanZotero === 'function'
    && typeof startZoteroImport === 'function'
    && typeof zoteroStatus === 'function';
  const [step, setStep] = kbrUseState(1);
  const [pathValue, setPathValue] = kbrUseState('');
  const [scan, setScan] = kbrUseState(null);
  const [scanning, setScanning] = kbrUseState(false);
  const [scanError, setScanError] = kbrUseState('');
  const [selected, setSelected] = kbrUseState(() => new Set());
  const [options, setOptions] = kbrUseState({
    pdfMode: 'copy', importCollections: true, importAnnotations: true, extractText: false,
  });
  const [job, setJob] = kbrUseState(null);
  const [starting, setStarting] = kbrUseState(false);
  const [jobError, setJobError] = kbrUseState('');
  const timer = kbrUseRef(null);
  const alive = kbrUseRef(true);
  const notified = kbrUseRef(false);
  // 扫描请求可能连续发两次（改路径 + Enter）；用序号丢弃过期响应，
  // 否则旧路径的扫描结果可能覆盖新路径、甚至让 Next 误以为已找到库。
  const scanSeq = kbrUseRef(0);
  const dialogRef = kbrUseRef(null);

  kbrUseEffect(() => () => {
    alive.current = false;
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const doScan = kbrUseCallback(async (input) => {
    if (!supported) return;
    const seq = scanSeq.current + 1;
    scanSeq.current = seq;
    setScanning(true);
    setScanError('');
    try {
      const data = await scanZotero({ zoteroDir: input || undefined });
      if (!alive.current || seq !== scanSeq.current) return;
      setScan(data);
      if (data?.zoteroDir) setPathValue((prev) => prev || data.zoteroDir);
      setSelected(new Set());
    } catch (error) {
      if (!alive.current || seq !== scanSeq.current) return;
      setScan(null);
      setScanError(error?.message || t('loadError'));
    } finally {
      if (alive.current && seq === scanSeq.current) setScanning(false);
    }
  }, [scanZotero, supported, t]);

  kbrUseEffect(() => {
    if (!supported) {
      setScanError(t('zoteroNotSupported'));
      return undefined;
    }
    void doScan('');
    return undefined;
  }, [doScan, supported, t]);

  const poll = kbrUseCallback(async (jobId) => {
    if (!alive.current) return;
    try {
      const data = await zoteroStatus(jobId);
      if (!alive.current) return;
      setJob(data);
      if (data?.status === 'running') {
        timer.current = setTimeout(() => { void poll(jobId); }, 600);
        return;
      }
      if (data?.status === 'done') {
        if (!notified.current) {
          notified.current = true;
          if (typeof onImported === 'function') onImported(data.summary || {});
        }
      } else if (data?.status === 'error') {
        setJobError(data.error || t('zoteroError'));
      }
    } catch (error) {
      if (!alive.current) return;
      setJobError(error?.message || t('zoteroError'));
    }
  }, [zoteroStatus, onImported, t]);

  const start = async () => {
    if (starting || !supported) return;
    setStarting(true);
    setJobError('');
    try {
      const data = await startZoteroImport({
        // 以用户当前看到的路径为准；自动扫描拿到的路径只是默认值。
        zoteroDir: String(pathValue || '').trim() || scan?.zoteroDir || undefined,
        options: {
          ...options,
          collectionKeys: Array.from(selected),
        },
      });
      if (!alive.current) return;
      setJob({
        jobId: data?.jobId,
        status: 'running',
        total: Number(scan?.stats?.papers) || 0,
        processed: 0,
        imported: 0,
        skipped: 0,
        failed: 0,
        errors: [],
      });
      setStep(3);
      void poll(data?.jobId);
    } catch (error) {
      setJobError(error?.code === 'import_running' ? t('zoteroRunning') : (error?.message || t('zoteroError')));
    } finally {
      if (alive.current) setStarting(false);
    }
  };

  const close = () => {
    // 正常迁移中不让关（避免误以为任务被取消）；轮询报错时允许退出。
    if (job?.status === 'running' && !jobError) return;
    if (typeof onClose === 'function') onClose();
  };

  // 无障碍：打开时把焦点移进对话框，关闭时还回去；Tab 在卡片内循环，
  // Escape 走和关闭按钮相同的 close()（迁移中会被 close 自己拒绝）。
  kbrUseEffect(() => {
    const opener = typeof document === 'undefined' ? null : document.activeElement;
    const node = dialogRef.current;
    if (node) {
      // 优先把焦点放到正文第一个控件（路径输入框），而不是右上角关闭按钮。
      const first = node.querySelector('.kbr-wiz-body')
        ?.querySelector('input:not([disabled]), button:not([disabled]), select:not([disabled]), textarea:not([disabled])')
        || node.querySelector('input:not([disabled]), button:not([disabled]), select:not([disabled]), textarea:not([disabled])');
      try { (first || node).focus(); } catch { /* ignore */ }
    }
    return () => {
      try { if (opener && typeof opener.focus === 'function') opener.focus(); } catch { /* ignore */ }
    };
  }, []);

  const onWizardKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    if (event.key !== 'Tab') return;
    const node = dialogRef.current;
    if (!node) return;
    const focusable = Array.from(node.querySelectorAll(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
    )).filter((el) => el.offsetParent !== null);
    if (focusable.length === 0) {
      event.preventDefault();
      try { node.focus(); } catch { /* ignore */ }
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === node)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const toggleCollection = (key) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const collectionDepth = (entry) => {
    const all = scan?.collections || [];
    const byKey = new Map(all.map((item) => [item.key, item]));
    let depth = 0;
    let cursor = entry;
    const seen = new Set();
    while (cursor?.parentKey && !seen.has(cursor.parentKey)) {
      seen.add(cursor.parentKey);
      cursor = byKey.get(cursor.parentKey);
      if (!cursor) break;
      depth += 1;
    }
    return depth;
  };

  const stats = scan?.stats || {};
  const collections = Array.isArray(scan?.collections) ? scan.collections : [];
  const statRows = [
    ['papers', 'zoteroStatsPapers'], ['withPdf', 'zoteroStatsPdf'],
    ['collections', 'zoteroStatsCollections'], ['annotations', 'zoteroStatsAnnotations'],
    ['notes', 'zoteroStatsNotes'],
  ];
  const summary = job?.summary || null;
  const pct = job && job.total > 0 ? Math.min(100, Math.round((job.processed / job.total) * 100)) : 0;

  const pathRow = h('div', { className: 'kbr-wiz-pathrow' },
    h('input', {
      className: 'kbr-input kbr-wiz-path',
      type: 'text',
      value: pathValue,
      placeholder: '~/Zotero',
      'aria-label': t('zoteroPath'),
      onChange: (event) => setPathValue(event.target.value),
      onKeyDown: (event) => { if (event.key === 'Enter') void doScan(pathValue); },
    }),
    h(KbrButton, {
      size: 'sm', icon: 'refresh', disabled: scanning,
      onClick: () => { void doScan(pathValue); },
    }, scanning ? t('zoteroScanning') : t('zoteroScan')));

  const step1Body = h('div', { className: 'kbr-wiz-sec' },
    h('div', { className: 'kbr-wiz-label' }, t('zoteroPath')),
    pathRow,
    h('div', { className: 'kbr-wiz-hint' }, t('zoteroPathHint')),
    scanError ? h(KbrError, null, scanError) : null,
    scan?.found === false
      ? h('div', { className: 'kbr-wiz-hint' }, scan.message || t('zoteroNotFound'))
      : null,
    scan?.found
      ? h('div', { className: 'kbr-wiz-stats' },
        statRows.map(([key, label]) => h('div', { key, className: 'kbr-wiz-stat' },
          h('b', null, String(stats[key] ?? 0)),
          h('span', null, t(label)))))
      : null,
    scan?.found
      ? h('div', { className: 'kbr-wiz-sec' },
        h('div', { className: 'kbr-wiz-label' }, t('zoteroCollectionsTitle')),
        collections.length === 0
          ? h('div', { className: 'kbr-wiz-hint' }, t('zoteroNoCollections'))
          : h('div', { className: 'kbr-wiz-collhead' },
            h('button', {
              type: 'button', className: 'kbr-wiz-link',
              onClick: () => setSelected(new Set(collections.map((entry) => entry.key))),
            }, t('zoteroSelectAll')),
            h('button', {
              type: 'button', className: 'kbr-wiz-link',
              onClick: () => setSelected(new Set()),
            }, t('zoteroClearAll'))),
        collections.length === 0
          ? null
          : h('div', { className: 'kbr-wiz-colls' },
            collections.map((entry) => h('label', {
              key: entry.key,
              className: 'kbr-wiz-coll',
              style: { paddingLeft: `${8 + collectionDepth(entry) * 16}px` },
            },
              h('input', {
                type: 'checkbox',
                checked: selected.has(entry.key),
                onChange: () => toggleCollection(entry.key),
              }),
              h('span', { className: 'kbr-wiz-coll-name' }, entry.name),
              h('span', { className: 'kbr-wiz-coll-n' }, String(entry.itemCount || 0))))))
      : null);

  const optionRow = (key, label, hint) => h('label', { key, className: 'kbr-wiz-option' },
    h('input', {
      type: 'checkbox',
      checked: Boolean(options[key]),
      onChange: (event) => setOptions((prev) => ({ ...prev, [key]: event.target.checked })),
    }),
    h('span', null, label),
    hint ? h('em', null, hint) : null);

  const step2Body = h('div', { className: 'kbr-wiz-sec' },
    h('div', { className: 'kbr-wiz-label' }, t('zoteroPdfMode')),
    h('label', { className: 'kbr-wiz-option' },
      h('input', {
        type: 'radio', name: 'zotero-pdf-mode', checked: options.pdfMode === 'copy',
        onChange: () => setOptions((prev) => ({ ...prev, pdfMode: 'copy' })),
      }),
      h('span', null, t('zoteroPdfCopy'))),
    h('label', { className: 'kbr-wiz-option' },
      h('input', {
        type: 'radio', name: 'zotero-pdf-mode', checked: options.pdfMode === 'symlink',
        onChange: () => setOptions((prev) => ({ ...prev, pdfMode: 'symlink' })),
      }),
      h('span', null, t('zoteroPdfSymlink'))),
    h('div', { className: 'kbr-wiz-sec' },
      optionRow('importCollections', t('zoteroImportCollections')),
      optionRow('importAnnotations', t('zoteroImportAnnotations')),
      optionRow('extractText', t('zoteroExtractText'))),
    jobError ? h(KbrError, null, jobError) : null);

  const step3Body = h('div', { className: 'kbr-wiz-sec' },
    h('div', { className: 'kbr-wiz-progress' },
      h('div', { className: 'kbr-wiz-bar' }, h('span', { style: { width: `${pct}%` } })),
      h('div', { className: 'kbr-wiz-progressline' },
        h('span', null, job?.status === 'running' ? t('zoteroProgress') : t('zoteroDone')),
        h('span', null, `${Number(job?.processed) || 0} / ${Number(job?.total) || 0}`))),
    h('div', { className: 'kbr-wiz-counts' },
      h('span', null, `${t('zoteroImported')} ${Number(job?.imported) || 0}`),
      h('span', null, `${t('zoteroSkipped')} ${Number(job?.skipped) || 0}`),
      h('span', null, `${t('zoteroFailed')} ${Number(job?.failed) || 0}`)),
    jobError ? h(KbrError, null, jobError) : null,
    job?.status === 'done'
      ? h('div', { className: 'kbr-wiz-summary' },
        h('div', { className: 'kbr-wiz-done' },
          h(Icon, { name: 'check', size: 14 }),
          h('span', null, t('zoteroDone'))),
        h('div', { className: 'kbr-wiz-hint' }, t('zoteroFinishedHint')),
        summary
          ? h('div', { className: 'kbr-wiz-counts' },
            h('span', null, `${t('zoteroStatsPdf')} ${Number(summary.pdfs) || 0}`),
            h('span', null, `${t('zoteroStatsAnnotations')} ${Number(summary.annotations) || 0}`),
            h('span', null, `${t('zoteroStatsCollections')} ${Number(summary.collections) || 0}`))
          : null)
      : null,
    job?.status === 'running'
      ? h('div', { className: 'kbr-wiz-hint' }, t('zoteroProgress'))
      : null);

  const footer = h('div', { className: 'kbr-wiz-foot' },
    step !== 3
      ? h(KbrButton, {
        size: 'sm', variant: 'ghost', disabled: starting,
        onClick: close,
      }, t('zoteroCancel'))
      : null,
    step === 2
      ? h(KbrButton, {
        size: 'sm', variant: 'ghost', disabled: starting,
        onClick: () => setStep(1),
      }, t('zoteroBack'))
      : null,
    step === 1
      ? h(KbrButton, {
        size: 'sm', variant: 'primary', icon: 'arrowRight', disabled: scanning || scan?.found !== true,
        onClick: () => setStep(2),
      }, t('zoteroNext'))
      : null,
    step === 2
      ? h(KbrButton, {
        size: 'sm', variant: 'primary', icon: 'download', disabled: starting,
        onClick: () => { void start(); },
      }, starting ? t('zoteroProgress') : t('zoteroStart'))
      : null,
    step === 3
      ? h(KbrButton, {
        size: 'sm', variant: 'primary',
        onClick: close,
        disabled: job?.status === 'running' && !jobError,
      }, t('zoteroClose'))
      : null);

  // 步骤切换时把焦点移进当前步骤，避免焦点留在上一步已移除的按钮上。
  kbrUseEffect(() => {
    const node = dialogRef.current;
    if (!node) return;
    const body = node.querySelector('.kbr-wiz-body');
    const target = body?.querySelector('input:not([disabled]), button:not([disabled]), select:not([disabled]), textarea:not([disabled])');
    if (target) {
      try { target.focus(); } catch { /* ignore */ }
    }
  }, [step]);

  const stepLabels = ['zoteroStep1', 'zoteroStep2', 'zoteroStep3'];
  return h('div', {
    className: 'kbr-modal',
    role: 'dialog',
    'aria-modal': 'true',
    ref: dialogRef,
    tabIndex: -1,
    onMouseDown: (event) => { if (event.target === event.currentTarget) close(); },
    onKeyDown: onWizardKeyDown,
  },
    h('div', { className: 'kbr-wiz-card' },
      h('div', { className: 'kbr-wiz-head' },
        h('div', null,
          h('div', { className: 'kbr-wiz-title' }, t('zoteroTitle')),
          h('div', { className: 'kbr-wiz-sub' }, t(stepLabels[step - 1]))),
        h(KbrIconButton, {
          icon: 'close', label: t('close'),
          disabled: job?.status === 'running' && !jobError,
          onClick: close,
        })),
      h('div', { className: 'kbr-wiz-steps' },
        stepLabels.map((label, index) => h('div', {
          key: label,
          className: `kbr-wiz-step${step === index + 1 ? ' on' : ''}${step > index + 1 ? ' done' : ''}`,
        }, h('span', null, String(index + 1)), h('em', null, t(label))))),
      h('div', { className: 'kbr-wiz-body' }, step === 1 ? step1Body : step === 2 ? step2Body : step3Body),
      footer));
}

const LIB_SORT_OPTIONS = [
  ['yearDesc', 'sortYearDesc'],
  ['yearAsc', 'sortYearAsc'],
  ['recent', 'sortRecent'],
  ['title', 'sortTitle'],
  ['author', 'sortAuthor'],
];

function LibraryPanel(props) {
  const {
    t, loadPapers, openPaper, setRead, getProgress, listShelf, toggleShelf,
    listCollections, createCollection, updateCollection, deleteCollection, assignCollections,
    scanZotero, startZoteroImport, zoteroStatus,
  } = props;
  const [papers, setPapers] = kbrUseState(null);
  const [query, setQuery] = kbrUseState('');
  const [salt, setSalt] = kbrUseState(0);
  const [limit, setLimit] = kbrUseState(PAGE_ROWS);
  const [loading, setLoading] = kbrUseState(true);
  const [error, setError] = kbrUseState('');
  const [toast, setToast] = kbrUseState('');
  // 核心参考架：写综述时先圈出「必须引的那几篇」。
  const [shelf, setShelf] = kbrUseState([]);
  // 集合：collections 是树，items 是 collectionId -> paperId[] 的多对多映射。
  const [collections, setCollections] = kbrUseState([]);
  const [items, setItems] = kbrUseState({});
  // 分类导航：nav 是当前视图；tagFilter 是叠在视图上的标签筛选（AND）。
  const [nav, setNav] = kbrUseState({ kind: 'smart', key: 'all' });
  const [tagFilter, setTagFilter] = kbrUseState([]);
  const [navOpen, setNavOpen] = kbrUseState(true);
  const [narrow, setNarrow] = kbrUseState(false);
  const [sortBy, setSortBy] = kbrUseState('yearDesc');
  const [groupBy, setGroupBy] = kbrUseState('year');
  const [expandedRows, setExpandedRows] = kbrUseState(() => new Set());
  // 刚点开的那一行在清单里保持选中高亮，切回来知道刚才读的是哪篇。
  const [openedId, setOpenedId] = kbrUseState(kbrLastOpenedPaper);
  const [collectRows, setCollectRows] = kbrUseState(() => new Set());
  const [closedFolders, setClosedFolders] = kbrUseState(() => new Set());
  const [closedCollections, setClosedCollections] = kbrUseState(() => new Set());
  const [creating, setCreating] = kbrUseState(null);
  const [renaming, setRenaming] = kbrUseState(null);
  const [confirmDelete, setConfirmDelete] = kbrUseState('');
  // Zotero 迁移向导：入口在顶栏与空态页，弹窗自己管 3 步状态。
  const [zoteroOpen, setZoteroOpen] = kbrUseState(false);
  const toastTimer = kbrUseRef(null);
  const rootRef = kbrUseRef(null);
  const userToggledNav = kbrUseRef(false);

  const notify = kbrUseCallback((message) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 1800);
  }, []);

  kbrUseEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);

  // 窄侧栏（<520px）默认收起分类导航，只留面包屑；宽侧栏默认展开。
  // 用户手动点过开关之后，不再跟窗口宽度抢。
  kbrUseEffect(() => {
    const node = rootRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver((entries) => {
      const width = Number(entries?.[0]?.contentRect?.width) || 0;
      if (width <= 0) return;
      const isNarrow = width < 520;
      setNarrow(isNarrow);
      if (!userToggledNav.current) setNavOpen(!isNarrow);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // 阅读进度可能来自两处：/papers 里的 progressPage（新版 Host），
  // 或 /state 的 progress 映射（老版 Host）。后者兜底，免得换后端时清单突然没进度。
  const withProgress = (rows, map) => {
    if (!isRecord(map)) return rows;
    return rows.map((paper) => {
      const page = Number(map?.[paper.id]?.page) || 0;
      const at = Number(map?.[paper.id]?.at) || 0;
      if (Number(paper.progressPage) >= 2) return { ...paper, progressAt: paper.progressAt || at };
      return { ...paper, progressPage: page, progressAt: at };
    });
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
        typeof listCollections === 'function'
          ? Promise.resolve().then(() => listCollections()).catch(() => null)
          : Promise.resolve(null),
      ]))
      .then(([data, map, shelfData, collectionsData]) => {
        setPapers(withProgress(Array.isArray(data) ? data : [], map));
        setShelf(Array.isArray(shelfData?.shelf) ? shelfData.shelf : []);
        setCollections(Array.isArray(collectionsData?.collections) ? collectionsData.collections : []);
        setItems(isRecord(collectionsData?.items) ? collectionsData.items : {});
        assignIntentRef.current.clear();
      })
      .catch((err) => { setError(err.message || t('loadError')); setPapers((prev) => prev || []); })
      .finally(() => setLoading(false));
  }, [loadPapers, getProgress, listShelf, listCollections, t]);

  kbrUseEffect(() => { refresh(); }, [refresh]);

  // 阅读器里翻页 / 标记已读 / 星标后，清单还挂在后台时直接就地更新，
  // 切回来不用重新拉一遍 /papers。
  kbrUseEffect(() => kbrBus.on((kind, payload) => {
    if (!payload) return;
    if (kind === 'read') {
      setPapers((prev) => (prev || []).map((paper) => (
        String(paper.id) === String(payload.id) ? { ...paper, read: Boolean(payload.read) } : paper
      )));
    } else if (kind === 'progress') {
      setPapers((prev) => (prev || []).map((paper) => {
        if (String(paper.id) !== String(payload.id)) return paper;
        const at = Number(payload.at) || 0;
        const mine = Number(paper.progressAt) || 0;
        // 事件可能乱序到达：只接受更新的时间戳，避免「读到 9」被旧事件盖回 3。
        if (at && mine > at) return paper;
        return { ...paper, progressPage: Number(payload.page) || 0, progressAt: at || mine };
      }));
    } else if (kind === 'star') {
      setShelf((prev) => (payload.starred
        ? (prev.some((item) => item.paperId === payload.paperId)
          ? prev
          : [{ paperId: payload.paperId, label: '', addedAt: Date.now() }, ...prev])
        : prev.filter((item) => item.paperId !== payload.paperId)));
    }
  }), []);


  const all = papers || [];

  // 文件夹树默认全部收起：19 个目录全摊开会把标签云挤出视野。
  // 点节点可以按目录过滤（含子目录），点左侧小箭头才逐层展开；
  // 每个节点右侧始终显示它子树里的论文数。
  const folderDefaultsApplied = kbrUseRef(false);
  kbrUseEffect(() => {
    if (folderDefaultsApplied.current || all.length === 0) return;
    folderDefaultsApplied.current = true;
    const tree = buildFolderTree(all);
    const closed = new Set();
    const walk = (node, depth) => {
      for (const child of node.children.values()) {
        closed.add(child.path);
        walk(child, depth + 1);
      }
    };
    walk(tree, 0);
    setClosedFolders(closed);
  }, [all.length]);

  const starredIds = kbrUseMemo(() => new Set(shelf.map((item) => item.paperId)), [shelf]);
  const paperIds = kbrUseMemo(() => new Set(all.map((paper) => paper.id)), [all]);
  const collectionsByPaper = kbrUseMemo(() => mapPaperCollections(items), [items]);
  const collectionById = kbrUseMemo(() => new Map(collections.map((item) => [item.id, item])), [collections]);

  const collectionCount = (id) => {
    const ids = Array.isArray(items[id]) ? items[id] : [];
    return ids.filter((paperId) => paperIds.has(paperId)).length;
  };

  // 智能视图计数：全部 / 在读 / 未读 / 核心 / 未分类。
  const smartCounts = kbrUseMemo(() => ({
    all: all.length,
    reading: all.filter((paper) => Number(paper.progressPage) >= 2 && !paper.read).length,
    unread: all.filter((paper) => !paper.read).length,
    starred: all.filter((paper) => starredIds.has(paper.id)).length,
    uncategorized: all.filter((paper) => (collectionsByPaper.get(paper.id) || []).length === 0).length,
  }), [all, starredIds, collectionsByPaper]);

  const tagCloud = kbrUseMemo(() => {
    const counts = new Map();
    for (const paper of all) {
      const tags = Array.isArray(paper.tags) ? paper.tags : [];
      for (const tag of tags) {
        const key = String(tag || '').trim();
        if (!key) continue;
        counts.set(key, (counts.get(key) || 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh'))
      .slice(0, 16);
  }, [all]);

  const needle = query.trim().toLowerCase();
  const filtered = kbrUseMemo(() => {
    let rows = all;
    if (nav.kind === 'folder') {
      rows = rows.filter((paper) => {
        const dir = paperNoteDir(paper);
        return dir === nav.path || dir.startsWith(nav.path + '/');
      });
    } else if (nav.kind === 'collection') {
      rows = rows.filter((paper) => (collectionsByPaper.get(paper.id) || []).includes(nav.id));
    } else if (nav.key === 'reading') {
      rows = rows.filter((paper) => Number(paper.progressPage) >= 2 && !paper.read);
    } else if (nav.key === 'unread') {
      rows = rows.filter((paper) => !paper.read);
    } else if (nav.key === 'starred') {
      rows = rows.filter((paper) => starredIds.has(paper.id));
    } else if (nav.key === 'uncategorized') {
      rows = rows.filter((paper) => (collectionsByPaper.get(paper.id) || []).length === 0);
    }
    if (tagFilter.length) {
      rows = rows.filter((paper) => {
        const tags = Array.isArray(paper.tags) ? paper.tags : [];
        return tagFilter.every((tag) => tags.includes(tag));
      });
    }
    if (needle) {
      rows = rows.filter((paper) => {
        const haystack = [
          paper.title, paper.id, authorsText(paper.authors, 6),
          (paper.tags || []).join(' '), (paper.topic || []).join?.(' ') || paper.topic,
          paper.journal, paper.year, paper.notePath,
        ].filter(Boolean).join(' ').toLowerCase();
        return haystack.includes(needle);
      });
    }
    return rows;
  }, [all, nav, tagFilter, needle, starredIds, collectionsByPaper]);

  const sorted = kbrUseMemo(() => filtered.slice().sort(comparePapers(sortBy)), [filtered, sortBy]);
  const groups = kbrUseMemo(() => groupRows(sorted, groupBy, sortBy), [sorted, groupBy, sortBy]);

  // 600+ 篇的库里一次铺满会卡；分批渲染，「显示更多」继续往下加。
  const navKey = nav.kind + ':' + (nav.key || nav.id || nav.path || '') + '|' + tagFilter.join(',');
  kbrUseEffect(() => { setLimit(PAGE_ROWS); }, [needle, navKey]);
  const visible = sorted.slice(0, limit);
  const visibleGroups = groupBy === 'none' ? [{ key: 'all', label: '', rows: visible }] : (() => {
    // 只对可见部分重新分组：limit 截的是排序后的扁平序，分组要跟着截断后的集合走。
    const visibleSet = new Set(visible.map((paper) => paper.id));
    return groups.map((group) => ({ ...group, rows: group.rows.filter((paper) => visibleSet.has(paper.id)) }))
      .filter((group) => group.rows.length > 0);
  })();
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

  const toggleTag = (tag) => {
    setTagFilter((prev) => (prev.includes(tag) ? prev.filter((item) => item !== tag) : prev.concat([tag])));
  };

  const toggleSetValue = (setter, key) => {
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const pickNav = (next) => {
    setNav(next);
    setLimit(PAGE_ROWS);
    if (narrow) setNavOpen(false);
  };

  const pickSmart = (key) => pickNav({ kind: 'smart', key });
  const pickFolder = (path) => pickNav({ kind: 'folder', path });
  const pickCollection = (id) => pickNav({ kind: 'collection', id });

  const resetFilters = () => {
    setNav({ kind: 'smart', key: 'all' });
    setTagFilter([]);
    setQuery('');
  };

  const toggleNav = () => {
    userToggledNav.current = true;
    setNavOpen((value) => !value);
  };

  // —— 集合 CRUD：先乐观更新本地树，失败由 notify 提示并重拉一次。
  const startCreate = (parentId) => {
    setCreating({ parentId: parentId || null, value: '' });
    setRenaming(null);
    setConfirmDelete('');
  };
  const startCreateRoot = () => startCreate(nav.kind === 'collection' ? nav.id : null);

  const createBusyRef = kbrUseRef(false);
  const commitCreate = () => {
    if (createBusyRef.current || !creating || typeof createCollection !== 'function') return;
    const name = String(creating.value || '').trim();
    if (!name) { setCreating(null); return; }
    createBusyRef.current = true;
    createCollection({ name, parentId: creating.parentId || undefined })
      .then((saved) => {
        if (!saved || !saved.id) { setCreating(null); return; }
        setCollections((prev) => prev.concat([saved]));
        if (saved.parentId) setClosedCollections((prev) => { const next = new Set(prev); next.delete(saved.parentId); return next; });
        if (creating.parentId) pickCollection(saved.parentId);
        setCreating(null);
        notify(t('collectionCreated'));
      })
      .catch((err) => notify(err.message || t('loadError')))
      .finally(() => { createBusyRef.current = false; });
  };

  const commitRename = () => {
    if (!renaming || typeof updateCollection !== 'function') return;
    const name = String(renaming.value || '').trim();
    if (!name) { setRenaming(null); return; }
    updateCollection(renaming.id, { name })
      .then((saved) => {
        setCollections((prev) => prev.map((item) => (item.id === renaming.id ? { ...item, name: (saved && saved.name) || name } : item)));
        setRenaming(null);
        notify(t('collectionRenamed'));
      })
      .catch((err) => notify(err.message || t('loadError')));
  };

  const removeCollection = (id) => {
    if (typeof deleteCollection !== 'function') return;
    deleteCollection(id)
      .then((result) => {
        const deleted = new Set(Array.isArray(result?.deletedIds) ? result.deletedIds : [id]);
        setCollections((prev) => prev.filter((item) => !deleted.has(item.id)));
        setItems((prev) => {
          const next = { ...prev };
          for (const key of Object.keys(next)) if (deleted.has(key)) delete next[key];
          return next;
        });
        setConfirmDelete('');
        if (nav.kind === 'collection' && deleted.has(nav.id)) setNav({ kind: 'smart', key: 'all' });
        notify(t('collectionDeleted'));
      })
      .catch((err) => notify(err.message || t('loadError')));
  };

  // —— 归类：Host 接口是全量替换；本地先把「意图」记下来，再按论文串行提交。
  // 快速连点两个勾选框时，两次请求若并发，后完成的响应可能用旧数组覆盖另一个；
  // 串行链保证服务端最终状态 = 用户最后一次看到的状态。
  const assignIntentRef = kbrUseRef(new Map());
  const assignChainRef = kbrUseRef(new Map());

  const applyPaperCollections = (prev, paperId, collectionIds) => {
    const next = { ...prev };
    for (const key of Object.keys(next)) {
      if (!Array.isArray(next[key])) continue;
      next[key] = next[key].filter((id) => id !== paperId);
      if (next[key].length === 0) delete next[key];
    }
    for (const id of collectionIds) next[id] = (next[id] || []).concat([paperId]);
    return next;
  };

  const queueAssign = (paper, collectionIds) => {
    if (typeof assignCollections !== 'function') return;
    const paperId = paper.id;
    const ids = Array.from(new Set(collectionIds));
    assignIntentRef.current.set(paperId, ids);
    setItems((prev) => applyPaperCollections(prev, paperId, ids));
    const previous = assignChainRef.current.get(paperId) || Promise.resolve();
    const job = previous.catch(() => {}).then(() => assignCollections(paperId, ids)).then((result) => {
      const savedIds = Array.isArray(result?.collectionIds) ? result.collectionIds : ids;
      assignIntentRef.current.set(paperId, savedIds);
      setItems((prev) => applyPaperCollections(prev, paperId, savedIds));
      notify(t('assignedToast'));
    }).catch((err) => {
      notify(err.message || t('loadError'));
      // 失败后以服务端为准，避免乐观更新留下与实际不一致的勾选。
      if (assignChainRef.current.get(paperId) === job) refresh();
    });
    assignChainRef.current.set(paperId, job);
    job.finally(() => {
      if (assignChainRef.current.get(paperId) === job) {
        assignChainRef.current.delete(paperId);
        assignIntentRef.current.delete(paperId);
      }
    });
  };

  const toggleAssign = (paper, collectionId) => {
    const current = assignIntentRef.current.get(paper.id) || collectionsByPaper.get(paper.id) || [];
    const next = current.includes(collectionId)
      ? current.filter((id) => id !== collectionId)
      : current.concat([collectionId]);
    queueAssign(paper, next);
  };

  const assignCreateRef = kbrUseRef(new Set());
  const createInAssign = (paper, name) => {
    if (typeof createCollection !== 'function') return;
    const value = String(name || '').trim();
    if (!value || assignCreateRef.current.has(paper.id)) return;
    assignCreateRef.current.add(paper.id);
    createCollection({ name: value })
      .then((saved) => {
        if (!saved || !saved.id) return;
        setCollections((prev) => prev.concat([saved]));
        const latest = assignIntentRef.current.get(paper.id) || collectionsByPaper.get(paper.id) || [];
        queueAssign(paper, latest.includes(saved.id) ? latest : latest.concat([saved.id]));
      })
      .catch((err) => notify(err.message || t('loadError')))
      .finally(() => { assignCreateRef.current.delete(paper.id); });
  };

  const collectionTreeProps = {
    t,
    collections,
    items,
    selectedId: nav.kind === 'collection' ? nav.id : '',
    closedCollections,
    onToggleCollection: (id) => toggleSetValue(setClosedCollections, id),
    onPick: pickCollection,
    renaming,
    creating,
    confirmDelete,
    onStartRename: (node) => { setRenaming({ id: node.id, value: node.name }); setCreating(null); setConfirmDelete(''); },
    onRenameChange: (value) => setRenaming((prev) => (prev ? { ...prev, value } : prev)),
    onRenameCommit: commitRename,
    onRenameCancel: () => setRenaming(null),
    onStartDelete: (id) => { setConfirmDelete(id); setRenaming(null); },
    onDeleteConfirm: removeCollection,
    onDeleteCancel: () => setConfirmDelete(''),
    onStartCreate: startCreate,
    onCreateChange: (value) => setCreating((prev) => (prev ? { ...prev, value } : prev)),
    onCreateCommit: commitCreate,
    onCreateCancel: () => setCreating(null),
    onCreateChild: (parentId) => startCreate(parentId),
  };

  const openPaperFromList = (paperId, page, paperTitle) => {
    kbrLastOpenedPaper = String(paperId);
    setOpenedId(kbrLastOpenedPaper);
    openPaper(paperId, page, paperTitle);
  };
  const showToday = nav.kind === 'smart' && nav.key === 'all' && !needle && tagFilter.length === 0 && pick && !loading;
  const searching = Boolean(needle);

  const emptyNode = (() => {
    if (searching) return h(KbrEmpty, { icon: 'search', title: t('noPapers'), hint: t('noMatchHint') });
    if (nav.kind === 'collection') return h(KbrEmpty, { icon: 'collection', title: t('navNoCollectionMatch'), hint: t('collectionHint') });
    if (nav.kind === 'folder') return h(KbrEmpty, { icon: 'folder', title: t('navNoFolderMatch'), hint: t('groupNoneDir') });
    if (tagFilter.length) return h(KbrEmpty, { icon: 'tag', title: t('noPapers'), hint: t('noMatchHint') });
    if (nav.key === 'uncategorized') return h(KbrEmpty, { icon: 'folder', title: t('navUncategorized'), hint: t('uncategorizedHint') });
    return h(KbrEmpty, { icon: 'book', title: t('emptyTitle'), hint: t('emptyHint') });
  })();

  return h('div', {
    className: `kbr-root kbr-lib${narrow ? ' narrow' : ' wide'}`,
    ref: rootRef,
  },
    h('div', { className: 'kbr-lib-head' },
      h(LibraryToolbar, { t, value: query, onChange: setQuery }),
      h('div', { className: 'kbr-lib-top' },
        h('button', {
          type: 'button',
          className: `kbr-lib-navbtn${navOpen ? ' on' : ''}`,
          title: navOpen ? t('navCollapse') : t('navExpand'),
          'aria-expanded': navOpen,
          onClick: toggleNav,
        },
          h(Icon, { name: 'layers', size: 12 }),
          h('span', null, t('navCategory')),
          h(Icon, { name: 'chevronDown', size: 11, className: 'kbr-chev' })),
        h(LibBreadcrumb, {
          t, nav, collections, tagFilter, count: filtered.length,
          onHome: resetFilters, onPickFolder: pickFolder, onPickCollection: pickCollection, onPickSmart: pickSmart,
        }),
        h(KbrButton, {
          size: 'sm',
          variant: 'ghost',
          icon: 'download',
          onClick: () => setZoteroOpen(true),
        }, t('zoteroImport')))),
    navOpen
      ? h('div', { className: 'kbr-nav' },
        h(NavSection, { title: t('navCategory'), className: 'kbr-nav-sec-smart' },
          LIB_SMART_VIEWS.map((view) => h(NavRow, {
            key: view.key,
            icon: view.icon,
            label: t(view.labelKey),
            count: smartCounts[view.key] || 0,
            active: nav.kind === 'smart' && nav.key === view.key,
            onClick: () => pickSmart(view.key),
          }))),
        h(NavSection, {
          title: t('navCollections'),
          className: 'kbr-nav-sec-collections',
          action: h('button', {
            type: 'button', className: 'kbr-nav-secact', title: t('collectionNew'), 'aria-label': t('collectionNew'),
            onClick: startCreateRoot,
          }, h(Icon, { name: 'plus', size: 12 })),
        }, h(CollectionTree, collectionTreeProps)),
        h(NavSection, { title: t('navFolders'), className: 'kbr-nav-sec-folders' },
          h(FolderTree, {
            t, papers: all,
            selectedPath: nav.kind === 'folder' ? nav.path : '',
            closedFolders,
            onToggleFolder: (path) => toggleSetValue(setClosedFolders, path),
            onPickFolder: pickFolder,
          })),
        h(NavSection, { title: t('navTags'), className: 'kbr-nav-sec-tags' },
          h(TagCloud, { t, tags: tagCloud, selected: tagFilter, onToggle: toggleTag, onClear: () => setTagFilter([]) })))
      : null,
    showToday ? h(TodayCard, {
      t, paper: pick, onOpen: openPaperFromList, onShuffle: () => setSalt((value) => value + 1),
    }) : null,
    error
      ? h('div', { className: 'kbr-errorbar' },
        h(KbrError, null, error),
        h(KbrButton, { size: 'sm', icon: 'refresh', onClick: refresh }, t('retry')))
      : null,
    h('div', { className: 'kbr-listbar' },
      h('select', {
        className: 'kbr-sortsel',
        value: sortBy,
        title: t('sortLabel'),
        'aria-label': t('sortLabel'),
        onChange: (event) => setSortBy(event.target.value),
      }, LIB_SORT_OPTIONS.map(([key, labelKey]) => h('option', { key, value: key }, t(labelKey)))),
      h('button', {
        type: 'button',
        className: 'kbr-groupbtn',
        title: `${t('groupLabel')}: ${t(groupModeLabelKey(groupBy))}`,
        onClick: () => setGroupBy(nextGroupMode(groupBy)),
      },
        h(Icon, { name: 'grid', size: 11 }),
        h('span', null, t(groupModeLabelKey(groupBy)))),
      tagFilter.length
        ? h('button', {
          type: 'button',
          className: 'kbr-tagclear',
          title: t('tagFilterClear'),
          onClick: () => setTagFilter([]),
        }, `${t('tagFilterActive')} ${tagFilter.length} ×`)
        : null),
    loading && all.length === 0
      ? h('div', { className: 'kbr-scroll' }, h(KbrSkeleton, { rows: 7 }))
      : h('div', { className: 'kbr-scroll' },
        visible.length === 0
          ? h('div', { className: 'kbr-emptywrap' },
            emptyNode,
            all.length === 0 && !loading
              ? h(KbrButton, {
                size: 'sm', icon: 'download', onClick: () => setZoteroOpen(true),
              }, t('zoteroImport'))
              : null)
          : visibleGroups.map((group) => h('div', { key: group.key, className: 'kbr-group-wrap' },
            group.label
              ? h('div', { className: 'kbr-group' },
                h('span', null, group.label),
                h('span', { className: 'kbr-group-n' }, String(group.rows.length)))
              : null,
            group.rows.map((paper) => h(LibraryRow, {
              key: paper.id,
              t,
              paper,
              items,
              collections,
              collectionIds: collectionsByPaper.get(paper.id) || [],
              starred: starredIds.has(paper.id),
              expanded: expandedRows.has(paper.id),
              collecting: collectRows.has(paper.id),
              selected: openedId === paper.id,
              tagFilter,
              onOpen: openPaperFromList,
              onToggleRead: toggleRead,
              onToggleStar: toggleStar,
              onToggleTag: toggleTag,
              onTogglePreview: (id) => toggleSetValue(setExpandedRows, id),
              onToggleCollect: (id) => toggleSetValue(setCollectRows, id),
              onAssignToggle: toggleAssign,
              onCreateCollection: (name) => createInAssign(paper, name),
            })))),
        sorted.length > visible.length
          ? h('div', { className: 'kbr-more' },
            h('span', null, `${t('shownOf')}${visible.length} / ${sorted.length}`),
            h(KbrButton, { size: 'sm', icon: 'chevronDown', onClick: () => setLimit((value) => value + PAGE_ROWS) },
              t('showMore')))
          : null),
    zoteroOpen
      ? h(ZoteroImportWizard, {
        t,
        scanZotero,
        startZoteroImport,
        zoteroStatus,
        onClose: () => setZoteroOpen(false),
        onImported: () => {
          refresh();
          notify(t('zoteroDone'));
        },
      })
      : null,
    toast ? h('div', { className: 'kbr-toast' }, h(Icon, { name: 'check', size: 12 }), h('span', null, toast)) : null);
}

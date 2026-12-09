/**
 * Headless render smoke test for the Client half.
 *
 * React itself is not installed in this repo, so this file provides a tiny
 * function-component renderer (hooks + one re-render loop) and mounts the real
 * components from client.js against a fake `face`. It exists to catch runtime
 * errors in the UI code (bad references, broken hook order, event handlers that
 * throw) without a browser.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8');

// ---------------------------------------------------------------- mini react
let CURRENT = null;
let HOOK = 0;
let dirty = false;
let pendingEffects = [];
const instances = new Map();
const hostNodes = [];

function createElement(type, props, ...children) {
  const flat = [];
  const push = (value) => {
    if (Array.isArray(value)) { value.forEach(push); return; }
    if (value === null || value === undefined || value === false || value === true) return;
    flat.push(value);
  };
  push(children);
  return { type, props: { ...(props || {}), children: flat } };
}

function instanceFor(key) {
  if (!instances.has(key)) instances.set(key, { hooks: [], effects: {}, cleanups: {} });
  return instances.get(key);
}

function sameDeps(a, b) {
  if (!a || !b) return false;
  if (a.length !== b.length) return false;
  return a.every((value, index) => Object.is(value, b[index]));
}

const React = {
  createElement,
  useState(initial) {
    const instance = CURRENT;
    const index = HOOK;
    HOOK += 1;
    if (!(index in instance.hooks)) {
      instance.hooks[index] = typeof initial === 'function' ? initial() : initial;
    }
    const set = (next) => {
      const value = typeof next === 'function' ? next(instance.hooks[index]) : next;
      if (Object.is(value, instance.hooks[index])) return;
      instance.hooks[index] = value;
      dirty = true;
    };
    return [instance.hooks[index], set];
  },
  useEffect(fn, deps) {
    const instance = CURRENT;
    const index = HOOK;
    HOOK += 1;
    const previous = instance.effects[index];
    if (!previous || !sameDeps(previous.deps, deps)) {
      pendingEffects.push({ instance, index, fn, deps });
    }
  },
  useCallback(fn, deps) {
    const instance = CURRENT;
    const index = HOOK;
    HOOK += 1;
    const previous = instance.hooks[index];
    if (!previous || !sameDeps(previous.deps, deps)) instance.hooks[index] = { fn, deps };
    return instance.hooks[index].fn;
  },
  useMemo(fn, deps) {
    const instance = CURRENT;
    const index = HOOK;
    HOOK += 1;
    const previous = instance.hooks[index];
    if (!previous || !sameDeps(previous.deps, deps)) instance.hooks[index] = { value: fn(), deps };
    return instance.hooks[index].value;
  },
  useRef(initial) {
    const instance = CURRENT;
    const index = HOOK;
    HOOK += 1;
    if (!(index in instance.hooks)) instance.hooks[index] = { current: initial };
    return instance.hooks[index];
  },
};

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function styleText(style) {
  if (!style) return '';
  return Object.entries(style)
    .filter(([, value]) => value !== null && value !== undefined && value !== false)
    .map(([key, value]) => `${key.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}:${value}`)
    .join(';');
}

function fakeNode(className) {
  return {
    className: className || '',
    clientWidth: 820,
    scrollTop: 0,
    contains: () => true,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 820, height: 1000, bottom: 1000 }),
    addEventListener() {},
    removeEventListener() {},
  };
}

function renderElement(node, key) {
  if (node === null || node === undefined || node === false || node === true) return '';
  if (Array.isArray(node)) return node.map((child, index) => renderElement(child, `${key}.${index}`)).join('');
  if (typeof node === 'string' || typeof node === 'number') return escapeHtml(node);
  if (typeof node === 'function') return renderElement({ type: node, props: {} }, key);
  if (typeof node !== 'object' || !node.type) return '';

  const { type, props } = node;
  const children = props.children || [];

  if (typeof type === 'function') {
    // 组件名要进 key：同一路径换组件时不能复用上一个组件的 hook 槽。
    const instance = instanceFor(key + '<' + (type.name || 'anon') + '>');
    const previous = CURRENT;
    const previousIndex = HOOK;
    CURRENT = instance;
    HOOK = 0;
    let output;
    try {
      output = type(props);
    } finally {
      CURRENT = previous;
      HOOK = previousIndex;
    }
    return renderElement(output, `${key}<${type.name || 'anon'}>`);
  }

  if (typeof type !== 'string') return '';
  const attributes = [];
  const classes = props.className ? ` class="${escapeHtml(props.className)}"` : '';
  if (props.className) attributes.push(classes);
  if (props.title) attributes.push(` title="${escapeHtml(props.title)}"`);
  if (props.style) attributes.push(` style="${escapeHtml(styleText(props.style))}"`);
  if (props.src) attributes.push(` src="${escapeHtml(props.src)}"`);
  if (props.value !== undefined) attributes.push(` value="${escapeHtml(props.value)}"`);
  if (props.disabled) attributes.push(' disabled');

  const record = { type, props, key, node: null };
  if (props.ref && typeof props.ref === 'object') {
    record.node = fakeNode(props.className);
    props.ref.current = record.node;
  }
  hostNodes.push(record);

  const inner = renderElement(children, `${key}>${type}`);
  return `<${type}${attributes.join('')}>${inner}</${type}>`;
}

function runEffects() {
  const batch = pendingEffects;
  pendingEffects = [];
  for (const effect of batch) {
    const previous = effect.instance.cleanups[effect.index];
    if (typeof previous === 'function') {
      try { previous(); } catch { /* ignore */ }
    }
    effect.instance.effects[effect.index] = { deps: effect.deps };
    let cleanup;
    try {
      cleanup = effect.fn();
    } catch (error) {
      throw new Error(`effect threw: ${error && error.message}`);
    }
    if (typeof cleanup === 'function') effect.instance.cleanups[effect.index] = cleanup;
    else delete effect.instance.cleanups[effect.index];
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

let currentTree = null;

async function render(tree) {
  currentTree = tree;
  let html = '';
  for (let pass = 0; pass < 40; pass += 1) {
    dirty = false;
    hostNodes.length = 0;
    html = renderElement(tree, 'root');
    runEffects();
    await tick();
    if (!dirty && pendingEffects.length === 0) break;
  }
  return html;
}

async function update() {
  return render(currentTree);
}

function findByClass(fragment) {
  return hostNodes.filter((node) => {
    const cls = node.props.className;
    return typeof cls === 'string' && cls.split(/\s+/).includes(fragment);
  });
}

function findClickable(label) {
  const html = [];
  return hostNodes.find((node) => {
    if (typeof node.props.className !== 'string') return false;
    return false;
  });
}

// ------------------------------------------------------------------- harness
const selection = {
  text: '方法',
  anchorNode: null,
  stageNode: null,
  getSelection() {
    return {
      isCollapsed: false,
      rangeCount: 1,
      anchorNode: selection.anchorNode,
      toString: () => selection.text,
      getRangeAt: () => ({
        commonAncestorContainer: selection.anchorNode,
        getBoundingClientRect: () => ({ left: 120, top: 240, width: 48, height: 16, bottom: 256 }),
      }),
      removeAllRanges() {},
    };
  },
};

const window = {
  innerWidth: 1440,
  __ModuleLoader__: {
    load({ id, factory }) {
      if (id !== 'dsh-lectero') throw new Error(`unexpected module id: ${id}`);
      window.captured = factory(() => React);
    },
  },
  getSelection: () => selection.getSelection(),
  addEventListener() {},
  removeEventListener() {},
  // 续读的本地兜底会用到；给个内存实现，顺便验证它是真的写进去了。
  localStorage: (() => {
    const store = new Map();
    return {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => { store.set(key, String(value)); },
      removeItem: (key) => { store.delete(key); },
      __store: store,
    };
  })(),
};

// 导出演示要真下载一次文件，downloadTextFile 会走 document.createElement + URL.createObjectURL。
// 这里给个最小实现，把「下载了什么」记到 window.__download 上供断言。
const downloadCapture = { filename: '', text: '', clicks: 0 };
const documentStub = {
  addEventListener() {},
  removeEventListener() {},
  createElement(tag) {
    if (tag !== 'a') return { click() {}, remove() {}, setAttribute() {} };
    return {
      href: '', download: '',
      click() {
        downloadCapture.clicks += 1;
        downloadCapture.filename = this.download;
        downloadCapture.text = window.__blobText || '';
        window.__download = { filename: downloadCapture.filename, text: downloadCapture.text };
      },
      remove() {},
      setAttribute() {},
    };
  },
  body: { appendChild() {}, removeChild() {} },
};
const urlStub = {
  createObjectURL(blob) {
    window.__blobText = blob && blob.__text ? blob.__text : '';
    return 'blob:stub';
  },
  revokeObjectURL() {},
};

const sandbox = {
  window,
  console,
  document: documentStub,
  fetch: () => Promise.reject(new Error('network disabled in smoke test')),
  // 记下最近一次写进剪贴板的内容：复制引用唯一的可观测结果就是它。
  navigator: { clipboard: { writeText: async (text) => { window.__clipboard = String(text); } } },
  setTimeout,
  clearTimeout,
  Buffer,
  URL: urlStub,
  Blob: class Blob { constructor(parts) { this.__text = (parts || []).join(''); } },
  Date,
  Math,
  JSON,
  Set,
  Map,
  Object,
  Array,
  Number,
  String,
  Boolean,
  Error,
  Promise,
};
vm.createContext(sandbox);
vm.runInContext(source, sandbox, { filename: 'client.js' });

const loaded = window.captured;
assert.ok(loaded, 'client factory did not register');

const registrations = { bodies: [], titles: [], tabs: [], locales: [] };
const calls = [];
const ctx = {
  locale: {
    current: () => 'zh',
    register: (ns, id, dict) => { registrations.locales.push([ns, id, dict]); return () => {}; },
  },
  sidebarRightTabs: { register: (definition) => { registrations.tabs.push(definition); return () => {}; } },
  sidebarRight: { openResource: (address) => calls.push(['openResource', address]) },
  sessions: { scope: () => ({ get: () => ({ send: async (text) => calls.push(['send', text]) }) }) },
  slots: {
    register: (options, component) => ({ options, component }),
    inject: (seat, factory) => {
      const registration = factory();
      if (seat === 'sidebar.right.pane.tab') registrations.bodies.push(registration);
      if (seat === 'sidebar.right.pane.tab.title') registrations.titles.push(registration);
      return () => {};
    },
  },
};
loaded.apply(ctx);

const components = new Map(registrations.bodies.map((body) => [body.options.key, body.component]));
// 侧栏只注册一个「文献库」body，其余面板从 internals 里取。
const panels = window.__dshLecteroInternals.panels;
const WorkspacePanel = panels.WorkspacePanel;
const LibraryPanel = panels.LibraryPanel;
const ReaderBody = panels.ReaderBody;
const ReviewPanel = panels.ReviewPanel;
assert.ok(LibraryPanel && ReaderBody && ReviewPanel, 'components not captured');

// ------------------------------------------------------------------ fake face
const PAPERS = [
  {
    id: 'p-new', title: '季风区地下水补给的同位素证据', authors: ['张伟', '李娜'], year: 2023,
    type: 'article', journal: '水文地质', tags: ['isotope', 'recharge'], topic: ['地下水'],
    hasPdf: true, figureCount: 6, read: false, textPages: 12, summary: '摘要 A', progressPage: 5,
    notePath: 'topic/notes/p-new.md',
  },
  {
    id: 'p-old', title: 'Three-dimensional relocation of the Tengchong volcanic swarm',
    authors: ['Yang Li'], year: 2020, type: 'article', journal: 'GJI', tags: ['seismology'],
    hasPdf: false, figureCount: 0, read: true, textPages: 14, summary: '摘要 B',
    notePath: 'region/notes/p-old.md',
  },
  {
    id: 'p-mid', title: '断层滑动速率与应力积累的关系', authors: ['王强'], year: 2021,
    type: 'article', journal: '地震学报', tags: [], hasPdf: true, figureCount: 3, read: false, textPages: 9,
    notePath: 'topic/notes/p-mid.md',
  },
];

const WORDS = [
  { text: '方法', xMin: 72, yMin: 96, xMax: 120, yMax: 110 },
  { text: '与', xMin: 120, yMin: 96, xMax: 132, yMax: 110 },
  { text: '实验', xMin: 132, yMin: 96, xMax: 180, yMax: 110 },
];

const matrixCalls = [];

function makeFace() {
  return {
    loadPapers: async () => PAPERS,
    loadDetail: async (id) => ({
      paper: PAPERS.find((paper) => paper.id === id),
      pages: [{ page: 1, text: '第一页正文' }, { page: 2, text: '第二页正文' }],
      figures: [1, 2],
      pageCount: 2,
    }),
    loadWords: async (id, page) => ({ page, width: 612, height: 792, words: WORDS, fallback: false }),
    loadGuide: async () => ({
      id: 'p-new',
      card: { what: '这篇讲同位素', method: '用 δ18O', findings: '补给来自季风', limits: '样本少' },
      related: [{ id: 'p-mid', title: '断层滑动速率' }, 'p-old'],
      fromCache: false,
      aiAvailable: true,
    }),
    generateGuide: async () => ({ card: { what: '重新生成的内容' }, related: [] }),
    getTranslations: async () => [{ text: '方法', result: 'method', page: 1 }],
    translate: async () => '方法（method）',
    addTranslation: async () => ({}),
    setRead: async (id, read) => { calls.push(['setRead', id, read]); },
    // 老版 Host 没有 progressPage 字段，只能从 /state 的 progress 兜底合并。
    getProgress: async () => ({ 'p-mid': { page: 3 } }),
    writeback: async () => ({ verifyHint: false, snippet: 'x' }),
    ask: async (text) => { calls.push(['ask', text]); },
    subscribeOpen: (listener) => {
      calls.push(['subscribe', typeof listener]);
      window.__openListener = listener;
      return () => {};
    },
    openPaper: (id, page) => calls.push(['openPaper', id, page]),
    // --- review workbench ---
    searchFulltext: async () => ({
      query: 'cycle', total: 3,
      hits: [
        { id: 'p-new', title: '季风区地下水补给的同位素证据', year: 2023, page: 7, reliability: 'verified', snippet: '…a snippet about cycle skipping in the automat…' },
        { id: 'p-mid', title: '断层滑动速率与应力积累的关系', year: 2021, page: 2, reliability: 'single-pass', snippet: '…second snippet…' },
      ],
    }),
    reviewMatrix: async (payload) => (matrixCalls.push({ payload }), (payload && payload.format && payload.format !== 'json'
      ? { total: 2, format: payload.format, text: 'EXPORTED-' + payload.format }
      : {
        columns: (payload && payload.columns) || ['year', 'title'],
        total: 2,
        rows: [
          { id: 'p-new', year: '2023', firstAuthor: '张伟', title: '季风区地下水补给的同位素证据', journal: '水文地质', reliability: 'verified', summary: '摘要 A' },
          { id: 'p-old', year: '2020', firstAuthor: 'Yang', title: 'Three-dimensional relocation', journal: 'GJI', reliability: 'verified', summary: '摘要 B' },
        ],
      })),
    listNotes: async () => ({
      total: 2,
      notes: [
        { id: 'n-1', paperId: 'p-new', page: 7, quote: '快波方向在台站间呈径向发散', text: '这段是支持径向各向异性的关键观测', tags: ['各向异性'], at: 3 },
        { id: 'n-2', paperId: 'p-mid', page: 2, quote: '滑动速率与应力积累正相关', text: '可用于讨论应变累积', tags: [], at: 2 },
      ],
    }),
    paperOutline: async () => ([
      { level: 1, title: '引言', page: 1 },
      { level: 1, title: '数据与方法', page: 1 },
      { level: 2, title: '剪切波分裂', page: 2 },
      { level: 1, title: '结论', page: 2 },
    ]),
    listAnnotations: async (paperId) => ({
      total: 2,
      annotations: [
        { id: 'h-1', paperId: paperId || 'p-new', page: 1, quote: '同位素示踪', color: 'yellow', note: '这段方法可以直接套到腾冲剖面上', bbox: { xMin: 100, yMin: 200, xMax: 220, yMax: 216 }, at: 2 },
        { id: 'h-2', paperId: paperId || 'p-new', page: 1, quote: 'δ18O 沿剖面变化', color: 'green', note: '', bbox: { xMin: 100, yMin: 240, xMax: 260, yMax: 258 }, at: 3 },
      ],
    }),
    addAnnotation: async (payload) => { calls.push(['addAnnotation', payload]); return { id: 'h-3', at: 9, ...payload }; },
    updateAnnotation: async (id, patch) => { calls.push(['updateAnnotation', id, patch]); return { id, quote: '同位素示踪', page: 1, color: 'red', ...patch }; },
    deleteAnnotation: async (id) => { calls.push(['deleteAnnotation', id]); return { id, deleted: true }; },
    addNote: async (payload) => { calls.push(['addNote', payload]); return { id: 'n-3', ...payload }; },
    // --- 本轮新增 ---
    listShelf: async () => ({ total: 1, shelf: [{ paperId: 'p-mid', label: '', addedAt: 5 }] }),
    toggleShelf: async (paperId, starred) => { calls.push(['toggleShelf', paperId, starred]); return { paperId, starred }; },
    // --- 集合 ---
    listCollections: async () => ({
      collections: [
        { id: 'c-geo', name: '构造地质', parentId: null, color: '', createdAt: 1 },
        { id: 'c-tibet', name: '青藏高原深部', parentId: 'c-geo', color: '', createdAt: 2 },
        { id: 'c-hydro', name: '水文', parentId: null, color: '', createdAt: 3 },
      ],
      items: { 'c-geo': ['p-new'], 'c-tibet': ['p-old'], 'c-hydro': [] },
      counts: { 'c-geo': 1, 'c-tibet': 1, 'c-hydro': 0 },
    }),
    createCollection: async (payload) => {
      calls.push(['createCollection', payload]);
      return { id: 'c-new', name: payload.name, parentId: payload.parentId || null, color: '', createdAt: 9 };
    },
    updateCollection: async (id, patch) => {
      calls.push(['updateCollection', id, patch]);
      return { id, name: patch.name || '改过名', parentId: null, color: '', createdAt: 1 };
    },
    deleteCollection: async (id) => {
      calls.push(['deleteCollection', id]);
      return { id, deletedIds: [id] };
    },
    assignCollections: async (paperId, collectionIds) => {
      calls.push(['assignCollections', paperId, collectionIds]);
      return { paperId, collectionIds };
    },
    findInPaper: async (id, q) => { calls.push(['findInPaper', id, q]); return { query: q, total: 2, hits: [
      { page: 1, count: 3, snippet: '……第一页里出现过的片段……' },
      { page: 2, count: 1, snippet: '……第二页里出现过的片段……' },
    ] }; },
    paperRelated: async (id) => { calls.push(['paperRelated', id]); return {
      id,
      title: '季风区地下水补给的同位素证据',
      backward: [{ id: 'p-mid', title: '断层滑动速率与应力积累的关系', year: 2021, reliability: 'single-pass' }],
      forward: [{ id: 'p-old', title: 'Three-dimensional relocation', year: 2020, reliability: 'verified' }],
      syntheses: [],
    }; },
    paperThumbUrl: (id, page, width) => '/lectero/api/papers/' + id + '/thumb?page=' + page + '&width=' + width,
    updateNote: async (id, patch) => { calls.push(['updateNote', id, patch]); return { id, text: patch.text, tags: [] }; },
    deleteNote: async (id) => { calls.push(['deleteNote', id]); return { id, deleted: true }; },
  };
}

const t = (key) => {
  const dict = registrations.locales.find(([, code]) => code === 'zh')[2];
  return dict[key] ?? key;
};

// ------------------------------------------------------------ library renders
// 旧版前缀的进度数据：升级后第一次读清单应该自动迁移到 dsh-lectero:*。
window.localStorage.setItem('dsh-kb-reader:progress', JSON.stringify({ 'p-legacy': { page: 7, at: 123 } }));
let html = await render(createElement(LibraryPanel, { t, ...makeFace() }));

assert.ok(html.includes('kbr-root'), 'library root missing');
assert.ok(html.includes('kbr-search'), 'search box missing');
assert.ok(html.includes('kbr-today'), 'today card missing');
assert.ok(html.includes('kbr-today-title'), 'today title missing');
assert.ok(html.includes('kbr-row'), 'rows missing');
assert.ok(html.includes('kbr-group'), 'year groups missing');
assert.ok(html.includes('2023'), 'year 2023 group missing');
assert.ok(html.includes('kbr-badge-pdf'), 'pdf badge missing');
assert.ok(html.includes('季风区地下水补给'), 'paper title missing');

// 阅读进度：清单里要直接显示「读到 5 / 12」，并且点行能带着页码打开。
assert.ok(html.includes('kbr-badge-read'), 'reading progress badge missing');
assert.ok(html.includes('读到 5 / 12'), 'progress text should show page 5 of 12');
assert.ok(html.includes('读到 3 / 9'), 'state-based progress should be merged in as fallback');

// 分类导航：智能视图 / 文献库文件夹树 / 我的集合 / 标签云。
assert.ok(html.includes('kbr-nav'), 'category nav missing');
assert.ok(html.includes('kbr-crumb'), 'breadcrumb missing');
const navRow = (label) => findByClass('kbr-nav-row').find((node) => String(node.props.title || '') === label);
const smartRows = findByClass('kbr-nav-row').filter((node) => (
  ['全部文献', '正在阅读', '未读', '核心星标', '未分类'].includes(String(node.props.title || ''))
));
assert.equal(smartRows.length, 5, 'expected 5 smart views');
assert.ok(html.includes('文献库文件夹'), 'folder section missing');
assert.ok(html.includes('我的集合'), 'collections section missing');
assert.ok(html.includes('构造地质'), 'collection name missing');
assert.ok(navRow('topic'), 'folder tree should expose the topic directory');
assert.ok(findByClass('kbr-tagbtn').length >= 1, 'tag cloud missing');

// 智能视图过滤：在读 / 未读。
navRow('正在阅读').props.onClick();
html = await update();
assert.ok(html.includes('kbr-nav-row on'), 'smart view should be active');
assert.ok(html.includes('季风区地下水补给'), 'paper in progress should remain');
assert.ok(html.includes('断层滑动速率'), 'state-based progress paper should also count as reading');
assert.ok(!html.includes('Three-dimensional relocation'), 'finished paper should be filtered out');

navRow('未读').props.onClick();
html = await update();
assert.ok(!html.includes('Three-dimensional relocation'), 'read paper should be filtered out');
assert.ok(html.includes('季风区地下水补给'), 'unread paper should remain');

// 自定义集合过滤：父集合和子集合各看各的。
navRow('全部文献').props.onClick();
await update();
navRow('构造地质').props.onClick();
html = await update();
assert.ok(html.includes('季风区地下水补给'), 'collection member should be listed');
assert.ok(!html.includes('Three-dimensional relocation'), 'non-member should be filtered out');
navRow('青藏高原深部').props.onClick();
html = await update();
assert.ok(html.includes('Three-dimensional relocation'), 'child collection filter missing');
assert.ok(!html.includes('季风区地下水补给'), 'child collection must not leak parent members');

// 文献库文件夹过滤：按 notePath 的目录前缀。
navRow('region').props.onClick();
html = await update();
assert.ok(html.includes('Three-dimensional relocation'), 'folder filter missing');
assert.ok(!html.includes('季风区地下水补给'), 'other directory should be filtered out');

// 标签云：多选 AND，再点一次取消。
navRow('全部文献').props.onClick();
await update();
const tagButton = findByClass('kbr-tagbtn').find((node) => node.props.title === 'isotope');
assert.ok(tagButton, 'tag cloud should list isotope');
tagButton.props.onClick();
html = await update();
assert.ok(html.includes('季风区地下水补给'), 'tag filter should keep matching paper');
assert.ok(!html.includes('Three-dimensional relocation'), 'tag filter should drop non-matching paper');
assert.ok(findByClass('kbr-tagclear').length === 1, 'tag filter should expose a clear button');
findByClass('kbr-tagclear')[0].props.onClick();
html = await update();
assert.ok(!findByClass('kbr-tagclear').length, 'clear button should remove the tag filter');

// 排序：年份旧→新时 2020 排在 2023 前面。
const sortSelect = hostNodes.find((node) => node.type === 'select' && node.props.className === 'kbr-sortsel');
assert.ok(sortSelect, 'sort selector missing');
sortSelect.props.onChange({ target: { value: 'yearAsc' } });
html = await update();
const rowOrder = () => findByClass('kbr-row').map((node) => String(node.props.title || '').split('\n')[0]);
const titlesAsc = rowOrder();
assert.ok(
  titlesAsc.findIndex((title) => title.includes('Three-dimensional')) < titlesAsc.findIndex((title) => title.includes('季风区')),
  'yearAsc sort broken');
// 最近阅读：有 progressAt 的排前面（fake face 只给了 fallback 进度，退回年份排序也不应崩）。
sortSelect.props.onChange({ target: { value: 'recent' } });
html = await update();
assert.ok(html.includes('季风区地下水补给'), 'recent sort should render rows');
sortSelect.props.onChange({ target: { value: 'yearDesc' } });
await update();

// 分组开关：年 → 目录 → 无 → 年。
assert.ok(findByClass('kbr-groupbtn')[0], 'group toggle missing');
findByClass('kbr-groupbtn')[0].props.onClick();
html = await update();
assert.ok(html.includes('按目录'), 'group mode should switch to directories');
assert.ok(html.includes('topic/notes'), 'directory groups missing');
findByClass('kbr-groupbtn')[0].props.onClick();
html = await update();
assert.ok(html.includes('不分组'), 'group mode should switch to none');
assert.equal(findByClass('kbr-group').length, 0, 'un-grouped list should not render group headers');
findByClass('kbr-groupbtn')[0].props.onClick();
html = await update();
assert.ok(html.includes('按年份'), 'group mode should cycle back to years');

// 行内「归类到集合」：弹出勾选框，勾一下就走 assign 接口。
const collectBtn = findByClass('kbr-collectbtn')[0];
assert.ok(collectBtn, 'row collect button missing');
collectBtn.props.onClick({ stopPropagation() {} });
html = await update();
assert.ok(html.includes('kbr-assignrow'), 'assign checkbox list missing');
const assignBoxes = hostNodes.filter((node) => node.type === 'input' && node.props.type === 'checkbox');
assert.ok(assignBoxes.length >= 2, 'expected one checkbox per collection');
assignBoxes[0].props.onChange();
await new Promise((resolve) => setTimeout(resolve, 0));
const assignCall = calls.filter((call) => call[0] === 'assignCollections').pop();
assert.ok(assignCall, 'checkbox should call assignCollections');
assert.equal(assignCall[1], 'p-new', 'assign should carry the row paper id');
assert.ok(Array.isArray(assignCall[2]), 'assign should send the full collection id list');

// 行内摘要预览：不打开 PDF 就能看摘要、作者、期刊和已关联集合。
findByClass('kbr-collectbtn')[0].props.onClick({ stopPropagation() {} });
await update();
const previewBtn = findByClass('kbr-previewbtn')[0];
assert.ok(previewBtn, 'row preview button missing');
previewBtn.props.onClick({ stopPropagation() {} });
html = await update();
assert.ok(html.includes('摘要 A'), 'abstract preview missing');
assert.ok(html.includes('张伟'), 'preview should show authors');
assert.ok(html.includes('构造地质'), 'preview should show associated collections');
previewBtn.props.onClick({ stopPropagation() {} });
await update();

// 集合的增删改：新建、重命名、删除（两步确认）。
const newCollectionBtn = findByClass('kbr-nav-secact').find((node) => node.props['aria-label'] === '新建集合');
assert.ok(newCollectionBtn, 'new-collection button missing');
newCollectionBtn.props.onClick({ stopPropagation() {} });
html = await update();
const collectionInput = hostNodes.find((node) => node.type === 'input' && node.props.className === 'kbr-nav-input');
assert.ok(collectionInput, 'new-collection input missing');
collectionInput.props.onChange({ target: { value: '新课题' } });
html = await update();
hostNodes.find((node) => node.type === 'input' && node.props.className === 'kbr-nav-input')
  .props.onKeyDown({ key: 'Enter', preventDefault() {} });
await new Promise((resolve) => setTimeout(resolve, 0));
html = await update();
assert.ok(calls.some((call) => call[0] === 'createCollection'), 'new collection should reach the host');
assert.ok(html.includes('新课题'), 'created collection should appear in the tree');

const renameBtn = findByClass('kbr-nav-act').find((node) => node.props['aria-label'] === '重命名集合');
assert.ok(renameBtn, 'rename button missing');
renameBtn.props.onClick({ stopPropagation() {} });
html = await update();
hostNodes.find((node) => node.type === 'input' && node.props.className === 'kbr-nav-input')
  .props.onChange({ target: { value: '改过名' } });
hostNodes.find((node) => node.type === 'input' && node.props.className === 'kbr-nav-input')
  .props.onKeyDown({ key: 'Enter', preventDefault() {} });
await new Promise((resolve) => setTimeout(resolve, 0));
html = await update();
assert.ok(calls.some((call) => call[0] === 'updateCollection'), 'rename should reach the host');

const collectionDeleteBtn = findByClass('kbr-nav-act').find((node) => node.props['aria-label'] === '删除集合');
assert.ok(collectionDeleteBtn, 'delete button missing');
collectionDeleteBtn.props.onClick({ stopPropagation() {} });
html = await update();
const collectionConfirmBtn = findByClass('kbr-nav-act').find((node) => node.props['aria-label'] === '删除集合');
assert.ok(collectionConfirmBtn, 'delete confirmation missing');
collectionConfirmBtn.props.onClick({ stopPropagation() {} });
await new Promise((resolve) => setTimeout(resolve, 0));
await update();
assert.ok(calls.some((call) => call[0] === 'deleteCollection'), 'delete confirmation should reach the host');

// 核心参考架：清单行上点一下星就标上，「核心」筛选只看这些。
navRow('全部文献').props.onClick();
await update();
const starBtns = findByClass('kbr-starbtn');
assert.ok(starBtns.length >= 1, 'star button missing from library row');
const starredRows = findByClass('kbr-row').filter((node) => String(node.props.className || '').includes('starred'));
assert.equal(starredRows.length, 1, 'the starred paper should be marked in the list');
await starBtns[0].props.onClick({ stopPropagation() {} });
await new Promise((resolve) => setTimeout(resolve, 0));
html = await update();
const shelfCall = calls.filter((call) => call[0] === 'toggleShelf').pop();
assert.ok(shelfCall, 'star button should reach the host');
assert.equal(shelfCall[1], 'p-new', 'star should carry the paper id of that row');
assert.equal(shelfCall[2], true, 'an unstarred paper should be starred');
// toggle read on the first row
const rows = findByClass('kbr-row');
assert.ok(rows.length >= 1, 'no rows after filter');
rows[0].props.onClick();
await tick();
const openCall = calls.filter((call) => call[0] === 'openPaper').pop();
assert.ok(openCall, 'row click should open paper');
assert.equal(openCall[2], 5, 'row click should resume at the saved page');

const readButtons = findByClass('kbr-readbtn');
const toggle = readButtons.find((node) => /标记已读|取消已读/.test(String(node.props.title)));
assert.ok(toggle, 'read toggle not rendered');
toggle.props.onClick({ stopPropagation() {} });
html = await update();
assert.ok(calls.some((call) => call[0] === 'setRead'), 'toggle should call setRead');
assert.ok(html.includes('kbr-toast'), 'toast should appear after toggle');

// 跨 tab 状态同步：阅读器翻页 / 标记已读 / 星标后走 kbrBus 推给清单，
// 切回清单不该再等一次 /papers 刷新。
const bus = window.__dshLecteroInternals.bus;
assert.ok(bus && typeof bus.emit === 'function', 'state bus missing from internals');
const rowNode = (fragment) => findByClass('kbr-row').find((node) => String(node.props.title || '').includes(fragment));

bus.emit('progress', { id: 'p-mid', page: 9, at: Date.now() });
html = await update();
assert.ok(html.includes('读到 9 / 9'), 'progress event from the reader should update the list');

bus.emit('read', { id: 'p-mid', read: true });
html = await update();
assert.ok(String(rowNode('断层滑动速率').props.className).includes(' done'), 'read event should mark the row done');

bus.emit('star', { paperId: 'p-new', starred: false });
html = await update();
const unstarredRows = findByClass('kbr-row').filter((node) => String(node.props.className || '').includes('starred'));
assert.equal(unstarredRows.length, 1, 'star event should update the star badge without a refresh');

bus.emit('read', { id: 'p-mid', read: false });
await update();

// search
const inputs = hostNodes.filter((node) => node.type === 'input');
const searchInput = inputs.find((node) => String(node.props.placeholder || '').includes('搜索'));
assert.ok(searchInput, 'search input missing');
searchInput.props.onChange({ target: { value: '断层' } });
html = await update();
assert.ok(html.includes('断层滑动速率'), 'search hit missing');
assert.ok(!html.includes('季风区地下水补给'), 'search should narrow the list');
assert.ok(!html.includes('kbr-today'), 'today card hides while searching');

// KbrButton 的 children 是 [图标, 文本] 数组，比文本时先摊平。
const btnText = (node) => {
  const kids = node.props.children;
  const flat = Array.isArray(kids) ? kids : [kids];
  return flat.filter((kid) => typeof kid === 'string').join('');
};

// ------------------------------------------------------------- reader renders
hostNodes.length = 0;
const tabInfo = () => ({ tab: { navigation: { params: { id: 'p-new', page: 1 } } } });
html = await render(createElement(ReaderBody, { t, useTabInfo: tabInfo, ...makeFace() }));

assert.ok(html.includes('kbr-toolbar'), 'toolbar missing');
assert.ok(html.includes('kbr-stage'), 'stage missing');
assert.ok(html.includes('kbr-page-inner'), 'page container missing');
assert.ok(html.includes('/lectero/api/papers/p-new/figure?page=1'), 'figure url missing');
assert.ok(html.includes('kbr-w'), 'word layer missing');
assert.ok(html.includes('kbr-guide'), 'guide card missing');
// The guide defaults to collapsed — one click must reveal its four rows.
assert.ok(!html.includes('用 δ18O'), 'guide body should start collapsed');
const guideHead = findByClass('kbr-guide-head');
assert.equal(guideHead.length, 1, 'guide head missing');
assert.equal(String(guideHead[0].props['aria-expanded']), 'false', 'guide should start collapsed');
guideHead[0].props.onClick();
html = await update();
assert.ok(html.includes('用 δ18O'), 'guide method text missing after expanding');
const facts = findByClass('kbr-fact');
assert.equal(facts.length, 4, 'guide should show 4 fact rows');
assert.ok(html.includes('kbr-chips'), 'related chips missing');
assert.ok(html.includes('kbr-drawer'), 'translation drawer missing');
assert.ok(html.includes('kbr-drawer-count'), 'drawer should show pinned count');

// 底部现在只有一个「标注与笔记」抽屉：笔记与标注在同一个动作流里，
// 分两个抽屉反而要来回切。译文抽屉仍独立（它属于「查词」不属于「标记」）。

// 阅读页现在有笔记与译文两个抽屉（头部按钮同样式），靠图标区分开。
const drawerIcon = (node) => {
  const kids = Array.isArray(node.props.children) ? node.props.children : [node.props.children];
  const icon = kids.find((kid) => kid && kid.props && kid.props.name);
  return icon ? icon.props.name : '';
};
const allDrawerHeads = findByClass('kbr-drawer-head');
assert.equal(allDrawerHeads.length, 2, 'expected an annotations drawer and a translations drawer');
const drawerHead = allDrawerHeads.filter((node) => drawerIcon(node) === 'translate');
assert.equal(drawerHead.length, 1, 'translation drawer head missing');
drawerHead[0].props.onClick();
html = await update();
assert.ok(html.includes('kbr-trans-out'), 'pinned translation body missing');
assert.ok(html.includes('method'), 'existing translation text missing');

// 笔记抽屉：这篇记过的笔记要能在阅读页直接看到，不用切 tab。
// 标注要真的画在页面上：只有清单没有页面高亮，等于没标。
assert.ok(html.includes('kbr-hl'), 'annotation highlight layer missing');
// 颜色只画在当前页上（翻页要换一批），所以按 data-color 属性检查标注层里的那一份。
const hlNodes = findByClass('kbr-hl');
assert.ok(hlNodes.length >= 1, 'expected at least one highlight box on the page');
assert.ok(hlNodes.some((node) => node.props['data-color'] === 'yellow'),
  'annotation colours should survive into the highlight layer');
const notesHead = allDrawerHeads.filter((node) => drawerIcon(node) === 'highlight');
assert.equal(notesHead.length, 1, 'annotations drawer head missing');
assert.ok(html.includes('标注与笔记'), 'annotations drawer label missing');
// 徽标是「标注 + 笔记」的合计，具体数字取决于 fake face 给了几条，
// 所以只断言它出现了且不是空括号。
const annotCount = findByClass('kbr-drawer-count')[0];
assert.ok(annotCount && /^[(]\d+[)]$/.test(String(annotCount.props.children)),
  'annotations drawer should show a total count');

// 打开抽屉：标注与笔记要按页排好，评论要能看见。
notesHead[0].props.onClick();
html = await update();
assert.ok(html.includes('kbr-annot'), 'annotation rows missing after opening the drawer');
assert.ok(html.includes('这段方法可以直接套到腾冲剖面上'), 'annotation comment should render under the quote');
assert.ok(html.includes('同位素示踪'), 'annotation quote missing');
// 复制引用：写综述时真的要引这句话，得能一键拿到「作者, 年, pN」。
const citeBtn = findByClass('kbr-iconbtn').find((node) => node.props.title === '复制引用');
assert.ok(citeBtn, 'copy-citation button missing from annotation row');
await citeBtn.props.onClick();
await new Promise((resolve) => setTimeout(resolve, 0));
const clipboardText = window.__clipboard || '';
assert.ok(clipboardText.includes('p1'), 'citation should carry the page number');

// 整篇导出：一条条复制太慢，写综述时要一次拿走这篇的全部标注。
const exportBtn = findByClass('kbr-annot-export')[0];
assert.ok(exportBtn, 'copy-all button missing from drawer head');
window.__clipboard = '';
await exportBtn.props.onClick();
await new Promise((resolve) => setTimeout(resolve, 0));
const exported = window.__clipboard || '';
assert.ok(exported.includes('p1'), 'export should be grouped by page');
assert.ok(exported.includes('同位素示踪'), 'export should carry the quoted text');
assert.ok(exported.includes('δ18O 沿剖面变化'), 'export should include every annotation');



// page navigation
const nextButton = findByClass('kbr-iconbtn').find((node) => node.props.title === '下一页');
assert.ok(nextButton, 'next page button missing');
nextButton.props.onClick();
html = await update();
assert.ok(html.includes('figure?page=2'), 'should move to page 2');
const pageInput = hostNodes.filter((node) => node.type === 'input').find((node) => node.props.className === 'kbr-pageinput');
assert.ok(pageInput, 'page input missing');
assert.equal(String(pageInput.props.value), '2', 'page input should reflect page 2');

// zoom
const zoomIn = findByClass('kbr-iconbtn').find((node) => node.props.title === '放大');
zoomIn.props.onClick();
html = await update();
assert.ok(html.includes('kbr-zoomlabel'), 'zoom label missing');
const fit = findByClass('kbr-iconbtn').find((node) => node.props.title === '适应宽度');
assert.ok(fit, 'fit button missing');

// selection → bubble menu
const stage = hostNodes.find((node) => typeof node.props.className === 'string' && node.props.className.includes('kbr-stage'));
assert.ok(stage && stage.node, 'stage node not captured');
selection.anchorNode = stage.node;
stage.props.onMouseUp();
html = await update();
assert.ok(html.includes('kbr-bubble'), 'bubble menu should appear after selection');
assert.ok(html.includes('kbr-mark'), 'selection highlight should render');

// 读到一句想留下的：浮条上方五个色块，点一下就该直接落成标注。
// 底部抽屉里也有色块，所以只取浮条那一排（浮条是唯一的 kbr-bubble-colors）。
const bubbleColors = findByClass('kbr-bubble-colors');
assert.equal(bubbleColors.length, 1, 'selection should raise the colour row');
const swatches = Array.isArray(bubbleColors[0].props.children) ? bubbleColors[0].props.children : [];
assert.equal(swatches.length, 5, 'selection should offer five highlight colours');
const beforeHl = calls.filter((call) => call[0] === 'addAnnotation').length;
await swatches[1].props.onClick();
await new Promise((resolve) => setTimeout(resolve, 0));
html = await update();
const hlCall = calls.filter((call) => call[0] === 'addAnnotation').pop();
assert.ok(calls.filter((call) => call[0] === 'addAnnotation').length > beforeHl,
  'picking a colour must create an annotation');
assert.equal(hlCall[1].paperId, 'p-new');
assert.equal(hlCall[1].color, 'red', 'the picked colour must travel to the host');
assert.equal(hlCall[1].quote, '方法', 'annotation must carry the selected text');

// 高亮完选区就清掉了（这是对的：标完还要接着标别的）。要测浮条上的动作，
// 得重新划一次。
stage.props.onMouseUp();
html = await update();
const acts = findByClass('kbr-act');
assert.ok(acts.length >= 5, 'bubble actions missing');
assert.ok(acts.some((node) => node.props.title === '记笔记'), 'note action missing from bubble');

// 划词记笔记：浮条 -> 弹窗 -> 存下去。存的是 quote + 页码 + 自己的话。
const noteAct = acts.find((node) => node.props.title === '记笔记');
assert.ok(noteAct, 'note bubble action missing');
await noteAct.props.onClick();
html = await update();
assert.ok(html.includes('kbr-modcard'), 'note modal should open');
const noteField = hostNodes.find((node) => node.type === 'textarea');
assert.ok(noteField, 'note textarea missing');
noteField.props.onChange({ target: { value: '这段说明了快波方向是径向的' } });
html = await update();
const tagField = hostNodes.find((node) => node.type === 'input' && String(node.props.placeholder || '').includes('标签'));
assert.ok(tagField, 'tag input missing');
tagField.props.onChange({ target: { value: '各向异性, 腾冲' } });
html = await update();
const noteSaveBtn = findByClass('kbr-btn').find((node) => btnText(node) === '保存笔记');
assert.ok(noteSaveBtn, 'note save button missing');
await noteSaveBtn.props.onClick();
await new Promise((resolve) => setTimeout(resolve, 0));
html = await update();
const savedCall = calls.filter((call) => call[0] === 'addNote').pop();
assert.ok(savedCall, 'addNote was not called from the reader');
assert.equal(savedCall[1].paperId, 'p-new');
assert.equal(savedCall[1].quote, '方法');
assert.equal(savedCall[1].page, 2, 'note should carry the current page');
assert.equal(savedCall[1].text, '这段说明了快波方向是径向的');
assert.equal(JSON.stringify(savedCall[1].tags), JSON.stringify(['各向异性', '腾冲']));
assert.ok(!html.includes('kbr-modcard'), 'modal should close after saving');
assert.ok(html.includes('已记下'), 'save toast missing');

// 点页面上已有的高亮：Zotero 的手感是标记就在纸上，改色加话都从那一块出发。
const hlBoxes = findByClass('kbr-hl').filter((node) => typeof node.props.onClick === 'function');
assert.ok(hlBoxes.length >= 1, 'page highlights should be clickable');
await hlBoxes[0].props.onClick({ stopPropagation() {} });
html = await update();
assert.ok(html.includes('kbr-annot'), 'clicking a highlight should open the drawer');
const autoEdit = findByClass('kbr-annot-edit');
assert.equal(autoEdit.length, 1, 'the clicked annotation should open in edit mode');

// translate through the bubble
const translateAct = acts.find((node) => node.props.className.includes('primary') === false);
assert.ok(translateAct, 'translate action missing');
await translateAct.props.onClick();
html = await update();
assert.ok(html.includes('方法（method）'), 'translation result should appear in drawer');
assert.ok(html.includes('kbr-result-card'), 'result card missing');

// 页内查找：开关、命中数、高亮类都要真的渲染出来。
const findBtn = findByClass('kbr-iconbtn').find((node) => node.props.title === '页内查找');
assert.ok(findBtn, 'find button missing');
findBtn.props.onClick();
html = await update();
assert.ok(html.includes('kbr-findbar'), 'find bar should open');

const findInput = hostNodes.filter((node) => node.type === 'input')
  .find((node) => String(node.props.placeholder || '').includes('查找'));
assert.ok(findInput, 'find input missing');
findInput.props.onChange({ target: { value: '方法' } });
html = await update();
assert.ok(html.includes('kbr-findcount'), 'match counter missing');
assert.ok(/class="kbr-w[^"]*\bcur\b/.test(html), 'current match should be highlighted');
assert.ok(html.includes('1/1处匹配'), 'should report exactly one match');

// 没有匹配时要给出「本页没有匹配」，而不是留白。
findInput.props.onChange({ target: { value: 'zzz-not-there' } });
html = await update();
assert.ok(html.includes('本页没有匹配'), 'no-match hint missing');
assert.ok(!/class="kbr-w[^"]*\bcur\b/.test(html), 'stale highlight should be cleared');

// 关闭查找条后词层不能残留高亮。
const closeFind = findByClass('kbr-iconbtn').find((node) => node.props.title === '收起');
assert.ok(closeFind, 'close button missing');
closeFind.props.onClick();
html = await update();
assert.ok(!html.includes('kbr-findbar'), 'find bar should close');
assert.ok(!/class="kbr-w[^"]*\bhit\b/.test(html), 'hit highlight should be cleared');

// 续读：无进度时不应弹「已回到上次读到的第 N 页」，也不该改页码。
assert.ok(!html.includes('已回到上次读到'), 'should not claim resume without saved progress');

// 续读的本地兜底：翻页后 localStorage 里必须留下一份进度。
// 升级兼容：旧前缀进度在第一次读清单时被复制到新前缀，旧值保留。
const migratedProgress = JSON.parse(window.localStorage.getItem('dsh-lectero:progress') || '{}');
assert.equal(migratedProgress['p-legacy']?.page, 7, 'legacy progress should migrate to dsh-lectero:*');
assert.ok(window.localStorage.getItem('dsh-kb-reader:progress'), 'legacy progress should be kept');
const savedRaw = window.localStorage.getItem('dsh-lectero:progress');
assert.ok(savedRaw, 'progress should be cached in localStorage');
const savedAll = JSON.parse(savedRaw);
assert.ok(Object.keys(savedAll).length > 0, 'local progress map should be non-empty');

// 连续滚动：Zotero 读得下去的一半原因就是能一直往下滑。
// 切过去以后所有页要一次性铺在 stage 里，图片交给浏览器惰性加载。
const scrollBtn = findByClass('kbr-iconbtn').find((node) => node.props.title === '连续滚动');
assert.ok(scrollBtn, 'scroll toggle missing from toolbar');
scrollBtn.props.onClick();
html = await update();
assert.ok(/class="kbr-stage scroll"/.test(html), 'stage should switch to continuous scroll');
const scrollPages = findByClass('kbr-spage');
assert.equal(scrollPages.length, 2, 'every page should be laid out in scroll mode');
assert.equal(String(scrollPages[0].props['data-page']), '1');
assert.equal(String(scrollPages[1].props['data-page']), '2');
const lazyImgs = hostNodes.filter((node) => node.type === 'img' && node.props.loading === 'lazy');
assert.equal(lazyImgs.length, 2, 'scroll-mode images must be lazy');
assert.ok(html.includes('kbr-spage-no'), 'page number badge missing in scroll mode');

// 页码仍然认得「当前页」：工具栏的页码框不该变成空。
const scrollInput = hostNodes.filter((node) => node.type === 'input')
  .find((node) => node.props.className === 'kbr-pageinput');
assert.ok(scrollInput, 'page input missing in scroll mode');
assert.equal(String(scrollInput.props.value), '2');

// 切回来还是单页：这是开关，不是单向迁移。
const backBtn = findByClass('kbr-iconbtn').find((node) => node.props.title === '单页模式');
assert.ok(backBtn, 'scroll toggle should offer switching back');
backBtn.props.onClick();
html = await update();
assert.ok(!/class="kbr-stage scroll"/.test(html), 'stage should return to single page');
assert.equal(findByClass('kbr-spage').length, 0, 'scroll pages should be gone');

// 目录：点一下弹出，列出小节与页码；点标题跳到那一页并收起。
const tocBtn = findByClass('kbr-iconbtn').find((node) => node.props.title === '目录');
assert.ok(tocBtn, 'toc button missing from toolbar');
await tocBtn.props.onClick();
await new Promise((resolve) => setTimeout(resolve, 0));
html = await update();
assert.ok(html.includes('kbr-toc'), 'outline panel should open');
const tocRows = findByClass('kbr-toc-row');
assert.equal(tocRows.length, 4, 'every outline entry should be listed');
assert.ok(tocRows.some((node) => node.props['data-level'] === '2'),
  'second-level headings should be indented');
assert.ok(html.includes('剪切波分裂'), 'outline title missing');
// 当前页是第 2 页：第一条落在第 2 页的标题应当被标成当前节。
assert.equal(tocRows.filter((node) => String(node.props.className || '').includes('on')).length, 1,
  'exactly one outline row should be marked current');
const target = tocRows.find((node) => node.props['data-level'] === '1');
target.props.onClick();
html = await update();
assert.ok(!html.includes('kbr-toc'), 'outline should close after jumping');

// 整篇检索：切到「全文」范围后要列出命中页，点一下跳过去。
// 前面测完页内查找已经把查找条收起来了，这里重新打开。
const findBtn2 = findByClass('kbr-iconbtn').find((node) => node.props.title === '页内查找');
assert.ok(findBtn2, 'find button missing when reopening');
await findBtn2.props.onClick();
html = await update();
const scopeChips = findByClass('kbr-findscope')[0];
assert.ok(scopeChips, 'find scope switch missing');
const scopeButtons = Array.isArray(scopeChips.props.children) ? scopeChips.props.children : [];
assert.ok(scopeButtons.length === 2, 'find scope should offer page and whole-paper');
assert.equal(String(scopeButtons[1].props.children), '全文', 'second scope should be whole-paper');
await scopeButtons[1].props.onClick();
html = await update();
const findInput2 = hostNodes.filter((node) => node.type === 'input')
  .find((node) => String(node.props.placeholder || '').includes('整篇'));
assert.ok(findInput2, 'whole-paper find input missing');
findInput2.props.onChange({ target: { value: '同位素' } });
// 先跑一次渲染让 effect 排上 250ms 的防抖定时器，再等它触发。
await update();
await new Promise((resolve) => setTimeout(resolve, 400));
html = await update();
const findCalls = calls.filter((call) => call[0] === 'findInPaper');
assert.ok(findCalls.length >= 1, 'whole-paper search should hit the host');
assert.equal(findCalls.pop()[2], '同位素', 'query should travel to the host');
assert.ok(html.includes('kbr-findhits'), 'whole-paper hit list missing');
const hitRows = findByClass('kbr-findhit');
assert.equal(hitRows.length, 2, 'both hit pages should be listed');
assert.ok(html.includes('第一页里出现过的片段'), 'hit snippet missing');
// 点某一页就该跳过去。
await hitRows[1].props.onClick();
html = await update();
assert.ok(html.includes('figure?page=2'), 'clicking a hit should jump to that page');

// 缩略图条：横着一条，一眼扫全文结构；点缩略图跳到那页。
const thumbsBtn = findByClass('kbr-iconbtn').find((node) => node.props.title === '页面缩略图');
assert.ok(thumbsBtn, 'thumbnail toggle missing from toolbar');
await thumbsBtn.props.onClick();
html = await update();
assert.ok(html.includes('kbr-thumbs'), 'thumbnail strip missing');
const thumbItems = findByClass('kbr-thumb');
assert.equal(thumbItems.length, 2, 'one thumbnail per page');
assert.ok(/\/thumb\?page=1(&amp;|&)width=96/.test(html), 'thumbnail url missing');

// 相关论文：库内引文雪球，点一下能跳到那篇。
const relatedBtn = findByClass('kbr-iconbtn').find((node) => node.props.title === '相关论文');
assert.ok(relatedBtn, 'related toggle missing from toolbar');
await relatedBtn.props.onClick();
await new Promise((resolve) => setTimeout(resolve, 0));
html = await update();
assert.ok(html.includes('kbr-related-panel'), 'related panel missing');
assert.ok(html.includes('断层滑动速率与应力积累的关系'), 'related paper missing');
const relatedItems = findByClass('kbr-related-item');
assert.ok(relatedItems.length >= 1, 'related items missing');
await relatedItems[0].props.onClick();
html = await update();
const relOpen = calls.filter((call) => call[0] === 'openPaper').pop();
assert.ok(relOpen && relOpen[1] === 'p-mid', 'clicking a related paper should open it');

// 专注模式：只留正文，带读卡片与抽屉都收起来。
const focusBtn = findByClass('kbr-iconbtn').find((node) => node.props.title === '专注模式');
assert.ok(focusBtn, 'focus toggle missing from toolbar');
await focusBtn.props.onClick();
html = await update();
assert.ok(html.includes('kbr-reader focus'), 'reader should switch to focus mode');
// 专注模式是「用 CSS 藏起来」，不是把节点从树上摘掉——
// 退出时不用重新挂载，页面滚动位置也就不会丢。
assert.ok(source.includes('.kbr-reader.focus .kbr-guide'), 'focus mode should hide the guide card via CSS');
assert.ok(source.includes('.kbr-reader.focus .kbr-drawer'), 'focus mode should hide the drawers via CSS');
assert.ok(html.includes('kbr-focus-exit'), 'focus mode needs a way out');
await findByClass('kbr-focus-exit')[0].props.onClick();
html = await update();
assert.ok(!html.includes('kbr-reader focus'), 'focus mode should exit');

// 导出 Markdown：写综述要一次拿走整篇的「原文 + 批注」。
const mdBtn = findByClass('kbr-annot-export').find((node) => node.props.title === '导出 Markdown 文件');
assert.ok(mdBtn, 'export-markdown button missing from drawer head');
window.__download = null;
await mdBtn.props.onClick();
await new Promise((resolve) => setTimeout(resolve, 0));
assert.ok(window.__download, 'export markdown should trigger a download');
assert.ok(window.__download.text.includes('## 标注'), 'exported markdown should have an annotation section');
assert.ok(window.__download.text.includes('同位素示踪'), 'exported markdown should carry the quoted text');
assert.ok(window.__download.filename.endsWith('-annotations.md'), 'exported file name should end with .md');
// --------------------------------------------------------- workspace renders
// 侧栏只剩一张入口卡：默认落在「清单」，四个视图都能横切过去。
hostNodes.length = 0;
let wsHtml = await render(createElement(WorkspacePanel, { t, ...makeFace() }));
assert.ok(wsHtml.includes('kbr-ws'), 'workspace root missing');
const wsTabs = findByClass('kbr-ws-tab');
assert.equal(wsTabs.length, 4, 'workspace should expose 4 views');
assert.equal(btnText(wsTabs[0]), '论文清单', 'first view should be the library');
assert.ok(wsHtml.includes('kbr-ws-tab on'), 'exactly one view tab should be active');
assert.ok(wsHtml.includes('kbr-row'), 'library view should render rows by default');
assert.ok(!wsHtml.includes('kbr-rv-tabs'), 'inner review tabs must be hidden inside the workspace');

// 切到「检索」：内层 tab 收起，检索框出现。
for (const [index, probe] of [[1, 'kbr-rv-searchrow'], [2, 'kbr-rv-table'], [3, 'kbr-rv-note']]) {
  findByClass('kbr-ws-tab')[index].props.onClick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await update();
  wsHtml = await update();
  assert.ok(wsHtml.includes(probe), 'view ' + index + ' should render ' + probe);
  assert.ok(!wsHtml.includes('kbr-rv-tabs'), 'inner review tabs must stay hidden in view ' + index);
}

// 切回清单：勾过的选区不该让清单变样（选区只作用于矩阵与导出）。
findByClass('kbr-ws-tab')[0].props.onClick();
await update();
wsHtml = await update();
assert.ok(wsHtml.includes('kbr-row'), 'library view should come back');

// ------------------------------------------------------------ review renders

// 综述工作面：三块面板都要能挂起来，且「检索 → 矩阵 → 笔记」这条链是通的。
let reviewHtml = await render(createElement(ReviewPanel, { t, ...makeFace(), openPaper: (id, page) => calls.push(['openPaper', id, page]) }));
assert.ok(reviewHtml.includes('kbr-rv'), 'review root missing');
assert.ok(reviewHtml.includes('kbr-rv-tabs'), 'review tabs missing');
assert.ok(reviewHtml.includes('检索'), 'search tab label missing');

// 默认在「检索」面，先打字再回车，命中要出现。
const rvSearchInput = findByClass('kbr-input')[0];
assert.ok(rvSearchInput, 'review search input missing');
rvSearchInput.props.onChange({ target: { value: 'cycle' } });
await update();
const goBtn = findByClass('kbr-btn').find((node) => btnText(node) === '检索');
assert.ok(goBtn, 'search submit button missing');
goBtn.props.onClick();
// 一次 await 让 fetch 的 Promise 链跑完。
await new Promise((resolve) => setTimeout(resolve, 0));
await update();
reviewHtml = await update();
assert.ok(reviewHtml.includes('kbr-rv-hit'), 'search hits missing');
assert.ok(reviewHtml.includes('p7'), 'hit page badge missing');

// 点「加入选区」要能进选区（矩阵与检索共享这一份）。
const pickBtn = findByClass('kbr-rv-mini')[0];
assert.ok(pickBtn, 'pick button missing');
pickBtn.props.onClick({ stopPropagation() {} });
await update();

// 切到矩阵面：表格与导出按钮要出现。
const rvTabs = findByClass('kbr-rv-tab');
assert.ok(rvTabs.length >= 3, 'expected at least 3 review tabs');
rvTabs[1].props.onClick();
await new Promise((resolve) => setTimeout(resolve, 0));
await update();
reviewHtml = await update();
assert.ok(reviewHtml.includes('kbr-rv-table'), 'matrix table missing');
assert.ok(reviewHtml.includes('kbr-rv-th-pick'), 'matrix pick column missing');

// 勾选后导出必须带上 ids：不然勾选框就是个谎话（导出还是全量）。
const exportBib = findByClass('kbr-btn').find((node) => btnText(node) === 'BibTeX');
assert.ok(exportBib, 'bibtex button missing');
const beforeExport = matrixCalls.length;
exportBib.props.onClick();
await new Promise((resolve) => setTimeout(resolve, 0));
await update();
const lastExport = matrixCalls[matrixCalls.length - 1];
assert.ok(matrixCalls.length > beforeExport, 'matrix export not called');
assert.ok(Array.isArray(lastExport.payload.ids) && lastExport.payload.ids.length > 0,
  'export must carry the picked ids');

// 导出：MD / CSV / BibTeX 三个按钮都要在，点一下不能抛。
const exportBtns = findByClass('kbr-btn').filter((node) => ['MD', 'CSV', 'BibTeX'].includes(btnText(node)));
assert.equal(exportBtns.length, 3, 'expected MD / CSV / BibTeX export buttons');
exportBtns[0].props.onClick();
await new Promise((resolve) => setTimeout(resolve, 0));
await update();
reviewHtml = await update();
assert.ok(reviewHtml.includes('已复制到剪贴板'), 'export confirmation missing');

// 切到笔记面：列表要出来，页码能点回原文，编辑态能把内容存下去。
const notesTab = findByClass('kbr-rv-tab').find((node) => /笔记/.test(String(node.props.children)));
assert.ok(notesTab, 'notes tab missing');
notesTab.props.onClick();
await new Promise((resolve) => setTimeout(resolve, 0));
await update();
reviewHtml = await update();
assert.ok(reviewHtml.includes('kbr-rv-note'), 'note cards missing');
assert.ok(reviewHtml.includes('径向发散'), 'note quote missing');
assert.ok(reviewHtml.includes('p7'), 'note page badge missing');

// 页码按钮跳回原论文的那一页（笔记面板唯一的出口，断了就等于存进去拿不出来）。
// 摘录栏里标注也在列（它们同样有页码按钮），按页码挑出笔记那条。
const notePageBtn = findByClass('kbr-rv-notepage')
  .find((node) => String(node.props.children) === 'p7');
assert.ok(notePageBtn, 'note page button missing');
const beforeJump = calls.length;
notePageBtn.props.onClick();
assert.deepEqual(calls[calls.length - 1], ['openPaper', 'p-new', 7]);
assert.ok(calls.length > beforeJump, 'note page button did not navigate');

// 编辑 -> 保存：改完的文本必须随 PATCH 送回 Host。
const editBtn = findByClass('kbr-btn').find((node) => btnText(node) === '编辑');
assert.ok(editBtn, 'edit button missing');
editBtn.props.onClick();
await update();
const noteInput = findByClass('kbr-rv-noteinput')[0];
assert.ok(noteInput, 'note editor missing');
noteInput.props.onChange({ target: { value: '重新写的一句话' } });
await update();
const saveBtn = findByClass('kbr-btn').find((node) => btnText(node) === '保存');
assert.ok(saveBtn, 'save button missing');
saveBtn.props.onClick();
await new Promise((resolve) => setTimeout(resolve, 0));
await update();
const savedNote = calls.filter((call) => call[0] === 'updateNote').pop();
assert.ok(savedNote, 'updateNote was not called');
assert.equal(savedNote[2].text, '重新写的一句话');

// 摘录栏同时列标注：写综述时按颜色挑句子，比再读一遍原文快。
assert.ok(reviewHtml.includes('kbr-rv-annotrow'), 'annotations should show up next to notes');
const annotChips = findByClass('kbr-rv-chip');
assert.equal(annotChips.length, 3, 'expected all / highlights / notes filters');
// 只看标注：笔记行必须消失，标注行还在。
const onlyAnnots = annotChips.find((node) => btnText(node) === '标注');
assert.ok(onlyAnnots, 'highlights filter missing');
await onlyAnnots.props.onClick();
reviewHtml = await update();
assert.ok(reviewHtml.includes('kbr-rv-annotrow'), 'highlights should survive the filter');
assert.ok(!reviewHtml.includes('重新写的一句话'), 'notes should be filtered out');
// 颜色筛选：点了黄色点之后只剩黄色那条。
const colorDot = findByClass('kbr-swatch').find((node) => node.props['data-color'] === 'yellow');
assert.ok(colorDot, 'colour filter missing');
await colorDot.props.onClick();
reviewHtml = await update();
assert.ok(reviewHtml.includes('kbr-rv-annotrow'), 'yellow annotation should stay');

// 删笔记前先把筛选还原：上面点了「只看标注」，笔记行此刻不在列表里。
const allChip = findByClass('kbr-rv-chip').find((node) => btnText(node) === '全部');
assert.ok(allChip, 'all filter missing');
await allChip.props.onClick();
const sameDot = findByClass('kbr-swatch').find((node) => node.props['data-color'] === 'yellow');
if (sameDot) await sameDot.props.onClick();
reviewHtml = await update();

// 删除：点一下要把删除请求发出去。
const deleteBtn = findByClass('kbr-iconbtn').find((node) => node.props.title === '删除');
assert.ok(deleteBtn, 'delete button missing');
deleteBtn.props.onClick();
await new Promise((resolve) => setTimeout(resolve, 0));
await update();
assert.ok(calls.some((call) => call[0] === 'deleteNote'), 'deleteNote was not called');

// ------------------------------------------------ PDF v2 toolbar & selection bubble
const pdfParts = window.__dshLecteroInternals.pdf || {};
const PdfToolbar = pdfParts.PdfToolbar;
const PdfSelectionBubble = pdfParts.PdfSelectionBubble;
assert.ok(PdfToolbar && PdfSelectionBubble, 'pdf v2 components not exported');

const noop = () => {};
let toggledScroll = 0;
let toggledRead = 0;
let toggledStar = 0;
const toolbarProps = {
  t, page: 3, pageCount: 9, pageLabels: [], zoomLabel: 100,
  dark: false, rotation: 0, scrollMode: true, focusMode: false,
  tocOpen: false, findOpen: false, thumbsOpen: false, bookmarksOpen: false,
  bookmarkCount: 2, relatedOpen: false, drawerOpen: false, annotCount: 3, hasPdf: true,
  read: false, starred: true,
  onToggleRead: () => { toggledRead += 1; }, onToggleStar: () => { toggledStar += 1; },
  onGoto: noop, onZoomIn: noop, onZoomOut: noop, onToggleToc: noop, onToggleFind: noop,
  onToggleDrawer: noop, onFitWidth: noop, onFitPage: noop, onToggleScroll: () => { toggledScroll += 1; },
  onToggleDark: noop, onRotate: noop, onToggleFocus: noop, onToggleThumbs: noop,
  onToggleBookmarks: noop, onToggleRelated: noop, onOpenPdf: noop,
};
let pdfHtml = await render(createElement(PdfToolbar, toolbarProps));
assert.equal(findByClass('kbr-pdf-tb-row').length, 1, 'pdf toolbar must stay on one row');
assert.equal(findByClass('kbr-pdf-tb-actions').length, 0, 'second toolbar row should be gone');
assert.ok(pdfHtml.includes('kbr-pdf-morewrap'), 'more menu trigger missing');
const moreBtn = findByClass('kbr-iconbtn').find((node) => node.props.title === '更多操作');
assert.ok(moreBtn, 'more button missing');
await moreBtn.props.onClick();
pdfHtml = await update();
const moreItems = findByClass('kbr-pdf-more-item');
assert.ok(moreItems.length >= 9, 'secondary actions should move into the ··· menu, got ' + moreItems.length);
const moreLabel = (node) => {
  const kids = node.props.children;
  const label = Array.isArray(kids) ? kids[1] : null;
  return label && label.props ? String(label.props.children) : '';
};
assert.ok(moreItems.some((node) => moreLabel(node).includes('连续滚动')), 'scroll toggle missing from menu');
assert.ok(moreItems.some((node) => moreLabel(node).includes('缩略图')), 'thumbnails missing from menu');
assert.ok(moreItems.some((node) => moreLabel(node).includes('标记已读')), 'mark-read action missing from menu');
assert.ok(moreItems.some((node) => moreLabel(node).includes('核心参考')), 'star action missing from menu');
const scrollItem = moreItems.find((node) => moreLabel(node).includes('连续滚动'));
await scrollItem.props.onClick();
pdfHtml = await update();
assert.equal(toggledScroll, 1, 'menu item should call the high-frequency handler');
assert.equal(findByClass('kbr-pdf-more-item').length, 0, 'menu should close after picking an item');

const picked = [];
const acted = [];
const modes = [];
const bubbleAnchor = { left: 200, top: 300, bottom: 320, paneLeft: 0, paneWidth: 420 };
const bubbleHtml = await render(createElement(PdfSelectionBubble, {
  t, anchor: bubbleAnchor, busy: false, mode: 'highlight',
  onMode: (mode) => modes.push(mode),
  onPick: (color) => picked.push(color),
  onAction: (action) => acted.push(action),
}));
assert.equal(findByClass('kbr-selbubble').length, 1, 'selection bubble should be one merged layer');
assert.equal(findByClass('kbr-bubble').length, 0, 'old separate bubble must not render');
assert.equal(findByClass('kbr-swatch').length, 5, 'five highlight colours expected');
assert.equal(findByClass('kbr-selbubble-act').length, 4, 'four reading actions expected');
for (const label of ['翻译', '问 AI', '记笔记', '复制']) {
  assert.ok(bubbleHtml.includes(label), 'bubble action missing: ' + label);
}
const bubbleSwatches = findByClass('kbr-swatch');
await bubbleSwatches[3].props.onClick();
assert.equal(picked[0], 'blue', 'clicking a colour must reach the annotation handler');
const bubbleActs = findByClass('kbr-selbubble-act');
await bubbleActs[0].props.onClick();
assert.equal(acted[0], 'translate', 'translate action must reach runAction');
await bubbleActs[3].props.onClick();
assert.equal(acted[1], 'copy', 'copy action must reach runAction');
const bubbleModes = findByClass('kbr-markmode');
assert.ok(bubbleModes.length >= 3, 'mark type switch missing');
await bubbleModes[1].props.onClick();
assert.equal(modes[0], 'underline', 'mark type switch must update mode');

process.stdout.write('render smoke passed\n');

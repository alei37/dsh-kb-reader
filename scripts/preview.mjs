/**
 * Visual preview: renders the real Client half with fake data into standalone
 * HTML, then optionally screenshots it with headless Chrome.
 *
 *   node scripts/preview.mjs            # write HTML + PNGs into ./.preview
 *   node scripts/preview.mjs --no-shot  # HTML only
 *
 * The point is design iteration: the sidebar is narrow (≈400px), so layout,
 * rhythm and contrast can only be judged from real pixels.
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createRenderer } from './lib/min-react.mjs';

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.resolve(ROOT, '.preview');
const TOKENS_LIGHT = '/tmp/tokens-light.css';
const TOKENS_DARK = '/tmp/tokens-dark.css';
const source = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8');

const { React, createElement, render, update, findByClass, hostNodes, setViewportWidth, reset } = createRenderer({ viewportWidth: 400 });

// ---------------------------------------------------------------- load plugin
const captured = { css: '' };
const fakeDocument = {
  head: { appendChild(style) { captured.css += `${style.textContent}\n`; } },
  createElement() {
    return { setAttribute() {}, remove() {}, textContent: '' };
  },
};
const window = {
  innerWidth: 1280,
  __ModuleLoader__: {
    load({ id, factory }) {
      if (id !== 'dsh-lectero') throw new Error(`unexpected module id: ${id}`);
      window.captured = factory(() => React);
    },
  },
  getSelection: () => ({ isCollapsed: true, rangeCount: 0, toString: () => '', removeAllRanges() {} }),
  addEventListener() {},
  removeEventListener() {},
};
const sandbox = {
  window,
  console,
  document: fakeDocument,
  fetch: () => Promise.reject(new Error('network disabled')),
  navigator: { clipboard: { writeText: async () => {} } },
  setTimeout,
  clearTimeout,
  Buffer,
  URL,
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

const registrations = { bodies: [], titles: [], tabs: [], locales: [] };
const ctx = {
  locale: { current: () => 'zh', register: (ns, code, dict) => { registrations.locales.push([ns, code, dict]); return () => {}; } },
  sidebarRightTabs: { register: () => () => {} },
  sidebarRight: { openResource() {} },
  sessions: { scope: () => ({ get: () => ({ send: async () => {} }) }) },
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
window.captured.apply(ctx);
const components = new Map(registrations.bodies.map((body) => [body.options.key, body.component]));
// 侧栏只注册一个「文献库」body，其余面板从 internals 里取。
const panels = window.__dshLecteroInternals.panels;
const WorkspacePanel = panels.WorkspacePanel;
const LibraryPanel = panels.LibraryPanel;
const ReaderBody = panels.ReaderBody;
const ReviewPanel = panels.ReviewPanel;
const t = (key) => registrations.locales.find(([, code]) => code === 'zh')[2][key];

// ------------------------------------------------------------------ fake data
const PAPERS = [
  {
    id: 'p1', title: '季风区浅层地下水补给的同位素证据：以华北平原为例', authors: ['张伟', '李娜', '王强'],
    year: 2023, type: 'article', journal: '水文地质工程地质', tags: ['isotope', 'recharge', 'δ18O'],
    topic: ['地下水'], hasPdf: true, figureCount: 6, read: false, textPages: 12, progressPage: 5,
  },
  {
    id: 'p2', title: '断层滑动速率与应力积累的非线性关系', authors: ['王强', '陈静'], year: 2022,
    type: 'article', journal: '地震学报', tags: ['fault', 'stress'], hasPdf: true, figureCount: 3,
    read: false, textPages: 9, progressPage: 2,
  },
  {
    id: 'p3', title: 'Three-dimensional relocation of the Tengchong volcanic earthquake swarm',
    authors: ['Yang Li', 'Zhao Ming'], year: 2021, type: 'article', journal: 'GJI',
    tags: ['seismology', 'relocation'], hasPdf: false, figureCount: 0, read: true, textPages: 14,
  },
  {
    id: 'p4', title: '基于机器学习的滑坡易发性评价方法对比研究', authors: ['刘洋'], year: 2021,
    type: 'article', journal: '工程地质学报', tags: ['landslide', 'ML'], hasPdf: true, figureCount: 8,
    read: true, textPages: 18,
  },
  {
    id: 'p5', title: 'Deep learning for seismic phase picking: a review', authors: ['Chen Yu'],
    year: 2019, type: 'review', journal: 'SRL', tags: ['DL', 'phase picking'], hasPdf: true,
    figureCount: 5, read: true, textPages: 22,
  },
];

const WORDS = [
  { text: '4.1', xMin: 60, yMin: 120, xMax: 82, yMax: 134 },
  { text: '同位素', xMin: 90, yMin: 120, xMax: 150, yMax: 134 },
  { text: '示踪', xMin: 150, yMin: 120, xMax: 186, yMax: 134 },
  { text: '结果', xMin: 186, yMin: 120, xMax: 222, yMax: 134 },
  { text: '本次', xMin: 60, yMin: 146, xMax: 96, yMax: 160 },
  { text: '研究', xMin: 96, yMin: 146, xMax: 132, yMax: 160 },
  { text: '采集', xMin: 132, yMin: 146, xMax: 168, yMax: 160 },
  { text: '了', xMin: 168, yMin: 146, xMax: 180, yMax: 160 },
  { text: '华北', xMin: 180, yMin: 146, xMax: 216, yMax: 160 },
  { text: '平原', xMin: 216, yMin: 146, xMax: 252, yMax: 160 },
];

// 真实数据：直接从运行中的 Host 抄下来的 150dpi 词框 + 页图，用来验证
// 「词层压不压得准」——这是假数据永远测不出来的部分。
const REAL_DIR = path.join(OUT, 'data');
function realWords() {
  const file = path.join(REAL_DIR, 'words.json');
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8')).data;
}
function realDetail() {
  const file = path.join(REAL_DIR, 'detail.json');
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8')).data;
}
function realPageDataUrl() {
  const png = path.join(REAL_DIR, 'p01.png');
  if (!fs.existsSync(png)) return null;
  return `data:image/png;base64,${fs.readFileSync(png).toString('base64')}`;
}

const GUIDE = {
  card: {
    what: '用氢氧稳定同位素（δ18O、δ2H）识别华北平原浅层地下水的补给来源，区分季风降水入渗与地表水灌溉回归。',
    method: '沿 3 条剖面采集 128 组水样，结合 2019–2022 年降水同位素序列建立当地大气降水线（LMWL），用 MixSIAR 混合模型估算各端元贡献率。',
    findings: '季风期降水贡献约 62%，灌溉回归水约 27%，山前侧向补给仅 11%；δ18O 沿程富集速率与埋深呈显著负相关（r = −0.71）。',
    limits: '样本集中在丰水期，枯水期数据缺失；未考虑包气带蒸发富集，可能高估降水直接补给比例。',
  },
  related: [
    { id: 'p2', title: '断层滑动速率与应力积累的非线性关系' },
    { id: 'p3', title: 'Three-dimensional relocation of the Tengchong swarm' },
  ],
  fromCache: true,
  aiAvailable: true,
};

function makeFace() {
  return {
    loadPapers: async () => PAPERS,
    loadDetail: async (id) => ({
      paper: PAPERS.find((paper) => paper.id === id),
      pages: [{ page: 1, text: '第一页' }, { page: 2, text: '第二页' }],
      figures: [1, 2],
      pageCount: 2,
    }),
    loadWords: async (id, page) => ({ page, width: 612, height: 792, words: WORDS, fallback: false }),
    // 目录：截图里要看到真目录的样子，所以给一份像论文的。
    paperOutline: async () => ([
      { level: 1, title: '1. Introduction', page: 1 },
      { level: 1, title: '2. Geological setting', page: 1 },
      { level: 2, title: '2.1 Tengchong volcanic field', page: 1 },
      { level: 2, title: '2.2 Previous anisotropy studies', page: 2 },
      { level: 1, title: '3. Data and method', page: 2 },
      { level: 2, title: '3.1 Shear-wave splitting', page: 2 },
      { level: 2, title: '3.2 Double-layer inversion', page: 2 },
      { level: 1, title: '4. Results', page: 2 },
      { level: 1, title: '5. Discussion', page: 2 },
      { level: 1, title: '6. Conclusions', page: 2 },
    ]),
    listAnnotations: async () => ({
      total: 3,
      annotations: [
        { id: 'h1', paperId: 'p1', page: 1, quote: 'fast polarization direction is NW–SE', color: 'yellow', note: '与腾冲火山区快波方向一致，可对照表 2。', bbox: { xMin: 120, yMin: 300, xMax: 330, yMax: 316 }, at: 4 },
        { id: 'h2', paperId: 'p1', page: 1, quote: 'δ18O 沿剖面变化', color: 'green', note: '', bbox: { xMin: 128, yMin: 336, xMax: 300, yMax: 352 }, at: 3 },
        { id: 'h3', paperId: 'p1', page: 2, quote: 'two anisotropic layers', color: 'red', note: '双层模型这条要放进方法对比。', bbox: { xMin: 118, yMin: 320, xMax: 320, yMax: 338 }, at: 5 },
      ],
    }),
    addAnnotation: async (payload) => ({ id: 'h-new', ...payload }),
    updateAnnotation: async (id, patch) => ({ id, ...patch }),
    deleteAnnotation: async (id) => ({ id, deleted: true }),

    loadGuide: async () => GUIDE,
    generateGuide: async () => GUIDE,
    getTranslations: async () => [
      { text: '同位素示踪', result: 'isotope tracing', page: 3 },
      { text: '大气降水线', result: 'local meteoric water line (LMWL)', page: 4 },
    ],
    listNotes: async () => ({
      total: 2,
      notes: [
        { id: 'n1', paperId: 'p1', page: 1, quote: '同位素示踪', text: '这一段的示踪思路可以直接用到我的剖面上。', tags: ['方法'], at: 3 },
        { id: 'n2', paperId: 'p1', page: 2, quote: 'δ18O 沿剖面变化', text: '数值要回 150dpi 页核对后再引用。', tags: [], at: 2 },
      ],
    }),
    addNote: async (payload) => ({ id: 'n-new', ...payload }),
    updateNote: async (id, patch) => ({ id, text: patch.text, tags: [] }),
    deleteNote: async (id) => ({ id, deleted: true }),
    translate: async (text) => `${text} → 同位素示踪（isotope tracing）`,
    addTranslation: async () => ({}),
    setRead: async () => {},
    setProgress: async () => {},
    getProgress: async () => ({}),
    writeback: async () => ({ verifyHint: true }),
    ask: async () => {},
    // --- 本轮新增：整篇检索 / 缩略图 / 相关论文 / 核心参考架 ---
    findInPaper: async (id, q) => ({
      query: q, total: 3,
      hits: [
        { page: 1, count: 4, snippet: '…the fast polarization direction is NW–SE, consistent with the regional stress field…' },
        { page: 2, count: 2, snippet: '…both stations show a radial pattern of the fast wave, which we interpret as…' },
        { page: 3, count: 1, snippet: '…anisotropy parameters are listed in Table 2 for comparison with previous studies…' },
      ],
    }),
    paperThumbUrl: (id, page, width) => '/lectero/api/papers/' + id + '/thumb?page=' + page + '&width=' + width,
    paperRelated: async (id) => ({
      id,
      title: 'Tengchong 3-D relocation',
      backward: [
        { id: 'a', title: 'Shear-wave splitting in the Tengchong volcanic field', year: 2016, reliability: 'verified' },
        { id: 'b', title: 'Crustal anisotropy beneath southwestern Yunnan', year: 2013, reliability: 'single-pass' },
      ],
      forward: [
        { id: 'c', title: 'A review of shear-wave splitting in Chinese hotspots', year: 2023, reliability: 'verified' },
      ],
      syntheses: [
        { id: 'd', title: '地震各向异性综述', year: 2025, reliability: 'derived' },
      ],
    }),
    listShelf: async () => ({ total: 1, shelf: [{ paperId: 'p2', label: '', addedAt: 9 }] }),
    toggleShelf: async () => ({}),
    // Zotero 迁移向导（截图用假数据，不碰真实 Zotero）
    scanZotero: async () => ({
      zoteroDir: '/home/ljl/Zotero', found: true,
      stats: { papers: 187, withPdf: 157, collections: 21, annotations: 46, notes: 132, trash: 0 },
      collections: [
        { key: 'ROOT', name: '构造与各向异性', parentKey: null, itemCount: 42 },
        { key: 'C1', name: '剪切波分裂', parentKey: 'ROOT', itemCount: 18 },
        { key: 'C2', name: '接收函数', parentKey: 'ROOT', itemCount: 7 },
        { key: 'PROG', name: '程序', parentKey: null, itemCount: 2 },
      ],
      collectionTree: [],
    }),
    startZoteroImport: async () => ({ jobId: 'preview-job' }),
    zoteroStatus: async () => ({
      jobId: 'preview-job', status: 'done', total: 187, processed: 187,
      imported: 180, skipped: 7, failed: 0, errors: [],
      summary: { pdfs: 150, annotations: 46, collections: 21 },
    }),
    subscribeOpen: () => () => {},
    openPaper: () => {},
  };
}

// 无 PDF 论文（169/607 篇只有题录+摘要）：reader 走摘要视图而不是空白页。
const NO_PDF_PAPER = {
  id: 'p-nopdf',
  title: 'Evaluation of anisotropy by shear-wave splitting.',
  authors: ['Crampin, S.'],
  year: 1985,
  type: 'article',
  journal: 'Geophysics, 50, 142–152',
  doi: '10.1190/1.1441824',
  topic: ['anisotropy', 'splitting', 'crustal', 'theory'],
  summary: '题录级,Geophysics 50, 142-152(1985)。无 PDF,仅出版方摘要 ⇒ 可信度 derived ⇒ 数值不引用。\n'
    + '摘要自述:三维剪切波列偏振携带岩石内部结构信息,可含裂缝取向信息;因自由面干涉,信息通常无法从地表记录恢复。\n'
    + '只有在合成三分量垂直剖面中,某些情况的分裂才可直接读出垂直裂缝走向。',
  source: null,
  hasPdf: false,
  figureCount: 0,
  textPages: 0,
  read: false,
};

function makeNoPdfFace() {
  return {
    ...makeFace(),
    loadDetail: async () => ({ paper: NO_PDF_PAPER, pages: [], figures: [], pageCount: 0 }),
    loadWords: async (id, page) => ({ page, width: 1000, height: 1400, words: [], fallback: true }),
    loadGuide: async () => ({ card: null, related: [], fromCache: false, aiAvailable: true }),
    getTranslations: async () => [],
  };
}

// 真实论文（2020-yang-li-tengchong-3d-relocation）：356 个词框 + 真 150dpi 页图。
function makeReviewFace() {
  return {
    ...makeFace(),
    searchFulltext: async () => ({
      query: 'cycle skipping', total: 268, terms: ['cycle', 'skipping'],
      hits: [
        { id: '2011-mcmahon-automation-shear-wave-splitting-yellowstone', title: 'Automation of shear-wave splitting analysis for single- and multi-layer anisotropic media', year: 2011, page: 25, reliability: 'verified', score: 10, snippet: '…that the majority of the N measurements on these events resulted from cycle skipping, and more than 20% of the measurements did not fall into more than one time bin…' },
        { id: '2010-savage-automatic-sws-measurement-ruapehu', title: 'Automatic SWS measurements at Ruapehu volcano', year: 2010, page: 6, reliability: 'verified', score: 9.5, snippet: '…narrow band filters should be avoided because they can lead to cycle skipping…' },
        { id: '2004-teanby-automation-of-shear-wave-splitting-measu', title: 'Automation of shear wave splitting analysis', year: 2004, page: 12, reliability: 'single-pass', score: 8.2, snippet: '…cluster analysis is used to reject cycle skipping by comparing the two grids…' },
      ],
    }),
    reviewMatrix: async (payload) => ({
      columns: (payload && payload.columns) || ['year', 'firstAuthor', 'title', 'journal', 'reliability', 'summary'],
      total: 6,
      rows: [
        { id: 'a', year: '2024', firstAuthor: 'Zhao', title: 'Major methods of seismic anisotropy', journal: 'Earth-Science Reviews', reliability: 'verified', summary: '系统梳理四条观测路线的前提与失效模式，指出跨路线比较 δt 必须先对齐频带。' },
        { id: 'b', year: '2021', firstAuthor: 'Wang', title: 'Near-source S splitting in Tengchong', journal: 'GJI', reliability: 'verified', summary: '1761 个结果筛出 593 个 A/B 级样本，δt 0.02–0.37 s，快波方向径向发散。' },
        { id: 'c', year: '2020', firstAuthor: 'Wang', title: 'Thesis: shear-wave splitting in Tengchong', journal: 'PhD thesis', reliability: 'verified', summary: '近震 S 与 Pms 两套结果并列，快波方向按东西分带解释。' },
        { id: 'd', year: '2015', firstAuthor: 'Castellazzi', title: 'SWS splitting at Ruapehu', journal: 'GJI', reliability: 'verified', summary: '合成算例显示 cycle skipping 可不改 φ 只改 δt（差 T/2），只查 φ 抓不到。' },
        { id: 'e', year: '2010', firstAuthor: 'Savage', title: 'Automatic SWS measurement, Ruapehu', journal: 'JGR', reliability: 'verified', summary: 'MFAST 自动 vs 人工：88/212 通过筛选，φ 差 <25° 占 99%。' },
        { id: 'f', year: '2004', firstAuthor: 'Teanby', title: 'Automation of shear wave splitting analysis', journal: 'GJI', reliability: 'single-pass', summary: '谱聚类扩展 Silver & Chan 网格搜索。' },
      ],
    }),
    listNotes: async () => ({
      total: 5,
      notes: [
        { id: 'n1', paperId: '2021-wang-tengchong-near-source-s-splitting', page: 7, quote: '1761 个原始结果中筛出 593 个 A/B 级样本，δt 落在 0.02–0.37 s。', text: '这是全书最干净的一批近震 δt，比较时要用这一组，不要用早期的 0.1–0.2 s。', tags: ['δt', '腾冲'], at: 6 },
        { id: 'n2', paperId: '2011-mcmahon-automation-shear-wave-splitting-yellowstone', page: 25, quote: 'the majority of the N measurements on these events resulted from cycle skipping', text: '自动化流程最大的失效模式是 cycle skipping：换带通就可能换结果。写方法部分要提。', tags: ['方法', '失效模式'], at: 5 },
        { id: 'n3', paperId: '2020-wang-thesis-shear-wave-splitting-tengchong', page: 52, quote: '近震 S 与 Pms 两套结果并列，快波方向按东西分带解释。', text: '和 2021-wang 的「径向发散」不是同一批事件窗，两个 φ 不能直接相减 —— 这是分歧的根源。', tags: ['分歧'], at: 4 },
        { id: 'n4', paperId: '2004-teanby-automation-of-shear-wave-splitting-measu', page: 12, quote: 'cluster analysis is used to reject cycle skipping by comparing the two grids', text: '谱聚类判据的原始出处，引用时要给这一页而不是综述页。', tags: ['方法'], at: 3 },
        { id: 'n5', paperId: '2010-savage-automatic-sws-measurement-ruapehu', page: 6, quote: 'narrow band filters should be avoided because they can lead to cycle skipping', text: '这条是实操建议，可以直接进「方法注意事项」。', tags: [], at: 2 },
      ],
    }),
    addNote: async (payload) => ({ id: 'n-new', ...payload }),
    updateNote: async (id, patch) => ({ id, text: patch.text, tags: [] }),
    deleteNote: async (id) => ({ id, deleted: true }),
  };
}

function makeRealFace() {
  return {
    ...makeFace(),
    loadDetail: async () => realDetail(),
    loadWords: async (id, page) => {
      const data = realWords();
      return { ...data, page };
    },
    loadGuide: async () => ({
      card: {
        what: '用双差重定位腾冲火山群地震序列，给出三维震源分布。',
        method: '手工拾取 P/S 到时 + 双差算法反演，速度模型分层。',
        findings: '震群集中在 5–12 km，与地壳低速体吻合。',
        limits: '台站分布不均，西侧约束弱。',
      },
      related: [],
      fromCache: true,
      aiAvailable: true,
    }),
    getTranslations: async () => [],
  };
}

function withRealFigure(html) {
  const uri = realPageDataUrl();
  if (!uri) return html;
  return html.replace(/\/lectero\/api\/papers\/[^"]*\/figure\?page=\d+/g, uri);
}

// ------------------------------------------------------------- mock page image
function mockPageSvg(width, height) {
  const lines = [];
  let y = 118;
  const widths = [0.9, 0.86, 0.92, 0.7, 0.88, 0.94, 0.82, 0.9, 0.55];
  for (let para = 0; para < 5; para += 1) {
    for (const ratio of widths) {
      lines.push(`<rect x="60" y="${y}" width="${(width - 120) * ratio}" height="7" rx="3" fill="#d7dbe0"/>`);
      y += 17;
    }
    y += 12;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
<rect width="${width}" height="${height}" fill="#ffffff"/>
<text x="60" y="74" font-family="Noto Serif CJK SC, serif" font-size="21" font-weight="700" fill="#1a1d21">4 结果与讨论</text>
<rect x="60" y="92" width="200" height="8" rx="4" fill="#c3c9d1"/>
${lines.join('\n')}
<rect x="60" y="${y + 8}" width="${width - 120}" height="150" rx="6" fill="#f2f5f9" stroke="#dde3ea"/>
<rect x="${width * 0.3}" y="${y + 40}" width="${width * 0.4}" height="86" rx="4" fill="#cfd8e4"/>
<text x="${width / 2}" y="${y + 176}" font-family="Noto Sans CJK SC, sans-serif" font-size="11" fill="#6b7280" text-anchor="middle">图 4  δ18O 沿剖面变化</text>
</svg>`;
}

function withMockFigure(html) {
  const svg = mockPageSvg(612, 792);
  const dataUri = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
  return html.replace(/\/lectero\/api\/papers\/[^"]*\/figure\?page=\d+/g, dataUri);
}

// ------------------------------------------------------------------- documents
const HOST_CSS = `
html, body { margin: 0; padding: 0; background: var(--page-bg); }
body { font-family: "Noto Sans CJK SC", "Segoe UI", system-ui, sans-serif; }
.kbr-host {
  width: var(--host-w); height: var(--host-h);
  display: flex; overflow: hidden;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l3);
  border-radius: 10px;
}
.kbr-host > * { flex: 1; min-width: 0; }
`;

function documentHtml({ theme, css, body, width, height }) {
  const tokens = fs.existsSync(theme === 'dark' ? TOKENS_DARK : TOKENS_LIGHT)
    ? fs.readFileSync(theme === 'dark' ? TOKENS_DARK : TOKENS_LIGHT, 'utf8')
    : '';
  const tokenFix = theme === 'dark'
    ? 'body { --dsw-font-family: "Noto Sans CJK SC", system-ui, sans-serif; }'
    : 'body { --dsw-font-family: "Noto Sans CJK SC", system-ui, sans-serif; }';
  const pageBg = theme === 'dark' ? '#0b0c0e' : '#eceef1';
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<style>
:root { color-scheme: ${theme}; }
body { --page-bg: ${pageBg}; }
${tokens}
${tokenFix}
:root { --host-w: ${width}px; --host-h: ${height}px; }
${HOST_CSS}
${css}
</style></head>
<body${theme === 'dark' ? ' data-ds-dark-theme' : ''}>
<div class="kbr-host">${body}</div>
</body></html>`;
}

// 词层对齐调试：把透明文字框画出来，用于核对 pdftotext 词框 ↔ 150dpi 页图 的换算。
const WORD_DEBUG_CSS = `
.kbr-w { outline: 1px solid rgba(220,38,38,.55); background: rgba(255,0,0,.05); color: transparent; }
.kbr-w:hover { background: rgba(220,38,38,.25); }
`;

// ----------------------------------------------------------------------- main
async function shoot(htmlPath, pngPath, width, height) {
  await execFileAsync('google-chrome', [
    '--headless', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
    '--force-device-scale-factor=2',
    // The plugin uses short entry animations (kbr-pop / kbr-rise). Without a
    // virtual time budget the screenshot can land on the first animation
    // frame, which makes correctly-styled overlays look half-transparent.
    '--virtual-time-budget=1500',
    '--run-all-compositor-stages-before-draw',
    `--window-size=${width},${height}`,
    `--screenshot=${pngPath}`,
    `file://${htmlPath}`,
  ], { timeout: 120000 }).catch((error) => {
    if (!fs.existsSync(pngPath)) throw error;
  });
}

async function main() {
  const noShot = process.argv.includes('--no-shot');
  fs.mkdirSync(OUT, { recursive: true });
  const shots = [];

  // Each width needs its own render pass: the mini renderer fakes
  // `clientWidth` from a viewport value, and the reader derives its fit scale
  // from the measured stage width. Rendering once and reusing the markup
  // would show a 400px pane scaled as if it were 820px wide.
  /** Click a class-matched host node, then let the render loop settle. */
  async function click(className, options = {}) {
    const nodes = findByClass(className);
    const target = options.first === false ? nodes[0] : nodes[0];
    if (!target) throw new Error(`no host node with class ${className}`);
    const handler = target.props.onClick || target.props.onMouseDown;
    if (!handler) throw new Error(`no click handler on ${className}`);
    await handler({ preventDefault() {}, stopPropagation() {}, target: target.props, currentTarget: target.props });
    return update();
  }

  async function renderAt(width, element, { select = false, after = null } = {}) {
    setViewportWidth(width);
    reset();
    let markup = await render(element);
    let selected = false;
    if (after) markup = await after({ click, hostNodes, findByClass, update });
    if (select) {
      const stage = hostNodes.find((node) => typeof node.props.className === 'string' && node.props.className.includes('kbr-stage'));
      const fakeStageNode = stage.node;
      window.getSelection = () => ({
        isCollapsed: false,
        rangeCount: 1,
        anchorNode: fakeStageNode,
        toString: () => '同位素示踪',
        getRangeAt: () => ({
          commonAncestorContainer: fakeStageNode,
          getBoundingClientRect: () => ({ left: 120, top: 300, width: 60, height: 16, bottom: 316 }),
        }),
        removeAllRanges() {},
      });
      await stage.props.onMouseUp();
      markup = await update();
      selected = true;
    }
    return { markup, selected };
  }

  const libraryTree = () => createElement(LibraryPanel, { t, ...makeFace() });
  const noPdfTree = () => createElement(ReaderBody, {
    t,
    useTabInfo: () => ({ tab: { navigation: { params: { id: 'p-nopdf', page: 1 } } } }),
    ...makeNoPdfFace(),
  });
  const readerTree = () => createElement(ReaderBody, {
    t,
    useTabInfo: () => ({ tab: { navigation: { params: { id: 'p1', page: 1 } } } }),
    ...makeFace(),
  });

  const realTree = () => createElement(ReaderBody, {
    t,
    useTabInfo: () => ({ tab: { navigation: { params: { id: '2020-yang-li-tengchong-3d-relocation', page: 1 } } } }),
    ...makeRealFace(),
  });

  // 真实词框对齐检查：如果 px 换算错了，词层会整体偏移，肉眼一眼可见。
  const real400 = withRealFigure((await renderAt(400, realTree())).markup + '');
  const real620 = withRealFigure((await renderAt(620, realTree())).markup + '');

  const library400 = (await renderAt(400, libraryTree())).markup + '';
  const reader400 = withMockFigure((await renderAt(400, readerTree())).markup + '');
  const reader340 = withMockFigure((await renderAt(340, readerTree())).markup + '');
  const reader620 = withMockFigure((await renderAt(620, readerTree())).markup + '');
  const selection400 = withMockFigure((await renderAt(400, readerTree(), { select: true })).markup + '');
  const selection620 = withMockFigure((await renderAt(620, readerTree(), { select: true })).markup + '');

  // 无 PDF 论文：摘要/题录视图（不能是空白页）。
  const abs400 = (await renderAt(400, noPdfTree())).markup + '';

  // Guide card expanded (its 4 rows are the densest block in the reader).
  const guide400 = withMockFigure((await renderAt(400, readerTree(), {
    after: ({ click }) => click('kbr-guide-head'),
  })).markup + '');

  // Translation drawer open with a pinned item + a pending result card.
  const drawer400 = withMockFigure((await renderAt(400, readerTree(), {
    after: async ({ click }) => click('kbr-drawer-head'),
  })).markup + '');

  // 记笔记弹窗，走用户的真实路径：划词 -> 点「记笔记」。
  const modal400 = withMockFigure((await renderAt(400, readerTree(), {
    select: true,
    after: null,
  })).markup + '');
  const modalMulti400 = withMockFigure((await renderAt(400, readerTree(), {
    after: async ({ click }) => {
      const stage = hostNodes.find((node) => typeof node.props.className === 'string' && node.props.className.includes('kbr-stage'));
      const fakeStageNode = stage.node;
      window.getSelection = () => ({
        isCollapsed: false, rangeCount: 1, anchorNode: fakeStageNode,
        toString: () => '同位素示踪',
        getRangeAt: () => ({
          commonAncestorContainer: fakeStageNode,
          getBoundingClientRect: () => ({ left: 120, top: 300, width: 60, height: 16, bottom: 316 }),
        }),
        removeAllRanges() {},
      });
      await stage.props.onMouseUp();
      await update();
      const buttons = findByClass('kbr-act').filter((node) => node.props.title === '记笔记');
      await buttons[0].props.onClick();
      return update();
    },
  })).markup + '');

  // 阅读页底部的笔记抽屉：记完一句不切 tab 就能看见。
  let notesDrawer400 = (await renderAt(400, readerTree(), {
    after: async ({ findByClass, update }) => {
      // 抽屉头是按钮，图标是 note 的那个。
      const head = findByClass('kbr-drawer-head').find((node) => {
        const kids = Array.isArray(node.props.children) ? node.props.children : [node.props.children];
        const icon = kids.find((kid) => kid && kid.props && kid.props.name);
        return icon && icon.props.name === 'highlight';
      });
      if (!head) throw new Error('notes drawer head not found');
      await head.props.onClick();
      for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
      return update();
    },
  })).markup + '';
  notesDrawer400 = withMockFigure(notesDrawer400);

  // 页内查找：窄侧栏下这条 bar 不能把工具条挤坏。
  let find400 = (await renderAt(400, readerTree(), {
    after: async ({ findByClass, update }) => {
      const buttons = findByClass('kbr-iconbtn').filter((node) => node.props['aria-label'] === '页内查找');
      if (!buttons.length) throw new Error('find button not found');
      await buttons[0].props.onClick();
      await update();
      const input = findByClass('kbr-input').find((node) => String(node.props.placeholder || '').includes('查找'));
      if (!input) throw new Error('find input not found');
      await input.props.onChange({ target: { value: '同位素' } });
      return update();
    },
  })).markup + '';
  find400 = withMockFigure(find400);

  // 目录浮层：窄侧栏下它必须压在页面上，而不是把页面挤窄。
  let toc400 = (await renderAt(400, readerTree(), {
    after: async ({ findByClass, update }) => {
      const btn = findByClass('kbr-iconbtn').find((node) => node.props['aria-label'] === '目录' || node.props.title === '目录');
      if (!btn) throw new Error('toc button not found');
      await btn.props.onClick();
      for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
      return update();
    },
  })).markup + '';
  toc400 = withMockFigure(toc400);

  // 连续滚动：一屏里要看到两页交界的缝和页码角标。
  let scroll400 = (await renderAt(400, readerTree(), {
    after: async ({ findByClass, update }) => {
      const btn = findByClass('kbr-iconbtn').find((node) => node.props.title === '连续滚动');
      if (!btn) throw new Error('scroll toggle not found');
      await btn.props.onClick();
      for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
      return update();
    },
  })).markup + '';
  scroll400 = withMockFigure(scroll400);

  // 整篇检索：切到「全文」范围后的命中列表（每行 pN + 片段）。
  let findPaper400 = (await renderAt(400, readerTree(), {
    after: async ({ findByClass, update }) => {
      const btn = findByClass('kbr-iconbtn').find((node) => node.props.title === '页内查找');
      await btn.props.onClick();
      await update();
      const scope = findByClass('kbr-findscope')[0];
      const chips = Array.isArray(scope.props.children) ? scope.props.children : [];
      await chips[1].props.onClick();
      await update();
      const input = findByClass('kbr-input').find((node) => String(node.props.placeholder || '').includes('整篇'));
      await input.props.onChange({ target: { value: 'fast polarization direction' } });
      await update();
      // 全文检索有 250ms 防抖：等它真的发出去、把命中列表填上。
      await new Promise((resolve) => setTimeout(resolve, 500));
      for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
      return update();
    },
  })).markup + '';
  findPaper400 = withMockFigure(findPaper400);

  // 页面缩略图条：横着一条，一眼扫全文结构。
  let thumbs400 = (await renderAt(400, readerTree(), {
    after: async ({ findByClass, update }) => {
      const btn = findByClass('kbr-iconbtn').find((node) => node.props.title === '页面缩略图');
      await btn.props.onClick();
      for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
      return update();
    },
  })).markup + '';
  thumbs400 = withMockFigure(thumbs400);

  // 相关论文浮层：库内引文雪球，三组关系。
  let related400 = (await renderAt(400, readerTree(), {
    after: async ({ findByClass, update }) => {
      const btn = findByClass('kbr-iconbtn').find((node) => node.props.title === '相关论文');
      await btn.props.onClick();
      for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
      return update();
    },
  })).markup + '';
  related400 = withMockFigure(related400);

  // 专注模式：只剩正文。
  let focus400 = (await renderAt(400, readerTree(), {
    after: async ({ findByClass, update }) => {
      const btn = findByClass('kbr-iconbtn').find((node) => node.props.title === '专注模式');
      await btn.props.onClick();
      await update();
      return update();
    },
  })).markup + '';
  focus400 = withMockFigure(focus400);
  // 大库分页：600+ 篇时不该一次铺满，末尾要出现「已显示 N / M」+ 显示更多。
  const manyPapers = Array.from({ length: 340 }, (_, index) => ({
    ...PAPERS[index % PAPERS.length],
    id: `bulk-${index}`,
    title: `第 ${index + 1} 篇：${PAPERS[index % PAPERS.length].title}`,
    year: 1990 + (index % 34),
    read: index % 3 === 0,
  }));
  const libraryMore400 = (await renderAt(400, createElement(LibraryPanel, {
    t, ...makeFace(), loadPapers: async () => manyPapers,
  }))).markup + '';

  // Library empty state (search that matches nothing).
  const libraryEmpty400 = (await renderAt(400, libraryTree(), {
    after: async ({ findByClass, update }) => {
      const input = findByClass('kbr-input')[0];
      await input.props.onChange({ target: { value: 'zzzz-no-such-paper' } });
      return update();
    },
  })).markup + '';

  // Zotero 迁移向导：入口按钮 -> 扫描预览 -> 选项 -> 完成摘要。
  const buttonByText = (nodes, text) => nodes.find((node) => {
    const kids = Array.isArray(node.props.children) ? node.props.children : [node.props.children];
    return kids.filter((kid) => typeof kid === 'string').join('') === text;
  });
  const openWizard = async (extra) => renderAt(400, libraryTree(), {
    after: async ({ findByClass, update }) => {
      const open = buttonByText(findByClass('kbr-btn'), '从 Zotero 导入');
      if (!open) throw new Error('zotero import button not found');
      await open.props.onClick();
      for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
      await update();
      if (extra) await extra({ findByClass, update });
      return update();
    },
  });
  const wizardStep1 = (await openWizard()).markup + '';
  const wizardStep2 = (await openWizard(async ({ findByClass, update }) => {
    const next = buttonByText(findByClass('kbr-btn'), '下一步');
    if (!next) throw new Error('wizard next button not found');
    await next.props.onClick();
    return update();
  })).markup + '';
  const wizardStep3 = (await openWizard(async ({ findByClass, update }) => {
    const next = buttonByText(findByClass('kbr-btn'), '下一步');
    await next.props.onClick();
    await update();
    const start = buttonByText(findByClass('kbr-btn'), '开始迁移');
    if (!start) throw new Error('wizard start button not found');
    await start.props.onClick();
    for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    return update();
  })).markup + '';

  // Library loading skeleton: never resolve loadPapers.
  const libraryLoading400 = (await renderAt(400, createElement(LibraryPanel, {
    t,
    ...makeFace(),
    loadPapers: () => new Promise(() => {}),
  }))).markup + '';

  // 「文献库」工作台：清单 / 检索 / 矩阵 / 笔记四个视图各截一张。
  // 侧栏里看到的就是这个组件，内层 tab 条是收起的（视图由外层切）。
  const wsTree = () => createElement(WorkspacePanel, { t, ...makeReviewFace(), openPaper: () => {} });
  const wsTab = (findByClass, label) => findByClass('kbr-ws-tab').find((node) => {
    const kids = Array.isArray(node.props.children) ? node.props.children : [node.props.children];
    return kids.filter((kid) => typeof kid === 'string').join('') === label;
  });
  const reviewTree = () => createElement(ReviewPanel, { t, ...makeReviewFace(), openPaper: () => {} });
  const reviewSearch400 = (await renderAt(400, wsTree(), {
    after: async ({ findByClass, update }) => {
      await wsTab(findByClass, '检索').props.onClick();
      await update();
      const input = findByClass('kbr-input')[0];
      await input.props.onChange({ target: { value: 'cycle skipping' } });
      await update();
      const go = findByClass('kbr-btn').find((node) => {
        const kids = Array.isArray(node.props.children) ? node.props.children : [node.props.children];
        return kids.filter((kid) => typeof kid === 'string').join('') === '检索';
      });
      await go.props.onClick();
      return update();
    },
  })).markup + '';

  const reviewMatrix400 = (await renderAt(400, wsTree(), {
    after: async ({ findByClass, update }) => {
      await wsTab(findByClass, '矩阵').props.onClick();
      for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
      return update();
    },
  })).markup + '';

  // 矩阵里勾几行，看「选区 N」与导出按钮提示在窄栏里的排布。
  const reviewMatrixPicked400 = (await renderAt(400, wsTree(), {
    after: async ({ findByClass, update }) => {
      await wsTab(findByClass, '矩阵').props.onClick();
      for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
      await update();
      const inputs = hostNodes.filter((node) => node.type === 'input' && node.props.type === 'checkbox');
      for (const box of inputs.slice(0, 3)) await box.props.onChange({ target: { checked: true } });
      return update();
    },
  })).markup + '';

  const reviewNotes400 = (await renderAt(400, wsTree(), {
    after: async ({ findByClass, update }) => {
      await wsTab(findByClass, '摘录与笔记').props.onClick();
      // 列表是异步拉的：多等几轮 tick，否则截到骨架。
      for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
      return update();
    },
  })).markup + '';

  const reviewNotesEdit400 = (await renderAt(400, wsTree(), {
    after: async ({ findByClass, update }) => {
      await wsTab(findByClass, '摘录与笔记').props.onClick();
      for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
      await update();
      const edit = findByClass('kbr-btn').find((node) => {
        const kids = Array.isArray(node.props.children) ? node.props.children : [node.props.children];
        return kids.filter((kid) => typeof kid === 'string').join('') === '编辑';
      });
      if (edit) await edit.props.onClick();
      return update();
    },
  })).markup + '';

  const workspace400 = (await renderAt(400, wsTree())).markup + '';

  fs.writeFileSync(path.join(OUT, 'body-library.html'), workspace400);
  fs.writeFileSync(path.join(OUT, 'body-reader.html'), reader400);
  fs.writeFileSync(path.join(OUT, 'body-reader-selection.html'), selection400);

  const variants = [
    ['review-search-400-light', reviewSearch400, 400, 820, 'light'],
    ['review-search-400-dark', reviewSearch400, 400, 820, 'dark'],
    ['review-matrix-400-light', reviewMatrix400, 400, 820, 'light'],
    ['review-matrix-400-dark', reviewMatrix400, 400, 820, 'dark'],
    ['review-matrix-picked-400-light', reviewMatrixPicked400, 400, 900, 'light'],
    ['review-notes-400-light', reviewNotes400, 400, 900, 'light'],
    ['review-notes-400-dark', reviewNotes400, 400, 900, 'dark'],
    ['review-notes-edit-400-light', reviewNotesEdit400, 400, 900, 'light'],
    ['review-notes-620-light', reviewNotes400, 620, 900, 'light'],
    ['review-search-620-light', reviewSearch400, 620, 820, 'light'],
    ['review-matrix-620-light', reviewMatrix400, 620, 820, 'light'],
    ['workspace-400-light', workspace400, 400, 760, 'light'],
    ['workspace-400-dark', workspace400, 400, 760, 'dark'],
    ['workspace-340-light', workspace400, 340, 760, 'light'],
    ['library-400-light', library400, 400, 760, 'light'],
    ['library-340-light', library400, 340, 760, 'light'],
    ['reader-400-light', reader400, 400, 760, 'light'],
    ['reader-400-dark', reader400, 400, 760, 'dark'],
    ['reader-340-light', reader340, 340, 760, 'light'],
    ['reader-620-light', reader620, 620, 820, 'light'],
    ['reader-selection-620-light', selection620, 620, 820, 'light'],
    ['reader-selection-400-light', selection400, 400, 760, 'light'],
    ['reader-toc-400-light', toc400, 400, 760, 'light'],
    ['reader-toc-400-dark', toc400, 400, 760, 'dark'],
    ['reader-scroll-400-light', scroll400, 400, 820, 'light'],
    ['reader-notes-400-dark', notesDrawer400, 400, 900, 'dark'],
    ['reader-scroll-400-dark', scroll400, 400, 820, 'dark'],


    ['reader-guide-400-light', guide400, 400, 900, 'light'],
    ['reader-drawer-400-light', drawer400, 400, 900, 'light'],
    ['reader-modal-400-light', modalMulti400, 400, 900, 'light'],
    ['reader-guide-400-dark', guide400, 400, 900, 'dark'],
    ['reader-drawer-400-dark', drawer400, 400, 900, 'dark'],
    ['reader-modal-400-dark', modalMulti400, 400, 900, 'dark'],
    ['reader-selection-400-dark', selection400, 400, 760, 'dark'],
    ['reader-abs-400-light', abs400, 400, 700, 'light'],
    ['reader-abs-400-dark', abs400, 400, 700, 'dark'],
    ['library-zotero-step1-400-light', wizardStep1, 400, 900, 'light'],
    ['library-zotero-step1-400-dark', wizardStep1, 400, 900, 'dark'],
    ['library-zotero-step2-400-light', wizardStep2, 400, 900, 'light'],
    ['library-zotero-step2-400-dark', wizardStep2, 400, 900, 'dark'],
    ['library-zotero-step3-400-light', wizardStep3, 400, 900, 'light'],
    ['library-zotero-step3-400-dark', wizardStep3, 400, 900, 'dark'],
    ['library-empty-400-light', libraryEmpty400, 400, 560, 'light'],
    ['library-loading-400-light', libraryLoading400, 400, 560, 'light'],
    ['library-more-400-light', libraryMore400, 400, 900, 'light'],
    ['reader-notes-400-light', notesDrawer400, 400, 860, 'light'],
    ['reader-find-400-light', find400, 400, 760, 'light'],
    ['reader-find-paper-400-light', findPaper400, 400, 860, 'light'],
    ['reader-find-paper-400-dark', findPaper400, 400, 860, 'dark'],
    ['reader-thumbs-400-light', thumbs400, 400, 860, 'light'],
    ['reader-thumbs-400-dark', thumbs400, 400, 860, 'dark'],
    ['reader-related-400-light', related400, 400, 860, 'light'],
    ['reader-focus-400-light', focus400, 400, 760, 'light'],
    ['reader-real-400-light', real400, 400, 760, 'light'],
    ['reader-real-620-light', real620, 620, 820, 'light'],
    ['reader-real-400-dark', real400, 400, 760, 'dark'],
    ['reader-real-620-debug', real620, 620, 820, 'light', WORD_DEBUG_CSS],
  ];

  for (const [name, body, width, height, theme, extraCss] of variants) {
    const file = path.join(OUT, `${name}.html`);
    fs.writeFileSync(file, documentHtml({ theme, css: captured.css + (extraCss || ''), body, width, height }));
    shots.push([name, file, width, height]);
  }

  if (noShot) {
    process.stdout.write(`wrote ${shots.length} preview pages to ${OUT}\n`);
    return;
  }
  for (const [name, file, width, height] of shots) {
    const png = path.join(OUT, `${name}.png`);
    await shoot(file, png, width + 40, height + 40);
    process.stdout.write(`shot ${name} → ${png}\n`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

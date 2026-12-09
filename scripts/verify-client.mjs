/**
 * Build-time verification of the generated Client half.
 * Loads client.js in a minimal window/require harness and checks registration shape.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8');

let loaded = null;
const window = {
  __ModuleLoader__: {
    load({ id, factory }) {
      if (id !== 'dsh-lectero') throw new Error(`unexpected module id: ${id}`);
      const React = {
        createElement: (...args) => args,
        useState: () => [null, () => {}],
        useEffect: () => {},
        useCallback: (fn) => fn,
        useMemo: (fn) => fn(),
        useRef: () => ({ current: null }),
      };
      loaded = factory(() => React);
    },
  },
  getSelection: () => null,
  innerWidth: 1280,
};
const sandbox = { window, console, document: undefined, fetch: () => {}, Buffer, URL, Date, Math, JSON, Set, Map };
vm.createContext(sandbox);
vm.runInContext(source, sandbox, { filename: 'client.js' });

assert.ok(loaded, 'client factory did not register');
assert.equal(JSON.stringify(loaded.inject),
  JSON.stringify(['slots', 'locale', 'sidebarRight', 'sidebarRightTabs', 'sessions']));
assert.equal(typeof loaded.apply, 'function');

const registrations = { tabs: [], bodies: [], titles: [], locales: [], opens: [], tabOpens: [] };
const ctx = {
  locale: {
    current: () => 'zh',
    register: (ns, id, dict) => { registrations.locales.push([ns, id, dict]); return () => {}; },
  },
  sidebarRightTabs: {
    register: (definition) => { registrations.tabs.push(definition); return () => {}; },
    // openReview 现在靠 openTab 把已有 tab 提到前台，而不是开新地址。
    openTab: (kind, params) => { registrations.tabOpens.push([kind, params]); },
  },
  sidebarRight: { openResource: (address, options) => { registrations.opens.push([address, options]); } },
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
const dispose = loaded.apply(ctx);
assert.equal(typeof dispose, 'function');
assert.equal(registrations.locales.length, 2);
// 侧栏只留两个 tab：文献库（含清单/检索/矩阵/笔记四个视图）+ 论文阅读。
assert.equal(JSON.stringify(registrations.tabs.map((tab) => tab.kind)),
  JSON.stringify(['lectero.library', 'lectero.paper']));
// 侧栏入口只能有一张卡：以前「论文清单」和「综述工作面」两张并列，
// 第一眼分不清该点哪个。现在一张「文献库」卡进来，四个视图在 tab 内横切。
const guide = registrations.tabs[0].guide;
assert.ok(Array.isArray(guide) && guide.length === 1, 'library tab must expose exactly one guide card');
assert.equal(guide[0].title(), '文献库', 'guide card should be named 文献库');
assert.equal(typeof guide[0].run, 'undefined', 'the only card must open the tab itself, not a sub-route');
assert.equal(registrations.bodies.length, 2);
assert.equal(registrations.titles.length, 2);
assert.equal(JSON.stringify(registrations.bodies.map((body) => body.options.key)),
  JSON.stringify(['lectero.library', 'lectero.paper']));

// 续读关键路径：openPaper 必须把页码经 navigation.params 带进阅读 tab，
// 否则首开（订阅还没建立）会永远停在第 1 页。
const injected = registrations.bodies[0].options.inject('session-1');
assert.equal(typeof injected.openPaper, 'function');
injected.openPaper('2020-yang-li-tengchong-3d-relocation', 5);
assert.equal(registrations.opens.length, 1);
assert.equal(registrations.opens[0][0],
  'dsh-resource://lectero-paper/2020-yang-li-tengchong-3d-relocation');
assert.equal(JSON.stringify(registrations.opens[0][1].params),
  JSON.stringify({ id: '2020-yang-li-tengchong-3d-relocation', page: 5 }));
injected.openPaper('x', 0);
assert.equal(registrations.opens[1][1].params.page, 1, 'page must be clamped to >= 1');

// 「文献库」必须能从 face 直接打开：侧栏只挂一张入口卡了，
// openReview 不再新开 tab，而是把那个唯一的 tab 摆到前台。
const reviewFace = registrations.bodies[0].options.inject('session-1');
assert.equal(typeof reviewFace.openReview, 'function');
reviewFace.openReview();
assert.equal(JSON.stringify(registrations.tabOpens.pop()?.[0]), JSON.stringify('lectero.library'),
  'openReview must focus the single workspace tab');

// 笔记的四个方法必须挂在 face 上：面板和阅读器都靠它们，缺一个就是点了没反应。
for (const name of ['listNotes', 'addNote', 'updateNote', 'deleteNote']) {
  assert.equal(typeof reviewFace[name], 'function', 'face.' + name + ' missing');
}

// 写作那三个方法必须真的没了：留着会让人以为还能让模型代笔。
for (const name of ['reviewOutline', 'reviewSynthesize', 'reviewAudit']) {
  assert.equal(reviewFace[name], undefined, 'face.' + name + ' should be removed');
}

dispose();

const internals = window.__dshLecteroInternals;
assert.ok(internals, 'test internals missing');
// 旧 internals 名保留一个版本，外部脚本/书签不至于 undefined。
assert.equal(window.__dshKbReaderInternals, internals, 'legacy internals alias missing');
assert.equal(internals.paperAddress('2020-yang-li-tengchong-3d-relocation'),
  'dsh-resource://lectero-paper/2020-yang-li-tengchong-3d-relocation');
assert.equal(internals.parsePaperAddress(internals.paperAddress('a/b')), 'a/b');
assert.equal(internals.scale, 150 / 72);
assert.ok(internals.todayPick([{ id: 'a' }, { id: 'b' }]));
assert.equal(internals.findWordsForText('你好', [{ text: '你' }, { text: '好' }, { text: 'x' }]).length, 2);
// 清单/阅读器共享状态总线：翻页、已读、星标靠它跨 tab 同步。
assert.equal(typeof internals.bus?.on, 'function', 'state bus must expose on()');
assert.equal(typeof internals.bus?.emit, 'function', 'state bus must expose emit()');

process.stdout.write('client verification passed\n');

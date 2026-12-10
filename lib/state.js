/**
 * lib/state.js — 插件自己的状态（只写 dataDir/state.json，不碰 KB）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const EMPTY = () => ({
  read: [], guideCache: {}, translations: {}, highlights: [], progress: {}, notes: [], shelf: [],
  // Zotero 式自定义集合：collections 是树（parentId 指向上级），
  // collectionItems 是多对多映射（一篇论文可进多个集合）。
  // 两者都叠加在只读文献库之上，旧 state.json 没有这两个字段也能直接加载。
  collections: [], collectionItems: {},
});

const MAX_COLLECTION_NAME = 60;
const MAX_COLLECTION_COLOR = 24;
const MAX_COLLECTION_ID = 80;

// 高亮（标注）：Zotero 那套的极简版 —— 一句话 + 一个颜色 + 可选的评论。
// 旧版本 this.highlights 是按 paperId/page 分层的对象，这里统一展平成数组：
// 列表、改色、删除都只要一个 findIndex，不用再遍历两层。
const HIGHLIGHT_COLORS = ['yellow', 'red', 'green', 'blue', 'purple'];
const DEFAULT_COLOR = 'yellow';
const MAX_HIGHLIGHT_QUOTE = 2000;
const MAX_HIGHLIGHT_NOTE = 4000;

function normalizeColor(value) {
  const color = String(value || '').toLowerCase();
  return HIGHLIGHT_COLORS.includes(color) ? color : DEFAULT_COLOR;
}

/** 把旧版 {paperId: {page: [...]}} 形状展平，顺便补齐 id/color。 */
function flattenHighlights(raw) {
  const out = [];
  const push = (paperId, page, item) => {
    if (!item || typeof item !== 'object') return;
    out.push({
      id: String(item.id || 'h-' + paperId + '-' + page + '-' + out.length),
      paperId: String(item.paperId || paperId),
      page: Number(item.page) || Number(page) || 1,
      quote: String(item.quote || item.text || '').slice(0, MAX_HIGHLIGHT_QUOTE),
      color: normalizeColor(item.color),
      note: String(item.note || '').slice(0, MAX_HIGHLIGHT_NOTE),
      bbox: item.bbox && typeof item.bbox === 'object' ? item.bbox : null,
      at: Number.isFinite(item.at) ? item.at : Date.now(),
      updatedAt: Number.isFinite(item.updatedAt) ? item.updatedAt : undefined,
    });
  };
  if (Array.isArray(raw)) {
    for (const item of raw) push(item.paperId || '', item.page, item);
    return out;
  }
  if (raw && typeof raw === 'object') {
    for (const [paperId, byPage] of Object.entries(raw)) {
      if (!byPage || typeof byPage !== 'object') continue;
      for (const [page, items] of Object.entries(byPage)) {
        if (!Array.isArray(items)) continue;
        for (const item of items) push(paperId, page, item);
      }
    }
  }
  return out;
}

/** 集合名去掉控制字符，空名/超长统一收口。 */
function normalizeCollectionName(value) {
  return String(value || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_COLLECTION_NAME);
}

/** 颜色只允许 #rrggbb / 简单英文色名，避免把任意字符串塞进 style。 */
function normalizeCollectionColor(value) {
  if (typeof value !== 'string') return '';
  const color = value.trim().toLowerCase();
  if (color === '') return '';
  if (/^#[0-9a-f]{3,8}$/.test(color)) return color.slice(0, MAX_COLLECTION_COLOR);
  if (/^[a-z]{3,20}$/.test(color)) return color;
  return '';
}

/** 旧版 state.json 没有 collections；有了也要把脏数据挡在渲染层之外。 */
function normalizeCollections(raw) {
  const out = [];
  const seen = new Set();
  if (!Array.isArray(raw)) return out;
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.id || '').trim().slice(0, MAX_COLLECTION_ID);
    if (id === '' || seen.has(id)) continue;
    const name = normalizeCollectionName(item.name);
    if (name === '') continue;
    seen.add(id);
    out.push({
      id,
      name,
      parentId: typeof item.parentId === 'string' && item.parentId.trim() !== '' ? item.parentId.trim() : null,
      color: normalizeCollectionColor(item.color),
      createdAt: Number.isFinite(item.createdAt) ? item.createdAt : Date.now(),
    });
  }
  // 父级不存在的当根节点，别让树渲染时丢一整枝。
  const ids = new Set(out.map((item) => item.id));
  for (const item of out) {
    if (item.parentId && !ids.has(item.parentId)) item.parentId = null;
  }
  // 老数据/手改文件可能形成环。环里的节点永远不是根，前端会整枝消失；
  // 逐个上溯，走到重复节点就把当前节点改为根，至少保住这一枝。
  const byId = new Map(out.map((item) => [item.id, item]));
  for (const item of out) {
    const seen = new Set([item.id]);
    let cursor = item;
    while (cursor.parentId) {
      if (seen.has(cursor.parentId)) {
        cursor.parentId = null;
        break;
      }
      seen.add(cursor.parentId);
      cursor = byId.get(cursor.parentId);
      if (!cursor) break;
    }
  }
  return out;
}

function normalizeCollectionItems(raw, collections) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const ids = new Set(collections.map((item) => item.id));
  for (const [collectionId, paperIds] of Object.entries(raw)) {
    if (!ids.has(collectionId) || !Array.isArray(paperIds)) continue;
    const seen = new Set();
    const rows = [];
    for (const value of paperIds) {
      const paperId = String(value || '').trim();
      if (paperId === '' || seen.has(paperId)) continue;
      seen.add(paperId);
      rows.push(paperId);
    }
    if (rows.length > 0) out[collectionId] = rows;
  }
  return out;
}

/** 集合 id：可读前缀 + 时间 + 随机，避免客户端自己造 id 撞车。 */
function makeCollectionId() {
  return 'c-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
}

// 笔记是「读的时候顺手记一句」，不是长文。超过这个长度基本就是写错地方了。
const MAX_NOTE_TEXT = 4000;
const MAX_NOTE_QUOTE = 1200;
// 一页最多保留多少条「钉到译文」。句子级翻译本来就不多，200 条已经远超
// 正常使用；没有上限时反复划同一句会把 state.json 无限撑大。
const MAX_TRANSLATIONS_PER_PAGE = 200;

export function createState({ dataDir, logger } = {}) {
  const file = path.join(dataDir, 'state.json');
  let state = EMPTY();
  // 记录“我们上一次看到的磁盘 mtime”。多进程共用同一个 dataDir 时，
  // 另一个 Host 的写入会改变它；直接 rename 覆盖会静默吞掉那边的笔记。
  let diskMtimeMs = null;
  try { diskMtimeMs = fs.statSync(file).mtimeMs; } catch { /* 还没 state.json */ }
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw);
    state = {
      read: Array.isArray(parsed.read) ? parsed.read.filter((id) => typeof id === 'string') : [],
      guideCache: parsed.guideCache && typeof parsed.guideCache === 'object' ? parsed.guideCache : {},
      translations: parsed.translations && typeof parsed.translations === 'object' ? parsed.translations : {},
      highlights: flattenHighlights(parsed.highlights),
      progress: parsed.progress && typeof parsed.progress === 'object' ? parsed.progress : {},
      notes: Array.isArray(parsed.notes) ? parsed.notes.filter((item) => item && typeof item.id === 'string') : [],
      shelf: Array.isArray(parsed.shelf) ? parsed.shelf.filter((item) => item && typeof item.paperId === 'string') : [],
    };
    state.collections = normalizeCollections(parsed.collections);
    state.collectionItems = normalizeCollectionItems(parsed.collectionItems, state.collections);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      // 坏 state.json 不能静默接受：下一次 flush 会用空状态覆盖它，用户
      // 的笔记/标注就没了。先留一份带时间戳的副本，再降级启动。
      try {
        fs.copyFileSync(file, `${file}.corrupt-${Date.now()}-${randomUUID().slice(0, 8)}`);
      } catch { /* 副本失败也要继续启动 */ }
      if (logger?.warn) logger.warn('[lectero] 状态加载失败，已备份坏文件并使用空状态：', error.message);
    }
  }

  // 多 tab / 集合操作会在同一个进程里连续触发 flush。写临时文件必须用
  // 「pid + 递增计数 + randomUUID」保证唯一：固定 `.tmp-<pid>` 在并发时
  // 两个写入会互相踩同一个临时文件。同步 fs 调用本身在 Node 单线程里串行，
  // flushing/flushQueued 作为进程内互斥，防止将来改成异步后并发写 state.json。
  let flushCounter = 0;
  let flushing = false;
  let flushQueued = false;
  // 批量写：迁移大库时一次一批，避免每篇笔记/每条高亮都 fsync 一次。
  // batchDepth > 0 时 flush() 只记 dirty，不落盘；最外层 batch 结束统一落一次。
  let batchDepth = 0;
  let batchDirty = false;

  function writeSnapshot() {
    // 先看看别的进程是不是已经写过；有冲突就先把磁盘版本留一份副本，
    // 至少不会出现“后启动的 Host 把先启动的笔记全部静默覆盖”。
    let currentMtimeMs = null;
    try { currentMtimeMs = fs.statSync(file).mtimeMs; } catch { /* 文件不存在 */ }
    if (currentMtimeMs !== null && diskMtimeMs !== null && currentMtimeMs !== diskMtimeMs) {
      try {
        fs.copyFileSync(file, `${file}.conflict-${Date.now()}-${randomUUID().slice(0, 8)}`);
      } catch { /* 备份失败也要继续，别让整个状态写死 */ }
      if (logger?.warn) {
        logger.warn('[lectero] 检测到另一个进程改过 state.json，已备份磁盘版本后再写入');
      }
    }

    const tmp = `${file}.tmp-${process.pid}-${flushCounter++}-${randomUUID().slice(0, 12)}`;
    let fd = null;
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fd = fs.openSync(tmp, 'wx');
      fs.writeFileSync(fd, JSON.stringify(state, null, 2), 'utf8');
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = null;
      fs.renameSync(tmp, file);
      try { diskMtimeMs = fs.statSync(file).mtimeMs; } catch { diskMtimeMs = null; }
    } catch (error) {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch { /* ignore */ }
      }
      try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
      if (logger?.warn) logger.warn('[lectero] 状态保存失败：', error.message);
    }
  }

  function flush() {
    if (batchDepth > 0) {
      batchDirty = true;
      return;
    }
    if (flushing) {
      flushQueued = true;
      return;
    }
    flushing = true;
    try {
      writeSnapshot();
    } finally {
      flushing = false;
      if (flushQueued) {
        flushQueued = false;
        flush();
      }
    }
  }

  function releaseBatch() {
    batchDepth -= 1;
    if (batchDepth > 0) return;
    const dirty = batchDirty;
    batchDirty = false;
    if (dirty) flush();
  }

  return {
    get: () => state,
    flush,
    /**
     * 批量写：fn 执行期间所有 flush() 只置脏，结束后（有写入时）统一落盘一次。
     * 同步/异步函数都支持；嵌套 batch 只在最外层落盘；fn 抛错也会先落盘再抛。
     */
    batch(fn) {
      if (typeof fn !== 'function') throw new TypeError('state.batch(fn) 需要函数');
      batchDepth += 1;
      let result;
      try {
        result = fn();
      } catch (error) {
        releaseBatch();
        throw error;
      }
      if (result && typeof result.then === 'function') {
        return Promise.resolve(result).finally(releaseBatch);
      }
      releaseBatch();
      return result;
    },
    markRead(id) {
      if (!state.read.includes(id)) { state.read.push(id); flush(); }
      return state;
    },
    unmarkRead(id) {
      state.read = state.read.filter((item) => item !== id);
      flush();
      return state;
    },
    cacheGuide(id, card, related) {
      state.guideCache[id] = { card, related: Array.isArray(related) ? related : [], generatedAt: Date.now() };
      flush();
      return state.guideCache[id];
    },
    clearGuide(id) {
      delete state.guideCache[id];
      flush();
      return state;
    },
    addTranslation(id, page, item) {
      const key = String(page);
      if (!state.translations[id]) state.translations[id] = {};
      if (!state.translations[id][key]) state.translations[id][key] = [];
      const list = state.translations[id][key];
      const record = {
        text: String(item.text || '').slice(0, 2000),
        result: String(item.result ?? item.translation ?? '').slice(0, 4000),
        at: Number.isFinite(item.at) ? item.at : Date.now(),
      };
      // 同一句重复点「钉到译文」是幂等的：返回已有记录，不重复追加。
      const duplicate = list.find((entry) => entry.text === record.text && entry.result === record.result);
      if (duplicate) return list;
      if (list.length >= MAX_TRANSLATIONS_PER_PAGE) list.shift();
      list.push(record);
      flush();
      return list;
    },
    /** 续读位置：只记「最后读到第几页」，不记阅读时长这类没用的东西。 */
    setProgress(id, page) {
      const n = Number(page);
      if (!Number.isFinite(n) || n < 1) return state.progress[id] || null;
      state.progress[id] = { page: Math.floor(n), at: Date.now() };
      flush();
      return state.progress[id];
    },
    // --- 笔记 -------------------------------------------------------------
    // 一条笔记 = 一句原文（quote）+ 你自己的话（text）+ 出处（id/page/bbox）。
    // 存插件自己的 state.json，不碰库文件：笔记是私有的、随时可改可删的。
    addNote(note) {
      const id = String(note.id || '').trim();
      if (id === '') return null;
      const record = {
        id,
        paperId: String(note.paperId || ''),
        page: Number.isFinite(note.page) && note.page >= 1 ? Math.floor(note.page) : 1,
        quote: String(note.quote || '').slice(0, MAX_NOTE_QUOTE),
        text: String(note.text || '').slice(0, MAX_NOTE_TEXT),
        // bbox 只是「大概在哪」，换分辨率就漂；quote 才是真锚。
        bbox: note.bbox && typeof note.bbox === 'object' ? note.bbox : null,
        tags: Array.isArray(note.tags) ? note.tags.map((tag) => String(tag).slice(0, 40)).slice(0, 12) : [],
        at: Number.isFinite(note.at) ? note.at : Date.now(),
      };
      const index = state.notes.findIndex((item) => item.id === id);
      if (index === -1) state.notes.push(record);
      else state.notes[index] = { ...state.notes[index], ...record, at: state.notes[index].at };
      flush();
      return record;
    },
    updateNote(id, patch) {
      const note = state.notes.find((item) => item.id === id);
      if (!note) return null;
      if (typeof patch?.text === 'string') note.text = patch.text.slice(0, MAX_NOTE_TEXT);
      if (Array.isArray(patch?.tags)) note.tags = patch.tags.map((tag) => String(tag).slice(0, 40)).slice(0, 12);
      note.updatedAt = Date.now();
      flush();
      return note;
    },
    deleteNote(id) {
      const before = state.notes.length;
      state.notes = state.notes.filter((item) => item.id !== id);
      if (state.notes.length !== before) flush();
      return state.notes.length !== before;
    },

    // --- 核心参考架 --------------------------------------------------------
    // 写综述时最要紧的是分清「哪些是必须引的核心」和「读过了但用不上」。
    // 矩阵里的选区是临时的（刷新就没），所以核心参考要单独存一份：
    // 一篇论文 + 一个可选的标签（为什么它是核心），够用且不复杂。
    listShelf() {
      return state.shelf.slice().sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
    },
    isStarred(paperId) {
      return state.shelf.some((item) => item.paperId === paperId);
    },
    addToShelf(paperId, label) {
      const id = String(paperId || '').trim();
      if (id === '') return null;
      const existing = state.shelf.find((item) => item.paperId === id);
      if (existing) {
        if (typeof label === 'string' && label.trim() !== '') existing.label = label.trim().slice(0, 40);
        existing.updatedAt = Date.now();
        flush();
        return existing;
      }
      const record = {
        paperId: id,
        label: String(label || '').trim().slice(0, 40),
        addedAt: Date.now(),
      };
      state.shelf.push(record);
      flush();
      return record;
    },
    removeFromShelf(paperId) {
      const before = state.shelf.length;
      state.shelf = state.shelf.filter((item) => item.paperId !== paperId);
      if (state.shelf.length !== before) flush();
      return state.shelf.length !== before;
    },
    /** 星标开关：清单里点一下就切换，不用先判断当前状态。 */
    toggleShelf(paperId, label) {
      if (this.isStarred(paperId)) {
        this.removeFromShelf(paperId);
        return null;
      }
      return this.addToShelf(paperId, label);
    },

    // --- 自定义集合（Zotero Collections） ----------------------------------
    // 文献库本身是只读的，集合是叠加在它之上的一层私有的、多对多的归类：
    // 删除集合不会删文献；删除文献（笔记文件）也不会让集合崩，只在渲染时过滤。
    listCollections() {
      // 树渲染需要稳定顺序：同级按名字排，前端不必再排一遍。
      return state.collections.slice().sort((a, b) => a.name.localeCompare(b.name, 'zh'));
    },
    getCollection(id) {
      return state.collections.find((item) => item.id === id) || null;
    },
    /** 是否会把 parent 挂到自己或自己的后代的下面（移动时要拦住）。 */
    isCollectionDescendant(ancestorId, candidateId) {
      let cursor = candidateId;
      const seen = new Set();
      while (cursor) {
        if (cursor === ancestorId) return true;
        if (seen.has(cursor)) return true; // 旧数据成了环，别死循环
        seen.add(cursor);
        cursor = state.collections.find((item) => item.id === cursor)?.parentId || null;
      }
      return false;
    },
    createCollection({ id, name, parentId, color } = {}) {
      const cleanName = normalizeCollectionName(name);
      if (cleanName === '') return null;
      let cleanId = String(id || '').trim().slice(0, MAX_COLLECTION_ID);
      if (cleanId === '' || this.getCollection(cleanId)) cleanId = makeCollectionId();
      let parent = typeof parentId === 'string' && parentId.trim() !== '' ? parentId.trim() : null;
      if (parent && !this.getCollection(parent)) parent = null;
      const record = {
        id: cleanId,
        name: cleanName,
        parentId: parent,
        color: normalizeCollectionColor(color),
        createdAt: Date.now(),
      };
      state.collections.push(record);
      flush();
      return record;
    },
    updateCollection(id, patch = {}) {
      const item = this.getCollection(id);
      if (!item) return null;
      if (patch && Object.prototype.hasOwnProperty.call(patch, 'name')) {
        const name = normalizeCollectionName(patch.name);
        if (name === '') return null;
        item.name = name;
      }
      if (patch && Object.prototype.hasOwnProperty.call(patch, 'color')) {
        item.color = normalizeCollectionColor(patch.color);
      }
      if (patch && Object.prototype.hasOwnProperty.call(patch, 'parentId')) {
        const rawParent = patch.parentId;
        let parent = typeof rawParent === 'string' && rawParent.trim() !== '' ? rawParent.trim() : null;
        if (parent && !this.getCollection(parent)) parent = null;
        // 不能移到自己或自己的后代下，否则树会成环、render 直接爆栈。
        if (parent && (parent === item.id || this.isCollectionDescendant(item.id, parent))) parent = item.parentId || null;
        item.parentId = parent;
      }
      item.updatedAt = Date.now();
      flush();
      return item;
    },
    /** 删除集合（含子树），只删归类关系，不动任何文献。 */
    deleteCollection(id) {
      const target = this.getCollection(id);
      if (!target) return null;
      const doomed = new Set([id]);
      let changed = true;
      while (changed) {
        changed = false;
        for (const item of state.collections) {
          if (!doomed.has(item.id) && item.parentId && doomed.has(item.parentId)) {
            doomed.add(item.id);
            changed = true;
          }
        }
      }
      const deletedIds = Array.from(doomed);
      state.collections = state.collections.filter((item) => !doomed.has(item.id));
      for (const key of Object.keys(state.collectionItems)) {
        if (doomed.has(key)) delete state.collectionItems[key];
      }
      flush();
      return { id, deletedIds };
    },
    /** 一篇论文的集合归属。 */
    collectionsOfPaper(paperId) {
      const rows = [];
      for (const item of state.collections) {
        if ((state.collectionItems[item.id] || []).includes(paperId)) rows.push(item.id);
      }
      return rows;
    },
    /**
     * 设置/增删一篇论文的集合归属：
     * - collectionIds: [... ] 直接替换全部归属（前端勾选框走这条路）
     * - add / remove: 增量，避免客户端为了加一个集合还要回传全量
     * 只接受已存在的集合 id，其他直接忽略（调用方负责报错）。
     */
    assignPaperCollections(paperId, { collectionIds, add, remove } = {}) {
      const pid = String(paperId || '').trim();
      if (pid === '') return null;
      const known = new Set(state.collections.map((item) => item.id));
      const cleanList = (list) => (Array.isArray(list) ? list.map((value) => String(value || '').trim()).filter((value) => known.has(value)) : null);
      let next;
      if (Array.isArray(collectionIds)) {
        next = new Set(cleanList(collectionIds));
      } else {
        next = new Set(this.collectionsOfPaper(pid));
        for (const id of cleanList(add) || []) next.add(id);
        for (const id of cleanList(remove) || []) next.delete(id);
      }
      for (const id of known) {
        const rows = state.collectionItems[id] || [];
        const has = rows.includes(pid);
        if (next.has(id) && !has) {
          state.collectionItems[id] = rows.concat([pid]);
        } else if (!next.has(id) && has) {
          const filtered = rows.filter((value) => value !== pid);
          if (filtered.length > 0) state.collectionItems[id] = filtered;
          else delete state.collectionItems[id];
        }
      }
      flush();
      return { paperId: pid, collectionIds: Array.from(next) };
    },
    /** 给 /collections 的响应补计数，前端导航不必自己数。 */
    collectionCounts() {
      const counts = {};
      for (const item of state.collections) counts[item.id] = (state.collectionItems[item.id] || []).length;
      return counts;
    },

    // --- 高亮 / 标注 -------------------------------------------------------
    // 一条 = 一句原文 + 一个颜色 + 可选的评论。和笔记的区别：
    // 笔记是「我想说的」，高亮是「原文说的」；高亮可以只有颜色、没有字。
    listHighlights(paperId) {
      const rows = paperId
        ? state.highlights.filter((item) => item.paperId === paperId)
        : state.highlights.slice();
      rows.sort((a, b) => (a.page - b.page) || (a.at - b.at));
      return rows;
    },
    addHighlight(paperId, page, item) {
      const record = {
        id: String(item.id || 'h-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7)),
        paperId: String(paperId || ''),
        page: Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1,
        quote: String(item.quote || item.text || '').slice(0, MAX_HIGHLIGHT_QUOTE),
        color: normalizeColor(item.color),
        note: String(item.note || '').slice(0, MAX_HIGHLIGHT_NOTE),
        bbox: item.bbox && typeof item.bbox === 'object' ? item.bbox : null,
        at: Date.now(),
      };
      // 同一页上同一句话重复高亮没有意义：撞了就当作「改这一条」。
      const existing = state.highlights.find((entry) => (
        entry.paperId === record.paperId && entry.page === record.page && entry.quote === record.quote
      ));
      if (existing) {
        existing.color = record.color;
        if (record.note) existing.note = record.note;
        existing.updatedAt = Date.now();
        flush();
        return existing;
      }
      state.highlights.push(record);
      flush();
      return record;
    },
    updateHighlight(id, patch) {
      const item = state.highlights.find((entry) => entry.id === id);
      if (!item) return null;
      if (typeof patch?.color === 'string') item.color = normalizeColor(patch.color);
      if (typeof patch?.note === 'string') item.note = patch.note.slice(0, MAX_HIGHLIGHT_NOTE);
      item.updatedAt = Date.now();
      flush();
      return item;
    },
    deleteHighlight(id) {
      const before = state.highlights.length;
      state.highlights = state.highlights.filter((entry) => entry.id !== id);
      if (state.highlights.length !== before) flush();
      return state.highlights.length !== before;
    },
  };
}

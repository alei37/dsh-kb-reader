/**
 * lib/state.js — 插件自己的状态（只写 dataDir/state.json，不碰 KB）。
 */

import fs from 'node:fs';
import path from 'node:path';

const EMPTY = () => ({ read: [], guideCache: {}, translations: {}, highlights: [], progress: {}, notes: [], shelf: [] });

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

// 笔记是「读的时候顺手记一句」，不是长文。超过这个长度基本就是写错地方了。
const MAX_NOTE_TEXT = 4000;
const MAX_NOTE_QUOTE = 1200;

export function createState({ dataDir, logger } = {}) {
  const file = path.join(dataDir, 'state.json');
  let state = EMPTY();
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
  } catch (error) {
    if (error.code !== 'ENOENT' && logger?.warn) logger.warn('[kb-reader] 状态加载失败，使用空状态：', error.message);
  }

  function flush() {
    const tmp = `${file}.tmp-${process.pid}`;
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
      fs.renameSync(tmp, file);
    } catch (error) {
      try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
      if (logger?.warn) logger.warn('[kb-reader] 状态保存失败：', error.message);
    }
  }

  return {
    get: () => state,
    flush,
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
      state.translations[id][key].push({
        text: String(item.text || '').slice(0, 2000),
        result: String(item.result ?? item.translation ?? '').slice(0, 4000),
        at: Number.isFinite(item.at) ? item.at : Date.now(),
      });
      flush();
      return state.translations[id][key];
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

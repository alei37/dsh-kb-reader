/**
 * lib/papers.js — 论文清单的进程内缓存（带 TTL）。
 *
 * 为什么单独抽出来：扫一遍库要读 624 篇笔记、并逐篇读 `_raw/text` 统计页数，
 * 冷扫描是秒级 I/O。HTTP 路由和 Agent 工具如果各扫各的，一次对话就能把 Host
 * 拖到卡顿。所有入口共用 service 上的这一份快照，5s TTL 内直接复用。
 *
 * source / notePath 在快照里统一转成相对 kbPath 的路径：JSON 响应更小，也避免
 * 把本机绝对路径泄漏给客户端。写回等操作仍可 path.join(kbPath, ...) 拼回绝对路径。
 */

import path from 'node:path';

import { scanPapers } from './kb.js';

export const PAPERS_TTL_MS = 5000;

export function createPaperCache({ kbPath, state, logger, ttlMs = PAPERS_TTL_MS } = {}) {
  let snapshot = null;

  function build() {
    const result = scanPapers(kbPath, { logger });
    const current = state?.get?.() || { read: [], progress: {}, translations: {} };
    const papers = result.papers.map((paper) => {
      const translations = current.translations?.[paper.id];
      return {
        ...paper,
        source: paper.source ? path.relative(kbPath, paper.source) : null,
        notePath: path.relative(kbPath, paper.notePath),
        read: current.read.includes(paper.id),
        progressPage: current.progress?.[paper.id]?.page || 0,
        excerptCount: Object.values(translations || {})
          .reduce((sum, list) => sum + (Array.isArray(list) ? list.length : 0), 0),
      };
    });
    const paperMtimes = {};
    for (const paper of papers) {
      if (paper.noteMtime != null) paperMtimes[paper.id] = paper.noteMtime;
    }
    return { papers, noteCount: result.noteCount, paperMtimes, at: Date.now() };
  }

  return {
    ttlMs,
    /** 取快照；过期或失效后重建。 */
    get() {
      if (snapshot && Date.now() - snapshot.at < ttlMs) return snapshot;
      snapshot = build();
      return snapshot;
    },
    /** 只看已经建好的快照，不触发扫描（测试/观察用）。 */
    peek() {
      return snapshot;
    },
    /**
     * 只更新快照里与 state 相关的三个字段（read / progressPage / excerptCount）。
     * 标记已读、翻页、钉译文都不该触发整库重扫；返回 false 表示快照还没建，
     * 调用方可以安全地什么都不做。
     */
    updateState(id) {
      if (!snapshot) return false;
      const paper = snapshot.papers.find((item) => item.id === id);
      if (!paper) return false;
      const current = state?.get?.() || { read: [], progress: {}, translations: {} };
      paper.read = Array.isArray(current.read) ? current.read.includes(id) : false;
      paper.progressPage = Number(current.progress?.[id]?.page) || 0;
      const translations = current.translations?.[id];
      paper.excerptCount = Object.values(translations || {})
        .reduce((sum, list) => sum + (Array.isArray(list) ? list.length : 0), 0);
      return true;
    },
    /** 状态或笔记变更后立刻失效；下次 get() 重建。 */
    invalidate() {
      snapshot = null;
    },
  };
}

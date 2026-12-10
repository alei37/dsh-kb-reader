/**
 * lib/tools.js — 最小 Agent 工具集（与 HTTP 共用同一个 service）。
 *
 * 关键约束：这里不能再自己 scanPapers / 逐篇读 _raw/text。冷扫描是秒级，
 * Agent 每问一次就全盘扫一遍会直接把 Host 拖卡；论文快照与全文索引都由
 * service 提供，工具只做过滤/取页/命中映射。
 */

import { isValidId, readPaperDetail } from './kb.js';

export function registerTools({ tools, service, logger }) {
  if (!tools || typeof tools.register !== 'function') {
    if (logger?.warn) logger.warn('[lectero] tools.register 不可用，跳过工具注册');
    return () => {};
  }
  const { kbPath } = service;

  function papersSnapshot() {
    if (typeof service.getPapers !== 'function') throw new Error('service.getPapers 未挂载');
    return service.getPapers();
  }

  // ── kb_paper_list ──────────────────────────────────────────────────────────
  const listDisposer = tools.register({
    name: 'kb_paper_list',
    description: '列出文献库里的论文（id / 标题 / 年份 / 作者）。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '按标题/id 过滤' },
        limit: { type: 'number', description: '最多返回条数，默认 20' },
      },
    },
    async run({ query = '', limit = 20 } = {}) {
      const { papers } = papersSnapshot();
      const needle = String(query).toLowerCase().trim();
      const matched = needle
        ? papers.filter((p) => `${p.title} ${p.id} ${p.authors.join(' ')}`.toLowerCase().includes(needle))
        : papers;
      const max = Math.max(1, Math.min(Number(limit) || 20, 100));
      return {
        total: matched.length,
        papers: matched.slice(0, max).map((p) => ({
          id: p.id, title: p.title, year: p.year, authors: p.authors,
        })),
      };
    },
  });

  // ── kb_paper_text ──────────────────────────────────────────────────────────
  const textDisposer = tools.register({
    name: 'kb_paper_text',
    description: '读取某篇论文指定页的全文文本；每行带 [pN] 页码前缀，方便在回答中引用原页。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '论文 id' },
        pages: { type: 'string', description: '页码范围，如 "1-3" 或 "2,5,7"；不填则全部' },
      },
      required: ['id'],
    },
    async run({ id, pages } = {}) {
      if (!isValidId(id)) return { error: 'id 无效' };
      const paper = papersSnapshot().papers.find((p) => p.id === id);
      if (!paper) return { error: '论文不存在' };
      const detail = readPaperDetail(kbPath, id, paper);
      const wanted = new Set();
      const spec = String(pages || '').trim();
      if (spec) {
        for (const part of spec.split(',')) {
          const range = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
          if (!range) continue;
          const start = Number(range[1]);
          const end = Number(range[2] || range[1]);
          for (let n = start; n <= end && n <= start + 50; n += 1) wanted.add(n);
        }
      }
      if (spec !== '' && wanted.size === 0) {
        return { error: 'pages 格式无效，示例："1-3" 或 "2,5,7"' };
      }
      const selected = detail.pages.filter((page) => wanted.size === 0 || wanted.has(page.page));
      // Agent 工具返回的内容会直接进模型上下文：整篇 600 页文本可能几 MB，
      // 既拖慢一次对话，也可能超过上下文。限制页数与总字符数，明确告知截断。
      const maxPages = 120;
      const maxChars = 120_000;
      const out = [];
      let chars = 0;
      let truncated = selected.length > maxPages;
      for (const page of selected.slice(0, maxPages)) {
        const text = `[p${page.page}] ${page.text}`;
        if (chars + text.length > maxChars) {
          truncated = true;
          break;
        }
        chars += text.length;
        out.push({ page: page.page, text });
      }
      return {
        id,
        title: paper.title,
        truncated,
        pages: out,
      };
    },
  });

  // ── kb_paper_search ────────────────────────────────────────────────────────
  const searchDisposer = tools.register({
    name: 'kb_paper_search',
    description: '在文献库全文文本中检索关键词，返回命中页与片段（可作引用线索）。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '关键词' },
        limit: { type: 'number', description: '最多返回条数，默认 10' },
      },
      required: ['query'],
    },
    async run({ query = '', limit = 10 } = {}) {
      const needle = String(query).toLowerCase().trim();
      if (needle === '') return { error: 'query 不能为空' };
      const searchIndex = service.searchIndex;
      if (!searchIndex || typeof searchIndex.search !== 'function') {
        return { error: '全文索引不可用' };
      }
      const max = Math.max(1, Math.min(Number(limit) || 10, 50));
      const result = searchIndex.search(needle, { limit: max });
      const byId = new Map(papersSnapshot().papers.map((paper) => [paper.id, paper]));
      return {
        query,
        hits: result.hits.map((hit) => ({
          id: hit.id,
          title: byId.get(hit.id)?.title || hit.id,
          page: hit.page,
          snippet: hit.snippet,
        })),
      };
    },
  });

  return () => {
    for (const dispose of [listDisposer, textDisposer, searchDisposer]) {
      if (typeof dispose === 'function') {
        try { dispose(); } catch { /* ignore */ }
      }
    }
  };
}

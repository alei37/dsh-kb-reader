/**
 * lib/tools.js — 最小 Agent 工具集（与 HTTP 共用同一个 service）。
 */

export function registerTools({ tools, service, logger }) {
  if (!tools || typeof tools.register !== 'function') {
    if (logger?.warn) logger.warn('[kb-reader] tools.register 不可用，跳过工具注册');
    return () => {};
  }
  const { kbPath } = service;

  // ── kb_paper_list ──────────────────────────────────────────────────────────
  const listDisposer = tools.register({
    name: 'kb_paper_list',
    description: '列出文献知识库里的论文（id / 标题 / 年份 / 作者）。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '按标题/id 过滤' },
        limit: { type: 'number', description: '最多返回条数，默认 20' },
      },
    },
    async run({ query = '', limit = 20 } = {}) {
      const { scanPapers } = await import('./kb.js');
      const { papers } = scanPapers(kbPath, { logger });
      const needle = String(query).toLowerCase().trim();
      const matched = needle
        ? papers.filter((p) => `${p.title} ${p.id} ${p.authors.join(' ')}`.toLowerCase().includes(needle))
        : papers;
      return {
        total: matched.length,
        papers: matched.slice(0, Math.min(Number(limit) || 20, 100)).map((p) => ({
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
      const { isValidId, readPaperDetail, scanPapers } = await import('./kb.js');
      if (!isValidId(id)) return { error: 'id 无效' };
      const paper = scanPapers(kbPath, { logger }).papers.find((p) => p.id === id);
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
      const selected = detail.pages.filter((page) => wanted.size === 0 || wanted.has(page.page));
      return {
        id,
        title: paper.title,
        pages: selected.map((page) => ({ page: page.page, text: `[p${page.page}] ${page.text}` })),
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
      const { scanPapers } = await import('./kb.js');
      const { papers } = scanPapers(kbPath, { logger });
      const fs = await import('node:fs');
      const path = await import('node:path');
      const { parseTextPages } = await import('./kb.js');
      const hits = [];
      for (const paper of papers) {
        let text;
        try {
          text = fs.readFileSync(path.join(kbPath, '_raw', 'text', `${paper.id}.txt`), 'utf8');
        } catch { continue; }
        for (const page of parseTextPages(text)) {
          const index = page.text.toLowerCase().indexOf(needle);
          if (index === -1) continue;
          const snippet = page.text.slice(Math.max(0, index - 60), index + needle.length + 120).replace(/\s+/g, ' ');
          hits.push({ id: paper.id, title: paper.title, page: page.page, snippet });
          if (hits.length >= Math.min(Number(limit) || 10, 50)) return { query, hits };
        }
      }
      return { query, hits };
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

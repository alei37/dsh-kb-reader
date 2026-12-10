/**
 * lib/search.js — 全库全文检索（BM25-lite），供「综述工作面」用。
 *
 * 为什么要有它：650 篇笔记的 summary 只覆盖结论，写综述真正要的是
 * 「这句话到底在哪篇的第几页」——那只能落到 _raw/text/ 的逐页文本上。
 *
 * 设计取舍（被实测数字逼出来的）：
 * - 倒排只存 term → chunkIds，不存正文：12k 页全文约 38 MB，全进堆会把
 *   Host 撑到 200 MB+；命中后再回读那一两个文件取片段，代价可忽略。
 * - 建索引约 1.5 s / 24 万词项，懒加载一次，之后按 KB 目录签名失效。
 * - 无页码标记的 54 篇（早期扫描件）整篇作第 1 页，标 fallback。
 * - 页标记正则统一从 lib/kb.js 导入：新版 `=== [page N] ===` 与旧版
 *   `===== PAGE N =====` 都要认，否则旧格式文献在全库检索里会整篇丢页码。
 */

import fs from 'node:fs';
import path from 'node:path';

import { PAGE_RE } from './kb.js';
const STOP = new Set(('a an the of in on at to for and or but with from by as is are was were be been being ' +
  'this that these those it its their they we our you your he she his her not no nor so than then there ' +
  'which who whom what when where why how all any both each few more most other some such only own same ' +
  'too very can will just should now also into over under between during before after above below up down ' +
  'out off again further once here about against because while if do does did doing have has had having ' +
  'may might must shall would could using used use').split(' '));

/** 英文按词、中文按 2 字滑窗切词（没有分词器，2 字召回够用且不需要词典）。 */
export function tokenize(text) {
  const lower = String(text || '').toLowerCase();
  const out = [];
  const re = /[a-z][a-z0-9-]{1,}|[\u4e00-\u9fa5]{2,}/g;
  let match;
  while ((match = re.exec(lower)) !== null) {
    const token = match[0];
    if (/^[a-z]/.test(token)) {
      if (token.length >= 2 && !STOP.has(token)) out.push(token);
    } else {
      // 中文：2 字滑窗（「各向异性」→ 各向/向异/异性）
      for (let i = 0; i + 2 <= token.length; i += 1) out.push(token.slice(i, i + 2));
    }
  }
  return out;
}

/** 把 _raw/text/<id>.txt 切成 [{page, text}]；无页码标记时整篇作第 1 页。 */
export function splitPages(raw) {
  const pages = [];
  let current = null;
  for (const line of String(raw || '').split(/\r?\n/)) {
    const match = PAGE_RE.exec(line);
    if (match) {
      if (current) pages.push(current);
      current = { page: Number(match[1] || match[2]), lines: [] };
    } else if (current) {
      current.lines.push(line);
    }
  }
  if (current) pages.push(current);
  if (pages.length === 0) {
    const text = String(raw || '').trim();
    if (!text) return [];
    return text.split(/\f/).map((chunk, index) => ({ page: index + 1, text: chunk.trim() })).filter((p) => p.text);
  }
  return pages.map((entry) => ({ page: entry.page, text: entry.lines.join('\n').trim() }));
}

export function createSearchIndex({ kbPath, logger } = {}) {
  const textDir = path.join(kbPath, '_raw', 'text');
  let built = null;

  function signature() {
    // 目录 mtime + 文件数只能发现增删。原地重抽/覆盖同一篇 txt 时目录 mtime
    // 不变（Linux 上写文件不改父目录 mtime），索引会静默陈旧；因此把每个
    // txt 的 size + mtime 也纳入签名。文件数约几百，stat 成本远低于重建索引。
    try {
      const names = fs.readdirSync(textDir).filter((name) => name.endsWith('.txt')).sort();
      const parts = [String(names.length)];
      for (const name of names) {
        let stat;
        try { stat = fs.statSync(path.join(textDir, name)); } catch { continue; }
        parts.push(name + ':' + stat.size + ':' + Math.floor(stat.mtimeMs));
      }
      return parts.join('|');
    } catch {
      return 'missing';
    }
  }

  function build() {
    const startedAt = Date.now();
    // 先取签名再读文件：如果构建期间文件又被改写，下一次 index() 会发现
    // 签名不同并重建，不会把“旧内容 + 新签名”当成最新索引。
    const sigAtStart = signature();
    const files = (() => {
      try { return fs.readdirSync(textDir).filter((name) => name.endsWith('.txt')); } catch { return []; }
    })();
    const chunks = [];        // { id, page, fallback, len }
    const postings = new Map(); // term → chunk 序号[]
    const byId = new Map();   // id → chunk 序号[]

    for (const file of files) {
      const id = file.replace(/\.txt$/, '');
      let raw;
      try { raw = fs.readFileSync(path.join(textDir, file), 'utf8'); } catch { continue; }
      const pages = splitPages(raw);
      for (const page of pages) {
        const index = chunks.length;
        chunks.push({ id, page: page.page, fallback: pages.length === 1 && page.page === 1, len: 0 });
        if (!byId.has(id)) byId.set(id, []);
        byId.get(id).push(index);
        // 同一页里重复词项只记一次倒排（BM25 的 tf 用页长近似，省一半内存）
        const seen = new Set();
        let length = 0;
        for (const term of tokenize(page.text)) {
          length += 1;
          if (seen.has(term)) continue;
          seen.add(term);
          let list = postings.get(term);
          if (!list) { list = []; postings.set(term, list); }
          list.push(index);
        }
        chunks[index].len = length;
      }
    }

    const avgLen = chunks.length
      ? chunks.reduce((sum, chunk) => sum + chunk.len, 0) / chunks.length
      : 1;
    built = { chunks, postings, byId, avgLen, total: chunks.length, at: Date.now(), sig: sigAtStart };
    if (logger?.info) {
      logger.info('[lectero] 全文索引 ' + chunks.length + ' 页 / ' + postings.size +
        ' 词项，用时 ' + (Date.now() - startedAt) + ' ms');
    }
    return built;
  }

  function index() {
    const sig = signature();
    if (built && built.sig === sig) return built;
    return build();
  }

  /** 回读该篇全文取命中页的语境片段（只读命中那一两个文件，不扫全库）。 */
  function snippetFor(id, page, terms, pageText, pageCache) {
    let flat = pageText;
    if (flat == null) {
      // 一次搜索常命中同一篇的多页：每篇只读/切一次，而不是每个 hit 都重读全文。
      let pages = pageCache?.get(id);
      if (!pages) {
        let raw;
        try { raw = fs.readFileSync(path.join(textDir, id + '.txt'), 'utf8'); } catch { return ''; }
        pages = splitPages(raw);
        pageCache?.set(id, pages);
      }
      const target = pages.find((entry) => entry.page === page);
      if (!target) return '';
      flat = target.text;
    }
    const text = flat.replace(/\s+/g, ' ').trim();
    const lower = text.toLowerCase();
    let at = -1;
    for (const term of terms) {
      const position = lower.indexOf(term);
      if (position !== -1 && (at === -1 || position < at)) at = position;
    }
    if (at === -1) return text.slice(0, 180);
    const start = Math.max(0, at - 70);
    const end = Math.min(text.length, at + 150);
    return (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '');
  }

  /** BM25（k1=1.2, b=0.75）；命中词项数额外加成，让多词查询更偏「整句相关」。 */
  function search(query, options) {
    const limit = Math.max(1, Math.min(Number(options && options.limit) || 20, 80));
    const terms = Array.from(new Set(tokenize(query)));
    if (terms.length === 0) return { query, total: 0, terms: [], hits: [] };
    const idx = index();
    const N = idx.total || 1;
    const k1 = 1.2;
    const b = 0.75;

    const entries = terms.map((term) => {
      const list = idx.postings.get(term) || [];
      const df = list.length;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      return { term, set: new Set(list), idf };
    }).filter((entry) => entry.set.size > 0);
    if (entries.length === 0) return { query, total: 0, terms, hits: [] };

    const scores = new Map();
    const hitsPerChunk = new Map();
    for (const entry of entries) {
      for (const chunkIndex of entry.set) {
        const chunk = idx.chunks[chunkIndex];
        const norm = 1 - b + b * (chunk.len / (idx.avgLen || 1));
        scores.set(chunkIndex, (scores.get(chunkIndex) || 0) + entry.idf / (1 + k1 * norm));
        hitsPerChunk.set(chunkIndex, (hitsPerChunk.get(chunkIndex) || 0) + 1);
      }
    }
    for (const [chunkIndex, score] of scores) {
      const covered = hitsPerChunk.get(chunkIndex) || 1;
      scores.set(chunkIndex, score * (1 + 0.6 * (covered - 1)));
    }

    const ranked = Array.from(scores.entries())
      .sort((a, b2) => b2[1] - a[1])
      .slice(0, limit);

    const snippetCache = new Map();
    const hits = ranked.map((pair) => {
      const chunk = idx.chunks[pair[0]];
      return {
        id: chunk.id,
        page: chunk.page,
        fallback: chunk.fallback,
        score: Math.round(pair[1] * 100) / 100,
        snippet: snippetFor(chunk.id, chunk.page, terms, null, snippetCache),
      };
    });

    return { query, total: scores.size, terms, hits };
  }

  return {
    search,
    invalidate() { built = null; },
    stats: () => (built ? { pages: built.total, terms: built.postings.size, at: built.at } : null),
  };
}

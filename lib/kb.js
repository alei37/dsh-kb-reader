/**
 * lib/kb.js — 文献库只读解析层。
 * 只读取 KB 文件，绝不写入。解析失败返回降级结果，不让插件崩。
 */

import fs from 'node:fs';
import path from 'node:path';

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
// 两种页标记都认：新版 `=== [page 7] ===`（434 篇）与旧版 `===== PAGE 7 =====`（34 篇）。
// 旧版那 34 篇里有 1988-kaneshima 这类经典文献，不认就等于它们整篇搜不了、抽不出目录。
// 两种格式的页号都跟 _raw/figures 的 pNN.png 一一对齐（已逐篇核对过），所以按同一套页号切即可。
export const PAGE_RE = /^(?:===\s*\[page\s+(\d+)\]\s*===|={3,}\s*PAGE\s+(\d+)\s*={3,})\s*$/;

export function isValidId(id) {
  return typeof id === 'string' && ID_RE.test(id);
}

/** 解析 YAML frontmatter 顶层字段（够用即可：scalar / 行内数组 / 简单引用）。 */
export function parseFrontmatter(markdown) {
  const text = typeof markdown === 'string' ? markdown : '';
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!match) return { fields: {}, body: text, raw: '' };
  const raw = match[1];
  const body = text.slice(match[0].length);
  const fields = {};
  let currentListKey = null;
  let blockScalar = null; // { key, marker: '>' | '|', lines: [] }
  // 多行 flow 数组：真实笔记里大量条目写成
  //   related: [a, b,
  //             c, d]
  // 单行正则只认「同一行 [ … ]」，会把这些整段丢掉 —— 而 related 正是
  // 引文雪球唯一的边。这里跨行累积到括号闭合为止。
  let flowArray = null; // { key, text }
  const finishBlockScalar = () => {
    if (!blockScalar) return;
    const { key, marker, lines } = blockScalar;
    const joined = marker === '>'
      ? lines.map((item) => item.trim()).join(' ').trim()
      : lines.join('\n').replace(/\s+$/, '');
    fields[key] = joined;
    blockScalar = null;
  };
  for (const line of raw.split(/\r?\n/)) {
    if (flowArray) {
      flowArray.text += ' ' + stripComment(line).trim();
      if (hasUnclosedBracket(flowArray.text) === false) {
        const text = flowArray.text.trim();
        fields[flowArray.key] = text.startsWith('[') && text.endsWith(']')
          ? splitInlineArray(text.slice(1, -1))
          : unquote(text);
        flowArray = null;
      }
      continue;
    }
    if (blockScalar) {
      const indented = /^\s+/.exec(line);
      if (line.trim() !== '' && indented && indented[0].length >= 1) {
        blockScalar.lines.push(line.trim());
        continue;
      }
      finishBlockScalar();
      if (!line.trim() || line.trim().startsWith('#')) continue;
    }
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const listCont = /^\s+-\s+(.+?)(?:\s+#.*)?$/.exec(line);
    if (listCont && currentListKey) {
      const value = unquote(listCont[1].trim());
      if (value !== '') fields[currentListKey].push(value);
      continue;
    }
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1];
    let value = stripComment(kv[2]).trim();
    currentListKey = null;
    if (value === '>' || value === '|' || value === '>-' || value === '|-') {
      blockScalar = { key, marker: value[0], lines: [] };
      continue;
    }
    if (value === '') {
      // Look ahead is handled by the next-line list continuation above; initialize as array
      // only when a following "- " appears (we initialize here and prune empty arrays later).
      fields[key] = [];
      currentListKey = key;
    } else if (value.startsWith('[') && value.endsWith(']')) {
      fields[key] = splitInlineArray(value.slice(1, -1));
    } else if (value.startsWith('[')) {
      flowArray = { key, text: value };
    } else if (value === 'null' || value === '~') {
      fields[key] = null;
    } else if (value === 'true' || value === 'false') {
      fields[key] = value === 'true';
    } else if (/^-?\d+(?:\.\d+)?$/.test(value)) {
      fields[key] = Number(value);
    } else {
      fields[key] = unquote(value);
    }
  }
  finishBlockScalar();
  if (flowArray) {
    // 括号没闭合（笔记被截断/手改坏）：按已累积内容尽量恢复，不至于整字段丢失。
    const text = flowArray.text.trim();
    fields[flowArray.key] = text.startsWith('[')
      ? splitInlineArray(text.replace(/^\[/, '').replace(/\]$/, ''))
      : unquote(text);
    flowArray = null;
  }
  // Prune placeholder empty arrays that never received a continuation item.
  for (const key of Object.keys(fields)) {
    if (Array.isArray(fields[key]) && fields[key].length === 0) delete fields[key];
  }
  return { fields, body, raw };
}

/** 括号是否还没闭合（引号内的方括号不算）。用于跨行 flow 数组续行判断。 */
function hasUnclosedBracket(text) {
  let depth = 0;
  let quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote && text[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '[') depth += 1;
    else if (ch === ']') depth -= 1;
  }
  return depth > 0;
}

function stripComment(value) {
  // Remove trailing # comment only when preceded by whitespace and not inside quotes.
  // 不能按“括号 depth”判断：跨行 flow 数组的收尾行是 `  p3]   # note`，
  // 单独看这一行时 ] 会把 depth 压到 -1，注释就剥不掉，整个数组退化成字符串。
  let quote = null;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (quote) {
      if (ch === quote && value[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '#' && (i === 0 || /\s/.test(value[i - 1]))) return value.slice(0, i);
  }
  return value;
}

/**
 * Split the inside of a YAML flow sequence on commas, but never inside quotes.
 * 真实笔记里有 `authors: ["Crampin, S."]` 这种带逗号的引号项 —— 直接
 * `split(',')` 会把它切成 `"Crampin` 和 `S."` 两条残片（大量条目受影响）。
 */
function splitInlineArray(text) {
  const parts = [];
  let buffer = '';
  let quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote && text[i - 1] !== '\\') quote = null;
      buffer += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      buffer += ch;
      continue;
    }
    if (ch === ',') {
      parts.push(buffer);
      buffer = '';
      continue;
    }
    buffer += ch;
  }
  parts.push(buffer);
  return parts
    .map((item) => unquote(item.trim()))
    .filter((item) => item !== '');
}

function unquote(value) {
  const s = String(value).trim();
  if (s.length >= 2 && ((s[0] === '"' && s[s.length - 1] === '"') || (s[0] === "'" && s[s.length - 1] === "'"))) {
    return s.slice(1, -1).replace(/\\"/g, '"').replace(/\\'/g, "'");
  }
  return s;
}

function list(value) {
  if (Array.isArray(value)) return value.filter((item) => typeof item === 'string');
  return [];
}

function str(value) {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  return '';
}

/** 按 id 切出 _raw/text/<id>.txt 的逐页文本。 */
export function parseTextPages(text) {
  const pages = [];
  let current = null;
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = PAGE_RE.exec(line);
    if (match) {
      if (current) pages.push(current);
      current = { page: Number(match[1] || match[2]), lines: [] };
    } else if (current) {
      current.lines.push(line);
    }
  }
  if (current) pages.push(current);
  return pages.map((entry) => ({ page: entry.page, text: entry.lines.join('\n').trim() }));
}

export function pageDigits(n) {
  const value = Number(n);
  if (!Number.isFinite(value) || value < 1) return null;
  return String(Math.floor(value)).padStart(2, '0');
}

/**
 * 扫描库：递归找 notes 目录下的 md，读 frontmatter，统计 _raw 页/图，返回论文数组。
 * 不读 index.md（它的表格是给人的统计，笔记才是事实源）。
 */
// 页数只取决于 _raw/text/<id>.txt（逐页标记数）。host 每次缓存重建都会把
// 624 篇全文重新读一遍，冷扫描因此从「几十毫秒」涨到「秒级」。这里按
// stat(size+mtime) 记住页数：文件没变就不再读正文；原地重抽仍能失效。
// 上限避免测试/长期运行累积几十万个临时路径。
const PAGE_COUNT_MEMO = new Map();
const PAGE_COUNT_MEMO_MAX = 2000;

function countTextPages(textPath) {
  let stat;
  try {
    stat = fs.statSync(textPath);
  } catch {
    return 0;
  }
  const cached = PAGE_COUNT_MEMO.get(textPath);
  if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
    return cached.pages;
  }
  let pages = 0;
  try {
    pages = parseTextPages(fs.readFileSync(textPath, 'utf8')).length;
  } catch {
    pages = 0;
  }
  if (PAGE_COUNT_MEMO.size >= PAGE_COUNT_MEMO_MAX) {
    const oldest = PAGE_COUNT_MEMO.keys().next().value;
    if (oldest !== undefined) PAGE_COUNT_MEMO.delete(oldest);
  }
  PAGE_COUNT_MEMO.set(textPath, { size: stat.size, mtimeMs: stat.mtimeMs, pages });
  return pages;
}

export function scanPapers(kbPath, { logger } = {}) {
  const root = path.resolve(kbPath);
  const papers = [];
  const seen = new Set();
  let noteCount = 0;

  function walk(dir, depth) {
    if (depth > 8) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === '_meta' || entry.name === '.scratch') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'notes') {
          let noteFiles;
          try {
            noteFiles = fs.readdirSync(full).filter((n) => n.endsWith('.md')).sort();
          } catch (error) {
            if (logger?.warn) logger.warn('[lectero] 读取 notes 目录失败', full, error.message);
            continue;
          }
          for (const file of noteFiles) {
            noteCount += 1;
            const notePath = path.join(full, file);
            let markdown;
            try {
              markdown = fs.readFileSync(notePath, 'utf8');
            } catch (error) {
              if (logger?.warn) logger.warn('[lectero] 读取笔记失败', notePath, error.message);
              continue;
            }
            const { fields, body } = parseFrontmatter(markdown);
            const id = str(fields.id) || file.replace(/\.md$/, '');
            if (!isValidId(id)) continue;
            if (seen.has(id)) continue;
            seen.add(id);

            const relSource = fields.source == null ? null : str(fields.source);
            let sourcePath = null;
            if (relSource) {
              const resolved = path.resolve(path.dirname(notePath), relSource);
              if (resolved.startsWith(root + path.sep) && fs.existsSync(resolved)) sourcePath = resolved;
            }
            const textPath = path.join(root, '_raw', 'text', id + '.txt');
            const figuresDir = path.join(root, '_raw', 'figures', id);
            const textPages = countTextPages(textPath);
            let figureCount = 0;
            try {
              figureCount = fs.readdirSync(figuresDir).filter((n) => /^p\d+\.png$/i.test(n)).length;
            } catch {
              figureCount = 0;
            }
            if (fields.type === 'synthesis' || fields.type === 'convention' || fields.type === 'index') {
              // Still include: the library is the user's; they can ignore synthesis entries.
            }
            papers.push({
              id,
              title: str(fields.title) || id,
              authors: list(fields.authors),
              year: Number.isFinite(Number(fields.year)) ? Number(fields.year) : null,
              type: str(fields.type) || 'article',
              journal: str(fields.journal),
              doi: str(fields.doi),
              topic: list(fields.topic),
              region: list(fields.region),
              method: list(fields.method),
              tags: list(fields.tags),
              related: list(fields.related),
              summary: str(fields.summary).replace(/\s*\n\s*/g, ' ').trim(),
              source: sourcePath,
              notePath,
              noteMtime: (() => {
                try { return fs.statSync(notePath).mtimeMs; } catch { return null; }
              })(),
              textPages,
              figureCount,
              hasPdf: sourcePath !== null,
              bodyLength: body.length,
              // 写综述要用到的几档 frontmatter：可靠性分档决定这条数值能不能引，
              // data-type 决定它是不是「关于地球的证据」，interpretation 决定这句话
              // 是原文自述还是本库推断 —— 三者都是综述正文必须交代的口径。
              reliability: str(fields.reliability),
              dataType: list(fields['data-type']),
              interpretation: str(fields.interpretation),
              depthRange: Array.isArray(fields['depth-range-km']) ? fields['depth-range-km'] : [],
              affectsSynthesis: list(fields['affects-synthesis']),
              figureVerified: str(fields['figure-verified']) || null,
            });
          }
          continue;
        }
        walk(full, depth + 1);
      }
    }
  }

  walk(root, 0);
  papers.sort((a, b) => a.id.localeCompare(b.id));
  return { papers, noteCount };
}

export function readPaperDetail(kbPath, id, paper) {
  const root = path.resolve(kbPath);
  const textPath = path.join(root, '_raw', 'text', id + '.txt');
  let pages = [];
  try {
    pages = parseTextPages(fs.readFileSync(textPath, 'utf8'));
  } catch {
    pages = [];
  }
  const figuresDir = path.join(root, '_raw', 'figures', id);
  let figures = [];
  try {
    figures = fs.readdirSync(figuresDir)
      .filter((n) => /^p(\d+)\.png$/i.test(n))
      .map((n) => Number(/^p(\d+)\.png$/i.exec(n)[1]))
      .sort((a, b) => a - b);
  } catch {
    figures = [];
  }
  return {
    paper,
    pages,
    figures,
    // 图是稀疏页码（p1/p3/p10…），要用最大页码而不是图数量，否则没有逐页
    // 文本的论文会把总页数算少，阅读器续读位置被错误夹取。
    pageCount: Math.max(pages.length, paper?.textPages || 0, figures.reduce((max, page) => Math.max(max, page), 0)),
  };
}

/**
 * lib/review.js — 写综述要用的三样东西：证据矩阵、参考文献、引文雪球。
 *
 * 这三样都不是新概念，是从开源社区现成的做法搬过来的：
 * - 矩阵（synthesis matrix / literature matrix）是系统综述的标准工件：
 *   Zotero + Better Notes、Obsidian + Dataview 的文献表、PRISMA 流程里的
 *   "evidence table" 都是同一件东西 —— 一行一篇、一列一个可比字段，
 *   写正文时按列横向比，一眼就能看出哪几篇真的可比。
 * - 参考文献直接出 BibTeX（Zotero + Better BibTeX 的做法）：库里的
 *   authors/year/journal/doi 本来就是按 BibTeX 口径写的，转过去不丢信息。
 * - 引文雪球（Wohlin 的 backward/forward snowballing，也是 ResearchRabbit、
 *   Litmaps 的做法）：顺着 related 边往前、顺着别人的 related 边往后，
 *   比关键词检索更容易找到真正该读的那几篇。
 *
 * 本模块只做纯计算，不碰文件系统、不调模型 —— 好测。
 */

var MAX_CELL = 220;

export var MATRIX_COLUMNS = [
  { key: 'year', label: '年份', width: 6 },
  { key: 'firstAuthor', label: '第一作者', width: 14 },
  { key: 'title', label: '标题', width: 40 },
  { key: 'journal', label: '期刊/来源', width: 18 },
  { key: 'type', label: '类型', width: 12 },
  { key: 'topic', label: '主题', width: 18 },
  { key: 'region', label: '地区', width: 14 },
  { key: 'method', label: '方法', width: 18 },
  { key: 'dataType', label: '数据类型', width: 14 },
  { key: 'reliability', label: '可靠性', width: 10 },
  { key: 'interpretation', label: '口径', width: 10 },
  { key: 'depthRange', label: '深度 km', width: 10 },
  { key: 'summary', label: '结论摘要', width: 60 },
  { key: 'related', label: '关联数', width: 8 },
  { key: 'read', label: '已读', width: 5 },
];

var COLUMN_BY_KEY = new Map(MATRIX_COLUMNS.map(function (column) { return [column.key, column]; }));

var DEFAULT_COLUMNS = ['year', 'firstAuthor', 'title', 'journal', 'reliability', 'summary'];

/** 只保留认识的列，顺序按用户给的顺序；空列表回退到默认列。 */
export function resolveColumns(keys) {
  var wanted = Array.isArray(keys) && keys.length > 0 ? keys : null;
  if (!wanted) return DEFAULT_COLUMNS.slice();
  var out = [];
  for (var i = 0; i < wanted.length; i += 1) {
    var key = wanted[i];
    if (COLUMN_BY_KEY.has(key) && out.indexOf(key) === -1) out.push(key);
  }
  return out.length ? out : DEFAULT_COLUMNS.slice();
}

export function columnLabel(key) {
  var column = COLUMN_BY_KEY.get(key);
  return column ? column.label : key;
}

/** "Crampin, S." → "Crampin"；没有逗号的（机构名）原样返回。 */
export function firstAuthorName(authors) {
  var name = Array.isArray(authors) && authors.length ? String(authors[0] || '') : '';
  var trimmed = name.trim().replace(/^["']|["']$/g, '');
  var comma = trimmed.indexOf(',');
  return (comma > 0 ? trimmed.slice(0, comma) : trimmed).trim();
}

function clip(value, max) {
  var text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  return text.length > max ? text.slice(0, Math.max(1, max - 1)) + '…' : text;
}

function joinList(value, max) {
  if (Array.isArray(value)) return clip(value.slice(0, 4).join('、'), max);
  return clip(value, max);
}

/** 一篇论文 → 一行单元格（值与显示文本分开，导出时按需取）。 */
export function paperRow(paper, keys) {
  function cell(key) {
    switch (key) {
      case 'year': return paper.year ? String(paper.year) : '';
      case 'firstAuthor': return firstAuthorName(paper.authors);
      case 'title': return String(paper.title || paper.id || '');
      case 'journal': return String(paper.journal || '');
      case 'type': return String(paper.type || '');
      case 'topic': return joinList(paper.topic, MAX_CELL);
      case 'region': return joinList(paper.region, MAX_CELL);
      case 'method': return joinList(paper.method, MAX_CELL);
      case 'dataType': return joinList(paper.dataType, MAX_CELL);
      case 'reliability': return String(paper.reliability || '');
      case 'interpretation': return String(paper.interpretation || '');
      case 'depthRange': return Array.isArray(paper.depthRange) && paper.depthRange.length === 2
        ? paper.depthRange.join('–') : '';
      case 'summary': return clip(paper.summary, MAX_CELL);
      case 'related': return Array.isArray(paper.related) ? String(paper.related.length) : '0';
      case 'read': return paper.read ? '✓' : '';
      default: return '';
    }
  }
  var wanted = Array.isArray(keys) && keys.length ? keys : null;
  var row = { id: paper.id };
  for (var i = 0; i < MATRIX_COLUMNS.length; i += 1) {
    var key = MATRIX_COLUMNS[i].key;
    if (wanted && wanted.indexOf(key) === -1) continue;
    row[key] = cell(key);
  }
  return row;
}

/**
 * 组矩阵。筛选放服务端做，因为筛选条件（主题/地区/可靠性/是否读过）
 * 全是 frontmatter 字段；650 行全量传给浏览器不如在 Host 上先筛。
 */
export function buildMatrix(papers, options) {
  var opts = options || {};
  var columns = resolveColumns(opts.columns);
  var filter = opts.filter && typeof opts.filter === 'object' ? opts.filter : {};
  var needle = String(filter.query || '').trim().toLowerCase();

  var rows = Array.isArray(papers) ? papers.slice() : [];
  if (Array.isArray(filter.topic) && filter.topic.length) {
    rows = rows.filter(function (paper) {
      return (paper.topic || []).some(function (tag) { return filter.topic.indexOf(tag) !== -1; });
    });
  }
  if (Array.isArray(filter.region) && filter.region.length) {
    rows = rows.filter(function (paper) {
      return (paper.region || []).some(function (tag) { return filter.region.indexOf(tag) !== -1; });
    });
  }
  if (Array.isArray(filter.reliability) && filter.reliability.length) {
    rows = rows.filter(function (paper) { return filter.reliability.indexOf(paper.reliability) !== -1; });
  }
  if (filter.unreadOnly) rows = rows.filter(function (paper) { return !paper.read; });
  // ids：只留选中的那几篇。面板里勾了行还导出全量，那个勾选框就是个谎话。
  if (Array.isArray(filter.ids) && filter.ids.length) {
    var wanted = {};
    filter.ids.forEach(function (id) { wanted[String(id)] = true; });
    rows = rows.filter(function (paper) { return wanted[paper.id]; });
  }
  if (needle) {
    rows = rows.filter(function (paper) {
      var haystack = [
        paper.title, paper.id, (paper.authors || []).join(' '),
        paper.summary || '', (paper.topic || []).join(' '),
        (paper.region || []).join(' '), (paper.method || []).join(' '),
      ].join(' ').toLowerCase();
      return haystack.indexOf(needle) !== -1;
    });
  }

  var sort = opts.sort || 'year-desc';
  var rank = { verified: 0, 'single-pass': 1, derived: 2 };
  rows.sort(function (a, b) {
    if (sort === 'year-asc') return (a.year || 0) - (b.year || 0);
    if (sort === 'title') return String(a.title || '').localeCompare(String(b.title || ''));
    if (sort === 'reliability') {
      var ra = rank[a.reliability];
      var rb = rank[b.reliability];
      return (ra === undefined ? 3 : ra) - (rb === undefined ? 3 : rb) || (b.year || 0) - (a.year || 0);
    }
    return (b.year || 0) - (a.year || 0);
  });

  var matched = rows.length;
  var offset = Number.isFinite(opts.offset) && opts.offset > 0 ? Math.floor(opts.offset) : 0;
  var limit = Number.isFinite(opts.limit) && opts.limit > 0 ? Math.floor(opts.limit) : 0;
  if (offset) rows = rows.slice(offset);
  if (limit) rows = rows.slice(0, limit);

  return {
    columns: columns,
    total: matched,
    offset: offset,
    rows: rows.map(function (paper) { return paperRow(paper, columns); }),
  };
}

function escapePipe(text) {
  return String(text == null ? '' : text).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/** Markdown 表格：直接粘进综述草稿或 Obsidian 就能用。 */
export function toMarkdown(matrix) {
  var columns = matrix.columns;
  var head = '| ' + columns.map(columnLabel).join(' | ') + ' |';
  var rule = '| ' + columns.map(function (key) {
    return '-'.repeat(Math.max(3, columnLabel(key).length * 2));
  }).join(' | ') + ' |';
  var body = matrix.rows.map(function (row) {
    return '| ' + columns.map(function (key) { return escapePipe(row[key]); }).join(' | ') + ' |';
  });
  return [head, rule].concat(body).join('\n');
}

function csvCell(value) {
  var text = String(value == null ? '' : value);
  return /[",\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

/** CSV（Excel 直接开）：中文列名带 BOM，不然 Excel 会乱码。 */
export function toCsv(matrix) {
  var lines = [matrix.columns.map(function (key) { return csvCell(columnLabel(key)); }).join(',')];
  matrix.rows.forEach(function (row) {
    lines.push(matrix.columns.map(function (key) { return csvCell(row[key]); }).join(','));
  });
  return '\uFEFF' + lines.join('\r\n');
}

var TYPE_MAP = {
  article: 'article',
  'thesis-master': 'mastersthesis',
  'thesis-doctoral': 'phdthesis',
  proceedings: 'inproceedings',
  book: 'book',
  report: 'techreport',
  'software-doc': 'misc',
  synthesis: 'misc',
  guide: 'misc',
};

/** 只转义会破坏 BibTeX 的字符；花括号本身要留着（缩写保护）。 */
function bibEscape(text) {
  return String(text == null ? '' : text).replace(/([&%$#_])/g, '\\$1').replace(/\r?\n/g, ' ');
}

/** 引文 key：姓 + 年 + 标题里第一个有意义的词（Zotero 默认口径类似）。 */
export function bibKey(paper) {
  var surname = (firstAuthorName(paper.authors) || 'anon').toLowerCase().replace(/[^a-z0-9]/g, '') || 'anon';
  var year = paper.year || 'nd';
  var stop = ['a', 'an', 'the', 'on', 'of', 'in', 'for', 'and', 'to', 'from', 'with'];
  var word = String(paper.title || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .find(function (token) { return token && token.length > 2 && stop.indexOf(token) === -1; }) || 'paper';
  return surname + year + word;
}

/** 库里的 authors 已经是 "Surname, Given"，直接能当 BibTeX 的 author 字段。 */
export function toBibtex(papers) {
  var usedKeys = new Set();
  var entries = [];
  (Array.isArray(papers) ? papers : []).forEach(function (paper) {
    var kind = TYPE_MAP[paper.type] || 'article';
    var base = bibKey(paper);
    // 同一作者同年两篇：加 b/c/... 后缀，保证 key 全局唯一（BibTeX 硬要求）。
    // 后缀不能只看 base 的计数：别的论文的 base 可能刚好等于我们生成的
    // `base + b`，所以直接拿 usedKeys 探测到不冲突为止。
    var key = base;
    var seen = 0;
    while (usedKeys.has(key)) {
      seen += 1;
      // 前 26 个冲突用 b..z；再往后必须转数字，否则会生成 `{`、`|` 等
      // 非法 cite-key 字符，直接把 BibTeX 文件写坏。
      key = base + (seen <= 25 ? String.fromCharCode(96 + seen + 1) : String(seen + 1));
    }
    usedKeys.add(key);

    var fields = [];
    var authors = Array.isArray(paper.authors) ? paper.authors.filter(Boolean) : [];
    if (authors.length) fields.push(['author', authors.join(' and ')]);
    if (paper.title) fields.push(['title', '{' + bibEscape(paper.title) + '}']);
    if (paper.year) fields.push(['year', String(paper.year)]);
    if (paper.journal) {
      var field = kind === 'inproceedings' ? 'booktitle' : (kind === 'article' ? 'journal' : 'howpublished');
      fields.push([field, bibEscape(paper.journal)]);
    }
    if (paper.doi) fields.push(['doi', String(paper.doi)]);
    if (!paper.year) fields.push(['note', '年份未记录']);

    var body = fields.map(function (pair) {
      return '  ' + pair[0] + ' = {' + pair[1] + '}';
    }).join(',\n');
    entries.push('@' + kind + '{' + key + ',\n' + body + '\n}');
  });
  return entries.join('\n\n') + (entries.length ? '\n' : '');
}

/**
 * 引文雪球：
 * - backward（它引了谁）= 本篇的 related 字段；
 * - forward（谁引了它）= 全库里 related 指向它的篇目；
 * - syntheses = 哪些答案层 synthesis 卡登记了它。
 * Wohlin 的 snowballing 就是这两条边来回走，比关键词检索准得多。
 */
export function snowball(papers, id) {
  var list = Array.isArray(papers) ? papers : [];
  var byId = new Map(list.map(function (paper) { return [paper.id, paper]; }));
  var paper = byId.get(id);
  if (!paper) return null;

  var backward = (paper.related || []).filter(function (rid) { return byId.has(rid); });
  var forward = [];
  var syntheses = [];
  list.forEach(function (other) {
    if (other.id === id) return;
    if ((other.related || []).indexOf(id) !== -1) forward.push(other.id);
    if ((other.affectsSynthesis || []).indexOf(id) !== -1 && other.type === 'synthesis') syntheses.push(other.id);
  });
  function brief(rid) {
    var item = byId.get(rid);
    return {
      id: rid,
      title: item ? item.title : rid,
      year: item ? item.year : null,
      reliability: item ? item.reliability : '',
    };
  }
  return {
    id: id,
    title: paper.title,
    backward: backward.map(brief),
    forward: forward.map(brief),
    syntheses: syntheses.map(brief),
  };
}

/**
 * 综述进度体检：写综述最怕的不是读得少，而是「读了很多但没形成可比的结构」。
 * 这里只报事实，不给建议。
 */
export function reviewHealth(papers) {
  var list = Array.isArray(papers) ? papers : [];
  var byReliability = { verified: 0, 'single-pass': 0, derived: 0, unknown: 0 };
  var byType = {};
  var withDoi = 0;
  var withPdf = 0;
  var unread = 0;
  list.forEach(function (paper) {
    var bucket = Object.prototype.hasOwnProperty.call(byReliability, paper.reliability)
      ? paper.reliability : 'unknown';
    byReliability[bucket] += 1;
    byType[paper.type || 'unknown'] = (byType[paper.type || 'unknown'] || 0) + 1;
    if (paper.doi) withDoi += 1;
    if (paper.hasPdf) withPdf += 1;
    if (!paper.read) unread += 1;
  });
  return {
    total: list.length,
    byReliability: byReliability,
    byType: byType,
    withDoi: withDoi,
    withPdf: withPdf,
    unread: unread,
    // 能不能直接出参考文献：DOI 覆盖率是最硬的门槛。
    citableRatio: list.length ? Math.round((withDoi / list.length) * 1000) / 1000 : 0,
  };
}

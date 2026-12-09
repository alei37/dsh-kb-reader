/**
 * lib/outline.js — 从 pdftotext 的逐页纯文本里抽小节标题，给客户端做目录侧栏。
 *
 * 这里做的是"猜"而不是"读"：pdftotext 的输出里没有字号、字重、缩进，一行是不是
 * 标题只能靠编号形态 + 词形判断。规则基本都是在真实库上一条条试出来的脏数据：
 *   - 双栏排版会把标题和隔壁栏的正文拼成一行（中间是一长串空格），先按长空白切开；
 *   - 中文期刊整段用全角数字（０１２＋．），判定前先折成半角；
 *   - 页眉常是「页码 + 刊名」，形态恰好也像「编号 + 标题」，靠段号上限挡掉；
 *   - 部分 PDF 的字母被拆成一格一个（1 I N T R O D U C T I O N），要合并回可读的词；
 *   - 目录页（CONTENTS / 目录）里全是「标题 ...... 页码」的点线行，页码是印刷页码
 *     而不是 PDF 页序，拿它跳页会跳错，所以整类行直接跳过，改在正文里找同名标题。
 *
 * 抽不出来是正常结果（扫描版 PDF 只有图没有字），一律返回 []，不抛错。
 */

const MAX_ITEMS = 120;      // 侧栏再长也没人翻：120 条已经覆盖整本专著
const MAX_TITLE = 80;       // 超过这个长度的九成是把正文段落误判成标题
const MAX_RAW_TITLE = 120;  // 截断前的原文上限，更长的说明根本不是标题
const MAX_SECTION_NO = 40;  // 小节号上限：页码 2959、年份 2019 都超过它
const MAX_PAGE_GAP = 2;     // 同一标题在相邻几页重复（续页/页眉），只留第一次

// 固定小节：不编号也要收进目录，读者靠它一步跳到参考文献/致谢。
const FIXED_SECTIONS = [
  'references', 'reference', 'bibliography',
  'acknowledgements', 'acknowledgments', 'acknowledgement', 'acknowledgment',
  'summary',
  '附录', '参考文献', '致谢', '谢辞',
];

// 摘要不进目录：真期刊的目录从不列摘要（AGU 的 SUMMARY 是正文第一节，另说）。
// 摘要就印在标题页上，页码和引言一样，列出来只会多一条点不动的东西。
const ABSTRACT_ONLY = new Set(['abstract', '摘要', '提要', '内容提要', '摘 要']);
// 这些在整个文档里只该出现一次，重复出现基本是页眉，全局去重而不是仅相邻页去重。
const ONCE_ONLY = new Set([
  'references', 'reference', 'bibliography', 'acknowledgements', 'acknowledgments',
  'acknowledgement', 'acknowledgment', 'abstract', 'summary', '参考文献', '致谢', '谢辞',
]);

// 正文/页眉/文献表里长这样，但不是标题。
const NOISE_MARKERS = [
  '中图分类号', '收稿日期', '收修定稿', '作者简介', '基金项目', '通信作者',
  'doi:', 'doi：', 'http', 'www.', 'et al', '@', 'pp.', 'vol.', 'issn',
];

const CJK = '\\u3400-\\u4dbf\\u4e00-\\u9fff';
const CJK_RE = new RegExp('[' + CJK + ']');
const CJK_RUN_RE = new RegExp('[' + CJK + ']{2,}');
const LATIN_RUN_RE = /[A-Za-z]{2,}/;
// 目录页的点线：CONTENTS 里每条都是「标题 ....... 12」
const DOT_LEADER_RE = /(?:\.{4,}|\u2026{2,}|\u00b7{4,})/;

// 字母被拆开时用来把合并后的串重新切开。只收论文小节里的高频词；收不全没关系，
// 切不出来的部分照原样留在标题里，仍然能点着跳页。
const SPACED_WORDS = [
  'INTRODUCTION', 'BACKGROUND', 'GEOLOGICAL', 'GEOLOGIC', 'GEOLOGY', 'SETTING',
  'TECTONIC', 'TECTONICS', 'REGIONAL', 'LOCAL', 'STUDY', 'AREA', 'OVERVIEW',
  'DATA', 'DATASET', 'AND', 'OR', 'THE', 'OF', 'IN', 'ON', 'TO', 'FOR', 'WITH',
  'FROM', 'AT', 'BY', 'AS', 'IS', 'ARE',
  'METHOD', 'METHODS', 'METHODOLOGY', 'MODEL', 'MODELS', 'MODELLING', 'MODELING',
  'PARAMETRIZATION', 'PARAMETERIZATION', 'INVERSION', 'INVERSIONS', 'TOMOGRAPHY',
  'TOMOGRAPHIC', 'SYNTHETIC', 'EXAMPLES', 'EXAMPLE', 'TEST', 'TESTS', 'USING',
  'RESULTS', 'RESULT', 'DISCUSSION', 'CONCLUSIONS', 'CONCLUSION', 'CONCLUDING',
  'SUMMARY', 'APPENDIX', 'REFERENCES', 'ACKNOWLEDGEMENTS', 'ACKNOWLEDGMENTS',
  'SEISMIC', 'SEISMOLOGY', 'SEISMICITY', 'EARTHQUAKE', 'EARTHQUAKES',
  'SHEAR', 'WAVE', 'WAVES', 'SPLITTING', 'ANISOTROPY', 'ANISOTROPIC',
  'CRUST', 'CRUSTAL', 'MANTLE', 'UPPER', 'LOWER', 'DEEP', 'SHALLOW',
  'PHASE', 'VELOCITY', 'VELOCITIES', 'MAP', 'MAPS', 'IMAGING', 'STRUCTURE',
  'RECEIVER', 'FUNCTION', 'FUNCTIONS', 'JOINT', 'CONSTRAINTS',
  'AZIMUTHAL', 'AZIMUTH', 'POLARIZATION', 'POLARIZATIONS', 'FAST', 'FASTER',
  'SLOW', 'STRESS', 'FAULT', 'FAULTS', 'DEFORMATION', 'FLOW',
  'DOUBLET', 'DOUBLETS', 'ANALYSIS', 'ESTIMATES', 'ESTIMATION', 'MEASUREMENTS',
  'DEPTH', 'ORIGIN', 'INTERPRETATION', 'IMPLICATIONS', 'THEORETICAL',
  'FRAMEWORK', 'CASE', 'VERTICAL', 'INCIDENCE', 'CONCEPTUAL',
  'EXPERIMENTAL', 'EXPERIMENTS', 'EXPERIMENT', 'SIMULATION', 'SIMULATIONS',
  'PROPAGATION', 'FIRST', 'ORDER', 'PERTURBATION', 'SINGULAR', 'DIRECTIONS',
  'CURRENT', 'OBSERVATIONS', 'OBSERVATION', 'EVIDENCE', 'PRELIMINARY',
  'OBSERVABLES', 'SELECTION', 'TEMPORAL', 'SPATIAL', 'VARIATIONS', 'CHANGES',
  'CHARACTERISTICS', 'FEATURES', 'PATTERNS', 'PATTERN', 'GLOBAL', 'SCALE',
  'NUMERICAL', 'MAGNITUDE', 'LOCATION', 'LOCATIONS', 'RELOCATION', 'PICKING',
  'QUALITY', 'ERROR', 'ERRORS', 'UNCERTAINTY', 'INTRODUCTORY', 'ATTENUATION',
  'SPLIT', 'SPLITS', 'WAVE-FORM', 'WAVEFORM', 'WAVEFORMS', 'TRAVEL', 'TRAVELTIME',
  'LAYER', 'LAYERS', 'STRIPPING', 'CONVERTED', 'CONVERT', 'CONDITIONING',
  'ACQUISITION', 'PROCESSING', 'MIGRATION', 'PROFILE', 'PROFILES', 'SECTION',
  'PRIOR', 'PRE', 'POST', 'APPLICATION', 'APPLICATIONS', 'METHODOLOGICAL',
  'EXTRACTION', 'EVALUATION', 'COMPARISON', 'DETERMINATION', 'INVESTIGATION',
  'CHARACTERIZATION', 'CHARACTERISATION', 'IDENTIFICATION', 'CLASSIFICATION',
  'REMARKS', 'TRANSVERSELY', 'ISOTROPIC', 'DIPPING', 'SYMMETRY', 'AXIS', 'MEDIUM',
  'A', 'I', // 冠词也当词：否则 "MEDIUM WITH A DIPPING" 会被粘成 "WITHA"
  'REAL', 'SURFACE', 'SURFACES', 'SUB', 'SURFACE-WAVE', 'WAVE-LIKE',

  'CONCLUDING', 'FUTURE', 'WORK', 'PERSPECTIVE', 'PERSPECTIVES', 'LIMITATIONS',
].filter((word, index, all) => all.indexOf(word) === index);
const SPACED_WORD_SET = new Set(SPACED_WORDS);
const SPACED_MAX_WORD = SPACED_WORDS.reduce((max, word) => Math.max(max, word.length), 0);

/** 全角数字/标点折成半角：中文期刊整段用全角，不折等于认不出编号。 */
function normalizeWidths(text) {
  return String(text)
    .replace(/[\uff10-\uff19]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xff10 + 48))
    .replace(/[\uff0e\u3002]/g, '.')
    .replace(/\uff08/g, '(')
    .replace(/\uff09/g, ')')
    .replace(/\u3000/g, ' ');
}

/** 去掉两个中日韩字符之间的空格：两端对齐的中文标题会被 pdftotext 打散。 */
function squeezeCjk(text) {
  const re = new RegExp('([' + CJK + '])[ \\t]+(?=[' + CJK + '])', 'g');
  let out = text;
  let prev = '';
  while (prev !== out) {
    prev = out;
    out = out.replace(re, '$1');
  }
  return out;
}

/** 用词表把 "PROPAGATIONOFSHEARWAVES" 重新切回 "PROPAGATION OF SHEAR WAVES"。 */
function respace(compact) {
  if (compact === '') return '';
  const n = compact.length;
  const best = new Array(n + 1).fill(null);
  best[n] = { score: 0, next: n, word: null };
  for (let i = n - 1; i >= 0; i -= 1) {
    // 兜底：认不出的字符单独留一格，后面再挂到相邻词上
    let choice = { score: best[i + 1].score, next: i + 1, word: null };
    // 冠词只有 1 个字符，也要参与切分
    const minLen = (compact[i] === 'A' || compact[i] === 'I') ? 1 : 2;
    for (let len = Math.min(SPACED_MAX_WORD, n - i); len >= minLen; len -= 1) {
      const piece = compact.slice(i, i + len);
      if (!SPACED_WORD_SET.has(piece)) continue;
      const tail = best[i + len];
      if (!tail) continue;
      const score = len + tail.score; // 认出的字符越多越好，长词自然占优
      if (score > choice.score) choice = { score, next: i + len, word: piece };
    }
    best[i] = choice;
  }
  const words = [];
  let i = 0;
  while (i < n) {
    const step = best[i];
    if (step.word) { words.push(step.word); i = step.next; continue; }
    let j = i;
    while (j < n && !best[j].word) j += 1;
    const chunk = compact.slice(i, j);
    // 单字残片挂到上一个词上（免得 WAV + E 被拆开），成段的残片另起一个词
    if (chunk.length <= 1 && words.length > 0) words[words.length - 1] += chunk;
    else words.push(chunk);
    i = j;
  }
  return words.join(' ');
}

/** 字母被拆成一格一个时（A B C / WAV E S），合并成整串再按词表重切。 */
function mergeSpacedLetters(text) {
  // 跨行拼接的标题用 \u241F 标出原行边界：行内的空格是字母间隔，行间才是词间隔
  if (text.includes('\u241f')) {
    return text
      .split('\u241f')
      .map((part) => mergeSpacedLetters(part))
      .filter((part) => part !== '')
      .join(' ');
  }
  if (!/[A-Za-z]/.test(text)) return text;
  const tokens = text.split(/\s+/).filter(Boolean);
  if (tokens.length < 5) return text;
  const singleish = tokens.filter((token) => token.length <= 2).length;
  const caps = tokens.filter((token) => /^[A-Z][A-Z.'&-]*$/.test(token)).length;
  // 拆开的字母行有两个特征：词多、绝大多数只有 1~2 个字符，且几乎全大写
  if (singleish / tokens.length < 0.7 || caps / tokens.length < 0.9) return text;
  const compact = tokens.join('');
  return compact
    .split(/([-\u2014/:])/)
    .map((part) => {
      if (part === '-') return part;
      if (part === '/') return '/';
      if (part === '\u2014') return ' \u2014 ';
      if (part === ':') return ': ';
      return respace(part);
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 去掉标题尾巴上的 OCR 碎屑：印刷目录里 "问题的建立 ... ee" 这种残尾、
 * 复核后的 "Lame 定理 pe"（本应是「等」），都是扫描识别留下的噪声。
 */
function trimJunkTail(text) {
  let out = text.trim();
  // 结尾的重复单字（ee / ° °）和 1~2 个字母的小写残片
  out = out.replace(/\s+([A-Za-z])\1+\s*$/, '').trim();
  out = out.replace(/\s+[a-z]{1,2}\s*$/, '').trim();
  // 中文标题末尾粘着的一两个小写字母（"地球物理特征t"）是 OCR 的残渣，没有空格也一样
  out = out.replace(/([\u4e00-\u9fff])[a-z]{1,2}$/, '$1').trim();
  out = out.replace(/\s*[\u00b0\u02da\u02dc]+\s*$/, '').trim();
  return out;
}

/** 标题的统一整形：行界标记、中文紧排、附录编号缺空格。 */
function tidyTitle(text) {
  let out = text.replace(/\u241f/g, ' ');
  // 附录编号紧贴标题（"Appendix AThe PREM Model"）：pdftotext 丢掉了那个空格
  out = out.replace(/^(appendix|附录)\s*([A-Z])(?=[A-Z][a-z])/i, (m, word, letter) => word + ' ' + letter + ' ');
  out = squeezeCjk(out);
  return out;
}

/**
 * 去掉尾部标点：标题结尾只会是字母/数字/右括号，别的一律是 pdftotext 粘上来的
 * 段落符、撇号、竖线（"Appendix'"）。裁完变空就是没有标题，交给上层丢掉。
 */
function trimTitleEnd(text) {
  let out = text.trim();
  while (out !== '' && !/[\p{L}\p{N})\uff09\]\u3011\u300d\u300f]$/u.test(out)) {
    out = out.slice(0, -1).trim();
  }
  return out;
}

function looksLikeNoise(text) {
  const lower = text.toLowerCase();
  return NOISE_MARKERS.some((marker) => lower.includes(marker));
}

function fixedSectionLevel(title) {
  const norm = title.toLowerCase().replace(/\s+/g, ' ').trim();
  // 摘要不是目录项（见 ABSTRACT_ONLY），返回 0 让上层连「固定小节」也认不出它
  if (ABSTRACT_ONLY.has(norm)) return 0;
  if (FIXED_SECTIONS.includes(norm)) return 1;
  if (/^(appendix|appendices)\b/.test(norm)) return 1;
  if (/^附录\s*[A-Za-z一二三四五六七八九十0-9]{0,3}$/.test(norm)) return 1;
  if (/^致\s*谢$/.test(norm)) return 1;
  return 0;
}

// 中文里出现频率极高、而真标题里基本只出现一次的虚词。两个以上基本就是正文句子。
const FUNCTION_WORDS = /[的了是有在和与就也都而其对从为以及于之并且把被由如如若这那其]/g;

/** 数一数标题里有几个高频虚词，用来区分「标题」和「被折断的正文句」。 */
function functionWordCount(title) {
  return (title.match(FUNCTION_WORDS) || []).length;
}

/** 拉丁词里有多少看起来根本不像词（没有元音、夹着数字的残片）。 */
function latinJunkRatio(title) {
  const tokens = title.split(/\s+/).filter((token) => /[A-Za-z]/.test(token));
  if (tokens.length === 0) return 0;
  const junk = tokens.filter((token) => {
    const letters = token.replace(/[^A-Za-z]/g, '');
    if (letters.length === 0) return true;
    if (letters.length > 18) return true;
    // 没有元音的"词"几乎都是图表轴标签或 OCR 残渣（HZ / NRVE / SEC）
    if (!/[aeiouyAEIOUY]/.test(letters)) return true;
    if (/\d/.test(token) && letters.length < 3) return true;
    return false;
  }).length;
  return junk / tokens.length;
}

function acceptableTitle(title) {
  if (title.length < 2 || title.length > MAX_TITLE) return false;
  if (!LATIN_RUN_RE.test(title) && !CJK_RUN_RE.test(title)) return false;
  // 英文标题必须大写开头：120 s–50Hz / 1000 km / 2 ms 这类量纲行全倒在这条上
  if (!CJK_RE.test(title[0]) && !/^[A-Z]/.test(title)) return false;
  if (/^[\d\s]/.test(title)) return false;
  // 以标点起手的一定是从正文中间切出来的一截（"月、2015 年5 至8 月的波形数据…"）
  if (/^[、，。；：,.;:\-\u2013\u2014]/.test(title)) return false;
  if (/[.,;:]$/.test(title)) return false;
  if (looksLikeNoise(title)) return false;
  if (title.includes('.')) return false; // 句号=正文句子，真标题里不会出现
  if (title.includes('\u3002')) return false;
  // 括号必须先开后闭，否则是从参考文献/图注里截出来的半句
  const open = (title.match(/[(\uff08]/g) || []).length;
  const close = (title.match(/[)\uff09]/g) || []).length;
  if (close !== open) return false;
  // 参考文献条目：(2015) 这种年份括号，或 "Smith, J." 式的姓名缩写
  if (/\(\s*(19|20)\d{2}[a-z]?\s*\)/.test(title)) return false;
  if (/,\s*[A-Z]\.\s*[A-Z]?/.test(title)) return false;
  // 印刷目录的页码：(20) 结尾，或 ".... 12" 的点线残尾
  if (/[(\uff08]\s*\d{1,4}\s*[)\uff09]\s*$/.test(title)) return false;
  // 表格列头/单位占位（"Lag (s)" "Depth (km)"）
  if (UNIT_HEADER_RE.test(title)) return false;
  // 图表轴标签："Phase velocity(km/s)" —— 单词后面紧贴括号、里面是单位
  if (/[A-Za-z]\(\s*[A-Za-z]{1,6}\s*\/\s*[A-Za-z]{1,4}\s*\)\s*$/.test(title)) return false;
  // 以虚词/连词结尾的英文标题是被换行切断了半截（"DATA CONDITIONING AND"、
  // "Geometry and Kinematics of the Active"），真标题不会停在这些词上
  if (DANGLING_TAIL_RE.test(title)) return false;
  // letter-spacing 没拼干净的行会留一串孤立大写字母（"L A YERSTR I PP ING"），真标题不这么排
  const rawTokens = title.split(/\s+/).filter(Boolean);
  if (rawTokens.length >= 4 && rawTokens.filter((token) => token.length === 1).length >= 3) return false;
  // 同一片段连着重复三次以上：OCR 烂字（eee）或装饰性横线
  if (/(\S{1,3})\1\1/.test(title.replace(/\s+/g, ''))) return false;
  const latinJunk = latinJunkRatio(title);
  if (CJK_RE.test(title)) {
    // 中文标题不用逗号/分号断句（那是正文的写法），遇到就是整句被截了前几个字
    if (/[，,；;]/.test(title)) return false;
    // 以虚词开头的是正文分句，不是标题（"而研究区附近地区上地壳的…"）
    if (/^(而|并|且|但|因|所|即|也|都|还|就|可|将|把|被|使|其|这|那|该|是|在|与|和|从|对|由|以|如|若)/.test(title)) return false;
    // 中文标题的合理长度：超过 40 个字符的一定是正文（英文标题放宽到 MAX_TITLE）
    if (title.length > 40) return false;
    // 标题里塞进好几个高频虚词（的/了/是/有/在/和…），说明这是一句被折断的正文
    if (functionWordCount(title) >= 2) return false;
    // 中英混排的标题里，英文部分不该是一堆认不出的碎词（OCR 的 "Pa RMR HELM"）
    const latinTokens = title.split(/\s+/).filter((token) => /[A-Za-z]/.test(token));
    if (latinTokens.length >= 3 && latinJunk > 0.5) return false;
    return true;
  }
  // 带编号的句子会被编号分支误当成小节号（"1. At Preston New Road, Lancashire, the best…"
  // 是结论列表里的一条）。英文标题极少以这些词起手还夹着逗号，正文句子几乎都这样。
  if (SENTENCE_STARTER_RE.test(title) && title.includes(',')) return false;
  // 单字标题（"SEC"）多半是图表刻度，两个词以下还要求凑够 4 个字符
  const tokens = title.split(/\s+/).filter(Boolean);
  if (tokens.length < 2 && title.replace(/[^A-Za-z]/g, '').length < 4) return false;
  if (latinJunk > 0.5) return false;
  // 量纲行：四成以上是数字/单位符号（120 s-50Hz / 15 30 45 60 75 90 / 2 ms）
  const alnum = title.replace(/\s/g, '');
  const digitish = (alnum.match(/[\d.,;:/\-\u2013\u2014~%\u00b0\u00b1\u00d7+*=()]/g) || []).length;
  if (alnum.length > 0 && digitish / alnum.length > 0.4) return false;
  return true;
}

function truncateTitle(title) {
  if (title.length <= MAX_TITLE) return title;
  const cut = title.slice(0, MAX_TITLE);
  const space = cut.lastIndexOf(' ');
  return trimTitleEnd(space > 40 ? cut.slice(0, space) : cut);
}

/** 空行，或者独占一行的纯数字（预印本的行号、印刷页码）。 */
function isBlankish(line) {
  const text = String(line || '').trim();
  return text === '' || /^\d{1,4}$/.test(text);
}

/**
 * 从一行里认出「编号 + 标题」，返回 {level, title} 或 null。
 * context.isolated 表示这一行上下都是空行（章节标题的常见排版）。
 */
function parseHeadingLine(rawLine, context) {
  const widthFixed = normalizeWidths(rawLine);
  // 目录页的点线行：页码是印刷页码（PDF 页序还要加个偏移），用来跳页必错，整类跳过
  if (DOT_LEADER_RE.test(widthFixed)) return null;
  // 双栏排版：标题和隔壁栏的正文之间是一长串空格，只取最前面那截
  const columns = widthFixed.split(/\s{3,}/).filter((part) => part.trim() !== '');
  if (columns.length === 0) return null;
  const line = columns[0].trim();
  // 换行拼接后的 letter-spacing 标题会很长，先放进来，长度由 truncateTitle 收口
  if (line === '' || line.length > MAX_RAW_TITLE * 2) return null;

  let level = 0;
  let rest = '';

  // 中文期刊的中文标题紧贴编号（"1.1前言" "2.1 快波方向" 两种都有），所以编号后
  // 允许「空白」或「直接跟汉字」；但英文正文里的 "120 s–50Hz" 走不通，它后面是空格接数字。
  const arabic = /^(\d{1,2}(?:\.\d{1,2}){0,2})\.?(?:[ \t]+|(?=[\u4e00-\u9fff]))(.+)$/.exec(line);
  // 「第五章 引言」带分隔符；中文学位论文又常印成「第五章引言」（不留空格）。
  // 两种都收，但无分隔符的只认短标题 —— "第五章针对青藏高原东南缘的三江流动台阵
  // 与周围固定地震台站记录到的" 是正文句子，靠长度挡掉。
  const chapter = /^第([一二三四五六七八九十百0-9]{1,3})[章篇]([\s、.．：:]*)([\u4e00-\u9fff].*)$/.exec(line);
  const cnLevel1 = /^([一二三四五六七八九十]{1,3})[、.．]\s*(.+)$/.exec(line);
  const cnLevel2 = /^[(（]([一二三四五六七八九十]{1,3})[)）]\s*(.+)$/.exec(line);

  if (cnLevel2) { level = 2; rest = cnLevel2[2]; }
  else if (chapter) {
    // 章号和标题之间没有分隔符时，"第五章"后面那串多半是正文句子的开头
    // （"第五章针对青藏高原东南缘的三江流动台阵…"），只放短标题过去
    if (chapter[2] === '' && chapter[3].length > 20) return null;
    level = 1;
    rest = chapter[3];
  }
  else if (cnLevel1) { level = 1; rest = cnLevel1[2]; }
  else if (arabic) {
    const raw = arabic[1].split('.');
    // 带前导零的（"01" "007"）是图表号或页码，不是小节号
    if (raw.some((part) => part.length > 1 && part.startsWith('0'))) return null;
    const segments = raw.map((part) => Number(part));
    if (segments.some((value) => !Number.isFinite(value) || value > MAX_SECTION_NO)) return null;
    level = Math.min(segments.length, 3);
    rest = arabic[2];
  } else {
    // 没编号：固定小节（References / 参考文献 / Appendix …），
    // 以及老 AGU 那种整行大写的无编号小结（INTRODUCTION / SHEAR WAVE SPLITTING PARAMETERS）
    const bare = tidyTitle(trimTitleEnd(mergeSpacedLetters(line)));
    const bareLevel = fixedSectionLevel(bare);
    if (bareLevel) return acceptableTitle(bare) ? { level: bareLevel, title: bare } : null;
    if (PLAIN_HEADING_WORDS.has(bare.toLowerCase()) && context?.isolated) {
      return acceptableTitle(bare) ? { level: 1, title: bare } : null;
    }
    if (!isCapsHeadingFragment(bare)) return null;
    if (JOURNAL_BOILERPLATE.includes(bare)) return null;
    if (JOURNAL_NAME_RE.test(bare) || FIGURE_CAPTION_RE.test(bare) || RUNNING_HEAD_RE.test(bare)) return null;
    // 台站码（AK.BPAW / TA.TOLK）带点，已在 isCapsHeadingFragment 里排除
    const words = bare.split(/\s+/).filter(Boolean);
    // 单个词只认常见小节名，免得 "SILVER" "RESEARCH" 这种页眉词钻进来
    if (words.length === 1 && !CAPS_HEADING_WORDS.has(bare)) return null;
    if (!acceptableTitle(bare)) return null;
    // 真实的小节标题是「居中、独占一行」的；图表标签、台站码这类噪声夹在正文
    // 行之间，上下都贴着内容。这条比词表更能挡住 AGU 老排版里的杂物。
    if (!context?.isolated) return null;
    return { level: 1, title: bare };
  }

  // 去掉尾部标点之前先看原文：真标题不会用句号/分号断句，出现就是正文被截了前半句
  // （"７的剪切波进行研究 ．" 这种页码+正文残行，末尾的句点是唯一的破绽）
  if (/[\u3002\uff1b\uff01\uff1f]/.test(rest)) return null;
  // 中文结尾的句点一律当正文残句；英文的尾点是 pdftotext 粘的段落符号，裁掉即可
  if (CJK_RE.test(rest) && /[.;:!?]\s*$/.test(rest)) return null;
  // 中文标题后面不该紧跟逗号/顿号（"5.2 反射系数、转换系数、" 是目录的折行）
  if (/^[^\s]{0,80}?[\u3001\u2014-]\s*$/.test(rest.trim()) && CJK_RE.test(rest)) return null;
  let title = tidyTitle(mergeSpacedLetters(rest.replace(/[ \t]+/g, ' ').trim()));
  title = trimJunkTail(title);
  title = trimTitleEnd(title);

  const fixedLevel = fixedSectionLevel(title);
  if (fixedLevel) level = fixedLevel;

  // 超长标题会被截断，但截断会把「句号」「以 and/the 收尾」这类正文特征切掉，
  // 于是截断后又能通过 acceptableTitle。所以这些判断都要在截断之前做。
  if (title.includes('.') || title.includes('\u3002')) return null;
  if (DANGLING_TAIL_RE.test(title)) return null;
  // 长到要被截断的，基本是从正文里截出来的一行（真标题极少超过 80 字符还能成句）
  if (title.length > MAX_TITLE && title.split(/\s+/).length > 10) return null;
  title = truncateTitle(title);
  if (!acceptableTitle(title)) return null;
  if (RUNNING_HEAD_RE.test(title) || FIGURE_CAPTION_RE.test(title)) return null;
  return { level, title };
}

/**
 * 判断一行是不是「被拆开的字母」的续行：全部是 1~2 个字符的大写片段，
 * 例如标题 "2 I N V E R S I O N O F S H E A R WAV E" 换行后的 "S P L I T T I N G"。
 * 这种续行单独看什么都不是，拼回去才是完整标题。
 */
function isSpacedFragment(line) {
  // 已经拼过的行带 ␟ 行界标记，先抹掉再判，否则长残片会让判断失准
  const tokens = line.replace(/\u241f/g, ' ').trim().split(/\s+/).filter(Boolean);
  if (tokens.length < 3) return false;
  if (tokens.some((token) => /\d/.test(token))) return false;
  const tiny = tokens.filter((token) => token.length <= 2).length;
  const caps = tokens.filter((token) => /^[A-Z][A-Z.'&-]*$/.test(token)).length;
  return tiny / tokens.length >= 0.75 && caps === tokens.length;
}

// 独占一行的纯小节号：AGU/Elsevier 的排版常把 "1." 和标题拆成两行
const BARE_NUMBER_RE = /^(\d{1,2}(?:\.\d{1,2}){0,2})\.?$/;

// 老 AGU 期刊的小节标题不编号、整行大写，而且常被拆成两三行
// （"SHEAR WAVE" / "SPLITTING" / "PARAMETERS"）。单行大写词放行时不看词表，
// 否则这类论文只剩参考文献能进目录；多词组合再靠"每个词都有元音"筛掉图表标签。
const CAPS_HEADING_WORDS = new Set([
  'INTRODUCTION', 'BACKGROUND', 'METHOD', 'METHODS', 'DATA', 'RESULTS', 'DISCUSSION',
  'CONCLUSION', 'CONCLUSIONS', 'SUMMARY', 'ABSTRACT', 'REFERENCES', 'APPENDIX',
  'ACKNOWLEDGMENTS', 'ACKNOWLEDGEMENTS',
]);

// 不编号、首字母大写的常见小节名（Elsevier/Wiley 的排版）。只认这几个固定词，
// 且必须独占一行，否则正文里随便一个以 "Results" 开头的句子都会被当成标题。
const PLAIN_HEADING_WORDS = new Set([
  'introduction', 'background', 'geological setting', 'tectonic setting', 'data',
  'data and methods', 'methods', 'method', 'methodology', 'results', 'discussion',
  'discussion and conclusions', 'conclusions', 'conclusion', 'summary',
  'acknowledgments', 'acknowledgements', 'acknowledgments and data', 'references',
]);
const JOURNAL_BOILERPLATE = [
  'ORIGINAL UNEDITED MANUSCRIPT', 'ARTICLE IN PRESS', 'SUPPLEMENTARY INFORMATION',
  'RESEARCH ARTICLE', 'THE LEADING EDGE', 'ACTA SEISMOLOGICA SINICA',
];

// 刊名、页眉里的作者+短标题（"WOLFE AND SILVER: SEISMIC ANISOTROPY"）、图注前缀。
const JOURNAL_NAME_RE = /^(journal of|bulletin of the|geophysical journal|acta seismologica|annals of|proceedings of|physics of the earth)/i;
const FIGURE_CAPTION_RE = /^(fig|figure|table|plate|eq)\.?\s*\d|^图\s*\d|^表\s*\d/i;
// 页眉里的「作者: 短标题」：冒号前只有人名、没有介词/冠词
const RUNNING_HEAD_RE = /^[A-Z][A-Z.'\u2019-]*(?:\s+(?:AND|&|ET\s+AL\.?|[A-Z][A-Z.'\u2019-]*)){0,8}\s*:/;
// 表格列头/单位占位（"Lag (s)" "Depth (km)"），不是小节名
const UNIT_HEADER_RE = /\(\s*[A-Za-z]{1,3}\s*\)\s*$/;
// 行首带编号的排版（任何一级小节号）
const HEADING_NUMBER_START_RE = /^(\d{1,2}(?:\.\d{1,2}){0,2})\.?(\s|$)|^第[一二三四五六七八九十百0-9]{1,3}[章篇节]|^[一二三四五六七八九十]{1,3}[、.．]|^[(\uff08][一二三四五六七八九十]{1,3}[)\uff09]/;
// 以这些词收尾的英文标题肯定被切断了（原排版换行了）
const DANGLING_TAIL_RE = /\b(and|or|of|the|for|in|on|at|to|with|by|from|as|into|along|between|during|using|under|over|than|that|which|is|are|was|were|been)\s*$/i;
// 正文句子的起手词：编号后面跟这些，说明编的是列表项不是小节
const SENTENCE_STARTER_RE = /^(at|in|on|by|for|from|with|as|if|it|we|our|this|these|those|the\s+\w+\s+(?:is|are|was|were|can|may))\b/i;

/** 一行是不是「大写标题的碎片」：全大写、无数字、无点号、每个词都有元音。 */
function isCapsHeadingFragment(line) {
  const text = line.trim();
  if (text.length < 3 || text.length > 45) return false;
  if (!/^[A-Z][A-Z \-\u2013&'\u2019:]*$/.test(text)) return false;
  if (/[.,;]/.test(text)) return false;
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return false;
  if (!words.every((word) => /[AEIOUY]/.test(word))) return false;
  return true;
}

/**
 * 把被换行切断的大写标题接回去（"SHEAR WAVE" + "SPLITTING" + "PARAMETERS"）。
 * 只拼相邻的碎片行，拼完仍要过 acceptableTitle，所以多拼一行的代价很小。
 */
function joinCapsLines(lines) {
  const out = [];
  for (const raw of lines) {
    const line = raw.trim();
    const prev = out.length > 0 ? out[out.length - 1] : '';
    if (isCapsHeadingFragment(line) && isCapsHeadingFragment(prev) && prev.length + line.length < 70) {
      out[out.length - 1] = prev.trimEnd() + ' ' + line;
      continue;
    }
    out.push(raw);
  }
  return out;
}

/** 一行像不像「标题的续行」，而不是正文。 */
function isTitleFragment(line) {
  const text = String(line || '').trim();
  if (text === '' || text.length > 50) return false;
  // 续行不自带编号（编号行是新标题）：阿拉伯、中文 一、、（一）、第N章 都算
  if (HEADING_NUMBER_START_RE.test(text)) return false;
  if (/[。．.;:!?]$/.test(text)) return false;
  if (/^\d{1,4}$/.test(text)) return false;
  // 带年份/卷期页码的续行是参考文献条目（"…analysis. Chin. J. Geophys. 64 (8), 2631–2646"），
  // 真标题的续行里没有这种数字
  if (/\d{4}|\b\d{1,3}\s*[(（]\s*\d/.test(text)) return false;
  // 续行是被硬折断的，要么全大写、要么首字母大写、要么是中文 —— 正文句子里
  // 很少整行都以大写词打头（"As India continued moving" 这种不会过）
  // 中文的续行很短（"研究区的构造背景"），长篇的中文句子一定是正文
  const cjk = /[\u4e00-\u9fff]/.test(text);
  if (cjk) {
    // 页眉会混进续行的位置（"分裂原理中国地质大学(北京)硕士学位论文"），它不是标题
    if (/(大学|学院|研究所|学报|期刊|学位论文|出版社)/.test(text)) return false;
    return text.length <= 20 && !/[，。；：、]/.test(text);
  }
  // 全大写片段直接算标题续行
  if (text === text.toUpperCase()) return true;
  // 标题case：真正的标题续行，实词基本都大写开头（"Extrusion of South China"）。
  // 正文句子不是这样（"The observed parallel polarizations within the" 只有 1/5 个大写），
  // 靠这条把被折断的正文挡在外面。
  const words = text.split(/\s+/).filter((word) => /[A-Za-z]{3,}/.test(word));
  if (words.length === 0) return false;
  const capitalised = words.filter((word) => /^[A-Z]/.test(word)).length;
  if (capitalised / words.length >= 0.5) return true;
  // 也有接小写虚词的（"of South China" "and Study Area"），但它们必须很短
  return words.length <= 3 && /^(of|and|or|the|in|on|for|to|with|by|from|as|at|under|between|along)\b/i.test(text);
}

/**
 * 把「编号标题 + 换行续写的几截」拼回完整标题。
 * Elsevier/Wiley 的排版里标题跨两三行很常见（"2.2. Plio-Quaternary Active Faulting
 * and Present-Day" / "Extrusion" / "of South China"），不拼就只剩半截标题。
 * 只在「续行后面紧跟正文」时才拼，避免把真正的下一段正文吞进标题。
 */
function joinHeadingContinuations(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = String(lines[i] || '');
    const numbered = /^\s*\d{1,2}(?:\.\d{1,2}){0,2}\.?\s+\S/.test(line);
    if (!numbered) { out.push(line); continue; }
    let merged = line.trimEnd();
    let j = i + 1;
    let fragments = 0;
    while (j < lines.length && fragments < 3 && isTitleFragment(lines[j])) {
      // 续行之后必须还有东西（正文或下一个小节），否则拼下去没完
      merged = merged + ' ' + String(lines[j]).trim();
      fragments += 1;
      j += 1;
    }
    if (fragments > 0) {
      const after = String(lines[j] || '').trim();
      const proseLike = after === '' || after.split(/\s+/).filter(Boolean).length >= 5
        || /[\u4e00-\u9fff]{8,}/.test(after) || /^\d{1,2}(?:\.\d{1,2}){0,2}\.?\s/.test(after);
      if (proseLike) { out.push(merged); i = j - 1; continue; }
    }
    out.push(line);
  }
  return out;
}

/** 把被换行切断的 letter-spacing 标题接到上一行末尾。 */
function joinSpacedLines(lines) {
  const out = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (line === '') { out.push(raw); continue; }
    const prev = out.length > 0 ? out[out.length - 1] : '';
    if (isSpacedFragment(line) && prev.trim() !== '' && isSpacedFragment(prev.replace(/^\d+\.?\s+/, ''))) {
      // 用 \u241F 而不是空格：拼完还要按原行边界重切词
      out[out.length - 1] = prev.trimEnd() + '\u241f' + line;
      continue;
    }
    out.push(raw);
  }
  return joinHeadingContinuations(joinBareNumbers(joinCapsLines(out)));
}

/**
 * 把「编号单独一行、标题在下一行」拼回一行。
 * 真实样本里 AGU 期刊就这样排（"1." / "Introduction"），不拼的话整篇只剩
 * 参考文献和致谢能进目录 —— 有编号的正文小节全丢。
 */
function joinBareNumbers(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    const bare = BARE_NUMBER_RE.exec(line);
    if (!bare) { out.push(lines[i]); continue; }
    const segments = bare[1].split('.').map(Number);
    if (segments.some((value) => value > MAX_SECTION_NO)) { out.push(lines[i]); continue; }
    // 只认带点号的小节号（"1." / "2.1"）：表格里那些光秃秃的 "8" "3" 不算
    if (!line.includes('.')) { out.push(lines[i]); continue; }
    // 往后找第一个非空行当标题；中间只允许空行
    let j = i + 1;
    while (j < lines.length && lines[j].trim() === '') j += 1;
    const next = j < lines.length ? lines[j].trim() : '';
    if (next === '' || next.length > MAX_TITLE || /^\d/.test(next)) { out.push(lines[i]); continue; }
    // 标题后面必须跟着正文段落：数据表格里是"编号 + 单元格"，下一行还是短数据行
    let k = j + 1;
    while (k < lines.length && lines[k].trim() === '') k += 1;
    const following = k < lines.length ? lines[k].trim() : '';
    const proseLike = following.split(/\s+/).filter(Boolean).length >= 6 || /[\u4e00-\u9fff]{10,}/.test(following);
    if (following !== '' && !proseLike) { out.push(lines[i]); continue; }
    out.push(bare[1] + ' ' + next);
    i = j;
  }
  return out;
}

/**
 * 判断一整页是不是印刷目录（CONTENTS / 目录）。
 * 目录页里每个标题后面的页码是「印刷页码」，和 PDF 页序差着封面、摘要、参考文献的
 * 偏移量，拿它跳页必错；而且扫描件的目录常常糊成 "5.2 反射系数、 hasan ERAR"(146)"。
 * 与其逐行去猜，不如整页跳过，让正文里的同名标题自己进目录 —— 那里的页码才对。
 */
function isTocPage(text) {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '');
  if (lines.length < 5) return false;
  const head = lines.slice(0, 6).join(' ');
  if (/^(目录|目\s*录|contents|table of contents)\b/i.test(head)) return true;
  let bareNumbers = 0;      // 光秃秃一行页码（"344"）
  let trailingNumbers = 0;  // 行尾挂着页码（"1. Introduction ...... 344" / "问题的建立 (20)"）
  let dotLeaders = 0;
  for (const line of lines) {
    if (/^\d{1,4}$/.test(line)) bareNumbers += 1;
    if (/[(（]\s*\d{1,4}\s*[)）]\s*$/.test(line) || /\s\d{1,4}\s*$/.test(line)) trailingNumbers += 1;
    if (DOT_LEADER_RE.test(line)) dotLeaders += 1;
  }
  // 目录页的排版特征：页码密度极高，或者满页点线
  if (dotLeaders >= 3) return true;
  if (trailingNumbers >= 5 && (trailingNumbers + bareNumbers) / lines.length >= 0.5) return true;
  return false;
}

/**
 * 从逐页文本抽目录。
 * @param {Array<{page:number,text:string}>} pages parseTextPages 的返回值
 * @returns {Array<{level:number,title:string,page:number}>}
 */
export function extractOutline(pages) {
  if (!Array.isArray(pages) || pages.length === 0) return [];
  const ordered = pages
    .filter((entry) => entry && typeof entry.text === 'string')
    .slice()
    .sort((a, b) => Number(a.page) - Number(b.page));

  const items = [];
  const seen = new Map(); // title -> { page, hits }

  for (const entry of ordered) {
    const page = Number(entry.page);
    if (!Number.isFinite(page) || page < 1) continue;
    // 印刷目录页的页码是错的，整页跳过（见 isTocPage）
    if (isTocPage(entry.text)) continue;
    const lines = joinSpacedLines(entry.text.split(/\r?\n/));
    for (let index = 0; index < lines.length; index += 1) {
      // 上下都是空行 ⇒ 这一行独立成段，像标题；否则只是正文里的一行。
      // 预印本的每一行正文后面还跟着一个行号（"Abstract" / "13"），那也算「空」，
      // 否则整篇的标题一个都认不出来。
      const isolated = isBlankish(lines[index - 1]) && isBlankish(lines[index + 1]);
      const heading = parseHeadingLine(lines[index], { isolated });
      if (!heading) continue;
      const key = heading.title.toLowerCase();
      const prev = seen.get(key);
      if (!prev) {
        seen.set(key, { page, hits: 1 });
        items.push({ level: heading.level, title: heading.title, page });
        if (items.length >= MAX_ITEMS) return items;
        continue;
      }
      // 页眉会把「1 引言」印在整章的每一页上（中间还隔着正文页），续页也会把
      // 小节标题再印一次。判据：同一标题已经出现过两次以上，之后一律按页眉处理；
      // 位置照样往后推进，否则停顿几页后间隙一跳开又会被收进来一次。
      if (ONCE_ONLY.has(key)) continue;
      const repeat = page - prev.page <= MAX_PAGE_GAP;
      const runningHeader = prev.hits >= 2;
      prev.page = page;
      prev.hits += 1;
      if (repeat || runningHeader) continue;
      items.push({ level: heading.level, title: heading.title, page });
      if (items.length >= MAX_ITEMS) return items;
    }
  }

  // 页码单调不减是侧栏滚动定位的前提，这里兜一层保险
  let maxPage = 0;
  const monotonic = items.filter((item) => {
    if (item.page < maxPage) return false;
    maxPage = item.page;
    return true;
  });
  return relateLevels(monotonic);
}

/**
 * 修正层级里明显不成立的地方：小节号给的是「格式上的层级」，页眉和小节标题混排时
 * 会出现「L3 的标题挂在一个 L1 下面」。这里只做一件事：把比前一条深两级的标题
 * 压回「前一条 + 1」，让侧栏缩进看起来合理。
 */
function relateLevels(items) {
  const out = [];
  for (const item of items) {
    const level = out.length === 0 ? 1 : Math.min(item.level, out[out.length - 1].level + 1);
    out.push({ level, title: item.title, page: item.page });
  }
  return out;
}

export default extractOutline;

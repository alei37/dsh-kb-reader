// ===========================================================================
// 39-tools — 阅读页的三件工具：页面缩略图条、专注模式、标注导出 Markdown。
//
// 为什么要有这三样：
// - 缩略图条：Zotero 左边一直挂一列页面缩略图，一眼看出全文结构。侧栏只有 400px 宽，
//   立不下一列，就横着放一条（点一下跳到那页）。
// - 专注模式：读正文时带读卡片、抽屉、译文都是干扰。专注模式把它们收掉，
//   页面占满整个面板——跟 Zotero 的 focus mode 是一个心思。
// - 导出 Markdown：写综述真正要拿走的是「原文 + 我的批注」这份清单，
//   复制一段不够，得能存成文件再贴进综述草稿。
// ===========================================================================

/**
 * 页面缩略图条。
 *
 * 缩略图是二进制，Host 那边渲好落盘了，直接塞 <img src>；
 * loading=lazy 让浏览器只拉视野内那几张——一篇 200 页的论文不能一次拉 200 个请求。
 */
function ThumbStrip(props) {
  const { t, id, page, pageCount, thumbUrl, onPick, onClose, annotatedPages, doc, lib } = props;
  const marks = annotatedPages instanceof Set ? annotatedPages : null;
  const scrollRef = kbrUseRef(null);
  kbrUseEffect(() => {
    const node = scrollRef.current?.querySelector?.('.kbr-thumb.on');
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ inline: 'center', block: 'nearest' });
    }
  }, [page, pageCount]);
  if (!pageCount || pageCount < 1) return null;
  const pages = [];
  for (let n = 1; n <= pageCount; n += 1) pages.push(n);
  return h('div', { className: 'kbr-thumbs' },
    h('div', { className: 'kbr-thumbs-head' },
      h('span', { className: 'kbr-thumbs-title' }, t('thumbsTitle')),
      h('span', { style: { flex: 1 } }),
      h(KbrIconButton, { icon: 'close', label: t('closeDrawer'), onClick: onClose })),
    h('div', { className: 'kbr-thumbs-scroll', ref: scrollRef },
      pages.map((n) => h('button', {
        key: n,
        type: 'button',
        className: 'kbr-thumb' + (n === page ? ' on' : ''),
        title: t('pageJump') + ' ' + n,
        onClick: () => onPick(n),
      },
        doc && lib && typeof PdfThumb === 'function'
          ? h(PdfThumb, { doc, pageNo: n, width: 88, alt: 'p' + n })
          : h('img', {
            src: thumbUrl(n),
            loading: 'lazy',
            alt: 'p' + n,
            draggable: false,
          }),
        marks && marks.has(n) ? h('span', { className: 'kbr-thumb-mark' }) : null,
        h('span', { className: 'kbr-thumb-no' }, String(n))))));
}

/**
 * 相关论文：库内引文雪球。
 *
 * 三组关系来自库里已有的 related 边（不是外部 API，所以秒回）：
 * 参考 = 这篇引用的库内论文；被引 = 引用了这篇的库内论文；
 * 综述 = 明确说「我要用这篇」的综述卡。
 */
function RelatedPanel(props) {
  const { t, data, onOpen, onClose } = props;
  const groups = [
    { key: 'backward', label: t('relatedRefs') },
    { key: 'forward', label: t('relatedCited') },
    { key: 'syntheses', label: t('relatedSynth') },
  ];
  const rowsOf = (group) => ((data && data[group.key]) || []);
  const total = groups.reduce((sum, group) => sum + rowsOf(group).length, 0);
  const body = total === 0
    ? h('div', { className: 'kbr-related-empty' }, t('relatedEmpty'))
    : h('div', { className: 'kbr-related-groups' }, groups.map((group) => {
      const rows = rowsOf(group);
      if (!rows.length) return null;
      const items = rows.map((row) => h('button', {
        key: row.id,
        type: 'button',
        className: 'kbr-related-item',
        title: row.title || row.id,
        onClick: () => onOpen(row.id),
      },
        h('span', { className: 'kbr-related-year' }, row.year ? String(row.year) : ''),
        h('span', { className: 'kbr-related-title-text' }, truncate(row.title || row.id, 44)),
        row.reliability ? h('span', { className: 'kbr-related-rel' }, row.reliability) : null));
      return h('div', { className: 'kbr-related-group', key: group.key },
        h('div', { className: 'kbr-related-label' }, group.label + ' (' + rows.length + ')'),
        items);
    }));
  return h('div', { className: 'kbr-related-panel' },
    h('div', { className: 'kbr-related-head' },
      h(Icon, { name: 'link', size: 13 }),
      h('span', { className: 'kbr-thumbs-title' }, t('relatedTitle')),
      h('span', { style: { flex: 1 } }),
      h(KbrIconButton, { icon: 'close', label: t('closeDrawer'), onClick: onClose })),
    body);
}
/**
 * 把一篇论文的标注与笔记拼成 Markdown。
 *
 * 格式照着「写综述时想看到的样子」定：标题 → 标注（按页）→ 笔记（按页）。
 * 每条标注带颜色名，因为颜色在界面上是有含义的（黄=引用、红=反驳……），
 * 纯文本里丢掉颜色等于丢了一半信息。
 */
function annotationsToMarkdown(paper, annotations, notes) {
  const title = (paper && paper.title) || (paper && paper.id) || 'paper';
  const meta = [];
  if (paper && paper.year) meta.push(String(paper.year));
  if (paper && Array.isArray(paper.authors) && paper.authors.length) meta.push(paper.authors.slice(0, 3).join(', '));
  if (paper && paper.journal) meta.push(paper.journal);
  const lines = [];
  lines.push('# ' + title);
  if (meta.length) lines.push('', '> ' + meta.join(' · '));
  const hl = (annotations || []).slice().sort((a, b) => (a.page - b.page) || ((a.at || 0) - (b.at || 0)));
  const nt = (notes || []).slice().sort((a, b) => (a.page - b.page) || ((a.at || 0) - (b.at || 0)));
  if (hl.length) {
    lines.push('', '## 标注 (' + hl.length + ')');
    hl.forEach((item) => {
      lines.push('');
      const mark = item.bbox && (item.bbox.mark === 'underline' || item.bbox.mark === 'strikeout')
        ? (item.bbox.mark === 'underline' ? '/下划线' : '/删除线')
        : '';
      lines.push('- [p' + item.page + '] (' + (item.color || 'yellow') + mark + ') ' + (item.quote || ''));
      if (item.note) lines.push('  - 我的批注：' + item.note);
    });
  }
  if (nt.length) {
    lines.push('', '## 笔记 (' + nt.length + ')');
    nt.forEach((item) => {
      lines.push('');
      lines.push('- [p' + item.page + '] ' + (item.text || ''));
      if (item.quote) lines.push('  > ' + item.quote);
      if (item.tags && item.tags.length) lines.push('  - 标签：' + item.tags.join(', '));
    });
  }
  if (!hl.length && !nt.length) lines.push('', '（这篇还没有标注或笔记）');
  return lines.join('\n') + '\n';
}

/**
 * 触发浏览器下载。插件跑在 Web GUI 里，纯前端就能存文件，不用 Host 端再开一个写文件的接口。
 */
function downloadTextFile(filename, text) {
  try {
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return true;
  } catch {
    return false;
  }
}

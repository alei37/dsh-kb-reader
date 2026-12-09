// ===========================================================================
// 39-scroll — 连续滚动阅读（Zotero 的默认手感）。
//
// 单页模式一眼只能看到一页，读长段落时上下文断了；Zotero 之所以读得下去，
// 一半原因是它能一直往下滚。这里做同一件事：所有页按顺序摞起来，图片用
// loading="lazy" 交给浏览器惰性加载，词层只给当前页 ±1 装（装全篇会卡死）。
// ===========================================================================

/** 一页。高度按「当前已知的页面尺寸」估，保证滚动条长度稳定。 */
function ScrollPage({
  t, pageNo, width, height, imgUrl, words, k, hitSet, findRange,
  annotations, pureImage, onImgLoad, onPickAnnot, activeId, mark, tint,
}) {
  const showWords = !pureImage && words && !words.fallback && Array.isArray(words.words) && words.words.length > 0;
  return h('div', {
    className: 'kbr-spage',
    'data-page': pageNo,
    style: { width, height },
  },
    h('img', {
      src: imgUrl,
      alt: 'page ' + pageNo,
      draggable: false,
      loading: 'lazy',
      onLoad: (event) => onImgLoad && onImgLoad(pageNo, event),
      style: tint ? { filter: tint } : undefined,
    }),
    showWords
      ? h('div', { className: 'kbr-words' },
        words.words.map((word, index) => h('span', {
          key: index,
          className: 'kbr-w'
            + (hitSet && hitSet.has(index) ? ' hit' : '')
            + (findRange && index >= findRange[0] && index <= findRange[1] ? ' cur' : ''),
          style: {
            left: word.xMin * k + 'px',
            top: word.yMin * k + 'px',
            width: Math.max(1, (word.xMax - word.xMin) * k) + 'px',
            height: Math.max(1, (word.yMax - word.yMin) * k) + 'px',
            fontSize: Math.max(5, (word.yMax - word.yMin) * k * 0.86) + 'px',
            lineHeight: Math.max(1, (word.yMax - word.yMin) * k) + 'px',
          },
        }, word.text)))
      : null,
    h(HighlightLayer, { items: annotations, k, onPick: onPickAnnot, activeId }),
    // 连续滚动里也要看得见自己刚划的那一句，否则划完不知道划到哪了。
    mark
      ? h('span', {
        className: 'kbr-mark',
        style: {
          left: mark.xMin * k + 'px',
          top: mark.yMin * k + 'px',
          width: (mark.xMax - mark.xMin) * k + 'px',
          height: (mark.yMax - mark.yMin) * k + 'px',
        },
      })
      : null,
    h('span', { className: 'kbr-spage-no' }, String(pageNo)));
}

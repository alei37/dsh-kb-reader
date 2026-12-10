// ===========================================================================
// 42-pdf-page — 一页 PDF：canvas + PDF.js TextLayer + 链接/标注/查找覆盖层。
//
// 关键取舍：
// - 文本层在 canvas 之上、标注层之下（标注层 pointer-events:none）。
//   这样划词永远先落在真文本上，标注块靠 mouseup 坐标命中，不会挡选区。
// - 缩放改变时只重渲染 canvas/textLayer，不重排 PDF；DPR 上限 2，总像素上限 32M。
// - 连续滚动时只有 IntersectionObserver 认为接近视口的页才装载。
// ===========================================================================

const PDF_TEXT_CSS_CLASS = 'textLayer kbr-pdf-text';

function PdfAnnotationLayer({ lib, items, viewport, pageHeight, activeId }) {
  if (!lib || !viewport || !Array.isArray(items) || items.length === 0) return null;
  return h('div', { className: 'kbr-pdf-annot-layer' },
    items.map((item) => {
      const rects = bboxRects(item.bbox);
      if (!rects.length) return null;
      const mark = bboxMark(item.bbox);
      return h('div', {
        key: item.id,
        className: 'kbr-pdf-annot ' + mark + (activeId === item.id ? ' on' : ''),
        'data-color': item.color || 'yellow',
        'data-id': item.id,
        title: item.note || item.quote || '',
      }, rects.map((rect, index) => {
        const box = pdfRectToCss(viewport, pageHeight, rect);
        if (!box) return null;
        return h('span', {
          key: index,
          className: 'kbr-pdf-annot-rect',
          style: { left: box.left + 'px', top: box.top + 'px', width: box.width + 'px', height: box.height + 'px' },
        });
      }));
    }));
}

function PdfFindLayer({ rects, activeMatch }) {
  if (!Array.isArray(rects) || rects.length === 0) return null;
  return h('div', { className: 'kbr-pdf-find-layer' },
    rects.map((rect, index) => h('span', {
      key: index,
      className: 'kbr-pdf-find' + (rect.matchIndex === activeMatch ? ' cur' : ''),
      style: { left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px' },
    })));
}

/**
 * PDF 里的 Link 注释不可信：只允许明确的 http(s)/mailto/tel/ftp。
 * 拦掉 javascript:、data:、vbscript: 以及相对路径（会解析到 DSH 当前页，
 * 既不安全也不符合 PDF 链接语义）。
 */
function safePdfExternalUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (/^(https?:|mailto:|tel:|ftp:)/i.test(raw)) return raw;
  if (/^\/\//.test(raw)) return 'https:' + raw;
  return '';
}

function PdfLinkLayer({ links, onOpen }) {
  if (!Array.isArray(links) || links.length === 0) return null;
  return h('div', { className: 'kbr-pdf-link-layer' },
    links.map((link, index) => {
      const external = safePdfExternalUrl(link.url);
      const internal = !external && Number(link.page) > 0;
      if (!external && !internal) return null;
      return h('a', {
        key: index,
        className: 'kbr-pdf-link',
        href: external || '#',
        target: external ? '_blank' : undefined,
        rel: external ? 'noreferrer noopener' : undefined,
        title: link.title || (link.page ? 'p' + link.page : ''),
        style: {
          left: link.rect.left + 'px',
          top: link.rect.top + 'px',
          width: link.rect.width + 'px',
          height: link.rect.height + 'px',
        },
        onClick: (event) => {
          if (external) return;
          event.preventDefault();
          event.stopPropagation();
          if (internal) onOpen(link.page);
        },
      });
    }));
}

function PdfPageViewInner(props) {
  const {
    doc, lib, pageNo, scale, rotation, width, height, pageHeight,
    dark, annotations, findRects, activeFind, markBbox, markMode,
    eager, onSelect, onAnnotClick, onLink, onPageReady, onVisible, onBlank,
  } = props;
  const pageRef = kbrUseRef(null);
  const canvasRef = kbrUseRef(null);
  const textRef = kbrUseRef(null);
  const [pageObj, setPageObj] = kbrUseState(null);
  const [visible, setVisible] = kbrUseState(Boolean(eager));
  const [status, setStatus] = kbrUseState('idle');
  const [failure, setFailure] = kbrUseState('');
  const [links, setLinks] = kbrUseState([]);
  const [pageViewport, setPageViewport] = kbrUseState(null);

  // 连续滚动：接近视口才装载；单页模式 eager=true 直接装。
  kbrUseEffect(() => {
    if (eager) { setVisible(true); return undefined; }
    if (typeof IntersectionObserver === 'undefined' || !pageRef.current) {
      setVisible(true);
      return undefined;
    }
    let disposed = false;
    // root 必须是 stage：默认 viewport + 外层 overflow:auto，会被 stage 裁掉，
    // 连续滚动时就只剩当前一页会加载，翻页每页都闪 spinner。
    const root = pageRef.current.closest?.('.kbr-pdf-stage') || null;
    const observer = new IntersectionObserver((entries) => {
      if (disposed) return;
      for (const entry of entries) {
        setVisible(entry.isIntersecting);
        if (entry.isIntersecting && typeof onVisible === 'function') onVisible(pageNo);
      }
    }, { root, rootMargin: '150% 0px', threshold: 0.01 });
    observer.observe(pageRef.current);
    return () => { disposed = true; observer.disconnect(); };
  }, [eager, pageNo, onVisible]);

  // 单页模式换页时，先清掉上一页的 page/viewport，避免新页 shell 短暂
  // 显示旧页内容（连续模式每页 key=pageNo，不会走到这里）。
  kbrUseEffect(() => {
    setPageObj(null);
    setPageViewport(null);
    setLinks([]);
    setFailure('');
    setStatus('idle');
  }, [doc, pageNo]);

  kbrUseEffect(() => {
    if (!doc || !visible) return undefined;
    let alive = true;
    setFailure('');
    Promise.resolve()
      .then(() => doc.getPage(pageNo))
      .then((page) => {
        if (!alive) return;
        setPageObj(page);
        const viewport = page.getViewport({ scale, rotation: totalPageRotation(page, rotation) });
        setPageViewport(viewport);
        if (typeof onPageReady === 'function') onPageReady(pageNo, page, viewport);
      })
      .catch((error) => {
        if (alive) setFailure(error?.message || 'page load failed');
      });
    return () => { alive = false; };
  }, [doc, pageNo, visible, onPageReady]);

  kbrUseEffect(() => {
    if (!visible) setStatus('idle');
  }, [visible]);

  // 页面对象加载后 scale/rotation 变化只更新 viewport，不再 getPage。
  // 若尺寸完全没变就复用旧对象：否则每次加载页都会多一个相同值的 viewport，
  // 使 canvas/text/link 三个 effect 各清理重跑一次（整页渲染两遍）。
  kbrUseEffect(() => {
    if (!pageObj) return;
    try {
      const next = pageObj.getViewport({ scale, rotation: totalPageRotation(pageObj, rotation) });
      setPageViewport((prev) => {
        if (!prev) return next;
        const sameBox = Array.isArray(prev.viewBox) && Array.isArray(next.viewBox)
          && prev.viewBox.length === next.viewBox.length
          && prev.viewBox.every((value, index) => value === next.viewBox[index]);
        return prev.width === next.width
          && prev.height === next.height
          && prev.scale === next.scale
          && prev.rotation === next.rotation
          && prev.offsetX === next.offsetX
          && prev.offsetY === next.offsetY
          && prev.userUnit === next.userUnit
          && sameBox
          ? prev
          : next;
      });
    } catch { /* ignore */ }
  }, [pageObj, scale, rotation]);

  const viewport = pageViewport;
  const actualHeight = pageObj ? pageHeightOf(pageObj) : (pageHeight || 792);
  const markRects = (() => {
    if (!markBbox || !viewport) return null;
    const rects = bboxRects(markBbox).map((rect) => pdfRectToCss(viewport, actualHeight, rect)).filter(Boolean);
    return rects.length ? rects : null;
  })();

  // canvas 渲染：取消上一帧，DPR 上限 2，总像素上限 32M。
  kbrUseEffect(() => {
    if (!visible || !pageObj || !viewport) return undefined;
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    let cancelled = false;
    let task = null;
    try {
      const ratioBase = Math.min(2, Math.max(1, (typeof window !== 'undefined' && window.devicePixelRatio) || 1));
      const pixels = viewport.width * viewport.height * ratioBase * ratioBase;
      const maxPixels = 32 * 1000 * 1000;
      const ratio = pixels > maxPixels ? Math.max(0.5, ratioBase * Math.sqrt(maxPixels / pixels)) : ratioBase;
      canvas.width = Math.max(1, Math.floor(viewport.width * ratio));
      canvas.height = Math.max(1, Math.floor(viewport.height * ratio));
      canvas.style.width = viewport.width + 'px';
      canvas.style.height = viewport.height + 'px';
      const context = canvas.getContext('2d', { alpha: false });
      if (!context) throw new Error('no 2d context');
      // 透明背景的 PDF 在 alpha:false 画布上会变成黑底；先铺白，再让 PDF 画。
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      setStatus('rendering');
      task = pageObj.render({
        canvasContext: context,
        viewport,
        transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
      });
      task.promise.then(() => {
        if (!cancelled) setStatus('ready');
      }).catch((error) => {
        if (cancelled || error?.name === 'RenderingCancelledException') return;
        setFailure(error?.message || 'render failed');
      });
    } catch (error) {
      setFailure(error?.message || 'render failed');
    }
    return () => {
      cancelled = true;
      try { task?.cancel(); } catch { /* ignore */ }
    };
  }, [pageObj, viewport, visible]);

  // 文本层：PDF.js 自己的 TextLayer，跨行/多栏/中文都由它排。
  kbrUseEffect(() => {
    if (!visible || !pageObj || !viewport || !lib || !textRef.current) return undefined;
    const host = textRef.current;
    host.innerHTML = '';
    host.className = PDF_TEXT_CSS_CLASS;
    host.style.setProperty('--total-scale-factor', String(viewport.scale * (viewport.userUnit || 1)));
    host.style.setProperty('--scale-round-x', '1px');
    host.style.setProperty('--scale-round-y', '1px');
    let cancelled = false;
    let layer = null;
    try {
      layer = new lib.TextLayer({
        textContentSource: pageObj.streamTextContent({ includeMarkedContent: true }),
        container: host,
        viewport,
      });
      layer.render().catch((error) => {
        if (!cancelled) setFailure((prev) => prev || error?.message || 'text layer failed');
      });
    } catch (error) {
      setFailure(error?.message || 'text layer failed');
    }
    return () => {
      cancelled = true;
      try { layer?.cancel(); } catch { /* ignore */ }
      try { host.innerHTML = ''; } catch { /* ignore */ }
    };
  }, [pageObj, viewport, visible, lib]);

  // 链接层：PDF 内部 dest 与外链。
  kbrUseEffect(() => {
    if (!visible || !pageObj || !viewport || !lib) return undefined;
    let alive = true;
    readPdfLinks(doc, pageNo, viewport).then((next) => {
      if (alive) setLinks(next);
    }).catch(() => {});
    return () => { alive = false; };
  }, [doc, pageNo, pageObj, viewport, lib, visible]);

  // 页离开可视窗口后释放该页的 operator list/objs。PDFPageProxy 会一直缓存
  // render 产生的操作符列表；长文档连续滚动时如果不 cleanup，内存会随翻过的
  // 页数单调增长。放在所有渲染 effect 之后，确保先 cancel 再 cleanup。
  kbrUseEffect(() => {
    if (!pageObj || !visible) return undefined;
    return () => { try { pageObj.cleanup(); } catch { /* ignore */ } };
  }, [pageObj, visible]);

  const normalizeQuote = (value) => String(value || '')
    .replace(/\u00a0/g, ' ')
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const buildSelection = (event) => {
    const sel = typeof window !== 'undefined' ? window.getSelection() : null;
    const pageEl = pageRef.current;
    if (!sel || !pageEl || sel.rangeCount === 0) return null;
    if (sel.isCollapsed) return null;
    const text = normalizeQuote(sel.toString());
    if (!text) return null;
    let range;
    try { range = sel.getRangeAt(0); } catch { return null; }
    // 连续模式下选区可能跨页；commonAncestor 会变成 stage，必须整段都落在本页。
    if (!pageEl.contains(range.commonAncestorContainer) || !pageEl.contains(sel.focusNode)) return null;
    const rects = selectionToPdfRects(range, pageEl, viewport, actualHeight);
    if (!rects.length) return null;
    const bbox = {
      xMin: Math.min(...rects.map((rect) => rect.xMin)),
      yMin: Math.min(...rects.map((rect) => rect.yMin)),
      xMax: Math.max(...rects.map((rect) => rect.xMax)),
      yMax: Math.max(...rects.map((rect) => rect.yMax)),
      rects,
      mark: markMode || 'highlight',
    };
    const first = rects[0];
    const pageRect = pageEl.getBoundingClientRect();
    const stage = pageEl.closest?.('.kbr-pdf-stage');
    const paneRect = stage ? stage.getBoundingClientRect() : pageRect;
    const firstCss = pdfRectToCss(viewport, actualHeight, first) || { left: 0, top: 0, width: 10, height: 10 };
    return {
      text,
      page: pageNo,
      bbox,
      anchor: {
        left: pageRect.left + firstCss.left,
        top: pageRect.top + firstCss.top,
        bottom: pageRect.top + firstCss.top + firstCss.height,
        paneLeft: paneRect.left,
        paneWidth: paneRect.width,
      },
    };
  };

  const hitAnnotation = (event) => {
    const pageEl = pageRef.current;
    if (!pageEl || !viewport || !Array.isArray(annotations) || annotations.length === 0) return null;
    const pageRect = pageEl.getBoundingClientRect();
    const stage = pageEl.closest?.('.kbr-pdf-stage');
    const paneRect = stage ? stage.getBoundingClientRect() : pageRect;
    const x = event.clientX - pageRect.left;
    const y = event.clientY - pageRect.top;
    for (const item of annotations) {
      for (const rect of bboxRects(item.bbox)) {
        const box = pdfRectToCss(viewport, actualHeight, rect);
        if (box && x >= box.left && x <= box.left + box.width && y >= box.top && y <= box.top + box.height) {
          return {
            item,
            anchor: {
              left: event.clientX,
              top: event.clientY,
              bottom: event.clientY + 18,
              paneLeft: paneRect.left,
              paneWidth: paneRect.width,
            },
          };
        }
      }
    }
    return null;
  };

  const handleMouseUp = (event) => {
    const selection = buildSelection(event);
    if (selection) {
      if (typeof onSelect === 'function') onSelect(selection);
      return;
    }
    const point = (event.changedTouches && event.changedTouches[0]) || event;
    const hit = hitAnnotation(point);
    if (hit && typeof onAnnotClick === 'function') {
      onAnnotClick(hit.item, hit.anchor);
      return;
    }
    if (typeof onBlank === 'function') onBlank();
  };

  const handleKeyDown = (event) => {
    if (event.key === 'Escape' && typeof onSelect === 'function') {
      try { window.getSelection()?.removeAllRanges(); } catch { /* ignore */ }
    }
  };

  return h('div', {
    ref: pageRef,
    className: 'kbr-pdf-page' + (visible ? ' live' : '') + (dark ? ' dark' : ''),
    'data-page': pageNo,
    style: { width: width + 'px', height: height + 'px' },
    onMouseUp: handleMouseUp,
    onTouchEnd: handleMouseUp,
    onKeyDown: handleKeyDown,
    tabIndex: -1,
    'aria-label': 'PDF page ' + pageNo,
  },
    visible
      ? h('div', { className: 'kbr-pdf-canvas-wrap' },
        h('canvas', { ref: canvasRef, className: 'kbr-pdf-canvas', role: 'img', 'aria-label': 'Page ' + pageNo }),
        h(PdfAnnotationLayer, {
          lib, items: annotations || [], viewport, pageHeight: actualHeight, activeId: props.activeAnnotId,
        }),
        markRects && markRects.length
          ? h('div', { className: 'kbr-pdf-mark-layer' }, markRects.map((rect, index) => h('span', {
            key: index,
            className: 'kbr-pdf-mark',
            style: { left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px' },
          })))
          : null,
        h(PdfFindLayer, { rects: findRects, activeMatch: activeFind }),
        h('div', { ref: textRef, className: PDF_TEXT_CSS_CLASS }),
        h(PdfLinkLayer, { links, onOpen: (target) => onLink && onLink(target) }))
      : h('div', { className: 'kbr-pdf-placeholder' }, String(pageNo)),
    visible && status === 'idle'
      ? h('div', { className: 'kbr-pdf-loading' }, h(Icon, { name: 'loader', size: 16 }))
      : null,
    visible && failure
      ? h('div', { className: 'kbr-pdf-failure' }, h(Icon, { name: 'alert', size: 13 }), h('span', null, failure))
      : null,
    h('span', { className: 'kbr-pdf-pageno' }, String(pageNo)));

}

/**
 * 连续滚动时父级状态（页码、查找、当前标注）一变就会重渲染整条页列表。
 * 页本身只在 doc/scale/rotation/自身标注变化时才需要动，所以用 React.memo
 * 挡住无关重渲染；测试用的极简 React 实现没有 memo，就退回原组件。
 */
const PdfPageView = (typeof React !== 'undefined' && React && typeof React.memo === 'function')
  ? React.memo(PdfPageViewInner)
  : PdfPageViewInner;

/**
 * 缩略图直接用 PDF.js 渲染：不依赖 Host 的 /thumb 路由（Host 可能没装
 * mutool，或运行中的 Host 还是旧代码）。宽 96px 左右，画布很小。
 */
function PdfThumb({ doc, pageNo, width, alt }) {
  const boxRef = kbrUseRef(null);
  const canvasRef = kbrUseRef(null);
  const [visible, setVisible] = kbrUseState(false);
  const [failed, setFailed] = kbrUseState(false);

  kbrUseEffect(() => {
    if (typeof IntersectionObserver === 'undefined' || !boxRef.current) {
      setVisible(true);
      return undefined;
    }
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) setVisible(true);
      }
    }, { rootMargin: '300px' });
    observer.observe(boxRef.current);
    return () => observer.disconnect();
  }, []);

  kbrUseEffect(() => {
    if (!visible || !doc || !canvasRef.current) return undefined;
    let cancelled = false;
    let task = null;
    Promise.resolve().then(() => doc.getPage(pageNo)).then((page) => {
      if (cancelled || !canvasRef.current) return;
      const base = page.getViewport({ scale: 1, rotation: totalPageRotation(page, 0) });
      const scale = Math.max(0.05, width / Math.max(1, base.width));
      const viewport = page.getViewport({ scale, rotation: totalPageRotation(page, 0) });
      const canvas = canvasRef.current;
      const ratio = Math.min(2, Math.max(1, (typeof window !== 'undefined' && window.devicePixelRatio) || 1));
      canvas.width = Math.max(1, Math.floor(viewport.width * ratio));
      canvas.height = Math.max(1, Math.floor(viewport.height * ratio));
      canvas.style.width = viewport.width + 'px';
      canvas.style.height = viewport.height + 'px';
      const context = canvas.getContext('2d', { alpha: false });
      if (!context) return;
      task = page.render({
        canvasContext: context,
        viewport,
        transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
      });
      return task.promise;
    }).catch((error) => {
      if (!cancelled && error?.name !== 'RenderingCancelledException') setFailed(true);
    });
    return () => {
      cancelled = true;
      try { task?.cancel(); } catch { /* ignore */ }
    };
  }, [visible, doc, pageNo, width]);

  return h('span', { ref: boxRef, className: 'kbr-thumb-canvasbox' },
    failed
      ? h('span', { className: 'kbr-thumb-failed' }, h(Icon, { name: 'file', size: 14 }))
      : h('canvas', { ref: canvasRef, className: 'kbr-thumb-canvas', role: 'img', 'aria-label': alt || ('p' + pageNo) }));
}


// 给纯函数单测用（不依赖 React）。
function _safePdfExternalUrlForTest(value) {
  return safePdfExternalUrl(value);
}

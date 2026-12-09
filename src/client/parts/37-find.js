// ===========================================================================
// 37-find — 查找条：本页 / 全文两种范围。
//
// 原来只能搜当前这一页（词框就在手边，不用去扫全文）。但 Zotero、Preview、
// 任何正经 PDF 阅读器都是搜整篇的：搜一句话，列出它出现在第几页，点一下跳过去。
// 所以这里做成两个范围：本页（快，词框精确到字）↔ 全文（慢一点，但找得到别处）。
// ===========================================================================

function FindBar(props) {
  const { t, value, scope, hits, active, busy, page, paperHits, paperBusy, paperProgress, noText, onChange, onStep, onScope, onPickPage, onClose } = props;
  const inputRef = kbrUseRef(null);
  kbrUseEffect(() => { inputRef.current?.focus?.(); }, []);
  const whole = scope === 'paper';
  const paperList = Array.isArray(paperHits) ? paperHits : [];

  let label;
  if (whole) {
    if (paperBusy) {
      const done = Number(paperProgress?.done) || 0;
      const total = Number(paperProgress?.total) || 0;
      label = `${t('findScanning')}${total ? `${done}/${total}${t('findScanningUnit')}` : '…'}`;
    } else if (!value.trim()) label = null;
    else if (noText) label = t('findNoText');
    else if (!paperList.length) label = t('findPaperNone');
    else label = t('findPages') + paperList.length + t('findPagesUnit');
  } else if (busy) label = null;
  else if (!value.trim()) label = null;
  else if (hits === 0) label = t('findNone');
  else label = (active + 1) + '/' + hits + t('findCount');

  return h('div', { className: 'kbr-findbar' },
    h('div', { className: 'kbr-findrow' },
      h('div', { className: 'kbr-search grow' },
        h(Icon, { name: 'search', size: 13 }),
        h('input', {
          ref: inputRef,
          className: 'kbr-input',
          value,
          placeholder: whole ? t('findWholePlaceholder') : t('findPlaceholder'),
          'aria-label': whole ? t('findInPaper') : t('findInPage'),
          onChange: (event) => onChange(event.target.value),
          onKeyDown: (event) => {
            if (event.key === 'Enter') { event.preventDefault(); onStep(event.shiftKey ? -1 : 1); }
            if (event.key === 'Escape') { event.preventDefault(); onClose(); }
          },
        }),
        h(KbrIconButton, { icon: 'close', label: t('closeDrawer'), onClick: onClose })),
      h('div', { className: 'kbr-findscope' },
        [['page', t('findScopePage')], ['paper', t('findScopePaper')]].map(([key, text]) => h('button', {
          key,
          type: 'button',
          className: 'kbr-rv-chip' + (scope === key ? ' on' : ''),
          'aria-pressed': scope === key,
          onClick: () => onScope(key),
        }, text))),
      label ? h('span', { className: 'kbr-findcount' }, label) : null,
      !whole ? h('div', { className: 'kbr-tool' },
        h(KbrIconButton, { icon: 'chevronLeft', label: t('prevPage'), disabled: !hits, onClick: () => onStep(-1) }),
        h(KbrIconButton, { icon: 'chevronRight', label: t('nextPage'), disabled: !hits, onClick: () => onStep(1) })) : null),

    whole && paperList.length > 0
      ? h('div', { className: 'kbr-findhits' },
        paperList.map((hit) => h('button', {
          key: hit.page,
          type: 'button',
          className: 'kbr-findhit' + (Number(hit.page) === Number(page) ? ' on' : ''),
          onClick: () => onPickPage(hit.page),
          title: t('findGoPage') + hit.page,
        },
          h('span', { className: 'kbr-rv-notepage' }, 'p' + hit.page),
          h('span', { className: 'kbr-findhit-text' }, hit.snippet || ''),
          hit.count > 1 ? h('span', { className: 'kbr-findhit-n' }, 'x' + hit.count) : null)))
      : null);
}

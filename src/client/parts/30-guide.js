// ===========================================================================
// 30-guide — 折叠式 AI 带读卡片：四段式（讲什么/方法/结论/局限）+ 库内关联。
// 默认收起成一行（图标 + 标题 + 摘要），点开才铺四段式正文。
// 收起是有意的：阅读时正文才是主角，带读是「按需查阅」。
// ===========================================================================

const GUIDE_ROWS = [
  ['guideWhat', 'what'],
  ['guideMethod', 'method'],
  ['guideFindings', 'findings'],
  ['guideLimits', 'limits'],
];

function GuideCard({ t, id, guide, guideLoading, generateGuide, openPaper }) {
  const card = guide?.card;
  const hasCard = Boolean(card && (card.what || card.method || card.findings || card.limits));
  const loading = Boolean(guideLoading);
  const related = Array.isArray(guide?.related) ? guide.related : [];
  const [open, setOpen] = kbrUseState(false);

  const teaser = loading
    ? t('generating')
    : (hasCard ? truncate(card.what || card.findings || '', 64) : t('guideEmpty'));

  const header = h('button', {
    key: 'head',
    type: 'button',
    className: `kbr-guide-head${open ? ' open' : ''}`,
    onClick: () => setOpen((value) => !value),
    'aria-expanded': open,
  },
    h(Icon, { name: 'sparkles', size: 13 }),
    h('span', { className: 'kbr-guide-name' }, t('guideTitle')),
    guide?.fromCache ? h('span', { className: 'kbr-pill' }, t('guideCached')) : null,
    h('span', { className: 'kbr-guide-teaser' }, teaser),
    h(Icon, { name: 'chevronDown', size: 13, className: `kbr-caret${open ? ' up' : ''}` }));

  if (!open) return h('div', { className: 'kbr-guide' }, header);

  const facts = loading
    ? h(KbrSkeleton, { rows: 3 })
    : (hasCard
      ? h('div', { className: 'kbr-facts' },
        GUIDE_ROWS.map(([labelKey, field]) => {
          const value = card[field];
          if (!value) return null;
          return h('div', { className: 'kbr-fact', key: field },
            h('div', { className: 'kbr-fact-k' }, t(labelKey)),
            h('div', { className: 'kbr-fact-v' }, String(value)));
        }).filter(Boolean))
      : h('div', { className: 'kbr-fact-v kbr-fact-empty' },
        guide?.failed && !guide?.aiAvailable ? t('guideNoAi') : t('guideEmpty')));

  const relatedBlock = related.length === 0 ? null : h('div', { className: 'kbr-related' },
    h('div', { className: 'kbr-related-label' }, t('guideRelated')),
    h('div', { className: 'kbr-chips' },
      related.slice(0, 8).map((entry, index) => {
        const rid = typeof entry === 'string' ? entry : entry?.id;
        const label = typeof entry === 'string' ? entry : (entry?.title || entry?.id || '');
        if (!rid) return null;
        return h('button', {
          key: `${rid}-${index}`,
          type: 'button',
          className: 'kbr-chip',
          title: label,
          onClick: () => openPaper(rid, 1, label),
        }, truncate(label, 26));
      }).filter(Boolean)));

  return h('div', { className: 'kbr-guide' },
    header,
    h('div', { className: 'kbr-guide-body' },
      facts,
      relatedBlock,
      h('div', { className: 'kbr-guide-foot' },
        h(KbrButton, {
          size: 'sm',
          icon: hasCard ? 'refresh' : 'sparkles',
          disabled: loading,
          onClick: () => generateGuide(id, hasCard),
        }, loading ? t('generating') : (hasCard ? t('guideRegenerate') : t('guideGenerate'))),
        h(KbrButton, { size: 'sm', variant: 'ghost', icon: 'chevronDown', onClick: () => setOpen(false) },
          t('closeDrawer')))));
}

// ---------------------------------------------------------------- 摘录与笔记
// Zotero 里真正回头在用的东西是「我划过的那些句子」——写综述时按颜色挑一遍，
// 比再读一遍原文快得多。所以这一栏同时列标注与笔记：它们都是「我在哪一段上说过什么」。
// 读的时候顺手记一句，以后按主题重新找回来。这一栏不写文章 ——
// 它只做三件事：把记过的列出来、就地改、点回原文那一页。
function RvNotes({ t, face, onOpen }) {
  const [notes, setNotes] = kbrUseState([]);
  const [annotations, setAnnotations] = kbrUseState([]);
  // 全部 / 只看标注 / 只看笔记：标注多起来以后，先按类型缩小一遍。
  const [mode, setMode] = kbrUseState('all');
  const [color, setColor] = kbrUseState('');
  const [busy, setBusy] = kbrUseState(false);
  const [error, setError] = kbrUseState('');
  const [query, setQuery] = kbrUseState('');
  const [editing, setEditing] = kbrUseState('');
  const [draft, setDraft] = kbrUseState('');

  const loadSeqRef = kbrUseRef(0);
  const load = kbrUseCallback(() => {
    const seq = loadSeqRef.current + 1;
    loadSeqRef.current = seq;
    setBusy(true);
    setError('');
    return Promise.resolve()
      .then(() => Promise.all([
        face.listNotes({}),
        typeof face.listAnnotations === 'function' ? face.listAnnotations() : Promise.resolve({ annotations: [] }),
      ]))
      .then(([noteData, annotData]) => {
        if (seq !== loadSeqRef.current) return;
        setNotes(Array.isArray(noteData?.notes) ? noteData.notes : []);
        setAnnotations(Array.isArray(annotData?.annotations) ? annotData.annotations : []);
      })
      .catch((err) => { if (seq === loadSeqRef.current) setError(err.message || t('loadError')); })
      .finally(() => { if (seq === loadSeqRef.current) setBusy(false); });
  }, [face, t]);

  kbrUseEffect(() => { load(); }, [load]);

  // 阅读器/清单里的写操作会广播；面板常驻（WorkspacePanel 不卸载），
  // 没有这条订阅就要等切走再切回来才能看到新标注/笔记。
  kbrUseEffect(() => kbrBus.on((kind) => {
    if (kind === 'notes-changed' || kind === 'annotations-changed') load();
  }), [load]);

  const remove = (id) => {
    Promise.resolve()
      .then(() => face.deleteNote(id))
      .then(() => setNotes((prev) => prev.filter((note) => note.id !== id)))
      .catch((err) => setError(err.message || t('loadError')));
  };

  const save = (id) => {
    Promise.resolve()
      .then(() => face.updateNote(id, { text: draft }))
      .then((saved) => {
        setNotes((prev) => prev.map((note) => (note.id === id ? { ...note, ...saved } : note)));
        setEditing('');
      })
      .catch((err) => setError(err.message || t('loadError')));
  };

  const needle = query.trim().toLowerCase();
  const matchNeedle = (haystack) => needle === '' || haystack.toLowerCase().includes(needle);
  const shown = notes.filter((note) => matchNeedle(
    String(note.text || '') + ' ' + String(note.quote || '') + ' ' + (note.tags || []).join(' '),
  ));
  const shownAnnots = annotations.filter((item) => (
    (color === '' || (item.color || 'yellow') === color)
    && matchNeedle(String(item.quote || '') + ' ' + String(item.note || '') + ' ' + String(item.paperId || '') + ' ' + String(item.page || ''))
  ));
  // 一条时间线：标注和笔记混在一起按「最近」排，才看得出自己这几天在读什么。
  const timeline = [
    ...(mode === 'notes' ? [] : shownAnnots.map((item) => ({ kind: 'annot', item }))),
    ...(mode === 'annots' ? [] : shown.map((item) => ({ kind: 'note', item }))),
  ].sort((a, b) => ((b.item.at || 0) - (a.item.at || 0)));
  // 数字必须跟着当前筛选后的时间线走：选「笔记」时不能再把隐藏的标注算进去。
  const total = timeline.length;

  const renderNote = (note) => {
    const onEdit = editing === note.id;
    return h('div', { key: note.id, className: 'kbr-rv-note' },
      h('div', { className: 'kbr-rv-notehead' },
        h('button', {
          type: 'button',
          className: 'kbr-rv-notepage',
          title: t('ntJumpHint'),
          onClick: () => onOpen(note.paperId, note.page),
        }, 'p' + note.page),
        h('button', {
          type: 'button',
          className: 'kbr-rv-notepaper',
          title: note.paperId,
          onClick: () => onOpen(note.paperId, note.page),
        }, truncate(note.paperId, 30)),
        h('span', { style: { flex: 1 } }),
        onEdit
          ? h(KbrButton, { size: 'sm', variant: 'primary', onClick: () => save(note.id) }, t('save'))
          : h(KbrButton, { size: 'sm', variant: 'ghost', onClick: () => { setEditing(note.id); setDraft(note.text || ''); } }, t('edit')),
        h(KbrIconButton, { icon: 'trash', label: t('delete'), onClick: () => remove(note.id) })),
      note.quote
        ? h('div', { className: 'kbr-rv-notequote' }, '「' + truncate(note.quote, 90) + '」')
        : null,
      onEdit
        ? h('textarea', {
          className: 'kbr-rv-noteinput',
          value: draft,
          autoFocus: true,
          onChange: (event) => setDraft(event.target.value),
          onKeyDown: (event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') save(note.id);
            if (event.key === 'Escape') setEditing('');
          },
        })
        : h('div', { className: 'kbr-rv-notetext' }, note.text || ''),
      (note.tags || []).length
        ? h('div', { className: 'kbr-rv-notetags' },
          note.tags.map((tag) => h('span', { key: tag, className: 'kbr-rv-pill' }, tag)))
        : null);
  };

  const renderAnnot = (item) => {
    const swatch = HL_COLORS.find((option) => option.key === (item.color || 'yellow')) || HL_COLORS[0];
    return h('div', { key: item.id, className: 'kbr-rv-note kbr-rv-annotrow', 'data-color': item.color || 'yellow' },
      h('div', { className: 'kbr-rv-notehead' },
        h('button', {
          type: 'button',
          className: 'kbr-rv-notepage',
          title: t('ntJumpHint'),
          onClick: () => onOpen(item.paperId, item.page),
        }, 'p' + item.page),
        h('span', {
          className: 'kbr-annot-swatch',
          style: { background: swatch.fill, borderColor: swatch.ink },
          title: t(swatch.labelKey),
        }),
        h('button', {
          type: 'button',
          className: 'kbr-rv-notepaper',
          title: item.paperId,
          onClick: () => onOpen(item.paperId, item.page),
        }, truncate(item.paperId, 26)),
        h('span', { style: { flex: 1 } }),
        h(KbrIconButton, { icon: 'trash', label: t('hlDelete'), onClick: () => removeAnnot(item.id) })),
      item.quote ? h('div', { className: 'kbr-rv-notequote' }, '「' + truncate(item.quote, 90) + '」') : null,
      item.note ? h('div', { className: 'kbr-rv-notetext' }, item.note) : null);
  };

  const removeAnnot = (id) => {
    Promise.resolve()
      .then(() => face.deleteAnnotation(id))
      .then(() => setAnnotations((prev) => prev.filter((item) => item.id !== id)))
      .catch((err) => setError(err.message || t('loadError')));
  };

  const emptyHint = (notes.length + annotations.length) === 0
    ? h(KbrEmpty, { icon: 'note', title: t('ntEmptyTitle'), hint: t('ntEmptyHint') })
    : h(KbrEmpty, { icon: 'search', title: t('noMatchHint'), hint: null });

  return h('div', { className: 'kbr-rv-body' },
    h('div', { className: 'kbr-rv-searchrow' },
      h('div', { className: 'kbr-search' },
        h(Icon, { name: 'search', size: 13 }),
        h('input', {
          className: 'kbr-input',
          value: query,
          placeholder: t('ntSearchPlaceholder'),
          spellCheck: false,
          onChange: (event) => setQuery(event.target.value),
        }),
        query ? h(KbrIconButton, { icon: 'close', label: t('clearSearch'), onClick: () => setQuery('') }) : null)),
    h('div', { className: 'kbr-rv-filters' },
      [['all', t('rvFilterAll')], ['annots', t('rvFilterAnnots')], ['notes', t('rvFilterNotes')]].map(([key, label]) => (
        h('button', {
          key,
          type: 'button',
          className: 'kbr-rv-chip' + (mode === key ? ' on' : ''),
          'aria-pressed': mode === key,
          onClick: () => setMode(key),
        }, label))),
      h('span', { style: { flex: 1 } }),
      h('div', { className: 'kbr-swatches kbr-rv-colors' },
        HL_COLORS.map((option) => h('button', {
          key: option.key,
          type: 'button',
          className: 'kbr-swatch' + (color === option.key ? ' on' : ''),
          title: t(option.labelKey),
          'aria-label': t(option.labelKey),
          'data-color': option.key,
          style: { '--sw-fill': option.fill, '--sw-ink': option.ink },
          onClick: () => setColor(color === option.key ? '' : option.key),
        }, h('span', { className: 'kbr-swatch-dot' }))))),
    h('div', { className: 'kbr-rv-hint' },
      t('ntTotal') + total
        + (needle === '' && color === '' && mode === 'all'
          ? t('ntTotalSuffix')
          : t('ntTotalSuffix') + ' / ' + (notes.length + annotations.length))),
    error ? h(KbrError, null, error) : null,
    h('div', { className: 'kbr-rv-scroll' },
      busy && (notes.length + annotations.length) === 0
        ? h(KbrSkeleton, { rows: 5 })
        : (timeline.length === 0
          ? emptyHint
          : timeline.map((row) => (row.kind === 'annot' ? renderAnnot(row.item) : renderNote(row.item))))));
}

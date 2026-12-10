// ===========================================================================
// 90-app — browser 插件入口：注册「论文清单」与「论文阅读」两个原生右栏 tab。
// 不新开页面、不接管中间会话；问 AI 走 ctx.sessions.scope(...).get('conversation')。
// ===========================================================================

function kbrChatActions(ctx, sessionId) {
  return {
    async ask(text) {
      const scope = ctx.sessions?.scope?.(sessionId);
      const conversation = scope?.get?.('conversation');
      if (!conversation || typeof conversation.send !== 'function') {
        throw new Error('conversation unavailable');
      }
      await conversation.send(text);
    },
  };
}

function createKbrFace(ctx, t) {
  const listeners = new Set();
  const emitOpen = (id, page, title) => {
    for (const listener of Array.from(listeners)) {
      try { listener(id, page, title); } catch { /* ignore */ }
    }
  };
  const post = (url, payload) => postJson(url, payload);
  const paperUrls = (id) => `${API_BASE}/papers/${encodeURIComponent(id)}`;

  return {
    t,
    loadPapers: () => getJson(`${API_BASE}/papers`),
    loadDetail: (id) => getJson(paperUrls(id)),
    loadWords: (id, page) => getJson(`${paperUrls(id)}/words?page=${page}`),
    paperOutline: (id) => getJson(`${paperUrls(id)}/outline`).then((data) => (Array.isArray(data) ? data : (data?.outline || []))),
    loadGuide: (id) => post(`${API_BASE}/guide`, { id }),
    generateGuide: (id, force) => post(`${API_BASE}/guide`, { id, force: Boolean(force) }),
    getTranslations: (id) => getJson(`${API_BASE}/state?scope=translations&paperId=${encodeURIComponent(id)}`).then((state) => {
      if (!isRecord(state?.translations)) return [];
      const all = [];
      const byPage = state.translations[id];
      if (isRecord(byPage)) {
        for (const [page, items] of Object.entries(byPage)) {
          if (!Array.isArray(items)) continue;
          for (const item of items) all.push({ ...item, page: Number(page) || 1 });
        }
      }
      return all.reverse().slice(0, 60);
    }),
    translate: (text, to) => post(`${API_BASE}/translate`, { text, to }),
    addTranslation: (id, page, item) => post(`${API_BASE}/state`, { op: 'addTranslation', id, page, item }),
    setRead: (id, read) => post(`${API_BASE}/state`, { op: read ? 'markRead' : 'unmarkRead', id })
      .then((res) => {
        kbrBus.emit('read', { id, read: Boolean(read) });
        return res;
      }),
    // 续读：记「最后停在那一页」，下次打开自动跳回去。
    // 本地先写一份（老 Host 不支持 setPage 时也不丢），再顺手同步给 Host。
    setProgress: (id, page) => {
      writeLocalProgress(id, page);
      const emit = (at) => kbrBus.emit('progress', { id, page: Number(page) || 1, at });
      return post(`${API_BASE}/state`, { op: 'setPage', id, page })
        .then((res) => { emit(Number(res?.at) || Date.now()); return res; })
        // 老 Host 没 setPage 时本地进度也要能同步给清单。
        .catch(() => { emit(Date.now()); return {}; });
    },
    getProgress: () => getJson(`${API_BASE}/state?scope=progress`)
      .then((state) => (isRecord(state?.progress) ? state.progress : {}))
      .catch(() => ({}))
      .then((remote) => {
        const local = readLocalProgress();
        if (!isRecord(remote) || Object.keys(remote).length === 0) return local;
        const merged = { ...local };
        for (const [id, item] of Object.entries(remote)) {
          const a = Number(item?.page) || 0;
          const b = Number(local?.[id]?.page) || 0;
          if (a >= b) merged[id] = item;
        }
        return merged;
      }),
    // --- review workbench ---
    searchFulltext: (q, limit) => getJson(`${API_BASE}/papers-search?q=${encodeURIComponent(q)}${limit ? `&limit=${limit}` : ''}`),
    reviewMatrix: (payload) => post(`${API_BASE}/review/matrix`, payload || {}),
    reviewHealth: () => getJson(`${API_BASE}/review/health`),
    reviewSnowball: (id) => getJson(`${API_BASE}/review/snowball/${encodeURIComponent(id)}`),
    // 整篇检索：Zotero / PDF 阅读器都是搜整篇，不只是当前页。
    findInPaper: (id, q, limit) => getJson(`${paperUrls(id)}/find?q=${encodeURIComponent(q)}${limit ? `&limit=${limit}` : ''}`),
    // 页面缩略图：Host 用 mutool 渲小图落盘缓存。这里只给 URL——
    // 缩略图是二进制，直接塞进 <img src>，走 fetch 再转 blob 是白费力气。
    paperThumbUrl: (id, page, width) => paperUrls(id) + '/thumb?page=' + page + (width ? '&width=' + width : ''),
    // 库内引文雪球：这篇的前引/后引/被哪篇综述用上了。
    paperRelated: (id) => getJson(`${API_BASE}/review/snowball/${encodeURIComponent(id)}`).catch(() => null),
    // --- 核心参考架（星标） ---
    listShelf: () => getJson(API_BASE + '/shelf'),
    toggleShelf: (paperId, starred) => post(API_BASE + '/shelf', { paperId, starred: starred === undefined ? undefined : Boolean(starred) })
      .then((res) => {
        kbrBus.emit('star', { paperId, starred: Boolean(res?.starred ?? starred) });
        return res;
      }),
    // --- 自定义集合（Zotero Collections） ---
    // 集合归属只写 state.json：文献库本身仍然只读。
    listCollections: () => getJson(API_BASE + '/collections'),
    createCollection: (payload) => post(API_BASE + '/collections', payload || {}),
    updateCollection: (id, patch) => requestJson(API_BASE + '/collections', {
      method: 'PATCH', body: Object.assign({ id }, patch || {}),
    }),
    deleteCollection: (id) => requestJson(API_BASE + '/collections?id=' + encodeURIComponent(id), { method: 'DELETE' }),
    assignCollections: (paperId, collectionIds) => post(API_BASE + '/collections/assign', { paperId, collectionIds }),
    // --- 从本地 Zotero 迁移（只读扫描 Zotero，写的是 Lectero 自己的笔记/state） ---
    scanZotero: (payload) => post(API_BASE + '/import/zotero/scan', payload || {}),
    startZoteroImport: (payload) => post(API_BASE + '/import/zotero/start', payload || {}),
    zoteroStatus: (jobId) => getJson(API_BASE + '/import/zotero/status?jobId=' + encodeURIComponent(jobId)),
    listNotes: (params) => {
      const query = new URLSearchParams();
      if (params && params.paperId) query.set('paperId', params.paperId);
      if (params && params.q) query.set('q', params.q);
      const suffix = query.toString() ? '?' + query.toString() : '';
      return getJson(API_BASE + '/notes' + suffix);
    },
    // 笔记/标注一变就广播：综述工作面的「摘录与笔记」是常驻面板，
    // 不重挂也要能看到阅读器里刚写的东西。
    addNote: (payload) => post(API_BASE + '/notes', payload || {}).then((res) => {
      kbrBus.emit('notes-changed', { id: res?.id || payload?.id });
      return res;
    }),
    updateNote: (id, patch) => requestJson(API_BASE + '/notes', { method: 'PATCH', body: Object.assign({ id }, patch || {}) })
      .then((res) => { kbrBus.emit('notes-changed', { id }); return res; }),
    deleteNote: (id) => requestJson(API_BASE + '/notes?id=' + encodeURIComponent(id), { method: 'DELETE' })
      .then((res) => { kbrBus.emit('notes-changed', { id }); return res; }),
    // --- 标注（高亮） ---
    listAnnotations: (paperId) => getJson(API_BASE + '/annotations' + (paperId ? '?paperId=' + encodeURIComponent(paperId) : '')),
    addAnnotation: (payload) => post(API_BASE + '/annotations', payload || {}).then((res) => {
      kbrBus.emit('annotations-changed', { id: res?.id });
      return res;
    }),
    updateAnnotation: (id, patch) => requestJson(API_BASE + '/annotations', { method: 'PATCH', body: Object.assign({ id }, patch || {}) })
      .then((res) => { kbrBus.emit('annotations-changed', { id }); return res; }),
    deleteAnnotation: (id) => requestJson(API_BASE + '/annotations?id=' + encodeURIComponent(id), { method: 'DELETE' })
      .then((res) => { kbrBus.emit('annotations-changed', { id }); return res; }),
    writeback: (id, page, note, text) => getJson(`${API_BASE}/state?scope=paperMtimes`).then((state) =>
      post(`${API_BASE}/writeback`, {
        id, page, note, text,
        expectedMtime: state?.paperMtimes?.[id] ?? 0,
      })),
    // 只剩一个「文献库」tab 了，检索/矩阵/笔记都是它里面的视图，
    // 所以这里不再开新 tab，只是把那个 tab 摆到前台。
    openReview: () => {
      if (ctx.sidebarRightTabs?.openTab) {
        ctx.sidebarRightTabs.openTab(LIBRARY_TAB_KIND, {});
      }
    },
    subscribeOpen: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    openPaper: (id, page, title) => {
      if (!id) return;
      const target = Math.max(1, Number(page) || 1);
      // 已经开着同一篇时走订阅；不同篇在 multiple 下会开新 tab。
      emitOpen(id, target, title);
      // 首次打开时订阅还不存在，所以页码/标题必须同时经由 navigation.params 带进去。
      const params = { id, page: target };
      if (title) params.title = String(title);
      if (ctx.sidebarRight?.openResource) {
        try {
          ctx.sidebarRight.openResource(paperAddress(id), { params, revealIfOpened: true });
          return;
        } catch { /* 落回 openTab */ }
      }
      if (ctx.sidebarRightTabs?.openTab) {
        ctx.sidebarRightTabs.openTab(READER_TAB_KIND, { params });
      }
    },
  };
}

function ReaderBody(props) {
  const { t, useTabInfo } = props;
  // slot inject 把 face 方法摊平到顶层 props（与 Agentero 一致）；保留 face 兜底。
  const face = props.face || props;
  const info = useTabInfo ? useTabInfo() : {};
  const tab = info?.tab;
  const params = tab?.navigation?.params || {};
  const addressId = parsePaperAddress(tab?.navigation?.address);
  const initialId = String(params.id || addressId || '');
  const [active, setActive] = kbrUseState({
    id: initialId,
    page: Math.max(1, Number(params.page) || 1),
    title: String(params.title || ''),
  });

  kbrUseEffect(() => {
    const apply = (id, page, title) => {
      if (!id) return;
      setActive((prev) => {
        // multiple: true 下，异篇由 openResource 开新 tab；这个订阅只负责
        // 「同一篇被再次打开」（续读页/标题更新），不能把当前 tab 换成别的论文。
        if (String(prev.id) !== String(id)) return prev;
        return {
          id: String(id),
          page: Math.max(1, Number(page) || 1),
          title: title ? String(title) : prev.title,
        };
      });
    };
    apply(initialId, params.page, params.title);
    if (typeof face.subscribeOpen !== 'function') return undefined;
    return face.subscribeOpen(apply);
  }, [initialId, params.page, face]);

  if (!active.id) {
    return h('div', { className: 'kbr-root' },
      h(KbrEmpty, { icon: 'book', title: t('emptyTitle'), hint: t('emptyHint') }));
  }
  // key 只用论文 id：同一篇里跳页/更新标题不能让整棵阅读器卸载重建，
  // 否则连续滚动的滚动位置、缩放和已渲染画布都会闪一下回到初始态。
  // 页码变化由 PdfReaderPanel 内部的 effect 调 goto(initialPage) 完成。
  return h(ReaderPanel, {
    key: active.id,
    t, id: active.id, initialPage: active.page, face, title: active.title,
  });
}

function ReaderTitle({ t, useTabInfo }) {
  const info = useTabInfo ? useTabInfo() : {};
  const tab = info?.tab;
  const id = tab?.navigation?.params?.id || parsePaperAddress(tab?.navigation?.address);
  const fallback = typeof t === 'function' ? t('reader') : '论文阅读';
  const label = tab?.navigation?.params?.title || id || fallback;
  return h('span', { title: String(label) }, truncate(String(label), 48));
}

function buildRegistration() {
  return {
    inject: ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs', 'sessions'],
    apply(ctx) {
      const disposers = [];
      const t = tFactory(currentLocaleId(ctx.locale));

      for (const [id, dict] of Object.entries(MESSAGES)) {
        try { disposers.push(ctx.locale.register(NS, id, dict)); } catch { /* ignore */ }
      }

      const face = createKbrFace(ctx, t);
      const bodyInject = (sessionId) => ({ ...face, ...kbrChatActions(ctx, sessionId) });

      // —— 清单 tab ——
      try {
        disposers.push(ctx.sidebarRightTabs.register({
          id: LIBRARY_TAB_ID,
          kind: LIBRARY_TAB_KIND,
          title: () => t('library'),
          // 侧栏入口只留一个「文献库」：以前是「论文清单 + 综述工作面」两张卡片，
          // 第一眼分不清该点哪个。现在一张卡片进来，三个面板在 tab 内横切。
          guide: [{
            id: 'lectero-library',
            order: 42,
            title: () => t('workspace'),
            description: () => t('guideEntryHint'),
          }],
        }));
      } catch (error) { console.warn(`[${NS}] library tab register failed`, error); }
      try {
        disposers.push(ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: LIBRARY_TAB_ID,
          locale: NS,
          inject: bodyInject,
        }, WorkspacePanel)));
      } catch (error) { console.warn(`[${NS}] library body register failed`, error); }
      try {
        disposers.push(ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab.title',
          key: LIBRARY_TAB_ID,
          locale: NS,
        }, WorkspaceTitle)));
      } catch (error) { console.warn(`[${NS}] library title register failed`, error); }

      // —— 阅读 tab ——
      try {
        disposers.push(ctx.sidebarRightTabs.register({
          id: READER_TAB_ID,
          kind: READER_TAB_KIND,
          multiple: true,
          patterns: [`${ADDRESS_PREFIX}**`],
          canOpen: (address) => typeof address === 'string' && address.startsWith(ADDRESS_PREFIX),
          title: (address) => parsePaperAddress(address) || t('reader'),
        }));
      } catch (error) { console.warn(`[${NS}] reader tab register failed`, error); }
      try {
        disposers.push(ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: READER_TAB_ID,
          locale: NS,
          inject: bodyInject,
        }, ReaderBody)));
      } catch (error) { console.warn(`[${NS}] reader body register failed`, error); }
      try {
        disposers.push(ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab.title',
          key: READER_TAB_ID,
          locale: NS,
        }, ReaderTitle)));
      } catch (error) { console.warn(`[${NS}] reader title register failed`, error); }

      return () => {
        for (const dispose of disposers.splice(0).reverse()) {
          try { dispose(); } catch { /* ignore */ }
        }
      };
    },
  };
}

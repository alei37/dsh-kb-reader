// ===========================================================================
// 10-shared — constants, i18n, design tokens/CSS, icons, tiny building blocks.
// Every other client part may use these names but must not redefine them.
// ===========================================================================

const NS = 'dsh-lectero';
const LIBRARY_TAB_ID = 'lectero.library';
const READER_TAB_ID = 'lectero.paper';
const LIBRARY_TAB_KIND = 'lectero.library';
const READER_TAB_KIND = 'lectero.paper';
const ADDRESS_PREFIX = 'dsh-resource://lectero-paper/';
const API_BASE = '/lectero/api';
const SCALE = 150 / 72; // 150 dpi 页图 与 72 dpi pdftotext 词框 的坐标换算
const ZOOM_STEPS = [100, 125, 150, 200, 250, 300, 400];
const PAGE_ROWS = 120;

// 清单与阅读器是两个 tab，但共享同一份 Host 状态（已读/星标/进度）。
// 阅读器里翻页或标记已读后，清单可能还挂在后台；这个总线把变更推过去，
// 切回来不用手动刷新；反过来清单里改的星标/已读也会推给阅读器。
function createKbrBus() {
  const listeners = new Set();
  return {
    on(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    emit(kind, payload) {
      for (const listener of Array.from(listeners)) {
        try { listener(kind, payload); } catch { /* 一个面板出错不能影响另一个 */ }
      }
    },
  };
}
const kbrBus = createKbrBus();

// 矩阵列的中文名在前端定一份：服务端只给 key，标题本地化留给 i18n。
// 顺序与 lib/review.js 的 MATRIX_COLUMNS 一致，找不到的 key 原样显示。
const COLUMN_LABELS = [
  { key: 'year', labelKey: 'colYear', fallback: '年份' },
  { key: 'firstAuthor', labelKey: 'colFirstAuthor', fallback: '第一作者' },
  { key: 'title', labelKey: 'colTitle', fallback: '标题' },
  { key: 'journal', labelKey: 'colJournal', fallback: '期刊' },
  { key: 'type', labelKey: 'colType', fallback: '类型' },
  { key: 'topic', labelKey: 'colTopic', fallback: '主题' },
  { key: 'region', labelKey: 'colRegion', fallback: '地区' },
  { key: 'method', labelKey: 'colMethod', fallback: '方法' },
  { key: 'dataType', labelKey: 'colDataType', fallback: '数据' },
  { key: 'reliability', labelKey: 'colReliability', fallback: '可靠性' },
  { key: 'interpretation', labelKey: 'colInterpretation', fallback: '口径' },
  { key: 'depthRange', labelKey: 'colDepth', fallback: '深度' },
  { key: 'summary', labelKey: 'colSummary', fallback: '结论' },
  { key: 'related', labelKey: 'colRelated', fallback: '关联' },
  { key: 'read', labelKey: 'colRead', fallback: '已读' },
]; // 清单每次渲染的条数；点「显示更多」继续加，避免一次铺 600+ 行

const MESSAGES = {
  zh: {
    library: '论文清单', workspace: '文献库', reader: '论文阅读', today: '今日一篇', shuffle: '换一篇',
    search: '搜索标题 / 作者 / 标签…', noPapers: '没找到论文', read: '已读', unread: '未读',
    markRead: '标记已读', unmarkRead: '取消已读', guide: '带读卡片', guideRegenerate: '重新生成',
    guideRelated: '库内关联', guideWhat: '讲什么', guideMethod: '方法', guideFindings: '结论',
    guideLimits: '局限', guideEmpty: '点「生成带读」让 AI 读前几页总结这四点。',
    guideGenerate: '生成带读', generating: '正在生成…', translate: '翻译', explain: '解释',
    askAi: '问 AI', copy: '复制', writeback: '写回笔记', pin: '钉住译文', translations: '译文',
    noTranslations: '暂无钉住的译文', pureImage: '纯图模式', textLayer: '文本层',
    prevPage: '上一页', nextPage: '下一页',
    noTextLayer: '本篇没有词级文本层（source 缺失），可用纯图模式看图或问 AI。',
    writebackTitle: '写回笔记', writebackNote: '你的笔记（会自动带页码出处）',
    writebackSubmit: '追加到笔记', writebackConflict: '笔记已在别处修改，请刷新后再写，避免覆盖。',
    writebackVerify: '含数字：请回 150dpi 渲染页核对后登记到核对表。',
    noteAction: '记笔记',
    hlToggle: '标注', hlDrawer: '标注与笔记', hlColor: '高亮颜色',
    hlYellow: '黄', hlRed: '红', hlGreen: '绿', hlBlue: '蓝', hlPurple: '紫',
    hlAdded: '已高亮', hlRemoved: '标注已删除', hlUpdated: '已更新',
    hlComment: '加一句评论', hlCommentPlaceholder: '这条高亮为什么重要（可留空）',
    hlEmptyTitle: '这一篇还没有标注', hlEmptyHint: '划一句话→选个颜色，就留下了。',
    hlCount: '条标注', hlCopyCitation: '复制引用', hlCitation: '引用已复制',
    hlExportAll: '复制全部标注', hlExported: '这篇的标注已复制',
    star: '标为核心参考', unstar: '取消核心参考', filterStarred: '核心', starToast: '已标为核心参考', unstarToast: '已取消核心参考',
    thumbsTitle: '页面缩略图', focusMode: '专注模式', focusExit: '退出专注', relatedTitle: '相关论文',
    relatedRefs: '这篇引用的', relatedCited: '引用了这篇的', relatedSynth: '影响到的综述', relatedEmpty: '库里暂时没有跟它连上的论文',
    exportMd: '导出 Markdown', exportMdDone: '已导出 Markdown 文件', hlExportMd: '导出 Markdown 文件',
    rvFilterAll: '全部', rvFilterAnnots: '标注', rvFilterNotes: '笔记',
    hlDelete: '删除这条标注', hlSaveComment: '保存',
    noteTitle: '记笔记',
    notePlaceholder: '你自己的话：这段说明了什么、和你关心的问题什么关系',
    noteTags: '标签（逗号分隔，可空）',
    noteHint: '存进本机的笔记库，之后在「综述工作面 → 笔记」里按主题找回来。',
    noteWriteback: '追加到库笔记', noteSave: '保存笔记', noteToast: '已记下',
    noteDeleted: '已删除', notesForPaper: '这篇的笔记',
    aiUnavailable: 'AI 不可用：请在 DSH 设置中配置默认模型。', loadError: '加载失败',
    sourceMissing: '无 PDF', page: '页', of: '/', open: '打开', close: '关闭',
    retry: '重试', loading: '加载中…', guideTitle: 'AI 带读', todayPick: '今日推荐',
    guideEntryHint: 'Lectero · 读原文、找那句话在哪一页、随手记笔记',
    copied: '已复制', askSent: '已发送到会话', addTranslation: '钉到译文',

    // ——— redesign additions ———
    totalPrefix: '共 ', totalSuffix: ' 篇', filterAll: '全部', filterUnread: '未读',
    filterPdf: '有 PDF', clearSearch: '清除搜索', openReader: '打开阅读',
    zoomIn: '放大', zoomOut: '缩小', zoomFit: '适应宽度', zoomFitPage: '适应页面', pageJump: '跳转到页',
    pdfDark: '夜间阅读', pdfLight: '日间阅读', rotatePage: '旋转',
    markHighlight: '高亮', markUnderline: '下划线', markStrikeout: '删除线', filterThisPage: '本页',
    pdfFallback: 'PDF 引擎不可用，已切换到页面图模式', pdfOpening: '正在打开 PDF…', pdfDarkName: '夜间 PDF',
    scrollOn: '连续滚动', scrollOff: '单页模式',
    toc: '目录', tocEmptyTitle: '没抽出目录', tocEmptyHint: '这篇的版式不适合抽小节标题，用页码读吧', tocFilter: '筛选目录…', tocFilterEmpty: '没有匹配的标题',
    moreActions: '更多操作', bookmarks: '书签', bookmarkAdd: '记住当前页', bookmarkPlaceholder: '书签名（可空）', bookmarkEmpty: '还没有书签。输入名字，或直接点 + 记住当前页。', bookmarkSaved: '已保存', bookmarkRecent: '最近位置', bookmarkRecentAt: '刚才读到', bookmarkDelete: '删除书签', bookmarkAdded: '已加书签', bookmarkDeleted: '已删书签',
    findInPage: '页内查找', findPlaceholder: '在本文中查找…', findNone: '本页没有匹配', findCount: '处匹配',
    findScopePage: '本页', findScopePaper: '全文', findInPaper: '整篇查找', findWholePlaceholder: '在整篇里查找…',
    findPages: '命中 ', findPagesUnit: ' 页', findScanning: '扫描 ', findScanningUnit: ' 页', findPaperNone: '全文没有匹配', findNoText: '这篇没有可检索的文本', findGoPage: '跳到第 ',
    resumed: '已回到上次读到的第 ', resumedEnd: ' 页',
    selectedN: '已选中 ', selectedUnit: ' 字', moreHint: '还有更多，用搜索缩小范围',
    showMore: '显示更多', shownOf: '已显示 ',
    emptyTitle: '这里还没有内容', emptyHint: '在中间会话里让我帮你挑一篇，或直接搜索标题。',
    drawerEmpty: '划词翻译后点「钉住」会留在这里。', closeDrawer: '收起',
    guideNoAi: '未配置默认模型，暂时无法生成带读。', guideCached: '已缓存',
    pageOfTotal: '共 ', pages: ' 页', openPdf: '原 PDF', copiedToast: '已复制到剪贴板',
    pinToast: '已钉到译文', writebackToast: '已追加到笔记', readToast: '已标记已读',
    unreadToast: '已标记未读', loadingPapers: '正在扫描文献库…', chars: ' 字',
    figureUnit: ' 图', pageUnit: ' 页', authorMore: ' 等',
    filterReading: '在读', readingAt: '读到 ', readingOf: ' / ', resumedHint: '继续上次进度',
    // ——— 分类导航 / 集合 / 排序分组 ———
    navCategory: '分类', navExpand: '展开分类', navCollapse: '收起分类', navTree: '文献库目录',
    navAll: '全部文献', navReading: '正在阅读', navUnread: '未读', navStarred: '核心星标', navUncategorized: '未分类',
    navFolders: '文献库文件夹', navCollections: '我的集合', navTags: '常用标签', navNoTags: '还没有标签',
    navCollectionsEmpty: '还没有集合', navNoFolderMatch: '这个目录下没有笔记', navNoCollectionMatch: '这个集合还是空的',
    crumbTags: '标签', papersUnit: ' 篇',
    collectionNew: '新建集合', collectionNamePlaceholder: '集合名称', collectionRename: '重命名集合', collectionDelete: '删除集合',
    collectionCreated: '已新建集合', collectionRenamed: '已重命名', collectionDeleted: '已删除集合',
    collectionDeleteConfirm: '确认删除？', collectionHint: '把文献按课题/章节归档，一篇可进多个集合。',
    assignTitle: '归类到集合', assignHint: '勾选要加入的集合（可多选）', assignedToast: '已更新归类',
    rowCollect: '归类到集合', rowPreview: '展开摘要', rowCollapse: '收起摘要', noSummary: '这篇没有摘要',
    rowCollections: '所在集合', noCollection: '未归类',
    sortLabel: '排序', sortYearDesc: '年份新→旧', sortYearAsc: '年份旧→新', sortRecent: '最近阅读', sortTitle: '标题 A–Z', sortAuthor: '第一作者',
    groupLabel: '分组', groupYear: '按年份', groupDir: '按目录', groupNone: '不分组', groupNoneDir: '无目录',
    tagFilterClear: '清除标签筛选', tagFilterActive: '标签筛选',
    uncategorizedHint: '还没归入任何集合的文献', folderRootHint: '按笔记所在目录自动生成',
    absTitle: '摘要与题录', noPdfHint: '本篇只有题录与摘要，没有 PDF 原文页；可以问 AI，或直接读左侧笔记。',
    noMatchHint: '换个关键词，或点「清除搜索」回到全部。',

    // ——— 综述工作面 ———
    rvSearch: '检索', rvMatrix: '矩阵', rvNotes: '摘录与笔记',
    rvSearchPlaceholder: '搜全库正文，如 cycle skipping / 莫霍校正',
    rvSearchGo: '检索', rvIndexing: '首次检索要建全库索引（约 2 秒）…',
    rvSearchHintTitle: '找到那句话在哪一页', rvSearchHint: '按回车从全库逐页正文里找，回车后点结果直接跳到那一页。',
    rvHitTotal: '命中 ', rvHitShown: ' 页，显示前 ',
    rvPick: '加入选区', rvPicked: '已在选区', rvPickedN: '选区 ',
    rvExportAll: '导出全部论文', rvExportPicked: '只导出选区里的论文',
    rvColumns: '显示列', rvPresetCore: '核心', rvPresetMethod: '按方法', rvPresetClaim: '按结论', rvPresetAll: '全字段',
    rvCopied: '已复制到剪贴板：', rvCopyFail: '复制失败，请手动选中',
    rvMore: '显示更多', rvLoading: '加载中…',
    rvMore: '显示更多', rvLoading: '加载中…',
    rvMore: '显示更多', rvLoading: '加载中…',
    rvMore: '显示更多', rvLoading: '加载中…',
    rvMore: '显示更多', rvLoading: '加载中…',
    rvMore: '显示更多', rvLoading: '加载中…',
    rvMore: '显示更多', rvLoading: '加载中…',
    rvMore: '显示更多', rvLoading: '加载中…',
    rvMore: '显示更多', rvLoading: '加载中…',
    rvMore: '显示更多', rvLoading: '加载中…',
    rvMore: '显示更多', rvLoading: '加载中…',
    ntSearchPlaceholder: '搜标注、引文、笔记或标签',
    ntTotal: '共 ', ntTotalSuffix: ' 条', ntEmptyTitle: '还没有标注或笔记',
    ntEmptyHint: '在阅读页里选中一段话：点颜色就留下高亮，点「记笔记」再补一句自己的话。页码和原文都会自动带上。',
    ntJumpHint: '点页码回到原文那一页',
    save: '保存', edit: '编辑', delete: '删除',
    // --- 从 Zotero 迁移 ---
    zoteroImport: '从 Zotero 导入',
    zoteroTitle: '从本地 Zotero 迁移',
    zoteroStep1: '扫描与预览',
    zoteroStep2: '迁移选项',
    zoteroStep3: '开始迁移',
    zoteroPath: 'Zotero 数据目录',
    zoteroPathHint: '默认自动探测 ~/Zotero，也可手动填写后重新扫描',
    zoteroScan: '重新扫描',
    zoteroScanning: '正在扫描…',
    zoteroNotFound: '没找到 zotero.sqlite；请填写正确的 Zotero 数据目录',
    zoteroStatsPapers: '文献',
    zoteroStatsPdf: '含 PDF',
    zoteroStatsCollections: '集合',
    zoteroStatsAnnotations: '高亮',
    zoteroStatsNotes: '笔记',
    zoteroCollectionsTitle: '选择要迁移的集合（不选则全库）',
    zoteroSelectAll: '全选',
    zoteroClearAll: '清空',
    zoteroPdfMode: 'PDF 处理方式',
    zoteroPdfCopy: '复制到文献库',
    zoteroPdfSymlink: '创建软链接（省空间）',
    zoteroImportCollections: '导入集合树',
    zoteroImportAnnotations: '导入高亮批注',
    zoteroExtractText: '同时生成全文文本（需要 pdftotext）',
    zoteroStart: '开始迁移',
    zoteroBack: '上一步',
    zoteroNext: '下一步',
    zoteroCancel: '取消',
    zoteroProgress: '正在迁移…',
    zoteroDone: '迁移完成',
    zoteroImported: '已导入',
    zoteroSkipped: '已跳过',
    zoteroFailed: '失败',
    zoteroFinishedHint: '文献清单、集合树与标签已刷新',
    zoteroClose: '完成',
    zoteroRunning: '已有迁移任务正在运行，请等它结束',
    zoteroError: '迁移失败',
    zoteroNotSupported: '当前 Host 不支持 Zotero 迁移，请重启 DSH 后再试',
    zoteroTotalSuffix: ' 篇',
    zoteroNoCollections: '这个库没有集合，将按全库迁移',
    colYear: '年份', colFirstAuthor: '第一作者', colTitle: '标题', colJournal: '期刊', colType: '类型',
    colTopic: '主题', colRegion: '地区', colMethod: '方法', colDataType: '数据',
    colReliability: '可靠性', colInterpretation: '口径', colDepth: '深度', colSummary: '结论', colRelated: '关联', colRead: '已读',
  },
  en: {
    library: 'Papers', workspace: 'Library', reader: 'Reader', today: 'Today’s paper', shuffle: 'Shuffle',
    search: 'Search title / author / tag…', noPapers: 'No papers found', read: 'Read', unread: 'Unread',
    markRead: 'Mark read', unmarkRead: 'Mark unread', guide: 'Guide card', guideRegenerate: 'Regenerate',
    guideRelated: 'Related in KB', guideWhat: 'What', guideMethod: 'Method', guideFindings: 'Findings',
    guideLimits: 'Limits', guideEmpty: 'Generate a guide for an AI read of the first pages.',
    guideGenerate: 'Generate guide', generating: 'Generating…', translate: 'Translate', explain: 'Explain',
    askAi: 'Ask AI', copy: 'Copy', writeback: 'Write back', pin: 'Pin translation', translations: 'Translations',
    noTranslations: 'No pinned translations', pureImage: 'Image only', textLayer: 'Text layer',
    prevPage: 'Prev', nextPage: 'Next',
    noTextLayer: 'No word-level text layer (source missing); use image-only mode or ask AI.',
    writebackTitle: 'Write back', writebackNote: 'Your note (page citation added automatically)',
    writebackSubmit: 'Append to note', writebackConflict: 'Note changed elsewhere; refresh before writing.',
    writebackVerify: 'Contains digits: verify against the 150 dpi page before adding to the checklist.',
    noteAction: 'Note',
    hlToggle: 'Annotations', hlDrawer: 'Highlight & notes', hlColor: 'Highlight colour',
    hlYellow: 'Yellow', hlRed: 'Red', hlGreen: 'Green', hlBlue: 'Blue', hlPurple: 'Purple',
    hlAdded: 'Highlighted', hlRemoved: 'Annotation removed', hlUpdated: 'Updated',
    hlComment: 'Add a comment', hlCommentPlaceholder: 'Why this matters (optional)',
    hlEmptyTitle: 'No annotations yet', hlEmptyHint: 'Select a phrase → pick a colour.',
    hlCount: 'annotations', hlCopyCitation: 'Copy citation', hlCitation: 'Citation copied',
    hlExportAll: 'Copy all annotations', hlExported: 'Annotations copied',
    star: 'Mark as core reference', unstar: 'Unmark core reference', filterStarred: 'Core', starToast: 'Marked as core reference', unstarToast: 'Removed from core references',
    thumbsTitle: 'Page thumbnails', focusMode: 'Focus mode', focusExit: 'Exit focus mode', relatedTitle: 'Related papers',
    relatedRefs: 'Referenced by this', relatedCited: 'Citing this', relatedSynth: 'Synthesis affected', relatedEmpty: 'No linked papers in the library yet',
    exportMd: 'Export Markdown', exportMdDone: 'Markdown file exported', hlExportMd: 'Export as Markdown file',
    rvFilterAll: 'All', rvFilterAnnots: 'Highlights', rvFilterNotes: 'Notes',
    hlDelete: 'Delete annotation', hlSaveComment: 'Save',
 noteTitle: 'New note',
    notePlaceholder: 'In your own words: what this passage says, and why it matters to you',
    noteTags: 'Tags (comma separated, optional)',
    noteHint: 'Saved to your local note list — find it later under Review → Notes.',
    noteWriteback: 'Append to library note', noteSave: 'Save note', noteToast: 'Noted',
    noteDeleted: 'Deleted', notesForPaper: 'Notes on this paper',
    aiUnavailable: 'AI unavailable: configure a default model in DSH settings.', loadError: 'Load failed',
    sourceMissing: 'No PDF', page: 'p.', of: '/', open: 'Open', close: 'Close',
    retry: 'Retry', loading: 'Loading…', guideTitle: 'AI guide', todayPick: 'Today’s pick',
    guideEntryHint: 'Lectero · read, find that page, keep notes',
    copied: 'Copied', askSent: 'Sent to chat', addTranslation: 'Pin to translations',

    totalPrefix: '', totalSuffix: ' papers', filterAll: 'All', filterUnread: 'Unread',
    filterPdf: 'With PDF', clearSearch: 'Clear search', openReader: 'Open',
    zoomIn: 'Zoom in', zoomOut: 'Zoom out', zoomFit: 'Fit width', zoomFitPage: 'Fit page', pageJump: 'Go to page',
    pdfDark: 'Night reading', pdfLight: 'Day reading', rotatePage: 'Rotate',
    markHighlight: 'Highlight', markUnderline: 'Underline', markStrikeout: 'Strikeout', filterThisPage: 'This page',
    pdfFallback: 'PDF engine unavailable; switched to page images', pdfOpening: 'Opening PDF…', pdfDarkName: 'Dark PDF',
    scrollOn: 'Continuous scroll', scrollOff: 'Single page',
    toc: 'Contents', tocEmptyTitle: 'No outline found', tocEmptyHint: 'This layout has no usable headings — read by page number', tocFilter: 'Filter outline…', tocFilterEmpty: 'No matching headings',
    moreActions: 'More actions', bookmarks: 'Bookmarks', bookmarkAdd: 'Bookmark this page', bookmarkPlaceholder: 'Bookmark label (optional)', bookmarkEmpty: 'No bookmarks yet. Name one, or press + to remember this page.', bookmarkSaved: 'Saved', bookmarkRecent: 'Recent locations', bookmarkRecentAt: 'Came from', bookmarkDelete: 'Delete bookmark', bookmarkAdded: 'Bookmark added', bookmarkDeleted: 'Bookmark removed',
    findInPage: 'Find in page', findPlaceholder: 'Find in this paper…', findNone: 'No match on this page', findCount: ' matches',
    findScopePage: 'Page', findScopePaper: 'Whole paper', findInPaper: 'Find in whole paper', findWholePlaceholder: 'Find in the whole paper…',
    findPages: 'Found on ', findPagesUnit: ' pages', findScanning: 'Scanning ', findScanningUnit: ' pages', findPaperNone: 'No match in this paper', findNoText: 'This paper has no searchable text', findGoPage: 'Go to page ',
    resumed: 'Resumed at page ', resumedEnd: '',
    selectedN: '', selectedUnit: ' chars selected', moreHint: 'More results — narrow with search.',
    showMore: 'Show more', shownOf: 'Showing ',
    emptyTitle: 'Nothing here yet', emptyHint: 'Ask me in the chat to pick a paper, or search a title.',
    drawerEmpty: 'Translate a selection and hit Pin to keep it here.', closeDrawer: 'Collapse',
    guideNoAi: 'No default model configured; cannot generate a guide.', guideCached: 'cached',
    pageOfTotal: '', pages: ' pages', openPdf: 'PDF', copiedToast: 'Copied to clipboard',
    pinToast: 'Pinned to translations', writebackToast: 'Appended to note', readToast: 'Marked as read',
    unreadToast: 'Marked as unread', loadingPapers: 'Scanning the knowledge base…', chars: ' chars',
    figureUnit: ' figs', pageUnit: ' pages', authorMore: ' et al.',
    filterReading: 'Reading', readingAt: 'p', readingOf: ' / ', resumedHint: 'Continue where you left off',
    navCategory: 'Categories', navExpand: 'Show categories', navCollapse: 'Hide categories', navTree: 'Library folders',
    navAll: 'All papers', navReading: 'Reading', navUnread: 'Unread', navStarred: 'Core references', navUncategorized: 'Unfiled',
    navFolders: 'Library folders', navCollections: 'My collections', navTags: 'Top tags', navNoTags: 'No tags yet',
    navCollectionsEmpty: 'No collections yet', navNoFolderMatch: 'No notes in this folder', navNoCollectionMatch: 'This collection is empty',
    crumbTags: 'Tags', papersUnit: ' papers',
    collectionNew: 'New collection', collectionNamePlaceholder: 'Collection name', collectionRename: 'Rename collection', collectionDelete: 'Delete collection',
    collectionCreated: 'Collection created', collectionRenamed: 'Collection renamed', collectionDeleted: 'Collection deleted',
    collectionDeleteConfirm: 'Delete?', collectionHint: 'Group papers by project or section; one paper can be in many collections.',
    assignTitle: 'Collections', assignHint: 'Check the collections to add this paper to', assignedToast: 'Collections updated',
    rowCollect: 'Add to collection', rowPreview: 'Show abstract', rowCollapse: 'Hide abstract', noSummary: 'No abstract for this paper',
    rowCollections: 'In collections', noCollection: 'Unfiled',
    sortLabel: 'Sort', sortYearDesc: 'Year new→old', sortYearAsc: 'Year old→new', sortRecent: 'Recently read', sortTitle: 'Title A–Z', sortAuthor: 'First author',
    groupLabel: 'Group', groupYear: 'By year', groupDir: 'By folder', groupNone: 'No grouping', groupNoneDir: 'No folder',
    tagFilterClear: 'Clear tag filter', tagFilterActive: 'Tags',
    uncategorizedHint: 'Papers not filed into any collection', folderRootHint: 'Built automatically from each note path',
    absTitle: 'Abstract & metadata', noPdfHint: 'Only metadata and abstract are available for this paper — no PDF pages. Ask AI or read the note instead.',
    noMatchHint: 'Try another keyword, or clear the search to see everything.',

    rvSearch: 'Search', rvMatrix: 'Matrix', rvNotes: 'Highlights & notes',
    rvSearchPlaceholder: 'Full-text search, e.g. cycle skipping',
    rvSearchGo: 'Search', rvIndexing: 'Building the full-text index (about 2 s)…',
    rvSearchHintTitle: 'Find which page says it', rvSearchHint: 'Press Enter to search every page of every paper; click a hit to jump there.',
    rvHitTotal: '', rvHitShown: ' pages, showing ',
    rvPick: 'Add', rvPicked: 'Added', rvPickedN: 'Selected ',
    rvExportAll: 'Export every paper', rvExportPicked: 'Export only the selected papers',
    rvColumns: 'Columns', rvPresetCore: 'Core', rvPresetMethod: 'By method', rvPresetClaim: 'By claim', rvPresetAll: 'All fields',
    rvCopied: 'Copied:', rvCopyFail: 'Copy failed — select manually',
    rvMore: 'Show more', rvLoading: 'Loading…',
    rvMore: 'Show more', rvLoading: 'Loading…',
    rvMore: 'Show more', rvLoading: 'Loading…',
    rvMore: 'Show more', rvLoading: 'Loading…',
    rvMore: 'Show more', rvLoading: 'Loading…',
    rvMore: 'Show more', rvLoading: 'Loading…',
    rvMore: 'Show more', rvLoading: 'Loading…',
    rvMore: 'Show more', rvLoading: 'Loading…',
    rvMore: 'Show more', rvLoading: 'Loading…',
    rvMore: 'Show more', rvLoading: 'Loading…',
    rvMore: 'Show more', rvLoading: 'Loading…',
    ntSearchPlaceholder: 'Search highlights, quotes, notes or tags',
    ntTotal: '', ntTotalSuffix: ' items', ntEmptyTitle: 'No highlights or notes yet',
    ntEmptyHint: 'Select a passage in the reader: pick a colour to highlight it, or hit “Note” to add your own words. Page and quote are captured for you.',
    ntJumpHint: 'Click the page number to jump back',
    save: 'Save', edit: 'Edit', delete: 'Delete',
    // --- Zotero migration ---
    zoteroImport: 'Import from Zotero',
    zoteroTitle: 'Migrate from local Zotero',
    zoteroStep1: 'Scan & preview',
    zoteroStep2: 'Options',
    zoteroStep3: 'Importing',
    zoteroPath: 'Zotero data directory',
    zoteroPathHint: 'Auto-detects ~/Zotero by default; edit the path and rescan if needed',
    zoteroScan: 'Rescan',
    zoteroScanning: 'Scanning…',
    zoteroNotFound: 'zotero.sqlite not found; enter the correct Zotero data directory',
    zoteroStatsPapers: 'Papers',
    zoteroStatsPdf: 'With PDF',
    zoteroStatsCollections: 'Collections',
    zoteroStatsAnnotations: 'Highlights',
    zoteroStatsNotes: 'Notes',
    zoteroCollectionsTitle: 'Pick collections to migrate (none = whole library)',
    zoteroSelectAll: 'All',
    zoteroClearAll: 'None',
    zoteroPdfMode: 'PDF handling',
    zoteroPdfCopy: 'Copy into the library',
    zoteroPdfSymlink: 'Create symlinks (saves space)',
    zoteroImportCollections: 'Import collections',
    zoteroImportAnnotations: 'Import highlights',
    zoteroExtractText: 'Also extract full text (needs pdftotext)',
    zoteroStart: 'Start import',
    zoteroBack: 'Back',
    zoteroNext: 'Next',
    zoteroCancel: 'Cancel',
    zoteroProgress: 'Importing…',
    zoteroDone: 'Import complete',
    zoteroImported: 'Imported',
    zoteroSkipped: 'Skipped',
    zoteroFailed: 'Failed',
    zoteroFinishedHint: 'The paper list, collection tree and tags have been refreshed',
    zoteroClose: 'Done',
    zoteroRunning: 'Another import is already running; wait for it to finish',
    zoteroError: 'Import failed',
    zoteroNotSupported: 'This Host does not support Zotero migration; restart DSH and retry',
    zoteroTotalSuffix: ' papers',
    zoteroNoCollections: 'This library has no collections; the whole library will be migrated',
    colYear: 'Year', colFirstAuthor: 'First author', colTitle: 'Title', colJournal: 'Journal', colType: 'Type',
    colTopic: 'Topic', colRegion: 'Region', colMethod: 'Method', colDataType: 'Data',
    colReliability: 'Reliability', colInterpretation: 'Stance', colDepth: 'Depth', colSummary: 'Claim', colRelated: 'Links', colRead: 'Read',
  },
};

const CSS_CHUNKS = [`
[data-plugin="${NS}"] { all: unset; }

.kbr-root {
  --kbr-fg: var(--dsw-alias-label-primary, #1b1b1c);
  --kbr-fg2: var(--dsw-alias-label-secondary, #61666b);
  --kbr-fg3: var(--dsw-alias-label-tertiary, #8b9096);
  --kbr-line: var(--dsw-alias-border-l3, rgba(0,0,0,.12));
  --kbr-line-soft: var(--dsw-alias-border-l2, rgba(0,0,0,.08));
  --kbr-hover: var(--dsw-alias-interactive-bg-hover, rgba(38,49,72,.06));
  --kbr-active: var(--dsw-alias-interactive-bg-active, rgba(38,49,72,.1));
  --kbr-accent: var(--dsw-alias-button-info-fill, #4176e6);
  --kbr-accent-weak: var(--dsw-alias-interactive-bg-hover-accent, rgba(65,118,230,.12));
  --kbr-surface: var(--dsw-alias-bg-layer-1, #fff);
  --kbr-raised: var(--dsw-alias-bg-layer-2, #fff);
  --kbr-sunken: var(--dsw-alias-bg-document-preview, #eff1f4);
  --kbr-warn: var(--dsw-alias-state-warn-primary, #b26a00);
  --kbr-danger: var(--dsw-alias-state-error-primary, #c33);
  --kbr-ok: var(--dsw-alias-state-success-primary, #1a7f4b);
  --kbr-star: var(--dsw-alias-state-warn-primary, #d97706);
  --kbr-accent-fg: #fff;
  --kbr-selected-bg: color-mix(in srgb, var(--kbr-accent) 11%, transparent);
  --kbr-primary-weak: color-mix(in srgb, var(--kbr-accent) 12%, transparent);
  --kbr-primary-fg: color-mix(in srgb, var(--kbr-accent) 55%, var(--kbr-fg));
  --kbr-selected-line: color-mix(in srgb, var(--kbr-accent) 46%, transparent);
  --kbr-divider: color-mix(in srgb, var(--kbr-line) 58%, transparent);
  --kbr-r: var(--dsw-radius-md, 8px);
  --kbr-r-sm: var(--dsw-radius-sm, 6px);
  --kbr-r-lg: var(--dsw-radius-lg, 12px);
  --kbr-shadow: var(--dsw-elevation-panel, 0 8px 28px rgba(0,0,0,.14));
  /* 统一字号层级：11 / 12 / 13 / 14 / 16，全界面硬下限 11px。
     xs=徽标计数角标，sm=元信息/标签/表格，base=导航/控件/输入，md=正文，lg=主标题。 */
  --kbr-fs-xs: 11px;
  --kbr-fs-sm: 12px;
  --kbr-fs-base: 13px;
  --kbr-fs-md: 14px;
  --kbr-fs-lg: 16px;

  display: flex; flex-direction: column; height: 100%; min-height: 0;
  background: var(--kbr-surface); color: var(--kbr-fg);
  font-family: var(--dsw-font-family, system-ui, -apple-system, "Segoe UI", sans-serif);
  font-size: var(--kbr-fs-base); line-height: 1.55;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}
.kbr-root *, .kbr-root *::before, .kbr-root *::after { box-sizing: border-box; }
.kbr-root ::selection { background: var(--dsw-alias-bg-document-selection, rgba(65,118,230,.28)); }

/* ---------- primitives ---------- */
.kbr-ico { flex: 0 0 auto; display: block; }
.kbr-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  height: 30px; padding: 0 10px; border: 1px solid var(--kbr-line);
  border-radius: var(--kbr-r-sm); background: var(--kbr-surface); color: var(--kbr-fg);
  font: inherit; font-size: var(--kbr-fs-base); cursor: pointer; white-space: nowrap;
  transition: background .12s ease, border-color .12s ease, color .12s ease;
}
.kbr-btn:hover:not(:disabled) { background: var(--kbr-hover); }
.kbr-btn:active:not(:disabled) { background: var(--kbr-active); }
.kbr-btn:disabled { opacity: .45; cursor: default; }
.kbr-btn:focus-visible { outline: 2px solid var(--kbr-accent); outline-offset: 1px; }
.kbr-btn.primary {
  background: var(--kbr-accent); border-color: transparent; color: #fff; font-weight: 600;
}
.kbr-btn.primary:hover:not(:disabled) { filter: brightness(1.06); background: var(--kbr-accent); }
.kbr-btn.ghost { border-color: transparent; background: transparent; }
.kbr-btn.ghost:hover:not(:disabled) { background: var(--kbr-hover); }
.kbr-btn.sm { height: 26px; padding: 0 8px; font-size: var(--kbr-fs-sm); }

.kbr-iconbtn {
  display: inline-flex; align-items: center; justify-content: center;
  width: 28px; height: 28px; padding: 0; border: 0; border-radius: var(--kbr-r-sm);
  background: transparent; color: var(--kbr-fg2); cursor: pointer;
  transition: background .12s ease, color .12s ease;
}
.kbr-iconbtn:hover:not(:disabled) { background: var(--kbr-hover); color: var(--kbr-fg); }
.kbr-iconbtn:disabled { opacity: .38; cursor: default; }
.kbr-iconbtn:focus-visible { outline: 2px solid var(--kbr-accent); outline-offset: 1px; }
.kbr-iconbtn.on { color: var(--kbr-accent); background: var(--kbr-accent-weak); }

.kbr-input {
  flex: 1; min-width: 0; height: 32px; padding: 0 10px;
  border: 1px solid var(--kbr-line); border-radius: var(--kbr-r-sm);
  background: transparent; color: inherit; font: inherit; font-size: var(--kbr-fs-base);
  transition: border-color .12s ease, background .12s ease;
}
.kbr-input::placeholder { color: var(--kbr-fg3); }
.kbr-input:focus { outline: none; border-color: var(--kbr-accent); background: var(--kbr-surface); }

/* ---------- library ---------- */
.kbr-lib-head {
  flex: 0 0 auto; padding: 9px 10px 8px; display: flex; flex-direction: column; gap: 7px;
  border-bottom: 1px solid var(--kbr-line-soft);
}
.kbr-search { position: relative; display: flex; align-items: center; }
.kbr-search .kbr-ico { position: absolute; left: 8px; color: var(--kbr-fg3); pointer-events: none; }
.kbr-search .kbr-input { padding-left: 27px; padding-right: 26px; }
.kbr-search .kbr-iconbtn { position: absolute; right: 2px; width: 24px; height: 24px; }

// 五个筛选片（全部/在读/未读/PDF/核心）在 340px 侧栏里要放得下：允许换行，别把最后一个挤出视野。
.kbr-filters { display: flex; gap: 2px; flex-wrap: wrap; }
.kbr-filter {
  display: inline-flex; align-items: center; gap: 4px;
  height: 24px; padding: 0 8px; border: 0; border-radius: 999px;
  background: transparent; color: var(--kbr-fg2); font: inherit; font-size: var(--kbr-fs-sm);
  cursor: pointer; transition: background .12s ease, color .12s ease;
}
.kbr-filter:hover { background: var(--kbr-hover); color: var(--kbr-fg); }
.kbr-filter.on { background: var(--kbr-accent-weak); color: var(--kbr-accent); font-weight: 650; }
.kbr-filter:focus-visible { outline: 2px solid var(--kbr-accent); outline-offset: 1px; }
.kbr-filter-n { font-size: var(--kbr-fs-xs); font-variant-numeric: tabular-nums; opacity: .72; }

/* 今日推荐：整块可点，不用按钮行，省 30px；只在首页出现一次。 */
.kbr-today {
  flex: 0 0 auto; position: relative; margin: 9px 10px 3px; padding: 9px 10px 10px;
  border-radius: var(--kbr-r); border: 1px solid color-mix(in srgb, var(--kbr-accent) 26%, var(--kbr-line));
  background: linear-gradient(170deg, var(--kbr-accent-weak), transparent 70%), var(--kbr-raised);
  display: flex; flex-direction: column; gap: 4px; cursor: pointer;
  transition: border-color .12s ease, background .12s ease;
}
.kbr-today:hover { border-color: color-mix(in srgb, var(--kbr-accent) 46%, var(--kbr-line)); }
.kbr-today:focus-visible { outline: 2px solid var(--kbr-accent); outline-offset: 1px; }
.kbr-today-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.kbr-today-kicker {
  display: inline-flex; align-items: center; gap: 4px; min-width: 0;
  color: var(--kbr-accent); font-size: var(--kbr-fs-xs); font-weight: 700; letter-spacing: .04em;
  white-space: nowrap;
}
.kbr-today-title {
  font-size: var(--kbr-fs-md); font-weight: 650; line-height: 1.45; color: var(--kbr-fg);
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
  word-break: break-word;
}
.kbr-today-meta {
  display: block; font-size: var(--kbr-fs-sm); color: var(--kbr-fg3);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  padding-right: 18px;
}
/* 整卡可点，但没有可视入口：悬停时右下角浮出一个箭头，给「点得进去」的信号。 */
.kbr-today-go {
  position: absolute; right: 10px; bottom: 10px; display: inline-flex;
  color: var(--kbr-accent); opacity: 0; transform: translateX(-3px);
  transition: opacity .14s ease, transform .14s ease;
}
.kbr-today:hover .kbr-today-go, .kbr-today:focus-visible .kbr-today-go {
  opacity: 1; transform: none;
}

.kbr-scroll { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; }
.kbr-scroll::-webkit-scrollbar { width: 8px; }
.kbr-scroll::-webkit-scrollbar-thumb {
  background: var(--dsw-alias-scrollbar-bg-l1, rgba(0,0,0,.16)); border-radius: 999px;
  border: 2px solid transparent; background-clip: content-box;
}
.kbr-scroll::-webkit-scrollbar-thumb:hover { background: var(--dsw-alias-scrollbar-hover-l1, rgba(0,0,0,.28)); background-clip: content-box; }
.kbr-scroll::-webkit-scrollbar-track { background: transparent; }

.kbr-group {
  position: sticky; top: 0; z-index: 2; display: flex; align-items: center; gap: 6px;
  padding: 7px 10px 5px; background: var(--kbr-surface);
  font-size: var(--kbr-fs-xs); font-weight: 700; letter-spacing: .06em; color: var(--kbr-fg3);
  font-variant-numeric: tabular-nums;
}
.kbr-group::after {
  content: ""; flex: 1; height: 1px; background: var(--kbr-line-soft);
}
.kbr-group-n { font-size: var(--kbr-fs-xs); font-weight: 500; opacity: .6; order: 3; }
.kbr-group-wrap:first-child .kbr-group { padding-top: 4px; }

.kbr-row {
  display: flex; gap: 6px; align-items: flex-start;
  padding: 8px 6px 8px 10px; border-bottom: 1px solid var(--kbr-line-soft);
  cursor: pointer; position: relative; transition: background .1s ease;
}
.kbr-row:hover { background: var(--kbr-hover); }
.kbr-row:focus-visible { outline: 2px solid var(--kbr-accent); outline-offset: -2px; }
.kbr-row-gutter {
  flex: 0 0 auto; width: 3px; align-self: stretch; border-radius: 999px;
  background: transparent; margin-top: 1px; margin-bottom: 1px;
}
.kbr-row.unread .kbr-row-gutter { background: var(--kbr-accent); }
.kbr-row-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.kbr-row-title {
  font-size: var(--kbr-fs-md); font-weight: 550; line-height: 1.45; color: var(--kbr-fg);
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
  word-break: break-word;
}
.kbr-row.done .kbr-row-title { color: var(--kbr-fg2); font-weight: 450; }
.kbr-row-meta {
  display: flex; align-items: baseline; gap: 5px; min-width: 0;
  font-size: var(--kbr-fs-sm); color: var(--kbr-fg3); line-height: 1.5; white-space: nowrap;
}
.kbr-row-meta-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.kbr-meta-dim { opacity: .75; flex: 0 0 auto; }
.kbr-row-tags { display: flex; flex-wrap: wrap; gap: 3px; margin-top: 2px; }
.kbr-tag {
  font-size: var(--kbr-fs-xs); padding: 0 5px; line-height: 1.6; border-radius: 4px;
  background: var(--kbr-hover); color: var(--kbr-fg2); white-space: nowrap;
}
/* 已读开关：圆形小图标按钮，平时淡出，行悬停才显形，避免每行一块灰色方块。 */
/* 星标按钮：与「已读」勾并排，但形状要一眼分得开（星 vs 勾）。 */
.kbr-starbtn {
  flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center;
  width: 22px; height: 22px; padding: 0; border: 0; border-radius: 5px;
  background: transparent; color: var(--kbr-fg3); cursor: pointer;
}
.kbr-starbtn:hover { background: var(--kbr-hover); color: var(--kbr-fg); }
.kbr-starbtn.on { color: var(--kbr-star); }
.kbr-starbtn.on .kbr-ico { fill: currentColor; stroke: currentColor; }
.kbr-starbtn:not(.on) .kbr-ico { fill: none; }
/* 没星标时也淡出（和已读勾一致），但一旦标上就常驻——标了核心参考就该一眼看见。 */
.kbr-starbtn { opacity: 0; transition: opacity .12s ease, background .12s ease, color .12s ease; }
.kbr-row:hover .kbr-starbtn, .kbr-row:focus-within .kbr-starbtn { opacity: 1; }
.kbr-starbtn.on { opacity: 1; }
/* 标了核心的行：左边条换成琥珀色，扫清单时一眼挑出那几篇。 */
.kbr-row.starred .kbr-row-gutter { background: var(--kbr-star); }

.kbr-readbtn {
  flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center;
  width: 22px; height: 22px; margin-top: 1px; padding: 0;
  border: 0; border-radius: 999px; background: transparent; color: var(--kbr-fg3);
  cursor: pointer; opacity: 0; transition: opacity .12s ease, background .12s ease, color .12s ease;
}
.kbr-row:hover .kbr-readbtn, .kbr-row:focus-within .kbr-readbtn { opacity: 1; }
.kbr-readbtn:hover { background: var(--kbr-hover); color: var(--kbr-fg); }
.kbr-readbtn.done { opacity: .5; color: var(--kbr-ok); }
.kbr-row:hover .kbr-readbtn.done { opacity: 1; }
.kbr-readbtn:focus-visible { opacity: 1; outline: 2px solid var(--kbr-accent); outline-offset: 1px; }
.kbr-badge-pdf {
  flex: 0 0 auto; font-size: var(--kbr-fs-xs); line-height: 1.6; color: var(--kbr-ok); font-weight: 700;
  letter-spacing: .02em; opacity: .95;
}
/* 阅读进度：正在读的那几篇给个轻量标签，一眼能看出还剩多少。 */
.kbr-badge-read {
  flex: 0 0 auto; font-size: var(--kbr-fs-xs); line-height: 1.6; font-weight: 600;
  font-variant-numeric: tabular-nums; color: var(--kbr-accent);
  padding: 0 5px; border-radius: 4px;
  background: color-mix(in srgb, var(--kbr-accent) 12%, transparent);
}
.kbr-row.reading .kbr-row-gutter { background: var(--kbr-accent); opacity: .55; }

/* 分页条贴在滚动区底部：不用先滚过 100 多行才够得着「显示更多」。 */
.kbr-more {
  position: sticky; bottom: 0; z-index: 2;
  display: flex; align-items: center; justify-content: center; gap: 8px;
  padding: 8px 10px calc(8px + env(safe-area-inset-bottom, 0px));
  font-size: var(--kbr-fs-sm); color: var(--kbr-fg3);
  background: color-mix(in srgb, var(--kbr-surface) 92%, transparent);
  backdrop-filter: blur(6px); border-top: 1px solid var(--kbr-line-soft);
}
.kbr-more .kbr-btn { justify-content: center; }

/* ---------- empty / skeleton ---------- */
.kbr-empty {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 8px; padding: 44px 24px; text-align: center; color: var(--kbr-fg3);
}
.kbr-empty .kbr-ico { opacity: .5; }
.kbr-empty-t { font-size: var(--kbr-fs-base); font-weight: 600; color: var(--kbr-fg2); }
.kbr-empty-h { font-size: var(--kbr-fs-sm); max-width: 260px; line-height: 1.6; }
.kbr-skel { display: flex; flex-direction: column; gap: 2px; padding: 4px 0; }
.kbr-skel-row { display: flex; gap: 9px; padding: 10px 12px; }
.kbr-skel-bar { border-radius: 4px; background: var(--dsw-alias-bg-skeleton, rgba(0,0,0,.05)); animation: kbr-pulse 1.4s ease-in-out infinite; }
.kbr-skel-inner { flex: 1; display: flex; flex-direction: column; gap: 6px; }
@keyframes kbr-pulse { 0%,100% { opacity: 1; } 50% { opacity: .45; } }

/* ---------- reader ---------- */
.kbr-reader { background: var(--kbr-sunken); position: relative; }
.kbr-toolbar {
  display: flex; align-items: center; gap: 6px; padding: 6px 10px; flex: 0 0 auto;
  background: var(--kbr-surface); border-bottom: 1px solid var(--kbr-line);
  /* 工具条上的键随功能增加只增不减，340px 侧栏放不下时换行而不是把右边的键推出视野。
     用 flex-wrap 而不是媒体查询：侧栏宽度不等于视口宽度，媒体查询量不到。 */
  flex-wrap: wrap; row-gap: 4px;
}
.kbr-tool { display: flex; align-items: center; gap: 2px; }
.kbr-tool.grow { flex: 1; justify-content: center; }
/* 页码组：输入框与总数合成一个整体，比「[1] / 2」两个孤立元素更像控件。 */
.kbr-pagegroup {
  display: inline-flex; align-items: center; gap: 1px;
  height: 26px; padding: 0 8px 0 2px; border-radius: 6px;
  background: var(--kbr-hover); transition: background .12s ease;
}
.kbr-pagegroup:hover { background: var(--kbr-active); }
.kbr-pageinput {
  width: 24px; height: 22px; text-align: center; padding: 0; border: 0; border-radius: 4px;
  background: transparent; color: var(--kbr-fg); font: inherit; font-size: var(--kbr-fs-base);
  font-variant-numeric: tabular-nums; font-weight: 600;
}
.kbr-pageinput:focus {
  outline: none; background: var(--kbr-surface); box-shadow: 0 0 0 1px var(--kbr-accent);
}
.kbr-pageinput::-webkit-outer-spin-button, .kbr-pageinput::-webkit-inner-spin-button {
  -webkit-appearance: none; margin: 0;
}
.kbr-pagetotal {
  font-size: var(--kbr-fs-sm); color: var(--kbr-fg3); font-variant-numeric: tabular-nums;
  white-space: nowrap; letter-spacing: .01em;
}
.kbr-zoomlabel { min-width: 38px; text-align: center; font-size: var(--kbr-fs-sm); color: var(--kbr-fg2); font-variant-numeric: tabular-nums; }

.kbr-stage {
  flex: 1; min-height: 0; overflow: auto; padding: 14px 10px 22px;
  display: block; position: relative;
}
.kbr-stage::-webkit-scrollbar { width: 9px; height: 9px; }
.kbr-stage::-webkit-scrollbar-thumb {
  background: var(--dsw-alias-scrollbar-bg-l2, rgba(0,0,0,.2)); border-radius: 999px;
  border: 2px solid transparent; background-clip: content-box;
}
/* 抽屉头右侧的「复制全部」：小图标，不抢标题。 */
/* 摘录栏的过滤条：三个 chip + 五个颜色点，一行放得下 400px。 */
.kbr-rv-filters { display: flex; align-items: center; gap: 4px; padding: 0 2px 4px; flex-wrap: wrap; }
.kbr-rv-chip {
  border: 1px solid var(--kbr-line); background: transparent; color: var(--kbr-fg2);
  font: inherit; font-size: var(--kbr-fs-xs); line-height: 1; padding: 4px 8px;
  border-radius: 999px; cursor: pointer; white-space: nowrap;
}
.kbr-rv-chip:hover { background: var(--kbr-hover); color: var(--kbr-fg); }
.kbr-rv-chip.on { background: var(--kbr-accent-weak, rgba(59,130,246,.16)); border-color: transparent; color: var(--kbr-fg); font-weight: 600; }
.kbr-rv-colors { margin-left: 4px; }
.kbr-rv-colors .kbr-swatch { width: 15px; height: 15px; }
.kbr-rv-annotrow { border-left: 3px solid var(--kbr-line); }
.kbr-rv-annotrow[data-color="yellow"] { border-left-color: rgba(250, 204, 21, .95); }
.kbr-rv-annotrow[data-color="red"] { border-left-color: rgba(248, 113, 113, .95); }
.kbr-rv-annotrow[data-color="green"] { border-left-color: rgba(74, 222, 128, .95); }
.kbr-rv-annotrow[data-color="blue"] { border-left-color: rgba(96, 165, 250, .95); }
.kbr-rv-annotrow[data-color="purple"] { border-left-color: rgba(192, 132, 252, .95); }

.kbr-annot-export {
  display: inline-flex; align-items: center; justify-content: center;
  width: 20px; height: 20px; margin-right: 2px; border-radius: var(--kbr-r-sm);
  color: var(--kbr-fg3); cursor: pointer;
}
.kbr-annot-export:hover { background: var(--kbr-hover); color: var(--kbr-fg); }

/* 目录浮层：压在页面上而不是挤走页面——400px 的侧栏里没有多余的一列。 */
.kbr-toc {
  position: absolute; z-index: 50; left: 8px; right: 8px; top: 8px;
  max-height: 72%; display: flex; flex-direction: column;
  background: var(--kbr-raised); border: 1px solid var(--kbr-line);
  border-radius: var(--kbr-r-md); box-shadow: var(--kbr-shadow);
  overflow: hidden;
}
.kbr-toc-head {
  display: flex; align-items: center; gap: 6px; padding: 7px 8px 6px 10px;
  border-bottom: 1px solid var(--kbr-line);
}
.kbr-toc-title { font-size: var(--kbr-fs-base); font-weight: 600; }
.kbr-toc-count {
  font-size: var(--kbr-fs-xs); color: var(--kbr-fg3); font-variant-numeric: tabular-nums;
  margin-left: auto; margin-right: 2px;
}
.kbr-toc-body { overflow: auto; padding: 4px 4px 8px; }
.kbr-toc-filterwrap {
  display: flex; align-items: center; gap: 5px; margin: 6px 8px 2px; padding: 0 7px;
  height: 30px; border: 1px solid var(--kbr-line); border-radius: var(--kbr-r-sm);
  background: var(--kbr-bg); color: var(--kbr-fg3);
}
.kbr-toc-filter { flex: 1; min-width: 0; height: 28px; border: 0; outline: 0; background: transparent; color: var(--kbr-fg); font: inherit; font-size: var(--kbr-fs-base); }
.kbr-toc-row {
  display: flex; align-items: baseline; gap: 8px; width: 100%;
  padding: 5px 8px; border: 0; border-radius: var(--kbr-r-sm);
  background: transparent; color: var(--kbr-fg2); font: inherit;
  font-size: var(--kbr-fs-base); line-height: 1.5; text-align: left; cursor: pointer;
}
.kbr-toc-row:hover { background: var(--kbr-hover); color: var(--kbr-fg); }
.kbr-toc-row.on { background: var(--kbr-accent-weak, rgba(59,130,246,.14)); color: var(--kbr-fg); font-weight: 600; }
.kbr-toc-row[data-level="2"] { padding-left: 18px; font-size: var(--kbr-fs-base); }
.kbr-toc-row[data-level="3"] { padding-left: 30px; font-size: var(--kbr-fs-base); color: var(--kbr-fg3); }
.kbr-toc-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kbr-toc-page { font-size: var(--kbr-fs-xs); color: var(--kbr-fg3); font-variant-numeric: tabular-nums; flex: 0 0 auto; }

/* 连续滚动：页与页之间留一点缝，让人看得出这是「翻过去了」而不是排版错误。 */
/* 目录要压在页面上，就得和 stage 共用一个定位父级。 */
.kbr-readwrap { flex: 1; min-height: 0; display: flex; flex-direction: column; position: relative; }

.kbr-stage.scroll { padding: 14px 10px 40px; }
.kbr-spage {
  position: relative; margin: 0 auto 12px; background: #fff;
  box-shadow: 0 1px 3px rgba(0,0,0,.14), 0 6px 22px rgba(0,0,0,.10);
  outline: 1px solid rgba(0,0,0,.06); overflow: hidden;
}
.kbr-spage img { display: block; width: 100%; height: 100%; object-fit: contain; }
.kbr-spage-no {
  position: absolute; right: 6px; bottom: 5px; font-size: var(--kbr-fs-xs);
  color: rgba(0,0,0,.42); background: rgba(255,255,255,.82);
  padding: 0 4px; border-radius: 3px; pointer-events: none;
}

.kbr-page-box { margin: 0 auto; position: relative; }
.kbr-page-inner {
  position: relative; transform-origin: top left; background: #fff;
  box-shadow: 0 1px 3px rgba(0,0,0,.14), 0 6px 22px rgba(0,0,0,.10);
  outline: 1px solid rgba(0,0,0,.06);
}
.kbr-page-inner img { display: block; width: 100%; height: 100%; user-select: none; -webkit-user-drag: none; }
.kbr-words { position: absolute; inset: 0; }
.kbr-w {
  position: absolute; color: transparent; cursor: text; user-select: text; white-space: pre;
  font-family: "Times New Roman", "Songti SC", serif; overflow: visible;
}
/* 页内查找命中：所有命中淡黄，当前命中橙底，便于在一页里扫。 */
.kbr-w.hit { background: rgba(250, 204, 21, .28); }
.kbr-w.cur { background: rgba(249, 115, 22, .38); box-shadow: 0 0 0 1.5px rgba(249, 115, 22, .55); }

.kbr-w:hover { background: rgba(65,118,230,.18); border-radius: 1px; }
.kbr-mark { position: absolute; background: rgba(255,196,0,.34); border-radius: 2px; pointer-events: none; mix-blend-mode: multiply; }
/* ——— 标注（高亮）：页面上画、浮条上选色、底部列清单 ——— */
.kbr-hls { position: absolute; inset: 0; pointer-events: none; }
.kbr-hl {
  position: absolute; border-radius: 2px; mix-blend-mode: multiply;
  opacity: .55; pointer-events: none;
}
.kbr-hl[data-color="yellow"] { background: rgba(250, 204, 21, .62); }
.kbr-hl[data-color="red"] { background: rgba(248, 113, 113, .58); }
.kbr-hl[data-color="green"] { background: rgba(74, 222, 128, .58); }
.kbr-hl[data-color="blue"] { background: rgba(96, 165, 250, .58); }
.kbr-hl[data-color="purple"] { background: rgba(192, 132, 252, .58); }
.kbr-hl.clickable { pointer-events: auto; cursor: pointer; }
.kbr-hl.clickable:hover { opacity: .78; outline: 1px solid rgba(0,0,0,.18); }
.kbr-hl.on { opacity: .82; outline: 1.5px solid var(--kbr-accent, #3b82f6); }

/* 选区浮条上方那排颜色：选颜色本身就是「高亮」，不用再点一次确认。 */
.kbr-bubble-colors {
  position: fixed; z-index: 60; display: flex; align-items: center; gap: 4px;
  padding: 5px 7px; border-radius: 999px;
  background: var(--kbr-raised); border: 1px solid var(--kbr-line);
  box-shadow: var(--kbr-shadow);
}
.kbr-swatch {
  width: 18px; height: 18px; padding: 0; border: 1px solid var(--kbr-line);
  border-radius: 999px; background: var(--sw-fill, #eee); cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center;
  transition: transform .1s ease, box-shadow .1s ease;
}
.kbr-swatch:hover { transform: scale(1.16); box-shadow: 0 0 0 2px var(--sw-ink, #999); }
.kbr-swatch.on { box-shadow: 0 0 0 2px var(--sw-ink, #999); }
.kbr-swatch:disabled { opacity: .5; cursor: default; }
.kbr-swatch-dot { width: 6px; height: 6px; border-radius: 999px; background: var(--sw-ink, #999); opacity: .5; }
.kbr-swatches { display: flex; gap: 5px; }

/* 底部「标注与笔记」：一条一行，页码可点回原文。 */
.kbr-annot-drawer .kbr-drawer-body { gap: 6px; }
.kbr-annot {
  border-radius: var(--kbr-r-sm); background: var(--kbr-sunken);
  padding: 7px 9px; display: flex; flex-direction: column; gap: 5px;
  border-left: 3px solid var(--kbr-line);
}
.kbr-annot[data-color="yellow"] { border-left-color: rgba(250, 204, 21, .95); }
.kbr-annot[data-color="red"] { border-left-color: rgba(248, 113, 113, .95); }
.kbr-annot[data-color="green"] { border-left-color: rgba(74, 222, 128, .95); }
.kbr-annot[data-color="blue"] { border-left-color: rgba(96, 165, 250, .95); }
.kbr-annot[data-color="purple"] { border-left-color: rgba(192, 132, 252, .95); }
.kbr-annot-head { display: flex; align-items: center; gap: 6px; min-width: 0; }
.kbr-annot-swatch {
  width: 12px; height: 12px; border-radius: 3px; border: 1px solid currentColor;
  flex: 0 0 auto;
}
.kbr-annot-quote {
  font-size: var(--kbr-fs-sm); color: var(--kbr-fg2); overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; min-width: 0;
}
.kbr-annot-note { font-size: var(--kbr-fs-md); line-height: 1.6; white-space: pre-wrap; word-break: break-word; }
.kbr-annot-edit { display: flex; flex-direction: column; gap: 6px; }
.kbr-annot-edit textarea {
  width: 100%; min-height: 56px; resize: vertical; padding: 6px 8px;
  border: 1px solid var(--kbr-line); border-radius: var(--kbr-r-sm);
  background: var(--kbr-surface); color: var(--kbr-fg); font: inherit; font-size: var(--kbr-fs-md);
}
.kbr-annot-foot { display: flex; align-items: center; gap: 6px; }
.kbr-annot-isnote { border-left-color: var(--kbr-accent); }

/* ——— 无 PDF：摘要/题录阅读视图 ——— */
.kbr-abs { flex: 1; min-height: 0; overflow: auto; padding: 16px 14px 28px; }
.kbr-abs-kicker {
  display: inline-flex; align-items: center; gap: 4px; margin-bottom: 9px;
  font-size: var(--kbr-fs-xs); font-weight: 700; letter-spacing: .06em; text-transform: uppercase;
  color: var(--kbr-accent);
}
.kbr-abs-title { font-size: var(--kbr-fs-lg); font-weight: 650; line-height: 1.45; color: var(--kbr-fg); margin: 0 0 9px; }
.kbr-abs-meta { display: flex; flex-wrap: wrap; gap: 5px 12px; font-size: var(--kbr-fs-sm); color: var(--kbr-fg3); margin-bottom: 14px; }
.kbr-abs-meta b { font-weight: 550; color: var(--kbr-fg2); }
.kbr-abs-doi { word-break: break-all; }
.kbr-abs-body { font-size: var(--kbr-fs-md); line-height: 1.78; color: var(--kbr-fg2); }
.kbr-abs-p { margin: 0 0 9px; }
.kbr-abs-note {
  display: flex; align-items: flex-start; gap: 6px; margin-top: 16px;
  padding: 9px 10px; border-radius: var(--kbr-r-sm);
  background: var(--kbr-hover); color: var(--kbr-fg3); font-size: var(--kbr-fs-sm); line-height: 1.62;
}
.kbr-note {
  display: flex; gap: 7px; align-items: flex-start; margin: 10px auto 0; max-width: 420px;
  padding: 8px 10px; border-radius: var(--kbr-r-sm); font-size: var(--kbr-fs-sm); line-height: 1.6;
  color: var(--kbr-warn); background: color-mix(in srgb, var(--kbr-warn) 9%, transparent);
  border: 1px solid color-mix(in srgb, var(--kbr-warn) 22%, transparent);
}

/* ---------- guide card ---------- */
/* ---------- 页内查找 ---------- */
.kbr-findbar {
  /* 竖排：上面是「输入 + 范围切换 + 计数」，下面是全文命中的列表。 */
  display: flex; flex-direction: column; align-items: stretch; gap: 0; flex: 0 0 auto;
  padding: 6px 10px; background: var(--kbr-surface);
  border-bottom: 1px solid var(--kbr-line-soft);
}
.kbr-findbar .kbr-search { flex: 1; min-width: 0; }
.kbr-findbar .kbr-input { height: 28px; padding-left: 25px; padding-right: 24px; }
.kbr-findbar .kbr-search .kbr-ico { left: 7px; }
.kbr-findcount { flex: 0 0 auto; font-size: var(--kbr-fs-sm); color: var(--kbr-fg3); font-variant-numeric: tabular-nums; }

/* ---------- 阅读页工具：缩略图条 / 专注模式 / 相关论文 ---------- */
.kbr-thumbs {
  flex: 0 0 auto; background: var(--kbr-surface);
  border-bottom: 1px solid var(--kbr-line); padding: 5px 8px 6px;
}
.kbr-thumbs-head { display: flex; align-items: center; gap: 6px; margin-bottom: 5px; }
.kbr-thumbs-title { font-size: var(--kbr-fs-sm); color: var(--kbr-fg3); }
.kbr-thumbs-scroll {
  display: flex; gap: 6px; overflow-x: auto; padding-bottom: 3px;
  scrollbar-width: thin;
}
.kbr-thumb {
  flex: 0 0 auto; display: flex; flex-direction: column; align-items: center; gap: 2px;
  padding: 2px; border: 1px solid var(--kbr-line-soft); border-radius: 5px;
  background: var(--kbr-bg); cursor: pointer;
}
.kbr-thumb:hover { border-color: var(--kbr-fg3); }
.kbr-thumb.on { border-color: var(--kbr-accent); box-shadow: 0 0 0 1px var(--kbr-accent); }
.kbr-thumb img {
  display: block; width: 46px; height: 62px; object-fit: contain;
  background: #fff; border-radius: 2px;
}
.kbr-thumb-no { font-size: var(--kbr-fs-xs); color: var(--kbr-fg3); font-variant-numeric: tabular-nums; }
.kbr-thumb.on .kbr-thumb-no { color: var(--kbr-accent); font-weight: 600; }

/* 相关论文面板：浮在页面上，像目录那样不挤正文。 */
.kbr-related-panel {
  position: absolute; top: 8px; left: 8px; right: 8px; z-index: 20;
  max-height: 62%; display: flex; flex-direction: column;
  background: var(--kbr-surface); border: 1px solid var(--kbr-line);
  border-radius: 8px; box-shadow: 0 8px 22px rgba(0,0,0,.18); overflow: hidden;
}
.kbr-related-head {
  display: flex; align-items: center; gap: 6px; padding: 6px 8px;
  border-bottom: 1px solid var(--kbr-line-soft);
}
.kbr-related-groups { overflow-y: auto; padding: 5px 8px 8px; }
.kbr-related-group + .kbr-related-group { margin-top: 8px; }
.kbr-related-label { font-size: var(--kbr-fs-xs); color: var(--kbr-fg3); margin-bottom: 3px; }
.kbr-related-item {
  display: flex; align-items: baseline; gap: 6px; width: 100%;
  padding: 4px 6px; border: 0; border-radius: 5px; background: transparent;
  color: var(--kbr-fg); font-size: var(--kbr-fs-base); text-align: left; cursor: pointer;
}
.kbr-related-item:hover { background: var(--kbr-hover); }
.kbr-related-year { flex: 0 0 auto; font-size: var(--kbr-fs-xs); color: var(--kbr-fg3); font-variant-numeric: tabular-nums; }
.kbr-related-title-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kbr-related-rel { flex: 0 0 auto; font-size: var(--kbr-fs-xs); color: var(--kbr-fg3); }
.kbr-related-empty { padding: 12px 10px; font-size: var(--kbr-fs-sm); color: var(--kbr-fg3); text-align: center; }

/* 专注模式：只留正文。带读卡片、抽屉、工具条全都收起来。 */
.kbr-reader.focus .kbr-guide,
.kbr-reader.focus .kbr-drawer,
.kbr-reader.focus .kbr-toolbar { display: none; }
.kbr-reader.focus .kbr-stage { padding-top: 4px; }
.kbr-focus-exit {
  position: absolute; top: 8px; right: 8px; z-index: 30;
  display: inline-flex; align-items: center; justify-content: center;
  width: 30px; height: 30px; padding: 0;
  border: 1px solid var(--kbr-line); border-radius: 8px;
  background: var(--kbr-surface); color: var(--kbr-fg2); cursor: pointer;
  box-shadow: 0 2px 8px rgba(0,0,0,.12);
}
.kbr-focus-exit:hover { color: var(--kbr-fg); border-color: var(--kbr-fg3); }
/* 查找条升级成「本页 / 全文」后需要多一行：范围切换 + 命中列表。 */
.kbr-findrow { display: flex; align-items: center; gap: 6px; }
.kbr-findrow .kbr-search.grow { flex: 1; min-width: 0; }
.kbr-findscope { display: flex; gap: 3px; flex: 0 0 auto; }
.kbr-findscope .kbr-rv-chip { font-size: var(--kbr-fs-xs); padding: 0 7px; height: 24px; }
.kbr-findhits {
  max-height: 210px; overflow-y: auto; margin-top: 6px;
  border-top: 1px solid var(--kbr-line-soft); padding-top: 5px;
  display: flex; flex-direction: column; gap: 3px;
}
.kbr-findhit {
  display: flex; align-items: flex-start; gap: 6px; width: 100%;
  padding: 5px 6px; border: 1px solid transparent; border-radius: 6px;
  background: transparent; color: var(--kbr-fg2); font-size: var(--kbr-fs-base);
  line-height: 1.5; text-align: left; cursor: pointer;
}
.kbr-findhit:hover { background: var(--kbr-hover); color: var(--kbr-fg); }
.kbr-findhit.on { background: var(--kbr-accent-weak); color: var(--kbr-fg); border-color: color-mix(in srgb, var(--kbr-accent) 30%, transparent); }
.kbr-findhit-text { flex: 1; min-width: 0; word-break: break-word; }
.kbr-findhit-n { flex: 0 0 auto; font-size: var(--kbr-fs-xs); color: var(--kbr-fg3); font-variant-numeric: tabular-nums; }


.kbr-guide {
  flex: 0 0 auto; background: var(--kbr-surface);
  border-bottom: 1px solid var(--kbr-line-soft);
}
.kbr-guide-head {
  display: flex; align-items: center; gap: 6px; width: 100%; padding: 6px 10px;
  border: 0; background: transparent; color: var(--kbr-fg); font: inherit;
  cursor: pointer; text-align: left; transition: background .12s ease;
}
.kbr-guide-head:hover { background: var(--kbr-hover); }
.kbr-guide-head:focus-visible { outline: 2px solid var(--kbr-accent); outline-offset: -2px; }
.kbr-guide-head .kbr-ico { color: var(--kbr-accent); flex: 0 0 auto; }
.kbr-guide-head.open { border-bottom: 1px solid var(--kbr-line-soft); }
.kbr-guide-name { font-size: var(--kbr-fs-base); font-weight: 650; white-space: nowrap; }
.kbr-guide-teaser {
  flex: 1; min-width: 0; font-size: var(--kbr-fs-sm); color: var(--kbr-fg3);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.kbr-caret { color: var(--kbr-fg3); flex: 0 0 auto; transition: transform .16s ease; }
.kbr-caret.up { transform: rotate(180deg); }
.kbr-guide-body {
  padding: 9px 11px 11px; display: flex; flex-direction: column; gap: 10px;
  max-height: 44vh; overflow-y: auto;
}
.kbr-facts { display: flex; flex-direction: column; gap: 8px; }
.kbr-fact { display: flex; flex-direction: column; gap: 1px; }
.kbr-fact-k {
  font-size: var(--kbr-fs-xs); font-weight: 700; letter-spacing: .06em; color: var(--kbr-fg3);
}
.kbr-fact-v { font-size: var(--kbr-fs-md); line-height: 1.65; color: var(--kbr-fg); white-space: pre-wrap; word-break: break-word; }
.kbr-fact-empty { color: var(--kbr-fg3); }
.kbr-related { display: flex; flex-direction: column; gap: 5px; }
.kbr-related-label { font-size: var(--kbr-fs-xs); font-weight: 700; letter-spacing: .06em; color: var(--kbr-fg3); }
.kbr-chips { display: flex; flex-wrap: wrap; gap: 4px; }
.kbr-chip {
  max-width: 100%; font-size: var(--kbr-fs-sm); line-height: 1.9; padding: 0 7px;
  border: 1px solid var(--kbr-line-soft); border-radius: 999px;
  background: transparent; color: var(--kbr-fg2); font-family: inherit;
  cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  transition: background .12s ease, color .12s ease, border-color .12s ease;
}
.kbr-chip:hover { background: var(--kbr-accent-weak); color: var(--kbr-accent); border-color: transparent; }
.kbr-guide-foot { display: flex; align-items: center; gap: 6px; }

/* ---------- selection bubble ---------- */
.kbr-bubble {
  position: fixed; z-index: 9999; display: flex; align-items: center; gap: 2px;
  padding: 4px; border-radius: 10px; border: 1px solid var(--kbr-line);
  background: var(--kbr-raised); box-shadow: var(--kbr-shadow);
  animation: kbr-pop .12s ease-out;
}
@keyframes kbr-pop { from { opacity: 0; transform: translateY(3px) scale(.98); } to { opacity: 1; transform: none; } }
.kbr-bubble .kbr-act {
  display: inline-flex; align-items: center; gap: 4px; height: 28px; padding: 0 8px;
  border: 0; border-radius: 7px; background: transparent; color: var(--kbr-fg2);
  font: inherit; font-size: var(--kbr-fs-base); cursor: pointer; white-space: nowrap;
}
.kbr-bubble .kbr-act:hover { background: var(--kbr-hover); color: var(--kbr-fg); }
.kbr-bubble .kbr-act.primary { color: var(--kbr-accent); font-weight: 600; }
.kbr-bubble .kbr-act.primary:hover { background: var(--kbr-accent-weak); }
.kbr-bubble .kbr-act:disabled { opacity: .45; cursor: default; }
.kbr-bubble.compact { justify-content: space-between; gap: 0; }
.kbr-bubble.compact .kbr-act { flex: 1 1 auto; justify-content: center; padding: 0 4px; font-size: var(--kbr-fs-sm); gap: 3px; }
.kbr-bubble .kbr-act.primary { background: var(--kbr-accent-weak); }
.kbr-bubble .kbr-act.primary:hover { background: var(--kbr-accent); color: var(--kbr-accent-fg); }
.kbr-bubble-count {
  font-size: var(--kbr-fs-xs); color: var(--kbr-fg3); padding: 0 5px 0 2px;
  font-variant-numeric: tabular-nums; white-space: nowrap;
}
.kbr-bubble-sep { width: 1px; height: 16px; background: var(--kbr-line); margin: 0 2px; }
/* Zotero 风格划词浮条：一个浮层两行，上排标记类型 + 颜色，下排读的动作。 */
.kbr-selbubble {
  position: fixed; z-index: 9999; display: flex; flex-direction: column; gap: 3px;
  padding: 5px 6px; border-radius: 11px; border: 1px solid var(--kbr-line);
  background: var(--kbr-raised); box-shadow: var(--kbr-shadow);
  animation: kbr-pop .12s ease-out;
}
.kbr-selbubble-row { display: flex; align-items: center; gap: 3px; }
.kbr-selbubble-colors { gap: 4px; }
.kbr-selbubble-sep { flex: 0 0 auto; width: 1px; height: 16px; background: var(--kbr-line); margin: 0 2px; }
.kbr-selbubble-act {
  flex: 1 1 0; display: inline-flex; align-items: center; justify-content: center; gap: 4px;
  height: 30px; padding: 0 5px; border: 0; border-radius: 7px;
  background: transparent; color: var(--kbr-fg2); font: inherit; font-size: var(--kbr-fs-base);
  cursor: pointer; white-space: nowrap; min-width: 0;
}
.kbr-selbubble-act span { overflow: hidden; text-overflow: ellipsis; }
.kbr-selbubble-act:hover { background: var(--kbr-hover); color: var(--kbr-fg); }
.kbr-selbubble-act.primary { background: var(--kbr-accent-weak); color: var(--kbr-accent); font-weight: 600; }
.kbr-selbubble-act.primary:hover { background: var(--kbr-accent); color: var(--kbr-accent-fg); }
.kbr-selbubble-act:disabled { opacity: .45; cursor: default; }
.kbr-selbubble .kbr-markmodes { display: flex; gap: 1px; }
.kbr-selbubble .kbr-markmode { width: 22px; height: 22px; }

/* ---------- translation drawer ---------- */
.kbr-drawer { flex: 0 0 auto; background: var(--kbr-surface); border-top: 1px solid var(--kbr-line); display: flex; flex-direction: column; max-height: 46%; }
.kbr-drawer-head {
  display: flex; align-items: center; gap: 7px; width: 100%; padding: 7px 10px;
  border: 0; background: transparent; color: var(--kbr-fg); font: inherit; cursor: pointer; text-align: left;
}
.kbr-drawer-head:hover { background: var(--kbr-hover); }
.kbr-drawer-name { font-size: var(--kbr-fs-base); font-weight: 650; }
.kbr-drawer-count { font-size: var(--kbr-fs-xs); color: var(--kbr-fg3); }
.kbr-drawer-body { overflow-y: auto; padding: 0 10px 10px; display: flex; flex-direction: column; gap: 7px; }
.kbr-trans {
  padding: 8px 10px; border-radius: var(--kbr-r-sm); background: var(--kbr-sunken);
  font-size: var(--kbr-fs-md); line-height: 1.62; white-space: pre-wrap; word-break: break-word;
}
.kbr-trans-src { font-size: var(--kbr-fs-sm); color: var(--kbr-fg3); margin-bottom: 4px; display: flex; gap: 6px; align-items: center; }
.kbr-pill {
  display: inline-block; padding: 0 5px; border-radius: 4px; font-size: var(--kbr-fs-xs); font-weight: 700;
  background: var(--kbr-accent-weak); color: var(--kbr-accent);
}
.kbr-trans-out { color: var(--kbr-fg); }
.kbr-result-card {
  border: 1px solid var(--kbr-line); border-radius: var(--kbr-r); padding: 9px 10px;
  background: var(--kbr-raised); display: flex; flex-direction: column; gap: 7px;
}
.kbr-result-head { display: flex; align-items: center; gap: 6px; font-size: var(--kbr-fs-sm); color: var(--kbr-fg3); }
.kbr-result-head .kbr-grow { flex: 1; }
.kbr-result-text { font-size: var(--kbr-fs-md); line-height: 1.66; white-space: pre-wrap; word-break: break-word; color: var(--kbr-fg); }
.kbr-result-actions { display: flex; gap: 6px; justify-content: flex-end; }

/* ---------- toast / error ---------- */
/* ---------- review workbench ---------- */
/* 「文献库」工作台：一个 tab 内横切四个视图（清单 / 检索 / 矩阵 / 笔记）。 */
.kbr-ws { background: var(--kbr-surface); }
.kbr-ws-head {
  flex: 0 0 auto; display: flex; align-items: center; gap: 2px;
  padding: 6px 8px; border-bottom: 1px solid var(--kbr-line-soft);
}
.kbr-ws-body { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.kbr-ws-view { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.kbr-ws-view[hidden] { display: none; }
.kbr-ws-view > .kbr-root { flex: 1; min-height: 0; }

.kbr-rv { background: var(--kbr-surface); }
.kbr-rv-head {
  flex: 0 0 auto; display: flex; align-items: center; gap: 2px;
  padding: 6px 8px; border-bottom: 1px solid var(--kbr-line-soft);
}
.kbr-rv-tabs { display: flex; gap: 2px; flex: 1; min-width: 0; }
.kbr-rv-tab, .kbr-ws-tab {
  display: inline-flex; align-items: center; gap: 4px;
  height: 26px; padding: 0 10px; border: 0; border-radius: 999px;
  background: transparent; color: var(--kbr-fg2); font: inherit; font-size: var(--kbr-fs-base);
  cursor: pointer; white-space: nowrap; transition: background .12s ease, color .12s ease;
}
.kbr-rv-tab:hover, .kbr-ws-tab:hover { background: var(--kbr-hover); color: var(--kbr-fg); }
.kbr-rv-tab.on, .kbr-ws-tab.on { background: var(--kbr-accent-weak); color: var(--kbr-accent); font-weight: 650; }
.kbr-rv-tab:focus-visible, .kbr-ws-tab:focus-visible { outline: 2px solid var(--kbr-accent); outline-offset: 1px; }
.kbr-rv-body { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.kbr-rv-scroll { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; }
.kbr-rv-scroll.matrix { overflow-x: auto; }
.kbr-rv-scroll::-webkit-scrollbar { width: 8px; }
.kbr-rv-scroll::-webkit-scrollbar-thumb {
  background: var(--dsw-alias-scrollbar-bg-l1, rgba(0,0,0,.16)); border-radius: 999px;
  border: 2px solid transparent; background-clip: content-box;
}
.kbr-rv-hint { padding: 5px 10px 3px; font-size: var(--kbr-fs-sm); color: var(--kbr-fg3); line-height: 1.5; }
.kbr-rv-count { font-size: var(--kbr-fs-sm); color: var(--kbr-fg3); font-variant-numeric: tabular-nums; }
.kbr-rv-picked-n { font-size: var(--kbr-fs-xs); color: var(--kbr-accent); font-weight: 600; font-variant-numeric: tabular-nums; }
.kbr-rv-more { padding: 8px 10px 14px; display: flex; justify-content: center; border-top: 1px solid var(--kbr-line-soft); }
/* 笔记：一行一条，头和正文分开，正文可原地编辑 */
.kbr-rv-note {
  padding: 9px 11px 10px; border-bottom: 1px solid var(--kbr-line-soft);
  display: flex; flex-direction: column; gap: 5px;
}
.kbr-rv-note:hover { background: var(--kbr-hover); }
.kbr-rv-notehead { display: flex; align-items: center; gap: 5px; min-height: 20px; }
.kbr-rv-notepage {
  font: inherit; font-size: var(--kbr-fs-xs); font-variant-numeric: tabular-nums; cursor: pointer;
  padding: 1px 6px; border-radius: 999px; border: 0;
  background: var(--kbr-accent-weak); color: var(--kbr-accent); font-weight: 650;
}
.kbr-rv-notepage:hover { background: var(--kbr-accent); color: #fff; }
.kbr-rv-notepaper {
  font: inherit; font-size: var(--kbr-fs-xs); cursor: pointer; padding: 0; border: 0;
  background: transparent; color: var(--kbr-fg3); max-width: 150px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left;
}
.kbr-rv-notepaper:hover { color: var(--kbr-accent); text-decoration: underline; }
.kbr-rv-notequote {
  font-size: var(--kbr-fs-sm); line-height: 1.62; color: var(--kbr-fg3);
  border-left: 2px solid var(--kbr-line-soft); padding-left: 7px;
}
.kbr-rv-notetext { font-size: var(--kbr-fs-md); line-height: 1.7; color: var(--kbr-fg); white-space: pre-wrap; word-break: break-word; }
.kbr-rv-noteinput {
  width: 100%; min-height: 62px; resize: vertical; box-sizing: border-box;
  font: inherit; font-size: var(--kbr-fs-md); line-height: 1.7; padding: 6px 8px;
  border-radius: var(--kbr-r-sm); color: var(--kbr-fg);
  background: var(--kbr-sunken); border: 1px solid var(--kbr-accent);
}
.kbr-rv-notetags { display: flex; flex-wrap: wrap; gap: 4px; }
.kbr-rv-more { padding: 8px 10px 14px; display: flex; justify-content: center; border-top: 1px solid var(--kbr-line-soft); }
.kbr-rv-more { padding: 8px 10px 14px; display: flex; justify-content: center; border-top: 1px solid var(--kbr-line-soft); }
.kbr-rv-more { padding: 8px 10px 14px; display: flex; justify-content: center; border-top: 1px solid var(--kbr-line-soft); }
.kbr-rv-more { padding: 8px 10px 14px; display: flex; justify-content: center; border-top: 1px solid var(--kbr-line-soft); }
.kbr-rv-more { padding: 8px 10px 14px; display: flex; justify-content: center; border-top: 1px solid var(--kbr-line-soft); }
.kbr-rv-more { padding: 8px 10px 14px; display: flex; justify-content: center; border-top: 1px solid var(--kbr-line-soft); }
.kbr-rv-more { padding: 8px 10px 14px; display: flex; justify-content: center; border-top: 1px solid var(--kbr-line-soft); }
.kbr-rv-more { padding: 8px 10px 14px; display: flex; justify-content: center; border-top: 1px solid var(--kbr-line-soft); }
.kbr-rv-more { padding: 8px 10px 14px; display: flex; justify-content: center; border-top: 1px solid var(--kbr-line-soft); }
.kbr-rv-more { padding: 8px 10px 14px; display: flex; justify-content: center; border-top: 1px solid var(--kbr-line-soft); }
.kbr-rv-toastline { padding: 4px 10px; font-size: var(--kbr-fs-sm); color: var(--kbr-ok); }

/* 检索 */
.kbr-rv-searchrow { flex: 0 0 auto; display: flex; align-items: center; gap: 6px; padding: 9px 10px 4px; }
.kbr-rv-searchrow .kbr-search { flex: 1; min-width: 0; }
.kbr-rv-hit {
  padding: 8px 10px; border-bottom: 1px solid var(--kbr-line-soft);
  cursor: pointer; display: flex; flex-direction: column; gap: 3px;
  transition: background .1s ease;
}
.kbr-rv-hit:hover { background: var(--kbr-hover); }
.kbr-rv-hit:focus-visible { outline: 2px solid var(--kbr-accent); outline-offset: -2px; }
.kbr-rv-hit-top { display: flex; align-items: baseline; gap: 5px; min-width: 0; }
.kbr-rv-hit-page {
  flex: 0 0 auto; font-size: var(--kbr-fs-xs); font-weight: 700; line-height: 1.6;
  padding: 0 4px; border-radius: 4px; color: var(--kbr-accent);
  background: var(--kbr-accent-weak);
}
.kbr-rv-hit-title {
  flex: 1; min-width: 0; font-size: var(--kbr-fs-base); font-weight: 550; color: var(--kbr-fg);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.kbr-rv-rel.ok { flex: 0 0 auto; font-size: var(--kbr-fs-xs); font-weight: 700; color: var(--kbr-ok); }
.kbr-rv-hit-snippet {
  font-size: var(--kbr-fs-base); line-height: 1.6; color: var(--kbr-fg2); word-break: break-word;
  display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden;
}
.kbr-rv-hit-foot { display: flex; align-items: center; gap: 6px; margin-top: 1px; }
.kbr-rv-hit-year { flex: 1; font-size: var(--kbr-fs-xs); color: var(--kbr-fg3); font-variant-numeric: tabular-nums; }
.kbr-rv-mini {
  flex: 0 0 auto; height: 22px; padding: 0 7px; border: 1px solid var(--kbr-line);
  border-radius: 999px; background: transparent; color: var(--kbr-fg2);
  font: inherit; font-size: var(--kbr-fs-sm); cursor: pointer;
}
.kbr-rv-mini:hover { background: var(--kbr-hover); color: var(--kbr-fg); }
.kbr-rv-mini.on { background: var(--kbr-accent); border-color: transparent; color: #fff; font-weight: 600; }

/* 矩阵 */
.kbr-rv-chips { display: flex; flex-wrap: wrap; gap: 4px; }
.kbr-rv-chip {
  height: 23px; padding: 0 8px; border: 1px solid var(--kbr-line); border-radius: 999px;
  background: transparent; color: var(--kbr-fg2); font: inherit; font-size: var(--kbr-fs-xs); cursor: pointer;
}
.kbr-rv-chip:hover { background: var(--kbr-hover); color: var(--kbr-fg); }
.kbr-rv-colbox {
  flex: 0 0 auto; padding: 6px 10px 2px; display: flex; flex-direction: column; gap: 4px;
  max-height: 132px; overflow-y: auto;
}
.kbr-rv-collabel { font-size: var(--kbr-fs-xs); font-weight: 700; letter-spacing: .05em; color: var(--kbr-fg3); }
.kbr-rv-col {
  height: 21px; padding: 0 6px; border: 1px solid var(--kbr-line-soft); border-radius: 4px;
  background: transparent; color: var(--kbr-fg3); font: inherit; font-size: var(--kbr-fs-xs); cursor: pointer;
}
.kbr-rv-col.on { background: var(--kbr-accent-weak); border-color: transparent; color: var(--kbr-accent); font-weight: 600; }
.kbr-rv-matrixbar {
  flex: 0 0 auto; display: flex; align-items: center; gap: 4px;
  padding: 5px 10px; border-bottom: 1px solid var(--kbr-line-soft);
}
.kbr-rv-table { width: max-content; min-width: 100%; border-collapse: collapse; font-size: var(--kbr-fs-sm); }
.kbr-rv-table td:first-child, .kbr-rv-table th:first-child { position: sticky; left: 0; background: var(--kbr-surface); }
.kbr-rv-table tr:hover td:first-child { background: var(--kbr-hover); }
.kbr-rv-table th {
  position: sticky; top: 0; z-index: 2; text-align: left; white-space: nowrap;
  padding: 5px 6px; background: var(--kbr-surface); color: var(--kbr-fg3);
  font-size: var(--kbr-fs-xs); font-weight: 700; letter-spacing: .03em;
  border-bottom: 1px solid var(--kbr-line);
}
.kbr-rv-table td {
  padding: 5px 6px; border-bottom: 1px solid var(--kbr-line-soft);
  color: var(--kbr-fg2); vertical-align: top; cursor: pointer;
  max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.kbr-rv-table td.wide { max-width: 260px; }
.kbr-rv-table tr:hover td { background: var(--kbr-hover); color: var(--kbr-fg); }
.kbr-rv-th-pick { width: 22px; padding-left: 8px !important; }
.kbr-rv-th-pick input { margin: 0; cursor: pointer; }

/* 笔记 */
.kbr-rv-pill {
  font-size: var(--kbr-fs-xs); line-height: 1.8; padding: 0 6px; border-radius: 999px;
  background: var(--kbr-hover); color: var(--kbr-fg2); max-width: 130px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}

.kbr-toast {
  position: absolute; left: 50%; bottom: 14px; transform: translateX(-50%); z-index: 60;
  display: flex; align-items: center; gap: 6px; max-width: 84%;
  padding: 7px 12px; border-radius: 999px; font-size: var(--kbr-fs-base);
  background: var(--dsw-alias-toast-bg, rgba(28,28,30,.92)); color: var(--dsw-alias-toast-label, #fff);
  box-shadow: var(--kbr-shadow); animation: kbr-rise .16s ease-out;
}
@keyframes kbr-rise { from { opacity: 0; transform: translate(-50%, 6px); } to { opacity: 1; transform: translate(-50%, 0); } }
/* 错误条：文案 + 一个就地重试，避免用户只能去别处刷新。 */
.kbr-errorbar {
  display: flex; align-items: center; gap: 6px; margin: 8px 10px; padding-right: 4px;
}
.kbr-errorbar .kbr-error { flex: 1; min-width: 0; margin: 0; }
.kbr-error {
  display: flex; gap: 7px; align-items: flex-start; margin: 8px 10px; padding: 8px 10px;
  border-radius: var(--kbr-r-sm); font-size: var(--kbr-fs-base); line-height: 1.55; color: var(--kbr-danger);
  background: color-mix(in srgb, var(--kbr-danger) 8%, transparent);
  border: 1px solid color-mix(in srgb, var(--kbr-danger) 20%, transparent);
}

/* ---------- modal ---------- */
.kbr-modal {
  position: fixed; inset: 0; z-index: 10000; display: flex; align-items: center; justify-content: center;
  padding: 20px; background: var(--dsw-alias-bg-mask-1, rgba(0,0,0,.4));
  animation: kbr-fade .12s ease-out;
}
@keyframes kbr-fade { from { opacity: 0; } to { opacity: 1; } }
.kbr-modcard {
  width: min(440px, 100%); padding: 16px; border-radius: var(--kbr-r-lg);
  background: var(--kbr-raised); color: var(--kbr-fg); box-shadow: var(--kbr-shadow);
  display: flex; flex-direction: column; gap: 10px;
}
.kbr-modtitle { margin: 0; font-size: var(--kbr-fs-lg); font-weight: 650; }
.kbr-modhint { font-size: var(--kbr-fs-sm); color: var(--kbr-fg3); line-height: 1.55; }
.kbr-modcard textarea {
  width: 100%; min-height: 96px; padding: 9px 10px; resize: vertical;
  border: 1px solid var(--kbr-line); border-radius: var(--kbr-r-sm);
  background: var(--kbr-sunken); color: inherit; font: inherit; font-size: var(--kbr-fs-md); line-height: 1.6;
}
.kbr-modcard textarea:focus { outline: none; border-color: var(--kbr-accent); }
.kbr-modfoot { display: flex; justify-content: flex-end; gap: 7px; }


/* ---------- 文献分类导航（集合 / 文件夹 / 标签） ---------- */
.kbr-lib { position: relative; }
.kbr-lib-top { display: flex; align-items: center; gap: 5px; min-height: 26px; }
.kbr-lib-navbtn {
  flex: 0 0 auto; display: inline-flex; align-items: center; gap: 4px;
  height: 24px; padding: 0 7px; border: 1px solid var(--kbr-line);
  border-radius: 6px; background: var(--kbr-surface); color: var(--kbr-fg2);
  font: inherit; font-size: var(--kbr-fs-base); cursor: pointer; white-space: nowrap;
}
.kbr-lib-navbtn:hover { background: var(--kbr-hover); color: var(--kbr-fg); }
.kbr-lib-navbtn.on { background: var(--kbr-accent-weak); color: var(--kbr-accent); border-color: transparent; }
.kbr-lib-navbtn:focus-visible { outline: 2px solid var(--kbr-accent); outline-offset: 1px; }
.kbr-lib-navbtn .kbr-ico { transition: transform .12s ease; }
.kbr-lib-navbtn.on .kbr-chev { transform: rotate(180deg); }
.kbr-crumb {
  flex: 1; min-width: 0; display: flex; align-items: center; gap: 2px;
  font-size: var(--kbr-fs-base); color: var(--kbr-fg2); overflow: hidden; white-space: nowrap;
}
.kbr-crumb-item {
  min-width: 0; max-width: 130px; overflow: hidden; text-overflow: ellipsis;
  padding: 1px 3px; border-radius: 4px; cursor: pointer;
}
.kbr-crumb-item:hover { background: var(--kbr-hover); color: var(--kbr-fg); }
.kbr-crumb-cur { color: var(--kbr-fg); font-weight: 600; cursor: default; }
.kbr-crumb-cur:hover { background: transparent; }
.kbr-crumb-sep { flex: 0 0 auto; opacity: .45; }
.kbr-crumb-n {
  flex: 0 0 auto; margin-left: auto; padding-left: 6px;
  font-size: var(--kbr-fs-xs); color: var(--kbr-fg3); font-variant-numeric: tabular-nums;
}
.kbr-nav {
  flex: 0 0 auto; margin: 0 8px 7px; padding: 4px;
  border: 1px solid var(--kbr-line-soft); border-radius: 8px;
  background: var(--kbr-sunken);
  max-height: min(44vh, 340px); overflow-y: auto; overscroll-behavior: contain;
  display: flex; flex-direction: column; gap: 1px;
}
.kbr-lib:not(.narrow) .kbr-nav {
  display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr);
  gap: 1px 8px; align-items: start;
}
.kbr-lib:not(.narrow) .kbr-nav-sec-tags { grid-column: 1 / -1; }
.kbr-nav-sec { padding: 2px 0 3px; min-width: 0; }
.kbr-nav-sechead {
  display: flex; align-items: center; gap: 4px; min-height: 24px;
  padding: 2px 6px; font-size: var(--kbr-fs-xs); font-weight: 700; letter-spacing: .05em;
  color: var(--kbr-fg3); text-transform: uppercase;
}
.kbr-nav-sechead .kbr-nav-secact { margin-left: auto; }
.kbr-nav-secact {
  width: 18px; height: 18px; display: inline-flex; align-items: center; justify-content: center;
  border: 0; border-radius: 4px; background: transparent; color: var(--kbr-fg3);
  cursor: pointer; padding: 0;
}
.kbr-nav-secact:hover { background: var(--kbr-hover); color: var(--kbr-fg); }
.kbr-nav-row {
  display: flex; align-items: center; gap: 5px; width: 100%; min-height: 25px;
  padding: 1px 6px; border: 0; border-radius: 5px; background: transparent;
  color: var(--kbr-fg2); font: inherit; font-size: var(--kbr-fs-base); text-align: left;
  cursor: pointer; transition: background .1s ease, color .1s ease;
}
.kbr-nav-row:hover { background: var(--kbr-hover); color: var(--kbr-fg); }
.kbr-nav-row.on { background: var(--kbr-accent-weak); color: var(--kbr-accent); font-weight: 620; }
.kbr-nav-row:focus-visible { outline: 2px solid var(--kbr-accent); outline-offset: -2px; }
.kbr-nav-row .kbr-ico { flex: 0 0 auto; opacity: .8; }
.kbr-nav-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kbr-nav-count {
  flex: 0 0 auto; font-size: var(--kbr-fs-xs); color: var(--kbr-fg3);
  font-variant-numeric: tabular-nums; opacity: .8;
}
.kbr-nav-twist {
  flex: 0 0 auto; width: 13px; height: 13px; padding: 0; border: 0;
  background: transparent; color: var(--kbr-fg3); cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center;
}
.kbr-nav-twist .kbr-ico { transition: transform .12s ease; }
.kbr-nav-twist.open .kbr-ico { transform: rotate(90deg); }
.kbr-nav-spacer { flex: 0 0 auto; width: 13px; }
.kbr-nav-actions { display: none; align-items: center; gap: 1px; margin-left: 1px; flex: 0 0 auto; }
.kbr-nav-row:hover .kbr-nav-actions,
.kbr-nav-row.on .kbr-nav-actions,
.kbr-nav-row:focus-within .kbr-nav-actions { display: inline-flex; }
.kbr-nav-act {
  width: 17px; height: 17px; display: inline-flex; align-items: center; justify-content: center;
  padding: 0; border: 0; border-radius: 4px; background: transparent;
  color: var(--kbr-fg3); cursor: pointer;
}
.kbr-nav-act:hover { background: var(--kbr-hover); color: var(--kbr-fg); }
.kbr-nav-act.danger:hover { color: var(--kbr-danger); }
.kbr-nav-inputrow { display: flex; gap: 3px; align-items: center; padding: 2px 4px; }
.kbr-nav-input {
  flex: 1; min-width: 0; height: 24px; padding: 0 5px;
  border: 1px solid var(--kbr-accent); border-radius: 5px;
  background: var(--kbr-surface); color: var(--kbr-fg); font: inherit; font-size: var(--kbr-fs-base);
  outline: none;
}
.kbr-nav-confirm { display: flex; align-items: center; gap: 3px; margin-left: auto; }
.kbr-nav-tags { display: flex; flex-wrap: wrap; gap: 3px; padding: 2px 4px 4px; }
.kbr-tagbtn {
  display: inline-flex; align-items: center; gap: 3px; height: 22px;
  padding: 0 6px; border: 1px solid var(--kbr-line-soft); border-radius: 999px;
  background: var(--kbr-surface); color: var(--kbr-fg2);
  font: inherit; font-size: var(--kbr-fs-sm); cursor: pointer; white-space: nowrap;
}
.kbr-tagbtn:hover { border-color: var(--kbr-line); color: var(--kbr-fg); }
.kbr-tagbtn.on {
  background: var(--kbr-accent-weak); color: var(--kbr-accent);
  border-color: color-mix(in srgb, var(--kbr-accent) 36%, transparent);
}
.kbr-tagbtn .kbr-tag-n { opacity: .55; font-size: var(--kbr-fs-xs); font-variant-numeric: tabular-nums; }
.kbr-nav-empty { padding: 2px 8px 5px; font-size: var(--kbr-fs-sm); color: var(--kbr-fg3); line-height: 1.5; }

/* 列表头：排序 + 分组 + 标签清除 */
.kbr-listbar { flex: 0 0 auto; display: flex; align-items: center; gap: 5px; padding: 0 10px 6px; }
.kbr-sortsel {
  flex: 1; min-width: 0; height: 25px; padding: 0 2px;
  border: 1px solid var(--kbr-line); border-radius: 6px;
  background: var(--kbr-surface); color: var(--kbr-fg2); font: inherit; font-size: var(--kbr-fs-base);
  cursor: pointer;
}
.kbr-sortsel:focus-visible { outline: 2px solid var(--kbr-accent); outline-offset: -1px; }
.kbr-groupbtn {
  flex: 0 0 auto; display: inline-flex; align-items: center; gap: 3px;
  height: 25px; padding: 0 6px; border: 1px solid var(--kbr-line);
  border-radius: 6px; background: var(--kbr-surface); color: var(--kbr-fg2);
  font: inherit; font-size: var(--kbr-fs-base); cursor: pointer; white-space: nowrap;
}
.kbr-groupbtn:hover { background: var(--kbr-hover); color: var(--kbr-fg); }
.kbr-tagclear {
  flex: 0 0 auto; height: 25px; max-width: 96px; padding: 0 6px;
  border: 1px dashed color-mix(in srgb, var(--kbr-accent) 42%, var(--kbr-line));
  border-radius: 6px; background: transparent; color: var(--kbr-accent);
  font: inherit; font-size: var(--kbr-fs-base); cursor: pointer;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.kbr-tagclear:hover { background: var(--kbr-accent-weak); }

/* 行内动作与展开区 */
.kbr-row-wrap { display: flex; flex-direction: column; }
.kbr-row-actbtn {
  flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center;
  width: 22px; height: 22px; margin-top: 1px; padding: 0;
  border: 0; border-radius: 5px; background: transparent;
  color: var(--kbr-fg3); cursor: pointer; opacity: 0;
  transition: opacity .12s ease, background .12s ease, color .12s ease;
}
.kbr-row:hover .kbr-row-actbtn,
.kbr-row:focus-within .kbr-row-actbtn,
.kbr-row-actbtn.on { opacity: 1; }
.kbr-row-actbtn:hover { background: var(--kbr-hover); color: var(--kbr-fg); }
.kbr-row-actbtn.on { color: var(--kbr-accent); }
.kbr-row-actions { display: flex; align-items: center; gap: 1px; flex: 0 0 auto; }
.kbr-row-detail {
  margin: 0 8px 7px 16px; padding: 8px 10px;
  border: 1px solid var(--kbr-line-soft); border-radius: 8px;
  background: var(--kbr-sunken); display: flex; flex-direction: column; gap: 6px;
}
.kbr-detail-title { font-size: var(--kbr-fs-xs); font-weight: 700; letter-spacing: .04em; color: var(--kbr-fg3); }
.kbr-detail-text { font-size: var(--kbr-fs-md); line-height: 1.65; color: var(--kbr-fg2); white-space: pre-wrap; word-break: break-word; }
.kbr-detail-meta { display: flex; flex-wrap: wrap; gap: 1px 8px; font-size: var(--kbr-fs-sm); color: var(--kbr-fg3); }
.kbr-detail-chips { display: flex; flex-wrap: wrap; gap: 3px; }
.kbr-detail-chip {
  font-size: var(--kbr-fs-xs); line-height: 1.7; padding: 0 6px; border-radius: 999px;
  background: var(--kbr-hover); color: var(--kbr-fg2); max-width: 150px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.kbr-detail-chip.accent { background: var(--kbr-accent-weak); color: var(--kbr-accent); }
.kbr-assignlist { display: flex; flex-direction: column; gap: 1px; max-height: 168px; overflow-y: auto; }
.kbr-assignrow {
  display: flex; align-items: center; gap: 6px; padding: 2px 4px;
  border-radius: 5px; font-size: var(--kbr-fs-base); color: var(--kbr-fg2); cursor: pointer;
}
.kbr-assignrow:hover { background: var(--kbr-hover); color: var(--kbr-fg); }
.kbr-assignrow input { margin: 0; accent-color: var(--kbr-accent); }
.kbr-assignrow .kbr-assign-count { margin-left: auto; font-size: var(--kbr-fs-xs); color: var(--kbr-fg3); }
.kbr-assignnew { display: flex; gap: 4px; align-items: center; padding-top: 2px; }
.kbr-assignnew .kbr-input { height: 24px; font-size: var(--kbr-fs-base); }
.kbr-row-tagbtn {
  border: 0; padding: 0; margin: 0; background: transparent; color: inherit;
  font: inherit; cursor: pointer; border-radius: 4px;
}
.kbr-row-tagbtn:hover { background: var(--kbr-accent-weak); color: var(--kbr-accent); }

/* 窄侧栏导航顺序：先智能视图/集合/标签，文件夹树放最后（它最长）。 */
.kbr-lib.narrow .kbr-nav { display: flex; flex-direction: column; }
.kbr-lib.narrow .kbr-nav-sec-smart { order: 1; }
.kbr-lib.narrow .kbr-nav-sec-collections { order: 2; }
.kbr-lib.narrow .kbr-nav-sec-tags { order: 3; }
.kbr-lib.narrow .kbr-nav-sec-folders { order: 4; }
.kbr-lib.narrow .kbr-crumb-item { max-width: 92px; }
.kbr-lib.narrow .kbr-listbar { padding-left: 8px; padding-right: 8px; }
.kbr-lib.narrow .kbr-sortsel { font-size: var(--kbr-fs-base); }


/* ==========================================================================
 * 侧栏密度与视觉层级打磨（380–600px）
 * 目标：Zotero 7 那种「一块面板、两层层次、分隔线代替卡片边框」的观感。
 * 规则集中放在这里覆盖上面的基础样式，改密度不用满文件找。
 * ======================================================================== */
.kbr-lib-head {
  padding: 8px 10px 6px; gap: 6px;
  border-bottom: 1px solid var(--kbr-divider);
}
.kbr-search .kbr-input {
  height: 30px; border-color: transparent; font-size: var(--kbr-fs-base);
  background: color-mix(in srgb, var(--kbr-fg) 6%, transparent);
}
.kbr-search .kbr-input:hover { background: color-mix(in srgb, var(--kbr-fg) 8%, transparent); }
.kbr-search .kbr-input:focus { background: var(--kbr-surface); border-color: var(--kbr-accent); }
.kbr-search .kbr-ico { left: 9px; }
.kbr-lib-top { min-height: 24px; gap: 4px; }
.kbr-lib-navbtn {
  height: 24px; padding: 0 6px; border-color: transparent; background: transparent;
}
.kbr-lib-navbtn:hover { background: var(--kbr-hover); }
.kbr-lib-navbtn.on { background: var(--kbr-selected-bg); border-color: transparent; }
.kbr-crumb { font-size: var(--kbr-fs-base); gap: 1px; }
.kbr-crumb-n { font-size: var(--kbr-fs-xs); }

/* 分类树：外框卡片去掉，用低对比底色承托；选中态用强调条 + 弱底 */
.kbr-nav {
  margin: 0 6px 6px; padding: 3px 2px; border: 0; border-radius: 7px;
  background: color-mix(in srgb, var(--kbr-fg) 3.5%, transparent);
  max-height: min(42vh, 320px);
}
.kbr-nav-sechead { padding: 3px 6px; font-size: var(--kbr-fs-xs); letter-spacing: .05em; }
.kbr-nav-row { min-height: 24px; padding: 1px 6px; border-radius: 5px; }
.kbr-nav-row:hover { background: var(--kbr-hover); }
.kbr-nav-row.on {
  background: var(--kbr-selected-bg); color: var(--kbr-primary-fg);
  box-shadow: inset 2px 0 0 var(--kbr-accent); font-weight: 650;
}
.kbr-nav-row.on .kbr-nav-count { color: inherit; opacity: .72; }
.kbr-tagbtn { height: 22px; background: transparent; border-color: var(--kbr-line-soft); }
.kbr-tagbtn:hover { background: var(--kbr-hover); border-color: transparent; }
.kbr-tagbtn.on { background: var(--kbr-selected-bg); border-color: var(--kbr-selected-line); color: var(--kbr-primary-fg); }

/* 今日推荐：从卡片降为一块轻提示 */
.kbr-today {
  margin: 7px 10px 4px; padding: 8px 9px 9px; border: 0; border-radius: 8px;
  background: color-mix(in srgb, var(--kbr-accent) 6%, transparent);
}
.kbr-today:hover { background: color-mix(in srgb, var(--kbr-accent) 10%, transparent); border-color: transparent; }
.kbr-today-title { font-size: var(--kbr-fs-md); -webkit-line-clamp: 2; }
.kbr-today-go { right: 8px; bottom: 8px; }

/* 排序/分组：默认无边框，悬停给反馈，像列表的「工具条」而不是表单 */
.kbr-listbar { padding: 0 8px 5px; gap: 4px; }
.kbr-sortsel, .kbr-groupbtn {
  height: 24px; border-color: transparent; background: transparent; color: var(--kbr-fg2);
}
.kbr-sortsel:hover, .kbr-groupbtn:hover { background: var(--kbr-hover); color: var(--kbr-fg); }
.kbr-sortsel { padding-left: 5px; }
.kbr-tagclear { height: 24px; }

/* 列表行：压紧行高、收敛分隔线；选中行与悬停层区分开 */
.kbr-row { padding: 7px 6px 7px 9px; gap: 5px; border-bottom: 1px solid var(--kbr-divider); }
.kbr-row:hover { background: var(--kbr-hover); }
.kbr-row.on { background: var(--kbr-selected-bg); }
.kbr-row.on .kbr-row-title { color: var(--kbr-primary-fg); }
.kbr-row.on:hover { background: color-mix(in srgb, var(--kbr-accent) 15%, transparent); }
.kbr-row.on .kbr-row-gutter { background: var(--kbr-accent); }
.kbr-row-title { font-size: var(--kbr-fs-md); line-height: 1.45; }
.kbr-row-meta { font-size: var(--kbr-fs-sm); gap: 4px; }
.kbr-row-tags { margin-top: 1px; }
.kbr-row-tags .kbr-tag { line-height: 1.55; }
.kbr-starbtn, .kbr-readbtn, .kbr-row-actbtn { width: 23px; height: 23px; }
.kbr-row.on .kbr-starbtn, .kbr-row.on .kbr-readbtn, .kbr-row.on .kbr-row-actbtn { opacity: 1; }
.kbr-row-actions { gap: 0; }

/* 行内展开区：不再是一张小卡片，而是带左引导线的从属块 */
.kbr-row-detail {
  margin: 0 6px 8px 15px; padding: 2px 4px 6px 9px;
  border: 0; border-left: 2px solid var(--kbr-divider); border-radius: 0;
  background: transparent;
}
.kbr-detail-title { font-size: var(--kbr-fs-xs); }
.kbr-detail-text { font-size: var(--kbr-fs-md); line-height: 1.65; }
.kbr-detail-chip { background: color-mix(in srgb, var(--kbr-fg) 6%, transparent); }
.kbr-detail-chip.accent { background: var(--kbr-selected-bg); color: var(--kbr-accent); }
.kbr-assignlist { max-height: 150px; }
.kbr-assignrow { min-height: 24px; }
.kbr-assignrow input { accent-color: var(--kbr-accent); }

/* 工作台 tab：药丸 → 下划线式，少一层填充色 */
.kbr-ws-head { padding: 0 8px; gap: 2px; }
.kbr-rv-tab, .kbr-ws-tab {
  height: 30px; padding: 0 8px; border-radius: 0; background: transparent; position: relative;
}
.kbr-rv-tab:hover, .kbr-ws-tab:hover { background: transparent; color: var(--kbr-fg); }
.kbr-rv-tab:hover::after, .kbr-ws-tab:hover::after {
  content: ""; position: absolute; left: 8px; right: 8px; bottom: 0; height: 2px;
  background: var(--kbr-line); border-radius: 2px;
}
.kbr-rv-tab.on, .kbr-ws-tab.on {
  background: transparent; color: var(--kbr-accent); font-weight: 650;
  box-shadow: inset 0 -2px 0 var(--kbr-accent);
}
.kbr-rv-tab.on::after, .kbr-ws-tab.on::after { content: none; }

/* AI 带读：默认只占一条 26px 的单行工具条，点标题才展开四段式 */
.kbr-guide { border-bottom: 1px solid var(--kbr-divider); background: transparent; }
.kbr-guide-head { min-height: 26px; padding: 3px 9px; gap: 5px; }
.kbr-guide-head .kbr-ico { color: var(--kbr-accent); }
.kbr-guide-name { font-size: var(--kbr-fs-base); font-weight: 600; }
.kbr-guide-teaser { font-size: var(--kbr-fs-sm); }
.kbr-guide-head.open { border-bottom: 1px solid var(--kbr-divider); }
.kbr-guide-body { padding: 8px 10px 9px; gap: 8px; max-height: 40vh; }
.kbr-facts { gap: 7px; }
.kbr-fact-v { font-size: var(--kbr-fs-md); }

/* 划词浮条：消费 token；深色阅读器里用 dark-pdf 的 raised/fg 覆盖 */
.kbr-selbubble { background: var(--kbr-raised); border: 1px solid var(--kbr-divider); }
.kbr-selbubble-act.primary { background: var(--kbr-primary-weak); color: var(--kbr-primary-fg); }
.kbr-selbubble-act.primary:hover {
  background: color-mix(in srgb, var(--kbr-accent) 20%, transparent);
  color: var(--kbr-primary-fg);
}
.kbr-selbubble-sep { background: var(--kbr-divider); }
.kbr-selbubble .kbr-markmode.on { background: var(--kbr-selected-bg); color: var(--kbr-accent); }

/* 集合勾选弹层：行悬停用弱底，选中勾用 accent，深色下也是一套 token */
.kbr-assignrow:hover { background: var(--kbr-hover); color: var(--kbr-fg); }
.kbr-nav-input { border-color: var(--kbr-selected-line); }

/* 深色主题（DSH 全局 token 变化时）下强调文字需要更亮一档，避免小字号对比不足 */
@media (prefers-color-scheme: dark) {
  .kbr-root { --kbr-selected-bg: color-mix(in srgb, var(--kbr-accent) 16%, transparent); }
}

@media (prefers-reduced-motion: reduce) {
  .kbr-root * { animation-duration: .01ms !important; transition-duration: .01ms !important; }
}

`, `

/* ==========================================================================
 * v2 PDF 阅读器
 * ======================================================================== */
.kbr-reader2 { position: relative; }
.kbr-reader2.dark-pdf {
  --kbr-fg: #dfe5ec;
  --kbr-fg2: #b4bdc8;
  --kbr-fg3: #87929e;
  --kbr-line: rgba(255,255,255,.14);
  --kbr-line-soft: rgba(255,255,255,.09);
  --kbr-hover: rgba(255,255,255,.07);
  --kbr-active: rgba(255,255,255,.12);
  --kbr-accent: #7fa7ff;
  --kbr-accent-weak: rgba(127,167,255,.18);
  --kbr-surface: #1d2025;
  --kbr-raised: #252930;
  --kbr-sunken: #141619;
  --kbr-warn: #e0a14a;
  --kbr-danger: #ff8585;
  --kbr-ok: #62c795;
  --kbr-star: #f0b24a;
  --kbr-accent-fg: #0b1220;
  --kbr-selected-bg: color-mix(in srgb, var(--kbr-accent) 20%, transparent);
  --kbr-primary-weak: color-mix(in srgb, var(--kbr-accent) 12%, transparent);
  --kbr-primary-fg: color-mix(in srgb, var(--kbr-accent) 85%, var(--kbr-fg));
  --kbr-selected-line: color-mix(in srgb, var(--kbr-accent) 60%, transparent);
  --kbr-divider: color-mix(in srgb, var(--kbr-line) 80%, transparent);
  background: var(--kbr-sunken);
  color: var(--kbr-fg);
}
.kbr-reader2.dark-pdf .kbr-pdf-stage { background: #101215; }
.kbr-reader2.dark-pdf .kbr-pdf-toolbar { background: var(--kbr-surface); }
.kbr-reader2.dark-pdf .kbr-pdf-page { box-shadow: 0 2px 14px rgba(0,0,0,.55); }

.kbr-reader-boot { padding: 14px; gap: 10px; }
.kbr-boot-head { display: flex; align-items: center; gap: 7px; font-size: var(--kbr-fs-base); color: var(--kbr-fg2); }
.kbr-boot-page {
  flex: 1; min-height: 220px; border-radius: var(--kbr-r-md);
  background: var(--kbr-sunken); padding: 14px; overflow: hidden;
}

.kbr-pdf-toolbar {
  position: relative; flex: 0 0 auto; background: var(--kbr-surface);
  border-bottom: 1px solid var(--kbr-line);
}
.kbr-pdf-tb-row { display: flex; align-items: center; gap: 3px; padding: 4px 6px; min-width: 0; }
.kbr-pdf-tb-single { flex-wrap: nowrap; overflow: visible; }
.kbr-pdf-tb-single .kbr-pageinput { width: 34px; }
.kbr-tool-sep { flex: 0 0 auto; width: 1px; height: 16px; background: var(--kbr-line); margin: 0 1px; }
.kbr-pdf-morewrap { position: relative; display: inline-flex; flex: 0 0 auto; }
.kbr-pdf-more {
  position: absolute; right: 0; top: calc(100% + 6px); z-index: 80;
  min-width: 188px; max-width: calc(100vw - 24px); padding: 5px;
  display: flex; flex-direction: column; gap: 1px;
  background: var(--kbr-raised); border: 1px solid var(--kbr-line);
  border-radius: var(--kbr-r-md); box-shadow: var(--kbr-shadow);
  animation: kbr-pop .12s ease-out;
}
.kbr-pdf-more-item {
  display: flex; align-items: center; gap: 8px; width: 100%;
  padding: 6px 8px; border: 0; border-radius: var(--kbr-r-sm);
  background: transparent; color: var(--kbr-fg2); font: inherit;
  font-size: var(--kbr-fs-base); text-align: left; cursor: pointer; white-space: nowrap;
}
.kbr-pdf-more-item:hover { background: var(--kbr-hover); color: var(--kbr-fg); }
.kbr-pdf-more-item.on { color: var(--kbr-accent); }
.kbr-pdf-more-item span:nth-child(2) { flex: 1; min-width: 0; }
.kbr-pdf-progress { height: 2px; background: var(--kbr-line); overflow: hidden; }
.kbr-pdf-progress span { display: block; height: 100%; background: var(--kbr-accent); transition: width .18s ease; }

.kbr-pdf-stage {
  flex: 1; min-height: 0; overflow: auto; padding: 12px 10px 28px;
  background: var(--kbr-sunken); position: relative; overscroll-behavior: contain;
  scrollbar-gutter: stable;
}
.kbr-pdf-stage.scroll { padding-bottom: 40px; }
.kbr-pdf-stage.loading {
  display: flex; flex-direction: column; align-items: stretch; gap: 10px;
}
.kbr-pdf-loadhint {
  display: flex; align-items: center; justify-content: center; gap: 7px;
  font-size: var(--kbr-fs-base); color: var(--kbr-fg3);
}
.kbr-pdf-stage.pan-ready { cursor: grab; }
.kbr-pdf-stage.panning, .kbr-pdf-stage.panning * { cursor: grabbing; user-select: none; }
.kbr-pdf-stage::-webkit-scrollbar { width: 9px; height: 9px; }
.kbr-pdf-stage::-webkit-scrollbar-thumb {
  background: var(--dsw-alias-scrollbar-bg-l2, rgba(0,0,0,.2)); border-radius: 999px;
  border: 2px solid transparent; background-clip: content-box;
}

.kbr-pdf-page {
  position: relative; margin: 0 auto 14px; background: #fff;
  box-shadow: 0 1px 3px rgba(0,0,0,.16), 0 8px 28px rgba(0,0,0,.13);
  outline: 1px solid rgba(0,0,0,.07); overflow: hidden;
  contain: layout paint;
}
.kbr-pdf-stage:not(.scroll) .kbr-pdf-page { margin-bottom: 0; }
.kbr-pdf-canvas-wrap { position: absolute; inset: 0; }
.kbr-pdf-placeholder {
  position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
  color: var(--kbr-fg3); font-variant-numeric: tabular-nums; font-size: var(--kbr-fs-xs);
  background: color-mix(in srgb, var(--kbr-surface) 88%, var(--kbr-sunken));
}
.kbr-pdf-page.dark .kbr-pdf-placeholder { background: #15171a; color: rgba(255,255,255,.35); }
.kbr-pdf-canvas { display: block; width: 100%; height: 100%; }
.kbr-pdf-page.dark { background: #15171a; outline-color: rgba(255,255,255,.08); }
.kbr-pdf-page.dark .kbr-pdf-canvas {
  filter: invert(.9) hue-rotate(180deg) brightness(.92) contrast(.9);
}
.kbr-pdf-page.dark .kbr-pdf-pageno { color: rgba(255,255,255,.6); background: rgba(0,0,0,.45); }

.kbr-pdf-pageno {
  position: absolute; right: 6px; bottom: 5px; z-index: 6;
  font-size: var(--kbr-fs-xs); line-height: 1.2; color: rgba(0,0,0,.42);
  background: rgba(255,255,255,.82); padding: 0 4px; border-radius: 3px;
  pointer-events: none; font-variant-numeric: tabular-nums;
}
.kbr-pdf-loading {
  position: absolute; inset: 0; z-index: 5; display: flex;
  align-items: center; justify-content: center; color: var(--kbr-fg3);
  background: rgba(255,255,255,.55);
}
.kbr-pdf-page.dark .kbr-pdf-loading { background: rgba(0,0,0,.35); }
.kbr-pdf-loading .kbr-ico { animation: kbr-spin 1s linear infinite; }
@keyframes kbr-spin { to { transform: rotate(360deg); } }
.kbr-pdf-failure {
  position: absolute; inset: auto 8px 8px 8px; z-index: 7;
  display: flex; align-items: center; gap: 6px;
  padding: 6px 8px; border-radius: var(--kbr-r-sm);
  background: var(--kbr-danger-weak, rgba(220,38,38,.12)); color: var(--kbr-danger, #b91c1c);
  font-size: var(--kbr-fs-sm);
}

/* PDF.js TextLayer：透明文字，浏览器原生选区。 */
.kbr-pdf-text {
  position: absolute; inset: 0; overflow: clip; z-index: 2;
  text-align: initial; letter-spacing: normal; word-spacing: normal;
  text-size-adjust: none; forced-color-adjust: none;
  transform-origin: 0 0; caret-color: canvastext; line-height: 1;
  --text-scale-factor: calc(var(--total-scale-factor) * var(--min-font-size));
  --min-font-size-inv: calc(1 / var(--min-font-size));
}
.kbr-pdf-text[data-main-rotation="90"] { transform: rotate(90deg) translateY(-100%); }
.kbr-pdf-text[data-main-rotation="180"] { transform: rotate(180deg) translate(-100%, -100%); }
.kbr-pdf-text[data-main-rotation="270"] { transform: rotate(270deg) translateX(-100%); }
.kbr-pdf-text :is(span, br) {
  color: transparent; white-space: pre; cursor: text;
  transform-origin: 0 0; user-select: text; position: absolute;
}
.kbr-pdf-text > :not(.markedContent),
.kbr-pdf-text .markedContent span:not(.markedContent) {
  z-index: 1; --font-height: 0; --scale-x: 1; --rotate: 0deg;
  font-size: calc(var(--text-scale-factor) * var(--font-height));
  transform: rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv));
}
.kbr-pdf-text .markedContent { display: contents; }
.kbr-pdf-text .endOfContent {
  display: block; position: absolute; inset: 100% 0 0; z-index: 0;
  cursor: default; user-select: none;
}
.kbr-pdf-text ::selection { background: rgba(65, 118, 230, .28); }

/* 标注层在文本层下面：划词优先，点标注靠坐标命中。 */
.kbr-pdf-annot-layer { position: absolute; inset: 0; z-index: 1; pointer-events: none; }
.kbr-pdf-annot { position: absolute; inset: 0; }
.kbr-pdf-annot-rect { position: absolute; border-radius: 2px; }
.kbr-pdf-annot.highlight .kbr-pdf-annot-rect { mix-blend-mode: multiply; opacity: .58; }
.kbr-pdf-annot.highlight[data-color="yellow"] .kbr-pdf-annot-rect { background: rgba(250, 204, 21, .78); }
.kbr-pdf-annot.highlight[data-color="red"] .kbr-pdf-annot-rect { background: rgba(248, 113, 113, .62); }
.kbr-pdf-annot.highlight[data-color="green"] .kbr-pdf-annot-rect { background: rgba(74, 222, 128, .62); }
.kbr-pdf-annot.highlight[data-color="blue"] .kbr-pdf-annot-rect { background: rgba(96, 165, 250, .62); }
.kbr-pdf-annot.highlight[data-color="purple"] .kbr-pdf-annot-rect { background: rgba(192, 132, 252, .62); }
.kbr-pdf-annot.underline { mix-blend-mode: normal; }
.kbr-pdf-annot.underline .kbr-pdf-annot-rect { background: transparent; border-bottom: 2px solid; }
.kbr-pdf-annot.underline[data-color="yellow"] .kbr-pdf-annot-rect { border-bottom-color: rgba(202, 138, 4, .95); }
.kbr-pdf-annot.underline[data-color="red"] .kbr-pdf-annot-rect { border-bottom-color: rgba(220, 38, 38, .95); }
.kbr-pdf-annot.underline[data-color="green"] .kbr-pdf-annot-rect { border-bottom-color: rgba(22, 163, 74, .95); }
.kbr-pdf-annot.underline[data-color="blue"] .kbr-pdf-annot-rect { border-bottom-color: rgba(37, 99, 235, .95); }
.kbr-pdf-annot.underline[data-color="purple"] .kbr-pdf-annot-rect { border-bottom-color: rgba(147, 51, 234, .95); }
.kbr-pdf-annot.strikeout { mix-blend-mode: multiply; }
.kbr-pdf-annot.strikeout .kbr-pdf-annot-rect {
  background: linear-gradient(to bottom, transparent calc(50% - 1px), currentColor calc(50% - 1px), currentColor calc(50% + 1px), transparent calc(50% + 1px));
}
.kbr-pdf-annot.strikeout[data-color="yellow"] .kbr-pdf-annot-rect { color: rgba(202, 138, 4, .95); }
.kbr-pdf-annot.strikeout[data-color="red"] .kbr-pdf-annot-rect { color: rgba(220, 38, 38, .95); }
.kbr-pdf-annot.strikeout[data-color="green"] .kbr-pdf-annot-rect { color: rgba(22, 163, 74, .95); }
.kbr-pdf-annot.strikeout[data-color="blue"] .kbr-pdf-annot-rect { color: rgba(37, 99, 235, .95); }
.kbr-pdf-annot.strikeout[data-color="purple"] .kbr-pdf-annot-rect { color: rgba(147, 51, 234, .95); }
.kbr-pdf-annot.on .kbr-pdf-annot-rect { outline: 1.5px solid var(--kbr-accent); outline-offset: 1px; }

.kbr-pdf-mark-layer { position: absolute; inset: 0; z-index: 1; pointer-events: none; }
.kbr-pdf-mark {
  position: absolute; background: rgba(65, 118, 230, .24);
  outline: 1px solid rgba(65, 118, 230, .45); border-radius: 2px;
}
.kbr-pdf-find-layer { position: absolute; inset: 0; z-index: 1; pointer-events: none; }
.kbr-pdf-find {
  position: absolute; background: rgba(250, 204, 21, .32); border-radius: 2px;
}
.kbr-pdf-find.cur {
  background: rgba(249, 115, 22, .42);
  box-shadow: 0 0 0 1.5px rgba(249, 115, 22, .65);
}
.kbr-pdf-link-layer { position: absolute; inset: 0; z-index: 3; pointer-events: none; }
.kbr-pdf-link { position: absolute; pointer-events: auto; border-radius: 2px; }
.kbr-pdf-link:hover { background: rgba(65, 118, 230, .12); outline: 1px solid rgba(65, 118, 230, .35); }

/* 标注 popover：点纸上的高亮直接改色/写评论。 */
.kbr-pdf-pop {
  position: fixed; z-index: 90; background: var(--kbr-raised);
  border: 1px solid var(--kbr-line); border-radius: var(--kbr-r-md);
  box-shadow: var(--kbr-shadow); padding: 8px; display: flex; flex-direction: column; gap: 7px;
}
.kbr-pdf-pop-head { display: flex; align-items: center; gap: 6px; }
.kbr-pdf-pop-kind { font-size: var(--kbr-fs-sm); color: var(--kbr-fg3); }
.kbr-pdf-pop-quote {
  font-size: var(--kbr-fs-base); line-height: 1.55; color: var(--kbr-fg2);
  background: var(--kbr-sunken); border-radius: var(--kbr-r-sm);
  padding: 6px 7px; max-height: 76px; overflow: auto;
  border-left: 2px solid rgba(250, 204, 21, .9);
}
.kbr-pdf-pop-colors { display: flex; align-items: center; gap: 6px; }
.kbr-pdf-pop-note {
  width: 100%; min-height: 54px; resize: vertical; box-sizing: border-box;
  border: 1px solid var(--kbr-line); border-radius: var(--kbr-r-sm);
  background: var(--kbr-surface); color: var(--kbr-fg); font: inherit;
  font-size: var(--kbr-fs-base); line-height: 1.5; padding: 6px 7px; outline: none;
}
.kbr-pdf-pop-note:focus { border-color: var(--kbr-accent); }
.kbr-pdf-pop-foot { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }

/* 划词浮条上的标注类型切换。 */
.kbr-markmodes {
  display: inline-flex; align-items: center; gap: 1px; margin-right: 3px;
  padding-right: 4px; border-right: 1px solid var(--kbr-line);
}
.kbr-markmode {
  display: inline-flex; align-items: center; justify-content: center;
  width: 24px; height: 24px; border: 0; border-radius: var(--kbr-r-sm);
  background: transparent; color: var(--kbr-fg3); cursor: pointer;
}
.kbr-markmode:hover { background: var(--kbr-hover); color: var(--kbr-fg); }
.kbr-markmode.on { background: var(--kbr-accent-weak, rgba(59,130,246,.16)); color: var(--kbr-accent); }

.kbr-pdf-iconwrap { position: relative; display: inline-flex; }
.kbr-pdf-iconbadge {
  position: absolute; top: 0; right: 0; min-width: 14px; height: 14px;
  padding: 0 3px; border-radius: 999px; background: var(--kbr-accent);
  color: #fff; font-size: var(--kbr-fs-xs); line-height: 14px; text-align: center;
  pointer-events: none; font-variant-numeric: tabular-nums;
}
.kbr-pdf-annot-filters { padding: 0 2px 6px; }
.kbr-thumb-canvasbox { display: block; width: 100%; line-height: 0; }
.kbr-thumb-canvas { display: block; width: 100% !important; height: auto !important; }
.kbr-thumb-failed { display: flex; align-items: center; justify-content: center; width: 100%; height: 100%; color: var(--kbr-fg3); }
.kbr-thumb-mark {
  position: absolute; top: 4px; right: 4px; width: 6px; height: 6px;
  border-radius: 50%; background: #f59e0b; box-shadow: 0 0 0 1px rgba(255,255,255,.85);
}
.kbr-thumb { position: relative; }
.kbr-fallback-banner {
  display: flex; align-items: center; gap: 6px; padding: 5px 9px;
  background: rgba(245, 158, 11, .12); color: #a16207;
  border-bottom: 1px solid rgba(245, 158, 11, .28);
  font-size: var(--kbr-fs-sm); line-height: 1.4;
}
.kbr-reader2.focus .kbr-guide,
.kbr-reader2.focus .kbr-pdf-toolbar,
.kbr-reader2.focus .kbr-findbar,
.kbr-reader2.focus .kbr-thumbs,
.kbr-reader2.focus .kbr-drawer { display: none; }
.kbr-reader2.focus .kbr-pdf-stage { padding-top: 4px; }

@media (max-width: 380px) {
  .kbr-pdf-tb-row { gap: 1px; padding: 3px 4px; }
  .kbr-pdf-tb-actions { gap: 0; }
  .kbr-pdf-pop { max-width: calc(100vw - 16px); }
  .kbr-pdf-pop-foot .kbr-btn { padding-inline: 7px; }
}

.kbr-bookmarks { max-height: 82%; }
.kbr-bm-add {
  display: flex; align-items: center; gap: 6px;
  padding: 8px 8px 7px; border-bottom: 1px solid var(--kbr-line);
}
.kbr-bm-input {
  flex: 1; min-width: 0; height: 28px; padding: 0 8px;
  border: 1px solid var(--kbr-line); border-radius: var(--kbr-r-sm);
  background: var(--kbr-bg); color: var(--kbr-fg); font: inherit; font-size: var(--kbr-fs-base);
  outline: none;
}
.kbr-bm-input:focus { border-color: var(--kbr-accent); }
.kbr-bm-addbtn {
  flex: 0 0 28px; height: 28px; display: inline-flex; align-items: center; justify-content: center;
  border: 1px solid var(--kbr-line); border-radius: var(--kbr-r-sm);
  background: var(--kbr-raised); color: var(--kbr-fg2); cursor: pointer;
}
.kbr-bm-addbtn:hover { color: var(--kbr-accent); border-color: var(--kbr-accent); }
.kbr-bm-addbtn:disabled { opacity: .45; cursor: default; }
.kbr-bm-group { padding: 4px 4px 2px; }
.kbr-bm-group-title {
  padding: 4px 8px 2px; font-size: var(--kbr-fs-xs); font-weight: 600;
  color: var(--kbr-fg3); letter-spacing: .03em;
}
.kbr-bm-row { display: flex; align-items: center; gap: 2px; }
.kbr-bm-main {
  flex: 1; min-width: 0; display: flex; align-items: baseline; gap: 8px;
  padding: 5px 8px; border: 0; border-radius: var(--kbr-r-sm);
  background: transparent; color: var(--kbr-fg2); font: inherit; font-size: var(--kbr-fs-base);
  line-height: 1.45; text-align: left; cursor: pointer;
}
.kbr-bm-main:hover { background: var(--kbr-hover); color: var(--kbr-fg); }
.kbr-bm-page {
  flex: 0 0 auto; font-size: var(--kbr-fs-xs); color: var(--kbr-accent);
  font-variant-numeric: tabular-nums;
}
.kbr-bm-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kbr-bm-empty { padding: 20px 12px; color: var(--kbr-fg3); font-size: var(--kbr-fs-sm); text-align: center; line-height: 1.6; }
.kbr-bm-recent { font-size: var(--kbr-fs-sm); color: var(--kbr-fg3); }

/* ==========================================================================
 * 从本地 Zotero 迁移：3 步向导
 * ======================================================================== */
.kbr-wiz-card {
  width: min(760px, calc(100vw - 32px));
  max-height: min(86vh, 780px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--kbr-line);
  border-radius: 14px;
  background: var(--kbr-surface);
  box-shadow: 0 20px 60px rgba(15, 23, 42, .24);
}
.kbr-wiz-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 18px 10px;
  border-bottom: 1px solid var(--kbr-line-soft);
}
.kbr-wiz-title { font-size: var(--kbr-fs-lg); font-weight: 600; color: var(--kbr-fg); }
.kbr-wiz-sub { margin-top: 2px; font-size: var(--kbr-fs-sm); color: var(--kbr-fg3); }
.kbr-wiz-steps { display: flex; gap: 18px; padding: 11px 18px 0; }
.kbr-wiz-step { display: flex; align-items: center; gap: 6px; font-size: var(--kbr-fs-base); color: var(--kbr-fg3); }
.kbr-wiz-step span {
  width: 20px; height: 20px; border-radius: 50%;
  display: inline-flex; align-items: center; justify-content: center;
  border: 1px solid var(--kbr-line); background: var(--kbr-sunken);
  font-size: var(--kbr-fs-xs);
}
.kbr-wiz-step em { font-style: normal; }
.kbr-wiz-step.on { color: var(--kbr-fg); }
.kbr-wiz-step.on span { border-color: var(--kbr-accent); background: var(--kbr-accent); color: #fff; }
.kbr-wiz-step.done { color: var(--kbr-fg2); }
.kbr-wiz-body { min-height: 190px; padding: 14px 18px; overflow: auto; }
.kbr-wiz-sec { display: flex; flex-direction: column; gap: 8px; }
.kbr-wiz-label { font-size: var(--kbr-fs-base); font-weight: 600; color: var(--kbr-fg2); }
.kbr-wiz-hint { font-size: var(--kbr-fs-sm); line-height: 1.55; color: var(--kbr-fg3); }
.kbr-wiz-pathrow { display: flex; gap: 8px; }
.kbr-wiz-path { flex: 1; height: 32px; font-size: var(--kbr-fs-base); }
.kbr-wiz-stats { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 8px; }
.kbr-wiz-stat {
  display: flex; flex-direction: column; gap: 2px;
  padding: 8px 10px; border: 1px solid var(--kbr-line-soft);
  border-radius: 8px; background: var(--kbr-raised);
}
.kbr-wiz-stat b { font-size: var(--kbr-fs-lg); color: var(--kbr-fg); }
.kbr-wiz-stat span { font-size: var(--kbr-fs-sm); color: var(--kbr-fg3); }
.kbr-wiz-collhead { display: flex; gap: 14px; }
.kbr-wiz-link {
  border: 0; padding: 0; background: none; cursor: pointer;
  color: var(--kbr-accent); font-size: var(--kbr-fs-sm);
}
.kbr-wiz-colls {
  max-height: 190px; overflow: auto;
  padding: 6px 8px; border: 1px solid var(--kbr-line-soft); border-radius: 8px;
}
.kbr-wiz-coll {
  display: flex; align-items: center; gap: 7px;
  padding: 4px 6px; border-radius: 6px; cursor: pointer;
  font-size: var(--kbr-fs-base); color: var(--kbr-fg2);
}
.kbr-wiz-coll:hover { background: var(--kbr-hover); }
.kbr-wiz-coll input { margin: 0; accent-color: var(--kbr-accent); }
.kbr-wiz-coll-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kbr-wiz-coll-n { font-size: var(--kbr-fs-xs); color: var(--kbr-fg3); }
.kbr-wiz-option {
  display: flex; align-items: center; gap: 8px;
  padding: 5px 0; cursor: pointer; font-size: var(--kbr-fs-base); color: var(--kbr-fg2);
}
.kbr-wiz-option input { accent-color: var(--kbr-accent); }
.kbr-wiz-option em { font-style: normal; font-size: var(--kbr-fs-sm); color: var(--kbr-fg3); }
.kbr-wiz-progress { display: flex; flex-direction: column; gap: 6px; }
.kbr-wiz-bar { height: 8px; overflow: hidden; border-radius: 99px; background: var(--kbr-sunken); }
.kbr-wiz-bar span { display: block; height: 100%; background: var(--kbr-accent); transition: width .25s ease; }
.kbr-wiz-progressline { display: flex; justify-content: space-between; font-size: var(--kbr-fs-sm); color: var(--kbr-fg2); }
.kbr-wiz-counts { display: flex; flex-wrap: wrap; gap: 14px; font-size: var(--kbr-fs-sm); color: var(--kbr-fg2); }
.kbr-wiz-done { display: flex; align-items: center; gap: 6px; font-size: var(--kbr-fs-base); font-weight: 600; color: var(--kbr-fg); }
.kbr-wiz-foot { display: flex; justify-content: flex-end; gap: 8px; padding: 12px 18px 16px; border-top: 1px solid var(--kbr-line-soft); }
.kbr-emptywrap { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 18px 12px; }
.kbr-lib-top > .kbr-btn { margin-left: auto; flex-shrink: 0; }
@media (max-width: 520px) {
  .kbr-wiz-stats { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .kbr-wiz-card { width: calc(100vw - 16px); }
  .kbr-wiz-step em { display: none; }
}

`];

const kbrUseState = React.useState;
const kbrUseEffect = React.useEffect;
const kbrUseCallback = React.useCallback;
const kbrUseMemo = React.useMemo;
const kbrUseRef = React.useRef;

// ---------------------------------------------------------------------------
// icons — 单文件内联 SVG，跟随文字色；paths 用 "|" 分隔多条子路径。
// ---------------------------------------------------------------------------
const ICON_PATHS = {
  search: 'M10.5 3.5a7 7 0 1 0 0 14 7 7 0 0 0 0-14Z|M20.5 20.5l-4.2-4.2',
  close: 'M6 6l12 12|M18 6L6 18',
  book: 'M4 4.5h6.2a2.8 2.8 0 0 1 2.8 2.8V20a2.4 2.4 0 0 0-2.4-2H4z|M20 4.5h-6.2A2.8 2.8 0 0 0 11 7.3V20a2.4 2.4 0 0 1 2.4-2H20z',
  sparkles: 'M12 3.2l1.7 4.6 4.6 1.7-4.6 1.7L12 15.8l-1.7-4.6L5.7 9.5l4.6-1.7z|M18.6 15.2l.75 2.05 2.05.75-2.05.75-.75 2.05-.75-2.05-2.05-.75 2.05-.75z',
  chevronLeft: 'M15 5l-7 7 7 7',
  chevronRight: 'M9 5l7 7-7 7',
  chevronDown: 'M6 9.5l6 6 6-6',
  plus: 'M12 5.5v13|M5.5 12h13',
  minus: 'M5.5 12h13',
  image: 'M4.5 5h15v14h-15z|M4.5 15.2l4.4-4.4 3.4 3.4 3-3 4.2 4.2|M9.2 9.6a1.05 1.05 0 1 1-2.1 0 1.05 1.05 0 0 1 2.1 0',
  layers: 'M12 3.6l8.2 4.1-8.2 4.1L3.8 7.7z|M3.8 12l8.2 4.1 8.2-4.1|M3.8 16.3l8.2 4.1 8.2-4.1',
  translate: 'M4 6.2h9|M8.5 4.1v2.1|M11.2 6.2c0 4.1-3.1 7.2-7.2 8.3|M6.2 9.4c1 2 2.6 3.4 5.1 4.4|M13.2 20.2l3.9-10 3.9 10|M14.7 16.6h4.9',
  bulb: 'M9.4 18.2h5.2|M10.2 21h3.6|M12 3a6 6 0 0 0-3.4 10.9v2.1h6.8v-2.1A6 6 0 0 0 12 3z',
  chat: 'M20.2 12.3c0 3.9-3.6 7-8 7-.9 0-1.8-.1-2.6-.4L5 20.4l1.3-3.3A6.5 6.5 0 0 1 4.2 12.3c0-3.9 3.6-7 8-7s8 3.1 8 7z',
  copy: 'M9.2 8.8h10v10h-10z|M5 15.2V5h10',
  pencil: 'M4 20h4L18.5 9.5l-4-4L4 16z|M14 6l4 4',
  check: 'M5 12.6l4.6 4.6L19 7.4',
  refresh: 'M20.2 12a8.2 8.2 0 1 1-2.4-5.8|M20.4 4.2v4.2h-4.2',
  arrowRight: 'M4.5 12h14.4|M12.6 5.4l6.3 6.6-6.3 6.6',
  file: 'M7 3.4h6.6L18.6 8v12.6H7z|M13.4 3.4V8h5.2',
  tag: 'M4 4h6.6l9.4 9.4-6.6 6.6L4 10.6z|M8.1 8.1v.06',
  loader: 'M12 3.8a8.2 8.2 0 1 0 8.2 8.2',
  alert: 'M12 4.2l8.4 15.2H3.6z|M12 9.6v4.4|M12 16.8v.06',
  fit: 'M4 9V4.6h4.4|M20 9V4.6h-4.4|M4 15v4.4h4.4|M20 15v4.4h-4.4',
  external: 'M14 4.2h5.8V10|M19.8 4.2L11 13|M18 14.2v5.2H4.6V6h5.2',
  note: 'M6.2 4.2h11.6v15.6H6.2z|M9.2 8.4h5.6|M9.2 12h5.6|M9.2 15.6h3.4',
  highlight: 'M5.2 14.4l7.8-7.8 4.4 4.4-7.8 7.8H5.2z|M14.6 5l2.2-2.2 4.4 4.4L19 9.4|M4 20.4h16',
  quote: 'M8.6 5.2C6 5.2 4.4 7.2 4.4 9.8c0 2.4 1.5 4.2 3.8 4.2.4 0 .8 0 1.1-.2-.4 2.3-2 3.9-4 4.6M17.6 5.2c-2.6 0-4.2 2-4.2 4.6 0 2.4 1.5 4.2 3.8 4.2.4 0 .8 0 1.1-.2-.4 2.3-2 3.9-4 4.6',
  trash: 'M4.8 6.6h14.4|M9.4 6.6V4.4h5.2v2.2|M6.8 6.6l1 13.2h8.4l1-13.2',
  scroll: 'M9.2 4.4h9.4v12.2H9.2z|M4.6 8.2v11.4h9.4|M11.8 7.6h4.2|M11.8 10.2h4.2|M11.8 12.8h2.8',
  star: 'M12 3.6l2.7 5.6 6.1 .9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z',
  toc: 'M4.4 6.2h3v2.2h-3z|M4.4 11h3v2.2h-3z|M4.4 15.8h3v2.2h-3z|M10 7.2h9.4|M10 12h9.4|M10 16.8h9.4',
  grid: 'M4.5 4.5h5.4v5.4H4.5z|M14.1 4.5h5.4v5.4h-5.4z|M4.5 14.1h5.4v5.4H4.5z|M14.1 14.1h5.4v5.4h-5.4z',
  eye: 'M2.8 12S6.4 5.6 12 5.6 21.2 12 21.2 12 17.6 18.4 12 18.4 2.8 12 2.8 12z|M12 9.3a2.7 2.7 0 1 0 0 5.4 2.7 2.7 0 0 0 0-5.4z',
  link: 'M10.2 13.8a3.8 3.8 0 0 0 5.4 0l2.6-2.6a3.8 3.8 0 0 0-5.4-5.4l-1.2 1.2|M13.8 10.2a3.8 3.8 0 0 0-5.4 0l-2.6 2.6a3.8 3.8 0 0 0 5.4 5.4l1.2-1.2',
  download: 'M12 3.8v10.4|M7.6 10.4l4.4 4.4 4.4-4.4|M4.6 19.4h14.8',
  fitPage: 'M5 4.5h14v15H5z|M5 9h14|M9 4.5v4.5|M15 4.5v4.5',
  rotate: 'M20 12a8 8 0 1 1-2.35-5.65|M20.4 3.6v5h-5',
  bookmark: 'M6 4.5h12v15l-6-4-6 4z',
  more: 'M6 12h.01|M12 12h.01|M18 12h.01',
  folder: 'M3.4 6.6h6.2l1.8 2.2h9.2v9.4H3.4z',
  folderPlus: 'M3.4 6.6h6.2l1.8 2.2h9.2v9.4H3.4z|M12 12.1v4.6|M9.7 14.4h4.6',
  funnel: 'M4.2 5.4h15.6l-6.1 7v5.4l-3.4 1.8v-7.2z',
  collection: 'M3.6 6.4h6l1.7 2.1h9.1v9.9H3.6z|M7.4 12.3h6.2|M7.4 15.2h4.2',
  moon: 'M20.2 14.6A8.6 8.6 0 0 1 9.4 3.8 8.6 8.6 0 1 0 20.2 14.6z',
  sun: 'M12 8.2a3.8 3.8 0 1 0 0 7.6 3.8 3.8 0 0 0 0-7.6z|M12 2.6v2|M12 19.4v2|M4.6 12h-2|M21.4 12h-2|M6.3 6.3l1.4 1.4|M16.3 16.3l1.4 1.4|M17.7 6.3l-1.4 1.4|M7.7 16.3l-1.4 1.4',
  underline: 'M7 4.5v6a5 5 0 0 0 10 0v-6|M5.5 20h13',
  strike: 'M5 12h14|M7.5 8.2C7.9 6.2 9.8 5 12 5c2.6 0 4.5 1.4 4.5 3.6|M16.5 15.8C16.1 17.8 14.2 19 12 19c-2.6 0-4.5-1.4-4.5-3.6'
};

function Icon({ name, size = 14, className, style }) {
  const d = ICON_PATHS[name];
  if (!d) return null;
  return h('svg', {
    className: className ? `kbr-ico ${className}` : 'kbr-ico',
    width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
    'aria-hidden': 'true', focusable: 'false', style,
  }, d.split('|').map((path, index) => h('path', { key: index, d: path })));
}

function tFactory(localeId) {
  const dict = MESSAGES[localeId] || MESSAGES.zh;
  return (key) => dict[key] ?? MESSAGES.zh[key] ?? key;
}

function currentLocaleId(locale) {
  try { return locale?.current?.() ?? 'zh'; } catch { return 'zh'; }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function envelopeData(body) {
  if (!isRecord(body)) return undefined;
  if (body.ok === false) {
    const error = body.error;
    const message = typeof error === 'string' ? error : error?.message;
    const err = new Error(message || '请求失败');
    // 保留 Host 的错误码（not_found / import_running / ai_unavailable…），
    // 调用方靠它分支；以前只有 postJson 带 code，GET 错误全成了裸 Error。
    if (error && typeof error === 'object') err.code = error.code;
    throw err;
  }
  return body.data;
}

async function getJson(url) {
  const response = await fetch(url, { cache: 'no-store' });
  const body = await response.json().catch(() => undefined);
  // 先判状态码再解信封：非 2xx 的 {ok:false,error} 不能走 envelopeData 的
  // 通用异常路径，否则错误码会丢，UI 也没法按 not_found 等分支。
  if (!response.ok) {
    const error = body?.error;
    const err = new Error((typeof error === 'string' ? error : error?.message) || `HTTP ${response.status}`);
    if (error && typeof error === 'object') err.code = error.code;
    throw err;
  }
  return envelopeData(body);
}

async function postJson(url, payload) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload || {}),
    cache: 'no-store',
  });
  const body = await response.json().catch(() => undefined);
  const error = body?.error;
  const err = new Error(error?.message || `HTTP ${response.status}`);
  err.code = error?.code;
  if (!response.ok) throw err;
  return envelopeData(body);
}

// PATCH / DELETE 也要走同一个信封解析，所以从 postJson 里把请求体抽出来。
// 写方法一律带 JSON content-type：Host 侧的 CSRF 闸门要求写接口必须是
// application/json，DELETE 虽然没 body 也一样要带，否则直接 415。
/** 复制文本：统一返回 Promise，调用方必须 await/catch（writeText 是异步的）。 */
async function copyToClipboard(text) {
  const value = String(text == null ? '' : text);
  if (typeof navigator === 'undefined' || !navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
    throw new Error('clipboard unavailable');
  }
  await navigator.clipboard.writeText(value);
  return true;
}

async function requestJson(url, options) {
  const opts = options || {};
  const method = opts.method || 'GET';
  const init = { method, cache: 'no-store' };
  if (method !== 'GET' && method !== 'HEAD') {
    init.headers = { 'content-type': 'application/json' };
  }
  if (opts.body !== undefined) {
    init.body = JSON.stringify(opts.body);
  }
  const response = await fetch(url, init);
  const body = await response.json().catch(() => undefined);
  const error = body?.error;
  const err = new Error(error?.message || 'HTTP ' + response.status);
  err.code = error?.code;
  if (!response.ok) throw err;
  return envelopeData(body);
}
function paperAddress(id) {
  return ADDRESS_PREFIX + String(id).split('/').map(encodeURIComponent).join('/');
}

function parsePaperAddress(address) {
  if (typeof address !== 'string' || !address.startsWith(ADDRESS_PREFIX)) return null;
  const end = address.search(/[?#]/);
  const rest = address.slice(ADDRESS_PREFIX.length, end === -1 ? undefined : end);
  if (!rest) return null;
  try { return rest.split('/').map(decodeURIComponent).join('/'); } catch { return null; }
}

// localStorage 统一入口：新前缀 dsh-lectero:*；读不到时回退旧前缀
// dsh-kb-reader:*，并在第一次读到的时候把旧值复制到新 key（不删旧值）。
// 老用户的书签、阅读偏好、续读进度因此无损迁移。
const STORAGE_PREFIX = 'dsh-lectero:';
const LEGACY_STORAGE_PREFIX = 'dsh-kb-reader:';

function readStorage(suffix) {
  try {
    const store = window.localStorage;
    if (!store) return null;
    const current = store.getItem(STORAGE_PREFIX + suffix);
    if (current != null) return current;
    const legacy = store.getItem(LEGACY_STORAGE_PREFIX + suffix);
    if (legacy == null) return null;
    try { store.setItem(STORAGE_PREFIX + suffix, legacy); } catch { /* 配额满也先用旧值 */ }
    return legacy;
  } catch { return null; }
}

function writeStorage(suffix, value) {
  try { window.localStorage?.setItem(STORAGE_PREFIX + suffix, String(value)); } catch { /* 隐私模式/配额满：静默降级 */ }
}

// 阅读进度先落 localStorage：老版 Host 还不认识 setPage 时也不至于丢进度，
// 新版 Host 一上线就自然接管（服务器值优先，本地值只补空缺）。
const PROGRESS_SUFFIX = 'progress';

function readProgressMap(raw) {
  try {
    const parsed = raw ? JSON.parse(raw) : null;
    return isRecord(parsed) ? parsed : {};
  } catch { return {}; }
}

function readLocalProgress() {
  try {
    const store = window.localStorage;
    if (!store) return {};
    const current = readProgressMap(store.getItem(STORAGE_PREFIX + PROGRESS_SUFFIX));
    // 新旧两份都读，按 at 取更新的：只复制不合并会丢掉旧版本里另一批论文的进度。
    const legacy = readProgressMap(store.getItem(LEGACY_STORAGE_PREFIX + PROGRESS_SUFFIX));
    const merged = { ...legacy, ...current };
    for (const [id, value] of Object.entries(legacy)) {
      const newer = current[id];
      if (newer && Number(newer.at) >= Number(value?.at)) merged[id] = newer;
    }
    if (Object.keys(merged).length > 0) {
      try { store.setItem(STORAGE_PREFIX + PROGRESS_SUFFIX, JSON.stringify(merged)); } catch { /* ignore */ }
    }
    return merged;
  } catch { return {}; }
}

function writeLocalProgress(id, page) {
  if (!id) return;
  const value = Number(page);
  if (!Number.isFinite(value) || value < 1) return;
  try {
    const all = readLocalProgress();
    all[id] = { page: Math.floor(value), at: Date.now() };
    writeStorage(PROGRESS_SUFFIX, JSON.stringify(all));
  } catch { /* 隐私模式/配额满：静默降级到服务器侧 */ }
}

function dayKey() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** 每天稳定的“今日一篇”；salt 用于“换一篇”。 */
function todayPick(papers, salt) {
  if (!papers || papers.length === 0) return null;
  const seed = Array.from(dayKey()).reduce((sum, ch) => sum + ch.charCodeAt(0), 0) + (Number(salt) || 0);
  const unread = papers.filter((paper) => !paper.read);
  const pool = unread.length > 0 ? unread : papers;
  return pool[Math.abs(seed) % pool.length];
}

/**
 * 笔记里的作者是 "Crampin, S." 这种「姓, 名缩写」的形态。直接 join(', ')
 * 会得到 "Crampin, S., Hess, H. H."，逗号层级完全糊掉，读起来像六个人。
 * 这里把单位翻转成 "S. Crampin" 再用「；」分隔，人名边界就清楚了。
 */
function formatAuthor(name) {
  const text = String(name == null ? '' : name).trim().replace(/^["']|["']$/g, '').trim();
  if (!text) return '';
  const comma = text.indexOf(',');
  if (comma <= 0) return text;
  const surname = text.slice(0, comma).trim();
  const given = text.slice(comma + 1).trim();
  if (!given || !surname) return text;
  // 已有明确连字符复合名 / 机构名（含空格过多）时保持原样。
  if (surname.split(/\s+/).length > 2) return text;
  return `${given} ${surname}`;
}

/**
 * 旧版 Host 用 `split(',')` 解析 `authors: ["Crampin, S."]`，把引号内的逗号
 * 也切了，于是数组变成 `['"Crampin', 'S."']`（大量条目命中）。
 * 这里做一次防御性修复：若某项引号不成对，说明整串被切碎过 —— 先拼回去，
 * 再按「引号外的逗号」重新切分。这样新旧 Host 都能显示正确的人名。
 */
function repairAuthors(list) {
  const raw = list.map((item) => String(item == null ? '' : item));
  const isBroken = raw.some((item) => {
    const quotes = (item.match(/"/g) || []).length;
    return quotes % 2 === 1;
  });
  if (!isBroken) return raw;
  const text = raw.join(', ');
  const parts = [];
  let buffer = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"') { quoted = !quoted; buffer += ch; continue; }
    if (ch === ',' && !quoted) { parts.push(buffer); buffer = ''; continue; }
    buffer += ch;
  }
  parts.push(buffer);
  return parts.map((item) => item.trim()).filter(Boolean);
}

function authorsText(authors, max) {
  const limit = Number(max) || 3;
  const list = Array.isArray(authors) ? authors : (typeof authors === 'string' ? [authors] : []);
  const names = repairAuthors(list).map(formatAuthor).filter(Boolean);
  if (!names.length) return '';
  const shown = names.slice(0, limit);
  return shown.join('；');
}

function truncate(value, max) {
  const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, Math.max(1, max - 1))}…` : text;
}

/** 观测元素宽度（null 表示尚未测量）。 */
function useElementWidth(ref, token) {
  // `token` 让调用方在"被量元素刚挂载"时触发一次重新测量：
  // 首帧 ref.current 可能是 null（元素还没渲染），若依赖只有 ref，
  // 这个 effect 就再也不会跑，宽度会永远停在 null。
  const [width, setWidth] = kbrUseState(null);
  kbrUseEffect(() => {
    const node = ref.current;
    if (!node) return undefined;
    const measure = () => {
      const next = node.clientWidth;
      if (next > 0) setWidth(next);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      if (typeof window !== 'undefined') window.addEventListener('resize', measure);
      return () => { if (typeof window !== 'undefined') window.removeEventListener('resize', measure); };
    }
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref, token]);
  return width;
}

function KbrButton({ children, icon, variant, size, ...rest }) {
  const classes = ['kbr-btn'];
  if (variant) classes.push(variant);
  if (size) classes.push(size);
  return h('button', { type: 'button', className: classes.join(' '), ...rest },
    icon ? h(Icon, { name: icon, size: 13 }) : null,
    children);
}

function KbrIconButton({ icon, label, active, size, ...rest }) {
  // 只接受数字尺寸：误传 variant（如 'sm'）会让 svg 的 width 变成非法值，
  // 浏览器退回 100% 宽，图标就会撑满整块。
  const px = typeof size === 'number' && size > 0 ? size : 15;
  return h('button', {
    type: 'button', className: `kbr-iconbtn${active ? ' on' : ''}`,
    title: label, 'aria-label': label, ...rest,
  }, h(Icon, { name: icon, size: px }));
}

function KbrEmpty({ icon, title, hint }) {
  return h('div', { className: 'kbr-empty' },
    h(Icon, { name: icon || 'book', size: 26 }),
    h('div', { className: 'kbr-empty-t' }, title),
    hint ? h('div', { className: 'kbr-empty-h' }, hint) : null);
}

function KbrSkeleton({ rows }) {
  const count = Number(rows) || 6;
  const items = [];
  for (let index = 0; index < count; index += 1) {
    items.push(h('div', { className: 'kbr-skel-row', key: index },
      h('div', { className: 'kbr-skel-inner' },
        h('div', { className: 'kbr-skel-bar', style: { height: 11, width: `${72 - (index % 3) * 9}%` } }),
        h('div', { className: 'kbr-skel-bar', style: { height: 9, width: `${44 + (index % 2) * 12}%` } })),
    ));
  }
  return h('div', { className: 'kbr-skel' }, items);
}

function KbrError({ children }) {
  if (!children) return null;
  return h('div', { className: 'kbr-error', role: 'alert' },
    h(Icon, { name: 'alert', size: 13 }),
    h('span', null, children));
}

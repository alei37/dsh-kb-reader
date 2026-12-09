# READER-V3-PLAN — 先对照开源阅读器，再决定下一步

> 状态：规划 + V3.0 已实施（2026-12-09 凌晨）。
> 输入：v2 的验收记录（`docs/READER-V2.md`）、Zotero Reader、PDF.js viewer、
> Sioyek、Okular、SumatraPDF、MuPDF 的官方文档/源码。
> 约束：不重启 DSH；Host `index.js` / `lib/**` 冻结；知识库只读；
> 340 / 400 / 620px 侧栏；PDF.js 6.3.289；无网络依赖。

## 1. 结论先行

v2 已经把**渲染层**做对了：PDF.js canvas、真 TextLayer、多矩形标注、目录/链接/
缩略图/查找/连续滚动都有。继续加“PDF 功能”收益递减。

真正落后于开源阅读器的是**读长文时的方向感与召回**：

1. 跳到目录/搜索结果/链接之后，没有低成本的“回到刚才”。
2. 没有命名书签；页码是物理页，不是论文印刷页码。
3. 目录在 300+ 条时没有筛选；标注没有上一处/下一处。
4. 没有命令面板；340px 下所有功能都挤在工具条图标里。
5. 主题是整页 `invert()`，图表/照片会一起反色。
6. 恢复阅读位置只到“页 + 缩放”，没有精确滚动偏移。

因此 V3 的主线不是 spread/presentation/OCR，而是：

> **Orientation & Recall first**（方向感与召回），
> 然后是 **Search/Annotation ergonomics**，最后才是 **Theme/Accessibility**。

## 2. 方法

- 只选有官方文档或可核对源码的开源项目，不凭印象列功能。
- 以“窄侧栏（340–620px）+ 学术 PDF + 客户端 only”为约束打分。
- 每个候选按 `用户价值 × 2 - 实现成本 - 回归风险` 排序；低于 0 不做。
- 先做能验证、能回滚的薄切片；每个切片必须有真机验收口径。

## 3. 对照矩阵

图例：● 有；◐ 部分/有前提；— 无；N/A 不适用。  
“v2” 是本次改造前的状态；“V3.0” 是本次已落地。

| 能力 | PDF.js viewer | Zotero 7 | Sioyek | Okular | SumatraPDF | v2 | V3.0 |
|---|---|---|---|---|---|---|---|
| canvas + 真文本层 | ● | ● | ● | ● | ● | ● | ● |
| 单页 / 连续滚动 | ● | ● | ● | ● | ● | ● | ● |
| 目录 + 当前节高亮 | ● | ● | ● | ● | ● | ● | ● |
| 目录筛选 | — | ◐ | ● | ◐ | ● | — | **●** |
| 缩略图 | ● | ● | — | ● | ● | ● | ● |
| 链接 / 内部 dest | ● | ● | ● | ● | ● | ● | ● |
| 后退/前进历史 | ● | ● | ● | ● | ● | — | **◐ 最近位置** |
| 命名书签 | — | ◐ | ● | ● | ● | — | **● localStorage** |
| 页码标签（xii / A-3） | ● | ● | ◐ | ● | ● | — | **◐ 跳转/显示** |
| 页内 + 全文查找 | ● | ● | ● | ● | ● | ● | ● |
| 大小写/整词/变音选项 | ● | ◐ | ◐ | ◐ | — | — | — |
| 标注：高亮/下划线/删除线 | ● | ● | ◐ | ● | ● | ● | ● |
| 标注：ink/text/area | ● | ● | — | ● | ● | — | — |
| 标注清单 + 筛选 | ◐ | ● | ● | ● | ● | ● | ● |
| 标注上一处/下一处 | — | ● | ● | ● | ● | — | — |
| 标注锁定模式 | — | ● | — | — | — | — | — |
| 标注 → 笔记/引用 | — | ● | — | ◐ | ◐ | ● | ● |
| 页面/链接 hover 预览 | — | ● | ● | ◐ | ● | — | — |
| 命令面板 | — | — | ● | — | ● | — | — |
| 深色主题保护图片 | ◐ | ● | ● | ● | ● | ◐ 整页反色 | ◐ |
| 精确恢复滚动位置 | ◐ | ● | ● | ● | ● | ◐ 页+缩放 | ◐ |
| 多文档 tab | — | ● | — | — | ● | ● DSH tab | ● |
| 无障碍（结构树/焦点） | ● | ● | — | ● | ● | ◐ | ◐ |
| spread / presentation | ● | ◐ | ● | ● | ● | — | **故意不做** |

来源见文末。Zotero 的 reader 本身是 PDF.js fork，因此两列相近但不等同；
“—”只表示本次查到的官方资料没有该能力，不等于绝对不存在。

## 4. 差距排序

| 候选 | 价值 | 成本 | 风险 | 分数 | 决策 |
|---|---:|---:|---:|---:|---|
| 命名书签 + 最近位置 | 5 | 2 | 1 | 7 | **V3.0 已做** |
| 目录筛选 | 3 | 1 | 1 | 4 | **V3.0 已做** |
| 页码标签跳转 | 4 | 2 | 1 | 5 | **V3.0 已做（只做跳转/标题）** |
| 命令面板（`>`/`%`/`$`/`*`） | 5 | 3 | 1 | 6 | V3.1 首选 |
| 标注上一处/下一处 | 4 | 1 | 1 | 6 | V3.1 |
| 精确恢复滚动位置 | 4 | 1 | 1 | 6 | V3.1 |
| 查找大小写/整词 | 3 | 2 | 2 | 2 | V3.1 后 |
| 链接/引用 hover 预览 | 5 | 4 | 3 | 3 | V3.2 |
| 深色主题保护图片 | 4 | 3 | 2 | 3 | V3.2 |
| 无障碍结构树/焦点 | 4 | 4 | 3 | 1 | V3.2 |
| spread / presentation | 2 | 3 | 2 | -1 | 不做（窄侧栏） |
| OCR / ink / 表单 / 同步 | 3 | 5 | 5 | -4 | 不做 |

## 5. 路线图

### V3.0 — Orientation & Recall（本次已实施）

- **命名书签**：每篇 `localStorage` 独立 key；输入名字、留空则 `pN`；
  重复页更新标签；最多 40 条；删除；badge 计数。
- **最近位置**：每次跳页记录来源页，最多 6 条；与书签同浮层，不占常驻侧栏。
- **页码标签**：`doc.getPageLabels()` 加载；页输入框显示印刷标签，
  接受 `iv` / `A-3` / 物理页号；无效输入回退。
- **目录筛选**：目录浮层加输入框，按标题过滤，显示 `可见/总数`；
  Escape 先清筛选再关面板；当前节仍高亮。

验收：

1. 同页重复添加书签不产生第二条；刷新/重开同一浏览器仍在。
2. 从 p1 跳到 p3，再打开书签浮层能看到“最近位置 p1”，点回去。
3. 有 page labels 的 PDF 输入 `iv` 能到第 4 页；无 labels 时按数字。
4. 目录 300 条时输入关键字只剩匹配项，清空恢复。
5. 340px 下工具栏不横向溢出，书签/目录浮层不超出 stage。
6. `npm run check` 全绿；不重启 DSH。

### V3.1 — One palette, fewer icons

- `Ctrl/Cmd+K` 命令面板：`>` 命令、`%` 目录、`$` 书签、`*` 标注。
- 上一处/下一处标注；`Alt+←/→` 历史。
- 精确恢复 `{page, scrollTop, scale, scrollMode}`。
- 命令面板只做“执行”，不替代工具条；340px 下先验证焦点/滚动。

### V3.2 — Academic reading polish

- 内部链接 hover 预览：目标页低分辨率 canvas + 5–10 个缓存；PDF.js client-only。
- 深色主题按页面/图像做亮度探测，避免整页反色。
- 查找大小写/整词；无障碍 focus trap、结构树基线。

### 不做（明确）

spread、presentation、OCR、ink/自由手写、表单、PDF 写回、跨设备同步、
全文翻译重排。理由：窄侧栏收益低，或需要 Host/后端改动，违背本轮约束。

## 6. 风险与对策

| 风险 | 对策 |
|---|---|
| 书签存 localStorage，换浏览器丢失 | 明示“本机书签”；V3.1 可加 JSON 导出/导入 |
| page labels 与物理页混用导致进度/标注错位 | 存储/标注/进度永远用物理页；label 只做显示与输入解析 |
| 命令面板抢输入框快捷键 | 只在 reader root 内、非 input/textarea/contentEditable 时打开 |
| hover 预览渲染过多页 | LRU 5–10，低 scale，滚动/切页取消 |
| 整页反色伤图 | 不做全页 invert 的“增强”，先探测再决定 |
| 340px 工具条继续变长 | V3.1 优先命令面板，新增功能不再默认加图标 |

## 7. 参考（官方文档/源码）

- Zotero PDF Reader: https://www.zotero.org/support/pdf_reader
- Zotero 7 reader / dark mode / tabs: https://www.zotero.org/blog/zotero-7/
- Zotero keyboard: https://www.zotero.org/support/kb/keyboard_shortcuts
- Zotero reader sidebar: https://github.com/zotero/reader/tree/master/src/common/components/sidebar
- Zotero page transform: https://github.com/zotero/reader/blob/master/src/pdf/page.js
- PDF.js viewer: https://github.com/mozilla/pdf.js/blob/v6.3.289/web/pdf_viewer.js
- PDF.js history: https://github.com/mozilla/pdf.js/blob/v6.3.289/web/pdf_history.js
- PDF.js outline: https://github.com/mozilla/pdf.js/blob/v6.3.289/web/pdf_outline_viewer.js
- PDF.js thumbnails: https://github.com/mozilla/pdf.js/blob/v6.3.289/web/pdf_thumbnail_viewer.js
- PDF.js find controller/bar: https://github.com/mozilla/pdf.js/blob/v6.3.289/web/pdf_find_controller.js
- PDF.js page labels API: https://github.com/mozilla/pdf.js/blob/v6.3.289/src/display/api.js
- Sioyek usage: https://sioyek-documentation.readthedocs.io/en/latest/usage.html
- Sioyek commands: https://sioyek-documentation.readthedocs.io/en/latest/commands.html
- Sioyek source (local DB): https://github.com/ahrm/sioyek
- Okular navigation: https://docs.kde.org/trunk_kf6/en/okular/okular/navigating.html
- Okular bookmarks: https://docs.kde.org/trunk_kf6/en/okular/okular/bookmark-management.html
- Okular annotations: https://docs.kde.org/trunk_kf6/en/okular/okular/annotations.html
- Sumatra command palette: https://www.sumatrapdfreader.org/docs/Command-Palette
- Sumatra favorites: https://www.sumatrapdfreader.org/docs/Managing-favorites
- Sumatra page info: https://www.sumatrapdfreader.org/docs/Page-info
- Sumatra citation hover: https://www.sumatrapdfreader.org/docs/Citation-hover-preview
- Sumatra find: https://www.sumatrapdfreader.org/docs/Finding-text
- Sumatra view modes: https://www.sumatrapdfreader.org/docs/Viewing-modes
- MuPDF tools: https://mupdf.readthedocs.io/en/latest/tools/mupdf-gl.html
## 8. V3.0 实施记录（2026-12-09 凌晨）

代码：

- `src/client/parts/44-reader-bookmarks.js`：`readBookmarks` / `writeBookmarks`、
  `BookmarkPanel`；按 paper 的 `dsh-kb-reader:bookmarks:<id>` 存 localStorage；
  同页更新而不是重复；最多 40 条；最近位置最多 6 条。
- `src/client/parts/43-reader-v2.js`：`pageLabels` 状态与 `doc.getPageLabels()`；
  `pageLabelAt` / `resolvePageLabel`；`PdfPageInput` 显示/接受印刷标签；
  `goto` 记录最近位置；书签浮层、badge、`b` 快捷键、Escape 关闭。
- `src/client/parts/37-outline.js`：目录标题筛选；`可见/总数`；Escape 先清筛选再关闭。
- `src/client/parts/10-shared.js`：bookmark 图标、i18n、浮层/筛选样式。

测试：

- `scripts/test-reader-v2.mjs` 新增加载 43/44 的纯函数断言：
  `pageLabelAt`（有/无标签）、`resolvePageLabel`（label/数字/无效）、
  `readBookmarks`（排序、去重、坏页丢弃）、`writeBookmarks`。
- `npm run check` 全绿（build / verify / render-smoke / Host tests / AI parse）。

真机（DSH，不重启）：

- 书签：添加 `intro` 后 localStorage 出现
  `[{"page":1,"label":"intro",...}]`；从 p1 跳到 p3 后最近位置有 2 条；
  点书签回到 p1；浮层关闭。
- 页码：页输入 title 为 `1 · 1/9`，输入 `2` 到 p2；输入无效 `xii`
  回退到当前页（样本文献 labels 为数字，未覆盖罗马页真机）。
- 目录：2 条目录筛选 `ref` 后剩 1 条，计数 `1/2`，清空恢复 2。
- 340px 容器：toolbar `clientWidth=scrollWidth=340`，actions 一行高 35px；
  书签浮层宽 324px，stage 331px，未溢出。
- 构建：`client.js` 336,539 bytes（本次最终构建后复核）。

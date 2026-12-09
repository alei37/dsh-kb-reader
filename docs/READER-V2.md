# 论文阅读器 v2：从「页图 + 词框」到 PDF 原生阅读

> 状态：**实现完成，真机验收 + code review 通过（2026-12-08 夜至 12-09 凌晨）**。0.4.0 起插件更名为 Lectero（`dsh-lectero`），路由/前缀/tab id 见 `docs/CONTRACT.md`；本文保留设计、边界与验收口径，实现细节以代码为准。
> 验收记录见文末第 10 节。

## 0. 一句话

把现在「150dpi 页图 + pdftotext 词框」的仿 PDF 阅读器，换成 **PDF.js 原生渲染**：
任意缩放都清晰、划词就是 PDF 真文本、目录/链接/查找来自 PDF 本身、标注直接落在页面上。
现有文献库、标注、笔记、检索、矩阵、带读卡片全部保留。

## 1. 硬约束

1. **不重启用户的 DSH**。Host 侧 `index.js` / `lib/**` 冻结，不新增 Host 路由；所有改动只发生在 Client bundle（`client.js` + 新增 `client.pdf.js` chunk）。
   - Client 插件由 DSH 的 `@deepseek-ai/dsh-client-hmr` 监听 `client.js` 的 mtime/ctime/size；重建后已在打开的页面里自动换载。
   - 新 chunk 通过 `require.async('./client.pdf.js')` 按当前 graph revision 加载，Host 的 `/plugins/<pkg>/<chunk>?rev=` 路由原生支持。
2. **文献库只读**。PDF、`_raw/text`、`_raw/figures`、笔记 Markdown 都不写；标注/笔记/进度仍只写 `${DSH_HOME}/lectero/state.json`。
3. **340px 侧栏可用**，400px 为主场景，620px 宽屏增强；浅色/深色都要能用。
4. **保留旧页图模式作为 fallback**：PDF.js 不可用、PDF 损坏、老 Host 或缺 PDF 时自动退回 v1 阅读器，而不是白屏。
5. **不引入网络依赖**：PDF.js 从当前 DSH 安装的 document-preview 构建中提取并随插件分发，离线可用。

## 2. 现状诊断

| # | 问题 | 影响 |
|---|---|---|
| 1 | 页面是 150dpi PNG，缩放靠 CSS 拉伸 | 200% 以上糊，400% 只是放大像素 |
| 2 | 文本层来自 `pdftotext -bbox` 词框 | 双栏、扫描件、旋转页选词漂移；复制顺序可能乱 |
| 3 | 目录是从文本页猜的小节标题 | 没有 PDF 原生 outline；层级和页码会错 |
| 4 | 查找只搜当前页词框；全文只是按页列命中 | 命中高亮不精确，跨页跳转后不知道落在哪 |
| 5 | 连续滚动把全部页图铺开，词层只装 ±1 页 | 200 页论文内存高、滚动卡、缩放后全部重排 |
| 6 | 标注只有单矩形、只有高亮 | 跨行划线只框住首尾；不能下划线/删除线；页面上不能直接改评论 |
| 7 | 没有键盘快捷键、fit page、旋转、夜间 PDF | 和 Zotero 的手感差一截 |
| 8 | 阅读 tab 标题是 paper id；`multiple` 未开 | 打开第二篇会复用/覆盖，标签分不清 |

## 3. 目标体验（Zotero parity）

| 能力 | v1 | v2 |
|---|---|---|
| 页面渲染 | 150dpi `<img>` | PDF.js canvas，按 `devicePixelRatio × zoom` 重渲染 |
| 文本层 | pdftotext 词框 | PDF.js `TextLayer`，真文本、真选区 |
| 缩放 | 位图 CSS 拉伸 | 50–400% 重渲染；fit width / fit page |
| 连续滚动 | 全页图 + 惰性图 | 虚拟化：只渲染可视页 ±1；shell 占位稳定滚动条 |
| 目录 | 文本启发式 | PDF `getOutline()`，解析 dest → 页码；无 outline 时回退旧接口 |
| 查找 | 当前页词框 / 全文按页 | 当前页原生文本命中高亮；整篇命中列页 + 跳转定位 |
| 标注 | 单矩形高亮 | 多矩形（跨行）、highlight/underline/strikeout、页面内 popover 改色/评论/删除 |
| 标注清单 | 底部抽屉 | 抽屉 + 类型/颜色/本页筛选，页码分组，复制/导出 |
| 链接 | 无 | PDF Link 注释层：外链新开，内部 dest 跳页 |
| 键盘 | 只有左右/± | ←/→、PgUp/PgDn、Home/End、+/-、0、Ctrl/Cmd+F、Esc、f、d |
| 主题 | 跟随 DSH | 增加「夜间 PDF」反色，标注颜色不被反色 |
| 多文档 | 一个阅读 tab | 每篇独立 tab + 标题；关闭后重开恢复 zoom/模式 |
| 进度 | 页码 | 页码 + 百分比；连续滚动滚动反推当前页 |

## 4. 架构

```
client.js（HMR entry，单 factory）
├─ 10-shared          tokens / CSS / icons / i18n
├─ 20-library         清单
├─ 35-review          检索 / 矩阵
├─ 36-notes           摘录与笔记
├─ 40-reader.js       v1 页图阅读器（改名 LegacyReaderPanel，作 fallback）
├─ 41-pdf-engine.js   PDF.js chunk 加载、文档缓存、坐标/目录/搜索/链接
├─ 42-pdf-page.js     PdfPageView：canvas + textLayer + link/annotation/find overlay
├─ 43-reader-v2.js    ReaderPanel 选择器 + PdfReaderPanel + 工具栏/舞台/popover
└─ 90-app.js          两个右栏 tab 注册（阅读 tab 开 multiple）
```

### 4.1 PDF.js chunk

- 来源：DSH 自带 `@deepseek-ai/dsh-client-ui-sidebar-documentpreview/lib/client.pdf.js`（PDF.js 6.3.289，Apache-2.0，内含 worker 与 cmaps）。
- 提取为 `vendor/client.pdf.js`，只保留：
  - PDF.js 主体 + 内嵌 worker；
  - `globalThis.pdfjsLib = {...}`；
  - `openPdf(bytes, signal, reportFailure)`（内嵌 worker、AbortSignal、失败上报）。
- 增加 `exports.openPdf`；注册 id 改为 `dsh-lectero`、`chunk: 'client.pdf.js'`。
- 构建时复制到包根 `client.pdf.js`；`package.json.files` 增加它。
- 懒加载：第一次打开有 PDF 的论文才拉 6.8MB；加载后 `globalThis.pdfjsLib` 常驻。

### 4.2 文档缓存

- `acquireDoc(id)`：fetch `/papers/:id/pdf` → `Uint8Array` → `openPdf`；返回 `{document, dispose}`。
- 模块级 LRU 2 篇；refcount 归零后延迟 60s dispose，切 tab/关 tab 再开不重新下载。
- 失败：`AbortController` 清理，回退 v1 阅读器并提示。

### 4.3 页面渲染

`PdfPageView`：

1. `doc.getPage(n)` → `getViewport({scale, rotation})`；shell 宽高 = viewport CSS 尺寸。
2. canvas backing = viewport × `min(devicePixelRatio, 2)`，总像素上限 32M；超出则降 DPR，保证不崩。
3. `page.render({canvasContext, viewport, transform:[dpr,0,0,dpr,0,0]})`，卸载/缩放时 `task.cancel()`。
4. `new pdfjsLib.TextLayer({textContentSource: page.streamTextContent({includeMarkedContent:true}), container, viewport})`，容器 class `textLayer`，设置 `--total-scale-factor` / `--scale-round-x/y`。
5. 链接层：`page.getAnnotations()` 里 `subtype==='Link'`，`viewport.convertToViewportRectangle` 定位；外链 `target=_blank`，内部 dest 解析页码后 `goto`。
6. 标注/查找层在 canvas 与 textLayer 之间，`pointer-events:none`；文本层在上，保证划词不被挡。
7. 点击命中：`mouseup` 若没有非折叠选区，命中检测页面内标注矩形 → 打开 popover；这样既能划词，也能点标注。

连续模式：

- 所有页先渲染 shell（尺寸来自 pageSizes 预扫描），`IntersectionObserver` rootMargin 200% 决定是否实例化 canvas/text。
- 只渲染可视页 ±1；离开视口 3 页后卸载 canvas/text，保留 shell。
- 滚动反推当前页用 `requestAnimationFrame` 节流；切换单页/连续不改下游页码逻辑。
- 缩放时记录当前页相对滚动位置，重排后恢复。

### 4.4 坐标

- 对外 `bbox` 保持 v1 的 72dpi 左上角 `{xMin,yMin,xMax,yMax}`，新增 `rects:[...]`（跨行多矩形）与 `mark:'highlight'|'underline'|'strikeout'`。
- 存储：`bbox` 整体塞进 Host 现有 `POST /annotations` 的 `bbox` 字段（Host 原样保存，无需改协议）。
- 转换：
  - PDF 坐标（左下原点）→ CSS：`viewport.convertToViewportPoint(x, pageHeight - y)`。
  - CSS → PDF：`viewport.convertToPdfPoint(cssX, cssY)`，再翻回左上 `y = pageHeight - pdfY`。
  - 旋转页：对矩形四角分别转换后取 min/max，0/90/180/270 都正确。
- 选区：`Range.getClientRects()` → 每行一个矩形 → 扣掉页面左上 → 除 scale → 转 PDF 左上坐标；`quote = selection.toString()`。

### 4.5 标注交互

- 划词浮条：颜色行（黄/红/绿/蓝/紫）+ 类型切换（高亮/下划线/删除线）；点颜色即保存，不再二次确认。
- 页面 popover：点已有标注 → 浮层显示引文、颜色、评论框、复制引用、删除；改色/改评论走现有 PATCH。
- 底部抽屉：保留，增加「全部 / 标注 / 笔记 / 本页」与颜色筛选；按页分组；点击页码跳页；导出 Markdown 带类型。
- 同一页同一句重复标注仍按 Host 语义视为改色；多矩形不参与判等。

### 4.6 查找

- 当前页：`page.getTextContent()` 拼文本，大小写不敏感匹配；命中矩形由 text item transform + viewport 计算；全部命中淡黄，当前命中橙色并 `scrollIntoView`。
- 整篇：v2 有 PDF.js 文档时直接用客户端逐页 `getTextContent()` 扫描（并发 4，上限 100 页命中；实际按 `doc.numPages` 全扫），这样不依赖运行中 Host 是否已有 `/find` 路由；没有 PDF.js 文档时才回退 `GET /papers/:id/find`。
- 点命中页 → `goto(page)`，并在该页用原生文本重新定位首个命中。
- 客户端扫描同时记录 `hasText`，用于区分「全文没有匹配」与「这篇没有可检索文本」。
- 结果里显示页码 + 片段 + 次数；无命中/无文本分别提示。

### 4.7 目录 / 缩略图 / 链接

- 目录：`doc.getOutline()` 递归展开，解析 `dest`（string → `getDestination`，ref → `getPageIndex`），输出 `{level,title,page}`；无 outline 时回退 `/papers/:id/outline`。当前节高亮。
- 缩略图：v2 用 PDF.js 小 canvas 渲染（`PdfThumb`，可见项才画），不依赖 Host `/thumb`；加当前页高亮与「有标注」小圆点。v1 fallback 仍走 Host `/thumb`。
- 链接：上面 4.3 第 5 条。

### 4.8 多标签 / 状态

- 阅读 tab 注册 `multiple: true`，每篇独立；`openPaper(id,page,title)` 把标题带进 tab params。
- 去掉 `keepMounted`（避免多篇 PDF 常驻内存）；阅读偏好存 localStorage：
  `{zoomMode, zoomPct, scrollMode, dark, rotation, focus}`，按 paper id 恢复。
- 续读进度仍走 `/state` + localStorage 双写。

## 5. 不做 / 边界

- 不做 PDF 编辑、表单填写、签名、OCR、全文翻译重排、跨设备同步。
- 不新增 Host 端点、不改 Host 数据模型、不写文献库。
- 不做双页 spread（时间不够；连续滚动已覆盖主要场景）。
- 不做自由手写/图片区域标注（v2 只做文本标注三种类型）。
- 不在中间会话注入 DOM；`[pN]` 点击跳页仍受 DSH 渲染限制。

## 6. 里程碑（目标时间，允许前后浮动）

| 时间 | 交付 |
|---|---|
| 23:00–23:30 | 计划、基线、PDF.js chunk 提取与独立 harness 验证 |
| 23:30–01:00 | `41-pdf-engine` + `42-pdf-page`：文档加载、canvas、TextLayer、坐标、链接 |
| 01:00–02:30 | `43-reader-v2`：工具栏、单页/连续、缩放/fit、目录、缩略图、查找、键盘 |
| 02:30–04:30 | 标注 v2：多矩形、三种类型、页面 popover、抽屉筛选、导出 |
| 04:30–05:30 | 夜间 PDF、旋转、多标签、偏好、legacy fallback、加载/错误态 |
| 05:30–07:00 | 单测、legacy smoke、真实 DSH headless E2E、修复 |
| 07:00–08:00 | 340/400/620 浅色/深色视觉回归、文案/空态打磨 |
| 08:00–09:00 | 全量检查、文档、交接说明 |

## 7. 验收

1. `npm run build`：`client.js` + `client.pdf.js` 生成，`node --check` 通过。
2. `npm run check`：verify / legacy smoke / host tests 全绿。
3. 新增 helper 单测：坐标转换（0/90/180/270）、多矩形、outline 解析、页文本查找。
4. 真实 DSH（不重启）：
   - 打开有 PDF 的论文 → canvas 出现、textLayer 有 span；
   - 缩放 200% → canvas 像素尺寸变化，文字仍清晰；
   - 划词 → 颜色 → 刷新后标注仍在；
   - 目录/查找/缩略图/夜间/旋转/键盘可用；
   - 关闭重开 → 恢复页码、zoom、模式；
   - 两篇论文 → 两个 tab，标题正确；
   - 340/400/620 宽、浅/深色截图无溢出。
5. 失败路径：无 PDF → 摘要视图；PDF 坏 → legacy 页图 + 提示；chunk 加载失败 → legacy。

## 8. 风险与对策

| 风险 | 对策 |
|---|---|
| 6.8MB chunk 首次加载慢 | 懒加载 + 只在有 PDF 时；加载中 skeleton；缓存常驻 |
| PDF.js API 与 DSH 版本漂移 | 固定提取版本 6.3.289；独立 harness 先验证；不依赖 DSH 运行时导出 |
| CSP 拦 blob worker | document-preview 同款方案已在同页跑通；E2E 验证 |
| 多标签内存 | 去掉 keepMounted、LRU 2、离屏卸载 canvas |
| Host 冻结导致协议不够 | bbox 原样透传；所有新字段塞 bbox；不新增端点 |
| 旧标注坐标不兼容 | 旧 bbox 与 v2 都是 72dpi 左上；统一转换函数兼容单矩形 |
| 回归影响清单/矩阵 | 只改阅读 tab 注册与阅读器；运行全套 legacy 测试 |

## 9. 交付物

- `vendor/client.pdf.js`（构建输入）
- `client.pdf.js`（构建产物，包根）
- `src/client/parts/41-pdf-engine.js`、`42-pdf-page.js`、`43-reader-v2.js`
- 改写的 `40-reader.js`（legacy 命名）、`90-app.js`、`10-shared.js`（icon/CSS/i18n）
- `docs/READER-V2.md`、`README.md`、`THIRD_PARTY_NOTICES.md`
- 真机 headless E2E 记录（见第 10 节；未额外提交依赖真实 token 的脚本）

## 10. 验收记录（2026-12-08 夜，真实 DSH，不重启）

### 10.1 构建 / 回归

- `npm run build`：`client.js` 336,539 bytes；`client.pdf.js` 6,782,211 bytes。
- `npm run verify`：passed。
- `node scripts/render-smoke.mjs`：passed（测试环境没有 `require.async`，自动走 legacy；说明 v1 fallback 未回归）。
- `npm run check`：build / verify / render-smoke / host smoke / AI parse 全绿。

### 10.2 真机数据

- DSH：`http://127.0.0.1:3081`，最新 token 由 `~/.dsh/web-url` 读取；headless Chrome 真实登录。
- 样本文献：`2006-bianco-shear-wave-splitting-changes-associated-`（9 页，PDF 可用）。
- 首屏：`.kbr-pdf-canvas` 1 个，`.kbr-pdf-text span` 146 个；页面宽 597px，舞台宽 629px，zoom 73%。
- 缩放：点两次「放大」→ 125%，pageW 1020、canvasW 1019、scrollW 1040；「适应宽度」回 597。
- 文字层：`Range` 选中 4 个 span（`setStartBefore` / `setEndAfter`）→ 浮条出现 → 点绿色 → 1 条标注、3 个矩形；刷新/重开后标注仍在。
- 旋转 90°：页面 588×454，选区/标注仍落在文字上；再旋转回 0°。
- 查找：本页 `Figure` → 1/1 处匹配；全文 `splitting` → 命中 8 页（p1–p8），点第二条跳到 p2，页内高亮 10 处。
- 目录：PDF outline 2 条（ACKNOWLEDGMENTS / REFERENCES），点击跳到 p8 并自动收起。
- 缩略图：9 个小 canvas 全部渲染（88×113），点 p3 跳页。
- 连续滚动：9 页 shell 全铺，滚到 35% 当前页自动变 4；在第 8 页切连续会先滚到第 8 页。
- 多标签：新标签页 → 文献库 → 第二篇，两个 tab 标题分别为两篇论文标题；第二篇独立加载。
- 宽度：340 / 400 / 620px 下两行工具栏 `scrollWidth === clientWidth`；340px 下查找条、抽屉筛选条也不横向溢出。
- 夜间：根/舞台/工具栏/页面背景均切换为深色；正文反色后可读。
- 抽屉：全部/标注/笔记/本页 + 五色筛选；标注评论保存后 `GET /annotations` 能读到 note。
- 控制台：只出现浏览器 `ResizeObserver loop completed with undelivered notifications`（已加 `scrollbar-gutter: stable` 与状态去重，仍偶发；非产品错误）；无 React/PDF.js 异常。

### 10.3 运行中 Host 的兼容性

- 运行中的 Host 是冻结版本：`/papers/:id/pdf`、`/annotations`、`/notes`、`/outline`、`/state` 可用；`/papers/:id/find` 与 `/papers/:id/thumb` 返回「未知路由」。
- 因此 v2 刻意不依赖这两个路由：全文用 PDF.js 客户端扫描，缩略图用 PDF.js 小 canvas；已验证在冻结 Host 上完整可用。

### 10.4 Code review（2026-12-09 凌晨）

一轮逐文件 review 后修掉的高价值问题：

1. **划词浮条真机失效**：上一轮清理未使用的 `markMode` 时把 `PdfPageView` 的解构也删了，`buildSelection` 里 `mark: markMode` 直接 ReferenceError。真实鼠标拖选有选区、但浮条不出现；已恢复 prop，并用 CDP 真实 mousePressed/mouseMoved/mouseReleased 复测浮条出现。
2. **PDF 链接协议**：`PdfLinkLayer` 只允许 http(s)/mailto/tel/ftp，拦掉 `javascript:`/`data:` 与相对路径；`readPdfLinks` 侧也只收 http(s)。
3. **页自身旋转 / CropBox**：PDF.js `getViewport` 默认 `rotation=page.rotate`，传 `0` 会抹掉页固有旋转；新增 `totalPageRotation(page,user)`，页面/缩略图/查找统一使用。坐标翻转的基准改用 `viewport.viewBox[3]`，兼容 yMin≠0 的 CropBox。
4. **跨页选区**：连续模式下原判断用 `&&`，选区跨页时仍可能通过；改为整段 `commonAncestor` 与 focus 都在本页才接受，避免把两页文字记到一页 bbox。
5. **切论文竞态**：annotation/note/translation 的旧请求晚到会覆盖新论文数据；加 `currentIdRef` 守卫；related 也加了。
6. **离屏页内存**：之前 `visible=false` 只停止渲染但 canvas/text DOM 还在；现在离屏页只保留 shell + 页码占位，canvas/TextLayer/overlay 真正卸载，回到视口再挂。
7. **搜索语义**：把 `-` 与空白一起归一化，`shear wave` 能命中 `Shear-wave`；新增纯函数单测覆盖英文整词、中文子串、跨 text item、同行矩形合并、CropBox 翻转、页旋转。
8. **查找横向跳动**：`scrollIntoView({block:'center'})` 会连横向一起滚，100% 缩放下搜右侧命中会把页面标题推出左边；改为只垂直居中，仅当命中横向超出视口才动 `scrollLeft`。
9. **快捷键抢占**：Ctrl/Cmd+D、Ctrl+Home 等会被阅读器当 `d`/`Home`；除 Ctrl/Cmd+F 外，带修饰键直接返回。
10. **摘要视图筛选**：无 PDF 的摘要视图也渲染了标注筛选条，但数据没有走筛选；移除该视图的筛选条。
11. **缓存/健壮性**：PDF 加载失败时归还 acquire 的 ref，避免条目永远 `refs>0`；页尺寸扫描加 promise 去重与失败重试；Markdown 导出对 authors 非数组做保护。
12. **关闭浮层**：缩放/旋转/切换连续/适应时清掉选区与标注 popover，避免旧坐标浮层残留。
13. **连续滚动预加载**：IntersectionObserver 的 root 改为 stage。用默认 viewport 时页面被 stage 的 `overflow:auto` 裁掉，rootMargin 不起作用，实测连续模式只剩当前 1 页 canvas；改后 9 页论文首屏预加载 3 页、滚动中 4 页，翻页不再每页闪 spinner。

验证：`node scripts/test-reader-v2.mjs` 覆盖上述坐标/搜索/旋转；`npm run check` 全绿；真实 DSH 拖选浮条、340px 容器、夜间、缩略图、查找、多标签复测通过。

### 10.5 全文搜索性能与结果可读性（2026-12-09 凌晨）

- **每页 compact 文本只拼一次**：新增 `PDF_SEARCH_INDEX` WeakMap，按 items 数组缓存字符表/整词边界；同一页第二次搜索不再重建，全文反复搜同一篇明显省 CPU。缓存随 textCache 和 items 数组一起被 GC，不额外持有文档。
- **扫描进度与取消**：`searchPdfPaper` 增加 `onProgress` 与 `AbortSignal`；FindBar 显示 `扫描 12/200 页`；关闭查找条会 abort，后台不再继续扫完整篇。1000 页文档每 4 页才 setState 一次，避免进度本身造成渲染风暴。
- **结果片段空格**：PDF.js 会把标题拆成 `FA S T` / `T R A C K` 这种排版空格。新增 `normalizeSnippetText` 只合并「3 段以上、每段 1–2 个字母」的 token，再用字距/行高判断词间空格；标题现在显示 `FAST TRACK PAPER`，正文词间也不会粘在一起。
- **当前页结果高亮**：全文结果行增加 `.on` 状态，跳到某页后对应行高亮，长列表里知道自己在哪一页。
- **测试**：`scripts/test-reader-v2.mjs` 增加整篇搜索进度/跨页命中/abort、链接协议、片段空格（英文/中文/字距标题）、CropBox、页旋转断言。

验证：`npm run check` 全绿；真机全文 `splitting` 显示 8 页命中、片段 `FAST TRACK PAPER ...`，扫描中可见进度。

### 10.6 交互重构：Zotero 手感（0.3.0，2026-12-09 下午）

目标不是再加功能，而是把「读长文」的连续动作做顺：默认连续滚动、缩放不丢位置、
键盘/拖拽能用、工具条不再占两行。

**修掉的 Bug**

- `PdfReaderPanel` 把 `kbrUseState(() => readReaderPrefs(id))` 当成对象用，
  `prefs.zoomMode` 永远是 `undefined`，单篇偏好从来没生效过。改为
  `const [prefs] = …`。
- `ReaderBody` 的 key 原来是 `${id}:${page}:${title}`，tab 参数里的页码一变
  整棵阅读器卸载重建：画布闪、滚动位置丢。改为 key 只用论文 id，页码变化在
  `PdfReaderPanel` 内用 `initialPageJump` + `goto(initialPage)` 处理。
- 续读/首次带页码打开时，页码状态变了但连续滚动没有滚过去：加
  `pendingScrollPageRef`，等 doc + 页 shell 就绪后再落位（实测打开即停在
  保存的第 2 页，视口中心也是第 2 页）。

**全局偏好**

- `dsh-lectero:reader:global` 存 `{scrollMode, zoomMode, zoomPct, dark}`，
  所有论文共用；单篇 key 只留 `{rotation, focus}`。
- `scrollMode` 默认 `true`；旧版本写在单篇 key 里的缩放字段作为迁移来源，
  全局字段优先。

**连续滚动与缩放**

- 页位置缓存 `pageTopsRef`（offsetTop/Left/Width/Height），缩放/旋转/页数/
  pageSizes 变化后 rAF 重新量一次；滚动时 `pageAtOffset` 二分找当前页，
  `requestAnimationFrame` 节流，不再每次 scroll 逐页 `getBoundingClientRect()`。
- `Ctrl/Cmd + 滚轮`：stage 上原生非 passive wheel 监听，`preventDefault`
  后按档位缩放；缩放前记录鼠标所在页的相对比例（`captureScrollAnchor`），
  重排后用 `scrollTargetForAnchor` 还原 scrollTop/scrollLeft。旋转同理。
  实测 72%→75% 锚点漂移 0.0004，旋转 0°→90° 漂移 0.001（页内比例）。
- 放大后 `Space` + 左键拖拽平移：keydown/keyup 维护 space 状态，mousedown
  记录起点，mousemove 直接改 scrollLeft/Top；实测拖 140×220px，滚动量一致。
- `PdfPageView` 用 `React.memo`（测试渲染器的极简 React 没有 memo 时自动退回），
  父级用 `annotationsByPage` Map 和 `handleSelect/handleBlank/openAnnotation/goto`
  稳定回调，避免页码变化重渲染整篇 9 页。

**工具条与划词浮条**

- 工具栏单行 37px：目录、上一页/页码/下一页、缩小/百分比/放大、查找、标注抽屉
  （带数量 badge）、`···`。`···` 弹层放连续/单页、适应宽度/页面、旋转、
  夜间、专注、缩略图、书签、相关论文、原 PDF；Escape/点外部关闭。
- 删除 stage 的 `onMouseDown -> root.focus()`（会打断拖选）。键盘改为两层：
  root 内事件走 root 的 onKeyDown；阅读器可见且焦点不在输入框时，document
  兜底（先点工具栏按钮再按方向键也能用）。连续模式下 ↑/↓ 滚 16%、
  PgUp/PgDn 滚 90%，不再要求先点进画布。
- `BubbleColors + BubbleMenu` 两个 fixed 浮层合并为 `PdfSelectionBubble`：
  一个 340×65 的两行浮条，上排 3 种标记 + 5 色，下排翻译/问 AI/记笔记/复制；
  旧组件保留给 v1 阅读器。

**验证**

- 单测新增：`nextZoomStep`、`pageAtOffset` 二分、`captureScrollAnchor` ↔
  `scrollTargetForAnchor` 往返、`mergeReaderPrefs`（连续默认开、全局优先、
  旧字段迁移）、`initialPageJump`、全局 prefs 读写。
- render-smoke 新增：PDF 工具栏只有一行、`···` 至少 9 项且点击会回调、
  合并浮条只有一层且 5 色/4 动作/3 标记，点色与点动作都触发回调。
- 真机（DSH 3080，headless Chrome，注入本机 auth cookie）：
  - 首开连续模式：`kbr-pdf-stage scroll`，9 页 shell / 3 个 canvas 预载，
    工具条 1 行 37px，`dsh-lectero:reader:global` 写入 `scrollMode:true`；
  - 连续滚动 50% → 页码 1→5；Ctrl+滚轮 72%→75% 锚点漂移 0.0004；
  - 真实输入（CDP Input，不是合成事件）：先在 PDF 里点一下，activeElement 从聊天输入框
    变成 PDF 页，按住 Space 出 `pan-ready`，拖 -120/-180px 后 scrollTop +180、
    scrollLeft +101（横向已到上限被夹住），`panning` 生效、拖拽过程中选区长度 0，
    松手后 `pan-ready/panning` 清除。焦点还在聊天输入框时 Space 不进平移——
    这是故意留给输入的；
  - `Ctrl/Cmd + 滚轮` 用真实输入复测：72% → 100%，同时 `devicePixelRatio` 保持 1，
    证明浏览器整页缩放被 `preventDefault` 挡住；
  - 划词：浮条 328×65、2 行、5 色、4 动作，点红色后 badge 4→5；
  - `···` 菜单 10 项、188×327 落在 340px 侧栏内；Escape/再点关闭；
  - 340px 容器工具条 `clientWidth=scrollWidth=340`；
  - 查找 `splitting` → 1/9 处匹配；标注点击弹 popover；书签/缩略图从 `···`
    正常打开；旋转 90° 后仍停在同一页同一比例。
- `npm run check` 全绿；`client.js` 由 336,539 → 359,176 bytes。

### 10.7 文献分类与集合（0.3.1，2026-12-09 晚）

目标：把清单从「一条按年份排的列表」变成 Zotero 那种按课题找文献的入口，同时
不碰只读文献库。

**数据模型（Host，`state.json`）**

- `collections: [{id,name,parentId,color,createdAt}]` 是树；`parentId:null` 为根。
- `collectionItems: {[collectionId]: string[]}` 是多对多：一篇论文可同时进多个集合。
- 旧 `state.json` 没有这两个字段时按空数组/空对象加载；`normalizeCollections`
  会丢掉空名、重复 id，并把「父级不存在」的节点降级成根，避免树渲染成孤儿。
- 纯函数/方法：`createCollection`（Host 生成 id、非法父级降级为根）、
  `updateCollection`（只改请求里出现的字段；改名/移动/改色）、
  `isCollectionDescendant`（移动前的环检查）、`deleteCollection`（级联删子树 +
  对应 item 映射，**不删文献**）、`assignPaperCollections`（全量替换 / add / remove
  三种语义）、`collectionCounts`。

**HTTP**

- `GET /collections` → `{collections,items,counts}`（一次拿全，导航不用二次请求）。
- `POST /collections` / `PATCH /collections` / `DELETE /collections?id=` /
  `POST /collections/assign`；写接口沿用统一 CSRF 闸门与信封。
- 错误语义：空名 400；父级/集合/论文不存在 404；把集合移到自己后代下 400
  （在写之前拦，避免 state 静默回退让前端误以为成功）。

**客户端**

- `LibraryPanel` 重写为：搜索 → 分类导航（可折叠）→ 今日一篇 → 排序/分组 →
  分组清单。导航区四段：智能视图、我的集合（树 + 新建/重命名/两步删除）、
  文献库文件夹树（`notePath` 目录自动生成、默认收起、每层带子树计数）、
  常用标签云（频次 top16、多选 AND、行内标签也可点）。
- 面包屑：窄侧栏收起导航后显示当前分类路径（集合显示祖先链，目录显示逐级路径，
  标签追加在末尾），右侧是当前结果数；导航开关是 `分类⌄` 按钮。
- 响应式：`ResizeObserver` 量实际宽度，<520px 加 `.narrow` 并自动收起导航；
  用户手动点过开关后不再跟宽度抢。窄栏导航顺序改为 智能视图 → 集合 → 标签 →
  文件夹（最长的文件夹树排最后），宽栏两列网格。
- 列表：排序（年份新→旧 / 旧→新 / 最近阅读 / 标题 / 第一作者，最近阅读用
  `/state.progress.at`）、分组开关循环 年→目录→无；`PAGE_ROWS=120` 分批。
- 行内：`.kbr-collectbtn` 就地展开集合勾选框（走 `assign/collections` 全量替换，
  勾一下即最终归属，可选「新建集合并加入」）；`.kbr-previewbtn` 展开摘要预览
  （摘要、完整作者、期刊年份、已关联集合、可点标签），不用开 PDF。
- 集合变更都乐观更新本地树；失败 `notify` 报错，不把界面留在半改状态。

**验证**

- `scripts/test-host.mjs` 新增：空库 GET、创建父子集合、空名/父级不存在、
  改名、环移动 400、assign 全量/add/remove、未知论文/集合 404、删父级联子
  级且文献仍在、旧 `state.json` 兼容、脏数据（重复 id/空名/飞掉的 parentId/
  重复 paperId）清洗。
- `scripts/render-smoke.mjs` 新增：5 个智能视图、文件夹树与集合树渲染、
  按在读/未读/集合/子集合/目录/标签过滤、排序与分组循环、行内归类勾选框、
  摘要预览、集合新建/重命名/两步删除的宿主调用。
- 真机（DSH 3080 + 真实 `lib/routes.js` 通过 CDP Fetch 注入集合请求）：
  新建「野外数据」→ PATCH 改名「野外数据-2024」→ 行内勾选把论文加入集合
  （`state.collectionItems[cid]=[paperId]`）→ 点集合过滤剩 1 篇、面包屑
  「野外数据-2024 1 篇」→ 目录过滤 53 篇、标签过滤 16 篇、年份升序首行 1964、
  分组按目录 7 组、摘要预览可读 → 400px 窄栏自动收起导航且面包屑可点 →
  两步删除集合后 `BackendAfterDelete` 为空。请求日志：
  GET/POST/PATCH `/collections`、POST `/collections/assign`、DELETE 全部 200。

### 10.8 侧栏打磨与清单/阅读器状态同步（0.3.2，2026-12-09 晚）

**信息密度与层级**

- 右键栏适配 380–600px：搜索框/导航按钮/排序器统一 26–28px 高；导航去掉外框卡片，
  改用低对比底色 + 行选中条（`box-shadow: inset 2px 0 0 var(--kbr-accent)`），
  行间只有一条 `--kbr-divider`；今日推荐降为轻提示；行内摘要预览去掉嵌套卡片，
  改为左引导线；工作台/审阅 tab 从药丸改为下划线式。
- 列表行：7px/9px 内边距、标题两行、作者年份一行、标签一行；未读/在读/已读/核心
  仍用左侧 gutter 的四种状态色，不额外加边框。

**GuideCard 紧凑条**

- 「AI 带读」默认收起为 26px 单行（icon + 标题 + 首句摘要 + caret），高度实测 27px
  （工具栏 37px），`aria-expanded=false`；只有点击整条标题栏才展开正文（facts /
  相关论文 / 生成入口），展开后可再点一次收起。展开体 max-height 40vh，避免长内容
  把正文顶到看不见。

**状态同步（kbrBus）**

- `10-shared.js` 提供极简事件总线 `createKbrBus()`：`on(listener) -> dispose`、
  `emit(kind, payload)`，**不带状态**，只负责跨 tab 通知。
- `90-app.js` 的 face 在 Host 成功后 emit：`setRead` → `read {id, read}`、
  `setProgress` → `progress {id, page, at}`、`toggleShelf` → `star {paperId, starred}`
  （progress 失败也 emit，让清单从本地缓存兜底）。
- `20-library.js` 常驻订阅：`read` 改行状态、`progress` 按 `at` 防乱序更新进度徽标、
  `star` 改星标；`openedId` 用模块级变量记住刚打开的论文，切 tab 回来仍高亮。
- `43-reader-v2.js` 反向订阅同一篇的 `read/star`；`···` 菜单新增「标记已读 /
  取消已读」「标为核心参考 / 取消核心参考」，成功后才改本地状态并 `notify`。
  阅读器里翻页 700ms 节流写 Host，切回清单直接能看到「读到 N / M」。
- 真机验证：打开一篇未读 PDF → 翻两页 → 切清单看到「读到 2 / 31」且该行选中 →
  回阅读器用 `···` 标记已读 + 核心参考 → 再切清单该行同时带 `done` 与 `starred`。

**对比度（token 化）**

- 新增/统一 token：`--kbr-star`、`--kbr-accent-fg`、`--kbr-primary-weak`、
  `--kbr-primary-fg`、`--kbr-selected-bg`、`--kbr-selected-line`、`--kbr-divider`；
  `.dark-pdf` 对 star/accent-fg/selected-bg 单独覆盖。
- 实测（CMAL 风格相对亮度，含半透明背景逐层合成）：浅色导航选中态 7.16:1、
  划词浮条普通动作 5.80:1 / 主动作 7.57:1；深色（`prefers-color-scheme: dark`
  与 `.dark-pdf`）导航选中态 6.65:1、浮条 7.68:1 / 5.47:1、勾选弹层提示 7.36:1、
  输入框文字 15.03:1，均达到 WCAG AA 正文 4.5:1。

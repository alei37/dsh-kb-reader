# Lectero

> `dsh-lectero` · 中文入口名 **文献库**。给 DSH 右侧栏加一层「AI 带读 + 划词可溯原文 + 证据矩阵 + 随手记笔记」的皮。

**在 DSH 原生右侧栏里读你已经整理好的文献库，并把读到的东西记下来**——不是又一个文献管理器，也不是代写工具，而是给你现有的 `~/dsh/knowledge_base` 加一层「AI 带读 + 划词可溯原文 + 证据矩阵 + 随手记笔记」的皮肤。

定位很明确：**帮你把文献读进去、把想法留下来**。综述仍然是你自己写，插件只保证两件事——你读到的每一句都能回到原文那一页，你想到的每一句都不会丢在某个 PDF 阅读器里。

设计定稿见 [`docs/INTERACTION.md`](docs/INTERACTION.md)，Host/Client 边界见 [`docs/CONTRACT.md`](docs/CONTRACT.md)；V3 对照 Zotero/PDF.js/Sioyek/Okular/Sumatra 的规划见 [`docs/READER-V3-PLAN.md`](docs/READER-V3-PLAN.md)。

## 两个 tab：一个挑读记，一个读原文

| tab | 解决的问题 |
|---|---|
| **文献库** | 挑、读、记都在这：清单 / 检索 / 矩阵 / 笔记四个视图横切 |
| **论文阅读** | 这一页到底怎么说的（PDF.js 原生渲染 + 真文本层 + 目录/链接/查找 + 连续滚动 + 划词标注 + 划词翻译） |

侧栏只有一张入口卡。**「文献库」里四个视图共享一条顶部切换条**，检索与矩阵还共享同一份选区：

- **清单**——623 篇里挑一篇：搜索、筛选 chips、今日推荐、续读进度。

- **检索**——跨全部 12,701 页做 BM25 全文排序，命中精确到页，一篇一篇「加入选区」。
- **矩阵**——一行一篇、一列一字段的证据矩阵。15 个字段随便勾（年份 / 第一作者 / 方法 / 数据类型 / 可靠性 / 口径 / 结论摘要…），四个预设一键切换。勾了行就只导出那几篇，没勾就导出全量；MD / CSV / BibTeX 直接进剪贴板。
- **摘录与笔记**——读的时候留下的都在这里：标注（划过的句子）与笔记（自己写的话）混排，能按类型和颜色筛，能搜正文 / 引文 / 标签，点页码直接跳回原文那一页。

四个视图放一个 tab 里，是因为它们本来就是同一个动作的四个步骤：找一篇（清单）→ 找那句话（检索）→ 摆成表（矩阵）→ 记下来（笔记）。拆成两个 tab，只会让人先花时间想「该点哪个」。

笔记存的是**你自己写的话**，不是 AI 生成的段落。每条自动钉住三样东西：`paperId`、页码、你划的那句原文。半年后回来只看到「这段说得对」也还能找回原句——这才是笔记和摘录的区别。

## 为什么不是 Agentero / PaperDesk / Zotero 插件

它们都要你把 PDF 导入**它们自己的库**，而你的库已经有 623 条结构化笔记、545 个 DOI、484 篇的原文文本页与 150 dpi 渲染页、以及一整套 `source:`/`id`/`## 渲染页核对表` 的纪律。再建一个平行库只会割裂。这个插件只做一件事：**就地把库里的论文投到右侧栏读，再把读到的变成能写的材料**。

从开源社区借的思路（都验证过再采用的）：

- **证据矩阵**（Zotero + Better Notes、Obsidian Dataview 的 literature matrix、PRISMA evidence table）→ 矩阵面板
- **引文雪球**（Wohlin 的 backward/forward snowballing，ResearchRabbit / Litmaps）→ `/review/snowball`，吃笔记里已有的 `related` 边
- **BibTeX 导出**（Zotero + Better BibTeX）→ 库内 authors 已是 `Surname, Given`，可直接当 author 字段
- **划词即出处**（Zotero / Hypothesis 的 annotation 模型）→ 笔记必须带 `paperId + page + quote` 三件套，页码可点回原文
- **标注的颜色不是语义**（Zotero 只给有限几种颜色）→ 五个色块就够，颜色只是「我自己挑的那个标记」，真正的含义写在评论里
- **目录与连续滚动**（Zotero / sioyek 的 PDF 阅读器手感）→ 目录读 PDF outline，连续滚动按可视页惰性挂 canvas，不重排 PDF
- **临界摘要 + 自己的话**（Zettelkasten 的 literature note 传统）→ 笔记面板里「原文引文」与「你的话」分两栏显示，不许混成一段

## 形态（原生 DSH 布局，非新页面）

```
┌─────────────────────────────┬──────────────────────────┐
│  DSH 中间：正常聊天会话       │ DSH 右侧栏（原生 tab）    │
│                             │ [文献库][论文阅读]      │
│  AI: …引用可带 [p3]          │  ‹ 3/14 ›  − 100% +       │
│                             │  [pNN.png 原页 + 词层]    │
│  ← 划词「丢回对话」进这里     │  划词 → 翻译/解释/问AI    │
│                             │  带读卡片(顶部可折叠)      │
└─────────────────────────────┴──────────────────────────┘
```

- 「文献库」tab → 清单视图：搜索、筛选 chips（全部 / 在读 / 未读 / 有 PDF / 核心，带计数）、今日推荐、年份分组、已读开关。每行带「读到 5 / 12」进度徽标，点行直接从上次那页接着读；行尾一个**星标**点一下就标成「核心参考」，标上的行左边条变琥珀色，筛选 chips 里「核心」只看这些。
- 「论文阅读」tab：**PDF.js canvas + PDF.js TextLayer**（PDF 6.3.289，随插件分发，离线可用）。任意缩放都按当前比例重渲染，50–400%、适应宽度/适应页面；划词是 PDF 真文本，跨行/双栏/中文都按 PDF.js 的文本层走。支持翻页/跳页/连续滚动/旋转/夜间 PDF/打开原 PDF；工具条 `search` 展开本页查找（命中高亮、Enter 前后跳）。没有 PDF 页的 169 篇自动显示「摘要与题录」视图。PDF.js 不可用或 PDF 损坏时自动回退到 v1 页图阅读器。
- **划一句就留在纸上**（对标 Zotero 阅读器最核心的那一件事）：划词后浮条上方五个色块，点一下颜色就完成标注，那句话永远画在页面那一页上。已有的高亮可点，直接进编辑态改色或写评论；同一句重复标是改色，不会堆两条。底部「标注与笔记」抽屉按页列全篇，抽屉头「复制全部」把整篇按页排好一次拷走，每条还能「复制引用」拿到「姓, 年, pN：引文」。
- **整篇检索**：工具条 `search` 展开的查找条有两个范围 chip ——「本页」（当前页 PDF.js 文本项匹配，快、精确到字）与「全文」（在浏览器里用 PDF.js 逐页扫文本；只有没有 PDF.js 文档时才回退 Host `/find`）。
  全文范围列出命中页（`pN` + 原文片段 + 次数），点一条跳到那一页。中文按子串、英文按整词（连字符不算词字符，所以 `shear wave splitting` 能命中 `Shear-wave Splitting`），多词是 AND。该文没有可按页切分的文本时明说「这篇没有可检索的文本」，而不是显示「没找到」。
- **页面缩略图**：工具条 `grid` 键展开一条横排缩略图，一眼扫全文结构，点一下跳页。v2 直接用 PDF.js 在小 canvas 上渲染（可见项才画，带「有标注」小圆点），不依赖 Host 的 `mutool` 缩略图路由；v1 fallback 仍可用 Host `/thumb`。
- **相关论文**：工具条 `link` 键弹出浮层，三组关系全来自库内 `related` 边（不调外部 API，秒回）：这篇引用的 / 引用了这篇的 / 影响到的综述。点一条直接打开那篇。
- **专注模式**：工具条 `eye` 键切换，带读卡片、底部抽屉、工具条全收起来，只留正文；右上角一个浮层按钮退出。
- **导出 Markdown**：抽屉头的下载键把本篇标注与笔记拼成一份 `.md` 下载（`# 标题` → `## 标注` → `## 笔记`，每条带页码、颜色、自己的话）。复制只能粘一段，写综述要一次拿走整篇的「原文 + 批注」，得能存成文件再贴进草稿。- **阅读手感（0.3）**：默认就是连续滚动。工具条收成单行高频动作（目录 / 页码 / 缩放 / 查找 / 标注抽屉 / `···`），单页连续、适应宽度/页面、旋转、夜间、专注、缩略图、书签、相关论文、外部打开都进 `···`，把顶部高度还给正文。`Ctrl/Cmd + 滚轮` 直接缩放（锚在鼠标位置），放大后按住 `Space` + 左键拖拽平移。划词浮条合并成一个 Zotero 风格的两行工具条：上排标记类型 + 五色，下排翻译 / 问 AI / 记笔记 / 复制。连续/缩放/夜间是全局偏好，所有论文共用；旋转/专注按篇记住。
- **文献分类（0.3.1）**：清单页左侧（窄侧栏可折叠）是一套 Zotero 式分类导航——智能视图（全部 / 在读 / 未读 / 核心 / 未分类）、按笔记 `notePath` 自动生成的文献库文件夹树、可新建/重命名/删除的「我的集合」树（一篇可进多个集合）、常用标签云（多选 AND，行内点标签也能过滤）。列表支持排序（年份、最近阅读、标题、第一作者）与分组（年份 / 目录 / 不分组）；每行有「归类到集合」勾选框和「摘要预览」，不打开 PDF 就能看摘要与关联集合。集合只写插件自己的 `state.json`，不碰文献库。
- **从 Zotero 一键迁移（0.5.0）**：顶栏下载图标 / 空态页「从 Zotero 导入」打开 3 步向导——扫描预览（自动探测 `LECTERO_ZOTERO_DIR` / `~/Zotero`，改路径重扫，按集合勾选）→ 选项（PDF 复制或软链、是否导入集合与高亮、可选 `pdftotext` 全文）→ 实时进度与摘要。迁移全程只读 Zotero：先把 `zotero.sqlite`（含 WAL/SHM）快照到临时目录、`node:sqlite` 只读打开，读完即删；写入只落在 `<kbPath>/zotero/` 与插件 state。笔记 frontmatter 的 `zoteroKey` 保证幂等，重复迁移只补集合归属和新增高亮；集合 id 用 `zot-<key>` 保留嵌套树，高亮保留页码 / 原文 / 评论 / 坐标并与阅读器 5 色对齐。
- **品牌升级（0.4.0）**：插件更名为 **Lectero**（`dsh-lectero`），右侧栏入口中文名「文献库」。路由前缀 `/lectero/api`、tab kind `lectero.library` / `lectero.paper`、资源地址 `dsh-resource://lectero-paper/`；旧环境变量、旧数据目录、旧 localStorage 前缀都保留回退与自动迁移。
- **侧栏打磨与状态同步（0.3.2）**：右侧栏 380–600px 密度按 Zotero 7 收紧——搜索框/工具行统一 26–28px，导航去外框、选中态改为左侧强调条 + 低饱和底，列表行只留一条分隔线、摘要预览不再套卡片；「AI 带读」默认收成 26px 单行条，点一下才展开。清单与阅读器通过 `kbrBus` 事件总线同步已读、星标、阅读进度（阅读器 `···` 里可直接标已读/核心参考），切 tab 不用手动刷新。浮条、分类树选中态、集合勾选弹层的颜色全部走 `--kbr-*` token，深浅色下对比度都 ≥4.5:1。
- **目录**：工具条 `toc` 键弹出，从 PDF outline 读小节标题 + 页码，当前节高亮，点标题跳到那一页。V3.0 增加标题筛选，300+ 条目录也能只留匹配项；压在页面上而不是挤走页面——400px 侧栏没有多余的一列。
- **书签与最近位置**（V3.0）：工具条 `bookmark` 键打开浮层，输入名字记住当前页；留空就用 `pN`。每次跳页自动记一条“最近位置”，最多 6 条，跳目录/搜索结果/链接之后可以低成本回去。书签按论文存 localStorage，不写文献库；工具栏有数量 badge。
- **印刷页码跳转**（V3.0）：读取 PDF `getPageLabels()`，页输入框优先显示 `iv` / `A-3` 这类印刷标签，也接受物理页号；没有 labels 的 PDF 仍按数字。页码标签只影响显示/输入，进度、标注、搜索仍用物理页，避免错位。
- **连续滚动**：工具条 `scroll` 键在单页与连续之间切。连续模式下先用页面尺寸铺 shell，`IntersectionObserver` 只给可视页 ± 邻近页挂 canvas/TextLayer，离屏页卸载画布；页码、进度、标注都还认「当前页」，切模式不改下游逻辑。
- 阅读页底部的「标注与笔记」抽屉：不用切 tab 就能看见这篇标过 / 记过什么，随手改色、加评论、删掉。
- 划词浮层：翻译（可钉到译文）、解释、问 AI（带 `@id pN` 丢进中间会话）、复制、**记笔记**。记笔记弹窗里填「你自己的话」+ 可选标签，保存后立刻进笔记面板；想留档到库文件里另有一个「追加到库笔记」按钮（走 `## AI 助读摘录`）。浮层宽度按侧栏实测宽度自适应，340px 下也不出界。
- 顶部「AI 带读」卡片：讲什么 / 方法 / 结论 / 局限 四段 + 库内关联，默认折叠，按需生成或读缓存。

- 「文献库」tab → 检索 / 矩阵 / 笔记三个视图：BM25 跨 12,701 页、15 列证据表 + MD·CSV·BibTeX 导出、全部笔记可搜可改可删，详见上文。

> 已知边界：AI 回答正文里的 `[pN]` 目前不可点击跳页（中间会话的 markdown 渲染归 DSH 管，没有可注入的装饰点）。阅读器内译文、关联 chips、笔记的页码跳转都已可用。

## 数据边界（重要）

| 内容 | 归属 | 权限 |
|---|---|---|
| PDF / `_raw/text` / `_raw/figures` / note frontmatter / index.md | 你的文献库 | **只读** |
| 带读缓存 / 问答 / 译文 / 已读 / **标注（高亮）**/ 阅读进度 / **笔记** / 从 Zotero 导入的集合关系 | `${DSH_HOME:-~/.dsh}/lectero/state.json` | 插件读写（进度另在浏览器 localStorage 存一份，作为 Host 未升级时的兜底） |
| 从 Zotero 迁移生成的 `<kbPath>/zotero/notes/*.md`、`zotero/raw/*.pdf`、`_raw/text/*.txt` | 用户主动执行迁移后新建的插件文件 | **仅在你点「开始迁移」时写入**；重复迁移不重写已有笔记 |
| AI 助读摘录（仅当你点「追加到库笔记」） | 笔记尾部 `## AI 助读摘录` 小节 | **仅追加**，不改 frontmatter；mtime 冲突检测 |

笔记默认**只存在插件自己的 state.json**，库文件一个字节都不动。只有你显式点「追加到库笔记」才会写回 Markdown。

v1 明确不做：自己的库/导入去重、全文重排译文、写 frontmatter、OCR、跨设备同步、**AI 代写综述正文**。

## 安装

前置：可用的 DSH（`dsh web`），Node ≥ 22.12，系统里有一份已有的文献库（默认 `~/dsh/knowledge_base`；没有也能装，插件会显示空态）。

```bash
git clone https://github.com/alei37/dsh-lectero.git
cd dsh-lectero
npm run build                        # client.js 与 client.pdf.js 都是构建产物，后者不入库
dsh plugin --profile web add link "$PWD"
# 首次安装需要让 Host 加载 index.js / lib，重启一次：
dsh web --no-open
```

装好后右侧栏出现「文献库」tab；文献库路径默认 `~/dsh/knowledge_base`，可用环境变量 `LECTERO_LIB_PATH`（旧名 `KB_READER_KB` 仍兼容）或插件配置覆盖：

```yaml
libPath: ~/dsh/knowledge_base   # 默认；旧配置里的 kbPath 也认
dataDir: ~/.dsh/lectero         # 默认，存标注/笔记/进度/集合
```

从 `dsh-kb-reader` 升级：包名改成 `dsh-lectero` 后先移除旧插件再装新包（`dsh plugin --profile web remove dsh-kb-reader && dsh plugin --profile web add link "$PWD"`）。旧数据不用手动搬：新数据目录 `~/.dsh/lectero` 不存在时会自动复用 `~/.dsh/kb-reader`；浏览器里旧的 `dsh-kb-reader:*` localStorage（续读进度、阅读偏好、书签）也会在第一次读取时自动迁移到 `dsh-lectero:*`。

卸载：`dsh plugin --profile web remove dsh-lectero`。

## 校验

```bash
npm run build                        # 生成 client.js，并把 PDF.js chunk 复制为包根 client.pdf.js（后者不入库）
npm run verify                       # 静态检查（注入列表 / tab 注册 / locale / internals）
npm test                             # 阅读器纯函数 + Host 侧测试（kb 解析 / state / 路由 / 缓存 / 流式 Range / 写回冲突）+ AI + find + thumbs
node scripts/test-reader-v2.mjs      # 坐标翻转 / 整词+中文+连字符搜索 / 同行矩形合并 / 页旋转 / 页码标签 / 书签存取
node scripts/render-smoke.mjs        # 在 vm 里真渲染 client.js 跑交互断言（含综述三面板 + 划词记笔记全链路）
node scripts/preview.mjs             # headless Chrome 截图到 .preview/（视觉回归用）

npm run check                        # build / verify / render-smoke / Host 测试串起来跑一遍

node scripts/live-check.mjs          # 对真实库跑全部 HTTP 端点（BM25 / 四种导出 / 雪球 / 笔记增改删 / 整篇检索 / 缩略图 / 核心架）
node scripts/test-find.mjs           # 整篇检索的匹配语义（中文子串 / 英文整词 / 多词 AND / NFKC）
node scripts/test-thumbs.mjs          # 缩略图渲染（自造单页 PDF / 缓存 / 越界 / 并发去重；没装 mutool 自动跳过渲染断言）
node scripts/test-zotero.mjs          # Zotero 迁移（自造最小 sqlite / 扫描 / 首次导入 / 幂等 / 新增高亮 / 软链 / HTTP 全流程）
node scripts/test-ai.mjs              # AI 层：截断 JSON 修复、mock llm 的初始化/翻译/带读/限流/超时/无模型降级
```

## 改完之后如何生效

插件的两半加载时机不同，要分开看：

| 改了 | 生效方式 |
|---|---|
| `src/client/parts/*` → 重建 `client.js` / `client.pdf.js` | **不需要重启 Host**。DSH client HMR 监听 `client.js` 的 mtime/size，已在打开的页面里自动换载；`client.pdf.js` 由插件 chunk 路由按 revision 提供。刷新页面即可确认。 |
| `lib/*.js`、`index.js`（HTTP 路由、AI、检索） | 需要 Host 重新加载代码；v2 刻意没有改这两处，所以本次交付不需要重启。 |
| `docs/*`、`scripts/*` | 无需重启 |

仅在确实改了 Host 代码时才需要重启（本次 v2 不需要）：

```bash
cd ~/dsh/forfun
./restart-dsh-web.sh --check   # 先看状态
./restart-dsh-web.sh           # 真的重启
```

脚本会等 `review/health` 返回 200 才算成功——只等 `/health` 会骗人，旧进程也能返回 200。

> ⚠️ 不要从 DSH 会话内部（agent 的 bash）执行：那里是 dsh web 的子进程，杀掉父进程会把正在跑的这一轮一起带走。

## 依赖

- Node（DSH 自带）
- `pdftotext` / `mutool`（已装于 `/usr/bin/`）——用于 v1 fallback 的 bbox 词层与 Host 缩略图；v2 PDF 阅读不依赖它们，缺失时 v2 用 PDF.js 自己的文本/画布。
- DSH 已配置的默认模型（划词翻译 / AI 带读需要；未配置时阅读、检索、矩阵、导出、笔记全部照常，只有 `/translate` 与 `/guide` 两个端点返回 503 ai_unavailable，界面显示可操作提示）。

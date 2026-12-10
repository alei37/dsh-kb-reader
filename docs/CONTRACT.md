# Lectero（dsh-lectero）实现契约（Host / Client 分界）

> 配套 `docs/INTERACTION.md`（交互定稿）。本文固定 API 与注册席位，Host 与 Client 各自实现，不得越界。

## 0. 包与目录

- 包名 `dsh-lectero`，`type:module`，`main:./index.js`，`exports` 含 `.` / `./client` / `./locale/*.json`。
- `dsh.bundle.patch: ./cordis.patch.yml`，内容：
  ```
  - insert:
      - id: lectero
        name: 'dsh-lectero'
  ```
- `dsh.client`: `{platform:'web', immediately:true, inject:[...]}`；注入 `@deepseek-ai/dsh-client-locale`、`@deepseek-ai/dsh-client-ui-sidebar-right`、`@deepseek-ai/dsh-client-ui-conversation`、`@deepseek-ai/dsh-client-ui-session`。
- Host 入口 `index.js`：`apply(ctx, config)`，`ctx.inject(['webServer'], ...)` 注册路由；`ctx.inject(['llm','agentDefaultModel'], ...)` 惰性构造 AI；可选注册 `tools`。
- Client 产物 `client.js` 由 `scripts/build-client.mjs` 从 `src/client/parts/*.js` 拼成单个 `window.__ModuleLoader__.load({id:'dsh-lectero',factory(require){...}})`；与 `dsh-flowchart` 同构，禁止 import/export 出现在 parts 中；`node --check` 必须通过。
- 阅读器 v2 另带一个懒加载 chunk `client.pdf.js`（PDF.js 6.3.289，构建时从 `vendor/client.pdf.js` 复制到包根）。Host 的 `/plugins/<pkg>/<chunk>?rev=` 原生支持它，不需要新增 Host 路由。

## 1. 路径与配置

- 配置：`{ libPath?: string, kbPath?: string, dataDir?: string }`（`kbPath` 是旧名，仍兼容）。
  - 文献库路径默认：环境变量 `LECTERO_LIB_PATH` → 旧变量 `KB_READER_KB` → `config.libPath` → `config.kbPath` → `~/dsh/knowledge_base`（存在时）→ `<homedir>/dsh/knowledge_base`。
  - `dataDir` 默认：`${DSH_HOME:-~/.dsh}/lectero`。若该目录不存在、而旧版 `${DSH_HOME:-~/.dsh}/kb-reader` 存在，则继续复用旧目录并打一条 info 日志（不自动搬移）。
- 库只读：`kbPath/index.md`（仅统计，不解析）、`kbPath/**/notes/*.md`（递归找笔记）、`kbPath/_raw/text/<id>.txt`、`kbPath/_raw/figures/<id>/pNN.png`、笔记 frontmatter `source:` 指向的 PDF。
- 插件数据只写 `dataDir/state.json`（升级自 `dsh-kb-reader` 时可能是旧的 `kb-reader/state.json`）。JSON 字段：read / guideCache / translations / highlights / notes / shelf / collections / collectionItems。旧文件缺 `collections`/`collectionItems` 时按空数组/空对象加载，下次写入自动补齐。加载到坏 JSON 时会先备份 `state.json.corrupt-<ts>` 再降级；检测到另一个 Host 进程改过 state.json 时，写入前备份 `state.json.conflict-<ts>`，不静默覆盖。

## 2. Host HTTP API

前缀 `/lectero/api`，全部响应统一信封：
- 成功 `{ok:true,data}`；失败 `{ok:false,error:{code,message,details?}}`。
- 写接口（POST）做同源 CSRF 检查（同 `dsh-flowchart/lib/routes.js` 的 `assertWriteRequest`），JSON body 上限 2MB。
- `id` 必须匹配 `^[A-Za-z0-9][A-Za-z0-9._-]*$`；任何解析出的绝对路径必须仍在 `kbPath` 内（防目录穿越）。

| 方法 | 路径 | 说明 / 响应数据 |
|---|---|---|
| GET | `/health` | `{status:'ok',kbPath,paperCount,aiAvailable,modelLabel}` |
| GET | `/papers` | `[{id,title,authors,year,type,journal,doi,topic,region,method,tags,related,summary,source,notePath,noteMtime,textPages,figureCount,hasPdf,bodyLength,read,excerptCount,progressPage}]`，按 id 稳定排序；来自笔记 frontmatter + `_raw` 目录统计。`progressPage` = 该篇最后停留的页码（0 表示没读过），清单据此显示「读到 5 / 12」，点行直接续读；`noteMtime` 供写回冲突检测 |
| GET | `/papers/:id` | `{paper:<上述单项>, pages:[{page,text}], figures:[page数字]}`；pages 来自 `_raw/text/<id>.txt`，页标记兼容 `=== [page N] ===` 与旧版 `===== PAGE N =====`（`lib/kb.js` 的共享 `PAGE_RE`）；`source:null` 时 hasPdf=false，pages 仍可用 |
| GET | `/papers/:id/figure?page=N` | 二进制 `image/png`：`_raw/figures/<id>/pNN.png`（N 两位补零）；缺失 404 |
| GET | `/papers/:id/pdf` | 二进制 `application/pdf`（笔记 frontmatter source 指向的 PDF），`Content-Disposition: inline`；流式输出，带 `Accept-Ranges: bytes` / `ETag`，支持单段 `Range` → `206 Partial Content`，`If-None-Match` 命中 → `304`，非法 Range → `416` |
| GET | `/papers/:id/words?page=N` | `{page,width,height,words:[{text,xMin,yMin,xMax,yMax}]}`；用 `pdftotext -bbox -f N -l N <pdf> -` 解析 XHTML `<word>`，坐标单位 = PDF point(72dpi)，客户端按 `150/72` 缩放；`width`/`height` 取 `<page>` 标签的真实页面框（各刊纸张不一，实测 432–612pt），读不到才退回 612×792；内存 LRU 缓存（上限 200 页），缺 PDF 返回 `{words:[],fallback:true}` |
| GET | `/annotations?paperId=` | `{total,annotations:[{id,paperId,page,quote,color,note,bbox,at,updatedAt?}]}`，按 page 升序、同页按 at。`color` ∈ yellow/red/green/blue/purple，缺省 yellow |
| POST | `/annotations` | body `{paperId,page,quote,color?,note?,bbox?}` → 单条标注。`quote` 空则 400 `invalid_request`（没有原文就不是标注）；论文不存在 404。**同一页同一句重复提交视为改色**：返回同一条 id，评论保留 |
| PATCH | `/annotations` | body `{id,color?,note?}` → 更新后的单条；不存在 404 |
| DELETE | `/annotations?id=` | → `{id,deleted:true}`；不存在 404。标注只写 `state.json`，不碰库文件 |
| GET | `/papers/:id/find?q=&limit=` | 整篇检索：body `{query,total,hits:[{page,count,snippet}]}`。`total` = 命中**页数**（不是命中次数）；`hits` 按页码升序，`limit`（1–500，默认 100）只截 hits、total 仍是全量。中文按子串、纯 ASCII 按整词（连字符不算词字符，故 `shear wave splitting` 能命中 `Shear-wave Splitting`）；某词整篇无整词命中时该词单独退子串；正文与查询都做 NFKC + 压平空白。该文没有可按页切分的文本时返回 `{query,total:0,hits:[],noText:true}`（不是「没搜到」） |
| GET | `/papers/:id/thumb?page=N&width=W` | 二进制 `image/png`：页面缩略图。`width` 夹 48–320，默认 96（dpi = clamp(round(width/(612/72)),10,72)）。Host 用 `mutool draw` 渲小图并落盘缓存到 `<dataDir>/thumbs/<id>/pNN.png`；非默认 dpi 单独存为 `pNN-w<dpi>dpi.png`，避免先请求 48px 后 320px 永远拿到小图。缓存文件比源 PDF 旧时会自动重渲（冷启 14–37ms，命中缓存 0.6ms）。渲染前用 `mutool pages` 探真实页数（`mutool draw` 遇越界页码会 exit 0 并渲出末页，只看退出码会把 page=9999 当成功）。没有 PDF / PDF 坏 / 页码越界 → 404 `not_found`（带 reason），不抛错 |
| GET | `/shelf` | `{total,shelf:[{paperId,label,addedAt}]}`：核心参考架（星标）。写综述时要分清「必须引的核心」和「读过了但用不上」，矩阵里的选区是临时的（刷新就没），所以核心参考单独存一份 |
| POST | `/shelf` | body `{paperId,label?,starred?}` → `{paperId,starred,label}`。`starred:false` 表示取消；不传即「加上」（语义是开关）。论文不存在 404 |
| DELETE | `/shelf?paperId=` | → `{paperId,deleted:true}`；不在架上 404 |
| GET | `/collections` | `{collections:[{id,name,parentId,color,createdAt}],items:{[collectionId]:string[]},counts:{[collectionId]:number}}`：自定义集合（Zotero Collections）。collections 是树（parentId 指向上级，null 为根），items 是多对多映射（一篇论文可进多个集合），只存 `state.json` |
| POST | `/collections` | body `{name,parentId?,color?}` → 新建的集合。`name` 去空白后为空 400；`parentId` 不存在 404；id 由 Host 生成（`c-<ts36>-<rand5>`），撞车自动换 |
| PATCH | `/collections` | body `{id,name?,parentId?,color?}` → 更新后的集合。只改请求里出现的字段；`name` 空 400；`parentId` 不存在 404；把集合移到自己的后代下 400 `invalid_request`（环会在写之前拦下） |
| DELETE | `/collections?id=` | → `{id,deletedIds:[...]}`。删除集合及其**子集合**，只删归类关系，不删任何文献；不存在 404 |
| POST | `/collections/assign` | body `{paperId,collectionIds?,add?,remove?}` → `{paperId,collectionIds:[...]}`。`collectionIds` 为全量替换（前端勾选框用）；`add`/`remove` 为增量；三者至少给一个。论文不存在 404，引用不存在的集合 404，`collectionIds` 不是数组 400 |

| POST | `/import/zotero/scan` | body `{zoteroDir?}` → 干跑预览：`{zoteroDir,found,stats:{papers,items,withPdf,collections,annotations,notes,trash},collections:[{key,name,parentKey,itemCount}],collectionTree:[{key,name,itemCount,children}]}`。目录探测顺序：请求体 → `LECTERO_ZOTERO_DIR` → `~/Zotero`；找不到 `zotero.sqlite` 返回 200 且 `found:false`（前端可改路径重扫）。只读：先把 sqlite（含 -wal/-shm）快照到临时目录，`node:sqlite` 以 `readOnly:true` 打开，读完删除 |
| POST | `/import/zotero/start` | body `{zoteroDir?,options?}`，`options={collectionKeys?,pdfMode?:'copy'\|'symlink',importCollections?,importAnnotations?,extractText?}` → `{jobId,status:'running'}`。内存任务表同一时间只允许一个任务，占用时 409 `import_running`（带 `details.jobId`）。迁移只写 `<kbPath>/zotero/notes/<id>.md`、`<kbPath>/zotero/raw/<id>.pdf`、`_raw/text/<id>.txt`（`extractText` 且系统有 `pdftotext` 时）和插件 state；笔记 frontmatter 带 `zoteroKey` 作为幂等键，重复迁移不重写笔记，只补集合归属与新增高亮。集合 id 固定 `zot-<collectionKey>`，保留 parentId 树与多对多归属 |
| GET | `/import/zotero/status?jobId=` | `{jobId,status:'running'\|'done'\|'error',total,processed,imported,skipped,failed,errors,summary,startedAt,endedAt,error?}`。`summary` 含 `pdfs/pdfMissing/collections/collectionAssignments/annotations/annotationsSkipped/textExtracted/textFailed/errors`；完成后 Host 自动 `invalidatePapers()` 并让 `searchIndex` 失效，下一次 `/papers` / `/papers-search` 立刻看到新文献。`jobId` 省略时返回当前任务或最近一个任务 |
| GET | `/papers/:id/outline` | `{total,outline:[{level,title,page}]}`：从 `_raw/text` 逐页纯文本抽小节标题（编号层级 / 中文章节号 / 被拆开的全大写），上限 120 条；抽不出来返回空数组而不是报错 |
| POST | `/translate` | body `{text,to?:'zh-CN'}` → `{translation}`；用宿主 `llm.stream` + `agentDefaultModel.currentSelection()`，参考 `dsh-english-coach/lib/ai.js` 的 `streamOnce` 消息构造；缺模型返回 503 `AI_UNAVAILABLE` |
| POST | `/guide` | body `{id,force?:boolean}` → `{card:{what,method,findings,limits},generatedAt,fromCache}`；AI 只生成四段文字，提示词注入论文 title+summary+前 3 页文本（截断 3000 字）；`related` 由服务端从 frontmatter 直接附在响应顶层 `{related}`。生成结果写入 `state.guideCache`；`force=true` 重算 |
| GET | `/papers-search?q=&limit=` | BM25 全文检索，跨 `_raw/text` 全部页。响应 `{query,total,terms,hits:[{id,page,fallback,score,snippet}]}`；索引按 textDir `mtime+文件数` 签名懒重建（基准测试样本：万页级文本 / 十万级词项，建索引约秒级、查询毫秒级）。`fallback:true` 表示该页无分页标记、整篇当第 1 页 |
| GET | `/review/columns` | `{columns:[{key,label}]}`，15 个可用列（year/firstAuthor/title/journal/type/topic/region/method/dataType/reliability/interpretation/depthRange/summary/related/read） |
| POST | `/review/matrix` | body `{columns?,filter?,sort?,limit?,offset?,format?,ids?}` → `format=json`（默认）返回 `{columns,total,offset,rows:[{id,...各列}]}`；`markdown`/`csv`/`bibtex` 返回 `{total,format,text,columns}`。**只返回请求的列**，`limit` 不传则不截断。csv 带 `\uFEFF` BOM 以便 Excel 正确识别中文；bibtex 的 key = `姓+年+标题词`，撞键加 `a/b/c` 后缀。`ids` 与 `filter.ids` 等价：只保留选中的那几篇（对 json / markdown / csv / bibtex 一视同仁）。`filter` 支持 `{topic,region,reliability,unreadOnly,query,ids}`；`sort` 支持 `year-desc\|year-asc\|title\|reliability` |
| GET | `/review/health` | `{total,byReliability,byType,withDoi,withPdf,unread,citableRatio}`，综述前的语料体检 |
| GET | `/review/snowball/:id` | `{backward:[...],forward:[...],syntheses:[...]}`：backward=该篇 frontmatter 的 `related`，forward=库内哪些篇 `related` 指回它，syntheses=受它影响的 synthesis 卡（`affects-synthesis`）。用于 Wohlin 式引文雪球 |
| GET | `/notes?q=&paperId=` | `{total,notes:[{id,paperId,page,quote,text,bbox,tags,at,updatedAt?}]}`，按 `at` 倒序。`q` 在 `text + quote + tags` 里做子串匹配（大小写不敏感）；`paperId` 精确过滤 |
| POST | `/notes` | body `{paperId,page,text,quote?,bbox?,tags?,id?}` → 单条笔记。`text` 与 `quote` 同时为空则 400 `invalid_request`；论文不存在 404。`id` 缺省生成 `n-<ts36>-<rand5>`。`text` 截 4000 字、`quote` 截 1200 字、`tags` 最多 12 个各 40 字 |
| PATCH | `/notes` | body `{id,text?,tags?}` → 更新后的单条；不存在 404 `not_found`。只允许改 `text` 与 `tags`——引文与页码是锚，改了笔记就指向不到原文了 |
| DELETE | `/notes?id=` | → `{id,deleted:true}`；不存在 404 |
| GET | `/state` | `{read:string[],guideCache:{},translations:{},highlights:[],progress:{[id]:{page,at}},notes:[...],shelf:[{paperId,label,addedAt}],collections:[...],collectionItems:{[collectionId]:string[]},paperMtimes:{[id]:mtimeMs}}`。可选 `?scope=progress\|paperMtimes\|translations&paperId=` 只取一个子集（客户端查进度/写回时间戳/单篇译文时用，避免拖整份 state；不带 scope 兼容旧客户端） |
| POST | `/state` | body `{op, ...}`：`markRead`/`unmarkRead` `{id}` → `{read:[...]}`（只回已读数组，不回整份 state）；`addTranslation` `{id,page,item:{text,result,at?}}`；`addHighlight` `{id,page,item:{text,bbox,at?}}`；`clearGuide` `{id}`；`setPage` `{id,page}` → `{id,page,at}`（页码必须是 ≥1 的整数，否则 400 `invalid_page`） |
| POST | `/writeback` | body `{id,page,text,note,expectedMtime}` → `{mtime,snippet}`；`note` 最多 4000 字符（超长 400 `invalid_request`）；重读笔记文件，`mtimeMs` 与 expectedMtime 不符则 409 `note_changed`（不覆盖）；仅追加 `## AI 助读摘录` 小节（无该小节则创建），每条格式 `- [pN] {note}（原文：{text 截 80 字}）`；含数字时在响应里带 `verifyHint:true` 提示回渲染页核对；**不改 frontmatter、不改核对表** |

错误码：`invalid_request`(400)、`not_found`(404)、`note_changed`(409)、`limit_exceeded`(413)、`ai_unavailable`(503)、`ai_failed`(502)、`internal`(500)。

两个 AI 端点（`/translate`、`/guide`）在未配置模型时一律 503 `ai_unavailable`（而不是 500），客户端据此显示可操作提示而非报错。

标注与笔记都只写 `state.json`，**不碰文献库文件**；要落到 Markdown 里是另一条显式路径（`/writeback`，且只追加 `## AI 助读摘录` 小节）。

> 运行中的 Host 可能是旧版本：本机实测冻结版本有 `/papers/:id/pdf`、`/annotations`、`/notes`、`/outline`、`/state`，但没有 `/papers/:id/find` 与 `/papers/:id/thumb`（返回「未知路由」）。v2 客户端因此不依赖这两个路由：全文检索用 PDF.js 客户端逐页扫，缩略图用 PDF.js 小 canvas。Host 冻结时阅读器仍完整可用；只有 v1 fallback 才需要 Host 的 `/find`/`/thumb`。

## 3. Host Agent 工具（最小集）

注册到 `ctx.tools`（若可用）：
- `kb_paper_list({query?,limit?})` → 论文清单（title/id/year），`limit` 夹 1–100
- `kb_paper_text({id,pages?})` → 指定页文本（带 `[pN]` 前缀，方便 AI 回答时引用）；`pages` 非法时返回 `{error}`；单次最多返回 120 页 / 12 万字符，截断时带 `truncated:true`
- `kb_paper_search({query,limit?})` → 在 `_raw/text` 中全文检索，返回 `{id,page,snippet}`，`limit` 夹 1–50

工具只调用同一 service，不重复实现解析。

## 4. Client 注册席位（与 Agentero 同构）

- 右侧栏**两个** tab 类型（曾经是三个：「清单」与「综述」已合并成「文献库」）：
  - 文献库 tab：`kind:'lectero.library'`，`id:'lectero.library'`，`guide` 只有一张入口卡；正文通过 `ctx.slots.register({name:'sidebar.right.pane.tab',key:LIB_ID,...}, WorkspacePanel)` 提供。`WorkspacePanel` 内部横切四个视图（清单 / 检索 / 矩阵 / 笔记），选区（picked ids）提在 WorkspacePanel 这一层，跨视图保留。
  - 论文阅读 tab：`kind:'lectero.paper'`，`id:'lectero.paper'`，用 `openResource('dsh-resource://lectero-paper/<id>', {params:{id,page}})` 或 `openTab(READER_KIND,{params:{id,page},multiple:true})` 打开（参数进入 `tab.navigation.params`）；正文同样注册 `sidebar.right.pane.tab`。
  - 两个 tab 类型都注册 `sidebar.right.pane.tab.title` slot 显示标题（`WorkspaceTitle` / `ReaderTitle`）。
  - `ReviewPanel` 仍存在，但只作为 WorkspacePanel 的内层组件（受控：外层传 `panel` / `onPanel` / `onToggle` / `picked` / `hideHead`），不再单独注册 tab。
  - `ctx.sidebarRightTabs.register(def)` 返回 disposer；`id` 全局唯一；同一 `kind` 只能有一份 builtin + 一份 extension，本插件用唯一 kind 避免冲突。
- 阅读 tab 正文用 `useTabInfo()` 读 `{tab}`，从 `tab.navigation.params` 取 `{id,page}`。
- 「问 AI」：`ctx.sessions.scope(sessionId)` → `actx.get('conversation')` → `conversation.send(text)`，文本形如 `@<论文 id> p3：<选区文本>\n<用户问题>`；sessionId 从 useTabInfo 暴露的 session 上下文获取（参考 Agentero `pdfChatActions` 按 tab 绑定 session）。
- 客户端 API 前缀常量 `/lectero/api`，统一 fetch 信封解析（同 `dsh-flowchart` 的 `20-api.js`）。

## 5. Client 视觉与交互（必须覆盖）

- 清单 tab：搜索框 + 可折叠分类导航（智能视图：全部 / 在读 / 未读 / 核心 / 未分类，各带计数；文献库文件夹树按 `notePath` 自动生成、每层带计数；我的集合树可新建/重命名/删除；常用标签云多选 AND 过滤）；今日一篇（未读优先 + 换一篇）、已读标记、点条目打开阅读 tab。
  - 窄侧栏（<520px）导航默认收起，顶部只留「分类」按钮 + 当前分类面包屑（选目录/集合后逐级显示）；宽侧栏默认展开，导航分两列。
  - 列表头有排序（年份新→旧 / 年份旧→新 / 最近阅读 / 标题 A–Z / 第一作者）与分组开关（按年份 / 按目录 / 不分组）。
  - 每行末尾还多两个小按钮：「归类到集合」（就地弹勾选框，一篇可勾多个集合）与「展开摘要」（不打开 PDF 即可看摘要、作者、期刊、已关联集合与可点标签）。
  - 每条右侧显示阅读进度徽标「读到 n / N」（`progressPage` ≥2 才显示），点行带着该页码打开阅读 tab，实现续读。
  - 列表分批渲染（每批 120 行），底部贴条「已显示 120 / 总数 · 显示更多」。
- 阅读 tab 底部两个抽屉：`标注与笔记`（本篇的标注 + 笔记，混排、按页排序、可改色可加评论可删，图标 `highlight`）与 `译文`（图标 `translate`）。两者共用 `.kbr-drawer` 样式，靠图标区分；测试里也按图标识别。
- 标注（高亮）：划词浮条上方一排五个 `.kbr-swatch`，点颜色即完成标注（`POST /annotations`）。`HighlightLayer` 把 `.kbr-hl[data-color=...]` 画在页面对应 bbox 上；已有的高亮可点，点了打开抽屉并让对应行进编辑态。抽屉头有「复制全部」（整篇按页导出到剪贴板），每条有「复制引用」（姓, 年, pN：引文）。
- 核心参考架（星标）：清单每行一个 `.kbr-starbtn`，点一下 `POST /shelf`（语义是开关）。标上的行左边条变琥珀色，筛选 chips 里多一个「核心」，只列星标过的那些。
  理由：写综述最要紧的是分清「必须引的核心」和「读过了但用不上」。矩阵里的选区是临时的（刷新就没），所以核心参考单独存一份在 `state.shelf`。
- 整篇检索：工具条 `search` 键展开查找条，条上有两个范围 chip ——「本页」（当前页词框滑窗匹配，快、精确到字）与「全文」（`GET /papers/:id/find`，慢一点但找得到别处）。
  全文范围会列出命中页（`pN` 徽标 + 原文片段 + 次数），点一条跳到那一页。该文没有可按页切分的文本时明说「这篇没有可检索的文本」，而不是显示「没找到」。
- 页面缩略图条：工具条 `grid` 键展开，横着一条（侧栏太窄立不下一列），点缩略图跳页。图由 Host 用 `mutool` 渲小图落盘缓存，浏览器只管 `<img loading="lazy">`。
- 相关论文：工具条 `link` 键弹出浮层，三组关系来自库内 `related` 边（不调外部 API，所以秒回）：这篇引用的 / 引用了这篇的 / 影响到的综述。点一条直接打开那篇。
- 专注模式：工具条 `eye` 键切换 `.kbr-reader.focus`，用 CSS 收掉带读卡片、底部抽屉与工具条，只留正文。右上角留一个浮层按钮退出。
  用 CSS 隐藏而不是摘掉节点：退出时不用重新挂载，页面滚动位置不丢。
- 导出 Markdown：抽屉头多一个下载键，把本篇的标注与笔记拼成一份 Markdown 下载（`# 标题` → `## 标注` → `## 笔记`，每条带页码、颜色、自己的话）。
  复制只能粘一段；写综述要一次拿走整篇的「原文 + 批注」，得能存成文件再贴进草稿。- 目录：工具条 `toc` 键弹出 `OutlinePanel`，压在页面上，按 `level` 缩进、当前节高亮、点标题跳页后收起。首次点开才请求 `/papers/:id/outline`。
- 连续滚动：工具条 `scroll` 键切换 `.kbr-stage.scroll`，全页用 `ScrollPage` 铺开（图片 `loading="lazy"`，词层只装当前页 ±1），滚动位置反推当前页，`goto` 在连续模式下走 `scrollIntoView`。
- 阅读 tab 的页内查找：工具条 `search` 键展开查找条，只在当前页词框里滑窗匹配，全部命中淡黄、当前命中橙底并自动滚进视口；Enter / Shift+Enter 前后跳，Esc 收起。
- 阅读 tab 顶部：折叠的带读卡片（讲什么/方法/结论/局限 + 库内关联，来自 `/guide` 与响应 `related`）；工具条页码 `‹ n/N ›`、缩放 `− 100% +`、文本层开关、纯图模式。
- 无 PDF 页的元数据条目（仅有题录与摘要的论文）：阅读 tab 退化为「摘要与题录」视图（题名 / 作者 / 期刊 / DOI / 主题 chips / summary 段落 / 一行说明），而不是空白页。
- 页面区：`<img>` 指向 `/papers/:id/figure?page=N`；文本层为按 bbox 绝对定位的 transparent span（可划词），坐标 `left=xMin*150/72` 等（相对图片自然尺寸，缩放用 CSS transform 统一作用于图片与文本层容器）。
- 划词浮层：选中后显示 `翻译 | 解释 | 问 AI | 复制 | 记笔记`；选区对象 `{text,page,bbox}`（bbox 为 72dpi 坐标，服务端需要时用）。
- 翻译：调用 `/translate`，页上浮层显示；「钉住」→ POST `/state` addTranslation；译文列表按页可见。
- 解释：复用 `/translate` 之外的接口？v1 用「问 AI」代替解释（把固定提示词 send 到中间会话），不新增 Host 端点。
- 记笔记：弹窗里填「你自己的话」+ 可选标签 → POST `/notes`，存进插件 state（页码与原文自动带上，存完把论文标为已读）。弹窗里另有一个「追加到库笔记」的次要按钮，走 POST `/writeback` 写进 Markdown 的 `## AI 助读摘录`，`expectedMtime` 取 `/state` 的 `paperMtimes[id]`（单位 ms）；409 `note_changed` 时提示「笔记已在别处修改」并要求刷新。两条路分开：默认不碰库文件。
- 问 AI：send 后中间会话回答含 `[pN]`；客户端在阅读 tab 内监听点击 `[pN]` 不现实（中间会话 DOM 归 DSH 管），v1 以「点带读卡片/译文里的 [pN]」跳页为主，跨会话点击跳页列为后续。
- 跳页与高亮：工具条跳页；`tab.navigation.params.page` 变化时重渲染；`addHighlight` 后对应 bbox 加淡黄高亮框。
- 文献库 tab 的检索 / 矩阵 / 笔记三个视图：
  - **检索**：顶部输入框 + 检索键，命中按页列出（`pN` 徽标 + 标题 + 摘要片段 + 年份 + 可靠性徽标），每行「加入选区」。这是唯一能跨全部页按 BM25 排序找材料的入口。
  - **矩阵**：一行一篇、一列一字段。列可在 15 个里自由勾选，顶部四个预设（核心 / 按方法 / 按结论 / 全字段）。表格横向滚动、首列 sticky（400px 侧栏下 6 列放不下）。行按 `RV_PAGE=60` 分页，底部「显示更多」。导出 MD / CSV / BibTeX，直接进剪贴板。
  - **摘录与笔记**：`标注` 与 `笔记` 按 `at` 倒序混排（这才看得出这几天在读什么）。顶部三个 chip 全部/标注/笔记 + 五个颜色点按颜色筛。标注行 = 页码徽标 + 色块 + paperId + 引文 + 评论，左边界颜色跟标注颜色走。顶部搜索在 `标注引文 + 评论 + 笔记正文 + 标签` 里一起过滤。
    笔记行细节：按 `at` 倒序列出全部笔记，顶部搜索框在 `text + quote + tags` 里做子串过滤。每条卡片是「页码徽标 `pN` + paperId + 编辑 + 删除」，下面是引文（灰、带左边线）与自己的话，末行是标签。页码与 paperId 都可点，跳回原文那一页。编辑态把正文换成 textarea，保存只 PATCH `text`（引文与页码是锚，不许改）。
- 选区是检索与矩阵两处面板的公共状态：检索结果点「加入选区」或矩阵勾复选框，都会进同一个 Set。
- 综述面板在 400 / 620 两档宽度下都验证过；窄栏下矩阵靠横向滚动而不是藏列（可靠性、结论恰恰是最该看见的两列）。
- 样式：注入 `<style data-plugin="dsh-lectero">`，深色兼容（只消费 DSH 的 `--dsw-*` token 并映射成插件内 `--kbr-*`），窄栏 340px 起可用；图标全部内联 SVG（无图标包依赖），布局在 340 / 400 / 620 三档宽度下均验证过。

## 6. 验证

- `node scripts/build-client.mjs` 生成 `client.js` 并通过 `node --check`。
- `node scripts/test-host.mjs`：用 mock ctx 验证 `/health`、`/papers`、`/papers/:id`、`/papers/:id/words?page=1`（含页面框宽高回归）、`/state` POST（含 `setPage` 往返、非法页码与 scoped `/state`）、`/writeback` 冲突检测与长度上限、坏 state 备份 / 多进程冲突备份、畸形 URL 编码、以及 `parseFrontmatter` 的引号内逗号回归（用临时目录复制一份小笔记，绝不写真实库）。
- `node scripts/verify-client.mjs`：静态校验注入列表、tab/body/title 注册、locale 字典与 internals。
- `node scripts/render-smoke.mjs`：用 `scripts/lib/min-react.mjs` 在 vm 里真渲染 client.js，断言清单/阅读/查找/续读/划词记笔记/标注选色/目录弹层/连续滚动/摘录栏筛选等交互路径。
- `node scripts/preview.mjs`：把各状态渲染成静态页并用 headless Chrome 截图到 `.preview/`，用于视觉回归（不改代码，只看）。
- 真实库只读验证：对 `~/dsh/knowledge_base` 跑 `/papers` 与 `/papers/<sample>/text`，断言数百量级条目与样例论文页数。
- `node scripts/test-ai-parse.mjs`：截断 JSON 的救回路径。真实模型写长 JSON 必然撞 `maxTokens`，这段不测就等于「带读卡片永远是空的」。
- `node scripts/live-check.mjs`：用 `apply()` 装同一份 `registerRoutes`（webServer 用最小替身），对真实库跑全部端点，验证 BM25 检索、四种导出格式、雪球、笔记增改删往返，以及写作端点确实已删除（404）。
- `node scripts/test-find.mjs`：整篇检索的匹配语义（中文子串 / 英文整词 / 多词 AND / 单词退子串 / NFKC / limit 与 total 的关系）。
- `node scripts/test-thumbs.mjs`：缩略图渲染（合法 paperId、无 PDF、坏 PDF、页码越界、缓存命中、不同宽度独立缓存、源 PDF 更新后失效、并发去重）。
- `node scripts/ai-probe.mjs`：用真实模型（默认本地 xps-qwen4 的 OpenAI 兼容端点）跑 guide / translate，人工看输出质量。`LLM_BASE`/`LLM_KEY`/`LLM_MODEL` 可覆盖。
- `npm run check`：上面 build / verify / render-smoke / test 四步串起来跑。

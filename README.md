<div align="center">
  <img src="./icon.svg" alt="Lectero" width="64" height="64" />

  <h1>Lectero</h1>

  <p><strong>把类 Zotero 的文献库管理、PDF 精读与 AI 带读，原生搬进 DSH 右侧栏</strong></p>

  <p>
    <a href="https://github.com/alei37/dsh-lectero/actions/workflows/ci.yml">
      <img src="https://github.com/alei37/dsh-lectero/actions/workflows/ci.yml/badge.svg" alt="CI" />
    </a>
    <img src="https://img.shields.io/badge/version-0.5.0-blue" alt="Version 0.5.0" />
    <img src="https://img.shields.io/badge/node-%3E%3D22.12-brightgreen" alt="Node >= 22.12" />
    <img src="https://img.shields.io/badge/dependencies-zero-teal" alt="Zero Runtime Dependencies" />
    <a href="./LICENSE">
      <img src="https://img.shields.io/badge/license-MIT-lightgrey" alt="MIT License" />
    </a>
  </p>

  <p>
    <a href="#核心特性">核心特性</a> ·
    <a href="#快速安装">快速安装</a> ·
    <a href="#从-zotero-一键迁移">从 Zotero 迁移</a> ·
    <a href="#配置说明">配置说明</a> ·
    <a href="#快捷键">快捷键</a> ·
    <a href="#开发与测试">开发与测试</a>
  </p>
</div>

**Lectero**（包名 `dsh-lectero`，中文入口名 **文献库**）是一款面向科研与深度阅读场景的 DSH 原生右侧栏插件。

它不接管中间对话、不破坏原有 Markdown/PDF 文献库，让你在和 AI 讨论论文的同时，**就地分类检索文献、流畅滚动精读 PDF、划词高亮溯源、整理综述证据矩阵，并支持一键只读迁移本地 Zotero 库**。

---

## 核心特性

### 1. 类 Zotero 文献库与分类导航

- **四合一工作台**：在「文献库」单个右侧栏 tab 内无缝切换 **清单 / 检索 / 证据矩阵 / 摘录与笔记** 四个视图，跨视图共享选区。
- **多维分类体系**：支持智能视图（全部 / 在读 / 未读 / 核心星标 / 未分类）、按目录自动生成的文件夹树、可新建 / 嵌套 / 重命名的**自定义集合（Collections）**，以及可点击的标签云多选过滤。
- **灵活排序与轻量预览**：支持按年份、最近阅读、标题、第一作者排序，按年份 / 目录 / 平铺分组；行内支持展开摘要预览与一键归类，无需打开 PDF 即可筛选文献。
- **跨标签实时同步**：在阅读器内翻页、标已读或加星标，清单视图通过事件总线即时同步。

### 2. 现代 PDF.js 原生精读体验

- **丝滑阅读手感**：基于随包分发的 PDF.js（离线可用），**默认连续上下滚动**；支持 `Ctrl/Cmd + 滚轮` 鼠标锚点缩放、放大后按住 `Space + 左键` 拖拽平移、单页 / 连续切换、旋转与夜间反色。
- **划词即溯源**：PDF 真文本层选区（兼容双栏与中文），划词弹出 Zotero 风格紧凑浮条：支持 **5 色高亮 / 下划线**、**划词翻译**、**带页码丢回当前 AI 对话**、**随手记笔记** 与 **一键复制引用**。
- **长文导航工具**：PDF 原生目录（支持关键词过滤）、书签与最近跳转位置、印刷页码标签（如 `iv` / `A-3`）、页内与整篇全文检索、页面缩略图、专注模式。
- **AI 折叠带读**：顶部默认收起为单行紧凑条，按需生成「讲什么 / 方法 / 结论 / 局限」四段结构化导读并缓存。

### 3. 从本地 Zotero 一键无缝迁移

- **只读零风险**：迁移前先将本地 `zotero.sqlite`（含 WAL/SHM）快照复制到临时目录，通过 Node 22 内置 `node:sqlite` 只读读取，绝不修改原 Zotero 数据。
- **完整资产保留**：支持按集合勾选范围，一次性迁入文献题录、PDF（可选复制或符号链接）、嵌套集合树，以及 Zotero 6/7 原生 PDF 高亮批注与坐标。
- **幂等增量同步**：以 frontmatter 中的 `zoteroKey` 去重，重复迁移只补新增文献、集合归属与新高亮，不覆盖已有笔记。

### 4. 综述工作面与 Agent 工具集成

- **全库 BM25 检索**：跨全部抽取文本按页精准排序，点击命中直接跳回原页。
- **证据矩阵与导出**：支持自定义列与预设视图，选中论文可一键导出 **Markdown 表格 / CSV（带 BOM）/ BibTeX** 到剪贴板；支持单篇批注与笔记导出为 `.md`。
- **库内引文雪球**：基于 `related` 关系秒级查看前引、后引与关联综述。
- **原生 Agent 工具**：向 DSH 注册 `kb_paper_list`、`kb_paper_text`、`kb_paper_search` 三个只读工具，让对话中的 AI 直接检索并带 `[pN]` 页码引用你的文献库。

---

## 快速安装

### 环境要求

- 可用的 DSH（`dsh web`）
- **Node.js ≥ 22.12.0**（零外部运行时依赖；Zotero 迁移使用内置 `node:sqlite`，建议 Node 22.13+）
- 可选：`pdftotext`（Zotero 迁移时抽取检索全文，以及 v1 兜底词层）、`mutool`（仅 v1 兜底缩略图需要）

### 安装步骤

```bash
git clone https://github.com/alei37/dsh-lectero.git
cd dsh-lectero
npm run build
dsh plugin --profile web add link "$PWD"

# 首次安装需重启 Host 以加载后端路由与工具
dsh web --no-open
```

安装完成后，刷新页面即可在 DSH 右侧栏看到「文献库」入口。

### 从旧版 dsh-kb-reader 升级

```bash
dsh plugin --profile web remove dsh-kb-reader
dsh plugin --profile web add link "$PWD"
```

无需手动迁移数据：

- 若新目录 `~/.dsh/lectero` 不存在，插件会自动复用旧目录 `~/.dsh/kb-reader` 中的全部标注、笔记、进度与集合；
- 浏览器内旧的 `dsh-kb-reader:*` 本地偏好与书签会在首次读取时自动迁移至 `dsh-lectero:*`；
- 旧环境变量 `KB_READER_KB` 与旧配置项 `kbPath` 保持向后兼容。

### 卸载

```bash
dsh plugin --profile web remove dsh-lectero
```

---

## 从 Zotero 一键迁移

1. 打开右侧栏「文献库」，点击空状态页或顶栏的 **「从 Zotero 导入」**。
2. 插件会自动探测 `~/Zotero`（或环境变量 `LECTERO_ZOTERO_DIR`），扫描并展示可迁入的文献数、PDF 数、集合树与高亮批注数；也可以手动修改路径后重新扫描。
3. 勾选需要迁移的集合，选择 PDF 方式（**复制** 或 **符号链接**），以及是否导入集合 / 高亮 / 抽取全文。
4. 点击开始后显示实时进度；完成后清单、集合树与标签自动刷新。

迁移全程只读 Zotero：

- 先将 `zotero.sqlite`（含 `-wal` / `-shm`）复制到系统临时目录，再用 `node:sqlite` 以只读模式打开，读取结束立即清理临时目录；
- 写入只发生在 Lectero 自己的文献库目录与私有 state：`<kbPath>/zotero/` 与插件状态目录；
- 笔记 frontmatter 中的 `zoteroKey` 是幂等键，重复迁移不会重写已有笔记；
- 集合 id 固定为 `zot-<key>`，保留父子层级与一篇论文的多个集合归属；
- Zotero 高亮的页码、原文、评论与坐标都会保留，并按最近颜色映射到 Lectero 的 5 色体系。

---

## 配置说明

支持通过插件配置或环境变量自定义路径：

| 配置项 | 环境变量 | 默认值 | 说明 |
|---|---|---|---|
| `libPath`（兼容 `kbPath`） | `LECTERO_LIB_PATH`（兼容 `KB_READER_KB`） | `~/dsh/knowledge_base` | 本地文献库根目录 |
| `dataDir` | —（默认跟随 `DSH_HOME`） | `~/.dsh/lectero` | 插件私有状态（`state.json` 与缓存）目录 |
| — | `LECTERO_ZOTERO_DIR` | `~/Zotero` | 本地 Zotero 数据目录默认探测路径 |
| — | `LECTERO_MUTOOL` | 自动探测 `PATH` | 可选，指定 `mutool` 可执行文件路径 |

插件配置示例：

```yaml
libPath: ~/dsh/knowledge_base
dataDir: ~/.dsh/lectero
```

---

## 数据边界与安全设计

| 数据类型 | 存储位置 | 读写策略 |
|---|---|---|
| 原有 PDF / 笔记 frontmatter / `_raw` | 你的文献库目录 | 严格只读 |
| 高亮标注 / 随手笔记 / 集合 / 星标 / 阅读进度 / AI 带读缓存 | `~/.dsh/lectero/state.json` | 插件私有读写（原子临时文件 + fsync） |
| Zotero 原库（`zotero.sqlite` / `storage`） | `~/Zotero` | 只读临时快照，绝不写原库 |
| 显式写回摘录（点击「追加到库笔记」时） | 笔记末尾 `## AI 助读摘录` | 仅局部追加 + mtime 乐观锁 + 原子重命名 |

---

## 快捷键

以下快捷键在 PDF 阅读器区域内可用：

| 快捷键 | 功能 |
|---|---|
| `Ctrl/Cmd + 滚轮` | 以鼠标位置为锚点缩放 |
| `Space + 左键拖动` | 放大状态下平移页面 |
| `Ctrl/Cmd + F` | 打开页内 / 整篇查找 |
| `+` / `-` / `0` | 放大 / 缩小 / 适应宽度 |
| `←` / `→` / `PageUp` / `PageDown` | 上一页 / 下一页（单页模式） |
| `Home` / `End` | 跳到首页 / 末页 |
| `f` | 切换专注模式 |
| `d` | 切换夜间反色 PDF |
| `b` | 打开 / 收起书签与最近位置 |
| `Esc` | 关闭当前浮层或清除选区 |

---

## 开发与测试

本仓库无第三方运行时依赖。前端源码位于 `src/client/parts/*.js`，通过 `scripts/build-client.mjs` 组装为单文件 `client.js`，并复制 `vendor/client.pdf.js` 作为 PDF.js chunk。

```bash
npm run build                        # 构建 client.js 与 client.pdf.js
npm run verify                       # 静态校验插件清单、注入与 locale
npm test                             # 全部单元与集成测试（Host / Reader / AI / Find / Thumbs / Zotero）
node scripts/render-smoke.mjs        # 在沙箱 vm 中真渲染 client.js 跑交互烟测
npm run check                        # CI 全量检查（build + verify + render-smoke + test）
```

修改代码后如何生效：

- 仅修改 `src/client/parts/*`：执行 `npm run build`，由 DSH client HMR 自动热重载，无需重启 Host；
- 修改 `index.js` 或 `lib/*.js`：需要重启 `dsh web`。

更多设计文档：

- 架构与 API 契约：[docs/CONTRACT.md](docs/CONTRACT.md)
- 交互设计规范：[docs/INTERACTION.md](docs/INTERACTION.md)
- 阅读器演进记录：[docs/READER-V2.md](docs/READER-V2.md) / [docs/READER-V3-PLAN.md](docs/READER-V3-PLAN.md)

---

## 开源协议与致谢

本项目基于 [MIT License](LICENSE) 开源。

内置 PDF 渲染引擎基于 Mozilla [PDF.js](https://github.com/mozilla/pdf.js)，第三方声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

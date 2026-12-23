# PaperReader 问题与解决方式追踪台账（Issue & Resolution Log）

> **维护规范（同步自 `AGENTS.md` 第 8 条）**：
> - 本文档与项目问题调度清单保持编号严格一致（`A*` / `B*` / `C*`），作为全项目持续演进的**问题—根因—解决方式—验收记录**台账。
> - 每次新增问题、方案对齐或问题修复验收后，必须同步更新对应条目的状态、实际落地方案、涉及文件、验证结果与更新时间。
> - 严格区分**「已落地实现」**与**「拟定解决方案（尚未落地）」**，不混淆现状与规划。

- **最后更新时间**：2026-12-23
- **进度总览**：共 **30** 项 ｜ ✅ 已完成 **4** 项 ｜ 🔄 进行中 **0** 项 ｜ ⬜ 待排期 **26** 项

---

## 一、快速索引总表

| 编号 | 类别 | 模块 | 问题标题 | 依赖项 | 体量 | 当前状态 |
|---|---|---|---|---|---|---|
| **A1** | 体验 Bug | 前端主题 | 深色模式配色与对比度错乱 | 无 | S | ✅ 已完成 |
| **A2** | 体验 Bug | 阅读器目录 | 目录高亮错位、章节定位与右侧翻译联动 | 无 | S | ✅ 已完成 |
| **A3** | 体验 Bug | PDF 批注 | 多行高亮重叠横线修复与高亮视觉优化 | 无 | S | ✅ 已完成 |
| **A4** | 交互优化 | 科研小组 | 共享论文仅支持单选，缺少多选与一键全选 | 无 | S | ✅ 已完成 |
| **A5** | 体验 Bug | AI 标签 | AI 标签框遮挡正文无法二次划词或二次框选提问 | 无 | S | ⬜ 待排期 |
| **A6** | 交互优化 | 阅读器视图 | 缺少「无笔记纯净阅读」临时隐藏开关 | 无 | S | ⬜ 待排期 |
| **A7** | 交互优化 | PDF 缩放 | PDF 放大/缩小未跟随鼠标光标位置 | 与 A8 合并 | S | ⬜ 待排期 |
| **A8** | 体验 Bug | PDF 缩放 | PDF 缩放时画面闪烁、抖动且不够丝滑 | 与 A7 合并 | S | ⬜ 待排期 |
| **A9** | 体验 Bug | AI 配置/额度 | 预设模型版本异常与免费解析次数提示混淆 | 无 | S | ⬜ 待排期 |
| **A10** | 交互优化 | 论文上传 | 拖拽/选择上传仅支持单篇，缺少多篇批量上传 | 无 | S | ⬜ 待排期 |
| **A11** | 交互优化 | AI 提问 | AI 对话框不支持粘贴/上传截图提问 | 无 | M | ⬜ 待排期 |
| **A12** | 体验 Bug | 全文翻译 | 跨页翻译对应中英文框选不对称/错位 | 无 | S | ⬜ 待排期 |
| **A13** | 体验 Bug | 表格翻译 | 表格翻译单元格文字粘连重叠 | 无 | S | ⬜ 待排期 |
| **A14** | 交互优化 | 译文阅读 | 右侧译文面板缺少划词交互功能 | 无 | S | ⬜ 待排期 |
| **A15** | 体验 Bug | 算法块翻译 | 算法伪代码块（Algorithm）整块未被翻译 | 无 | S | ⬜ 待排期 |
| **B1** | 功能演进 | 书架管理 | 缺少合集/文件夹与整篇论文标签 | 无 | M | ⬜ 待排期 |
| **B2** | 功能演进 | 文献元数据 | 上传仅有 PDF，缺少自动解析文章名与结构化元数据 | 无（底座） | M | ⬜ 待排期 |
| **B3** | 功能演进 | 文献采集 | 缺少 DOI/PMID/标题检索入库与浏览器插件 | B2 | L | ⬜ 待排期 |
| **B4** | 功能演进 | 书架检索 | 缺少正文全文检索与多条件组合筛选 | B1, B2, C2 | M | ⬜ 待排期 |
| **B5** | 功能演进 | AI 问答 | 缺少跨多篇论文综合提问与横向对比 | C2 | L | ⬜ 待排期 |
| **B6** | 功能演进 | 笔记体系 | 笔记碎片化，难以检索回链与复用为综述素材 | B2, B7 | L | ⬜ 待排期 |
| **B7** | 功能演进 | 引文写作 | 缺少规范引文生成、条目导出及 Word/WPS 插件 | B2 | M / XL | ⬜ 待排期 |
| **B8** | 功能演进 | 关联阅读 | 缺少文内参考文献跳转与书架相关论文推荐 | B2, C2 | M / L | ⬜ 待排期 |
| **B9** | 功能演进 | 多模态翻译 | 图片内英文翻译成中文呈现与纯译文对称体验优化 | 无 | L | ⬜ 待排期 |
| **C1** | 工程债务 | 安全与收口 | 工作区临时文件清理与上线安全短板修复 | 无 | S | ⬜ 待排期 |
| **C2** | 底层底座 | AI / RAG | SQLite FTS5、向量模型演进与 L1 论文卡片 | 支撑 B4/B5/B8 | L | ⬜ 待排期 |
| **C3** | 高可用 | PDF 解析 | MinerU 45s 熔断降级备用解析通道（2C2G 安全） | 无 | M | ⬜ 待排期 |
| **C4** | 功能演进 | PPT Agent | 自进化 PPT 生成能力（当前前端已隐藏入口） | C2 | XL | ⬜ 待排期 |
| **C5** | 工程优化 | 使用文档 | 使用文档改为单一 Markdown 源维护 | 无 | S | ⬜ 待排期 |
| **C6** | 形态扩展 | 桌面端 | 远期 Electron 桌面版形态（解锁本地重能力） | 远期 | XL | ⬜ 待排期 |

---

## 二、A 类详细记录：用户体验 Bug 与高频交互痛点

### A1. 深色模式配色与对比度错乱
- **状态**：✅ 已完成（2026-12-21）
- **所属模块**：`paper_reader-front`（主题样式与弹窗）
- **问题描述**：
  1. 个人书架页在深色模式下页面主背景仍为浅白色，而主标题、副标题、筛选胶囊文字变为浅白，出现“白底白字”；
  2. `UserGuideModal`（使用文档弹窗）在深色模式下背景变黑，但标题与正文文字仍为黑色/深灰色，难以辨认。
- **根因分析**：
  1. `LibraryPage.tsx`、`GroupsPage.tsx`、`GroupDetailPage.tsx` 根元素同时挂了 `.themed-shell` 与 `.bg-[#F8F7F4]`，但 `index.css` 原先使用后代选择器 `.themed-shell .bg-[#F8F7F4]`，未匹配根容器自身；
  2. `index.css` 仅覆写了 GitHub 色系（`#1F2328` 等），漏掉了 `UserGuideModal` 等弹窗使用的 Warm Stone 色系（`#1C1917`/`#44403C`/`#57534E`/`#78716C`）。
- **具体解决方式（已落地）**：
  1. 修复 `index.css` 主题选择器，使其同时匹配 `.themed-shell` 自身与后代容器的背景色；
  2. 补齐 Warm Stone 文字、边框与背景色系在 `paper` / `sepia` / `night` 三套主题下的语义变量映射，统一提升弹窗与书架页对比度。
- **涉及文件**：`paper_reader-front/src/index.css`、`paper_reader-front/src/components/UserGuideModal.tsx` 及 `.themed-shell` 页面组件。
- **验证结果**：用户已确认 A1 在独立窗口实现完成。

---

### A2. 目录高亮错位、章节定位不精准与右侧翻译面板联动
- **状态**：✅ 已完成（2026-12-22）
- **所属模块**：`paper_reader-front`（目录、PDF 视口与翻译面板）
- **问题描述**：
  1. 点击同页多个目录中的某一项（如第 7 页 `5.1`）时，左侧目录高亮跳到该页最后一项（`5.4`）；
  2. 点击目录仅跳转到对应页顶部，未滚动定位到具体章节标题位置；
  3. 希望点击目录时右侧翻译面板同步跳到对应章节，纯译文模式滚动时左侧目录高亮反向同步。
- **根因分析**：
  1. 后端 `deepagents_lab/src/deepagents_lab/web/routers/papers.py` 已返回每条目录的归一化 `bbox` 与 `source_block_id`，翻译块 `TranslationBlock` 也有同源 `block_id` 与 `bbox`，无需改后端；
  2. `LeftSidebar.tsx` 的 `activeTocIndex` 仅按 `toc[i].pdf_page <= currentPage` 取最后一个，同页多目录必错位；点击时仅调用 `onJumpToPage(item.pdf_page)`，丢弃了 `bbox` 与 `source_block_id`；
  3. `PaperTranslationPaneHandle` 仅有 `scrollToPage`，缺少块级 `scrollToBlock`。
- **具体解决方式（方案已对齐，执行中）**：
  1. **PDF 精准居顶定位**：扩展 `scrollToHighlight(pdfPage, bbox, align = 'center' | 'top')`，目录跳转传 `'top'`（居顶留约 12% 视觉余白），无 `bbox` 时优雅降级 `scrollToPage`；
  2. **视口锚点 Scroll Spy + 点击瞬态锁**：在 `PdfWorkspace` 滚动 rAF 中上报视口顶部约 18% 处的 `{ page, yNorm }`，`LeftSidebar` 按 `(pdf_page, bbox[1])` 精准匹配高亮，并在点击目录后加瞬态锁防止平滑滚动闪烁与页底回弹；
  3. **右侧翻译面板块级同步**：给翻译块挂 `data-trans-block={block.block_id}`，新增 `scrollToBlock(pdfPage, blockId?, bbox?, smooth?)`（优先 `blockId` → 其次 `bbox` 比例估算 → 兜底 `scrollToPage`），并在纯译文模式 `handlePaneScroll` 中反向同步目录高亮。
- **涉及文件**：`PdfWorkspace.tsx`（及 `pdf-workspace/` 子模块）、`PaperTranslationPane.tsx`、`WorkbenchPage.tsx`、`LeftSidebar.tsx`。
- **验证结果**：待执行窗口完成构建与手工验收后回填。

---

### A3. 多行高亮重叠横线修复与高亮视觉优化
- **状态**：✅ 已完成（2026-12-22）
- **所属模块**：`paper_reader-front`（PDF 高亮提取、渲染与划词浮层）
- **问题描述**：
  1. 跨多行划词高亮时，相邻行间出现深色横线，干扰阅读；
  2. 希望支持更清爽的「彩色下划线」风格，并与「荧光色块」一键切换（纯前端偏好，不改数据库）；
  3. *前提变更*：A1 修复后三种主题下 PDF 画布均保持白纸黑字不反色，因此无需针对黑底做反色混合适配。
- **根因分析**：
  1. **几何层**：浏览器划词接口 `Range.getClientRects()` 返回的行框带有行高余量，跨行时相邻行在垂直方向天然重叠；而原有的合并逻辑只处理了同行水平相邻片段，未处理跨行垂直重叠；
  2. **合成层**：渲染时每行矩形各自携带半透明背景并独立执行 `multiply` 混合，重叠带被连续叠乘两次，必然生成深色横线；
  3. **存量数据约束**：数据库中已落库的历史高亮本身携带重叠坐标，若只在新建时修正，老论文依然会复现该 Bug。
- **具体解决方式（已落地，核心技术与设计思路）**：
  1. **CSS `mix-blend-mode: multiply` + 隔离合成层（`isolation: isolate` + 组容器 `opacity`）——从渲染管线杜绝二次叠加**：
     - **`mix-blend-mode: multiply`（正片叠底）的作用**：按 `结果色 = 前景色 × 背景色` 混色。白底（`1.0`）相乘保持原高亮色，黑字（`0.0`）相乘仍为纯黑，因此色块铺在白纸黑字 PDF 上能像真实荧光笔一样**透出文字、不发灰发糊**。
     - **原问题本质**：每行矩形各自半透明并单独触发 `multiply` 时，重叠区会被连续叠乘两次，颜色与暗度双倍累加，形成深色横线。
     - **合成组隔离思想**：将**同一条高亮**的所有行框包进一个父级组容器，在父容器统一施加 `isolation: isolate`、`opacity` 和 `mix-blend-mode: multiply`，内部子矩形全部改为 **100% 不透明纯色**。浏览器会先在独立的离屏合成层里把子框合成成一个平涂单色区域（重叠处直接覆盖、零累加），再把该整体只做**一次**透明度和 `multiply` 混合贴到 PDF 画布上，从数学上彻底消灭横线。
  2. **非破坏性几何规范化（成对浅度重叠判定 + 双遍应用 + 裁剪上限）——避免误切多级公式**：
     - **`Range.getClientRects()` 的特点与陷阱**：浏览器按文本节点返回包含 `line-height` 余量的行盒，跨行时相邻行天然重叠；遇到行内公式、上标 `[1]` 或独立分式（分子/分母/分数线）时，同一行会碎成高度差异很大、纵向严重交错的多个矩形，甚至 `pdf.js` 会为数学符号生成异常高的透明行盒。
     - **回归教训（为什么不能“按整行一刀切”）**：若将一整行视作刚性整体、一旦某个分式分母与行内发生交错就把整行 `prevLine` 的底部统一压平到中点，会导致公式两侧原本毫无重叠的 `k_1 = k_1 - μ` 与 `(8)` 被一并腰斩（色块只剩上半截、下划线模式直接变成穿过字心的“删除线”）。
     - **改进机制**：
       - *仅成对处理*：只检查**真正水平相交（忽略极窄字距擦边）且纵向明确错行**的矩形对，排除同行碎片与上下标嵌套，不连累同行的其他片段；
       - *浅度重叠门槛 + 最大裁剪上限*：只有当垂直重叠占较矮框高度比例 ≤ `35%`（典型正文 `line-height` 余量）时才做中点微切，且任一矩形最多只允许裁剪 `25%` 高度；深度重叠（典型分式分子/分母）直接放行给**合成组隔离**去消除叠色，绝不做破坏性切割；
       - *双遍计算（Two-pass）*：第一遍基于原始坐标记录每个矩形的目标上下边界，第二遍统一应用，避免同行多个片段因顺序修改产生高低不齐。
     - **为何要与合成组隔离配合做双保险**：合成组解决“重叠必变深”的光学错误，但改变不了普通正文行框过胖贴紧；非破坏性几何微切让正文行间保留呼吸感，同时守住多级公式不失真。
  3. **真源与视图彻底分离（Lossless Source vs Derived View Data）——零迁移成本且永不污染数据**：
     - 思想是将“持久化存储的原始真源”与“渲染时的派生展示数据”严格分离：**提取与入库阶段保持无损**（仅做同行水平合并，绝不把跨行裁剪后的坐标写回数据库，以免任何启发式规则误伤存量数据）；**渲染阶段只读派生**规范化坐标。
     - 收益：历史老论文无需跑数据迁移即可立刻生效，后续调整渲染规则也能全量回溯生效，且不破坏原本基于原始坐标的点击命中测试与编辑弹层定位。
  4. **图层解耦（Layer Decoupling）——避免聚焦态被半透明层连带衰减**：
     - CSS 规范中，父元素设置 `opacity < 1` 会创建层叠上下文并把所有后代整体衰减，子元素无法通过 `opacity: 1` 恢复亮度。
     - 因此把聚焦描边（`box-shadow`）从半透明合成组中剥离，放到平级的独立覆盖层渲染，实现“底色柔和透字、选中边框锐利清晰”的分层职责。
  5. **状态就近管理（State Colocation）+ `localStorage` 轻量持久化——最小耦合扩展风格开关**：
     - 遵循“状态尽量下沉到最小公共祖先”原则：「荧光色块 / 彩色下划线」只影响阅读区画布和划词/编辑浮层，属于纯前端个人阅读偏好，因此就近收口在 `PdfWorkspace` 内部并利用浏览器 `localStorage` 持久化，零后端接口/数据库表改动，也避免跨 `WorkbenchPage` / `TopToolbar` 层层透传。
     - 下划线模式利用 `border-bottom` 替代色块填充，完全不遮挡字形，并直接复用同一套归一化行框与坐标命中逻辑。
  6. **参考小绿鲸的「逻辑层公式块过滤」（复用既有版面坐标 + 无感跳过 + 场景引导）**：
     - **为什么选逻辑层过滤，而不是在公式上盖物理遮罩（`pointer-events` 拦截）**：物理遮罩会硬打断用户跨公式连选上下文的流畅度，且若解析框略有偏移容易误锁邻近正文；逻辑层过滤则让 `textLayer` 保持完全自由划选，仅在计算**可高亮矩形**时对照 MinerU 已解析出的独立公式块（`equation` / `formula` / `interline_equation`）`bbox` 做几何剔除（中心点落入或重叠面积 ≥ 50% 即排除）。
     - **数据驱动、零 LLM 成本复用**：后端已通过 MinerU 产出了块级类型与归一化坐标并保存在只读快照中；在「原文」模式下预加载这份只读缓存，即可零额外后端开发、零模型调用让独立公式过滤立即生效。
     - **区分“跨段连选”与“纯公式选中”**：跨段连选经过公式时自动跳过公式只高亮正文，同时在 `问 AI / 翻译 / 复制` 中**保留完整原文选区与上下文**；纯选中公式（过滤后无可高亮矩形）时隐藏高亮圆点并提示「公式区不支持高亮」，引导改用「框选提问」处理公式识别与推导问答。
     - **配套的公式编号 `(n)` 安全跳过机制（防跨栏误杀）**：MinerU 的 `equation` 框通常只包住公式主体而不包住右侧对齐的编号 `(8)`；若简单把 `equation` 框拉宽到整页，在双栏论文中会误吞右栏同高度带的正文。因此采用“**四重几何约束**”精准识别右侧公式编号：
       1. *同高度带*：矩形纵向中心落在公式块的 `[y0 - pad, y1 + pad]` 高度带内；
       2. *位于右侧且尺寸紧凑*：起点在公式主体右侧，宽度不超过 `110`（远窄于正文行），高度接近单行/公式带高度；
       3. *不属于正文块*：该矩形不能落在任意 MinerU `text / title / ref_text` 块内；
       4. *无跨栏阻隔*：在同高度带内，公式主体右沿与候选编号左沿之间不能存在其他正文块（彻底杜绝左栏公式跨中缝误吞右栏短词）。
- **涉及文件**：`paper_reader-front/src/components/pdf-workspace/geometry.ts`、`paper_reader-front/src/components/pdf-workspace/types.ts`、`paper_reader-front/src/components/pdf-workspace/usePdfSelectionInteraction.ts`、`paper_reader-front/src/components/pdf-workspace/PdfPageView.tsx`、`paper_reader-front/src/components/PdfWorkspace.tsx`、`paper_reader-front/src/components/TextSelectionPopover.tsx`、`paper_reader-front/src/components/HighlightEditPopover.tsx`、`paper_reader-front/src/pages/workbench/hooks/usePaperTranslation.ts`、`paper_reader-front/src/pages/workbench/WorkbenchCenterPane.tsx`、`paper_reader-front/src/utils/highlights.ts`、`paper_reader-front/src/index.css`。
- **验证结果**：
  - `npm --prefix paper_reader-front run build`（`tsc -b && vite build`）：退出码 `0`；
  - `npm --prefix paper_reader-front run lint`（`oxlint`）：退出码 `0`（0 errors，30 warnings，改动文件无新增警告）；
  - 方案 A 主体与公式编号 `(n)` 跳过逻辑已通过构建、Lint 与用户实测确认验收（`paper_7c38a9e6c63441da` 第 5 页公式 `(7)`、`(11)` 主体与右侧编号均已干净跳过，多行正文无重叠横线）。

---

### A4. 科研小组共享论文仅支持单选，操作繁琐
- **状态**：✅ 已完成（2026-12-23）
- **所属模块**：`paper_reader-front` + `paper_reader-backed`（科研小组）
- **问题描述**：向科研小组添加个人书架论文时一次只能选 1 篇，多篇共享重复操作耗费时间。
- **根因分析**：前端共享弹窗与后端接口契约均按单篇 `paper_id` 建模；若仅在前端循环调用单篇接口，会同时带来部分成功脏数据、多次鉴权/查库放大以及并发重试重复写入等问题。
- **具体解决方式（已落地实现，核心机制与工程取舍）**：
  1. **原生批量端点 + 单事务原子性（All-or-Nothing）——拒绝前端循环调单接口**：
     - 相比“前端循环发 N 次单篇请求”的简化做法（网络往返 N 次、途中某篇越权或断网会导致半数成功/半数失败的不一致状态），改为后端提供原生批量接口并包裹在**单一数据库事务**中：任何一篇论文缺失、无归属权限、推荐成员非法或触发校验异常，整批立即回滚且零写入；同时保留原单篇接口保证旧调用方零回归。
  2. **输入归一化与幂等语义（Idempotency）——安全应对重复选择与网络重试**：
     - 批量接口先用保序去重集合（`LinkedHashSet`）清洗空白与重复 ID，并施加上下限护栏（控制器 Bean Validation + 服务层兜底双重限定单次 **1～50 篇**），防止超大请求拖慢事务锁或打爆 SQL `IN` 列表。
     - 对本组已存在的共享记录自动幂等跳过插入，仅在组长显式提交推荐/导读变更时按补丁更新（与单篇语义严格一致），使重复提交或前端重试始终收敛到同一终态。
  3. **批量 `IN` 集合查询消除 N+1 查库**：
     - **N+1 问题本质**：在循环内逐篇查存在性、归属关系和组内记录会产生 `3N` 次数据库往返，批量达到 50 篇即达 150 次查询。
     - **做法**：将论文元数据存在性校验、用户书架归属关系校验与组内已共享记录查询全部收敛为 **3 次定长 SQL `IN` 查询**（存在性 1 次 + 归属关系 1 次 + 已共享映射 1 次），将读取开销从 `O(N)` 次往返降为 `O(1)`，并按输入原始顺序确定性报告首个缺失（404）或越权（403）条目。
     - **工程取舍**：写入阶段维持单篇插入以兼容 MyBatis-Plus 通用 Mapper 与组长补丁逻辑；单次 50 篇上限下写入耗时可控，兼顾代码可维护性与事务持有时间。
  4. **前端受控多选与状态同步防双计**：
     - 弹窗默认空选（避免用户误将默认高亮的第 1 篇整批共享），提供轻量关键词搜索过滤，且「全选 / 取消全选」仅作用于当前可见列表并同步提示 50 篇上限；提交时使用自定义圆角勾选态保持浅色/护眼/深色三套主题一致。
     - 回写页面状态时先在纯计算层按 `paper_id` 合并去重并直接以合并后长度同步 `paper_count`，避免在 React 状态更新器内嵌套触发另一个 `setState`（防止开发模式 StrictMode 双执行导致计数虚高）。
- **涉及文件**：`paper_reader-backed/src/main/java/com/workbench/dto/BatchShareGroupPapersRequest.java`、`paper_reader-backed/src/main/java/com/workbench/service/PaperService.java`、`paper_reader-backed/src/main/java/com/workbench/controller/GroupController.java`、`paper_reader-backed/src/main/java/com/workbench/service/GroupService.java`、`paper_reader-backed/src/test/java/com/workbench/service/GroupServiceTest.java`、`paper_reader-backed/src/test/java/com/workbench/controller/GroupControllerWebTest.java`、`paper_reader-front/src/api/groups.ts`、`paper_reader-front/src/components/GroupModals.tsx`、`paper_reader-front/src/pages/GroupDetailPage.tsx`。
- **验证结果**：
  - 后端 `mvn -f paper_reader-backed\pom.xml test`：退出码 `0`（`Tests run: 82, Failures: 0, Errors: 0, Skipped: 0`，含新增批量共享正常/去重/幂等/推荐补丁、越权/超限/空白整批零写入与 WebMvc `snake_case` 参数校验用例）；
  - 前端 `npm --prefix paper_reader-front run build`（`tsc -b && vite build`）：退出码 `0`；
  - 前端 `npm --prefix paper_reader-front run lint`（`oxlint`）：退出码 `0`（0 errors，30 个存量 warnings，无新增警告）。
  - 待用户启动前后端做页面手工交互复测（浅色/护眼/深色三主题勾选、搜索过滤后全选、重复提交与 `paper_count` 同步）。

---

### A5. AI 标签选区框遮挡正文无法二次划词提问
- **状态**：⬜ 待排期
- **所属模块**：`paper_reader-front`（PDF 覆盖层交互）
- **问题描述**：对某段落创建 AI 标签后，无法再对该段落内的某句话划词进行 AI 提问或高亮。
- **根因分析**：持久化 AI 标签框外层 `<div>` 直接设置了 `pointer-events-auto` 位于 `z-20`，完全拦截了底层 `textLayer` 的鼠标选择事件。
- **具体解决方式（拟定方案）**：
  1. 将 AI 标签选区外框改为 `pointer-events-none`（仅保留视觉边框，鼠标事件完全穿透到底层 `textLayer`）；
  2. 将左上角标签胶囊（`#xxxxxx`）改为 `pointer-events-auto cursor-pointer` 并默认柔和常显（hover 加亮），点击胶囊即可打开对应 AI 标签对话。
- **涉及文件**：`paper_reader-front/src/components/pdf-workspace/PdfPageView.tsx`。

---

### A6. 缺少「无笔记纯净阅读」开关
- **状态**：⬜ 待排期
- **所属模块**：`paper_reader-front`（阅读器工具栏与覆盖层）
- **问题描述**：阅读带大量高亮、批注、AI 标签的论文（尤其是小组共享论文）时，无法一键临时隐藏所有笔记看纯净原文（要求不删除数据）。
- **根因分析**：工具栏缺少视图级的标注图层显隐开关。
- **具体解决方式（拟定方案）**：
  1. 在 `TopToolbar.tsx` 新增「纯净阅读 / 隐藏笔记」切换按钮（带激活态与本地记忆）；
  2. 通过 `showAnnotations` 状态在视图层控制 `PdfPageView` 是否渲染文字高亮、自由文字框与 AI 标签框，零数据库修改，关闭开关即刻恢复。
- **涉及文件**：`TopToolbar.tsx`、`WorkbenchPage.tsx`、`PdfWorkspace.tsx`、`PdfPageView.tsx`。

---

### A7 & A8. PDF 缩放未跟随鼠标位置 & 缩放时闪烁抖动不够丝滑（建议合并实现）
- **状态**：⬜ 待排期
- **所属模块**：`paper_reader-front`（PDF 缩放与视口控制）
- **问题描述**：
  - **A7（优化）**：使用 `Ctrl/Cmd + 滚轮` 或触控板缩放 PDF 时，缩放中心固定在视口垂直中点且无水平补偿，未以鼠标光标所在位置为中心缩放；
  - **A8（Bug）**：连续放大/缩小时画面明显跳帧闪烁，且一格一格跳变不够丝滑。
- **根因分析（已核查 `usePdfScale.ts`）**：
  1. `usePdfScale.ts` 第 115–128 行在 `useEffect` 中用 `requestAnimationFrame` 延迟修改 `container.scrollTop`：浏览器先用旧 `scrollTop` 绘制新尺寸的 1 帧（画面猛跳），下一帧才被拉回，连续缩放即表现为剧烈闪烁；
  2. `onWheel` 未记录 `(clientX, clientY)`，仅按 `clientHeight * 0.5` 补偿垂直方向，无 `scrollLeft` 水平补偿，且按整容器高度乘以倍率会把固定页间距 `gap-5` 算进去导致越往后页漂移越明显；
  3. `onWheel` 存在 `100ms` 硬节流（最高 10fps）+ 固定步进 `onZoomIn/onZoomOut`，触控板捏合与连续滚轮发涩。
- **具体解决方式（拟定方案）**：
  1. **根治闪烁**：将 `useEffect + requestAnimationFrame` 改为 **`useLayoutEffect` 同步修正 `scrollLeft` 与 `scrollTop`**，确保在浏览器绘制新尺寸前滚动条已就位；
  2. **双轴鼠标锚定 + 消除 `gap` 误差**：`onWheel` 触发时记录鼠标相对视口坐标 `(pointerX, pointerY)` 以及光标下锚点页 DOM 的页内相对比例 `(relX, relY)`（工具栏按钮缩放降级为视口中心），新 `scale` 生效后反算精确的 `scrollLeft` 与 `scrollTop`；
  3. **60fps 连续丝滑缩放**：去掉 `100ms` 硬节流，改为按帧（rAF）合并 `deltaY`，用指数连续缩放 `nextScale = clamp(scale * Math.exp(-deltaY * factor))` 驱动，同时保留现有两阶段渲染（缩放中 CSS 零成本缩放 Canvas，松手防抖 180–220ms 后离屏双缓冲高清重绘）。
- **涉及文件**：`paper_reader-front/src/components/pdf-workspace/usePdfScale.ts`、`PdfWorkspace.tsx`、`WorkbenchPage.tsx`。

---

### A9. 预设模型版本异常与免费解析次数提示混淆
- **状态**：⬜ 待排期（2026-12-22 新增，来源：Notion 用户体验反馈 #3）
- **所属模块**：`paper_reader-front`（AI 配置弹窗）+ `paper_reader-backed`（配置与额度校验）
- **问题描述**：用户配置了 DeepSeek API 后仍看到消耗平台免费解析次数，且预设下拉模型名（`deepseek-flash`、`deepseek-v4-pro`）疑似与官方可用版本不符导致无法正常调用。
- **待排查方向**：核实各主流厂商默认预设模型列表；在 UI 与提示文案中明确区分「大模型 API Key（用于问答/翻译）」与「MinerU Token（用于 PDF 解析，未配时消耗平台免费解析额度）」。

---

### A10. 拖拽/选择上传仅支持单篇，缺少多篇 PDF 批量上传
- **状态**：⬜ 待排期（2026-12-22 新增，来源：Notion 用户体验反馈 #1）
- **所属模块**：`paper_reader-front`（上传弹窗）+ `paper_reader-backed`
- **问题描述**：上传弹窗拖拽与文件选择目前一次仅支持 1 篇 PDF，批量导入文献操作繁琐，建议支持多篇批量队列上传与独立进度展示。

---

### A11. AI 对话框不支持粘贴/上传截图提问
- **状态**：⬜ 待排期（2026-12-22 新增，来源：Notion 用户体验反馈 #4a）
- **所属模块**：`paper_reader-front`（右侧对话输入框）+ `paper_reader-backed` + `deepagents_lab`
- **问题描述**：目前仅支持对 PDF 原文框选提问，不支持在 AI 输入框直接 `Ctrl+V` 粘贴截图或上传图片向多模态模型提问。

---

### A12. 跨页翻译对应中英文框选不对称
- **状态**：⬜ 待排期（2026-12-22 新增，来源：Notion 用户体验反馈 #6）
- **所属模块**：`paper_reader-front`（双栏对照与译文同步）+ `deepagents_lab`
- **问题描述**：双栏对照模式下，跨页段落对应的左侧英文 PDF 框选高亮与右侧中文译文块出现错位/不对称。

---

### A13. 表格翻译渲染文字粘连重叠
- **状态**：⬜ 待排期（2026-12-22 新增，来源：Notion 用户体验反馈 #7）
- **所属模块**：`deepagents_lab`（表格翻译）+ `paper_reader-front`（表格 HTML 渲染）
- **问题描述**：部分英文表格翻译后，单元格内多行内容丢失换行或样式异常，导致文字粘连重叠（如多行方法名挤成一串）难以阅读。

---

### A14. 右侧译文面板缺少划词交互功能
- **状态**：⬜ 待排期（2026-12-22 新增，来源：Notion 用户体验反馈 #8）
- **所属模块**：`paper_reader-front`（右侧翻译面板）
- **问题描述**：目前仅左侧 PDF 原文支持划词操作，建议右侧译文面板选中文字时也支持类似划词功能（如划词提问 AI / 复制 / 批注等）。

---

### A15. 算法伪代码块（Algorithm）整块未被翻译
- **状态**：⬜ 待排期（2026-12-22 新增，来源：Notion 用户体验反馈 #9）
- **所属模块**：`deepagents_lab`（MinerU 块分类与翻译流水线）
- **问题描述**：论文中的 `Algorithm` 伪代码块（如算法标题 `Algorithm 1 Overall procedure...`、输入输出与自然语言步骤）未被翻译，整块保持英文原样。

---

## 三、B 类详细记录：科研文献管理与知识库工作流建议

### B1. 书架缺少合集/文件夹与整篇论文标签
- **状态**：⬜ 待排期
- **所属模块**：`paper_reader-backed` + `paper_reader-front`
- **问题描述**：书架目前仅平铺列表，缺少自定义标签、合集/文件夹归类和按分类筛选，文献增多后难以查找。
- **具体解决方式（拟定方案）**：
  1. **多用户隔离数据模型**：新增 `user_paper_tag`、`user_paper_tag_rel`、`user_collection`（`parent_id` 支持多级嵌套）、`user_collection_paper_rel` 表，均按 `(user_id, paper_id)` 隔离（不污染共享 `paper_doc`）；采用 Zotero 式多对多合集（一篇论文可同时属于多个合集）；
  2. **后端与前端**：提供标签与合集树 CRUD 及批量归类接口；书架左侧新增可折叠的「全部文献 / 合集树 / 我的标签」侧栏并支持组合筛选。

---

### B2. 论文缺少结构化文献元数据（含上传自动解析文章名）
- **状态**：⬜ 待排期（2026-12-22 补充 Notion 反馈 #2：上传自动解析真实文章名替代默认文件名）
- **所属模块**：`deepagents_lab` + `paper_reader-backed` + `paper_reader-front`
- **问题描述**：上传论文只有物理 PDF，无结构化书目元数据，也不支持手动修正。
- **具体解决方式（拟定方案）**：
  1. **三级级联抽取（拒绝纯正则或整篇烧 LLM）**：
     - Tier 1：从 PDF 前 2 页提取 DOI / arXiv ID / PMID → 调免费开放学术 API（Crossref / OpenAlex / arXiv）获取规范书目字段；
     - Tier 2：无 DOI/中文论文/国标兜底 → 与 L1 Paper Card 生成合并为同一次便宜 LLM 调用，按强类型 JSON Schema 抽取；
     - Tier 3：前端提供「编辑元数据」弹窗与「按 DOI 一键补全」手动兜底；
  2. **落库**：新增 `paper_metadata` 表存标准书目字段与 `source` 标记。

---

### B3. 缺少 DOI / PMID / 标题检索入库与浏览器一键采集
- **状态**：⬜ 待排期（依赖 **B2**）
- **所属模块**：全栈 + 远期浏览器扩展
- **问题描述**：目前只能手动上传 PDF，缺少按 DOI/PMID/标题检索入库，无浏览器一键采集。
- **具体解决方式（拟定方案）**：
  1. **第一阶段（Web 检索入库）**：对接 OpenAlex / Crossref / arXiv / Unpaywall；用户输入 DOI/arXiv/PMID/标题即可一键创建结构化文献条目，命中开放获取（OA）源时自动拉取 PDF 解析，非 OA 付费墙论文则创建“待补全 PDF 条目”引导拖入本地 PDF（严守合规，不硬爬付费墙）；
  2. **第二阶段（浏览器插件采集）**：后端预留 `POST /api/v1/papers/clip` 标准接口，远期开发轻量 Chrome/Edge 插件，利用用户自身校园网/机构 VPN 会话在本地抓取元数据与 PDF 推送至个人书架。

---

### B4. 书架缺少正文全文检索与多条件组合筛选
- **状态**：⬜ 待排期（依赖 **B1、B2、C2**）
- **所属模块**：`deepagents_lab` + `paper_reader-backed` + `paper_reader-front`
- **问题描述**：书架目前仅前端按标题/文件名模糊搜和按阅读状态筛选，不支持跨论文正文全文检索及按作者/年份/类型/标签组合筛选。
- **具体解决方式（拟定方案）**：
  1. **查询下推两段式搜索**：Spring Boot 先在 MySQL 按作者、年份区间、类型、标签、合集、阅读状态过滤得到 `allowed_paper_ids`；
  2. **全文召回**：将 `query` + `allowed_paper_ids` 下推给 Python 端 SQLite FTS5 `chunks_fts`（复用 C2），毫秒级返回命中论文、页码与高亮片段 Snippet，点击结果直接跳转该论文对应页。

---

### B5. AI 仅支持单篇问答，缺少跨多篇论文综合提问与横向对比
- **状态**：⬜ 待排期（依赖 **C2**）
- **所属模块**：`deepagents_lab` + `paper_reader-backed` + `paper_reader-front`
- **问题描述**：AI 只能针对当前单篇论文问答，不能多选论文综合提问或按方法、数据、结论横向对比相关工作。
- **具体解决方式（拟定方案）**：
  1. **快慢双轨多 Agent 架构**：单篇日常问答保留现有 5 节点 LangGraph + Append-Only 纪元上下文（快轨）；跨论文深度对比走慢轨 **Orchestrator-Workers**：主控结合 L1 卡片拆解维度（方法 / 数据集 / 指标 / 结论与局限），并行拉起上下文隔离的单篇 Reader Worker 各自下钻 L0 混合 RAG，回传带 `[paper_id: E*]` 坐标的结构化证据后汇总对比表；
  2. **前端入口**：书架支持多选 2~5 篇论文发起横向对比，工作台对话框支持 `@` 引用同库/同组历史论文。

---

### B6. 笔记碎片化，难以检索回链与复用为综述素材
- **状态**：⬜ 待排期（弱依赖 **B2、B7**）
- **所属模块**：`paper_reader-backed` + `paper_reader-front`
- **问题描述**：笔记目前仅能按单篇整包导出 `.md`，不分高亮/批注/AI 问答，无法跨论文检索与点击回链，不能直接拼装成综述素材。
- **具体解决方式（拟定方案）**：
  1. 复用并扩展 `user_pdf_highlight` 与 `user_annotation_acl`，补充笔记类型（`highlight` / `comment` / `qa_clip`）与主题标签（如 `#方法`、`#实验`、`#局限性`）；
  2. 新增「笔记库 / 综述素材」全局视图：支持跨论文按类型、主题标签与关键词检索，点击任意笔记直接回跳原论文对应页并定位高亮；提供「综述素材篮」多选一键复制为带规范引文占位符的 Markdown 综述素材。

---

### B7. 缺少规范引文生成、条目导出及 Word/WPS 插件
- **状态**：⬜ 待排期（依赖 **B2**）
- **所属模块**：`paper_reader-front`（第一阶段）/ 独立 Office 插件（远期）
- **问题描述**：无法一键生成标准引文与参考文献表，无 BibTeX/RIS 条目导出，暂无 Word/WPS 写作联动。
- **具体解决方式（拟定方案）**：
  1. **第一阶段（零造轮子标准导出）**：将 `paper_metadata` 映射为国际标准 **CSL-JSON**，前端引入 MIT 协议的 **`citation-js`**，一键复制 **GB/T 7714、APA 7、IEEE** 规范引文与参考文献表，并一键导出 `.bib`（BibTeX）/ `.ris`（EndNote/Zotero）；
  2. **远期阶段**：开发 Office.js Add-in / WPS 加载项实现正文插引与自动排文献表。

---

### B8. 缺失关联阅读（参考文献跳转 & 书架相关论文推荐）
- **状态**：⬜ 待排期（依赖 **B2、C2**）
- **所属模块**：`deepagents_lab` + `paper_reader-backed` + `paper_reader-front`
- **问题描述**：不解析论文内参考文献、不能点击跳转引文，也不根据已读论文推荐书架内相近文献。
- **具体解决方式（拟定方案）**：
  1. **书架内相关论文推荐（低成本先行）**：在用户权限边界 `allowed_paper_ids` 内计算当前论文 L1 卡片向量与其他论文的余弦相似度，零额外 LLM 成本在侧边栏展示 Top 5 相关论文，支持一键跳转或发起横向对比；
  2. **参考文献解析与跳转（进阶）**：离线解析 MinerU 的 `References` 区块入 `paper_references` 表，自动匹配书架内已有论文（点击直接打开），未收录条目支持一键跳 DOI 或按 DOI 入库；后续逐步叠加正文 `[n]` 悬浮引文卡片。

---

### B9. 图片内英文翻译成中文呈现与纯译文对称体验优化
- **状态**：⬜ 待排期（2026-12-22 新增，来源：Notion 用户体验反馈 #5）
- **所属模块**：`deepagents_lab`（多模态翻译）+ `paper_reader-front`（译文展示）
- **问题描述**：
  1. 全文翻译目前不支持将论文图片内部的英文文字翻译为中文呈现；
  2. 纯译文翻译初期呈逐块拆解形态，用户希望更自然地直接对称呈现全文中文译文以方便对照阅读。

---

## 四、C 类详细记录：工程债务、底层底座与远期规划

### C1. 工作区收口与上线安全短板修复（原 Phase 0）
- **状态**：⬜ 待排期
- **所属模块**：`deepagents_lab` + `paper_reader-backed`
- **问题描述**：`deepagents_lab/` 根目录存在临时探测文件与未提交的翻译/强类型重构测试待回归；存在明文配置凭据、CORS 过宽、Python 内网接口缺鉴权与 `ingest` 路径白名单等安全隐患。
- **具体解决方式（拟定方案）**：清理临时文件并跑通全套 Python 单测；将 `application.yml` 敏感凭据改为 `${ENV_VAR}` 注入、收紧 CORS 域名白名单；为 Python `web/api.py` 补齐 `X-Internal-Token` 校验与 `ingest` 路径穿越拦截。

---

### C2. RAG 检索性能升级与向量模型演进
- **状态**：⬜ 待排期
- **所属模块**：`deepagents_lab`
- **问题描述**：现有 BM25 每次查询需全量内存重建，语料增多后变慢；需支持平滑切换至 `qwen3.7-text-embedding`（1024 维 + `instruct`）；缺少支撑跨论文宏观视图的 L1 论文卡片。
- **具体解决方式（拟定方案）**：在 `kb_meta.sqlite3` 建立 `chunks_fts`（SQLite FTS5）替代全量 BM25 重建；记录 `embedding_model`/`embedding_dim` 并保持原文与向量分离以支持无痛建新集合回填；单篇入库时独立生成 L1 Paper Card（含章节一句话摘要与方法摘要向量），查询时按权限边界动态聚合 L2。

---

### C3. MinerU 45s 熔断备用解析通道（2C2G 服务器安全）
- **状态**：⬜ 待排期
- **所属模块**：`deepagents_lab`
- **问题描述**：MinerU 官方 API 报错、额度耗尽或单次排队超 45s 时缺少降级通道；服务器仅 2C2G 无法运行本地视觉模型。
- **具体解决方式（拟定方案）**：新增 `fallback_parser.py`，命中 SHA-256 缓存直出，主通道异常/超 45s 自动熔断切换：识别 `References` 区间直出文本，正文页在 `asyncio.Semaphore` 限流下按页懒渲染 200 DPI JPEG 调云端 VLM 并立即释放 `Pixmap` 防 OOM，优先由 VLM 返回插图归一化 `bbox` + PyMuPDF 裁图，输出与 `MinerUDocument` 完全兼容的产物，并预留 `LayoutDetector` 插件接口供桌面端接入 DocLayout-YOLO。

---

### C4. 自进化 PPT Agent（当前前端已隐藏入口）
- **状态**：⬜ 待排期（当前 `ENABLE_PPT_STUDIO = false`）
- **所属模块**：`deepagents_lab` + `paper_reader-backed` + `paper_reader-front`
- **问题描述**：现有 PPT 生成入口已按要求隐藏，待后续按企业级闭环重新演进并开放。
- **具体解决方式（拟定方案）**：采用 HITL（先确认大纲）+ Generator-Evaluator（独立上下文审稿，最多 3 轮）+ 共享产物存储；2C2G Web 阶段内环走纯 Python 几何/溢出预检 + 文本 Critic，外环沉淀修改指令与终稿 `.pptx` Diff 偏好库，预留 `VisualRenderer` 接口供桌面端接离屏截图 VLM 审稿。

---

### C5. 使用文档改为单文件 Markdown 维护
- **状态**：⬜ 待排期
- **所属模块**：`paper_reader-front` + `docs/USER_GUIDE.md`
- **问题描述**：目前页面内弹窗 `UserGuideModal.tsx` 与 `docs/USER_GUIDE.md` 为双份维护，修改文案需改两处。
- **具体解决方式（拟定方案）**：将 `UserGuideModal.tsx` 重构为通过 Vite `?raw` 直接导入单一 Markdown 文档源，并用现有的 `MarkdownContent.tsx` 分章节渲染（保留 QQ 群二维码卡片），实现“改一处、全处生效”。

---

### C6. 远期 Electron 桌面版形态
- **状态**：⬜ 待排期（远期）
- **所属模块**：新增 `desktop/`
- **问题描述**：2C2G 服务器无法承载本地视觉切图模型、无头浏览器/LibreOffice 离屏渲染与本地文件实时监听。
- **具体解决方式（拟定方案）**：在 Web 版核心接口稳定后，采用 Electron + `electron-vite` 复用同一套 `paper_reader-front` 并以 Sidecar 模式拉起本地 `deepagents_lab`（`safeStorage` 存密钥），无痛挂载前期预留的 DocLayout-YOLO、离屏截图 VLM PPT 审稿与 `chokidar` `.pptx` 自动监听插件。

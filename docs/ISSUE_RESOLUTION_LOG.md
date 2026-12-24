# PaperReader 问题与解决方式追踪台账（Issue & Resolution Log）

> **维护规范（同步自 `AGENTS.md` 第 8 条）**：
> - 本文档与项目问题调度清单保持编号严格一致（`A*` / `B*` / `C*`），作为全项目持续演进的**问题—根因—解决方式—验收记录**台账。
> - 每次新增问题、方案对齐或问题修复验收后，必须同步更新对应条目的状态、实际落地方案、涉及文件、验证结果与更新时间。
> - 严格区分**「已落地实现」**与**「拟定解决方案（尚未落地）」**，不混淆现状与规划。

- **最后更新时间**：2026-12-24
- **进度总览**：共 **33** 项 ｜ ✅ 已完成 **18** 项 ｜ 🔄 进行中 **0** 项 ｜ ⬜ 待排期 **15** 项

---

## 一、快速索引总表

| 编号 | 类别 | 模块 | 问题标题 | 依赖项 | 体量 | 当前状态 |
|---|---|---|---|---|---|---|
| **A1** | 体验 Bug | 前端主题 | 深色模式配色与对比度错乱 | 无 | S | ✅ 已完成 |
| **A2** | 体验 Bug | 阅读器目录 | 目录高亮错位、章节定位与右侧翻译联动 | 无 | S | ✅ 已完成 |
| **A3** | 体验 Bug | PDF 批注 | 多行高亮重叠横线修复与高亮视觉优化 | 无 | S | ✅ 已完成 |
| **A4** | 交互优化 | 科研小组 | 共享论文仅支持单选，缺少多选与一键全选 | 无 | S | ✅ 已完成 |
| **A5** | 体验 Bug | AI 标签 | AI 标签框遮挡正文无法二次划词或二次框选提问 | 无 | S | ✅ 已完成 |
| **A6** | 交互优化 | 阅读器视图 | 缺少「无笔记纯净阅读」临时隐藏开关 | 无 | S | ✅ 已完成 |
| **A7** | 交互优化 | PDF 缩放 | PDF 放大/缩小未跟随鼠标光标位置 | 与 A8 合并 | S | ✅ 已完成 |
| **A8** | 体验 Bug | PDF 缩放 | PDF 缩放时画面闪烁、抖动且不够丝滑 | 与 A7 合并 | S | ✅ 已完成 |
| **A9** | 体验 Bug | AI 配置/额度 | 预设模型版本异常与免费解析次数提示混淆 | 无 | S | ✅ 已完成 |
| **A10** | 交互优化 | 论文上传 | 拖拽/选择上传仅支持单篇，缺少多篇批量上传 | 无 | S | ✅ 已完成 |
| **A11** | 交互优化 | AI 提问 | AI 对话框不支持粘贴/上传截图提问 | 无 | M | ⬜ 待排期 |
| **A12** | 体验 Bug | 全文翻译 | 跨页翻译对应中英文框选不对称/错位 | 无 | S | ✅ 已完成 |
| **A13** | 体验 Bug | 表格翻译 | 表格翻译单元格文字粘连重叠 | 无 | S | ✅ 已完成 |
| **A14** | 交互优化 | 译文阅读 | 右侧译文面板缺少划词交互功能 | 无 | S | ✅ 已完成 |
| **A15** | 体验 Bug | 算法块翻译 | 算法伪代码块（Algorithm）整块未被翻译 | 无 | S | ✅ 已完成 |
| **A16** | 体验 Bug | 前端顶栏 | 窄屏/高缩放倍率下顶栏导航与右侧按钮重叠 | 无 | S | ✅ 已完成 |
| **A17** | 体验 Bug | 前端主题 | 夜间模式对话输入框聚焦时变纯白发亮 | A1 | S | ✅ 已完成 |
| **A18** | 体验优化 | 前端动效与性能 | 工作台侧栏平滑开合、PDF 同频适配、全站动效与中英对照防卡顿 | A7, A8 | M | ✅ 已完成 |
| **B1** | 功能演进 | 书架管理 | 缺少合集/文件夹与整篇论文标签 | 无 | M | ⬜ 待排期 |
| **B2** | 功能演进 | 文献元数据 | 上传仅有 PDF，缺少自动解析文章名与结构化元数据 | 无（底座） | M | ⬜ 待排期 |
| **B3** | 功能演进 | 文献采集 | 缺少 DOI/PMID/标题检索入库与浏览器插件 | B2 | L | ⬜ 待排期 |
| **B4** | 功能演进 | 书架检索 | 缺少正文全文检索与多条件组合筛选 | B1, B2, C2 | M | ⬜ 待排期 |
| **B5** | 功能演进 | AI 问答 | 缺少跨多篇论文综合提问与横向对比 | C2 | L | ⬜ 待排期 |
| **B6** | 功能演进 | 笔记体系 | 笔记碎片化，难以检索回链与复用为综述素材 | B2, B7 | L | ⬜ 待排期 |
| **B7** | 功能演进 | 引文写作 | 缺少规范引文生成、条目导出及 Word/WPS 插件 | B2 | M / XL | ⬜ 待排期 |
| **B8** | 功能演进 | 关联阅读 | 缺少文内参考文献跳转与书架相关论文推荐 | B2, C2 | M / L | ⬜ 待排期 |
| **B9** | 体验优化 | 译文排版 | 纯译文连续文章流排版优化（图内英文翻译已决策不做） | 与 A13/A15 合并 | S | ✅ 已完成 |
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
- **验证结果**：用户已确认 A1 在独立窗口实现完成（2026-12-23 发现夜间模式输入框聚焦 `:focus-within` 变白漏覆写，已单列为 **A17** 修复）。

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
- **状态**：✅ 已完成（2026-12-23 终验通过）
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
  7. **参考 Zotero / 小绿鲸的「主锚点整行归一化 + 按宽加权中位数」——彻底消除行内上标尖刺与内部竖线**：
     - **暴露出的现象**：在 `feature [F^N, F^I, F^G]. The multimodal features` 这类含 LaTeX 上标的行内公式中，`pdf.js` 给上标 `N`/`I`/`G` 渲染了独立且极高的 `<span>` 行盒，直接向上捅进上一行正文；同时旧的同行合并条件（`|y0 差| < 4`、`|y0/y1 差| < 6`、间距 `<= 8`）把同一行拆成了 5–6 个碎矩形。聚焦态给每个碎框单独画 `box-shadow` 后，句子中间会出现刺眼的竖线分割和两根竖向尖刺。
     - **核心技术与设计思路（4 阶段管线）**：
       1. *主锚点优先聚类（宽片段定基线，防止离群点带偏）*：不再按 `y0` 盲目排序（上标顶边更高会跳出阅读顺序），而是按**宽度降序**遍历，让 `feature [`、`The multimodal features` 等宽主文本片段先建立每行的稳态基线锚点；
       2. *窄离群尖刺吸收*：对宽度极窄且高度异常的上标/下标（如 `N`、`I`、`G`），只要水平落在当前行包络内且纵向上有交集，就直接吸收进主行簇，且**禁止其修改锚点**；
       3. *同栏水平分段合并 + 按宽加权中位数（Weighted Median）*：行簇内按 `x0` 排序并合并间距 `<= 18` 的片段（覆盖正常词距与 LaTeX `∈`/`=`/`≈` 数学留白，同时避免桥接双栏中缝）；统一用**按宽度加权的中位数**计算该段的 `[y0, y1]`，让窄上标在统计上自然被忽略，最终合并成 **1 条平滑连续矩形**；
       4. *克制的聚焦态分层*：聚焦时将合成组透明度微提（`0.38 → 0.50`），描边收敛为 `1.5px`；由于每一行已是单条连续矩形，聚焦框不再出现内部竖线与上标尖刺，且历史高亮无需迁移即刻生效。
     - **工程取舍：为什么不直接把「整行归一化」放开去高亮独立公式？**
       - *行内公式 vs 独立公式的几何本质不同*：正文行内公式（如 `feature [F^N, F^I, F^G]`、`U_r ∈ R^{M×r}`）90% 是高度一致的主文本，上标/下标只是少数窄离群点，适合用“按宽加权中位数”压成单条平滑矩形；而**独立行间公式**（分式、矩阵、求和上下限）的分子、分母宽度相近且纵向多层堆叠，**没有单一主行基线**——直接用 `DOM getClientRects()` 强行压平会漏掉分子/分母，保留多层则在下划线模式下变成多条杂乱横线甚至穿过符号。
       - *与原生 PDF 引擎（glyph bbox）的边界*：Zotero 等原生阅读器直接从 PDF 字符流读取字形框，而当前方案沿用浏览器 `range.getClientRects()` 并在渲染层做等价归一化——零数据库迁移、立即可修复历史高亮；极端斜排文本或错乱 OCR 层仍受限于 `DOM Range` 与 MinerU `bbox` 质量。
       - *产品取舍结论*：继续保留「跳过独立公式与 `(n)`、保留问 AI / 框选提问」的克制策略（避免公式乱码进入笔记导出、保持版面整洁）。若未来确有“标注核心公式”诉求，应采用 Zotero **Area Highlight（区域高亮）** 思路分层实现——**正文走逐行归一化，独立公式直接吸附整个 `equation.bbox`（色块为单一圆角大框，下划线仅画在公式框最底部单条贯穿线）**。
     - **已知依赖**：公式主体与编号 `(n)` 跳过准确率仍取决于 MinerU 的版面框识别质量；极少数被误标为 `text` 的公式或被包进 `text` 块的 `(n)` 仍会正常高亮。
- **涉及文件**：`paper_reader-front/src/components/pdf-workspace/geometry.ts`、`paper_reader-front/src/components/pdf-workspace/types.ts`、`paper_reader-front/src/components/pdf-workspace/usePdfSelectionInteraction.ts`、`paper_reader-front/src/components/pdf-workspace/PdfPageView.tsx`、`paper_reader-front/src/components/PdfWorkspace.tsx`、`paper_reader-front/src/components/TextSelectionPopover.tsx`、`paper_reader-front/src/components/HighlightEditPopover.tsx`、`paper_reader-front/src/pages/workbench/hooks/usePaperTranslation.ts`、`paper_reader-front/src/pages/workbench/WorkbenchCenterPane.tsx`、`paper_reader-front/src/utils/highlights.ts`、`paper_reader-front/src/index.css`。
- **验证结果**：
  - `npm --prefix paper_reader-front run build`（`tsc -b && vite build`）：退出码 `0`；
  - `npm --prefix paper_reader-front run lint`（`oxlint`）：退出码 `0`（0 errors，30 warnings，改动文件无新增警告）；
  - 方案 A 主体、公式编号 `(n)` 跳过逻辑均已通过用户实测验收；已补充 Zotero / 小绿鲸式「主锚点整行归一化 + 按宽加权中位数」优化并通过构建与 Lint，用户确认保留当前跳过独立公式块的策略。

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
- **状态**：✅ 已完成（2026-12-23，与 A6 合并落地）
- **所属模块**：`paper_reader-front`（PDF 覆盖层交互）
- **问题描述**：对某段落创建 AI 标签后，无法再对该段落内的某句话划词进行 AI 提问或高亮，且框选模式下易误触打开旧标签。
- **根因分析**：持久化 AI 标签框外层 `<div data-annotation-box>` 位于 `z-20` 且直接设置了 `pointer-events-auto`，在浏览器自顶向下的 Hit-Testing 中拦截了底层 `.textLayer` 与高亮命中事件；框选模式拖拽松手触发的 `click` 也会误激活旧标签。
- **具体解决方式（已落地实现，核心技术、底层机制与工程取舍）**：
  1. **彻底去除画布文字徽章 + 100% `pointer-events-none` 事件穿透**：
     - **实测迭代**：初版保留的左上角 `#xxxxxx` 胶囊徽章在 `-top-[22px]` 处仍可能遮挡上方紧邻的行号（如 `182`）或正文；进一步收敛后完全移除画布上的文字徽章，仅保留极细的琥珀色视觉框并设为 `pointer-events-none`（浏览器 Hit-Testing 中 100% 透传给底层 `.textLayer`、高亮命中与框选拖拽）。
     - **工程取舍**：将“查看/打开具体 AI 标签”的交互入口统一收口至左侧栏标签列表（零画布遮挡、零碰撞计算、零双击/拖拽冲突），优先保证学术阅读画面本身绝对干净。
  2. **选中态退出闭环（解耦画布高亮态与右侧对话上下文）**：
     - **根因**：此前点击 PDF 空白处与 `Esc` 退出栈均只清理了 `activeHighlightId` / `activeCitationId`，漏掉了 `activeAnnotationId`，导致标签框一旦选中只能靠点另一个标签切换。
     - **机制**：补齐点击 PDF 空白处与 `Esc` 键逐层退出栈（置于 `activeHighlightId` 之后）对 `activeAnnotationId` 的清理；并刻意**仅清除画布框高亮态而保留右侧已打开的对话记录**——避免用户在阅读 AI 回答时误点 PDF 空白处把对话内容清空（切换新话题仍由右侧「新建对话」显式触发）。
- **涉及文件**：`paper_reader-front/src/components/pdf-workspace/PdfPageView.tsx`、`paper_reader-front/src/components/pdf-workspace/usePdfSelectionInteraction.ts`、`paper_reader-front/src/components/pdf-workspace/usePdfEscapeKey.ts`、`paper_reader-front/src/components/pdf-workspace/types.ts`、`paper_reader-front/src/components/PdfWorkspace.tsx`、`paper_reader-front/src/pages/workbench/WorkbenchCenterPane.tsx`、`paper_reader-front/src/pages/WorkbenchPage.tsx`。
- **验证结果**：
  - `npm --prefix paper_reader-front run build`（`tsc -b && vite build`）：退出码 `0`（`✓ built in 9.00s`）；
  - `npm --prefix paper_reader-front run lint`（`oxlint`）：退出码 `0`（0 errors，26 个存量 warnings，无新增警告）；
  - 待用户页面复测：AI 标签框零徽章遮挡、框内划词与二次框选穿透、点击空白 / 按 `Esc` 仅取消框选中态且右侧对话保留。

---

### A6. 缺少「无笔记纯净阅读」开关
- **状态**：✅ 已完成（2026-12-23，与 A5 合并落地）
- **所属模块**：`paper_reader-front`（阅读器工具栏与覆盖层）
- **问题描述**：阅读带大量高亮、批注、AI 标签的论文（尤其是小组共享论文）时，无法一键临时隐藏所有笔记看纯净原文（要求不删除数据）。
- **根因分析**：现有 `showAnnotations`（工具栏小眼睛按钮）仅隐藏了 AI 标签框与自由文字框，漏掉了 5 色文字高亮/下划线；同时高亮点击并非 DOM 事件，而是基于坐标数组的几何命中测试，未受 `showAnnotations` 控制会产生“幽灵热区”；状态未持久化，也缺少切入清理与显式写入自动解除闭环。
- **具体解决方式（已落地实现，核心技术、底层机制与工程取舍）**：
  1. **状态模型从单一布尔升级为强类型图层集合（`AnnotationLayerVisibility`）**：
     - 将粗粒度开关拆分为 `{ aiAnnotations, highlights, textBoxes }` 三项独立布尔真源，并按“隐藏数”派生按钮三态（全显中性 / 部分隐藏轻提示+小圆点 / 全隐强激活纯净态），同时平滑兼容读取旧版 `pr_show_annotations` 键并迁移持久化至新键 `pr_annotation_visibility`（`try/catch` 兜底兼容无痕模式）。
  2. **渲染层与几何 Hit-Testing 按图层精准同步（杜绝“幽灵热区”）**：
     - 高亮编辑弹层基于坐标反查内存数组触发（几何 Hit-Testing），与 DOM 解耦。按图层独立控制后：隐藏 `highlights` 才短路 `tryOpenClickedHighlight` 并隐藏高亮编辑浮层；隐藏 `textBoxes` 退出 `textBoxMode` 与草稿态；隐藏 `aiAnnotations` 清理 `activeAnnotationId`；而搜索高亮、目录脉冲、AI 引用回指蓝框等**瞬态阅读辅助**始终保留。
  3. **事件驱动清理 + 精准意图自愈**：
     - 延续无 `useEffect` 同步 `setState` 的事件驱动清理思路（避免级联渲染与 Lint 告警）；并在显式写入/定位入口**只自动恢复对应的那一个图层**（如新建高亮只恢复 `highlights: true`，不会强行打开用户刻意藏起的 AI 标签或文字框），纯只读操作（翻译/复制）不打破过滤态。
  4. **悬停多选过滤菜单（替代冗长原生 `title`）**：
     - 移除按钮上的长文字原生 `title` 提示；点击按钮本身保留“一键全隐 / 一键全显”高频效率；鼠标悬停或键盘聚焦时弹出匹配三套主题的多选菜单（勾选隐藏：**AI 标签 / 高亮·下划线 / 文字框**，附「全部显示 / 全部隐藏」快捷项），采用 `150ms` hover bridge 离开延迟防止鼠标跨缝闪烁，并仅在 `e.relatedTarget` 明确移出容器时触发 `blur` 关闭，避免点击复选框时产生竞态误关。
- **涉及文件**：`paper_reader-front/src/types/workbench.ts`、`paper_reader-front/src/components/pdf-workspace/PdfPageView.tsx`、`paper_reader-front/src/components/pdf-workspace/usePdfSelectionInteraction.ts`、`paper_reader-front/src/components/pdf-workspace/types.ts`、`paper_reader-front/src/components/PdfWorkspace.tsx`、`paper_reader-front/src/components/TopToolbar.tsx`、`paper_reader-front/src/pages/workbench/constants.ts`、`paper_reader-front/src/pages/workbench/storage.ts`、`paper_reader-front/src/pages/workbench/hooks/usePdfViewerState.ts`、`paper_reader-front/src/pages/workbench/WorkbenchCenterPane.tsx`、`paper_reader-front/src/pages/WorkbenchPage.tsx`。
- **验证结果**：
  - `npm --prefix paper_reader-front run build`（`tsc -b && vite build`）：退出码 `0`（`✓ built in 9.00s`）；
  - `npm --prefix paper_reader-front run lint`（`oxlint`）：退出码 `0`（0 errors，26 个存量 warnings，无新增警告）；
  - 待用户页面复测：悬停无系统白框提示、三项多选过滤独立生效、部分隐藏/全隐按钮态、点击一键全显/全隐、刷新后保留过滤偏好及三套主题对比度。

---

### A7 & A8. PDF 缩放未跟随鼠标位置 & 缩放时闪烁抖动不够丝滑（已合并落地）
- **状态**：✅ 已完成（2026-12-23，合并推进）
- **所属模块**：`paper_reader-front`（PDF 缩放与视口控制）
- **问题描述**：
  - **A7（优化）**：使用 `Ctrl/Cmd + 滚轮` 或触控板缩放 PDF 时，缩放中心固定在视口垂直中点且无水平补偿，未以鼠标光标所在位置为中心缩放；
  - **A8（Bug）**：连续放大/缩小时画面明显跳帧闪烁，且一格一格跳变不够丝滑。
- **根因分析（已核查 `usePdfScale.ts` 与 `PdfWorkspace.tsx`）**：
  1. `usePdfScale.ts` 原先在 `useEffect` 中用 `requestAnimationFrame` 延迟修改 `container.scrollTop`：浏览器先用旧 `scrollTop` 绘制新尺寸的 1 帧（画面猛跳），下一帧才被拉回，连续缩放即表现为剧烈闪烁；
  2. `onWheel` 未记录 `(clientX, clientY)`，仅按 `clientHeight * 0.5` 补偿垂直方向，无 `scrollLeft` 水平补偿，且按整容器高度乘以倍率会把固定页间距 `gap-5` 算进去导致越往后页漂移越明显；
  3. `onWheel` 存在 `100ms` 硬节流（最高 10fps）+ 固定步进 `onZoomIn/onZoomOut`，触控板捏合与连续滚轮发涩；
  4. `PdfWorkspace.tsx` 滚动容器使用 `flex flex-col items-center` + `overflow-x-auto`，放大超出视口宽度时 Flex `items-center` 向负方向溢出导致左侧内容被裁切且左半边光标锚定失效。
- **具体解决方式（已落地实现，核心技术、底层机制与工程取舍）**：
  1. **渲染管线同步（`useLayoutEffect` 消除闪烁与跳帧）**：
     - **底层机制**：浏览器渲染一帧依次经历 `DOM/样式更新 → 布局（Layout）→ 绘制（Paint）→ 合成（Composite）`。`useEffect` 在 **Paint 之后**异步执行，叠加 `requestAnimationFrame` 会让新页面尺寸以旧 `scrollTop` 被真实绘制 1 帧，下一帧才被滚动条拉回，肉眼即表现为猛跳闪烁；而 `useLayoutEffect` 在 **DOM 提交与 Layout 完成之后、Paint 之前**同步执行。
     - **工程效果**：在浏览器把新尺寸画上屏幕之前，`scrollLeft` 与 `scrollTop` 已精确就位，从渲染管线上彻底消除单帧错位与弹回抖动（与 `PdfPageView` 既有的离屏双缓冲 Canvas 配合，同时根治布局跳帧与栅格白屏两类闪烁）。
     - **附加收益**：将缩放回调与最新 `scale` 的 ref 同步一并迁入 `useLayoutEffect`，避免在 render 阶段写 ref，符合 React Compiler 并发安全约定并消除了既有 `react(refs)` 警告。
  2. **双轴页内归一化比例锚定（数学消除 `gap` 与多页累积漂移）**：
     - **简化做法的缺陷**：直接用 `scrollTop * (nextScale / prevScale)` 默认容器高度与 `scale` 严格成正比，但多页列表中的固定像素 `gap-5`、顶部/底部 `padding` 并不随缩放变化，翻到后页时误差会随页码线性放大；同时忽略水平轴导致放大查看宽图/公式左半边或右半边时目标不断跑出视口。
     - **核心原理**：在缩放提交前，采样目标点（滚轮/捏合取鼠标 `(clientX, clientY)`，工具栏按钮/快捷键取视口中心）所在页面（若落在页间隙中取纵向距离最近页），计算其在**该页自身矩形**内的归一化比例 `(relX, relY)` 与相对于滚动容器视口左上角的像素偏移 `(pointerX, pointerY)`。由于页内比例与缩放倍率及页间距完全无关，新 `scale` 生效后通过 `getBoundingClientRect()` 差值叠加 `scrollLeft/scrollTop`（避免 `offsetLeft/offsetTop` 受 `offsetParent` 影响），在任何 `padding`、边框、`mx-auto` 布局下都满足数学恒等精确还原，并同步支持水平/垂直双轴锚定。
     - **非滚轮缩放一致性**：通过被动 `scroll` 监听轻量维护最新视口中心锚点（零 React 重渲染），并在每次 `useLayoutEffect` 还原后刷新锚点且对中心锚点按最新 `clientWidth/clientHeight` 重算偏移，保证工具栏 `+`/`-`、预设比例、`Ctrl+0` 与侧栏拖拽后的连续缩放同样零 `gap` 误差、零闪烁；首次尚未采样到页面节点时则以同步双轴比例公式兜底。
  3. **rAF 帧合并 + 指数连续缩放（60fps 丝滑手感与两阶段栅格解耦）**：
     - **为什么用指数缩放而非固定步进/线性加减**：人眼对缩放比例的感知是对数/乘性的（从 100% 到 120% 与从 200% 到 240% 主观幅度一致）。使用 `scale * exp(-deltaY * k)` 天然满足**乘性对称**——放大再等量缩小精确回到原倍率，且灵敏度在 50%–500% 全区间一致。
     - **帧合并与输入归一化**：移除 `100ms` 硬节流（最高 10fps），在 `{ passive: false }` 的 `wheel` 监听中立即 `preventDefault()` 拦截浏览器原生整页缩放，将不同 `deltaMode`（像素/行/页）统一归一化到像素并限幅单次异常脉冲（防高惯性甩动暴跳），同一屏幕刷新周期内的多条事件累加到 `pendingDeltaY`，在单个 `requestAnimationFrame` 回调里合并计算并仅提交 1 次状态更新。这样鼠标滚轮每格约 `1.20x`（灵敏度 `0.0018`），触控板双指捏合的高频微小增量则自然呈现出 60fps 细腻连续变化。
     - **两阶段渲染防抖微调**：连续缩放期间 `PdfPageView` 的 `textLayer` 与容器尺寸由纯 CSS 与 `--total-scale-factor` 驱动、零 Canvas 重绘；停手防抖从 `260ms` 收敛至 `200ms`，随后由离屏双缓冲 Canvas 无感替换高清栅格，在 60fps 流畅度与松手后文字锐化速度之间取得平衡。
  4. **Flex 安全居中（修复放大超宽时的左侧负向溢出截断）**：
     - **底层机制**：CSS Flexbox 规范中，`flex-col + items-center` 会强制把比容器更宽的子项向**左右两侧对称溢出**，而滚动容器无法向负坐标滚动（`scrollLeft < 0` 不可达），导致左半页被永久裁切、左侧光标锚定失效。
     - **工程解法**：移除滚动容器上的 `items-center`，改为给页面节点 `[data-page]` 与空态/加载/报错卡片各自添加 `mx-auto`。利用 CSS 自动外边距规则：子项窄于视口时 `auto` 均分实现居中；子项宽于视口时 `auto` 自动坍缩为 `0` 并紧贴左边界，左右双向滚动条与左半边光标锚定完全恢复完整。
  5. **缩放上限收敛至 `500%` 与 Canvas 像素安全护栏**：
     - **数学边界与工程取舍**：标准 A4（`595 × 842 pt`）/ US Letter（`612 × 792 pt`）页面在 `16M` 像素全页 Canvas 上限下，维持 `≥ 1:1` 原生清晰度的临界倍率约为 `565%–574%`；超过该倍率后会因像素拉伸开始发虚。最终将手动缩放范围统一收口为 `MIN_ZOOM_SCALE = 0.5` / `MAX_ZOOM_SCALE = 5.0`（与 Chrome/Edge 内置 PDF 阅读器一致，自适应宽度保留 `4.0` 上限防大屏误跳），确保每一档缩放都保持 `≥ 1.13x` 的真清晰观感。
     - **纵深防御**：同时移除 `PdfPageView.tsx` 中 `outputScale = Math.max(1, Math.min(rawDpr, pixelCap))` 的 `1x` 强下限，严格执行 `Math.min(rawDpr, pixelCap)`，防止超大尺寸 PDF（如宽幅海报/幻灯片）突破 `16M` 像素上限触发显存暴涨或白屏。
- **涉及文件**：`paper_reader-front/src/components/pdf-workspace/usePdfScale.ts`、`paper_reader-front/src/components/pdf-workspace/types.ts`、`paper_reader-front/src/components/pdf-workspace/PdfPageView.tsx`、`paper_reader-front/src/components/pdf-workspace/PdfLoadingSkeleton.tsx`、`paper_reader-front/src/components/PdfWorkspace.tsx`、`paper_reader-front/src/components/TopToolbar.tsx`、`paper_reader-front/src/pages/workbench/constants.ts`、`paper_reader-front/src/pages/workbench/WorkbenchCenterPane.tsx`、`paper_reader-front/src/pages/WorkbenchPage.tsx`。
- **验证结果**：
  - `npm --prefix paper_reader-front run build`（`tsc -b && vite build`）：退出码 `0`（`✓ built in 2.93s`）；
  - `npm --prefix paper_reader-front run lint`（`oxlint`）：退出码 `0`（`0 errors`，`26 warnings`，较改动前 30 条减少 4 条 `usePdfScale.ts` 存量 `react(refs)` 警告，无新增警告）；
  - 已确认 `ENABLE_PPT_STUDIO = false` 未改动、`deepagents_lab/` 无变动；待用户按交接清单在页面手工复测光标双轴锚定、300% 左右完整可滚、连续滚轮/触控板捏合 60fps 零闪烁手感及与划词/A5/A6/A2/双栏翻译的兼容性。

---

### A9. 预设模型版本异常与免费解析次数提示混淆
- **状态**：✅ 已完成（2026-12-23，与 A10 合并落地）
- **所属模块**：`paper_reader-front`（AI 配置弹窗）+ `paper_reader-backed`（模型多模态关键词同步核对）
- **问题描述**：用户配置了 DeepSeek API 后仍看到消耗平台免费解析次数，且预设默认模型名（`deepseek-flash`、`deepseek-v4-pro`、`gpt-6.2-sol`）为虚构/未发布型号导致无法正常调用。
- **根因分析**：
  1. `AiSettingsModal.tsx` 的厂商预设将 DeepSeek 默认值写为 `deepseek-flash`、OpenAI 默认值写为 `gpt-6.2-sol`，反而将真实可用的 `deepseek-chat`、`gpt-4o` 放进了历史预设集合 `LEGACY_PRESET_MODELS`，导致新用户直接踩雷、老用户切预设无法自动纠偏；
  2. 多模态能力启发式识别表（`MULTIMODAL_KEYWORDS`）混入了虚构型号词，容易误导用户选错模型；
  3. 弹窗顶部笼统表述“不消耗公共额度”，把**直连服务商的大模型 API Key** 与 **PDF 版面解析服务 MinerU Token** 混为一谈，导致用户误以为填了大模型 Key 就不该消耗平台赠送的 PDF 免费解析次数。
- **具体解决方式（已落地实现，核心机制与工程取舍）**：
  1. **厂商预设真相源校准 + 历史默认平滑迁移机制**：
     - 将全部厂商预设校准为真实稳定的官方模型 ID（DeepSeek → `deepseek-chat`；OpenAI → `gpt-4o`；阿里云百炼 → `qwen3-vl-plus`；硅基流动 → `Qwen/Qwen3-VL-32B-Instruct`）；
     - **平滑迁移设计**：把此前误写的虚构型号迁入 `LEGACY_PRESET_MODELS`，而将真实型号移出。当用户切换厂商预设时，前端仅在输入框仍是“空白 / 当前默认 / 已知历史默认”时才自动覆写，既能帮误选了虚构型号的老用户无感纠偏，又**绝不覆盖用户手动输入过的自定义模型名**。
     - 同步清理前端 `MULTIMODAL_KEYWORDS` 中的虚构关键词，并核对后端 `UserAiConfigService.java` 的同名常量确认已仅含真实视觉标识，消除前后端分类语义漂移。
  2. **BYOK 双轨密钥心智模型拆解（降低计费误解）**：
     - 在现代 AI 文档系统中，“对话/翻译推理”与“PDF 版面/公式 OCR 解析”属于两条独立调用链、两个独立供应商计费体系。弹窗顶部副标题与两个配置分区显式拆解职责：**大模型 API Key** 直连用户服务商、仅用于问答与翻译、不包含解析额度；**MinerU Token** 独立负责新论文版面解析（全站 SHA-256 秒传命中不扣次；未填个人 Token 时消耗平台免费解析次数，填入官网免费申请的个人 Token 后即切换到个人额度）。
- **涉及文件**：`paper_reader-front/src/components/AiSettingsModal.tsx`（并已核对 `paper_reader-backed/src/main/java/com/workbench/service/UserAiConfigService.java`，其 `MULTIMODAL_KEYWORDS` 本身不含虚构词，无需改动 Java 代码）。
- **验证结果**：
  - `npm --prefix paper_reader-front run build`（`tsc -b && vite build`）：退出码 `0`（`✓ built in 3.73s`）；
  - `npm --prefix paper_reader-front run lint`（`oxlint`）：退出码 `0`（`0 errors`，`26 warnings`，无新增警告）；
  - 未修改 Java 文件，故无需重跑 Maven 单测；已确认 `ENABLE_PPT_STUDIO = false` 未变、`deepagents_lab/` 无变动。待用户在界面手工复测切换 DeepSeek/OpenAI 预设及三套主题下的对比度。

---

### A10. 拖拽/选择上传仅支持单篇，缺少多篇 PDF 批量上传
- **状态**：✅ 已完成（2026-12-23，与 A9 合并落地）
- **所属模块**：`paper_reader-front`（上传弹窗与书架/工作台回调）
- **问题描述**：上传弹窗拖拽与文件选择目前一次仅支持 1 篇 PDF，批量导入文献操作繁琐，建议支持多篇批量队列上传与独立进度展示。
- **根因分析**：`UploadPaperModal.tsx` 仅维护单个 `file` 状态且 `<input type="file">` 未开启 `multiple`；与 A4（短字符串 ID 批量共享）不同，大体积二进制 PDF 打包进单个后端 `/batch` 接口会撞穿 Nginx/Spring Boot 请求体上限并在 2C2G 服务器引发内存峰值/OOM，且无法做单篇独立进度与部分失败重试。
- **具体解决方式（已落地实现，核心技术、底层机制与工程取舍）**：
  1. **复用单文件端点 + 前端受控串行队列（`concurrency = 1`）——对比后端 `/batch` 的工程取舍**：
     - **为何不新增后端 `/upload/batch`**：单篇 PDF 可达数 MB～数十 MB，多篇打包为单次 `multipart/form-data` 请求极易突破请求体上限，且 Spring Boot 同步读入字节流在 2C2G 服务器上会放大瞬时内存峰值导致 OOM；更关键的是，单请求无法呈现逐篇进度，且一旦某篇失败容易造成整批重试的重复传输。
     - **为何采用串行（`concurrency = 1`）而非并发 `Promise.all`**：一方面将服务器瞬时上传内存开销稳定压在“1 篇”水平；另一方面避免多篇同时上传触发平台 MinerU 免费解析额度计数的并发竞态；同时天然支持单篇独立状态机（`pending → uploading → ready / processing / local_only / error`）与细粒度失败隔离。
  2. **输入边界防护与幂等去重（Client-Side Guardrails）**：
     - 开启 `<input multiple>` 并在每次 `onChange` 后重置 `e.target.value = ''`（解决浏览器对“移除后重选同一文件”不触发 `change` 事件的经典陷阱）；
     - 统一入口处理多选与多次拖拽追加，自动过滤非 PDF 文件并给出明确跳过提示，基于复合指纹（`name + size + lastModified`）做客户端去重，并设置单批上限 **20 篇**，防止误拖整个文件夹卡死浏览器或撑爆队列。
  3. **单篇/多篇自适应状态机与部分失败隔离重试（Partial Failure Isolation）**：
     - `items.length === 1` 时保持原有轻量单篇表单（可编辑论文显示标题，上传完自动关闭并打开阅读器），同时支持继续拖入/点击追加无缝升级为批量队列；
     - `items.length >= 2` 时切换为可滚动队列视图，逐篇 `try/catch` 包裹上传调用，单篇异常仅标记该项 `error` 与原因并继续推进后续文件；
     - 批量统计汇总从队列条目本身**派生计算**（而非维护独立计数副本），确保点击「仅重试失败项」时只重传 `status === 'error'` 的条目、绝不重复上传已成功论文，且重试结束后汇总状态自动收敛更新。
     - 兼容后端双字段命名（`instantHit ?? instant_hit`、`mineruQuotaExceeded ?? mineru_quota_exceeded`），将 `READY`/秒传、`PROCESSING`、`LOCAL_ONLY`（含免费额度耗尽引导）以语义化徽章清晰区分。
  4. **方案 A 完成态留停与解耦回调契约**：
     - 批量模式下完成后**弹窗保持打开展示导入汇总**，由用户点击「完成」清空队列并关闭，避免强行跳转进其中某 1 篇打断批量心智；上传进行中锁定遮罩点击、`×` 与 `Esc` 防止误关中断队列；
     - 通过可选的 `onItemUploaded` 与 `onBatchComplete` 回调解耦父页面行为：书架页在每篇成功及整批完成后静默刷新列表，让 `PROCESSING` 论文立即入架并交由既有的 2.5s 轮询追踪解析进度（不弹单篇 Toast 刷屏）；工作台页仅刷新列表，绝不在循环中连续切换当前阅读论文引发阅读器反复重载。
- **涉及文件**：`paper_reader-front/src/components/UploadPaperModal.tsx`、`paper_reader-front/src/pages/LibraryPage.tsx`、`paper_reader-front/src/pages/workbench/WorkbenchOverlays.tsx`、`paper_reader-front/src/pages/workbench/hooks/usePaperLifecycle.ts`、`paper_reader-front/src/pages/WorkbenchPage.tsx`。
- **验证结果**：
  - `npm --prefix paper_reader-front run build`（`tsc -b && vite build`）：退出码 `0`（`✓ built in 3.73s`）；
  - `npm --prefix paper_reader-front run lint`（`oxlint`）：退出码 `0`（`0 errors`，`26 warnings`，无新增警告）；
  - 已确认 `ENABLE_PPT_STUDIO = false` 未变、`deepagents_lab/` 无变动。已修复批量队列行在夜间模式下的发白问题（将未纳入主题映射的 `bg-white/80` 与 `divide-[#ECEAE4]` 改为已映射的 `bg-white` + `border-b border-[#ECEAE4] last:border-b-0`，与三套主题变量统一）。待用户在页面手工复测：单篇模式、3～5 篇混合非 PDF 拖拽、批量完成汇总留停、模拟单篇失败后「仅重试失败项」以及书架实时轮询。

---

### A11. AI 对话框不支持粘贴/上传截图提问
- **状态**：⬜ 待排期（2026-12-22 新增，来源：Notion 用户体验反馈 #4a）
- **所属模块**：`paper_reader-front`（右侧对话输入框）+ `paper_reader-backed` + `deepagents_lab`
- **问题描述**：目前仅支持对 PDF 原文框选提问，不支持在 AI 输入框直接 `Ctrl+V` 粘贴截图或上传图片向多模态模型提问。

---

### A12. 跨页翻译对应中英文框选不对称
- **状态**：✅ 已完成（2026-12-24，包 2 与 A14 合并落地）
- **所属模块**：`paper_reader-front`（双栏对照与译文同步）+ `deepagents_lab`（MinerU 块坐标提取与翻译快照）
- **问题描述**：双栏对照模式下，同页跨栏（左栏底→右栏顶）或跨页续段（第 N 页底→第 N+1 页顶）对应的左侧英文 PDF 框选高亮与右侧中文译文块出现漏框/不对称。
- **根因分析**：
  1. **数据契约降维丢失**：MinerU 会将跨栏/跨页自然段合并为单个译文块，但既有契约把“1 个译文块 ↔ 多个物理矩形（1 对多）”压缩为单个 `(pdf_page, bbox)`，导致单矩形只能覆盖前半截而丢失右栏顶部或下一页顶部的后半截；
  2. **MinerU 产物结构实证发现**：核查仓库真实 MinerU 输出（`mineru-sample` 21 页英文综述与 `2022-mineru` 8 页中文论文）确认，`*_content_list_v2.json` 仅保留起始段单框且丢失行级坐标，而同目录的 `layout.json` 完整保存了 `para_blocks[].lines[].bbox`；**更关键的是，MinerU 对部分跨页合并段（如 `mineru-sample` 的 6 处、`2022-mineru` 的 4 处，含 1 处左栏底→右栏底→次页左栏顶 3 段合并）并未在续页行上标注 `page_idx`**，仅表现为行坐标从页底/右栏大幅回跳到左上角。
- **具体解决方式（已落地实现，核心技术、底层机制与工程取舍）**：
  1. **1 对多向后兼容契约（Primary Anchor + `source_regions[]`）**：
     - 保留原有 `pdf_page`、`bbox` 作为主锚点（继续服务目录跳转、滚动居中与历史调用方，零破坏性变更），新增可选有序数组 `source_regions?: Array<{ pdf_page, bbox }>` 完整表达同一逻辑段分布在同页多栏或跨页多处的全部物理矩形；前端合并块更新时保护既有非空 `source_regions` 不被缺失字段的增量事件覆盖。
  2. **Layer 1 后端真源提取与零停机平滑升级**：
     - **优先级与行框聚类算法**：优先兼容未来版本可能直接在 `content_list_v2` 输出的 `source_regions`/`bboxes`/`lines`；缺失时自动关联同目录 `layout.json`/`*_middle.json`，按“块类型兼容 + 交并比（IoU ≥ 0.70）或四边贴近”精准匹配到对应 `para_block`，将其有序行框归一化至 0–1000 空间后按**三种物理跳变规则**聚类切段并求紧凑外接矩形：
       1. *显式跨页*：`page_idx`/`pdf_page` 变化；
       2. *同页换栏*：前一行位于左半栏、后一行位于右半栏且纵向明显上跳（`y0` 回跳 > 30），防止双栏合并框横穿中缝；
       3. *隐式跨页*：行未携带 `page_idx`，但坐标从页底右栏（或单栏页底）大幅回跳至页面左上区（且受总页数上限约束防止越界）。
     - **实测效果**：在真实样本上精准识别出 `mineru-sample` 的 **16 个**多区域块（10 同页跨栏 + 6 跨页）及 `2022-mineru` 的 **7 个**多区域块（含 **3 区域**跨栏+跨页段落），普通单栏块零误拆。
     - **SQLite 零停机迁移 + 惰性回填**：建库/打开老库时通过 `PRAGMA table_info` 检测缺失列并自动 `ALTER TABLE` 增补 `source_regions_json`；对 SHA-256 未变化的存量缓存直接按 `layout.json` 惰性回填多框坐标，**无需重跑 LLM 翻译或重新上传论文**；同步收紧 `previous_page_context_readonly` 提示词，明确禁止将上一页上下文重复翻译或吞并本页独立块。
  3. **Layer 2 前端 `pdf.js` 文本层定向几何补齐兜底（拯救无 `layout.json` 的老论文）**：
     - **为何需要双层互补**：仅靠后端真源无法挽救历史仅导入 `content_list_v2` 或 MinerU 自身漏行坐标的老论文；而全量在前端做全页文本搜索既慢又易误框重复词。
     - **4 步低延迟定向匹配（零等待交互 + 防竞态）**：点击译文块时先**立即高亮并滚动主框**（有真源多框时 0ms 同步全亮），仅对无多框且长度 ≥ 120 的正文块异步复用 `usePdfDocument` 已缓存的 `TextContent`：
       1. *覆盖率短路*：用 `convertToViewportPoint` 换算 0–1000 坐标，统计原框覆盖文本占比（≥ 75% 即视为完整，直接短路返回）；
       2. *剩余锚点提取*：切出未覆盖文本并提取头尾锚点（同时适配英文词序列与中文无空格二元组）；
       3. *双定向候选区搜索*：仅搜索「同页右栏顶部」与「下一页上半区（双栏优先左半栏）」，绝不扫描全页正文；
       4. *置信度校验与缓存*：要求词/二元组重叠率 ≥ 60% 且双栏不跨中缝才输出第二框并按 `paperId + block_id` 缓存，配合单调递增序号防快速连点竞态覆盖；任一步置信度不足均静默回退单框，宁可少框绝不误框。
- **涉及文件**：`deepagents_lab/src/deepagents_lab/mineru.py`、`deepagents_lab/src/deepagents_lab/translation.py`、`deepagents_lab/tests/test_translation.py`、`paper_reader-front/src/types/workbench.ts`、`paper_reader-front/src/pages/workbench/translationState.ts`、`paper_reader-front/src/components/pdf-workspace/resolveCrossRegionHighlights.ts`、`paper_reader-front/src/components/pdf-workspace/types.ts`、`paper_reader-front/src/components/PdfWorkspace.tsx`、`paper_reader-front/src/pages/workbench/hooks/usePaperTranslation.ts`。
- **验证结果**：
  - 真实 MinerU 样本核验：`mineru-sample`（21 页 / 572 块）检出 16 个多区域块（10 同页跨栏 + 6 跨页），`2022-mineru`（8 页 / 182 块）检出 7 个多区域块（含 3 区域跨栏+跨页段 `p1-b15`）；
  - Python 单元测试（`deepagents_lab\.venv\Scripts\python.exe -m unittest tests.test_translation tests.test_mineru_api -v`）：**18/18 OK**（1.689s，含同页跨栏、隐式跨页及老 SQLite `ALTER TABLE` + 惰性回填用例）；
  - 前端 `npm --prefix paper_reader-front run build`（`tsc -b && vite build`）：退出码 `0`（`✓ built in 3.90s`）；
  - 前端 `npm --prefix paper_reader-front run lint`（`oxlint`）：退出码 `0`（`0 errors`，`26 warnings`，无新增警告）；
  - 已确认 `ENABLE_PPT_STUDIO = false` 未变；待用户启动服务在真实双栏/跨页论文上做手工终验。

---

### A13. 表格翻译渲染文字粘连重叠
- **状态**：✅ 已完成（2026-12-24，包 1 与 A15 + B9 合并落地）
- **所属模块**：`deepagents_lab`（表格翻译）+ `paper_reader-front`（表格 HTML 渲染）
- **问题描述**：部分英文表格翻译后，单元格内多行内容丢失换行或样式异常，导致文字粘连重叠（如多行方法名挤成一串）难以阅读。
- **根因分析**：
  1. **提取粒度错位（节点级 vs 单元格级）**：原 `_TableTextExtractor` 在 `HTMLParser.handle_data` 中将每个裸文本节点直接按 `" | "` 扁平拼接，一方面丢失了 `td`/`th` 单元格内的 `<br>`、`<p>`、`<div>`、`<li>` 与原始 `\n` 换行边界，另一方面还会把同一单元格内的行内标签（如 `<b>`、`<span>`）误拆成多个列分段；
  2. **协议歧义风险**：前端 `buildTableRenderData` 依赖按 `\r?\n` 切分表题行（caption）、表格数据行（pipeLine）与表注行（footnote）；若单元格内部直接使用裸 `\n`，会把一条表格数据行截断成多行导致 `isPipeTableLine` 识别失败；
  3. **回填与 CSS 折叠**：前端原按裸 `SHOW_TEXT` 节点回填，无法重建被压平的换行节点，且 `.translation-table-wrap td/th` 缺少 `white-space: pre-line`，导致浏览器把文本中的 `\n` 折叠成单空格而发生粘连。
- **具体解决方式（已落地实现，核心技术、底层机制与工程取舍）**：
  1. **单元格边界状态机提取 + 零歧义 `<br>` 行内换行协议**：
     - **底层机制**：在 HTML 解析器中维护单元格嵌套深度，将 `<td>`/`<th>` 视为独立语义单元。进入单元格后收集全部子文本，仅在 `<br>`、块级闭合标签（`</p>`/`</div>`/`</li>`）或原文 `\n` 处插入逻辑换行，行内多余水平空白折叠为单空格、空行剔除，再统一以 **`<br>`** 串接成单条单元格文本；单元格之间继续沿用 `" | "` 分隔，同时对无 `<td>`/`<th>` 包裹的极端 HTML 保留兜底冲刷不丢字。
     - **为何选 `<br>` 而非裸 `\n`（关键协议取舍）**：
       1. *与现有行协议零冲突*：整张表格的单元格序列依然严格落在一行 `pipeLine` 内，完全不破坏表题/表格/表注的三段式按行切分；
       2. *LLM 指令遵循率更高*：大语言模型在 JSON 字符串中容易吞掉或误转义 `\\n`，而对显式 HTML 标记 `<br>` 的位置与数量保留率显著更稳定；
       3. *顺带修复行内标签误拆列*：同一单元格内的 `<b>`、`<span>` 不再被误切成多个 `" | "` 列段。
  2. **双路 Prompt 约束注入**：
     - 在批量翻译、纯文本兜底与单块重试三条路径中，只要包含 `table` 块，均动态追加表格专用规则，要求严格保持 `" | "` 数量顺序与单元格内所有 `<br>` 标记，避免将多条方法缩写合并成一行。
  3. **XSS 安全的单元格 1:1 DOM 注入 + 老缓存兼容 + CSS 防折叠双保险**：
     - **注入优先级策略**：前端优先按非空 `th`/`td` 单元格数量与 `" | "` 分段 1:1 匹配回填，将 `<br>`（以及模型偶尔吐出的 `\n`）按正则拆行后通过 `createTextNode` + `createElement('br')` 逐节点安全构造——**绝不直接拼接未转义 HTML 字符串**，并继续经过 `DOMPurify.sanitize` 白名单净化与 `renderLatexInHtmlElement` 逐文本节点渲染 KaTeX 公式（公式节点不干扰 `<br>`）；
     - **向后兼容**：分段数与单元格数不一致时，自动回退到原有的裸文本节点映射及兜底重建表逻辑（二者均同步支持 `<br>`/`\n` 换行），保证历史老缓存零回归；
     - **CSS 兜底**：在表格单元格样式中增加 `white-space: pre-line;`，在保留换行符语义的同时允许超长单词自然折行，杜绝任何渲染路径下的文字粘连。
- **涉及文件**：`deepagents_lab/src/deepagents_lab/translation.py`、`deepagents_lab/tests/test_translation.py`、`paper_reader-front/src/components/PaperTranslationPane.tsx`、`paper_reader-front/src/index.css`。
- **验证结果**：
  - Python 翻译单测（`.venv` 未装 `pytest`，使用标准库 `python -m unittest tests.test_translation -v`）：**13/13 OK**（含新增表格 `<br>`/`<p>`/`\n` 保留、行内标签不拆列、无 `td`/`th` 兜底及批量/兜底/单块重试 Prompt 注入用例）；
  - 前端 `npm --prefix paper_reader-front run build`（`tsc -b && vite build`）：退出码 `0`（`✓ built in 4.56s`）；
  - 前端 `npm --prefix paper_reader-front run lint`（`oxlint`）：退出码 `0`（`0 errors`，`26 warnings`，无新增警告）；
  - 待用户启动服务对含多行方法名单元格的论文表格重译做手工终验（换行清晰、无粘连、LaTeX 正常）。

---

### A14. 右侧译文面板缺少划词交互功能
- **状态**：✅ 已完成（2026-12-24，包 2 与 A12 合并落地）
- **所属模块**：`paper_reader-front`（右侧翻译面板）
- **问题描述**：目前仅左侧 PDF 原文支持划词操作，右侧译文面板选中文字时无法快捷提问 AI、复制或反查定位左侧原文，且拖选松手容易误触发整块点击导致左侧 PDF 滚动跳走。
- **具体解决方式（已落地实现，核心技术、底层机制与工程取舍）**：
  1. **轻量化范围收敛（拒绝脆弱的译文侧持久化划线）**：
     - 译文属于由 LLM 动态生成且支持单块重译的派生内容，若把字符偏移或划词坐标持久化落库，重译后极易发生错位失效；因此聚焦高频、零错位的纯前端轻量动作——**问 AI / 复制**（经实测反馈移除冗余的「定位原文」按钮，因点击译文块本身已直接联动左侧 A12 多框高亮定位），直接复用左侧既有的 `onAskTextSelection` 提问链路，零后端改动、浮层更紧凑不易与块顶操作栏拥挤。
  2. **原生 `Selection` 边界校验 + 自适应防裁切定位**：
     - 在译文正文滚动区 `mouseup` 时读取 `window.getSelection()` 与 `Range`，通过起止节点祖先校验确保选区真正落在 `[data-trans-block]` 正文内并排除按钮、输入框与浮层自身；经 `O(1)` 块索引映射取回所属 `TranslationBlock` 的 `pdf_page` 与 `bbox`。
     - 将选区 `range.getBoundingClientRect()` 换算为相对译文 `<section>` 外框的局部坐标：水平方向按浮层半宽 `clamp` 防左右溢出裁切，顶部余白 `< 56px` 时自动翻转到选区下方弹出。
  3. **交互视觉同源与零冲突事件模型**：
     - 复刻左侧 `TextSelectionPopover` 的深色毛玻璃胶囊（外层负责绝对定位与居中变换、内层挂载 `.ios-popover-enter` 避免动画覆盖 `translate` 产生横向跳动），并给浮层 `mousedown` 加 `preventDefault()` 防止点击按钮瞬间丢失原生文本选区；
     - **拦截划词松手误触整块点击**：浏览器拖拽选词松手时会依次触发 `mouseup → click`，在译文块点击处理器入口检查是否存在非折叠非空 `window.getSelection()`，若存在立即短路跳过，彻底消除拖选译文时左侧 PDF 意外跳动；
     - **衍生作用域收起（无 `useEffect` 级联渲染）**：为划词态绑定 `scopeKey = paperId + viewMode` 在渲染期自然失效（规避 Lint `set-state-in-effect` 警告），同时在滚动、按 `Esc`、点击外部空白或切换论文/模式时立即收起，并在复制成功 650ms 后平滑关闭（卸载自动清理定时器）。
- **涉及文件**：`paper_reader-front/src/components/PaperTranslationPane.tsx`、`paper_reader-front/src/pages/workbench/WorkbenchCenterPane.tsx`。
- **验证结果**：
  - 前端 `npm --prefix paper_reader-front run build`（`tsc -b && vite build`）：退出码 `0`（`✓ built in 3.90s`）；
  - 前端 `npm --prefix paper_reader-front run lint`（`oxlint`）：退出码 `0`（`0 errors`，`26 warnings`，无新增警告，消除 `useEffect` 重置状态引发的额外警告）；
  - 已确认 `WorkbenchPage.tsx` 原已将 `conversation.handleRegionSelected` 透传给 `WorkbenchCenterPane` 作为 `onAskTextSelection`，直接复用零冗余改动；待用户在「中英对照」与「纯译文」两种模式及三套主题下手工终验。

---

### A15. 算法伪代码块（Algorithm）整块未被翻译
- **状态**：✅ 已完成（2026-12-24，包 1 与 A13 + B9 合并落地）
- **所属模块**：`deepagents_lab`（MinerU 块分类与翻译流水线）+ `paper_reader-front`（译文块交互与样式）
- **问题描述**：论文中的 `Algorithm` 伪代码块（如算法标题 `Algorithm 1 Overall procedure...`、输入输出与自然语言步骤）未被翻译，整块保持英文原样。
- **根因分析**：后端初始化、旧缓存回填与单块重试三条路径均把 `algorithm` 与纯程序 `code` 一并硬编码为 `skipped` 并原样抄回英文，且未译检测未覆盖 `algorithm`；前端 `blockCanTranslate` 亦屏蔽了 `algorithm` 的单块翻译按钮与状态统计。
- **具体解决方式（已落地实现，核心技术、底层机制与工程取舍）**：
  1. **语义边界区分：`algorithm`（自然语言伪代码）vs `code`（可执行源码）**：
     - 科研论文中的 `Algorithm` 块包含算法标题、输入输出说明与大量自然语言步骤描述，读者强烈需要中文译文；而真实程序 `code` 块（如 Python 函数实现）对关键字、标识符与缩进极其敏感，翻译极易破坏语义。
     - 因此将二者拆开治理：`algorithm` 解锁进入 `pending` 正常参与翻译流水线、单块重译与未译中文自检（`repair_untranslated_blocks`）；`code` 继续保持 `skipped` 原样透传、零 LLM 消耗。
  2. **幂等式老缓存无感迁移（Schema/Data Lazy Migration）**：
     - **设计思路**：相比要求用户重新上传/重新解析论文（耗费 MinerU 额度与等待时间），采用在 `ensure_initialized` 读取缓存时触发的惰性幂等迁移——对历史缓存中处于 `skipped` 状态、原文变更或与英文原文完全一致且未译出中文的 `algorithm` 块，自动清空占位译文并复位为 `pending`，同时仅将原本 `done` 的对应页回退至 `idle`；而已成功译出中文的 `algorithm` 块绝不回退覆盖。
     - **工程收益**：存量老论文无需重跑解析即可自动解锁“一键翻全篇”与单块翻译，重复打开同一论文幂等零副作用。
  3. **结构保留型伪代码 Prompt 工程**：
     - 沿用既有的 `<<MATH_*>>` 与 `<<CITE_*>>` 无损占位保护机制，在批量、兜底与单块重试三条路径为 `algorithm` 动态注入专用指令：仅翻译标题与自然语言步骤，严格保留逐行换行、缩进层级、步骤编号与 `Require:`/`for ... do`/`if ... then`/`end for`/`return` 等控制流结构，兼顾可读性与学术严谨性。
  4. **前端三线伪代码（Booktabs）学术排版与单块交互放行**：
     - 放行 `algorithm` 的单块翻译/重译交互与页面状态统计，并渲染为学术论文经典的上下实线（三线表风格）柔和底色块，交由 `MarkdownContent` 解析换行（`breaks: true`）与行内/行间 `$LaTeX$` 公式（特意未叠外层 `whitespace-pre-wrap`，避免与 `marked` 生成的 `<br>\n` 叠出双倍空行）；译文为空时以略柔化的原文展示，支持悬停「翻译 / 原文对比 / 复制」。
- **涉及文件**：`deepagents_lab/src/deepagents_lab/translation.py`、`deepagents_lab/tests/test_translation.py`、`paper_reader-front/src/components/PaperTranslationPane.tsx`。
- **验证结果**：
  - Python 翻译单测（`.venv` 未装 `pytest`，使用标准库 `python -m unittest tests.test_translation -v`）：**13/13 OK**（含新增 `algorithm` 初始化 `pending` / `code` 保持 `skipped`、专用 Prompt 注入、老缓存 `skipped` 自动解锁迁移及 `repair_untranslated_blocks` 覆盖 `algorithm` 用例）；
  - 前端 `npm --prefix paper_reader-front run build`（`tsc -b && vite build`）：退出码 `0`（`✓ built in 4.56s`）；
  - 前端 `npm --prefix paper_reader-front run lint`（`oxlint`）：退出码 `0`（`0 errors`，`26 warnings`，无新增警告）；
  - 待用户打开含 `Algorithm` 的历史论文复测自动解锁、译文质量、数学公式渲染与三线排版。

---

### A16. 顶栏在窄屏与高缩放倍率下发生重叠
- **状态**：✅ 已完成（2026-12-23）
- **所属模块**：`paper_reader-front`（门户顶部导航栏与操作按钮）
- **问题描述**：把浏览器窗口拉窄，或者把网页放大显示（页面实际可用宽度降到约 650px 以下）时，顶部「我的书架 | 科研小组」切换条会和右侧「上传 PDF」等按钮挤在一起、互相盖住，既看不清也点不到；另外图标按钮在收起文字后，密钥按钮因为旁边多了一个小圆点，被拉成了椭圆，和旁边的圆形按钮不整齐。
- **根因分析**：
  1. **左边被允许压扁，里面的按钮又不肯缩小，结果挤出去撞到右边**：可以把顶栏想成一排排着队的元素。左边装着 Logo 和「我的书架 | 科研小组」切换条的盒子，被设置成了“放不下可以压缩”，但里面真正的切换条和右边那排按钮又都被设置成“死活不缩小”。当窗口变窄、总宽度装不下时，左边的盒子就被强行挤扁，里面的切换条没有地方退，只能向右溢出，正好钻到右边按钮的下面被盖住。
  2. **没有提前算好每个窗口宽度能放下多少东西**：之前只是大致决定“屏幕窄一点就隐藏某几个字的文字”，没有把每一档窗口宽度下「左右留白 + 图标 + 按钮文字 + 按钮间距」的实际宽度逐个加一遍，所以拉到一些常见宽度（比如分屏、高缩放）时还是会超宽打架。
- **具体解决方式（已落地实现，思路与取舍）**：
  1. **空间不够时自动排成两行，空间够时恢复一行**：
     - **核心做法**：把顶栏拆成三个独立块——「品牌图标」「主导航切换条」「右侧功能按钮」。窗口窄或网页放大（宽度小于 `640px`）时，第一行只放品牌图标和右侧按钮，「我的书架 | 科研小组」自动换到第二行并撑满一整行，左右平分；窗口足够宽（`640px` 及以上）时，三块自动回到同一行。
     - **为什么不做成“左右滑动”或“收进菜单按钮”**：做成左右滑动，桌面端用鼠标滚轮很不顺手，还会把入口藏起来；收进菜单按钮（三道杠），每次切换书架和小组都要多点一次。因为主入口只有两个，换行显示既能一眼看到、一点就进，又和手机端的阅读习惯一致。
  2. **按窗口宽度一档一档算账，逐级显示文字**：
     - 给常见窗口宽度（`640px` / `768px` / `1024px` / `1280px`）分别算好能放下的总宽度，留出余量，宽一档才多放出一批文字：
       - 很窄（`< 640px`）：两行显示；窗口极窄（`< 420px`）时连「上传 PDF」也只留图标；
       - 偏窄（`640px` 起）：回到一行，只留「上传 PDF」文字，其他次级按钮只显示图标；
       - 中等（`768px` 起）：再显示品牌名 `Paper Reader`；
       - 较宽（`1024px` 起）：再显示主题名、用户名（超长自动省略号截断）和「退出」文字；
       - 宽屏（`1280px` 起）：全部按钮文字完整显示。
     - 所有按钮都禁止文字中途换行，避免高度固定的圆角按钮里文字竖着挤成两行。
  3. **只显示图标时统一成正圆，状态小圆点挪到右上角**：
     - 收起文字后，所有功能按钮统一成同样大小的圆形，并补上悬停提示与读屏说明，让人知道每个图标是干嘛的；
     - 密钥按钮上的已配置/未配置小圆点，在只有图标时改到右上角悬浮显示（类似手机 App 角标），既不占宽度，也不会把圆形按钮撑变形；等宽屏显示出文字后，再回到文字旁边。
- **涉及文件**：`paper_reader-front/src/components/PortalHeader.tsx`、`paper_reader-front/src/pages/LibraryPage.tsx`。
- **验证结果**：
  - 前端 `npm --prefix paper_reader-front run build`（`tsc -b && vite build`）：退出码 `0`；
  - 前端 `npm --prefix paper_reader-front run lint`（`oxlint`）：退出码 `0`（0 errors，30 个存量 warnings，无新增警告）；
  - 已随提交 `5802159` 推送至 `origin/master`；待用户在实际窄屏与 125%–200% 缩放档位下复核切换流畅度。

---

### A17. 夜间模式下对话输入框聚焦时变纯白发亮
- **状态**：✅ 已完成（2026-12-23，关联 **A1** 深色主题补漏）
- **所属模块**：`paper_reader-front`（全局主题样式与右侧 AI 对话输入区）
- **问题描述**：夜间模式下，平时没点输入卡片时，它呈现出柔和的深色半透明底色，和周围背景很和谐；但只要鼠标一点进去准备打字，整张卡片瞬间变成刺眼的纯白色，连里面的「已选第 X 页」提示条、提示文字和「发送」按钮也跟着一起发白发亮，非常晃眼。
- **根因分析**：
  1. **只管住了“点到自己”，漏掉了“点到里面的东西”**：整个输入卡片是个大盒子，里面装着选区提示条、打字框和发送按钮。大盒子写了“只要里面任意一小块被点中，就把背景变成白色、边框变成亮橙色”。但项目之前做深色模式换色时，只把“鼠标悬停变白”和“直接点到元素本身变白”这两种情况换成了深色，**漏掉了“点到盒子内部子元素时变白”这一种**，于是浏览器照原样把大盒子涂成了纯白。
  2. **白底透穿了上层的半透明色块**：卡片里面的选区提示条和弱化底色并不是实心的，而是像“一层薄薄的半透明有色玻璃”，靠底下垫着的深色背景才能显出柔和的暗色调。一旦底层大盒子变成纯白色，就好像在半透明玻璃底下突然打了一盏白光手电筒，上层所有元素都会被冲得发白刺眼。
- **具体解决方式（已落地实现，思路与取舍）**：
  1. **在全局统一换色的地方补上遗漏**：
     - **工作原理**：项目给浅色、护眼、夜间三套主题分别准备了一套“色板”（定义好各自的背景色、边框色、强调色），再通过一个统一的样式转换层，把页面里原本写死的白色、橙色自动替换成当前主题色板里的对应颜色。
     - 把“点到内部子元素时变白 / 变亮橙色”这两种情况也接进统一转换层后：
       - **浅色模式**：照旧保持白底 + 橙色边框，体验不变；
       - **护眼模式**：变成柔和暖纸色 + 深琥珀边框，不再白一下；
       - **夜间模式**：继续保持柔和的深色半透明底色 + 低调的暖色边框，不再刺眼，上面的提示条和按钮也跟着恢复正常。
  2. **为什么改在全局转换层，而不是只改这一个输入框**：
     - 如果只单独给对话输入框打补丁，将来别的地方再写类似的复合输入框（比如带图标、带清空按钮的搜索框），同样的问题还会再犯一次，而且还要同时维护两套深色适配逻辑。补在全局统一转换层，改动最小、三套主题自动保持一致，以后新增同类输入框也不会再踩坑。
- **涉及文件**：`paper_reader-front/src/index.css`（触发组件：`paper_reader-front/src/components/RightChatPanel.tsx`）。
- **验证结果**：
  - 全项目检索同类写法，确认目前仅对话输入卡片用到该样式；
  - 前端 `npm --prefix paper_reader-front run build`（`tsc -b && vite build`）：退出码 `0`；
  - 前端 `npm --prefix paper_reader-front run lint`（`oxlint`）：退出码 `0`（0 errors，30 个存量 warnings，无新增警告）；
  - **待办**：该 CSS 修复目前位于本地工作区，待用户页面复测确认后一并提交 git 并推送。

---

### A18. 工作台侧栏平滑开合、PDF 同频适配、全站动效体系与中英对照防卡顿
- **状态**：✅ 已完成（2026-12-23，经用户实测验收通过）
- **所属模块**：`paper_reader-front`（三栏工作台、PDF 缩放、全文译文面板、全局动效样式）
- **问题描述**：
  1. 折叠/展开左右侧栏时为硬切（直接销毁/重建 DOM），缺少平滑过渡；
  2. 初始加上侧栏宽度动画后出现四个连锁体验问题：
     - 侧栏滑完后 PDF 才突然跳变适配宽度，存在明显“两段式割裂感”，且默认曲线 `240ms` 手感偏硬；
     - 用 `rAF` 逐帧 `setScale` 驱动同步缩放时掉帧严重（整棵工作台树每帧重渲染）；
     - 改用合成层 `transform` 后，收起侧栏尾帧出现 1 帧缩回抖动；
     - 全站存在多重 `backdrop-filter: blur(...)` 叠加、居中弹层横向跳动、非弹窗组件圆角被覆盖，且**中英对照模式下再拉出 AI 助手时卡顿严重**。
- **根因分析**：
  1. **DOM 卸载无插值态**：`LeftSidebar` 原先 `if (collapsed) return null`，`RightChatPanel` 由条件渲染卸载，CSS `transition` 没有起止帧可供插值。
  2. **逐帧 `setState` 与强制同步布局（Layout Thrash）**：`rAF` 每 16ms 调一次 `viewer.setScale` 会让 `TopToolbar`、所有挂载的 `PdfPageView` 及含大量 KaTeX 公式的 `PaperTranslationPane` 在 `360ms` 内整树重渲染约 22 次，并叠加 `useLayoutEffect` 里的 `getBoundingClientRect()` 阻塞主线程。
  3. **跨帧交接竞争**：动画计时器回调里先同步清除 `transform`（退回旧尺寸），再异步调用 `setScale(targetScale)`，导致浏览器在两步之间绘制出 1 帧“缩回再弹大”。
  4. **多重 `backdrop-filter` 嵌套重模糊**：全屏遮罩 `blur(12px)` 叠加透明度动画、顶栏 `blur(20px)`，以及夜间模式侧栏/译文容器内子卡片与输入框的重复模糊，都会在动画期间触发浏览器反复重跑大面积高斯模糊；此外在模糊层上动画 `scale()` 会逐帧重算高斯核半径。
  5. **译文面板缺少离屏虚拟化**：20 页论文（含大型 `Table 2` / `Table 3` HTML 表格与几十个 KaTeX 公式）全部同时参与实时布局，中英对照分栏宽度在 `360ms` 内逐帧变化时，浏览器被迫每帧把整篇 20 页表格重新排版 1 次（合计约 22 次全量重排）。
  6. **弹层 `transform` 与层叠覆盖**：`HighlightEditPopover` 等居中浮层同时写了内联 `translate(-50%, ...)` 和动画 `@keyframes transform`，后者在动画期会覆盖居中平移造成横向偏跳；Tailwind v4 下非分层 `.ios-modal-enter { border-radius: 22px }` 也会覆盖 `rounded-full / rounded-2xl`。
- **具体解决方式（已落地实现，核心技术、底层机制与工程取舍）**：
  1. **常驻裁剪外壳 + 定宽内层（推挤式侧栏动画）**：
     - 侧栏改为常驻 DOM，外层 `.sidebar-shell` 动画 `width`（`0 ↔ 目标宽度`）并配 `overflow-hidden`、`contain: layout style`；左栏 `justify-end`、右栏 `justify-start`，确保分隔边框全程紧贴 PDF 画布边缘滑出/收回，无文字逐帧折行、无间隙。
     - 内层面板通过 `computeEffectiveSidebarWidths` 固定展开态宽度（收起时保留目录滚动位置与输入框草稿），并赋予原生 `inert` 与 `aria-hidden` 隔离键盘 Tab 焦点；拖拽栏宽期间（`isResizingLayout`）通过 `.sidebar-shell-resizing` 即时关闭过渡避免“橡皮筋延迟感”。
     - 曲线采用 Apple/macOS 原生侧栏缓动 **`360ms cubic-bezier(0.32, 0.72, 0, 1)`**，透明度采用**非对称过渡**（收起 `150ms ease-out` 略早淡出防边缘硬切，展开延迟 `30ms` 后 `240ms` 柔和浮现）。
  2. **合成层 `transform` 同步 PDF 自适应缩放 + `useLayoutEffect` 同帧原子交接**：
     - **澄清关键概念**：CSS `transform` / 合成层动画完全运行在**用户自己的浏览器**里（调用用户本机核显/显卡，即便纯软件渲染也比 22 次 React 整树重渲染快一个数量级），**不依赖部署服务器是否配备 GPU**（服务器零额外算力消耗）。
     - 在 `PdfWorkspace` 页面列表外包一层 `w-fit min-w-full` 的 `pagesLayerRef` 容器，文档加载时预缓存第 1 页基准宽度；侧栏开合时在 `t = 0ms` 直接计算目标倍率 `ratio = targetScale / startScale` 并施加纯 CSS `transform: translateX(dx) scale(ratio)` 过渡（`ratio < 1` 时用 `dx` 补齐中心偏移），动画全程 **0 次 React 重渲染、0 次每帧 `getBoundingClientRect()`**。
     - 计时器到期时**不提前清 `transform`**，而是标记 `pendingGpuCleanupRef = true` 并写入 `t = 0ms` 采样锚点后触发 `setScale(targetScale)`；在 `useLayoutEffect([scale])` 中（真实页面尺寸已更新、浏览器尚未 Paint 前）**同帧原子清除 `transform` 并还原滚动锚点**，彻底根治 1 帧缩回抖动。
  3. **离屏虚拟化（`content-visibility: auto`）+ 动画期内容宽锁定（根治中英对照卡顿）**：
     - 给 `[data-trans-page]` 启用 CSS 原生 **`content-visibility: auto; contain-intrinsic-size: auto 900px;`**，浏览器自动跳过屏幕外页面（如 20 页中约 18 页）的 Layout / Style / Paint，并记忆真实访问高度以保持滚动条准确；同时给译文容器与 `.translation-table-wrap` 加 `contain: layout style` 隔离重排边界。
     - 侧栏开合 `360ms` 期间，将译文内层容器宽度锁在 `Math.max(当前宽, 目标宽)`：拉出 AI 助手（变窄）时 0 次中途重排、抽屉平滑盖过边缘，停稳后重排 1 次；收起 AI 助手（变宽）时起步预排 1 次、滑动期平滑揭示宽表格（两侧均无白条），将 **22 次大型表格/KaTeX 全量重排压成 1 次**。
  4. **毛玻璃减负（消除合成层重模糊掉帧）**：
     - 移除 `.ios-modal-backdrop` 的整屏透明度动画并收敛模糊半径（浅色 `12px → 4px`，夜间 `10px → 5px`）；顶栏 `.ios-glass-bar`（`20px → 10px`）与 `.edge-handle`（`14px → 6px`）降为流畅半径；
     - 在夜间模式中剔除侧栏、右面板和译文区**内部子卡片/输入框/按钮的重复 `backdrop-filter`**（父容器已模糊），`.sidebar-inner` 增加 `contain: layout style paint`。
  5. **统一动效令牌体系与局部动效 Bug 修复**：
     - 在 `index.css` 统一收口 `--ease-smooth / --ease-out / --ease-press` 与 `--dur-fast / --dur-base / --dur-panel`，全局扩展 `@media (prefers-reduced-motion: reduce)`；
     - 将 `HighlightEditPopover` / `TextSelectionPopover` 拆分为“外层定位 + 内层 `.ios-popover-enter` 动画”，并用轻量 `opacity + translateY` 替代模糊层上的 `scale()`；新增独立属性（`translate`）的 `.ios-pill-enter` 兼容 `-translate-x-1/2` 居中，并补齐 `.ios-search-enter`（搜索条）、`.ios-tab-enter`（侧栏 Tab）、`.ios-msg-enter`（对话消息气泡，流式不重触发）；
     - 缩放下拉菜单与右下角「AI 助手」浮窗由 `.ios-modal-enter` 切至 `.ios-popover-enter`，恢复精确 `rounded-2xl / rounded-full` 圆角。
- **涉及文件**：`paper_reader-front/src/index.css`、`paper_reader-front/src/pages/WorkbenchPage.tsx`、`paper_reader-front/src/pages/workbench/WorkbenchCenterPane.tsx`、`paper_reader-front/src/components/PdfWorkspace.tsx`、`paper_reader-front/src/components/pdf-workspace/types.ts`、`paper_reader-front/src/components/pdf-workspace/usePdfScale.ts`、`paper_reader-front/src/components/PaperTranslationPane.tsx`、`paper_reader-front/src/components/LeftSidebar.tsx`、`paper_reader-front/src/components/RightChatPanel.tsx`、`paper_reader-front/src/components/TopToolbar.tsx`、`paper_reader-front/src/components/PdfSearchBar.tsx`、`paper_reader-front/src/components/HighlightEditPopover.tsx`、`paper_reader-front/src/components/TextSelectionPopover.tsx`。
- **验证结果**：
  - `npm --prefix paper_reader-front run build`（`tsc -b && vite build`）：退出码 `0`（`✓ built in 7.17s`）；
  - `npm --prefix paper_reader-front run lint`（`oxlint`）：退出码 `0`（`0 errors`，`26 warnings`，无新增警告）；
  - 用户已实测确认：原文模式与中英对照模式下反复拉出/收起 AI 助手与左侧栏均已丝滑流畅、无收尾抖动。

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

### B9. 纯译文连续文章流排版优化（原“图片内英文翻译”已决策不做）
- **状态**：✅ 已完成（2026-12-24，包 1 与 A13 + A15 合并落地）
- **所属模块**：`paper_reader-front`（译文展示）
- **范围决策与取舍**：
  1. **放弃项（不做）**：图片内英文原位翻译替换需要 OCR + Inpainting 擦除重绘或生图大模型重绘，既超出 2C2G 服务器算力边界，又存在篡改学术图表坐标/数值/公式的高失真风险，已明确决策不做；
  2. **保留项（已落地）**：仅优化 `viewMode === 'only'`（纯译文）为连续文章流纸面排版，保持 `viewMode === 'split'`（中英对照）既有分页卡片结构不变。
- **具体解决方式（已落地实现，核心技术、底层机制与工程取舍）**：
  1. **双模式视觉隐喻解耦（对照模式 vs 沉浸阅读模式）**：
     - 中英对照模式的核心心智是“与左侧 PDF 逐页 1:1 映射校对”，因此继续保留独立的圆角页卡片、边框与清晰页头状态徽章；
     - 纯译文模式的核心心智是“阅读一整篇连贯中文论文”，将全部页面收拢进单一居中舒适行宽（`max-w-[820px]`，约合中文阅读最佳行长）的纸面容器内，去除各页重复边框、阴影与厚重页头，使跨页阅读心流不再被硬切打断，同时顶部的提示条（如未配 API Key）与加载骨架也统一对齐该行宽。
  2. **无损虚拟化与双向锚点兼容（保留 DOM 语义边界）**：
     - 虽然视觉上连成一张纸面，但底层仍严格保留每页独立的 `<article data-trans-page={pageNum}>` 容器与块级 `data-trans-block` 属性，因此既继续受益于既有的 **`content-visibility: auto`** 离屏虚拟化渲染性能，又不破坏目录点击跳转与滚动反向高亮同步。
  3. **轻量化印刷风页码分割 + 隐形交互**：
     - 第 1 页隐藏多余页头（仅在翻译中时右上角轻显呼吸状态点）；第 2 页起在页首渲染一条柔和虚线分割线与居中细小页码标（`第 N 页`，翻译中附带呼吸点），兼顾“连续感”与“溯源核对原文页码”；
     - 段间收敛为自然论文阅读节奏（`space-y-3`），默认零边框零底色，仅在悬停、选中或出错时轻显柔和底色与浮动操作栏，所有颜色均复用 `--pdf-page-bg`、`--border-subtle`、`--bg-subtle` 主题语义变量，天然适配浅色/护眼/深色三套主题。
  4. **纯译文「适配」与「阅读字号缩放」彻底解耦（各自职责正交）**：
     - 若将纯译文与 PDF `scale` / `zoomMode` 强绑定，会出现“想放大字体却触发纸面从铺满骤缩到 `820px`”，以及 PDF 缩放上下限与中文阅读字号不匹配（易过小或卡死）等问题；
     - 现将二者解耦并复用同一工具栏槽位：
       - **「适配」/ `Ctrl+0`**：控制版心宽窄，在铺满阅读区（`maxWidth: 100%`）与居中舒适宽度（`maxWidth: 820px`）间平滑双向切换（`var(--ease-smooth)`，遵循 `prefers-reduced-motion`）；
       - **「- / % / +」/ `Ctrl±`**：纯译文下切换为**独立的阅读字号缩放**（`pr_translation_font_scale` 持久化，档位 `85% / 95% / 100% / 110% / 120% / 135% / 150% / 160%`，默认 `110% ≈ 15.4px`），不修改 PDF `scale` 也不影响「适配」铺满/居中状态；中英对照与原文模式保持原有 PDF 缩放行为完全不变。
- **涉及文件**：`paper_reader-front/src/pages/workbench/constants.ts`、`paper_reader-front/src/pages/workbench/storage.ts`、`paper_reader-front/src/pages/workbench/hooks/usePaperTranslation.ts`、`paper_reader-front/src/components/PaperTranslationPane.tsx`、`paper_reader-front/src/components/TopToolbar.tsx`、`paper_reader-front/src/pages/workbench/WorkbenchCenterPane.tsx`、`paper_reader-front/src/pages/WorkbenchPage.tsx`。
- **验证结果**：
  - 前端 `npm --prefix paper_reader-front run build`（`tsc -b && vite build`）：退出码 `0`（`✓ built in 3.28s`）；
  - 前端 `npm --prefix paper_reader-front run lint`（`oxlint`）：退出码 `0`（`0 errors`，`26 warnings`，无新增警告）；
  - 待用户手工复测：纯译文模式默认 `110%` 字号舒适度、`85% ~ 160%` 档位与 `Ctrl±` 缩放时纸面铺满/居中宽度不受影响、点击「适配」或 `Ctrl+0` 双向切换丝滑、刷新后字号记忆保留，以及切回原文/中英对照后 PDF 缩放完全无回归。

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

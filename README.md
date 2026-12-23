# my-agent — 科研论文多模态智能阅读与问答工作台

> 一个面向科研论文 PDF 阅读场景的**多模态智能问答与知识库工具集**。
>
> 📋 查看最新用户反馈与优化进度：[docs/PROGRESS.md](docs/PROGRESS.md)

---

## 项目能做什么？

针对科研人员读论文时“**图表看不懂、公式难核对、跨页找依据麻烦、讨论记录找不到原文位置**”等日常需求，本项目提供以下核心功能：

### 1. 论文 PDF 智能解析与结构化整理

- **高精度版面解析**：对接 MinerU 官方解析服务，自动提取论文正文、章节层级、插图、表格与数学公式，并保留原始页码与精准区域位置。

### 2. 图文混合检索与“顺藤摸瓜”

- **语义向量混合检索**：支持按需开启语义向量检索，与关键词检索结果智能融合，提升跨语言（中/英文）和同义表达的召回效果。
- **VLM 图表语义增强**：可调用视觉大模型提前为论文中的插图、无题注表格和公式生成文字摘要，让“画在图里、写在表里”的内容也能被直接搜到。
- **上下文自动关联**：搜到正文中某段话时，自动带出同一章节上下文及紧邻的插图、表格和公式，避免断章取义。

### 3. 多模态论文问答与严谨核查

- **看图回答**：针对论文中的模型结构图、实验折线图、数据表格与复杂公式，直接结合高清裁图进行多模态理解与作答，不靠纯文本瞎猜。
- **可追溯引用标注**：回答中的关键结论和数值均附带可核验的来源编号（如 `[E1]`、`[R1]`），并对应原 PDF 的具体页码和区域框，方便一键回查原文。
- **智能路由与反问澄清**：自动判断问题是“通用背景闲聊”“指代不明确需要澄清”还是“需要查证论文”，避免无意义的检索开销。
- **自动补查与数值复算**：当首轮检索证据不足时会自动换词补查或按需看图；涉及论文实验数据的提升比例、均值等计算时，可自动进行精确计算，避免模型心算出错。

### 4. 文档选区提问与会话持久化

- **框选/划选即提问**：支持在 PDF 指定页码的任意矩形区域（文字段落、插图、表格或公式）发起提问，自动理解“这张图里的箭头代表什么”等局部指代，同时支持跨页全篇查证。
- **问答标签钉在原文上**：每次选区提问都会生成一个持久化文档标签并与独立会话绑定。关闭侧栏、切换论文或重启程序后，点击原标签即可直接恢复历史对话与引用定位，无需重新提问。
- **执行轨迹回溯**：完整记录每轮问答的检索过程、查看过的图片与运行状态，支持查看诊断轨迹和异常中断标记。

### 5. 多论文个人知识库管理

- **多论文统一入库**：支持将多篇已解析论文集中存入云端向量知识库（Zilliz Cloud / Milvus），并支持将已有本地索引直接迁移入库。
- **单篇聚焦与跨论文检索**：既可以限定在某篇论文内精读问答，也可以在多篇论文之间进行横向主题检索与对比。
- **知识库管理**：提供论文入库、列表查看与单篇删除等完整命令行管理能力。

---

## 仓库目录

```text
my-agent/
├─ deepagents_lab/                 # 核心项目：科研论文多模态阅读与问答工作台
│  ├─ pyproject.toml               # 项目依赖与环境配置
│  ├─ README.md                    # MinerU 解析与离线检索使用说明
│  ├─ docs/roadmap.md              # 项目规划与演进路线
│  ├─ src/deepagents_lab/          # 解析、检索、多模态问答、Agent 与知识库源码
│  ├─ tests/                       # 离线单元测试与回归套件
│  └─ archive/                     # 历史方案归档
└─ s07_task_persistence/           # 独立练习：轻量级 JSON 任务依赖与持久化工具
   ├─ task_store.py
   ├─ test_task_store.py
   └─ README.md
```

---

## 快速开始

### 1. 环境准备

需要 **Python 3.12+** 与 **[uv](https://docs.astral.sh/uv/)**：

```bash
cd deepagents_lab
uv sync
```

### 2. 配置环境变量

在 `deepagents_lab/.env` 中按需填写配置（请勿将真实密钥提交到 Git）：

```env
# 对话与视觉模型（OpenAI 兼容接口，多模态问答与图表语义增强必填）
OPENAI_API_KEY=your_api_key
OPENAI_BASE_URL=https://your-endpoint/v1
MODEL_ID=your_model_id

# MinerU PDF 解析（仅上传解析新 PDF 时需要）
MINERU_API_TOKEN=your_mineru_token

# 百炼向量模型（仅开启语义向量检索时需要）
DASHSCOPE_API_KEY=your_dashscope_key
DASHSCOPE_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1

# Zilliz Cloud / Milvus（仅使用多论文知识库时需要）
ZILLIZ_URI=your_zilliz_endpoint
ZILLIZ_TOKEN=your_zilliz_token
```

---

## 常用功能示例

以下命令均在 `deepagents_lab/` 目录下执行：

```bash
# 1. 解析 PDF 并解包到本地目录
uv run python -m deepagents_lab.run_mineru_parse --pdf paper.pdf --output paper-mineru.zip --confirm-upload
uv run python -m deepagents_lab.mineru paper-mineru.zip output/paper

# 2. （可选）为论文中的图、表、公式生成语义摘要
uv run python -m deepagents_lab.object_enrich --mineru output/paper --output output/paper/enrich.json

# 3. 离线检索论文内容与图表裁图
uv run python -m deepagents_lab.visual_search "cross-modal interactions" --mineru output/paper --attach figure --attach formula

# 4. 单轮多模态论文问答
uv run python -m deepagents_lab.rag_answer "这篇论文的核心方法是什么？" --mineru output/paper

# 5. 框选区域发起多轮 Agent 问答，并管理持久化文档标签
uv run python -m deepagents_lab.agent.runner ask "这张图展示了什么流程？" --mineru output/paper --page 3 --bbox 120,280,880,560
uv run python -m deepagents_lab.agent.runner annotations --paper-id paper
uv run python -m deepagents_lab.agent.runner open-annotation <annotation_id>

# 6. 多论文知识库入库与跨论文检索
uv run python -m deepagents_lab.zilliz_store ingest --mineru output/paper --paper-id paper
uv run python -m deepagents_lab.zilliz_store search "attention mechanism"

# 7. 运行离线回归测试
uv run python -m unittest discover -s tests -p "test_*.py" -v
```

---

## Docker 部署（服务器上线）

前端、Spring Boot 业务网关、Python AI/RAG 服务与 MySQL 已提供完整容器化编排，单机一键启动：

```bash
cd deploy
cp .env.example .env
sh init-env.sh          # 生成随机 JWT / 加密密钥与数据库密码
vim .env                # 补齐 OPENAI_*、ZILLIZ_*、MINERU_API_TOKEN 等
docker compose up -d --build
```

完成后浏览器访问 `http://服务器IP` 即可注册使用。只有前端容器暴露端口，数据库与两个后端服务仅在 Docker 内网互通。

完整步骤、环境变量说明、数据备份与恢复、HTTPS 升级、ARM64 适配和故障排查见 **[deploy/DEPLOY.md](deploy/DEPLOY.md)**。

---

# 科研阅读工作台 RAG & Agent 演进规划

> 本文档记录项目从单轮多模态 RAG 底座迈向“生产级科研阅读工作台 Agent”的完整路线。开发顺序坚持 **先评测校准（阶段一）→ 再建高 Agent（阶段二）→ 再扩展多文档向量库 Qdrant（阶段三）→ 最后产品化与前端联动（阶段四）**。

---

## 当前已完成基线（v1 单轮多模态 RAG 底座）

- **解析层**：`run_mineru_parse.py` + `mineru.py`（基于官方 `*_content_list_v2.json`，零 AGPL 依赖、零 `layout.json` 负担，图/表/公式直读官方裁图，保留正文列表并过滤 `reference_list`）。
- **对象提取与语义增强**：`object_extract.py` + `object_enrich.py`（VLM 看官方裁图 + 前后相邻文本窗口生成可检索语义摘要，按 `source_block_id` 原子落盘并支持断点续跑）。
- **父子块与上下文关联**：`parent_chlid.py`（章节边界父子块 + 同章节最近父块兜底，消除章节首尾/边界孤儿对象）。
- **混合检索与持久化**：`bm25_search.py` + `vector_search.py` + `hybrid_search.py`（面向 `VectorStore` 基类，为 Qdrant 预留接口）+ `visual_search.py`（支持 `--index-dir` 本地落盘复用）。
- **顺藤摸瓜与多模态回答**：`answer_context.py`（多父块展开 + 顺藤摸瓜带出同父块关联对象裁图 + `max_images` 限额）+ `rag_answer.py`（图/表/公式统一直传官方裁图，缺图兜底 HTML/LaTeX，带 `[E*]`/`[R*]` 引用合法性校验，全链路仅从 `.env` 读取模型配置）。

---

## 阶段一：真实论文实测与 RAG 评测体系建设

> **目标**：用量化指标代替“肉眼感觉”，在进入 Agent 编排和 Qdrant 迁移前，先摸清当前 RAG 底座在真实中英文论文上的召回率、排序质量和短板。

### 1. 构建 Golden Eval Dataset（首期 15~20 题）
基于手头 2~3 篇真实论文（如 `mineru-sample` 英文综述 + 2022 中文电力论文），覆盖 6 类典型问题：
1. **正文事实与细节**：单段可直接定位的定义、方法步骤。
2. **跨页/复合问题**：需要命中多段或多父块才能回答完整的对比类问题。
3. **插图理解**：如“Fig. 2 展示了哪些跨模态交互方式？”（检验图片 VLM 增强 + 顺藤摸瓜带图）。
4. **表格数值查询**：包含带表题的表格与无表题的表格（如 `mineru-sample` 第 6 页无表题的 `p6-b103`），检验直接传表裁图给 LLM 的读数准确度。
5. **公式含义与符号**：检验公式裁图 + 前后文变量解释的召回效果。
6. **负样本（论文未提及）**：检验系统是否诚实说明信息缺口、不编造引用。

### 2. 建立轻量自动化评测脚本与指标体系
- **检索层指标（可离线快速回归）**：
  - `Hit@K`：Top-K 证据或展开父块是否命中预期 `pdf_pages`。
  - `MRR`（Mean Reciprocal Rank）：首个命中预期页的倒数排名，衡量排序精度。
  - `Object Hit@K`：对于图/表/公式题，是否通过“直接命中”或“父块 `related_objects` 顺藤摸瓜”成功带出目标对象及官方裁图。
  - `Avg Sent Images`：平均单轮送图数，监控多模态延迟与成本。
- **生成层指标（抽样实测）**：
  - 引用合法率（`citations.ok`）、关键数值/结论忠实度（无幻觉）、负样本拒答率。

### 3. 消融对比与调优决策
用同一批评测集跑 3 组对照实验：
1. 纯离线 BM25；
2. BM25 + 百炼向量（`--vector`）；
3. BM25 + 百炼向量 + VLM 对象语义增强（`--enrichment`）。

**退出条件（进入阶段二前）**：拿到基线报告，依据数据决定是否需要引入 Reranker（如百炼 `gte-rerank`）或微调 `PARENT_MAX_CHARS` / `window` / `max_images`。

---

## 阶段二：科研阅读工作台 Agent（基于 LangGraph + SQLite）


### 1. 四大核心产品场景（一等公民设计）

| 场景 | 设计约定与技术落点 |
| :--- | :--- |
| **一、坐标统一** | 全链路统一采用 MinerU v2 标准化空间：`pdf_page`（从 1 开始）+ `bbox = [x0, y0, x1, y1]`（左上原点、0–1000 归一化空间，`coord_space = "norm_1000_top_left"`）。选区、检索命中、引用高亮、文档标签共用同一坐标协议，跨分辨率/缩放无关。 |
| **二、选区锚定** | 用户划选文字或框选图表/公式时，通过空间重叠计算（`resolve_selection`）在同页定位命中的正文块、图、表或公式及官方裁图，作为 `origin_anchor` 注入路由与上下文，用于消解指代（如“图里这个箭头什么意思？”）；**但绝不把检索锁死在选区页**，跨页追问仍全篇查证。 |
| **三、引用回指** | 回答中的每个 `[E1]` / `[R1]` 经过硬校验后，绑定结构化 `citation_targets`（包含 `kind`、`pdf_pages`、`highlights: [{pdf_page, source_block_id, bbox}]` 及可选 `image_path`），供前端点击引用一键跳页并精准高亮原文/图表框。 |
| **四、标签与会话钉在文档上** | SQLite 强持久化 `annotations ↔ threads ↔ messages / runs`：框选开聊生成稳定 `annotation_id`（钉在 `paper_id + pdf_page + bbox + anchor_block_ids`）并 1:1 绑定 `thread_id`；同时也支持无选区的全篇会话。关闭侧栏、切换论文或重启应用后，点标签直接恢复原 `thread_id` 的消息、引用坐标与状态，不新建会话、不自动重跑回答。 |

### 2. LangGraph 可控状态机编排

```mermaid
flowchart TD
    A["用户问题 + 近期会话 + 可选选区 origin_anchor"] --> B["1. plan_and_route\n意图路由 / 指代消解 / 复合问题拆解"]
    B -->|闲聊或通用知识| E["4. synthesize_answer\n直接回答（跳过检索）"]
    B -->|指代不清| H["澄清回复（跳过取证）"]
    B -->|需查论文| C["2. execute_tools\n受控工具集执行"]
    C --> D["3. reflect_and_decide\n证据充分性反思 + 硬预算检查"]
    D -->|证据不足且未超步数/预算\n改写子查询或补看指定裁图| C
    D -->|证据充分或达预算上限| E["4. synthesize_answer\n多模态图文融合生成 + 引用标注"]
    E --> F["5. verify_and_persist\n引用硬校验 + 生成回指高亮坐标 + SQLite 落盘"]
```

### 3. 受控工具集（`agent/tools.py`）
- `search_paper(query)`：调用现有混合检索 + 顺藤摸瓜，返回文本证据与关联对象摘要。
- `inspect_visual(object_ids)`：**渐进式按需读图**——先看文本/语义摘要，需要核对具体图结构、表数值、公式符号时再按需加载官方裁图（受单轮 `max_images` 预算约束）。
- `read_parent_context(parent_id)`：按需展开完整父块正文，避免整页灌入上下文。
- `safe_calculate(expression)`：基于 AST 白名单的确定性计算器，用于复算论文中的提升比例、均值和单位换算，杜绝 LLM 心算出错。

### 4. 模块划分与分步落地顺序

```text
src/deepagents_lab/agent/
├─ state.py     # Region / CitationTarget / Annotation / LangGraph AgentState 与预算配置
├─ store.py     # SQLite 持久化（annotations / threads / messages / runs，支持恢复与中断标记）
├─ spatial.py   # 0–1000 坐标选区空间解析 + 引用回指高亮包生成
├─ tools.py     # 受控工具集（search_paper / inspect_visual / read_parent / safe_calculate）
├─ graph.py     # LangGraph 状态机（plan_route → execute_tools → reflect → answer → verify_save）
└─ runner.py    # 统一服务入口与 CLI（建标签问答 / 重开标签续聊 / 查 Trace / 中断恢复）
```

分 4 个独立可测试的增量落地：
1. **增量 A**：`agent/state.py` + `agent/store.py`（统一坐标协议 + SQLite 标签/会话/运行轨迹持久化）。
2. **增量 B**：`agent/spatial.py` + `agent/tools.py`（选区空间锚定 + 引用回指高亮 + 受控工具集）。
3. **增量 C**：`agent/graph.py`（LangGraph 状态机 + 反思补查 + 硬预算护栏 + 全链路离线单测）。
4. **增量 D**：`agent/runner.py`（多轮续聊、标签恢复与 Trace 诊断 CLI，并用阶段一评测集回归对比）。

---

## 阶段三（已完成）：接入 Zilliz Cloud（Milvus），升级为多论文知识库

- 选用商业友好（Apache 2.0）的 `pymilvus>=3.0.3` 接入 **Zilliz Cloud**，实现 `src/deepagents_lab/zilliz_store.py`（`PaperKnowledgeBase` + `ZillizPaperView`）。
- Zilliz 向量层按 `paper_id`、`kind` 建标量过滤索引，支持**单篇强隔离检索 + 多论文跨文档检索**；本地 `kb_meta.sqlite3` 级联管理 `papers / chunks / parents / entries`。
- 提供 `import_from_index_dir` 零 Embedding 费用迁移通道，已完成阶段一 15 篇真实索引导入、列表核对、跨论文检索与 Agent 问答云端闭环验证。

### 产品主路径 vs 测试/离线层分层约定

> 明确以 **Zilliz + `agent/`** 作为唯一产品主路径；早期本地索引代码仅保留作零网络离线单测、消融评测与一次性迁移工具，不接入后续 Web 产品层：

- **产品主路径**：`mineru.py`、`object_extract.py`、`object_enrich.py`、`parent_chlid.py`、`bm25_search.py`、`hybrid_search.py`、`vector_search.py`（`BailianEmbeddings`）、`answer_context.py`、`zilliz_store.py`（云端后端）、`agent/*`（Zilliz 模式）、以及阶段四 `web/*`。
- **测试 / 离线评测 / 调试专用**：`visual_search.py`（`VisualIndex` 与 `--index-dir`）、`vector_search.py`（`build_vector_store` 内存向量库）、`zilliz_store.py`（`InMemoryMilvusClient` 纯内存替身）、`agent/runner.py`（`--index-dir` 本地兼容分支）、`eval_rag.py`、`rag_answer.py`（单轮无记忆 CLI；其中 `verify_citations` 作为公共函数保留）。

---

## 阶段四： 双后端架构（Python AI+RAG 微服务 + Spring Boot/MySQL + 类 NeoRead 前端）

采用标准 双后端分工：**Spring Boot（MySQL 8.0）为唯一业务真相源与统一网关，Python FastAPI（`deepagents_lab`）为无用户态纯 AI + RAG 计算引擎**。

### 阶段 4A（本仓库 Python 收官）：纯 AI + RAG FastAPI 微服务
- **工程护栏**：外部模型 API 瞬态错误指数退避重试（仅 429/5xx/超时/断连，绝不对 400/401/404 重试）；单轮耗时 `duration_ms`、`llm_calls` 与 `token_usage` 统计落盘。
- **纯 Zilliz 无状态内网接口（`web/api.py`）**：仅对接 `zilliz_store.PaperKnowledgeBase` + `agent/`，不兼容旧 `--index-dir` / `VisualIndex` 本地分支；支持可选内网鉴权头 `X-Internal-Token`（从 `.env` 读取）。
- **核心能力端点**：
  - 异步入库与进度查询（`POST /internal/ai/papers/{paper_id}/ingest` → `202 + job_id`，`GET /internal/ai/jobs/{job_id}`）；
  - 论文目录与删除（`GET /internal/ai/papers/{paper_id}/toc`、`DELETE /internal/ai/papers/{paper_id}`）；
  - 选区空间锚定（`POST /internal/ai/papers/{paper_id}/resolve-selection`，统一 0–1000 坐标）；
  - 多模态 Agent 问答——同时提供同步 JSON（`POST /internal/ai/papers/{paper_id}/ask`）与 **SSE 流式推送**（`POST /internal/ai/papers/{paper_id}/ask/stream`，实时推送 `status` / `token` / `done`）；
  - 单篇与跨论文混合检索（`POST /internal/ai/search`）。

### 阶段 4B（独立业务工程）：Spring Boot 2.7 (JDK 8) + MySQL 5.7 + 类 NeoRead 前端
- **Spring Boot 2.7.18（JDK 8 + Maven 3.9）+ MySQL 5.7**：负责用户登录/JWT、论文文件存储与 SHA-256 去重、PDF 与裁图鉴权下发，以及 `users / papers / annotations / threads / messages / runs` 业务数据持久化（兼容 MySQL 5.7 原生 `JSON` + `utf8mb4`）；通过 `WebClient` / `SseEmitter` 内网调用阶段 4A 的 FastAPI 服务。
- **前端（Node 22 + npm + React + Vite + TypeScript + Tailwind/shadcn + PDF.js）**：参考 `cynicalight/NeoRead` 的三栏式学术阅读工作台，实现拖拽框选（0–1000 坐标）→ 文档钉标签 → 点击 `[E1]`/`[R1]` 跳页高亮 `bbox` 的完整闭环。

---

## 阶段五（后续演进）：科研小组协同与导读工作台

> **定位**：基于阶段四“Spring Boot 业务网关 + Python 无状态 AI/RAG 引擎 + Zilliz 向量库”的双后端底座，从个人阅读器升级为**课题组/科研小组协同研读平台**，与 Local-first 的单机阅读器形成本质差异。

### 1. 小组与共享论文库（Spring Boot + MySQL 侧）
- **建组与密码加入**：支持小组队长（教师/组长）创建小组并设置加组口令（加盐哈希存储）；小组成员通过小组标识 + 口令加入，形成 `groups` 与 `group_members`（区分 `LEADER` / `MEMBER` 角色）。
- **共享论文库与全局去重复用**：复用阶段 4B 的 PDF **SHA-256 去重机制**，同一篇论文的物理文件、MinerU 解析产物、VLM 图表摘要与 Zilliz 向量仅生成一份；小组论文库通过 `group_papers` 关联关系实现零重复解析的组内共享。
- **组内跨论文检索边界**：Spring Boot 校验成员权限后，将当前小组可见的 `paper_ids` 列表传入 FastAPI 检索接口（`/internal/ai/search`）做标量过滤，实现“仅在当前课题组论文库内跨论文对比问答”，保证不同小组间的数据隔离。

### 2. 队长推荐阅读与原文导读（阅读器协同增强）
- **论文推荐队列与阅读状态**：支持队长从小组论文库中选定论文推荐给小组成员（`group_recommendations`，包含推荐导读语等），并追踪成员的阅读状态（未读 / 在读 / 已读）。
- **原文钉“导读标签”（共享 vs 私有标注）**：为 `annotations` 增加可见性范围（`PRIVATE` 个人私有 / `GROUP_PUBLIC` 组内共享）。队长可在推荐论文的关键插图、表格或公式上预先框选并钉下“导读批注/思考题”，成员打开推荐论文即可沿原生 `0–1000` 坐标高亮直接精读重点并展开组内讨论。
- **阅读器体验持续完善**：在单人三栏工作台基础上，逐步补齐个人库/小组库视图切换、推荐必读清单侧栏、以及更丰富的阅读辅助能力。

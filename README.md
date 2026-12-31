# PaperReader — 科研论文多模态智能阅读与协作工作台

> 面向科研论文 PDF 精读场景的**多模态智能阅读、全文翻译与科研小组协同平台**。

📖 [用户使用指南](docs/USER_GUIDE.md) ｜ 📋 [用户反馈与优化进度](docs/PROGRESS.md) ｜ 🚀 [Docker 部署指南](deploy/DEPLOY.md)

---

## 项目能做什么？

针对科研人员读论文时“**图表看不懂、公式难核对、跨页找依据麻烦、讨论记录找不到原文位置**”等日常需求，PaperReader 提供以下核心能力：

### 1. 个人书架与论文入库

- **单篇 / 批量上传**：支持拖拽或多选最多 20 篇 PDF 批量队列上传，按文件内容 SHA-256 全站秒传去重；单篇失败不影响其他文件，并支持单独重试。
- **高精度版面解析**：对接 MinerU 官方解析服务，自动提取正文、章节层级、插图、表格与数学公式，保留原始页码与精准区域位置，并实时展示解析进度。
- **书架管理**：支持论文重命名、已读 / 未读标记、上次阅读页码记录与移除；提供 **纸感浅色 / 暖黄护眼 / 夜间深色** 三种主题。
- **个人 AI 配置（BYOK）**：大模型 API Key（LLM / VLM，必填）与 MinerU 个人 Token（选填）为两套独立额度；支持从 OpenAI 兼容接口拉取真实模型列表与测试连接，密钥使用 AES-256-GCM 加密存储。

### 2. 三栏精读工作台

- **目录联动**：点击目录精准滚动定位到章节标题并同步右侧译文面板，阅读滚动时目录高亮实时跟随。
- **丝滑阅读**：支持以鼠标光标为中心 60fps 连续缩放、预设缩放档位、适应宽度、页码直跳与 `Ctrl+F` 页内全文搜索。
- **批注与高亮**：5 色高亮并支持「荧光色块 / 彩色下划线」切换，跨行防重叠、独立公式与编号自动跳过；支持页面任意位置添加文字框批注。
- **无笔记纯净阅读**：一键临时隐藏全部高亮、文字框与 AI 标签，不删除任何笔记数据，再次点击即可恢复。
- **全文结构化翻译**：支持 **原文 / 中英对照 / 纯译文** 三种视图，覆盖跨栏与跨页段落双框对齐、表格多行内容保真、`Algorithm` 算法伪代码块翻译与单块重译；纯译文采用居中连续单卷纸面排版。
- **译文划词**：在右侧译文面板选中句子可直接「问 AI / 复制」；点击任意译文块可联动左侧原文定位并高亮。

### 3. 多模态 AI 助手与可核验溯源

- **多模态问答**：结合全文混合检索、章节上下文与图 / 表 / 公式官方裁图进行多模态理解；支持在输入框直接 `Ctrl+V` 粘贴截图或上传图片提问。
- **框选 / 划词提问**：在 PDF 任意区域（正文、插图、表格或公式）发起局部提问，自动消解指代，同时支持跨页全篇查证。
- **钉在原文上的持久化标签**：每次框选提问都会生成与独立会话绑定的文档标签；标签外框支持事件穿透，不影响二次划词或二次框选，点击即可恢复历史对话与引用定位。
- **可核验引用回指**：回答中的关键结论与数值附带 `[E1]` / `[R1]` 等引用编号，点击可一键跳页并精准高亮原文段落或图表区域。
- **Agent 编排**：基于 LangGraph 状态机完成意图路由、受控工具调用、证据充分性反思与自动补查，并通过白名单计算器复算论文数值，避免心算出错。
- **会话能力**：多轮对话持久化、会话上下文压缩，以及 Token 消耗与 KV-Cache 命中率用量统计。

### 4. 多论文知识库与科研小组协同

- **多论文知识库**：基于 Zilliz Cloud / Milvus 与 BM25 + 向量 + VLM 图表语义增强的混合检索，支持单篇聚焦问答与跨论文对比检索。
- **科研小组**：支持创建小组与口令加入；支持多选或一键全选将个人书架论文批量共享至小组库，复用已有解析结果实现零重复解析；组长可设置组内推荐论文并附带导读语或思考题。
- **数据隔离**：业务权限由 Spring Boot 统一校验，跨论文检索按当前用户 / 小组可见的 `paper_ids` 做标量过滤。

---

## 系统架构

```mermaid
flowchart LR
    U[浏览器] --> F["paper_reader-front<br/>React + Vite + PDF.js"]
    F -->|"/api/*"| B["paper_reader-backed<br/>Spring Boot 2.7 业务网关"]
    B --> DB[("MySQL 5.7<br/>用户 / 论文 / 批注 / 会话 / 小组")]
    B -->|"HTTP + SSE · X-Internal-Token"| P["deepagents_lab<br/>FastAPI + LangGraph AI/RAG 引擎"]
    P --> Z[("Zilliz Cloud / Milvus<br/>向量知识库")]
    P --> M[MinerU API<br/>PDF 版面解析]
    P --> L["OpenAI 兼容 LLM / VLM<br/>百炼 Embedding"]
```

| 层 | 职责边界 |
|---|---|
| `paper_reader-front` | 三栏阅读工作台、PDF 渲染与交互、翻译视图、AI 对话框；只调用 Spring Boot 业务 API |
| `paper_reader-backed` | 唯一业务真相源与统一网关：用户认证 / JWT、论文与文件权限、批注与会话持久化、小组与推荐、用户密钥加密存储；通过内网 HTTP / SSE 调用 AI 引擎 |
| `deepagents_lab` | 无用户态 AI / RAG 计算引擎：MinerU 解析、对象语义增强、混合检索、LangGraph 多模态问答与全文翻译 |
| 存储与部署 | 业务数据在 MySQL，向量在 Zilliz Cloud / Milvus；Docker 部署时仅前端 Nginx 暴露端口，其余服务只在 `app-net` 内网互通 |

---

## 仓库结构

```text
PaperReader/
├─ paper_reader-front/      # React 19 + Vite + TypeScript + Tailwind CSS + PDF.js 前端
├─ paper_reader-backed/     # Spring Boot 2.7 (JDK 8) + MySQL 5.7 业务网关（sql/ 含 schema 与迁移脚本）
├─ deepagents_lab/          # Python 3.12 + FastAPI + LangGraph 无状态 AI/RAG 引擎
├─ deploy/                  # Docker Compose、Nginx、环境变量模板与部署指南
├─ docs/                    # 用户使用指南、用户反馈与优化进度
├─ agent-eval-starter/      # Agent 评测脚手架（任务格式、沙箱、grader、LLM judge 与 CI 示例）
├─ README.md
└─ .gitignore
```

---

## 快速开始

### 方式一：Docker Compose 一键部署（推荐）

需要 Linux 服务器与 Docker Engine 20.10+ / Docker Compose v2：

```bash
cd deploy
cp .env.example .env
sh init-env.sh          # 生成随机 JWT / 加密密钥与数据库密码
vim .env                # 补齐 OPENAI_*、ZILLIZ_*、DASHSCOPE_*、MINERU_API_TOKEN 等
docker compose up -d --build
```

完成后访问 `http://服务器IP` 即可注册使用。完整说明（环境变量、数据备份与恢复、HTTPS 升级、ARM64 适配与故障排查）见 **[deploy/DEPLOY.md](deploy/DEPLOY.md)**。

### 方式二：本地开发

依赖：Node.js 22+、JDK 8 + Maven 3.9、Python 3.12+ 与 [uv](https://docs.astral.sh/uv/)、MySQL 5.7+。启动前请参考 `deploy/.env.example` 配置环境变量（数据库连接、`JWT_SECRET`、`AI_KEY_ENCRYPTION_SECRET`、`OPENAI_*`、`ZILLIZ_*` 等），并初始化 `paper_reader-backed/sql/` 下的数据库结构。

```bash
# 1. Python AI/RAG 服务（默认 127.0.0.1:8000）
cd deepagents_lab
uv sync
uv run python -m deepagents_lab.web.api --host 127.0.0.1 --port 8000

# 2. Spring Boot 业务网关（默认 127.0.0.1:8080）
cd paper_reader-backed
mvn spring-boot:run

# 3. React 前端开发服务（默认 127.0.0.1:5173）
cd paper_reader-front
npm install
npm run dev
```

Python 侧 MinerU 解析与离线检索命令见 **[deepagents_lab/README.md](deepagents_lab/README.md)**。

---

## 最新进展

> 截至 2026-12-25：体验与稳定性问题 **A1–A19 全部完成**，产品演进 **B1、B9 已完成**；完整清单与逐项说明见 [docs/PROGRESS.md](docs/PROGRESS.md) 与台账 `docs/ISSUE_RESOLUTION_LOG.md`。

| 方向 | 近期已落地内容 |
|---|---|
| 论文库与书架 | 在读书架（9 篇上限 LRU）/ 论文库双层架构、合集（≤3 层）与标签归类、批量整理筛选（B1） |
| 阅读交互 | 光标锚定 60fps PDF 缩放（A7/A8）、三态侧栏平滑开合与防卡顿动效（A18）、目录精准定位联动（A2）、无笔记纯净阅读（A6）、夜间模式与顶栏响应式修复（A1/A16/A17） |
| 批注与标签 | 多行高亮防重叠、5 色高亮 / 下划线切换、公式自动跳过（A3）、AI 标签框事件穿透与二次划词 / 框选（A5） |
| 全文翻译 | 跨栏跨页双框对齐（A12）、表格单元格保真（A13）、Algorithm 伪代码块翻译（A15）、译文划词问 AI / 复制（A14）、纯译文连续单卷排版（B9） |
| 上传与提问 | 多篇 PDF 批量队列上传与失败重试（A10）、LLM Key 与 MinerU 额度拆分及模型拉取（A9）、AI 对话框粘贴 / 上传截图多模态提问（A11） |
| 入库稳定性 | 主入库秒进 READY、视觉增强改为后台单线程无感渐进增强与 `enrich_status` 状态机、Thinking 模型温和提示与重启自愈（A19） |
| 科研小组 | 支持多选与一键全选批量共享论文至小组库（A4） |

---

## 相关文档

| 文档 | 说明 |
|---|---|
| [docs/tech/README.md](docs/tech/README.md) | **技术文档总入口**：总体架构、Java 后端、Python AI 引擎、前端、数据库、API、安全、部署运维、本地开发、设计决策（ADR） |
| [docs/USER_GUIDE.md](docs/USER_GUIDE.md) | 完整功能使用指南、快捷键、常见问题与 QQ 反馈群 |
| [docs/PROGRESS.md](docs/PROGRESS.md) | 用户反馈与优化进度总表 |
| [deploy/DEPLOY.md](deploy/DEPLOY.md) | 单机 Docker 生产部署、升级与故障排查 |
| [deepagents_lab/README.md](deepagents_lab/README.md) | MinerU 解析、离线检索与 Python 引擎回归测试说明 |
| [agent-eval-starter/README.md](agent-eval-starter/README.md) | Agent 评测骨架：任务、沙箱、grader、LLM judge 与指标 |

### Contact
Email: 1442609298@qq.com (刘翔)

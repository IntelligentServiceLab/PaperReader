# my-agent — 科研论文多模态智能阅读与问答工作台

> 一个面向科研论文 PDF 阅读场景的**多模态智能问答与知识库工具集**。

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

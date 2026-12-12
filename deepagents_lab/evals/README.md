# 评测门禁（Eval Gate）

把 Golden Eval Report 变成可执行的断言。目标不是“再写一套评测”，而是给现有的
`eval_rag.py` 报告加一道**可失败的闸门**：指标掉了就返回非零退出码，让本地改动和 CI
都能在合并前发现回退。

## 设计原则

- **检索层默认参与裁决**：Hit@K、MRR、Object Hit@K、平均送图数都是离线 BM25 可复现的指标，
  不需要任何 API Key。
- **生成层显式开启**：引用合法率、负样本拒答率需要真实调用模型，只有加
  `--require-generation` 才参与裁决，避免离线环境误判。
- **阈值是回归探测器，不是目标值**：指标提升后要手动上调阈值，否则门禁会随着基线变好而失效。
- **两种门禁并存**：`thresholds.json` 提供绝对下限；`--baseline` 提供“相对上次报告不许明显下降”的
  回退对比，适合 prompt/检索参数的小步迭代。

## 文件

| 文件 | 作用 |
| :--- | :--- |
| `deepagents_lab/evals/thresholds.json` | 每个 `dataset_name + mode` 的阈值基线 |
| `deepagents_lab/src/deepagents_lab/eval_gate.py` | 门禁实现与 CLI（`gate` / `run`） |
| `deepagents_lab/tests/test_eval_gate.py` | 门禁本身的离线单测 |
| `deepagents_lab/evals/report_*.json` | 历史评测报告，可直接作为 `--baseline` |

## 快速开始

以下命令均在 `deepagents_lab/` 目录下执行。

```bash
# 1. 直接裁决已有报告（离线，无需密钥）
uv run python -m deepagents_lab.eval_gate gate \
  --report evals/report_full15_bm25.json

# 2. 先跑评测再裁决（离线 BM25，最常用的回归闭环）
uv run python -m deepagents_lab.eval_gate run \
  --suite evals/corpus_suite.json \
  --index-dir output/indexes_eval \
  --report-out evals/report_current.json

# 3. 与上次报告对比，抓“悄悄变差”
uv run python -m deepagents_lab.eval_gate gate \
  --report evals/report_current.json \
  --baseline evals/report_full15_bm25.json \
  --max-drop 0.02

# 4. 生成层门禁（会调用模型并计费）
uv run python -m deepagents_lab.eval_gate run \
  --suite evals/corpus_suite.json \
  --with-answer \
  --require-generation \
  --report-out evals/report_current_answer.json
```

退出码：`0` 通过，`1` 未通过，`2` 配置或输入错误。CI 直接依赖退出码即可。

## 阈值配置

`evals/thresholds.json` 里每个门禁按 `dataset + mode` 精确匹配，匹配不到时使用
`"dataset": "*", "mode": "*"` 的通配门禁。

```json
{
  "name": "full15-bm25",
  "dataset": "full_15papers_corpus_v1",
  "mode": "bm25",
  "min": { "hit_at_k": 0.96, "mrr": 0.80, "object_hit_at_k": 0.91 },
  "max": { "avg_sent_images": 3.0 },
  "by_category_min": {
    "formula": { "hit_at_k": 0.90, "mrr": 0.65 }
  },
  "generation_min": {
    "citation_ok_rate": 0.95,
    "refusal_rate": 0.80
  }
}
```

字段含义：

- `min`：整体指标下限，越大越好；
- `max`：整体指标上限，目前用于平均送图数这类“越小越好”的成本指标；
- `by_category_min`：分类别下限，适合盯住历史弱项（如公式题、无题注表格）；
- `generation_min`：生成层下限，只有 `--require-generation` 时才裁决；
- 报告缺少某个指标时默认记为 `SKIP`；加 `--strict` 可把检索层缺失升级为 `FAIL`。

## 加一道新门禁

1. 用 `eval_rag` 生成一份报告；
2. 看 `summary.by_category`，挑出需要守住的总量和弱项；
3. 在 `thresholds.json` 里按 `dataset_name + mode` 加门禁，数值取实测值向下留 1~2 个百分点；
4. 跑一次 `gate` 确认通过，再故意把某个阈值调高 0.1，确认能失败。

## Agent 轨迹模式（`--agent`）

默认评测走离线检索链路（`index.search` + `build_answer_context`），不经过五节点图。
加 `--agent` 后改用 `PaperAgentService` 逐题执行完整状态机，并记录：

- `route`（`paper_qa` / `clarify` / `chitchat`）与 `resolved_question`
- `tool_traces`（每次工具调用的名称、参数、是否成功、错误信息）
- `stop_reason`、`step_count`、`usage`（LLM 调用数、Token、耗时）
- `citation_targets`（回答引用的页码，用于判断是否落到预期页）

报告 `summary.agent` 汇总三项最小断言：

| 指标 | 含义 |
| :--- | :--- |
| `route_valid_rate` | 路由是否落在合法枚举内 |
| `unanswerable_refusal_rate` | 负样本是否拒答；结构化信号（`stop_reason == "no_evidence"`）与文本信号（“未提及/没有提供”等）取并集 |
| `unanswerable_structured_refusal_rate` | 仅统计 `stop_reason == "no_evidence"` 的结构化拒答率 |
| `unanswerable_text_refusal_rate` | 仅统计回答文本明确承认“论文未提供”的比例 |
| `object_visual_inspection_rate` | 图/表/公式题中成功调用 `inspect_visual` 的比例，防止只靠题注作答 |
| `budget_compliance_rate` | 工具调用数与反思步数是否都不超 `RunBudget` |

```bash
# 冒烟：每篇分层抽样 2 题（负样本优先，保证拒答指标可测）
uv run python -m deepagents_lab.eval_rag \
  --suite evals/corpus_suite.json --index-dir output/indexes_eval \
  --agent --agent-max-questions 2 \
  --output evals/report_agent_smoke.json

# 门禁裁决（轨迹指标缺失时 SKIP；加 --require-agent 则 FAIL）
uv run python -m deepagents_lab.eval_gate gate \
  --report evals/report_agent_smoke.json --require-agent
```

注意：agent 模式不产出检索层的 Hit@K / MRR（这两项由 `index.search` 排名定义），
报告里对应字段为 `null`；轨迹指标请配 `thresholds.json` 的 `agent_min` 使用。
阈值当前为临时下限，首次完整跑完后应按实测值手动校准。

### 配对 A/B 对比

分层抽样是确定性的，同一 `--agent-max-questions` 在同一套件上会选出同一批题，
因此两次不同预算的运行可以按 `paper_id/id` 逐题配对：

```bash
uv run python -m deepagents_lab.eval_gate compare \
  --base evals/report_agent_paired_steps2.json \
  --other evals/report_agent_paired_steps3.json \
  --json-out evals/compare_steps2_vs_steps3.json
```

输出停止原因迁移、答案长度/工具调用/步数/送图/Token/耗时的均值差，以及对象题读图率变化。
配对数为 0 或远小于总题数时，说明两次运行用的不是同一批题，结论不可比。

### 中断续跑

agent 模式每题结束都会把结果原子写入 `--output`。网络中断或手动中止后，
用同样的命令加 `--resume` 即可跳过已成功完成的题，只重跑失败题：

```bash
uv run python -m deepagents_lab.eval_rag \
  --suite evals/corpus_suite.json --index-dir output/indexes_eval \
  --agent --agent-max-steps 3 \
  --output evals/report_agent_full82.json --resume
```

续跑必须使用同一个 `--output`、同一套抽样参数和同一预算；预算不一致会直接报错拒绝，
避免把 steps2 和 steps3 的记录混进同一份报告。单题失败会记录为 `agent.error` 并计入
`error_rate`，连续 3 题失败才会中止。`--agent-timeout` 可调单次请求超时（默认 180 秒）。

### 题型定向 A/B 与复杂题预算

`--agent-categories` 可只跑指定题型；`--agent-complex-steps` / `--agent-complex-tool-calls`
在 planner 判定 `complexity=complex` 时抬高步数与工具上限（0 表示不启用，需大于基础值）：

```bash
# 基线：16 道公式题，3 步 / 6 次工具
uv run python -m deepagents_lab.eval_rag --suite evals/corpus_suite.json \
  --index-dir output/indexes_eval --agent --agent-categories formula \
  --agent-max-steps 3 --agent-max-tool-calls 6 \
  --output evals/report_formula_base.json

# 对照：复杂公式题 4 步 / 8 次工具，简单题保持 3/6
uv run python -m deepagents_lab.eval_rag --suite evals/corpus_suite.json \
  --index-dir output/indexes_eval --agent --agent-categories formula \
  --agent-max-steps 3 --agent-max-tool-calls 6 \
  --agent-complex-steps 4 --agent-complex-tool-calls 8 \
  --output evals/report_formula_complex48.json

uv run python -m deepagents_lab.eval_gate compare \
  --base evals/report_formula_base.json --other evals/report_formula_complex48.json \
  --json-out evals/compare_formula_budget.json
```

报告里每题的 `agent.complexity` 与 `agent.budget` 会同时记录 planner 判定和实际执行额度，
复杂题被抬高时会体现在 `budget.max_tool_calls` 上。

## CI 示例

```yaml
name: eval-gate
on: [pull_request]
jobs:
  offline-eval:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: astral-sh/setup-uv@v5
      - run: uv sync
        working-directory: deepagents_lab
      - run: |
          uv run python -m deepagents_lab.eval_gate run \
            --suite evals/corpus_suite.json \
            --index-dir .eval-index \
            --report-out evals/report_ci.json
        working-directory: deepagents_lab
```

生成层门禁建议单独做成手动触发或定时任务，避免每次 PR 都产生模型费用。

## 已知边界

- `refusal_rate` 目前用文本标记（“未检索到 / 无法作答 / 未提及”等）判断负样本是否拒答，
  属于启发式；接入 Agent 路径后，建议改为读取 `stop_reason == "no_evidence"` 这类结构化信号。
- 基线对比默认只比较样本数 ≥ 5 的分类，小样本分类的波动容易造成误报。
- 向量模式（`--vector`）需要 `DASHSCOPE_API_KEY`，CI 中要么注入密钥，要么只跑 BM25 门禁。
- 阈值只覆盖检索与回答指标，不覆盖延迟与并发；这两项需要单独的压测门禁。

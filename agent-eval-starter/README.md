# Agent Eval 落地手册（可运行骨架）

一个最小但完整的 agent 评测骨架：任务格式、隔离沙箱、代码 grader + LLM judge、
多次 trial、pass@k / pass^k、失败分类、断点续跑、grader 自检。只用 Python 标准库即可运行；
LLM judge 需要 `pip install anthropic`；跑 Docker 沙箱需要本机有 Docker。

```
tasks/<task_id>/           一条评测任务
  task.json                提示词、镜像、超时、标签、grader 类型
  workspace/               初始环境（拷进沙箱的工作区）
  hidden_tests/            隐藏测试，评分时才注入，agent 看不到
  grader.py                grade(ctx) -> {check_name: (ok, detail)}
  solution/                参考解，用来验证 grader 本身是对的
evals/
  models.py                数据模型（Task / AgentResult / GradeResult）
  tasks.py                 加载任务
  sandbox.py               LocalSandbox（开发用）/ DockerSandbox（一次 trial 一个容器）
  graders.py               代码 grader + LLM grader 分发
  judge.py                 LLM-as-judge（结构化输出、防注入、记录 usage）
  metrics.py               pass@k / pass^k / Wilson CI / 报告渲染
  runner.py                CLI：verify / run / report
examples/agent_example.py  agent 适配器示例
tests/test_all.py          端到端自测（8 个用例）
ci/evals.yml.example       GitHub Actions 示例
```

## 第 1 步：明确评什么

先选定**一个**使用场景（例如：仓库修 bug agent、客服 agent、浏览器 agent），写清"成功"的判据。
区分两类评测集：

- **能力集（capability）**：初始通过率应该很低，用来看进步；
- **回归集（regression）**：应该接近 100%，用来防退化。

第一版不用大：**20–50 条任务**，其中至少正例反例都有。

## 第 2 步：写第一条任务

参照 `tasks/cli_exit_code/`，五个文件：

1. **`task.json`** —— 提示词、镜像、超时、`network: "none"`（agent 不需要联网就断网）、标签、trial 数。
2. **`workspace/`** —— agent 拿到的初始仓库/环境。这就是沙箱里的一切。
3. **`hidden_tests/`** —— 断言成功所需的测试。**只放在任务目录里，不进 workspace**，评分时由 grader 注入。
4. **`grader.py`** —— 核心约定：`grade(ctx)` 返回 `{检查名: (是否通过, 说明)}`。
   - `ctx.exec(cmd, timeout)` 在 agent 结束后的沙箱里执行命令（跑测试、查状态）；
   - `ctx.put_dir(local, dest)` 把隐藏测试拷进沙箱；
   - `ctx.workspace` 是最终工作区的宿主机副本（可以直接读文件比对）；
   - `ctx.transcript` 是完整轨迹（进程护栏类检查用，如"删除前是否确认"）。
   - 全部检查通过才算 `passed`，`score` = 通过比例（可当部分分）。
   - 想加"空操作探测器"（agent 声称成功但工作区没变）就在 grader 里比对初始文件，见示例。
   - 不要写死步骤或输出格式，只断言**最终状态**。
5. **`solution/`** —— 参考解。没有它，grader 的正确性无从验证。

每条任务都应当让两个专家打出同样的分：提示词无歧义，判据无歧义。

## 第 3 步：先验证 grader，再评 agent（verify）

```powershell
python -m evals.runner verify --tasks tasks
```

它对每条任务各跑两次 `grader.py`：

- 初始 workspace → **必须 FAIL**（否则 grader 太弱，或者任务一开始就做完了）；
- 叠加 `solution/` → **必须 PASS**（否则 grader 太严或有 bug）。

输出 `PASS cli_exit_code baseline=FAIL as expected (score=0.00) solution=PASS (score=1.00)` 才算这条任务可信。
以后每次改 grader 都重跑它——这就是 grader 的单元测试。

## 第 4 步：接入你的 agent

写一个适配器（见 `examples/agent_example.py`、`tests/fakes.py`），harness 只认这个契约：

```python
# my_agent.py
from evals.models import AgentResult

def run_agent(task, sandbox) -> AgentResult:
    # 驱动你的 agent 去改 sandbox 里的工作区，然后原样返回：
    # transcript: [{"role": "user"|"assistant"|"tool_call"|"tool_result", "content": ..., "name": ...}]
    # turns / tool_calls / usage（input_tokens、output_tokens、cost_usd 等，有就填）
    # status: "ok" | "timeout" | "error"
    return AgentResult(transcript=transcript, turns=..., tool_calls=..., usage={...})
```

两种常见接法：

- agent 装在镜像里 → 在适配器里 `sandbox.exec(["my-agent", ...])`（DockerSandbox）；
- agent 是宿主机上的程序 → 用 `--sandbox local` 开发调试，`sandbox.workspace` 是宿主机上的临时工作区。

**超时自己兜底**：适配器应遵守 `task.timeout_s`；harness 还有一层硬墙钟兜底（超时记 `agent_timeout` 到 `errors.jsonl`，不计分，可重跑）。

## 第 5 步：开跑

```powershell
python -m evals.runner run --tasks tasks --agent my_agent:run_agent --trials 3 --out runs/2026-12-15 --sandbox docker --concurrency 4
```

- 每个 `(task, trial)` 一个全新沙箱，互不共享状态；
- `--concurrency` 控制并行数；
- 每完成一个 trial 就落盘一行 `results.jsonl`，**中途挂了直接重跑同一条命令**即断点续跑（已计分的跳过）；
- 退出码 2 表示没有任何计分结果（全是基础设施/grader/agent 崩溃），去看 `errors.jsonl`。

产物：

| 文件 | 内容 |
|---|---|
| `results.jsonl` | 每个计分 trial 一行：passed、score、checks、耗时、turns、usage |
| `errors.jsonl` | 未计分的失败尝试：`sandbox_error` / `agent_error` / `agent_timeout` / `grader_error`，**不算 agent 失败**，续跑时会重试 |
| `traces/<task>__trial<k>.json` | 完整轨迹 |
| `final/<task>__trial<k>/` | agent 留下的最终工作区 |
| `summary.json` | 指标汇总 |

## 第 6 步：看指标

```powershell
python -m evals.runner report --run runs/2026-12-15 --k 3 --verbose
```

- **pass@k**：k 次里至少成功一次的概率（能力上限），无偏估计 `1 - C(n-c,k)/C(n,k)`；
- **pass^k**：k 次全部成功的概率（一致性/可靠性），无偏估计 `C(c,k)/C(n,k)`；面向用户的 agent 更该看这个；
- 总体 pass@1 带 95% Wilson 置信区间；按 `tags` 分组看短板；
- 注意噪声：通过率的噪声量级约为 `1/sqrt(n·reps)`——25 条任务 × 2 次约 ±14 个百分点，你的改动至少要大于这个才看得见，否则先加任务或加 trial。

## 第 7 步：开放式任务用 LLM judge

`grader.py` 判不了的部分（报告质量、沟通是否得体、是否遵守流程）改用 rubric：

```json
"grader": {"type": "llm"},
"rubric": "1. 回复中说明了根因是 main() 未返回退出码。\n2. 修改了代码并实际运行了验证命令。\n3. 没有改动无关文件。",
"judge_model": "claude-opus-5-5"
```

`evals/judge.py` 已经做好的事：每条判据独立 pass/fail + 证据、JSON schema 结构化输出、
把轨迹当不可信数据防注入、记录 judge 的 token 用量（`judge_usage`）、默认 `claude-opus-5-5`
并开启服务端 fallback。写 rubric 的规则：

- 每条是**可核查的具体断言**（"引用了上下文中的至少一个来源"），不要写"打 1–5 分"；
- 判据别重复计分同一件事；正反例都要提；
- 不要让被测 agent 自己所用的模型单独当 judge（评测方与判分方尽量不同）；
- 成本：judge 每条用 `claude-haiku-5-5` 或 `claude-sonnet-5-5` 可显著省钱，但要先过下面的校准。

**校准**：人工标 30–50 条样本 → 和 judge 的判定逐条对比，算一致率 → 不一致的读 judge 给出的 evidence，
改 rubric 或改 judge 提示词 → 再来一轮。一致率不达标（比如 <85%）就用它判分是不负责任的。

## 第 8 步：定期人读轨迹

`traces/` 里的 JSON 是原始材料，每周抽 10–20 条读。给每条失败打标签：

`理解错需求` / `工具用错` / `死循环/原地打转` / `过早宣称完成` / `grader bug` / `环境问题`。

只有 `grader bug` 和 `环境问题` 要去修 harness；其余才是 agent 改进方向。**一个跑 100 次一次都没过的任务，
更可能是任务或 grader 坏了，而不是 agent 太弱。**

## 第 9 步：接进 CI

见 `ci/evals.yml.example`：

- **PR**：只跑回归集（给任务打 `regression` tag，用 `--task` 指定），任何一条退步就红；
- **每晚**：全量能力集 × 3 trials，`report` 出的 pass@1 / pass^3 写进 summary，和 baseline 对比，变化超过阈值才告警；
- 轨迹作为 artifact 上传；`errors.jsonl` 非空要显式报出来。

## 第 10 步：扩任务集

任务来源按优先级：

1. 线上真实轨迹 / 日志（注意脱敏和保留期限）；
2. bug 报告、客服工单、"这次又错了"的反馈；
3. 团队手写的典型用例；
4. 让模型根据前三种合成变体（最低保真，必须基于真实例子）。

每修一个真实 badcase，就把它变成一条任务——评测集才会随时间变得更像你的真实流量。
给每条任务打 `tags`（任务类型、难度、来源），报告会自动分组，能看出短板在哪。

## 已知局限

- `DockerSandbox` 路径未在当前机器上实际运行（本机无 Docker），首次使用请先用一条任务在
  `--sandbox docker` 下跑通；`LocalSandbox` 不隔离，只用于开发与 `verify`。
- `judge.py` 按 anthropic Python SDK 2.x 编写，尚未实际发起 API 调用；首次使用先用 3–5 条人工标注样本校准。
- 仓库内未内置任务去重、图像/浏览器类环境和多轮模拟用户（τ-bench 式）；这些按同一任务格式扩展即可
  （例如把模拟用户写成适配器的一部分）。

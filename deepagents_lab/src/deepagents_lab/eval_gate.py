"""评测门禁：把 Golden Eval Report 变成可执行断言，供本地迭代与 CI 使用。

设计原则：
- 检索层（Hit@K / MRR / Object Hit / 送图成本）离线可跑且确定性强，默认参与裁决；
- 生成层（引用合法率 / 负样本拒答率）需要真实调用模型，只有显式 `--require-generation`
  时才参与裁决，避免离线环境误判；
- 阈值是“回归探测器”而不是“目标值”：指标提升后应手动上调，否则门禁会逐渐失效。
"""

import argparse
import json
import sys
from collections import Counter
from pathlib import Path
from typing import Any, Iterable

DEFAULT_THRESHOLDS = Path("evals/thresholds.json")

# 越大越好的指标（超过下限即通过）。
HIGHER_IS_BETTER = (
    "hit_at_k",
    "mrr",
    "object_hit_at_k",
    "citation_ok_rate",
    "refusal_rate",
)
# 越小越好的指标（低于上限即通过）。
LOWER_IS_BETTER = ("avg_sent_images",)

_DEFAULT_REFUSAL_MARKERS = (
    "未在当前论文中检索到",
    "无法直接作答",
    "证据不足",
    "未提及",
    "没有相关",
    "not mentioned",
    "no relevant",
)


def _load_json(path: Path) -> Any:
    """读取 UTF-8 JSON 文件并兼容 BOM。

    参数：
        path：JSON 文件路径。
    """
    return json.loads(Path(path).read_text(encoding="utf-8-sig"))


def _as_float(value: Any) -> float | None:
    """把报告中的指标值规范化为有限浮点数；布尔、字符串与 None 一律返回 None。

    参数：
        value：待规范化的原始指标值。
    """
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def _fmt(value: Any) -> str:
    """把指标值格式化为便于对比的短字符串。

    参数：
        value：指标原始值或 None。
    """
    if value is None:
        return "N/A"
    if isinstance(value, float):
        return f"{value:.4f}"
    return str(value)


def compute_generation_metrics(
    report: dict,
    *,
    refusal_markers: Iterable[str] | None = None,
) -> dict:
    """从带 `answer` 的逐题记录中计算生成层指标。

    参数：
        report：`eval_rag.run_evaluation()` 或 `run_suite_evaluation()` 生成的报告字典。
        refusal_markers：判断“拒答/承认缺口”的文本标记；省略时使用内置中文与英文标记。

    返回：
        可用的生成层指标字典（`citation_ok_rate`、`refusal_rate`）；无回答数据时为空字典。
    """
    records = report.get("results") or []
    answered = [item for item in records if isinstance(item, dict) and "answer" in item]
    if not answered:
        return {}

    markers = tuple(refusal_markers or _DEFAULT_REFUSAL_MARKERS)
    metrics: dict[str, float] = {}

    cited = [
        item
        for item in answered
        if isinstance(item.get("citations"), dict)
        and isinstance(item["citations"].get("ok"), bool)
    ]
    if cited:
        ok_count = sum(1.0 for item in cited if item["citations"]["ok"])
        metrics["citation_ok_rate"] = round(ok_count / len(cited), 4)

    negatives = [item for item in answered if not item.get("answerable", True)]
    if negatives:
        refused = sum(
            1.0
            for item in negatives
            if any(marker in str(item.get("answer") or "") for marker in markers)
        )
        metrics["refusal_rate"] = round(refused / len(negatives), 4)

    return metrics


def find_gate(thresholds: dict, report: dict) -> dict | None:
    """按数据集名与模式查找阈值门禁，优先精确匹配，其次使用通配门禁。

    参数：
        thresholds：`thresholds.json` 解析后的配置字典。
        report：待裁决的评测报告字典。
    """
    dataset = str(report.get("dataset_name") or "")
    mode = str(report.get("mode") or "")
    wildcard: dict | None = None

    for gate in thresholds.get("gates") or []:
        if not isinstance(gate, dict):
            continue
        gate_dataset = gate.get("dataset")
        gate_mode = gate.get("mode")
        if gate_dataset not in (None, "*", dataset):
            continue
        if gate_mode not in (None, "*", mode):
            continue
        if gate_dataset == dataset and gate_mode == mode:
            return gate
        if wildcard is None:
            wildcard = gate
    return wildcard


def _make_check(
    scope: str,
    metric: str,
    actual: Any,
    threshold: float,
    *,
    higher_is_better: bool,
    required: bool,
    strict: bool,
    optional_note: str | None = None,
) -> dict:
    """构造一条门禁检查结果。

    参数：
        scope：检查范围（`overall` 或具体类别名）。
        metric：指标名。
        actual：报告中的实际值。
        threshold：阈值。
        higher_is_better：指标是否越大越好。
        required：指标缺失时是否必须判失败。
        strict：严格模式下，非可选指标的缺失也判失败。
        optional_note：可选指标缺失时展示的说明。
    """
    op = ">=" if higher_is_better else "<="
    actual_value = _as_float(actual)

    if actual_value is None:
        if required:
            status = "fail"
            message = "报告缺少该指标"
        elif optional_note is not None:
            status = "skipped"
            message = optional_note
        else:
            status = "fail" if strict else "skipped"
            message = "报告缺少该指标" if strict else "报告缺少该指标；--strict 下视为失败"
        return {
            "scope": scope,
            "metric": metric,
            "op": op,
            "threshold": float(threshold),
            "actual": None,
            "status": status,
            "ok": False,
            "message": message,
        }

    passed = actual_value >= threshold if higher_is_better else actual_value <= threshold
    return {
        "scope": scope,
        "metric": metric,
        "op": op,
        "threshold": float(threshold),
        "actual": actual_value,
        "status": "pass" if passed else "fail",
        "ok": passed,
        "message": "" if passed else "指标未达到阈值",
    }


def check_report(
    report: dict,
    thresholds: dict,
    *,
    require_generation: bool = False,
    require_agent: bool = False,
    strict: bool = False,
    refusal_markers: Iterable[str] | None = None,
) -> dict:
    """按阈值配置裁决单份评测报告，返回逐项检查结果。

    参数：
        report：`eval_rag` 生成的评测报告字典。
        thresholds：`thresholds.json` 解析后的配置字典。
        require_generation：是否要求生成层指标（缺失即失败），默认 False。
        require_agent：是否要求 agent 轨迹指标（缺失即失败），默认 False。
        strict：严格模式下，检索层指标缺失也判失败。
        refusal_markers：负样本拒答判定标记，透传给 `compute_generation_metrics`。

    返回：
        包含 `passed`、逐项 `checks`、失败/跳过计数与门禁元信息的字典。
    """
    dataset = str(report.get("dataset_name") or "")
    mode = str(report.get("mode") or "")
    gate = find_gate(thresholds, report)
    if gate is None:
        return {
            "gate": None,
            "dataset": dataset,
            "mode": mode,
            "passed": False,
            "checks": [],
            "failed": 1,
            "skipped": 0,
            "error": "未找到匹配的阈值门禁",
        }

    summary = report.get("summary") or {}
    metrics = dict(summary)
    metrics.update(
        compute_generation_metrics(report, refusal_markers=refusal_markers)
    )

    checks: list[dict] = []

    for metric, threshold in sorted((gate.get("min") or {}).items()):
        checks.append(
            _make_check(
                "overall",
                metric,
                metrics.get(metric),
                float(threshold),
                higher_is_better=True,
                required=True,
                strict=strict,
            )
        )

    for metric, threshold in sorted((gate.get("max") or {}).items()):
        checks.append(
            _make_check(
                "overall",
                metric,
                metrics.get(metric),
                float(threshold),
                higher_is_better=False,
                required=True,
                strict=strict,
            )
        )

    for category, spec in sorted((gate.get("by_category_min") or {}).items()):
        stats = (summary.get("by_category") or {}).get(category) or {}
        for metric, threshold in sorted((spec or {}).items()):
            checks.append(
                _make_check(
                    category,
                    metric,
                    stats.get(metric),
                    float(threshold),
                    higher_is_better=True,
                    required=False,
                    strict=strict,
                )
            )

    for metric, threshold in sorted((gate.get("generation_min") or {}).items()):
        checks.append(
            _make_check(
                "generation",
                metric,
                metrics.get(metric),
                float(threshold),
                higher_is_better=True,
                required=require_generation,
                strict=False,
                optional_note=None
                if require_generation
                else "生成层指标未启用；使用 --require-generation 才能裁决",
            )
        )

    # agent 轨迹层：路由合法率、负样本结构化拒答率、预算合规率等。
    agent_summary = summary.get("agent") or {}
    for metric, threshold in sorted((gate.get("agent_min") or {}).items()):
        checks.append(
            _make_check(
                "agent",
                metric,
                agent_summary.get(metric),
                float(threshold),
                higher_is_better=True,
                required=require_agent,
                strict=False,
                optional_note=None
                if require_agent
                else "报告缺少该指标：可能未运行 agent 模式，或本次样本中没有对应题型",
            )
        )

    # agent 成本/稳定性上限：例如 error_rate 越小越好。
    for metric, threshold in sorted((gate.get("agent_max") or {}).items()):
        checks.append(
            _make_check(
                "agent",
                metric,
                agent_summary.get(metric),
                float(threshold),
                higher_is_better=False,
                required=require_agent,
                strict=False,
                optional_note=None
                if require_agent
                else "报告缺少该指标：可能未运行 agent 模式",
            )
        )

    failed = sum(1 for item in checks if item["status"] == "fail")
    skipped = sum(1 for item in checks if item["status"] == "skipped")
    return {
        "gate": gate.get("name") or f"{dataset}|{mode}",
        "dataset": dataset,
        "mode": mode,
        "passed": failed == 0,
        "checks": checks,
        "failed": failed,
        "skipped": skipped,
        "error": None,
    }


def compare_with_baseline(
    current: dict,
    baseline: dict,
    *,
    max_drop: float = 0.02,
    max_image_increase: float = 0.5,
    min_category_count: int = 5,
) -> dict:
    """对比当前报告与基线报告，检测整体与分类指标的显著回退。

    参数：
        current：本次评测报告。
        baseline：历史基线报告。
        max_drop：允许的指标最大下降幅度，默认 0.02。
        max_image_increase：允许的平均送图数最大增长，默认 0.5。
        min_category_count：分类对比的最小样本数，低于该值跳过，避免小样本噪声。

    返回：
        包含 `passed` 与逐项对比检查的字典。
    """
    checks: list[dict] = []
    cur_name = str(current.get("dataset_name") or "")
    base_name = str(baseline.get("dataset_name") or "")
    cur_mode = str(current.get("mode") or "")
    base_mode = str(baseline.get("mode") or "")
    if (cur_name, cur_mode) != (base_name, base_mode):
        return {
            "passed": True,
            "checks": [
                {
                    "scope": "baseline",
                    "metric": "compatibility",
                    "status": "skipped",
                    "ok": True,
                    "message": f"基线不兼容（{base_name}|{base_mode}），跳过回退对比",
                    "threshold": None,
                    "actual": None,
                    "op": "n/a",
                }
            ],
            "failed": 0,
            "skipped": 1,
        }

    cur_summary = current.get("summary") or {}
    base_summary = baseline.get("summary") or {}

    def _add(scope: str, metric: str, cur_value: Any, base_value: Any, *, drop: float) -> None:
        """登记一条“相对基线不得显著下降”的检查。

        参数：
            scope：检查范围。
            metric：指标名。
            cur_value：当前值。
            base_value：基线值。
            drop：允许的最大下降。
        """
        cur_num = _as_float(cur_value)
        base_num = _as_float(base_value)
        if cur_num is None or base_num is None:
            checks.append(
                {
                    "scope": scope,
                    "metric": metric,
                    "op": ">=",
                    "threshold": None,
                    "actual": None,
                    "status": "skipped",
                    "ok": True,
                    "message": "当前或基线缺少该指标",
                }
            )
            return
        delta = base_num - cur_num
        passed = delta <= drop + 1e-9
        checks.append(
            {
                "scope": scope,
                "metric": metric,
                "op": ">=",
                "threshold": round(base_num - drop, 4),
                "actual": round(cur_num, 4),
                "status": "pass" if passed else "fail",
                "ok": passed,
                "message": "" if passed else f"较基线下降 {delta:.4f}，超过容差 {drop:.4f}",
            }
        )

    for metric in HIGHER_IS_BETTER:
        _add("overall", metric, cur_summary.get(metric), base_summary.get(metric), drop=max_drop)

    cur_img = _as_float(cur_summary.get("avg_sent_images"))
    base_img = _as_float(base_summary.get("avg_sent_images"))
    if cur_img is None or base_img is None:
        checks.append(
            {
                "scope": "overall",
                "metric": "avg_sent_images",
                "op": "<=",
                "threshold": None,
                "actual": None,
                "status": "skipped",
                "ok": True,
                "message": "当前或基线缺少该指标",
            }
        )
    else:
        increase = cur_img - base_img
        passed = increase <= max_image_increase + 1e-9
        checks.append(
            {
                "scope": "overall",
                "metric": "avg_sent_images",
                "op": "<=",
                "threshold": round(base_img + max_image_increase, 4),
                "actual": round(cur_img, 4),
                "status": "pass" if passed else "fail",
                "ok": passed,
                "message": "" if passed else f"送图成本上升 {increase:.4f}，超过容差 {max_image_increase:.4f}",
            }
        )

    cur_cats = cur_summary.get("by_category") or {}
    base_cats = base_summary.get("by_category") or {}
    for category in sorted(set(cur_cats) & set(base_cats)):
        cur_stats = cur_cats.get(category) or {}
        base_stats = base_cats.get(category) or {}
        counts = [
            _as_float(cur_stats.get("count")) or 0.0,
            _as_float(base_stats.get("count")) or 0.0,
        ]
        if min(counts) < min_category_count:
            continue
        # 负样本等无检索指标的分类不参与回退对比，避免制造无意义的 skipped 噪声。
        if all(
            _as_float(cur_stats.get(metric)) is None
            and _as_float(base_stats.get(metric)) is None
            for metric in ("hit_at_k", "mrr", "object_hit_at_k")
        ):
            continue
        for metric in HIGHER_IS_BETTER:
            if metric in ("citation_ok_rate", "refusal_rate"):
                continue
            _add(category, metric, cur_stats.get(metric), base_stats.get(metric), drop=max_drop)

    failed = sum(1 for item in checks if item["status"] == "fail")
    skipped = sum(1 for item in checks if item["status"] == "skipped")
    return {
        "passed": failed == 0,
        "checks": checks,
        "failed": failed,
        "skipped": skipped,
    }


def evaluate_report(
    report: dict,
    thresholds: dict,
    *,
    baseline: dict | None = None,
    require_generation: bool = False,
    require_agent: bool = False,
    strict: bool = False,
    refusal_markers: Iterable[str] | None = None,
    max_drop: float = 0.02,
    max_image_increase: float = 0.5,
) -> dict:
    """执行绝对阈值门禁与可选基线回退对比，返回合并后的裁决结果。

    参数：
        report：本次评测报告。
        thresholds：阈值配置字典。
        baseline：可选基线报告；提供时追加回退对比。
        require_generation：是否要求生成层指标。
        require_agent：是否要求 agent 轨迹指标。
        strict：严格模式下检索层指标缺失也失败。
        refusal_markers：负样本拒答判定标记。
        max_drop：相对基线的指标最大下降容忍度。
        max_image_increase：相对基线的送图成本最大增长容忍度。
    """
    result = check_report(
        report,
        thresholds,
        require_generation=require_generation,
        require_agent=require_agent,
        strict=strict,
        refusal_markers=refusal_markers,
    )
    if baseline is not None:
        baseline_result = compare_with_baseline(
            report,
            baseline,
            max_drop=max_drop,
            max_image_increase=max_image_increase,
        )
        result["baseline"] = baseline_result
        result["passed"] = bool(result["passed"] and baseline_result["passed"])
        result["failed"] = int(result.get("failed", 0)) + int(baseline_result.get("failed", 0))
        result["skipped"] = int(result.get("skipped", 0)) + int(
            baseline_result.get("skipped", 0)
        )
    return result


def _agent_record_key(record: dict) -> str:
    """构造跨报告配对的题目键 `paper_id/id`。

    参数：
        record：单题评测记录。
    """
    return f"{record.get('paper_id') or 'unknown'}/{record.get('id') or 'unknown'}"


def _agent_record_metrics(record: dict) -> dict:
    """从单题 agent 记录中提取配对对比所需的指标。

    参数：
        record：带 `agent` 块的逐题评测记录。
    """
    agent = record.get("agent") or {}
    traces = [item for item in (agent.get("tool_traces") or []) if isinstance(item, dict)]
    usage = agent.get("usage") or {}
    return {
        "stop_reason": str(agent.get("stop_reason") or ""),
        "complexity": str(agent.get("complexity") or "unknown"),
        "step_count": int(agent.get("step_count") or 0),
        "tool_calls_ok": int(agent.get("tool_calls_ok") or 0),
        "answer_chars": len(str(record.get("answer") or "")),
        "sent_images": int(record.get("sent_image_count") or 0),
        "tokens": int(usage.get("total_tokens") or 0),
        "duration_ms": int(usage.get("duration_ms") or 0),
        "inspected_visual": any(
            item.get("tool_name") == "inspect_visual" and item.get("ok", True)
            for item in traces
        ),
        "object_question": bool(record.get("expected_object_kinds")),
    }


def compare_agent_reports(base: dict, other: dict) -> dict:
    """按题目配对比较两份 agent 报告，用于预算/参数 A/B 实验。

    参数：
        base：基线报告（例如 max_steps=2）。
        other：对照报告（例如 max_steps=3），应与 base 使用同一批题目。
    """
    base_records = {
        _agent_record_key(record): record
        for record in (base.get("results") or [])
        if isinstance(record.get("agent"), dict)
    }
    other_records = {
        _agent_record_key(record): record
        for record in (other.get("results") or [])
        if isinstance(record.get("agent"), dict)
    }

    paired_keys = sorted(set(base_records) & set(other_records))
    base_only = sorted(set(base_records) - set(other_records))
    other_only = sorted(set(other_records) - set(base_records))

    transitions: Counter[str] = Counter()
    base_complexity: Counter[str] = Counter()
    other_complexity: Counter[str] = Counter()
    rows: list[dict[str, Any]] = []
    base_metrics: list[dict] = []
    other_metrics: list[dict] = []

    for key in paired_keys:
        before = _agent_record_metrics(base_records[key])
        after = _agent_record_metrics(other_records[key])
        base_metrics.append(before)
        other_metrics.append(after)
        transitions[f"{before['stop_reason'] or 'unknown'}->{after['stop_reason'] or 'unknown'}"] += 1
        base_complexity[before["complexity"] or "unknown"] += 1
        other_complexity[after["complexity"] or "unknown"] += 1
        rows.append(
            {
                "key": key,
                "base_stop_reason": before["stop_reason"],
                "other_stop_reason": after["stop_reason"],
                "answer_chars_delta": after["answer_chars"] - before["answer_chars"],
                "tool_calls_delta": after["tool_calls_ok"] - before["tool_calls_ok"],
                "steps_delta": after["step_count"] - before["step_count"],
                "sent_images_delta": after["sent_images"] - before["sent_images"],
                "tokens_delta": after["tokens"] - before["tokens"],
                "duration_ms_delta": after["duration_ms"] - before["duration_ms"],
            }
        )

    def _mean(items: list[dict], field: str) -> float | None:
        """计算指标均值并保留 4 位小数。

        参数：
            items：已配对的指标列表。
            field：指标字段名。
        """
        if not items:
            return None
        return round(sum(float(item[field]) for item in items) / len(items), 4)

    fields = (
        "answer_chars",
        "tool_calls_ok",
        "step_count",
        "sent_images",
        "tokens",
        "duration_ms",
    )
    deltas = {}
    for field in fields:
        before = _mean(base_metrics, field)
        after = _mean(other_metrics, field)
        deltas[field] = {
            "base": before,
            "other": after,
            "delta": round(after - before, 4) if before is not None and after is not None else None,
        }

    def _visual_rate(items: list[dict]) -> float | None:
        """计算对象题中成功调用 inspect_visual 的比例。

        参数：
            items：已配对的指标列表。
        """
        object_items = [item for item in items if item["object_question"]]
        if not object_items:
            return None
        return round(
            sum(1.0 for item in object_items if item["inspected_visual"]) / len(object_items), 4
        )

    return {
        "base": {
            "dataset_name": base.get("dataset_name"),
            "mode": base.get("mode"),
            "params": base.get("params"),
        },
        "other": {
            "dataset_name": other.get("dataset_name"),
            "mode": other.get("mode"),
            "params": other.get("params"),
        },
        "paired_count": len(paired_keys),
        "base_only": base_only,
        "other_only": other_only,
        "stop_reason_transitions": dict(transitions),
        "complexity_distribution": {
            "base": dict(base_complexity),
            "other": dict(other_complexity),
        },
        "deltas": deltas,
        "visual_inspection_rate": {
            "base": _visual_rate(base_metrics),
            "other": _visual_rate(other_metrics),
        },
        "total_tokens": {
            "base": sum(item["tokens"] for item in base_metrics),
            "other": sum(item["tokens"] for item in other_metrics),
        },
        "total_duration_ms": {
            "base": sum(item["duration_ms"] for item in base_metrics),
            "other": sum(item["duration_ms"] for item in other_metrics),
        },
        "rows": rows,
    }


def print_compare_report(result: dict) -> None:
    """打印两份 agent 报告的配对对比结果。

    参数：
        result：`compare_agent_reports()` 返回的结果字典。
    """
    base = result["base"]
    other = result["other"]
    print("\n=== Agent 报告配对对比 ===")
    print(f"base : {base['dataset_name']} | {base['mode']} | params={base['params']}")
    print(f"other: {other['dataset_name']} | {other['mode']} | params={other['params']}")
    print(
        f"配对题目: {result['paired_count']} "
        f"(仅 base {len(result['base_only'])} / 仅 other {len(result['other_only'])})"
    )
    print("停止原因迁移:")
    for transition, count in sorted(result["stop_reason_transitions"].items()):
        print(f"  {transition}: {count}")
    print(
        f"复杂度分布: base={result['complexity_distribution']['base']} "
        f"| other={result['complexity_distribution']['other']}"
    )
    print("均值变化 (base -> other):")
    for field, values in result["deltas"].items():
        delta = values["delta"]
        delta_str = f"{delta:+.4f}" if delta is not None else "N/A"
        print(f"  {field:14s}: {values['base']} -> {values['other']} ({delta_str})")
    visual = result["visual_inspection_rate"]
    print(
        f"对象题读图率: {_fmt(visual['base'])} -> {_fmt(visual['other'])}"
    )
    print(
        f"Token 总量: {result['total_tokens']['base']} -> {result['total_tokens']['other']} | "
        f"总耗时: {result['total_duration_ms']['base']} -> {result['total_duration_ms']['other']} ms"
    )


def _print_checks(title: str, checks: list[dict]) -> None:
    """打印一组门禁检查结果。

    参数：
        title：分组标题。
        checks：检查结果列表。
    """
    print(title)
    for item in checks:
        label = {"pass": "PASS", "fail": "FAIL", "skipped": "SKIP"}.get(item["status"], "????")
        actual = _fmt(item.get("actual"))
        op = item.get("op") or "n/a"
        threshold = _fmt(item.get("threshold"))
        message = f"  — {item['message']}" if item.get("message") else ""
        print(
            f"[{label}] {item.get('scope', '-'):8s} {item.get('metric', '-'):18s} "
            f"{op:2s} {threshold:>8s} | actual={actual:>8s}{message}"
        )


def print_gate_result(result: dict) -> None:
    """向标准输出打印门禁裁决结果。

    参数：
        result：`evaluate_report()` 返回的结果字典。
    """
    print(
        f"\n=== 评测门禁 ({result.get('dataset') or 'unknown'} | "
        f"{result.get('mode') or 'unknown'} | gate={result.get('gate') or 'none'}) ==="
    )
    if result.get("error"):
        print(f"[ERROR] {result['error']}")
    checks = result.get("checks") or []
    if checks:
        _print_checks("阈值检查:", checks)
    baseline_result = result.get("baseline")
    if baseline_result is not None:
        baseline_checks = baseline_result.get("checks") or []
        if baseline_checks:
            _print_checks("基线回退对比:", baseline_checks)
    print(
        f"结果: {'PASS' if result.get('passed') else 'FAIL'} "
        f"(失败 {result.get('failed', 0)} / 跳过 {result.get('skipped', 0)})"
    )


def _write_json(path: Path, payload: Any) -> None:
    """把结构化结果写入 UTF-8 JSON 文件。

    参数：
        path：输出路径。
        payload：可 JSON 序列化的对象。
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def _run_eval(args: argparse.Namespace) -> dict:
    """按命令行参数执行评测并返回报告。

    参数：
        args：`run` 子命令的解析结果。
    """
    from .eval_rag import run_evaluation, run_suite_evaluation

    agent_budget = None
    if getattr(args, "agent", False):
        from .agent.state import RunBudget

        agent_budget = RunBudget(
            max_steps=args.agent_max_steps,
            max_tool_calls=args.agent_max_tool_calls,
            complex_steps=getattr(args, "agent_complex_steps", 0),
            complex_tool_calls=getattr(args, "agent_complex_tool_calls", 0),
        )

    agent_categories = (
        [item.strip() for item in args.agent_categories.split(",") if item.strip()]
        if getattr(args, "agent_categories", None)
        else None
    )

    if args.suite is not None:
        return run_suite_evaluation(
            args.suite,
            index_root=args.index_dir,
            use_vector=args.vector,
            env_file=args.env_file,
            k=args.k,
            top_k=args.top_k,
            max_parents=args.max_parents,
            max_images=args.max_images,
            with_answer=args.with_answer,
            agent=getattr(args, "agent", False),
            agent_budget=agent_budget,
            agent_max_questions=getattr(args, "agent_max_questions", 0),
            agent_store_path=getattr(args, "agent_db", None),
            agent_timeout=getattr(args, "agent_timeout", 180.0),
            agent_checkpoint_path=(
                args.report_out if getattr(args, "agent", False) else None
            ),
            agent_resume=getattr(args, "resume", False),
            agent_categories=agent_categories,
        )
    return run_evaluation(
        args.dataset,
        args.mineru,
        paper_id=args.paper_id,
        index_dir=args.index_dir,
        use_vector=args.vector,
        enrichment_path=args.enrichment,
        env_file=args.env_file,
        k=args.k,
        top_k=args.top_k,
        max_parents=args.max_parents,
        max_images=args.max_images,
        with_answer=args.with_answer,
        agent=getattr(args, "agent", False),
        agent_budget=agent_budget,
        agent_max_questions=getattr(args, "agent_max_questions", 0),
        agent_store_path=getattr(args, "agent_db", None),
        agent_timeout=getattr(args, "agent_timeout", 180.0),
        agent_checkpoint_path=args.report_out if getattr(args, "agent", False) else None,
        agent_resume=getattr(args, "resume", False),
        agent_categories=agent_categories,
    )


def _decide(args: argparse.Namespace, report: dict) -> int:
    """对报告执行门禁并输出结果，返回进程退出码。

    参数：
        args：命令行解析结果（含 thresholds、baseline 等可选参数）。
        report：待裁决的评测报告。
    """
    thresholds = _load_json(args.thresholds)
    baseline = _load_json(args.baseline) if getattr(args, "baseline", None) else None
    result = evaluate_report(
        report,
        thresholds,
        baseline=baseline,
        require_generation=args.require_generation,
        require_agent=getattr(args, "require_agent", False),
        strict=args.strict,
        refusal_markers=args.refusal_marker,
        max_drop=args.max_drop,
        max_image_increase=args.max_image_increase,
    )
    print_gate_result(result)
    if getattr(args, "json_out", None) is not None:
        _write_json(args.json_out, result)
    return 0 if result.get("passed") else 1


def _add_threshold_args(parser: argparse.ArgumentParser) -> None:
    """为 gate/run 子命令添加共享的门禁参数。

    参数：
        parser：目标子命令解析器。
    """
    parser.add_argument(
        "--thresholds",
        type=Path,
        default=DEFAULT_THRESHOLDS,
        help=f"阈值配置 JSON 路径（默认 {DEFAULT_THRESHOLDS}）",
    )
    parser.add_argument("--baseline", type=Path, help="可选基线报告 JSON 路径，用于回退对比")
    parser.add_argument(
        "--max-drop",
        type=float,
        default=0.02,
        help="相对基线的指标最大下降容忍度（默认 0.02）",
    )
    parser.add_argument(
        "--max-image-increase",
        type=float,
        default=0.5,
        help="相对基线的平均送图数最大增长（默认 0.5）",
    )
    parser.add_argument(
        "--require-generation",
        action="store_true",
        help="要求生成层指标（引用合法率/负样本拒答率），缺失即失败",
    )
    parser.add_argument(
        "--require-agent",
        action="store_true",
        help="要求 agent 轨迹指标（路由合法率/结构化拒答率/预算合规率），缺失即失败",
    )
    parser.add_argument(
        "--strict",
        action="store_true",
        help="严格模式：检索层指标缺失也判失败",
    )
    parser.add_argument(
        "--refusal-marker",
        action="append",
        help="追加负样本拒答判定标记，可重复传入",
    )
    parser.add_argument("--json-out", type=Path, help="可选的裁决结果 JSON 输出路径")


def main(argv: list[str] | None = None) -> int:
    """命令行入口：对已有报告执行门禁（gate），或先评测再门禁（run）。

    参数：
        argv：可选参数列表；省略时读取 `sys.argv`。

    返回：
        进程退出码：0 通过，1 未通过，2 配置/输入错误。
    """
    parser = argparse.ArgumentParser(description="Golden Eval 报告门禁")
    subparsers = parser.add_subparsers(dest="command", required=True)

    gate_parser = subparsers.add_parser("gate", help="裁决已有评测报告")
    gate_parser.add_argument("--report", type=Path, required=True, help="评测报告 JSON 路径")
    _add_threshold_args(gate_parser)

    compare_parser = subparsers.add_parser("compare", help="按题目配对比较两份 agent 报告")
    compare_parser.add_argument("--base", type=Path, required=True, help="基线报告 JSON")
    compare_parser.add_argument("--other", type=Path, required=True, help="对照报告 JSON")
    compare_parser.add_argument("--json-out", type=Path, help="可选的对比结果 JSON 输出路径")

    run_parser = subparsers.add_parser("run", help="先执行评测再裁决")
    mode = run_parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--suite", type=Path, help="多论文评测套件 JSON 路径")
    mode.add_argument("--dataset", type=Path, help="单篇 Golden Eval Dataset JSON 路径")
    run_parser.add_argument("--mineru", type=Path, help="MinerU 结果目录（与 --dataset 配合）")
    run_parser.add_argument("--paper-id", help="论文标识，默认使用结果目录名")
    run_parser.add_argument("--index-dir", type=Path, help="索引目录；套件模式下作为索引根目录")
    run_parser.add_argument("--vector", action="store_true", help="启用百炼向量混合检索，可能计费")
    run_parser.add_argument("--enrichment", type=Path, help="对象语义增强缓存 JSON（单篇模式）")
    run_parser.add_argument("--env-file", type=Path, default=Path(".env"), help="模型配置文件路径")
    run_parser.add_argument("--k", type=int, default=12, help="各召回通道候选上限")
    run_parser.add_argument("--top-k", type=int, default=6, help="入选证据上限")
    run_parser.add_argument("--max-parents", type=int, default=2, help="最多展开父块数")
    run_parser.add_argument("--max-images", type=int, default=4, help="单轮最多附带裁图数")
    run_parser.add_argument("--with-answer", action="store_true", help="同时调用回答模型，可能计费")
    run_parser.add_argument("--agent", action="store_true", help="走完整 agent 图评测，可能计费")
    run_parser.add_argument(
        "--agent-max-questions", type=int, default=0, help="每篇分层抽样 N 题（负样本优先，0=全部）"
    )
    run_parser.add_argument("--agent-max-tool-calls", type=int, default=6, help="单轮工具调用预算")
    run_parser.add_argument(
        "--agent-complex-tool-calls", type=int, default=0, help="complexity=complex 时抬高的工具上限（0=不启用）"
    )
    run_parser.add_argument(
        "--agent-complex-steps", type=int, default=0, help="complexity=complex 时抬高的步数上限（0=不启用）"
    )
    run_parser.add_argument(
        "--agent-categories", help="仅评测指定题型，逗号分隔，如 formula,figure"
    )
    run_parser.add_argument("--agent-max-steps", type=int, default=2, help="单轮反思循环上限")
    run_parser.add_argument("--agent-db", type=Path, help="agent 评测 SQLite 路径（默认内存库）")
    run_parser.add_argument("--agent-timeout", type=float, default=180.0, help="单次模型请求超时秒数")
    run_parser.add_argument("--resume", action="store_true", help="从 --report-out 已有报告恢复续跑")
    run_parser.add_argument("--report-out", type=Path, help="可选的逐题报告输出路径")
    _add_threshold_args(run_parser)

    args = parser.parse_args(argv)

    if args.command == "compare":
        try:
            base_report = _load_json(args.base)
            other_report = _load_json(args.other)
        except (OSError, json.JSONDecodeError) as exc:
            print(f"读取评测报告失败：{exc}", file=sys.stderr)
            return 2
        if not isinstance(base_report, dict) or not isinstance(other_report, dict):
            print("评测报告根节点必须是 JSON 对象。", file=sys.stderr)
            return 2
        result = compare_agent_reports(base_report, other_report)
        print_compare_report(result)
        if getattr(args, "json_out", None) is not None:
            _write_json(args.json_out, result)
        return 0

    if args.command == "gate":
        try:
            report = _load_json(args.report)
        except (OSError, json.JSONDecodeError) as exc:
            print(f"读取评测报告失败：{exc}", file=sys.stderr)
            return 2
        if not isinstance(report, dict):
            print("评测报告根节点必须是 JSON 对象。", file=sys.stderr)
            return 2
        return _decide(args, report)

    if args.dataset is not None and args.mineru is None:
        parser.error("使用 --dataset 时必须同时指定 --mineru。")
    if getattr(args, "resume", False) and args.report_out is None:
        parser.error("--resume 需要同时指定 --report-out，以便读取已有断点。")

    try:
        report = _run_eval(args)
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        print(f"评测执行失败：{exc}", file=sys.stderr)
        return 2

    if args.report_out is not None:
        _write_json(args.report_out, report)
        print(f"逐题报告已保存至：{args.report_out}")
    return _decide(args, report)


if __name__ == "__main__":
    sys.exit(main())

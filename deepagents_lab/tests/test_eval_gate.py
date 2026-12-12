"""eval_gate 离线单元测试：阈值门禁、分类门禁、生成层可选门禁与基线回退对比。"""

import json
import tempfile
import unittest
from pathlib import Path

from deepagents_lab.eval_gate import (
    check_report,
    compare_agent_reports,
    compare_with_baseline,
    compute_generation_metrics,
    evaluate_report,
    find_gate,
    main,
)


def _report(**overrides) -> dict:
    """构造一份结构完整的最小评测报告，允许按字段覆盖。

    参数：
        overrides：可覆盖 `summary`（字典深合并）、`results` 及其他顶层字段。
    """
    summary = {
        "total_questions": 10,
        "answerable_count": 8,
        "unanswerable_count": 2,
        "object_question_count": 4,
        "hit_at_k": 0.97,
        "mrr": 0.85,
        "object_hit_at_k": 0.93,
        "direct_object_hit_count": 3,
        "related_object_hit_count": 1,
        "avg_sent_images": 2.5,
        "citation_ok_rate": None,
        "by_category": {
            "text_fact": {
                "count": 3,
                "hit_at_k": 1.0,
                "mrr": 0.8,
                "object_hit_at_k": None,
                "avg_sent_images": 0.0,
            },
            "figure": {
                "count": 4,
                "hit_at_k": 1.0,
                "mrr": 0.9,
                "object_hit_at_k": 1.0,
                "avg_sent_images": 2.0,
            },
        },
    }
    summary.update(overrides.pop("summary", {}))
    report = {
        "dataset_name": "demo_v1",
        "mode": "bm25",
        "summary": summary,
        "results": overrides.pop("results", []),
    }
    report.update(overrides)
    return report


def _thresholds(**gate_overrides) -> dict:
    """构造一份含精确门禁与通配回退门禁的阈值配置。

    参数：
        gate_overrides：覆盖精确匹配门禁的字段。
    """
    gate = {
        "name": "demo",
        "dataset": "demo_v1",
        "mode": "bm25",
        "min": {"hit_at_k": 0.95, "mrr": 0.8},
        "max": {"avg_sent_images": 3.0},
    }
    gate.update(gate_overrides)
    return {
        "thresholds_version": 1,
        "gates": [
            gate,
            {"name": "fallback", "dataset": "*", "mode": "*", "min": {"hit_at_k": 0.5}},
        ],
    }


class EvalGateTest(unittest.TestCase):
    """覆盖门禁裁决的主要分支。"""

    def test_passes_when_metrics_meet_thresholds(self) -> None:
        result = check_report(_report(), _thresholds())
        self.assertTrue(result["passed"])
        self.assertEqual(result["failed"], 0)
        self.assertEqual(result["gate"], "demo")

    def test_fails_when_hit_rate_drops(self) -> None:
        result = check_report(_report(summary={"hit_at_k": 0.9}), _thresholds())
        self.assertFalse(result["passed"])
        failing = [item for item in result["checks"] if item["status"] == "fail"]
        self.assertEqual(len(failing), 1)
        self.assertEqual(failing[0]["metric"], "hit_at_k")

    def test_fails_when_image_budget_exceeded(self) -> None:
        result = check_report(_report(summary={"avg_sent_images": 3.5}), _thresholds())
        self.assertFalse(result["passed"])
        failing = [item for item in result["checks"] if item["status"] == "fail"]
        self.assertEqual(failing[0]["metric"], "avg_sent_images")
        self.assertEqual(failing[0]["op"], "<=")

    def test_category_gate_fails_independently(self) -> None:
        thresholds = _thresholds(by_category_min={"figure": {"mrr": 0.95}})
        result = check_report(_report(), thresholds)
        self.assertFalse(result["passed"])
        failing = [item for item in result["checks"] if item["status"] == "fail"]
        self.assertEqual(len(failing), 1)
        self.assertEqual(failing[0]["scope"], "figure")
        self.assertEqual(failing[0]["metric"], "mrr")

    def test_missing_metric_is_skipped_or_failed_in_strict_mode(self) -> None:
        thresholds = _thresholds(by_category_min={"text_fact": {"object_hit_at_k": 0.9}})
        lenient = check_report(_report(), thresholds)
        self.assertTrue(lenient["passed"])
        self.assertEqual(lenient["skipped"], 1)

        strict = check_report(_report(), thresholds, strict=True)
        self.assertFalse(strict["passed"])

    def test_generation_gate_is_optional_until_required(self) -> None:
        thresholds = _thresholds(generation_min={"citation_ok_rate": 0.95})
        skipped = check_report(_report(), thresholds)
        generation_checks = [
            item for item in skipped["checks"] if item["scope"] == "generation"
        ]
        self.assertEqual(generation_checks[0]["status"], "skipped")
        self.assertTrue(skipped["passed"])

        required = check_report(_report(), thresholds, require_generation=True)
        self.assertFalse(required["passed"])
        self.assertEqual(required["checks"][-1]["status"], "fail")

    def test_agent_gate_is_optional_until_required(self) -> None:
        """验证 agent_min 轨迹门禁：缺报告时 SKIP，显式要求时缺失或未达标即失败。"""
        thresholds = _thresholds(
            agent_min={"route_valid_rate": 0.9, "budget_compliance_rate": 1.0}
        )

        skipped = check_report(_report(), thresholds)
        agent_checks = [item for item in skipped["checks"] if item["scope"] == "agent"]
        self.assertTrue(agent_checks)
        self.assertTrue(all(item["status"] == "skipped" for item in agent_checks))
        self.assertTrue(skipped["passed"])

        missing = check_report(_report(), thresholds, require_agent=True)
        self.assertFalse(missing["passed"])

        passing_report = _report(
            summary={
                "agent": {
                    "route_valid_rate": 0.95,
                    "budget_compliance_rate": 1.0,
                }
            }
        )
        self.assertTrue(check_report(passing_report, thresholds, require_agent=True)["passed"])

        failing_report = _report(
            summary={
                "agent": {
                    "route_valid_rate": 0.5,
                    "budget_compliance_rate": 0.9,
                }
            }
        )
        failed = check_report(failing_report, thresholds, require_agent=True)
        self.assertFalse(failed["passed"])
        self.assertEqual(
            sum(1 for item in failed["checks"] if item["status"] == "fail"), 2
        )

    def test_compute_generation_metrics_from_answers(self) -> None:
        report = _report(
            results=[
                {"answer": "答案甲 [E1]", "citations": {"ok": True}, "answerable": True},
                {"answer": "答案乙 [E9]", "citations": {"ok": False}, "answerable": True},
                {"answer": "未在当前论文中检索到相关证据。", "answerable": False},
            ]
        )
        metrics = compute_generation_metrics(report)
        self.assertEqual(metrics["citation_ok_rate"], 0.5)
        self.assertEqual(metrics["refusal_rate"], 1.0)

    def test_generation_metrics_empty_without_answers(self) -> None:
        self.assertEqual(compute_generation_metrics(_report()), {})

    def test_find_gate_prefers_exact_match(self) -> None:
        gate = find_gate(_thresholds(), _report())
        self.assertEqual(gate["name"], "demo")

    def test_find_gate_falls_back_to_wildcard(self) -> None:
        report = _report(dataset_name="unknown_v9", mode="hybrid")
        gate = find_gate(_thresholds(), report)
        self.assertEqual(gate["name"], "fallback")

    def test_compare_agent_reports_pairs_by_question(self) -> None:
        """验证 agent 报告按 paper_id/id 配对，并正确计算迁移与均值差。"""

        def _record(
            qid: str,
            *,
            stop: str,
            steps: int,
            tools: int,
            tokens: int,
            answer: str,
            images: int = 0,
            kinds: list[str] | None = None,
            traces: list[dict] | None = None,
        ) -> dict:
            return {
                "paper_id": "p1",
                "id": qid,
                "answer": answer,
                "sent_image_count": images,
                "expected_object_kinds": kinds or [],
                "agent": {
                    "stop_reason": stop,
                    "step_count": steps,
                    "tool_calls_ok": tools,
                    "tool_traces": traces or [],
                    "usage": {"total_tokens": tokens, "duration_ms": tokens * 10},
                },
            }

        base = {
            "dataset_name": "demo",
            "mode": "bm25+agent",
            "params": {"agent_max_questions": 2},
            "results": [
                _record(
                    "q1",
                    stop="budget_reached",
                    steps=2,
                    tools=4,
                    tokens=100,
                    answer="abc",
                    kinds=["figure"],
                    traces=[{"tool_name": "search_paper", "ok": True}],
                ),
                _record("q2", stop="sufficient", steps=1, tools=1, tokens=50, answer="abcd"),
            ],
        }
        other = {
            "dataset_name": "demo",
            "mode": "bm25+agent",
            "params": {"agent_max_questions": 2, "agent_max_steps": 3},
            "results": [
                _record(
                    "q1",
                    stop="sufficient",
                    steps=3,
                    tools=5,
                    tokens=160,
                    answer="abcde",
                    images=1,
                    kinds=["figure"],
                    traces=[{"tool_name": "inspect_visual", "ok": True}],
                ),
                _record("q2", stop="sufficient", steps=1, tools=1, tokens=50, answer="abcd"),
                _record("q3", stop="sufficient", steps=1, tools=1, tokens=10, answer="x"),
            ],
        }

        result = compare_agent_reports(base, other)
        self.assertEqual(result["paired_count"], 2)
        self.assertEqual(result["base_only"], [])
        self.assertEqual(result["other_only"], ["p1/q3"])
        self.assertEqual(
            result["stop_reason_transitions"],
            {"budget_reached->sufficient": 1, "sufficient->sufficient": 1},
        )
        self.assertEqual(result["deltas"]["answer_chars"]["delta"], 1.0)
        self.assertEqual(result["deltas"]["tool_calls_ok"]["delta"], 0.5)
        self.assertEqual(result["visual_inspection_rate"]["base"], 0.0)
        self.assertEqual(result["visual_inspection_rate"]["other"], 1.0)
        self.assertEqual(result["total_tokens"], {"base": 150, "other": 210})

    def test_baseline_regression_detected(self) -> None:
        baseline = _report(summary={"mrr": 0.9})
        current = _report(summary={"mrr": 0.8})
        result = compare_with_baseline(current, baseline, max_drop=0.02)
        self.assertFalse(result["passed"])
        failing = [item for item in result["checks"] if item["status"] == "fail"]
        self.assertTrue(any(item["metric"] == "mrr" for item in failing))

    def test_baseline_within_tolerance_passes(self) -> None:
        baseline = _report(summary={"mrr": 0.9})
        current = _report(summary={"mrr": 0.89})
        result = compare_with_baseline(current, baseline, max_drop=0.02)
        self.assertTrue(result["passed"])

    def test_baseline_image_cost_increase_detected(self) -> None:
        baseline = _report(summary={"avg_sent_images": 2.0})
        current = _report(summary={"avg_sent_images": 3.0})
        result = compare_with_baseline(
            current, baseline, max_image_increase=0.5
        )
        self.assertFalse(result["passed"])
        failing = [item for item in result["checks"] if item["status"] == "fail"]
        self.assertEqual(failing[0]["metric"], "avg_sent_images")

    def test_baseline_incompatible_is_skipped(self) -> None:
        baseline = _report(dataset_name="other_v1")
        result = compare_with_baseline(_report(), baseline)
        self.assertTrue(result["passed"])
        self.assertEqual(result["checks"][0]["status"], "skipped")

    def test_evaluate_report_combines_threshold_and_baseline(self) -> None:
        thresholds = _thresholds()
        baseline = _report(summary={"mrr": 0.95})
        current = _report(summary={"mrr": 0.8})
        result = evaluate_report(current, thresholds, baseline=baseline)
        self.assertFalse(result["passed"])
        self.assertFalse(result["baseline"]["passed"])

    def test_cli_exit_codes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            thresholds_path = root / "thresholds.json"
            thresholds_path.write_text(
                json.dumps(_thresholds(), ensure_ascii=False), encoding="utf-8"
            )

            passing = root / "pass.json"
            passing.write_text(
                json.dumps(_report(), ensure_ascii=False), encoding="utf-8"
            )
            self.assertEqual(
                main(
                    [
                        "gate",
                        "--report",
                        str(passing),
                        "--thresholds",
                        str(thresholds_path),
                    ]
                ),
                0,
            )

            failing = root / "fail.json"
            failing.write_text(
                json.dumps(_report(summary={"hit_at_k": 0.1}), ensure_ascii=False),
                encoding="utf-8",
            )
            self.assertEqual(
                main(
                    [
                        "gate",
                        "--report",
                        str(failing),
                        "--thresholds",
                        str(thresholds_path),
                    ]
                ),
                1,
            )


if __name__ == "__main__":
    unittest.main()

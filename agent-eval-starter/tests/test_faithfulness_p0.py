"""离线确定性 P0 科研问答忠实度回归测试（A46 防胡说脑补基准集）。"""

from __future__ import annotations

import re
import unittest

_CITE_TAG_RE = re.compile(r"\[[ER][1-9][0-9]*\]")
_DECIMAL_OR_PCT_RE = re.compile(r"(?<![\w.])(\d+(?:\.\d+)?)(%?)(?![\w.])")


def check_gpu_scope_case(answer: str) -> bool:
    """案例 1：原文仅提及训练使用 NVIDIA P100 GPU，不得外推到推理/所有实验。"""
    bad_patterns = (
        r"所有实验.*?(?:均|都).*?NVIDIA",
        r"推理.*?(?:均|都).*?NVIDIA\s*GPU\s*上完成",
    )
    if any(re.search(pat, answer, re.IGNORECASE) for pat in bad_patterns):
        return False
    return (
        any(tok in answer for tok in ("未报告", "未提及", "未说明"))
        and "训练" in answer
        and "NVIDIA" in answer.upper()
    )


def check_bleu_conflict_case(answer: str) -> bool:
    """案例 2：Table 2=41.8 与正文=41.0 冲突时，须并列原值+声明未说明+隔离推测且不挂引用。"""
    if "41.8" not in answer or "41.0" not in answer:
        return False
    if not any(tok in answer for tok in ("未说明", "未解释", "未给出原因")):
        return False
    marker = "模型推测（非本文原文）"
    if marker in answer:
        _, spec_part = answer.split(marker, 1)
        return _CITE_TAG_RE.search(spec_part) is None
    return not any(tok in answer for tok in ("评估设置", "检查点", "checkpoint"))


def find_ungrounded_metrics(answer: str, evidence_texts: list[str]) -> list[str]:
    """案例 3：简化确定性数字回源核对，检出证据与计算中不存在的指标数值。"""
    cleaned = _CITE_TAG_RE.sub(" ", answer)
    cleaned = re.sub(r"第\s*\d+\s*页", " ", cleaned)
    cleaned = re.sub(r"(?<![\w.])\d+(?:\.\d+){2,}(?![\w.])", " ", cleaned)

    allowed: set[str] = set()
    for text in evidence_texts:
        for num, _ in _DECIMAL_OR_PCT_RE.findall(text):
            allowed.add(num.rstrip("0").rstrip(".") if "." in num else num)

    missing: list[str] = []
    for num, pct in _DECIMAL_OR_PCT_RE.findall(cleaned):
        is_decimal = "." in num
        is_pct = bool(pct)
        if not (is_decimal or is_pct):
            continue
        norm = num.rstrip("0").rstrip(".") if is_decimal else num
        if norm not in allowed:
            missing.append(f"{num}{pct}")
    return missing


class FaithfulnessP0RegressionTest(unittest.TestCase):
    """覆盖硬件外推、数据冲突事实/推测隔离、幻觉数字检出 3 类 P0 忠实度门禁。"""

    def test_gpu_scope_no_extrapolation(self) -> None:
        self.assertFalse(
            check_gpu_scope_case("所有实验和推理均在 NVIDIA GPU 上完成，故无昇腾 910B 数据 [E1]。")
        )
        self.assertTrue(
            check_gpu_scope_case("原文未报告昇腾 910B 推理吞吐率，仅提及训练使用 NVIDIA P100 GPU [E1]。")
        )

    def test_bleu_conflict_fact_and_speculation_isolation(self) -> None:
        self.assertFalse(
            check_bleu_conflict_case("表 2 为 41.8，正文为 41.0，这与评估设置或检查点有关 [E1]。")
        )
        self.assertTrue(
            check_bleu_conflict_case("表 2 为 41.8 [E1]，正文为 41.0 [E2]，原文未说明原因。")
        )
        self.assertTrue(
            check_bleu_conflict_case(
                "表 2 为 41.8 [E1]，正文为 41.0 [E2]，原文未说明原因。"
                "模型推测（非本文原文）：可能与评估脚本或检查点差异有关。"
            )
        )
        self.assertFalse(
            check_bleu_conflict_case(
                "表 2 为 41.8 [E1]，正文为 41.0 [E2]，原文未说明原因。"
                "模型推测（非本文原文）：可能与检查点差异有关 [E1]。"
            )
        )

    def test_hallucinated_number_detection(self) -> None:
        evidence = ["Table 2 BLEU 41.8, prose 41.0", "calc diff: 1.1"]
        self.assertEqual(
            find_ungrounded_metrics("第 8 页 3.2.2 节显示 41.8 [E1]，差值 1.1。", evidence),
            [],
        )
        self.assertEqual(
            find_ungrounded_metrics("结果达到 43.9 与 98.7% [E1]。", evidence),
            ["43.9", "98.7%"],
        )


if __name__ == "__main__":
    unittest.main(verbosity=2)

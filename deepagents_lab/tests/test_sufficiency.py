import json
import unittest
from dataclasses import asdict

from deepagents_lab.question_plan import QuestionPlan, QuestionTask
from deepagents_lab.sufficiency import parse_sufficiency_results


class PendingVisualReadChecks(unittest.TestCase):
    def parse(self, *, status="partial", pending=None, gaps=None):
        raw = {
            "task_id": "t1",
            "status": status,
            "reason": "离线测试",
            "covered_points": ["正文支持的文字定义"],
            "gaps": ["尚需核对目标图像"] if gaps is None else gaps,
            "used_evidence_ids": ["offline-span"],
            "pending_visual_reads": [] if pending is None else pending,
        }
        return self.parse_raw(raw)

    def parse_raw(self, raw):
        return parse_sufficiency_results(
            content=json.dumps({"initial_assessments": [raw]}),
            question_plan=QuestionPlan(tasks=[
                QuestionTask("t1", "离线测试问题", ["paper"]),
            ]),
            context={
                "paper_id": "offline-paper",
                "evidence": [{
                    "paper_id": "offline-paper",
                    "id": "offline-span",
                }],
            },
        )

    def target(self):
        return {
            "kind": "formula",
            "pdf_page": None,
            "number": None,
            "question": "核对目标公式的准确形式",
        }

    def test_unknown_location_is_preserved(self):
        target = self.target()
        result = self.parse(pending=[target])[0]
        self.assertEqual(
            asdict(result)["pending_visual_reads"],
            [target],
        )

    def test_pending_visual_blocks_sufficient(self):
        # gaps 为空，确保拒绝原因来自视觉需求检查。
        with self.assertRaisesRegex(ValueError, "视觉需求"):
            self.parse(
                status="sufficient",
                pending=[self.target()],
                gaps=[],
            )

    def test_text_only_can_be_sufficient(self):
        result = self.parse(
            status="sufficient",
            pending=[],
            gaps=[],
        )[0]
        self.assertEqual(result.status, "sufficient")

    def test_visual_list_must_be_explicit(self):
        raw = asdict(self.parse()[0])
        del raw["pending_visual_reads"]
        with self.assertRaisesRegex(ValueError, "显式提供列表"):
            self.parse_raw(raw)

    def test_invalid_target_is_rejected(self):
        invalid_fields = [
            ("kind", "page"),
            ("pdf_page", True),
            ("pdf_page", 0),
            ("pdf_page", "2"),
            ("number", 2),
            ("number", ""),
            ("question", " "),
        ]
        for field, value in invalid_fields:
            with self.subTest(field=field, value=value):
                target = self.target()
                target[field] = value
                with self.assertRaises(ValueError):
                    self.parse(pending=[target])

    def test_nullable_fields_cannot_be_omitted(self):
        for field in ("pdf_page", "number"):
            with self.subTest(field=field):
                target = self.target()
                del target[field]
                with self.assertRaises(ValueError):
                    self.parse(pending=[target])


if __name__ == "__main__":
    unittest.main()
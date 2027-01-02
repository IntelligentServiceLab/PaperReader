"""离线验证多模态问答消息组装、顺藤摸瓜送图与引用校验。"""

import json
import unittest
from pathlib import Path
from tests._tmp import TempDir as TemporaryDirectory

from deepagents_lab.answer_context import build_answer_context
from deepagents_lab.answer_schema import AnswerContext
from deepagents_lab.mineru import MinerUDocument
from deepagents_lab.parent_chlid import build_parent_child
from deepagents_lab.rag_answer import answer_question, build_multimodal_messages, verify_citations
from deepagents_lab.visual_search import VisualIndex


class RagAnswerTests(unittest.TestCase):
    """不调用远端模型，验证完整多模态证据组装与引用校验边界。"""

    def setUp(self) -> None:
        """构建包含正文、有裁图对象和无裁图表格的本地 MinerU 样本。"""
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name)
        (self.path / "images").mkdir()
        # 最小合法 JPEG 字节（可通过 detect_image_mime 文件头魔数校验）。
        (self.path / "images" / "fig1.jpg").write_bytes(
            b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9"
        )
        blocks = [
            {"type": "title", "content": {"title_content": [{"type": "text", "content": "1 架构设计"}], "level": 1}},
            {"type": "paragraph", "content": {"paragraph_content": [
                {"type": "text", "content": "平台由感知层、边缘计算层和主站层构成，如图 1 所示。"},
            ]}},
            {"type": "image", "content": {
                "image_source": {"path": "images/fig1.jpg"},
                "image_caption": [{"type": "text", "content": "图 1 平台分层架构"}],
                "image_footnote": [],
            }, "bbox": [10, 20, 100, 200]},
            {"type": "table", "content": {
                "image_source": None,
                "table_caption": [{"type": "text", "content": "表 1 性能指标"}],
                "table_footnote": [],
                "html": "<table><tr><td>延迟</td><td>12ms</td></tr></table>",
            }},
        ]
        (self.path / "sample_content_list_v2.json").write_text(json.dumps([blocks]), encoding="utf-8")
        self.document = MinerUDocument(self.path)

    def test_empty_context_skips_model_call(self) -> None:
        """未检索到任何证据时直接返回缺口提示，不触发模型调用。"""
        called = False

        def fail_if_called(messages: list[dict]) -> str:
            """messages 是待发送消息；空证据场景不应调用此函数。"""
            nonlocal called
            called = True
            return "不应被调用"

        result = answer_question("不存在的内容", AnswerContext(), fail_if_called)
        self.assertFalse(called)
        self.assertFalse(result.used_model)
        self.assertTrue(result.citations.ok)

    def test_verify_citations_flags_invalid_ids(self) -> None:
        """合法引用按顺序去重保留，捏造编号会被标为非法并判校验失败。"""
        check = verify_citations("根据 [E1] 和 [R1] 以及 [E1]，并参考 [E9] 与 [R5]。", ["E1", "E2", "R1"])
        self.assertEqual(check.valid, ["E1", "R1"])
        self.assertEqual(check.invalid, ["E9", "R5"])
        self.assertFalse(check.ok)

    def test_end_to_end_multimodal_answer_and_fallback(self) -> None:
        """命中正文后顺藤摸瓜送出关联图裁图，无裁图表格自动回退原始 HTML。"""
        parents, children = build_parent_child(self.document, "paper")
        index = VisualIndex("paper", self.document, text_children=children, parents=parents)
        hits = index.search("平台分层 感知层", k=5)
        context = build_answer_context(
            hits, parents, expand_parent=True, visual_index=index,
            image_kinds=("figure", "table", "formula"), max_parents=2, max_images=4,
        )

        captured_messages: list[dict] = []

        def fake_caller(messages: list[dict]) -> str:
            """保存发给模型的消息并返回带合法引用的回答。

            参数：
                messages：组装好的系统与多模态用户消息列表。
            """
            captured_messages.extend(messages)
            return "平台分为感知层、边缘计算层和主站层 [E1]，具体分层结构见图 1 [R1]。"

        messages, allowed_ids, sent_images = build_multimodal_messages("平台是如何分层的？", context)
        self.assertIn("E1", allowed_ids)
        self.assertEqual(len(sent_images), 1)
        self.assertEqual(Path(sent_images[0].path).name, "fig1.jpg")
        # 用户消息里包含 base64 图片以及无裁图表格的 HTML 回退文本。
        user_content = messages[1]["content"]
        self.assertTrue(any(part.get("type") == "image_url" for part in user_content))
        self.assertIn("12ms", user_content[0]["text"])

        result = answer_question("平台是如何分层的？", context, fake_caller)
        self.assertTrue(result.used_model)
        self.assertTrue(captured_messages)
        self.assertTrue(result.citations.ok)
        self.assertIn("E1", result.citations.valid)


if __name__ == "__main__":
    unittest.main()

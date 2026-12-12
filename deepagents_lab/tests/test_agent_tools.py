"""离线验证选区空间锚定、引用回指坐标生成与受控工具集 PaperToolchain。"""

import json
from pathlib import Path
import unittest

from deepagents_lab.agent import (
    COORD_SPACE,
    PaperToolchain,
    Region,
    RunBudget,
    build_citation_targets,
    evaluate_safe_expression,
    resolve_selection,
)
from deepagents_lab.answer_context import build_answer_context
from deepagents_lab.mineru import MinerUDocument
from deepagents_lab.parent_chlid import build_parent_child
from deepagents_lab.visual_search import VisualIndex
from tests._tmp import TempDir


def _create_sample_mineru_dir(root: Path) -> MinerUDocument:
    """在临时目录中构造包含正文、插图、表格与公式的离线 MinerU v2 文档。

    参数：
        root：临时目录根路径，将在其下写入 `sample_content_list_v2.json` 与 `images/` 占位图。
    """
    images_dir = root / "images"
    images_dir.mkdir(parents=True, exist_ok=True)
    # 写入极简占位图片字节（不依赖真实图像解码，仅验证路径解析与预算控制）。
    for name in ("fig1.jpg", "table1.jpg", "eq1.jpg"):
        (images_dir / name).write_bytes(b"\xff\xd8\xff\xd9")

    pages = [
        # 第 1 页：章节标题 + 正文段落 + 插图 + 公式
        [
            {
                "type": "title",
                "bbox": [100, 40, 600, 90],
                "content": {"level": 1, "title_content": [{"type": "text", "content": "1 Method"}]},
            },
            {
                "type": "paragraph",
                "bbox": [100, 110, 900, 260],
                "content": {
                    "paragraph_content": [
                        {
                            "type": "text",
                            "content": "Our dual-stream fusion network aligns visual tokens with textual queries as shown in Fig. 1.",
                        }
                    ]
                },
            },
            {
                "type": "image",
                "bbox": [120, 280, 880, 560],
                "content": {
                    "image_source": {"path": "images/fig1.jpg"},
                    "image_caption": [{"type": "text", "content": "Fig. 1 Architecture of the dual-stream fusion network."}],
                    "image_footnote": [],
                },
            },
            {
                "type": "equation_interline",
                "bbox": [200, 600, 800, 700],
                "content": {
                    "math_content": r"L = \alpha L_{cls} + \beta L_{align}",
                    "image_source": {"path": "images/eq1.jpg"},
                },
            },
        ],
        # 第 2 页：实验结果正文 + 表格（故意与第 1 页部分坐标重叠，验证同页隔离）
        [
            {
                "type": "title",
                "bbox": [100, 40, 600, 90],
                "content": {"level": 1, "title_content": [{"type": "text", "content": "2 Experiments"}]},
            },
            {
                "type": "paragraph",
                "bbox": [100, 110, 900, 260],
                "content": {
                    "paragraph_content": [
                        {
                            "type": "text",
                            "content": "Table 1 reports accuracy on the benchmark: baseline achieves 88.1% and our model reaches 92.4%.",
                        }
                    ]
                },
            },
            {
                "type": "table",
                "bbox": [120, 280, 880, 560],
                "content": {
                    "image_source": {"path": "images/table1.jpg"},
                    "table_caption": [{"type": "text", "content": "Table 1 Main accuracy comparison."}],
                    "table_footnote": [],
                    "html": "<table><tr><th>Model</th><th>Acc</th></tr><tr><td>Ours</td><td>92.4</td></tr></table>",
                },
            },
        ],
    ]
    (root / "sample_content_list_v2.json").write_text(
        json.dumps(pages, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    return MinerUDocument(root)


class AgentToolsTests(unittest.TestCase):
    """覆盖空间选区锚定、引用回指坐标、渐进式读图预算与 AST 安全计算器。"""

    def test_resolve_selection_matches_same_page_text_and_objects(self) -> None:
        """验证同页选区正确命中正文、插图与公式，且不误命中其他页的同坐标块。"""
        with TempDir(prefix="agent-spatial-") as tmp_dir:
            doc = _create_sample_mineru_dir(Path(tmp_dir))
            # 框选第 1 页覆盖正文下半部分、插图与公式顶部区域。
            region = Region(pdf_page=1, bbox=(150, 200, 850, 650))
            anchor = resolve_selection(
                doc,
                region,
                selected_text="dual-stream fusion network",
                paper_id="demo-paper",
            )

            self.assertEqual(anchor.region, region)
            self.assertEqual(len(anchor.matched_texts), 1)
            self.assertIn("dual-stream fusion", anchor.matched_texts[0].text)
            self.assertEqual(anchor.matched_texts[0].coord_space, COORD_SPACE)

            # 应命中第 1 页的 figure 和 formula，且不混入第 2 页的 table。
            obj_kinds = [obj.kind for obj in anchor.matched_objects]
            self.assertEqual(obj_kinds, ["figure", "formula"])
            self.assertEqual(anchor.matched_objects[0].object_id, "demo-paper:figure:p1-b2")
            self.assertTrue(Path(anchor.matched_objects[0].image_path).is_file())
            self.assertEqual(anchor.matched_objects[1].object_id, "demo-paper:formula:p1-b3")
            self.assertIn(r"\alpha", anchor.matched_objects[1].latex)
            self.assertEqual(anchor.anchor_block_ids, ["p1-b1", "p1-b2", "p1-b3"])

            # 无交集区域返回空锚点列表。
            empty_anchor = resolve_selection(doc, Region(pdf_page=1, bbox=(0, 900, 50, 980)))
            self.assertEqual(empty_anchor.anchor_block_ids, [])
            self.assertEqual(empty_anchor.matched_texts, [])
            self.assertEqual(empty_anchor.matched_objects, [])

    def test_build_citation_targets_for_evidence_and_related_objects(self) -> None:
        """验证 build_citation_targets 正确生成 E* 与 R* 的 0–1000 高亮坐标与裁图路径。"""
        with TempDir(prefix="agent-citations-") as tmp_dir:
            doc = _create_sample_mineru_dir(Path(tmp_dir))
            parents, children = build_parent_child(doc, "demo-paper")
            index = VisualIndex("demo-paper", doc, text_children=children, parents=parents)

            hits = index.search("dual-stream fusion network", k=5)
            context = build_answer_context(
                hits,
                parents,
                expand_parent=True,
                visual_index=index,
                image_kinds=("figure", "table", "formula"),
                top_k=3,
                max_parents=2,
                max_images=4,
            )

            all_targets = build_citation_targets(context)
            self.assertIn("E1", all_targets)
            self.assertTrue(all_targets["E1"]["highlights"])
            first_hl = all_targets["E1"]["highlights"][0]
            self.assertEqual(first_hl["coord_space"], COORD_SPACE)
            self.assertEqual(len(first_hl["bbox"]), 4)

            # 同父块顺藤摸瓜出的关联对象应映射为 R1...
            r_keys = [k for k in all_targets if k.startswith("R")]
            self.assertTrue(r_keys)
            r1 = all_targets[r_keys[0]]
            self.assertIn(r1["kind"], ("figure", "table", "formula"))
            self.assertTrue(r1["highlights"])
            self.assertIsNotNone(r1["image_path"])

            # 传入白名单时仅返回被实际引用的编号。
            filtered = build_citation_targets(context, citation_ids=["E1"])
            self.assertEqual(list(filtered.keys()), ["E1"])

    def test_search_paper_does_not_load_images_by_default(self) -> None:
        """验证 search_paper 默认不加载任何裁图，实现渐进式按需读图。"""
        with TempDir(prefix="agent-search-") as tmp_dir:
            doc = _create_sample_mineru_dir(Path(tmp_dir))
            parents, children = build_parent_child(doc, "demo-paper")
            index = VisualIndex("demo-paper", doc, text_children=children, parents=parents)
            toolchain = PaperToolchain(doc, index, parents, budget=RunBudget(max_images=2))

            result = toolchain.search_paper("dual-stream fusion architecture", k=6, top_k=4)
            self.assertTrue(result.ok)
            self.assertEqual(result.sent_images, [])
            self.assertEqual(toolchain.images_used, 0)
            self.assertTrue(result.context.evidence)
            # 确认证据与关联对象均未加载 image 路径。
            for item in result.context.evidence:
                self.assertIsNone(item.image)
            for parent in result.context.parent_contexts:
                for obj in parent.related_objects:
                    self.assertIsNone(obj.image)
            # 但 available_objects 清单提供了可供按需看图的 object_id。
            self.assertTrue(result.available_objects)

    def test_inspect_visual_budget_cap_and_deduplication(self) -> None:
        """验证 inspect_visual 严格受 max_images 预算限制，且重复查看自动去重不扣额度。"""
        with TempDir(prefix="agent-visual-") as tmp_dir:
            doc = _create_sample_mineru_dir(Path(tmp_dir))
            parents, children = build_parent_child(doc, "demo-paper")
            index = VisualIndex("demo-paper", doc, text_children=children, parents=parents)
            toolchain = PaperToolchain(doc, index, parents, budget=RunBudget(max_images=2, max_tool_calls=6))

            fig_id = "demo-paper:figure:p1-b2"
            eq_id = "demo-paper:formula:p1-b3"
            tab_id = "demo-paper:table:p2-b6"

            # 首次加载 2 张图，用尽全部 2 张预算；第 3 张应被超预算跳过。
            res1 = toolchain.inspect_visual([fig_id, eq_id, tab_id])
            self.assertTrue(res1.ok)
            self.assertEqual(len(res1.inspected), 2)
            self.assertEqual(res1.skipped_budget, [tab_id])
            self.assertEqual(toolchain.images_used, 2)
            self.assertEqual(toolchain.remaining_images, 0)

            # 再次请求已看过的 fig_id，应直接复用而不超预算、不增加 images_used。
            res2 = toolchain.inspect_visual([fig_id, tab_id])
            self.assertTrue(res2.ok)
            self.assertEqual(res2.reused_ids, [fig_id])
            self.assertEqual(res2.skipped_budget, [tab_id])
            self.assertTrue(res2.inspected[0].reused)
            self.assertEqual(toolchain.images_used, 2)

            # 单独验证有预算时缺失 ID 不消耗读图额度。
            fresh = PaperToolchain(doc, index, parents, budget=RunBudget(max_images=2))
            res3 = fresh.inspect_visual(["demo-paper:figure:not-exist", fig_id])
            self.assertEqual(res3.missing_ids, ["demo-paper:figure:not-exist"])
            self.assertEqual(fresh.images_used, 1)

    def test_read_parent_context_and_tool_call_budget(self) -> None:
        """验证 read_parent_context 展开父块正文与挂载对象，并受 max_tool_calls 约束。"""
        with TempDir(prefix="agent-parent-") as tmp_dir:
            doc = _create_sample_mineru_dir(Path(tmp_dir))
            parents, children = build_parent_child(doc, "demo-paper")
            index = VisualIndex("demo-paper", doc, text_children=children, parents=parents)
            toolchain = PaperToolchain(doc, index, parents, budget=RunBudget(max_tool_calls=2))

            res = toolchain.read_parent_context(["demo-paper:parent:1", "demo-paper:parent:999"])
            self.assertTrue(res.ok)
            self.assertEqual(len(res.parents), 1)
            self.assertEqual(res.missing_ids, ["demo-paper:parent:999"])
            self.assertIn("dual-stream fusion", res.parents[0].text)
            self.assertIn("demo-paper:figure:p1-b2", res.parents[0].object_child_ids)

            # 第 2 次工具调用成功，第 3 次超出 max_tool_calls=2 被硬拦截。
            calc_ok = toolchain.safe_calculate("1 + 2")
            self.assertTrue(calc_ok.ok)
            calc_blocked = toolchain.safe_calculate("3 + 4")
            self.assertFalse(calc_blocked.ok)
            self.assertIn("预算上限", calc_blocked.error)
            self.assertEqual(len(toolchain.traces), 3)
            self.assertFalse(toolchain.traces[-1].ok)

    def test_safe_calculate_valid_and_malicious_expressions(self) -> None:
        """验证 AST 白名单计算器的精确算术能力与恶意表达式拦截。"""
        self.assertAlmostEqual(evaluate_safe_expression("(92.4 - 88.1) / 88.1 * 100"), 4.8808172531, places=6)
        self.assertEqual(evaluate_safe_expression("round(sqrt(16) + log10(1000) + abs(-5) + max(1, 3) - min(2, 4), 2)"), 13.0)
        self.assertEqual(evaluate_safe_expression("-2 ** 3 + 17 % 5 + 7 // 2"), -3.0)

        malicious_cases = [
            "__import__('os').system('echo hi')",
            "(1).__class__.__mro__",
            "[x for x in range(5)]",
            "lambda x: x + 1",
            "eval('1+1')",
            "open('pyproject.toml')",
            "2 ** 10000",
            "1 / 0",
            "sqrt(-4)",
            "round(1.23, ndigits=1)",
            "True + 1",
            "x + 1",
        ]
        for expr in malicious_cases:
            with self.assertRaises((ValueError, ZeroDivisionError, OverflowError), msg=f"应拦截表达式：{expr}"):
                evaluate_safe_expression(expr)


if __name__ == "__main__":
    unittest.main()

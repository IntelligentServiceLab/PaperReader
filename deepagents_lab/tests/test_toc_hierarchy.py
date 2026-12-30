"""A34 无编号论文 2-Pass 文档级目录层级归一化单元测试。"""

from __future__ import annotations

import json
from pathlib import Path
import tempfile
import unittest

from deepagents_lab.web.routers.papers import extract_toc, infer_toc_level


class _FakeDoc:
    """轻量 MinerUDocument 测试替身，仅暴露 `blocks`、`source(idx)` 与可选 `directory`。"""

    def __init__(
        self,
        items: list[dict],
        directory: Path | None = None,
    ) -> None:
        self.blocks = items
        self.directory = directory

    def source(self, idx: int) -> dict:
        block = self.blocks[idx]
        page_idx = int(block.get("page_idx", 0))
        return {
            "pdf_page": page_idx + 1,
            "source_block_id": f"p{page_idx + 1}-b{idx}",
            "bbox": block.get("bbox"),
        }


def _heading(
    text: str,
    text_level: int,
    *,
    page_idx: int = 0,
    bbox: list[int] | None = None,
) -> dict:
    return {
        "type": "text",
        "text": text,
        "text_level": text_level,
        "page_idx": page_idx,
        "bbox": bbox,
    }


class TestTocHierarchy(unittest.TestCase):
    """覆盖无编号顶会论文、平级字高聚类、标准编号/附录、跳级平滑与兼容签名 5 组场景。"""

    def test_unnumbered_conference_paper_normalizes_custom_chapters(self) -> None:
        """无编号 AAAI/ICLR 论文：主标题 raw=1、一级章含自定义名 raw=2、子节 raw=3。"""
        doc = _FakeDoc(
            [
                _heading("Hindsight: Memory for Agents", 1, page_idx=0, bbox=[80, 60, 920, 110]),
                _heading("Abstract", 2, page_idx=0, bbox=[80, 180, 220, 200]),
                _heading("Introduction", 2, page_idx=0, bbox=[80, 320, 260, 340]),
                _heading("Related Work", 2, page_idx=1, bbox=[80, 100, 280, 120]),
                _heading("Methods", 2, page_idx=2, bbox=[80, 100, 220, 120]),
                _heading("The Hindsight Framework", 2, page_idx=2, bbox=[80, 220, 440, 240]),
                _heading("Dataset", 3, page_idx=3, bbox=[80, 150, 200, 166]),
                _heading("Ablation", 3, page_idx=4, bbox=[80, 250, 210, 266]),
                _heading("Experiments", 2, page_idx=4, bbox=[80, 100, 270, 120]),
                _heading("Conclusion", 2, page_idx=6, bbox=[80, 100, 250, 120]),
                _heading("References", 2, page_idx=7, bbox=[80, 100, 250, 120]),
            ]
        )

        toc = extract_toc(doc)  # type: ignore[arg-type]
        by_title = {item["title"]: item for item in toc}

        # 保留全部契约字段（保护 A2 目录与译文双向联动）
        for item in toc:
            self.assertEqual(
                set(item.keys()),
                {"title", "level", "pdf_page", "source_block_id", "bbox"},
            )

        for top_title in (
            "Hindsight: Memory for Agents",
            "Abstract",
            "Introduction",
            "Related Work",
            "Methods",
            "The Hindsight Framework",
            "Experiments",
            "Conclusion",
            "References",
        ):
            self.assertEqual(by_title[top_title]["level"], 1, msg=top_title)

        self.assertEqual(by_title["Dataset"]["level"], 2)
        self.assertEqual(by_title["Ablation"]["level"], 2)

    def test_flat_unnumbered_paper_clusters_by_layout_line_height(self) -> None:
        """全平级 raw=1 无编号论文：优先按 layout.json lines 中位高度拆分子节。"""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            layout = {
                "pdf_info": [
                    {
                        "page_size": [1000, 1000],
                        "para_blocks": [
                            {
                                "type": "title",
                                "bbox": [100, 50, 800, 120],
                                "lines": [
                                    {"bbox": [100, 50, 800, 82]},
                                    {"bbox": [100, 88, 600, 120]},
                                ],
                            },
                            {
                                "type": "title",
                                "bbox": [80, 200, 260, 220],
                                "lines": [{"bbox": [80, 200, 260, 220]}],
                            },
                            {
                                "type": "title",
                                "bbox": [80, 400, 220, 420],
                                "lines": [{"bbox": [80, 400, 220, 420]}],
                            },
                            {
                                "type": "title",
                                "bbox": [80, 500, 380, 515],
                                "lines": [{"bbox": [80, 500, 380, 515]}],
                            },
                            {
                                "type": "title",
                                "bbox": [80, 700, 260, 720],
                                "lines": [{"bbox": [80, 700, 260, 720]}],
                            },
                        ],
                    }
                ]
            }
            (root / "layout.json").write_text(json.dumps(layout), encoding="utf-8")

            doc = _FakeDoc(
                [
                    _heading("A Great Paper Title", 1, page_idx=0, bbox=[100, 50, 800, 120]),
                    _heading("Introduction", 1, page_idx=0, bbox=[80, 200, 260, 220]),
                    _heading("Methods", 1, page_idx=0, bbox=[80, 400, 220, 420]),
                    _heading("Implementation Details", 1, page_idx=0, bbox=[80, 500, 380, 515]),
                    _heading("Conclusion", 1, page_idx=0, bbox=[80, 700, 260, 720]),
                ],
                directory=root,
            )

            toc = extract_toc(doc)  # type: ignore[arg-type]
            levels = {item["title"]: item["level"] for item in toc}

            self.assertEqual(levels["A Great Paper Title"], 1)
            self.assertEqual(levels["Introduction"], 1)
            self.assertEqual(levels["Methods"], 1)
            self.assertEqual(levels["Implementation Details"], 2)
            self.assertEqual(levels["Conclusion"], 1)

    def test_flat_unnumbered_paper_bbox_fallback(self) -> None:
        """无 layout.json 时，回退单行 bbox 高度（20 vs 15，比值 1.33 >= 1.12）自动拆分子节。"""
        doc = _FakeDoc(
            [
                _heading("Introduction", 1, page_idx=0, bbox=[80, 100, 260, 120]),
                _heading("Methods", 1, page_idx=0, bbox=[80, 220, 240, 240]),
                _heading("Implementation Details", 1, page_idx=0, bbox=[80, 300, 360, 315]),
                _heading("Conclusion", 1, page_idx=0, bbox=[80, 500, 250, 520]),
            ]
        )
        toc = extract_toc(doc)  # type: ignore[arg-type]
        levels = {item["title"]: item["level"] for item in toc}
        self.assertEqual(levels["Introduction"], 1)
        self.assertEqual(levels["Methods"], 1)
        self.assertEqual(levels["Implementation Details"], 2)
        self.assertEqual(levels["Conclusion"], 1)

    def test_standard_numbered_and_appendix_paper(self) -> None:
        """标准数字编号与字母附录（含多级 A.1 / A.1.2）层级准确无回归。"""
        doc = _FakeDoc(
            [
                _heading("1 Introduction", 1, page_idx=0),
                _heading("1.1 Background", 1, page_idx=0),
                _heading("2 Methods", 2, page_idx=1),
                _heading("2.1.1 Loss", 1, page_idx=2),
                _heading("Appendix A", 2, page_idx=5),
                _heading("A. Proofs", 2, page_idx=5),
                _heading("A.1 Proof", 1, page_idx=5),
                _heading("A.1.2 Details", 1, page_idx=6),
                _heading("A Study of Something", 2, page_idx=6),
            ]
        )
        toc = extract_toc(doc)  # type: ignore[arg-type]
        levels = {item["title"]: item["level"] for item in toc}

        self.assertEqual(levels["1 Introduction"], 1)
        self.assertEqual(levels["1.1 Background"], 2)
        self.assertEqual(levels["2 Methods"], 1)
        self.assertEqual(levels["2.1.1 Loss"], 3)
        self.assertEqual(levels["Appendix A"], 1)
        self.assertEqual(levels["A. Proofs"], 1)
        self.assertEqual(levels["A.1 Proof"], 2)
        self.assertEqual(levels["A.1.2 Details"], 3)
        # 排除无点号单字母冠词误判为附录章
        self.assertEqual(levels["A Study of Something"], 2)

    def test_monotonic_depth_guard_smooths_jump(self) -> None:
        """level=1 后直接接无编号 raw=4 标题时，平滑收口为 level=2。"""
        doc = _FakeDoc(
            [
                _heading("Introduction", 1, page_idx=0),
                _heading("Hidden Deep Subtopic", 4, page_idx=0),
            ]
        )
        toc = extract_toc(doc)  # type: ignore[arg-type]
        self.assertEqual(toc[0]["level"], 1)
        self.assertEqual(toc[1]["level"], 2)

    def test_infer_toc_level_backward_compatible(self) -> None:
        """保留 infer_toc_level(title, raw_level) 直接调用签名与既有行为。"""
        self.assertEqual(infer_toc_level("1 Introduction", 2), 1)
        self.assertEqual(infer_toc_level("1.2 Related Work", 1), 2)
        self.assertEqual(infer_toc_level("2.3.4 Details", 1), 3)
        self.assertEqual(infer_toc_level("Methods", 2), 1)
        self.assertEqual(infer_toc_level("相关工作", 2), 1)
        self.assertEqual(infer_toc_level("Appendix B", 2), 1)
        self.assertEqual(infer_toc_level("B.2 Hyperparameters", 1), 2)
        self.assertEqual(infer_toc_level("Custom Section", 3), 3)


if __name__ == "__main__":
    unittest.main()

"""验证表增强的同页分组、来源校验和原表保真。"""

import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

import pymupdf

from deepagents_lab.table_enhance import build_enhanced_table_catalog, collect_table_groups
from deepagents_lab.table_lookup import build_table_catalog, lookup_table, normalize_table_number


def block(page, index, kind, text="", *, y=40, height=20, **kwargs):
    """创建带坐标的合成块。

    参数：
        page：从 0 起的页码；index：本页布局编号；kind：DocMind 块类型。
        text：块原文；y、height：左上角纵坐标和像素高度。
        kwargs：附加的原始布局字段。
    """
    return {"pageNum": page, "index": index, "type": kind, "text": text,
            "uniqueId": f"p{page}-b{index}", "pos": [{"x": 40, "y": y}, {"x": 270, "y": y + height}],
            **kwargs}


class TableEnhanceTests(unittest.TestCase):
    """使用小型 PDF 测真实合裁，并在识别边界注入预定回包。"""

    def test_mislabeled_captions_and_page_boundary(self):
        """错标表题连进表体；正文、真实图题和翻页不能被当作续表。"""
        data = {"layouts": [
            block(0, 1, "figure_name", "Fig. 2 Real figure"),
            block(0, 2, "figure_name", "TABLE V"),
            block(0, 3, "figure_name", "PERFORMANCE COMPARISON"),
            block(0, 4, "table"),
            block(0, 5, "text", "See Table V."),
            block(0, 6, "table_name", "Table 6"),
            block(1, 1, "table"),
        ]}
        self.assertEqual([[b["uniqueId"] for b in group] for group in collect_table_groups(data)],
                         [["p0-b2", "p0-b3", "p0-b4"], ["p1-b1"]])

    def test_original_cells_fallback(self):
        """没有 Markdown 时，召回文本从 cells 按原行列读取。"""
        cell = {"ysc": 1, "xsc": 3, "layouts": [{"text": "1.12\n"}]}
        result = {"Data": {"layouts": [block(0, 1, "table", cells=[cell])]}}
        record, = build_table_catalog(result)
        self.assertEqual(record["cells"], [cell])
        self.assertEqual(record["search_text"], "1.12")

    def test_table_number_formats(self):
        """规范化全角、阿拉伯和罗马表号，拒绝正文引用。"""
        self.assertEqual(normalize_table_number("表 ０５"), "5")
        self.assertEqual(normalize_table_number("TABLE Ⅴ"), "5")
        self.assertIsNone(normalize_table_number("正文见表 5"))
        self.assertIsNone(normalize_table_number("TABLE VX"))

    def test_catalog_render_and_lookup(self):
        """真实渲染合裁图；模型只配对，不得覆盖原始表数据。"""
        markdown = "| 工况 | 响应滞后时间/s |\n| --- | --- |\n| 上扰 | 1.12 |\n"
        cells = [{"ysc": 1, "xsc": 1, "layouts": [{"text": "1.12\n"}]}]
        data = {"page_images": [{"page_id": 0, "width": 300, "height": 400}], "layouts": [
            block(0, 1, "table_name", "表 1 响应结果"),
            block(0, 2, "table_name", "Table 1 Response", y=60),
            block(0, 3, "table", y=80, height=90, markdownContent=markdown, cells=cells),
        ]}
        calls = []
        payload = {"tables": [{"table_id": "B3", "caption_ids": ["B1", "B2"],
                               "table_number": "1", "markdown": "错误的数值 9.99"}], "uncertainties": []}

        def identify(image, prompt):
            """模拟结构化回包；image 是合裁 PNG，prompt 是带候选角色的指令。"""
            calls.append((image, prompt))
            self.assertTrue(image.is_file())
            self.assertIn("B3: 表体候选", prompt)
            return payload

        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            source = folder / "source.pdf"
            with pymupdf.open() as document:
                page = document.new_page(width=300, height=400)
                page.insert_text((40, 75), "Table 1 Response")
                page.insert_text((45, 125), "1.12")
                document.save(source)
            catalog = build_enhanced_table_catalog(data, source, folder / "enhanced", identify)
            self.assertEqual(len(calls), 1)
            hit = lookup_table(catalog, "TABLE I")
            self.assertEqual(hit["status"], "found")
            record = hit["record"]
            self.assertEqual((record["pdf_page"], record["table_index"], record["caption_indices"]), (1, 3, [1, 2]))
            self.assertEqual(record["markdown"], markdown)
            self.assertEqual(record["cells"], cells)
            self.assertNotIn("9.99", record["search_text"])
            self.assertTrue((catalog.parent / record["group_crop_path"]).is_file())
            self.assertEqual(lookup_table(catalog, "表 9")["status"], "not_found")

            # 错误编号不得用于精确查号。漏报时仍保留表格且不自动绑题注。
            payload["tables"][0]["table_number"] = "99"
            mismatch = build_enhanced_table_catalog(data, source, folder / "mismatch", identify)
            self.assertIsNone(json.loads(mismatch.read_text(encoding="utf-8"))[0]["table_number"])
            payload["tables"] = []
            unresolved = build_enhanced_table_catalog(data, source, folder / "unresolved", identify)
            self.assertEqual(json.loads(unresolved.read_text(encoding="utf-8"))[0]["caption_status"], "unresolved")

            # 把表体当成题注时，保留诊断回包，但不发布错误目录。
            payload["tables"] = [{"table_id": "B3", "caption_ids": ["B3"], "table_number": "1"}]
            with self.assertRaisesRegex(ValueError, "题注块不存在、类型不符或重复归属"):
                build_enhanced_table_catalog(data, source, folder / "invalid", identify)
            self.assertFalse((folder / "invalid" / "table_catalog.json").exists())


if __name__ == "__main__":
    unittest.main()

"""离线校验 DocMind 视觉布局收集和比例裁剪。"""

import json
import unittest
from types import SimpleNamespace
from unittest.mock import Mock

import pymupdf
from alibabacloud_docmind_api20220711 import models

from deepagents_lab.docmind_crop_preview import select_region
from deepagents_lab.run_docmind_parse import poll_and_collect


class DocMindVisualLayoutTests(unittest.TestCase):
    """用 SDK 响应样本验证数据流，不读取凭证或调用 API。"""

    def setUp(self):
        """准备一页带坐标的布局和模拟客户端。"""
        # blocks 包括错标类型的块；选择区域时只看页码和块编号。
        self.blocks = [
            {"pageNum": 0, "index": 3, "uniqueId": "a", "type": "text",
             "pos": [{"x": 100, "y": 100}, {"x": 300, "y": 250}]},
            {"pageNum": 0, "index": 4, "uniqueId": "b", "type": "figure_name",
             "pos": [{"x": 150, "y": 250}, {"x": 250, "y": 300}]},
        ]
        self.client = Mock()
        status = models.QueryDocParserStatusResponseBodyData().from_map({
            "Status": "Success", "NumberOfSuccessfulParsing": 2,
            "OutputFormatResult": [{"OutputType": "pageImage", "Pages": [{
                "PageIdCurDoc": 0, "ImageWidth": 400, "ImageHeight": 500,
                "ImageUrl": "不应复制到本地页图元数据",
            }]}],
        })
        self.client.query_doc_parser_status.return_value.body.data = status
        self.client.get_doc_parser_result.side_effect = [
            SimpleNamespace(body=SimpleNamespace(data=json.dumps({"layouts": [self.blocks[0]]}))),
            SimpleNamespace(body=SimpleNamespace(data={"layouts": [self.blocks[1]]})),
        ]

    def test_collect_and_select_with_ratio_and_limit(self):
        """验证原始块、分页、来源和裁剪边界。"""
        data = poll_and_collect(self.client, "example", visual_layout=True)["Data"]
        self.assertEqual(data["layouts"], self.blocks)
        self.assertEqual(data["page_images"], [{"page_id": 0, "width": 400, "height": 500}])
        calls = self.client.get_doc_parser_result.call_args_list
        self.assertEqual([call.args[0].layout_num for call in calls], [0, 1])
        chosen, page, core, padded = select_region(data, 1, [3, 4])
        self.assertEqual([b["source_block_id"] for b in chosen], ["a", "b"])
        self.assertEqual(tuple(page), (0, 0, 400, 500))
        self.assertEqual(tuple(core), (100, 100, 300, 300))
        self.assertEqual(tuple(padded), (90, 90, 310, 310))
        limit = pymupdf.Rect(95, 95, 305, 320)
        self.assertEqual(tuple(select_region(data, 1, [3, 4], limit)[-1]), (95, 95, 305, 310))
        with self.assertRaises(ValueError):
            select_region(data, 1, [3, 4], pymupdf.Rect(120, 95, 305, 320))
        with self.assertRaises(ValueError):
            select_region(data, 2, [3])

    def test_default_preserves_json_contract(self):
        """不开视觉布局时，不改变原缓存字段。"""
        data = poll_and_collect(self.client, "example")["Data"]
        self.assertEqual(data, {"Id": "example", "layouts": self.blocks})

    def test_visual_requires_page_images(self):
        """缺少页图宽高的旧任务不能当成视觉缓存。"""
        self.client.query_doc_parser_status.return_value.body.data.output_format_result = None
        with self.assertRaisesRegex(RuntimeError, "缺少页图尺寸或布局坐标"):
            poll_and_collect(self.client, "example", visual_layout=True)


if __name__ == "__main__":
    unittest.main()

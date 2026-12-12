"""用本地图表目录验证混合召回、精确来源回查和按需附件。"""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from langchain_core.documents import Document
from langchain_core.embeddings import Embeddings
from langchain_core.stores import InMemoryStore

from deepagents_lab.answer_context import build_answer_context
from deepagents_lab.figure_lookup import lookup_figure
from deepagents_lab.parent_chlid import build_parent_child
from deepagents_lab.table_lookup import lookup_table
from deepagents_lab.visual_search import VisualIndex

# ROOT 是项目目录；样本产物缺失时只跳过真实目录测试。
ROOT = Path(__file__).resolve().parents[1]
FIGURES = ROOT / "output/pdf/figure-enhanced-live-20261120-223034/figure_catalog.json"
TABLES = ROOT / "output/pdf/table-live-audit-42739894/table_catalog.json"


class TopicEmbeddings(Embeddings):
    """按测试主题生成不同方向的向量，不连接外部服务。"""

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        """texts 为待索引文字；复用查询向量逻辑，顺序与输入一致。"""
        return [self.embed_query(text) for text in texts]

    def embed_query(self, text: str) -> list[float]:
        """text 为图表或查询文字；两个坐标分别表示平台和负载主题。"""
        return [float("平台" in text), float("轻载" in text)]


class VisualSearchTests(unittest.TestCase):
    """检查图表支路，不读配置、不联网。"""

    def setUp(self) -> None:
        """创建隔离目录，模拟图、表同号及一张缺少单图的图。"""
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.figures = self.folder / "figure_catalog.json"
        self.tables = self.folder / "table_catalog.json"
        # rows 是图目录样本；同号的另一幅图必须仍有独立对象 ID。
        rows = [
            {"figure_number": "1", "pdf_page": 3, "caption_text": "应用平台架构",
             "visible_description": "平台分两层，通过通信系统连接",
             "figure_blocks": [{"source_block_id": "f1", "pdf_page": 3},
                               {"source_block_id": "f2", "pdf_page": 4}],
             "caption_blocks": [{"source_block_id": "c1", "pdf_page": 4}],
             "image_path": "figure.png", "group_crop_path": "group.png"},
            {"figure_number": "1", "pdf_page": 5, "caption_text": "另一张图",
             "image_source_block_ids": ["f3"], "image_path": "../outside.png",
             "group_crop_path": "group.png"},
        ]
        self.figures.write_text(json.dumps(rows, ensure_ascii=False), encoding="utf-8")
        self.tables.write_text(json.dumps([
            {"table_number": "1", "pdf_page": 7, "source_block_id": "t1",
             "caption_text": "快速频率响应评估", "caption_source_block_ids": ["c2"],
             "search_text": "轻载 上扰 响应滞后时间", "markdown": "|轻载|上扰|1.12 s|",
             "cells": [{"xsc": 2, "ysc": 1}], "group_crop_path": "group.png"},
        ], ensure_ascii=False), encoding="utf-8")
        # 图片回查只解析已保存路径，不解码图像；用空文件代表已有附件。
        for name in ("figure.png", "group.png"):
            (self.folder / name).touch()
        self.index = VisualIndex("sample", TopicEmbeddings(), figure_catalog=self.figures,
                                 table_catalog=self.tables)

    def test_hits_return_original_evidence_and_optional_image(self) -> None:
        """同号对象不串，跨页来源不丢，表格默认取原数据而非图片。"""
        hits = self.index.search("应用平台怎么分层？")
        doc, _, ranks = hits[0]
        self.assertEqual(doc.metadata["child_id"], "sample:figure:f1,f2")
        self.assertEqual(ranks, {"bm25": 1, "vector": 1})
        self.assertEqual(len({hit[0].metadata["child_id"] for hit in hits}), 3)
        item = self.index.resolve(doc.metadata["child_id"], include_image=True)
        self.assertEqual(item["pdf_pages"], [3, 4])
        self.assertEqual(item["image"], {"kind": "local_pdf_render", "path": str(self.folder / "figure.png")})
        self.assertEqual(lookup_figure(self.figures, "图 1")["status"], "ambiguous")

        doc, _, ranks = self.index.search("轻载、上扰时的响应滞后时间是多少？")[0]
        self.assertEqual(doc.metadata["child_id"], "sample:table:t1")
        self.assertEqual(ranks, {"bm25": 1, "vector": 1})
        item = self.index.resolve(doc.metadata["child_id"])
        original = lookup_table(self.tables, "表 1")["record"]
        self.assertEqual((item["markdown"], item["cells"]), (original["markdown"], original["cells"]))
        self.assertNotIn("image", item)
        self.assertEqual(self.index.resolve(doc.metadata["child_id"], include_image=True)["image"]["kind"],
                         "group_crop")

    def test_visual_context_does_not_reuse_parent_store_or_load_extra_images(self) -> None:
        """正文与图表共用证据上限；只对选中的指定类型检查附件。"""
        child = Document(page_content="正文", metadata={"child_id": "c", "parent_id": "p", "section": "章节",
                                                        "pdf_pages": [2], "sources": []})
        parents = InMemoryStore()
        parents.mset([("p", Document(page_content="父块"))])
        hits = self.index.search("应用平台")
        with patch("deepagents_lab.visual_search.resolve_catalog_image", wraps=self._image_resolver()) as resolver:
            result = build_answer_context(
                [(child, 0.1, {}), *hits, *hits], parents, expand_parent=True,
                visual_index=self.index, image_kinds=("figure",), top_k=4,
            )
        self.assertEqual(resolver.call_count, 2)
        self.assertEqual([row["citation_id"] for row in result["evidence"]], ["E1", "E2", "E3", "E4"])
        figures = [row for row in result["evidence"] if row["kind"] == "figure"]
        self.assertEqual([row["image"]["kind"] for row in figures], ["local_pdf_render", "group_crop"])
        self.assertEqual(result["parent_contexts"], [{"parent_id": "p", "text": "父块", "object_child_ids": []}])
        self.assertEqual(build_answer_context([], None), {"evidence": [], "parent_contexts": []})

    @staticmethod
    def _image_resolver():
        """返回真实回查函数，便于确认调用次数同时保留原行为。"""
        from deepagents_lab.figure_lookup import resolve_catalog_image
        return resolve_catalog_image

    def test_unconfirmed_caption_stays_candidate_and_missing_image_is_safe(self) -> None:
        """规则候选只用于召回；路径缺失或逃逸时仍可返回来源。"""
        self.figures.write_text(json.dumps([
            {"source_block_id": "f", "pdf_page": 3, "caption_status": "adjacent_candidate",
             "caption_candidates": [{"source_block_id": "c", "text": "图 2 应用平台"}],
             "image_path": "../outside.png", "group_crop_path": "missing.png"},
        ], ensure_ascii=False), encoding="utf-8")
        index = VisualIndex("sample", TopicEmbeddings(), figure_catalog=self.figures)
        doc, _, _ = index.search("应用平台")[0]
        self.assertIn("题注候选（未确认）", doc.page_content)
        item = index.resolve(doc.metadata["child_id"], include_image=True)
        self.assertIsNone(item["number"])
        self.assertIsNone(item["caption_text"])
        self.assertIsNone(item["image"])
        self.assertEqual(item["sources"][1]["role"], "caption_candidate")
        self.assertEqual(lookup_figure(self.figures, "图 2")["status"], "not_found")

    def test_empty_index_does_not_embed_query(self) -> None:
        """没有图表召回文档时不产生向量请求。"""
        embeddings = Mock(spec=Embeddings)
        index = VisualIndex("sample", embeddings)
        self.assertEqual(index.search("查询"), [])
        embeddings.embed_documents.assert_not_called()
        embeddings.embed_query.assert_not_called()

    @unittest.skipUnless(FIGURES.is_file() and TABLES.is_file(), "缺少本地已生成图表目录")
    def test_existing_2022_catalogs(self) -> None:
        """用真实目录和测试向量跑通图 2、表 1 的检索到回查。"""
        index = VisualIndex("2022_power_construction", TopicEmbeddings(), figure_catalog=FIGURES,
                            table_catalog=TABLES)
        hits = index.search("应用平台是怎么分层的？")
        context = build_answer_context(hits[:1], None, visual_index=index, image_kinds=("figure",))
        figure = context["evidence"][0]
        self.assertEqual((figure["kind"], figure["number"], figure["pdf_pages"]), ("figure", "2", [3]))
        self.assertEqual(figure["image"]["kind"], "local_pdf_render")
        hits = index.search("轻载、上扰时的响应滞后时间是多少？")
        table = build_answer_context(hits[:1], None, visual_index=index)["evidence"][0]
        self.assertEqual((table["kind"], table["number"], table["pdf_pages"]), ("table", "1", [7]))
        self.assertIn("1.12", table["markdown"])
        self.assertNotIn("image", table)

    def test_unified_index_attaches_only_objects_inside_parent_bounds(self) -> None:
        """同一向量批包含四类记录；图和公式可补父块，边界外的表不强绑。"""
        # layouts 用零基页码和页内序号构造两个不相邻的正文父块。
        blocks = [
            (0, "heading", "title", "## 平台"), (1, "p1", "text", "前置正文"),
            (2, "f1", "figure", ""), (3, "f2", "figure", ""),
            (4, "eq", "formula", "$$a = b$$"), (5, "p2", "text", "后置正文"),
            (6, "t1", "table", ""), (7, "next", "title", "## 下一节"),
            (8, "p3", "text", "另一节正文"),
        ]
        layouts = [{"pageNum": 2, "index": index, "uniqueId": block_id, "type": kind,
                    "markdownContent": text} for index, block_id, kind, text in blocks]
        # 让图的两个本体块在起止正文之间跨页；题注位置不用于决定归属。
        layouts[3]["pageNum"] = 3
        layouts[4]["pageNum"] = 4
        layouts[5]["pageNum"] = 4
        for block in layouts[6:]:
            block["pageNum"] = 6
        data = {"Status": "Success", "Completed": True, "Data": {"layouts": layouts}}
        parents, children = build_parent_child(data, "sample")
        embeddings = TopicEmbeddings()
        with patch.object(embeddings, "embed_documents", wraps=embeddings.embed_documents) as embed:
            index = VisualIndex("sample", embeddings, text_children=children, docmind_result=data,
                                parents=parents, figure_catalog=self.figures, table_catalog=self.tables)
        embed.assert_called_once()
        self.assertEqual(len(embed.call_args.args[0]), len(children) + 4)
        hits = index.search("应用平台", k=10)
        self.assertEqual({doc.metadata["kind"] for doc, _, _ in hits}, {"text", "figure", "table", "formula"})
        context = build_answer_context(hits, parents, expand_parent=True, visual_index=index, top_k=10)
        rows = {row["child_id"]: row for row in context["evidence"]}
        figure = rows["sample:figure:f1,f2"]
        formula = rows["sample:formula:eq"]
        self.assertTrue(figure["parent_id"])
        self.assertEqual(figure["parent_id"], formula["parent_id"])
        self.assertEqual(formula["latex"], "$$a = b$$")
        self.assertIsNone(rows["sample:table:t1"]["parent_id"])
        self.assertEqual(set(context["parent_contexts"][0]["object_child_ids"]),
                         {figure["child_id"], formula["child_id"]})
        self.assertNotIn(formula["latex"], context["parent_contexts"][0]["text"])

    def test_text_only_index_without_object_catalog(self) -> None:
        """没有图表目录时，正文索引仍然能够查询。"""
        child = Document(page_content="应用平台", metadata={"child_id": "sample:text:1"})
        index = VisualIndex("sample", TopicEmbeddings(), text_children=[child])
        hit, _, _ = index.search("应用平台")[0]
        self.assertEqual(hit.metadata["kind"], "text")
        self.assertNotIn("kind", child.metadata)

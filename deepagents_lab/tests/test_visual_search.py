"""离线验证 MinerU 的对象来源、原生附件与统一检索。"""

import json
import unittest
from pathlib import Path
from tests._tmp import TempDir as TemporaryDirectory
from zipfile import ZipFile

from langchain_core.embeddings import Embeddings

from deepagents_lab.answer_context import build_answer_context
from deepagents_lab.mineru import MinerUDocument, unpack_result
from deepagents_lab.object_extract import iter_objects
from deepagents_lab.parent_chlid import build_parent_child
from deepagents_lab.visual_search import VisualIndex


class FakeEmbeddings(Embeddings):
    """测试里使用固定向量，不调用远程服务。"""

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        """texts 是用于构建向量索引的字符串列表。"""
        return [[1.0, 0.0] for _ in texts]

    def embed_query(self, text: str) -> list[float]:
        """text 是本轮查询字符串。"""
        return [1.0, 0.0]


class MinerUObjectsTests(unittest.TestCase):
    """用 ZIP 样式的本地 fixture 覆盖并保留常见缺失情况。"""

    def setUp(self) -> None:
        """创建一页包含带题注图表、无题注表格和公式的样本。"""
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name)
        (self.path / "images").mkdir()
        for name in ("figure.jpg", "table.jpg", "equation.jpg"):
            (self.path / "images" / name).write_bytes(b"fixture")
        blocks = [
            {"type": "paragraph", "content": {"paragraph_content": [{"type": "text", "content": "intro to attention"}]}},
            {"type": "image", "content": {
                "image_source": {"path": "images/figure.jpg"},
                "image_caption": [{"type": "text", "content": "Fig. 2. attention"}],
                "image_footnote": [],
            }, "bbox": [10, 20, 50, 60]},
            {"type": "equation_interline", "content": {
                "math_content": r"$$ loss x^2 \tag{3} $$",
                "math_type": "latex",
                "image_source": {"path": "images/equation.jpg"},
            }, "bbox": [100, 200, 300, 400]},
            {"type": "paragraph", "content": {"paragraph_content": [{"type": "text", "content": "TABLE 1"}]}},
            {"type": "table", "content": {
                "image_source": {"path": "images/table.jpg"},
                "table_caption": [],
                "table_footnote": [],
                "html": "<table><tr><td>Dataset A</td></tr></table>",
            }},
            {"type": "table", "content": {
                "image_source": None,
                "table_caption": [{"type": "text", "content": "TABLE IV"}, {"type": "text", "content": "Results"}],
                "table_footnote": [],
                "html": "<table><tr><td>Dataset B</td></tr></table>",
            }},
            {"type": "paragraph", "content": {"paragraph_content": [{"type": "text", "content": "attention conclusion"}]}},
        ]
        (self.path / "test_content_list_v2.json").write_text(json.dumps([blocks]), encoding="utf-8")
        self.document = MinerUDocument(self.path)

    def test_direct_crop_and_caption_metadata(self) -> None:
        """图表直接使用原生附件和同条题注，不猜邻项。"""
        fig, = iter_objects(self.document, ("figure",))
        self.assertEqual(fig["bbox"], [10, 20, 50, 60])
        self.assertEqual(fig["caption_text"], "Fig. 2. attention")
        self.assertEqual(fig["caption_status"], "provided")
        self.assertEqual(Path(fig["image_path"]).name, "figure.jpg")

        tables = list(iter_objects(self.document, ("table",)))
        self.assertEqual([r["caption_status"] for r in tables], ["missing", "provided"])
        self.assertIn("<td>Dataset B</td>", tables[1]["html"])
        self.assertIn("Dataset B", tables[1]["search_text"])

    def test_equation_asset_and_parent_in_answer_context(self) -> None:
        """公式按同页坐标定位附件，并和正文共享父块上下文。"""
        parents, children = build_parent_child(self.document, "paper")
        index = VisualIndex("paper", self.document, text_children=children, parents=parents)
        hits = index.search("loss", k=5)
        result = build_answer_context(hits, parents, expand_parent=True, visual_index=index,
                                      image_kinds=("formula",))
        selected = result.evidence[0]
        self.assertEqual(selected.kind, "formula")
        self.assertIn(r"\tag{3}", selected.latex)
        self.assertEqual(Path(selected.image.path).name, "equation.jpg")
        self.assertIn(selected.child_id, result.parent_contexts[0].object_child_ids)
        self.assertIsNone(index.resolve(selected.child_id).image)

    def test_hybrid_keeps_both_channels(self) -> None:
        """配置向量实现时保留两路召回，不访问在线服务。"""
        index = VisualIndex("paper", self.document, FakeEmbeddings())
        self.assertTrue(any(set(ranks) == {"bm25", "vector"} for _, _, ranks in index.search("attention")))

    def test_enrichment_window_resume_and_retrieval(self) -> None:
        """离线验证前后文窗口、断点续跑与增强摘要提升无题注表格召回。"""
        from deepagents_lab.object_enrich import enrich_objects

        cache_path = self.path / "enrichment.json"
        seen: list[tuple[str, bool, list[str]]] = []

        def fake_summarizer(record: dict, image_path: Path | None, context: dict) -> str:
            """记录输入窗口并返回合成摘要。

            参数：
                record：待增强的对象记录。
                image_path：官方裁图路径，缺失时为 None。
                context：包含 section、before、after 的窗口字典。
            """
            seen.append((record["source_block_id"], image_path is not None, context["before"]))
            if record["kind"] == "table" and record["caption_status"] == "missing":
                return "表 1（TABLE 1）展示了数据集 A 的核心性能对比结果。"
            return f"{record['kind']} 语义摘要"

        # 第一次只跑 2 条，验证 --limit 与落盘。
        enrich_objects(self.document, cache_path, fake_summarizer, limit=2)
        self.assertEqual(len(seen), 2)
        # 第二次续跑剩余对象，已缓存的前 2 条不应重复调用。
        summaries = enrich_objects(self.document, cache_path, fake_summarizer)
        self.assertEqual(len(seen), 4)
        # 无题注的 TABLE 1 应把前一块文本 "TABLE 1" 收进 before 窗口，并传入官方表裁图。
        table1_call = next(item for item in seen if item[0] == "p1-b4")
        self.assertIn("TABLE 1", table1_call[2])
        self.assertTrue(table1_call[1])

        index = VisualIndex("paper", self.document, enriched_summaries=summaries)
        hits = index.search("表 1 数据集性能对比", k=3)
        self.assertEqual(hits[0][0].metadata["kind"], "table")
        self.assertEqual(
            Path(index.resolve(hits[0][0].metadata["child_id"], include_image=True).image.path).name,
            "table.jpg",
        )

    def test_enrichment_concurrent_workers_progress_and_partial_cache(self) -> None:
        """离线验证 enrich_objects 并发执行、逐对象进度回调单调递增与部分缓存续跑计数。"""
        import threading
        import time
        from deepagents_lab.object_enrich import enrich_objects, load_enrichment_cache
        from deepagents_lab.object_extract import iter_objects

        total_expected = len(list(iter_objects(self.document)))
        self.assertGreaterEqual(total_expected, 4)

        cache_path = self.path / "enrichment_concurrent.json"
        call_lock = threading.Lock()
        called_ids: list[str] = []
        progress_events: list[tuple[int, int]] = []

        def slow_fake_summarizer(record: dict, image_path: Path | None, context: dict) -> str:
            """模拟短暂延迟的 VLM 摘要调用并记录已处理对象 ID。

            参数：
                record：待增强的对象记录。
                image_path：官方裁图路径，缺失时为 None。
                context：包含 section、before、after 的窗口字典。
            """
            time.sleep(0.01)
            with call_lock:
                called_ids.append(record["source_block_id"])
            return f"{record['kind']} 并发摘要 {record['source_block_id']}"

        # 1) 全量并发执行（max_workers=4）并验证单调递增进度回调
        summaries = enrich_objects(
            self.document,
            cache_path,
            slow_fake_summarizer,
            max_workers=4,
            on_progress=lambda d, t: progress_events.append((d, t)),
        )
        self.assertEqual(len(summaries), total_expected)
        self.assertEqual(len(called_ids), total_expected)
        self.assertEqual(progress_events[0], (0, total_expected))
        self.assertEqual(progress_events[-1], (total_expected, total_expected))
        self.assertEqual(
            [d for d, _ in progress_events],
            list(range(0, total_expected + 1)),
        )
        self.assertEqual(len(load_enrichment_cache(cache_path)), total_expected)

        # 2) 部分缓存续跑：先预置 2 条缓存，再并发跑剩余对象，验证初始 done=2 且不重复调用已缓存项
        partial_cache = self.path / "enrichment_partial.json"
        called_ids.clear()
        enrich_objects(self.document, partial_cache, slow_fake_summarizer, limit=2, max_workers=1)
        self.assertEqual(len(called_ids), 2)

        partial_events: list[tuple[int, int]] = []
        called_ids.clear()
        resumed = enrich_objects(
            self.document,
            partial_cache,
            slow_fake_summarizer,
            max_workers=4,
            on_progress=lambda d, t: partial_events.append((d, t)),
        )
        self.assertEqual(len(resumed), total_expected)
        self.assertEqual(len(called_ids), total_expected - 2)
        self.assertEqual(partial_events[0], (2, total_expected))
        self.assertEqual(partial_events[-1], (total_expected, total_expected))
        self.assertEqual(
            [d for d, _ in partial_events],
            list(range(2, total_expected + 1)),
        )

    def test_orphan_object_attaches_to_same_section_parent(self) -> None:
        """章节标题后、正文前的孤儿图应退化归属到同章节最近父块。"""
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "images").mkdir()
            (root / "images" / "lead.jpg").write_bytes(b"fixture")
            blocks = [
                {"type": "title", "content": {"title_content": [{"type": "text", "content": "2 System"}], "level": 1}},
                {"type": "image", "content": {
                    "image_source": {"path": "images/lead.jpg"},
                    "image_caption": [{"type": "text", "content": "Fig. 1"}],
                    "image_footnote": [],
                }, "bbox": [0, 0, 10, 10]},
                {"type": "paragraph", "content": {"paragraph_content": [{"type": "text", "content": "System architecture overview."}]}},
                {"type": "list", "content": {
                    "list_type": "text_list",
                    "list_items": [{"item_type": "text", "item_content": [
                        {"type": "text", "content": "Key point with"},
                        {"type": "equation_inline", "content": "x + y"},
                    ]}],
                }},
                {"type": "list", "content": {
                    "list_type": "reference_list",
                    "list_items": [{"item_type": "text", "item_content": [{"type": "text", "content": "[1] Ref noise."}]}],
                }},
            ]
            (root / "sample_content_list_v2.json").write_text(json.dumps([blocks]), encoding="utf-8")
            doc = MinerUDocument(root)
            parents, children = build_parent_child(doc, "paper")
            # 正文列表应进入正文子块并保留行内公式，参考文献列表应被过滤。
            merged_text = "\n".join(c.page_content for c in children)
            self.assertIn("$x + y$", merged_text)
            self.assertNotIn("Ref noise", merged_text)
            index = VisualIndex("paper", doc, text_children=children, parents=parents)
            hits = index.search("architecture", k=3)
            ctx = build_answer_context(
                hits, parents, expand_parent=True, visual_index=index, image_kinds=("figure",)
            )
            related = ctx.parent_contexts[0].related_objects
            self.assertEqual(len(related), 1)
            self.assertEqual(related[0].kind, "figure")
            self.assertEqual(Path(related[0].image.path).name, "lead.jpg")

    def test_parent_expansion_related_objects_and_image_cap(self) -> None:
        """命中正文父块时顺藤摸瓜带出关联对象裁图，并遵守 max_images 上限。"""
        parents, children = build_parent_child(self.document, "paper")
        index = VisualIndex("paper", self.document, text_children=children, parents=parents)
        hits = index.search("intro to attention", k=5)
        ctx = build_answer_context(
            hits, parents, expand_parent=True, visual_index=index,
            image_kinds=("figure", "table", "formula"), max_images=2,
        )
        attached_in_evidence = sum(1 for item in ctx.evidence if item.image)
        attached_in_related = sum(
            1 for parent in ctx.parent_contexts
            for obj in parent.related_objects if obj.image
        )
        self.assertGreater(len(ctx.parent_contexts[0].related_objects), 0)
        self.assertLessEqual(attached_in_evidence + attached_in_related, 2)

    def test_index_save_and_load_reuses_vectors(self) -> None:
        """持久化后的索引重新加载时不重复调用 embed_documents。"""
        calls = {"docs": 0, "query": 0}

        class CountingEmbeddings(Embeddings):
            """统计文档与查询向量调用次数的测试替身。"""

            def embed_documents(self, texts: list[str]) -> list[list[float]]:
                """texts 是待向量化的文档文本列表。"""
                calls["docs"] += 1
                return [[1.0, 0.0] for _ in texts]

            def embed_query(self, text: str) -> list[float]:
                """text 是单条查询文本。"""
                calls["query"] += 1
                return [1.0, 0.0]

        parents, children = build_parent_child(self.document, "paper")
        embeddings = CountingEmbeddings()
        index = VisualIndex("paper", self.document, embeddings, text_children=children, parents=parents)
        self.assertEqual(calls["docs"], 1)

        index_dir = self.path / "persisted-index"
        index.save(index_dir)

        reloaded = VisualIndex.load(index_dir, self.document, embeddings)
        hits = reloaded.search("attention", k=3)
        self.assertTrue(hits)
        self.assertEqual(calls["docs"], 1)
        self.assertEqual(calls["query"], 1)
        ctx = build_answer_context(
            hits, reloaded.parents, expand_parent=True, visual_index=reloaded, image_kinds=("figure",)
        )
        self.assertTrue(ctx.parent_contexts)

    def test_section_title_participates_in_text_child_retrieval(self) -> None:
        """正文未重复章节关键词时，也能通过章节名召回对应子块并保留干净原文。"""
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            blocks = [
                {"type": "title", "content": {"title_content": [{"type": "text", "content": "3.2 故障特征提取方法"}], "level": 2}},
                {"type": "paragraph", "content": {"paragraph_content": [{"type": "text", "content": "采用小波变换对信号进行分解。"}]}},
            ]
            (root / "sample_content_list_v2.json").write_text(json.dumps([blocks]), encoding="utf-8")
            doc = MinerUDocument(root)
            parents, children = build_parent_child(doc, "paper")
            index = VisualIndex("paper", doc, text_children=children, parents=parents)

            hits = index.search("故障特征提取", k=3)
            self.assertEqual(len(hits), 1)
            ctx = build_answer_context(hits, parents, visual_index=index)
            self.assertEqual(ctx.evidence[0].section, "3.2 故障特征提取方法")
            self.assertEqual(ctx.evidence[0].text, "采用小波变换对信号进行分解。")

    def test_chart_blocks_are_extracted_and_grouped_under_same_parent(self) -> None:
        """MinerU v2 的 chart 子图块应全部提取并挂在同一父块下，顺藤摸瓜一起带出。"""
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "images").mkdir()
            (root / "images" / "sub_a.jpg").write_bytes(b"a")
            (root / "images" / "sub_b.jpg").write_bytes(b"b")
            blocks = [
                {"type": "title", "content": {"title_content": [{"type": "text", "content": "3.1 频率参数估计"}], "level": 2}},
                {"type": "paragraph", "content": {"paragraph_content": [{"type": "text", "content": "采用三种方法进行估计。"}]}},
                {"type": "chart", "content": {"image_source": {"path": "images/sub_a.jpg"}, "chart_caption": [{"type": "text", "content": "(a) 50.0~50.5Hz"}], "chart_footnote": []}},
                {"type": "chart", "content": {"image_source": {"path": "images/sub_b.jpg"}, "chart_caption": [{"type": "text", "content": "(b) 51.0~51.4Hz"}, {"type": "text", "content": "图 8 频率参数估计结果对比"}], "chart_footnote": []}},
                {"type": "paragraph", "content": {"paragraph_content": [{"type": "text", "content": "由图 8 可知跟随性更优。"}]}},
            ]
            (root / "sample_content_list_v2.json").write_text(json.dumps([blocks]), encoding="utf-8")
            doc = MinerUDocument(root)
            parents, children = build_parent_child(doc, "paper")
            index = VisualIndex("paper", doc, text_children=children, parents=parents)

            hits = index.search("三种方法 跟随性", k=3)
            ctx = build_answer_context(hits, parents, expand_parent=True, visual_index=index, image_kinds=("figure",))
            related = ctx.parent_contexts[0].related_objects
            self.assertEqual(len(related), 2)
            self.assertEqual([Path(obj.image.path).name for obj in related], ["sub_a.jpg", "sub_b.jpg"])

    def test_untrusted_zip_path_is_not_written(self) -> None:
        """错误包内路径不会发布结果目录或写到解包目录之外。"""
        zip_path = self.path / "bad.zip"
        with ZipFile(zip_path, "w") as archive:
            archive.writestr("../escape.txt", "bad")
        output = self.path / "output"
        with self.assertRaises(ValueError):
            unpack_result(zip_path, output)
        self.assertFalse(output.exists())
        self.assertFalse((self.path / "escape.txt").exists())


if __name__ == "__main__":
    unittest.main()

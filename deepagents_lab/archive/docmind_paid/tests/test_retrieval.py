"""离线验证父子块溯源、BM25 和向量索引，不读取 .env。"""

import json
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

from langchain_core.documents import Document
from openai import OpenAI

import deepagents_lab.hybrid_search
from deepagents_lab.bm25_search import BM25Search
from deepagents_lab.parent_chlid import (
    CHILD_MAX_CHARS,
    PARENT_MAX_CHARS,
    build_parent_child,
)
from deepagents_lab.vector_search import BailianEmbeddings, build_vector_store


# SAMPLE 是本地保存的 DocMind 样本；没有这份产物时仍能运行合成数据测试。
SAMPLE = Path(__file__).resolve().parents[1] / "output/pdf/06_2025-docmind.json"


class RetrievalTests(unittest.TestCase):
    """用合成数据检查基本行为，用论文样本复现关键词验收。"""

    def test_parent_child_preserves_sections_and_sources(self) -> None:
        """验证短段跨页合块、长正文限长和标题处切换章节。"""
        # layouts 模拟两节：方法节含跨页的短段，结果节有一段超过父块上限。
        layouts = [
            {"uniqueId": "h1", "pageNum": 0, "index": 0, "type": "title",
             "markdownContent": "# Methods"},
            {"uniqueId": "a", "pageNum": 0, "index": 1, "type": "text",
             "markdownContent": "WDCGAN-GP augments the samples."},
            {"uniqueId": "b", "pageNum": 1, "index": 0, "type": "text",
             "markdownContent": "DWCNN classifies the faults."},
            {"uniqueId": "h2", "pageNum": 1, "index": 1, "type": "title",
             "markdownContent": "# Results"},
            {"uniqueId": "c", "pageNum": 1, "index": 2, "type": "text",
             "markdownContent": "Accuracy on the held-out set. " * 120},
        ]
        # result 是已完成的解析响应；parents 是父块存储，children 是子块列表。
        result = {"Status": "Success", "Completed": True, "Data": {"layouts": layouts}}
        parents, children = build_parent_child(result, "synthetic")
        # first 是方法节合并后的唯一子块；PDF 页码从 1 开始。
        first = children[0]
        self.assertEqual(first.metadata["section"], "Methods")
        self.assertEqual(first.metadata["pdf_pages"], [1, 2])
        self.assertEqual(first.metadata["sources"], [
            {"pdf_page": 1, "source_block_id": "a"},
            {"pdf_page": 2, "source_block_id": "b"},
        ])
        self.assertEqual(
            first.page_content,
            "WDCGAN-GP augments the samples.\n\nDWCNN classifies the faults.",
        )
        # child 是当前子块；parent 是用该子块的 parent_id 回查的父块。
        for child in children:
            parent, = parents.mget([child.metadata["parent_id"]])
            self.assertIsNotNone(parent)
            self.assertLessEqual(len(parent.page_content), PARENT_MAX_CHARS)
            self.assertLessEqual(len(child.page_content), CHILD_MAX_CHARS)
            self.assertIn(child.page_content, parent.page_content)
            self.assertEqual(child.metadata["section"], parent.metadata["section"])
        # result_parent_ids 只收结果节的父块 ID，验证限长拆分仍保留章节归属。
        result_parent_ids = {child.metadata["parent_id"] for child in children[1:]}
        self.assertGreater(len(result_parent_ids), 1)
        self.assertTrue(all(child.metadata["section"] == "Results" for child in children[1:]))
        # searcher 使用刚切出的子块；hits 是关键词命中的子块与分数。
        searcher = BM25Search(children)
        hits = searcher.search("DWCNN", k=3)
        self.assertEqual([child for child, _ in hits], [first])
        self.assertEqual(searcher.search("zzzxq98765"), [])

    @unittest.skipUnless(SAMPLE.is_file(), "缺少本地 06_2025 DocMind 样本")
    def test_bm25_hits_trace_back_to_docmind_sample(self) -> None:
        """对论文样本验证关键词命中、父块回查和来源页码，不锁定排名。"""
        # result 是真实解析结果；original 以块 ID 为键保存原始布局块 block。
        result = json.loads(SAMPLE.read_text(encoding="utf-8-sig"))
        original = {block["uniqueId"]: block for block in result["Data"]["layouts"]}
        # parents 是父块存储；children 是 searcher 索引的同一批子块。
        parents, children = build_parent_child(result, "06_2025")
        searcher = BM25Search(children)
        self.assertTrue(any(len(child.metadata["sources"]) > 1 for child in children))
        self.assertTrue(any(len(child.metadata["pdf_pages"]) > 1 for child in children))
        # query 是论文中的方法缩写；hits 最多包含三条子块及其分数。
        for query in ("WDCGAN-GP", "DWCNN"):
            with self.subTest(query=query):
                hits = searcher.search(query, k=3)
                self.assertTrue(hits)
                # child 是当前命中；parent 是该命中的所属父块。
                for child, _ in hits:
                    parent, = parents.mget([child.metadata["parent_id"]])
                    self.assertIsNotNone(parent)
                    self.assertIn(child.page_content, parent.page_content)
                    # sources 是子块的来源列表；source 对应其中一个原始块。
                    sources = child.metadata["sources"]
                    self.assertTrue(sources)
                    self.assertEqual(
                        child.metadata["pdf_pages"], sorted({source["pdf_page"] for source in sources})
                    )
                    for source in sources:
                        # block_id 同时用于检查父块归属以及定位 DocMind 页码。
                        block_id = source["source_block_id"]
                        self.assertIn(block_id, parent.metadata["source_block_ids"])
                        self.assertEqual(source["pdf_page"], original[block_id]["pageNum"] + 1)

    def test_vector_index_uses_same_children_and_restores_response_order(self) -> None:
        """用倒序假响应验证分批、向量顺序和两路索引的共享 ID。"""
        # children 共 12 条，跨过每批 10 条的边界；index 是子块序号。
        children = [
            Document(page_content=f"term{index}", metadata={
                "child_id": f"child:{index}", "parent_id": "parent:1", "pdf_pages": [1],
            })
            for index in range(12)
        ]
        # client 是 SDK 的离线替身，不需要 API Key。
        client = Mock(spec=OpenAI)

        def fake_create(*, model, input, dimensions, encoding_format):
            """为每条文本生成可区分的单位向量，再倒序返回。

            参数：
                model：请求指定的百炼模型 ID。
                input：本批正文或查询的文本列表，与 SDK 参数同名。
                dimensions：请求的向量维度。
                encoding_format：请求的向量编码格式。
            """
            self.assertEqual((model, dimensions, encoding_format),
                             ("text-embedding-v4", 1024, "float"))
            # items 是模拟响应；index 是批内位置，text 是单条请求文本。
            items = []
            for index, text in enumerate(input):
                # vector 只有该词对应的维度为 1，以便同词查询唯一命中。
                vector = [0.0] * dimensions
                vector[int(text.removeprefix("term"))] = 1.0
                items.append(SimpleNamespace(index=index, embedding=vector))
            return SimpleNamespace(data=items[::-1])

        client.embeddings.create.side_effect = fake_create
        # store 使用与 BM25 相同的子块；query 查询第二批首条，以检查向量顺序。
        store = build_vector_store(children, BailianEmbeddings(client))
        query = "term10"
        # vector_hit、bm25_hit 分别是两路第一条命中的子块。
        (vector_hit, _), = store.similarity_search_with_score(query, k=1)
        (bm25_hit, _), = BM25Search(children).search(query, k=1)
        self.assertEqual(vector_hit.id, bm25_hit.metadata["child_id"])
        self.assertEqual(vector_hit.metadata, bm25_hit.metadata)
        self.assertEqual(vector_hit.page_content, query)
        # requests 按顺序保存各批 SDK 调用 call 的输入；child 是索引前的子块。
        requests = [call.kwargs["input"] for call in client.embeddings.create.call_args_list]
        self.assertEqual(requests, [
            [child.page_content for child in children[:10]],
            [child.page_content for child in children[10:]],
            [query],
        ])

        # fused 使用本用例已建好的两路索引，验证从问题到融合结果的接线。
        fused = deepagents_lab.hybrid_search.search_hybrid(
            query, BM25Search(children), store, k=1,
        )
        # fused_child 是共同命中的子块；score 是融合分，ranks 是两路名次。
        (fused_child, score, ranks), = fused
        self.assertEqual(fused_child.metadata["child_id"], "child:10")
        self.assertEqual(fused_child.metadata, bm25_hit.metadata)
        self.assertEqual(fused_child.page_content, query)
        self.assertAlmostEqual(score, 2 / 61)
        self.assertEqual(ranks, {"bm25": 1, "vector": 1})
        # 复用索引时只为问题再请求一次模拟向量，不重新编码子块。
        self.assertEqual(client.embeddings.create.call_count, len(requests) + 1)
        self.assertEqual(client.embeddings.create.call_args.kwargs["input"], [query])

    def test_chinese_bm25_finds_platform_architecture(self) -> None:
        """验证纯中文问题能召回平台架构的原文证据和出处。"""
        # sample 是保存到本地的中文 DocMind 结果，不需要访问云端。
        sample = SAMPLE.with_name("2022-docmind.json")
        if not sample.is_file():
            self.skipTest("缺少本地中文 DocMind 样本")

        # result 是解析结果；children 是供检索的子块，本测试不展开父块。
        result = json.loads(sample.read_text(encoding="utf-8-sig"))
        _, children = build_parent_child(result, "2022_power_construction")
        # hits 是中文查询返回的前 3 条子块及其分数。
        hits = BM25Search(children).search("应用平台架构由哪些部分组成？", k=3)
        # components 是论文在该节列出的四个组成部分。
        components = ("感知设备", "计算终端", "协同网关", "数据主站")

        # child 是一条命中；term 是需要在同一条证据中找到的组成部分。
        self.assertTrue(any(
            child.metadata["section"] == "1.2 应用平台架构"
            and 3 in child.metadata["pdf_pages"]
            and all(term in child.page_content for term in components)
            for child, _ in hits
        ), "前 3 条未找到 PDF 第 3 页的完整平台架构证据")

    def test_rrf_deduplicates_children_without_merging_parents(self) -> None:
        """验证共同命中只保留一次，同父块的不同子块不合并。"""
        # evidence 和 context 模拟同一父块下的两条不同子块。
        evidence = Document(page_content="平台架构的四个组成部分", metadata={
            "child_id": "child:0", "parent_id": "parent:5", "pdf_pages": [3],
        })
        context = Document(page_content="边缘计算终端的设计背景", metadata={
            "child_id": "child:1", "parent_id": "parent:5", "pdf_pages": [3],
        })
        # bm25_hits、vector_hits 模拟两路名次；不同的原始分数不会影响 RRF。
        bm25_hits = [(evidence, 10.990)]
        vector_hits = [(evidence, 0.443), (context, 0.354)]

        # fused 是融合后的完整结果；共同命中排第一，但不能把另一子块合掉。
        fused = deepagents_lab.hybrid_search.fuse_rrf(bm25_hits, vector_hits)
        self.assertEqual([item[0] for item in fused], [evidence, context])
        self.assertIs(fused[0][0], evidence)
        self.assertAlmostEqual(fused[0][1], 2 / 61)
        self.assertEqual(fused[0][2], {"bm25": 1, "vector": 1})
        self.assertEqual(fused[1][2], {"vector": 2})
        self.assertEqual(deepagents_lab.hybrid_search.fuse_rrf(bm25_hits, []), [(evidence, 1 / 61, {"bm25": 1})])
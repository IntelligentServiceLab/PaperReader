"""离线验证 Zilliz Cloud（Milvus）+ SQLite 多论文知识库与 Agent 端到端集成。"""

from contextlib import redirect_stdout
import io
import json
from pathlib import Path
from typing import Any
import unittest

from langchain_core.embeddings import Embeddings

from deepagents_lab.agent import (
    COORD_SPACE,
    AgentStore,
    PaperAgentService,
    Region,
    RunBudget,
)
from deepagents_lab.agent.tools import PaperToolchain
from deepagents_lab.mineru import MinerUDocument
from deepagents_lab.parent_chlid import build_parent_child
from deepagents_lab.visual_search import VisualIndex
from deepagents_lab.zilliz_store import (
    InMemoryMilvusClient,
    PaperKnowledgeBase,
    load_zilliz_config_from_env,
    main as kb_main,
)
from tests._tmp import TempDir


class CountingFakeEmbeddings(Embeddings):
    """基于关键词映射的离线假向量模型，记录 embed_documents / embed_query 调用次数。"""

    def __init__(self) -> None:
        """初始化调用计数器，零远端网络访问。"""
        self.doc_calls = 0
        self.query_calls = 0

    def _encode(self, text: str) -> list[float]:
        """将文本映射为确定性 4 维非零向量，便于测试跨论文相似度排序。

        参数：
            text：待编码的文档子块或查询文本。
        """
        lower = text.lower()
        return [
            1.0 if ("solar" in lower or "photovoltaic" in lower or "光伏" in lower) else 0.1,
            1.0 if ("wind" in lower or "turbine" in lower or "风机" in lower) else 0.1,
            1.0 if ("fusion" in lower or "attention" in lower or "双流" in lower) else 0.1,
            1.0 if ("table" in lower or "accuracy" in lower or "准确率" in lower) else 0.1,
        ]

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        """批量编码文档子块并累计文档调用次数。

        参数：
            texts：待编码的子块正文列表。
        """
        self.doc_calls += 1
        return [self._encode(text) for text in texts]

    def embed_query(self, text: str) -> list[float]:
        """编码单条查询并累计查询调用次数。

        参数：
            text：自然语言查询字符串。
        """
        self.query_calls += 1
        return self._encode(text)


def _create_mineru_fixture(
    directory: Path,
    *,
    topic_a: str,
    figure_caption: str,
    table_html: str,
    table_caption: str,
) -> Path:
    """在指定目录生成最小化的两页 MinerU v2 测试语料（含正文、插图与表格裁图）。

    参数：
        directory：目标 MinerU 目录路径。
        topic_a：第 1 页正文核心主题文本。
        figure_caption：第 1 页插图题注文本。
        table_html：第 2 页表格 HTML 字符串。
        table_caption：第 2 页表格题注文本。
    """
    directory.mkdir(parents=True, exist_ok=True)
    images_dir = directory / "images"
    images_dir.mkdir(exist_ok=True)
    # 最小合法 JPEG 字节（可通过 detect_image_mime 文件头魔数校验）。
    minimal_jpeg = (
        b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9"
    )
    (images_dir / "fig1.jpg").write_bytes(minimal_jpeg)
    (images_dir / "tab1.jpg").write_bytes(minimal_jpeg)

    page1 = [
        {
            "type": "title",
            "content": {"title_content": [{"type": "text", "content": "1 Method"}]},
            "bbox": [100, 50, 900, 110],
        },
        {
            "type": "paragraph",
            "content": {"paragraph_content": [{"type": "text", "content": topic_a}]},
            "bbox": [100, 130, 900, 250],
        },
        {
            "type": "image",
            "content": {
                "image_source": {"path": "images/fig1.jpg"},
                "image_caption": [{"type": "text", "content": figure_caption}],
                "image_footnote": [],
            },
            "bbox": [120, 280, 880, 560],
        },
    ]
    page2 = [
        {
            "type": "title",
            "content": {"title_content": [{"type": "text", "content": "2 Experiments"}]},
            "bbox": [100, 50, 900, 110],
        },
        {
            "type": "paragraph",
            "content": {
                "paragraph_content": [
                    {
                        "type": "text",
                        "content": f"Experimental evaluation summary for {table_caption}.",
                    }
                ]
            },
            "bbox": [100, 130, 900, 230],
        },
        {
            "type": "table",
            "content": {
                "image_source": {"path": "images/tab1.jpg"},
                "table_caption": [{"type": "text", "content": table_caption}],
                "table_footnote": [],
                "html": table_html,
            },
            "bbox": [100, 260, 900, 540],
        },
    ]
    (directory / "sample_content_list_v2.json").write_text(
        json.dumps([page1, page2], ensure_ascii=False),
        encoding="utf-8",
    )
    return directory


class ZillizStoreTests(unittest.TestCase):
    """覆盖 Zilliz 多论文隔离、零费用迁移、幂等更新与删除、落盘重开及 Agent 端到端链路。"""

    def test_multi_paper_isolation_and_corpus_search(self) -> None:
        """同集合入库两篇论文：单篇视图严格隔离零污染，跨论文检索同时命中两篇并支持过滤。"""
        with TempDir(prefix="zilliz-iso-") as tmp_dir:
            root = Path(tmp_dir)
            dir_a = _create_mineru_fixture(
                root / "paper_a",
                topic_a="Solar photovoltaic forecasting uses dual-stream fusion attention.",
                figure_caption="Fig. 1. Solar photovoltaic dual-stream fusion architecture.",
                table_html="<table><tr><td>Solar accuracy 94.2%</td></tr></table>",
                table_caption="Table 1. Solar forecasting accuracy results.",
            )
            dir_b = _create_mineru_fixture(
                root / "paper_b",
                topic_a="Wind turbine fault diagnosis uses cross-modal fusion attention.",
                figure_caption="Fig. 1. Wind turbine cross-modal fusion architecture.",
                table_html="<table><tr><td>Wind accuracy 91.5%</td></tr></table>",
                table_caption="Table 1. Wind diagnosis accuracy results.",
            )
            embeddings = CountingFakeEmbeddings()

            with PaperKnowledgeBase(zilliz_uri=":memory:") as kb:
                info_a = kb.ingest_paper("paper_a", dir_a, embeddings=embeddings)
                info_b = kb.ingest_paper("paper_b", dir_b, embeddings=embeddings)
                self.assertTrue(info_a["has_vectors"])
                self.assertEqual(info_a["vector_dim"], 4)
                self.assertTrue(info_b["has_vectors"])
                self.assertEqual([p["paper_id"] for p in kb.list_papers()], ["paper_a", "paper_b"])

                # 1) 单篇视图 paper_a 严格按 paper_id 隔离，即便查询 paper_b 专有词也绝不跨篇污染
                view_a = kb.open_paper_view("paper_a", embeddings=embeddings)
                hits_a_own = view_a.search("solar fusion attention", k=5)
                self.assertTrue(hits_a_own)
                self.assertTrue(all(doc.metadata["paper_id"] == "paper_a" for doc, _, _ in hits_a_own))
                self.assertTrue(
                    any(set(ranks) == {"bm25", "vector"} for _, _, ranks in hits_a_own)
                )

                hits_a_cross_query = view_a.search("wind turbine diagnosis", k=5)
                self.assertTrue(
                    all(doc.metadata["paper_id"] == "paper_a" for doc, _, _ in hits_a_cross_query)
                )

                # 2) 全库跨论文检索同时命中 paper_a 与 paper_b
                corpus_hits = kb.search_corpus("fusion attention architecture", embeddings=embeddings, k=10)
                hit_papers = {doc.metadata["paper_id"] for doc, _, _ in corpus_hits}
                self.assertEqual(hit_papers, {"paper_a", "paper_b"})

                # 3) 按 kinds 过滤只返回 table 子块
                table_hits = kb.search_corpus(
                    "accuracy",
                    embeddings=embeddings,
                    kinds=["table"],
                    k=10,
                )
                self.assertTrue(table_hits)
                self.assertTrue(all(doc.metadata["kind"] == "table" for doc, _, _ in table_hits))
                self.assertEqual({doc.metadata["paper_id"] for doc, _, _ in table_hits}, {"paper_a", "paper_b"})

    def test_import_from_index_dir_zero_embedding_cost(self) -> None:
        """import_from_index_dir 直接迁移已有 index_meta.json + vectors.json，全程 0 次 embed_documents。"""
        with TempDir(prefix="zilliz-import-") as tmp_dir:
            root = Path(tmp_dir)
            mineru_dir = _create_mineru_fixture(
                root / "paper_migrated",
                topic_a="Solar photovoltaic grid stability with attention fusion.",
                figure_caption="Fig. 1. Solar attention diagram.",
                table_html="<table><tr><td>Baseline 88.1% Ours 92.4%</td></tr></table>",
                table_caption="Table 1. Solar benchmark accuracy.",
            )
            index_dir = root / "saved_index"

            build_emb = CountingFakeEmbeddings()
            doc = MinerUDocument(mineru_dir)
            parents, children = build_parent_child(doc, "paper_migrated")
            v_index = VisualIndex(
                "paper_migrated",
                doc,
                build_emb,
                text_children=children,
                parents=parents,
            )
            v_index.save(index_dir)

            query_emb = CountingFakeEmbeddings()
            with PaperKnowledgeBase(zilliz_uri=":memory:") as kb:
                imported = kb.import_from_index_dir("paper_migrated", mineru_dir, index_dir)
                self.assertTrue(imported["has_vectors"])
                self.assertEqual(imported["vector_dim"], 4)
                self.assertEqual(query_emb.doc_calls, 0)

                view = kb.open_paper_view("paper_migrated", embeddings=query_emb)
                hits = view.search("solar attention", k=5)
                self.assertTrue(hits)
                self.assertEqual(query_emb.doc_calls, 0)
                self.assertEqual(query_emb.query_calls, 1)
                self.assertTrue(any("vector" in ranks for _, _, ranks in hits))

    def test_idempotent_reingest_and_delete_paper(self) -> None:
        """重复入库同一 paper_id 幂等不产生重复点；delete_paper 彻底清理 Zilliz 与 SQLite。"""
        with TempDir(prefix="zilliz-idemp-") as tmp_dir:
            root = Path(tmp_dir)
            mineru_dir = _create_mineru_fixture(
                root / "paper_x",
                topic_a="Wind turbine blade monitoring with fusion attention.",
                figure_caption="Fig. 1. Wind blade diagram.",
                table_html="<table><tr><td>Precision 95.0%</td></tr></table>",
                table_caption="Table 1. Wind precision.",
            )
            embeddings = CountingFakeEmbeddings()

            with PaperKnowledgeBase(zilliz_uri=":memory:") as kb:
                first = kb.ingest_paper("paper_x", mineru_dir, embeddings=embeddings)
                count_after_first = kb._client.count(kb.collection_name)
                self.assertEqual(count_after_first, first["chunk_count"])

                second = kb.ingest_paper("paper_x", mineru_dir, embeddings=embeddings)
                count_after_second = kb._client.count(kb.collection_name)
                self.assertEqual(count_after_second, second["chunk_count"])
                self.assertEqual(count_after_second, count_after_first)

                self.assertTrue(kb.delete_paper("paper_x"))
                self.assertFalse(kb.delete_paper("paper_x"))
                self.assertEqual(kb._client.count(kb.collection_name), 0)
                self.assertEqual(kb.list_papers(), [])
                for table in ("chunks", "parents", "entries"):
                    cnt = kb._conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
                    self.assertEqual(cnt, 0)

    def test_meta_db_persistence_reopen_env_config_and_cli(self) -> None:
        """SQLite 元数据落盘重开、.env ZILLIZ 配置读取及 CLI list/search/delete 闭环。"""
        with TempDir(prefix="zilliz-persist-") as tmp_dir:
            root = Path(tmp_dir)
            meta_db = root / "kb_meta.sqlite3"
            env_file = root / ".env.test"
            env_file.write_text(
                "ZILLIZ_URI=https://example.serverless.cloud.zilliz.com\nZILLIZ_TOKEN=dummy-token\n",
                encoding="utf-8",
            )
            uri, token = load_zilliz_config_from_env(env_file)
            self.assertEqual(uri, "https://example.serverless.cloud.zilliz.com")
            self.assertEqual(token, "dummy-token")

            mineru_dir = _create_mineru_fixture(
                root / "paper_persist",
                topic_a="Solar inverter control uses dual-stream fusion.",
                figure_caption="Fig. 1. Inverter control loop.",
                table_html="<table><tr><td>Efficiency 98.3%</td></tr></table>",
                table_caption="Table 1. Inverter efficiency.",
            )
            embeddings = CountingFakeEmbeddings()
            shared_client = InMemoryMilvusClient()

            with PaperKnowledgeBase(client=shared_client, meta_db_path=meta_db) as kb:
                info = kb.ingest_paper("paper_persist", mineru_dir, embeddings=embeddings)
                self.assertEqual(info["vector_dim"], 4)
            self.assertTrue(meta_db.is_file())

            with PaperKnowledgeBase(client=shared_client, meta_db_path=meta_db) as reopened:
                papers = reopened.list_papers()
                self.assertEqual(len(papers), 1)
                self.assertEqual(papers[0]["paper_id"], "paper_persist")
                view = reopened.open_paper_view("paper_persist", embeddings=embeddings)
                hits = view.search("inverter fusion", k=5)
                self.assertTrue(hits)
                self.assertTrue(any("vector" in ranks for _, _, ranks in hits))

            # CLI list / search / delete（内存模式下验证命令行参数解析与输出）
            out_buf = io.StringIO()
            with redirect_stdout(out_buf):
                kb_main(["list", "--zilliz-uri", ":memory:", "--meta-db", str(meta_db), "--json"])
            listed = json.loads(out_buf.getvalue())
            self.assertEqual([item["paper_id"] for item in listed], ["paper_persist"])

            out_buf = io.StringIO()
            with redirect_stdout(out_buf):
                kb_main(["search", "inverter", "--zilliz-uri", ":memory:", "--meta-db", str(meta_db), "--json"])
            searched = json.loads(out_buf.getvalue())
            self.assertTrue(searched)
            self.assertEqual(searched[0]["paper_id"], "paper_persist")

            out_buf = io.StringIO()
            with redirect_stdout(out_buf):
                kb_main(["delete", "paper_persist", "--zilliz-uri", ":memory:", "--meta-db", str(meta_db), "--json"])
            deleted = json.loads(out_buf.getvalue())
            self.assertTrue(deleted["deleted"])

    def test_zilliz_paper_view_end_to_end_with_agent_service(self) -> None:
        """验证 ZillizPaperView 直接接入 PaperToolchain 与 PaperAgentService 跑通选区、读图与引用回指。"""
        with TempDir(prefix="zilliz-agent-e2e-") as tmp_dir:
            root = Path(tmp_dir)
            mineru_dir = _create_mineru_fixture(
                root / "demo-paper",
                topic_a="Our dual-stream fusion network aligns visual tokens with text queries.",
                figure_caption="Fig. 1. Architecture of the dual-stream fusion network.",
                table_html="<table><tr><td>Baseline 88.1% Ours 92.4%</td></tr></table>",
                table_caption="Table 1. Accuracy comparison on benchmark.",
            )
            embeddings = CountingFakeEmbeddings()
            agent_db = root / "agent.sqlite3"

            def fake_planner(payload: dict[str, Any]) -> dict[str, Any]:
                """根据选区锚点返回确定性检索与按需读图计划。

                参数：
                    payload：规划器收到的输入字典。
                """
                matched_objs = (payload.get("origin_anchor") or {}).get("matched_objects") or []
                fig_ids = [obj["object_id"] for obj in matched_objs if obj["kind"] == "figure"]
                return {
                    "route": "paper_qa",
                    "resolved_question": "Fig. 1 双流融合网络的作用是什么？",
                    "sub_queries": ["dual-stream fusion network Fig. 1"],
                    "need_visual_ids": fig_ids,
                }

            def fake_reflector(payload: dict[str, Any]) -> dict[str, Any]:
                """首轮取证后直接判定充分。

                参数：
                    payload：反思器收到的输入字典。
                """
                return {"sufficient": True, "reason": "离线单测首轮充分"}

            def fake_answerer(messages: list[dict[str, Any]]) -> str:
                """返回带合法引用的确定性回答。

                参数：
                    messages：发送给多模态模型的消息列表。
                """
                return "Fig. 1 展示了用于对齐视觉 token 与文本查询的双流融合网络 [E1]。"

            with PaperKnowledgeBase(zilliz_uri=":memory:") as kb:
                kb.ingest_paper("demo-paper", mineru_dir, embeddings=embeddings)
                view = kb.open_paper_view("demo-paper", embeddings=embeddings)
                document = MinerUDocument(mineru_dir)

                toolchain = PaperToolchain(document, view, view.parents)
                search_res = toolchain.search_paper("dual-stream fusion", k=5)
                self.assertTrue(search_res.ok)
                self.assertTrue(search_res.context.evidence)
                self.assertEqual(search_res.sent_images, [])

                region = Region(pdf_page=1, bbox=(120, 280, 880, 560))
                with AgentStore(agent_db) as store:
                    service = PaperAgentService(
                        document,
                        view,
                        store,
                        planner=fake_planner,
                        reflector=fake_reflector,
                        answerer=fake_answerer,
                        budget=RunBudget(max_steps=2, max_images=2, max_tool_calls=6),
                    )
                    turn = service.ask_with_selection(
                        "这张图讲的是什么？",
                        region,
                        selected_text="Fig. 1",
                    )
                    self.assertTrue(turn["citations"]["ok"])
                    self.assertIn("E1", turn["citation_targets"])
                    self.assertEqual(
                        turn["citation_targets"]["E1"]["highlights"][0]["coord_space"],
                        COORD_SPACE,
                    )
                    self.assertEqual(len(turn["sent_images"]), 1)
                    self.assertTrue(Path(turn["sent_images"][0]["path"]).is_file())


if __name__ == "__main__":
    unittest.main()

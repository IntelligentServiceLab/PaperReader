"""离线验证 A45：多选区联合提问全链路闭环（A42 防重图互补、编号组装、512px 缩略图上限、配额校验、零 DDL 回显与失败回滚）。"""

from __future__ import annotations

import base64
import io
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any
import unittest

from fastapi.testclient import TestClient
from langchain_core.embeddings import Embeddings

from deepagents_lab.agent import (
    AgentStore,
    PaperAgentService,
    PaperToolchain,
    Region,
    RunBudget,
    make_vlm_planner,
    run_paper_agent,
)
from deepagents_lab.agent.graph import AgentDependencies, plan_and_route_node
from deepagents_lab.mineru import MinerUDocument
from deepagents_lab.parent_chlid import build_parent_child
from deepagents_lab.visual_search import VisualIndex
from deepagents_lab.web.api import create_app
from deepagents_lab.zilliz_store import PaperKnowledgeBase
from tests._tmp import TempDir


def _write_solid_png(
    path: Path, width: int = 400, height: int = 240, color: tuple[int, int, int] = (40, 110, 190)
) -> Path:
    """使用 Pillow 生成真实有效的 PNG 测试图片。"""
    from PIL import Image

    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", (width, height), color=color).save(path, format="PNG")
    return path


def _make_png_data_url(width: int = 320, height: int = 200, color: tuple[int, int, int] = (10, 120, 200)) -> str:
    """生成真实有效的 PNG Base64 Data URL。"""
    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (width, height), color=color).save(buf, format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/png;base64,{b64}"


def _create_multi_page_paper(
    root: Path, paper_id: str = "demo-multi"
) -> tuple[MinerUDocument, VisualIndex, str, str, str]:
    """构造含 p.1 架构图、p.2 表 1 与 p.3 表 2 的离线测试论文。"""
    images_dir = root / "images"
    _write_solid_png(images_dir / "fig1.png", 640, 360, (20, 90, 180))
    _write_solid_png(images_dir / "table1.png", 520, 280, (180, 90, 20))
    _write_solid_png(images_dir / "table2.png", 520, 280, (40, 160, 80))

    pages = [
        [
            {
                "type": "title",
                "bbox": [100, 40, 600, 90],
                "content": {"level": 1, "title_content": [{"type": "text", "content": "1 Architecture"}]},
            },
            {
                "type": "paragraph",
                "bbox": [100, 110, 900, 220],
                "content": {
                    "paragraph_content": [
                        {"type": "text", "content": "Fig. 1 shows the dual-branch fusion encoder module."}
                    ]
                },
            },
            {
                "type": "image",
                "bbox": [100, 260, 880, 640],
                "content": {
                    "image_source": {"path": "images/fig1.png"},
                    "image_caption": [{"type": "text", "content": "Fig. 1 Overall architecture."}],
                    "image_footnote": [],
                },
            },
        ],
        [
            {
                "type": "title",
                "bbox": [100, 40, 600, 90],
                "content": {"level": 1, "title_content": [{"type": "text", "content": "2 Main Results"}]},
            },
            {
                "type": "paragraph",
                "bbox": [100, 110, 900, 220],
                "content": {
                    "paragraph_content": [
                        {"type": "text", "content": "Table 1 reports accuracy across benchmark datasets."}
                    ]
                },
            },
            {
                "type": "table",
                "bbox": [100, 260, 900, 600],
                "content": {
                    "image_source": {"path": "images/table1.png"},
                    "table_caption": [{"type": "text", "content": "Table 1 Benchmark accuracy."}],
                    "table_footnote": [],
                    "html": "<table><tr><th>Model</th><th>Acc</th></tr><tr><td>Ours</td><td>95.2</td></tr></table>",
                },
            },
        ],
        [
            {
                "type": "title",
                "bbox": [100, 40, 600, 90],
                "content": {"level": 1, "title_content": [{"type": "text", "content": "3 Ablation"}]},
            },
            {
                "type": "paragraph",
                "bbox": [100, 110, 900, 220],
                "content": {
                    "paragraph_content": [
                        {"type": "text", "content": "Table 2 shows ablation results removing the fusion branch."}
                    ]
                },
            },
            {
                "type": "table",
                "bbox": [100, 260, 900, 600],
                "content": {
                    "image_source": {"path": "images/table2.png"},
                    "table_caption": [{"type": "text", "content": "Table 2 Ablation study."}],
                    "table_footnote": [],
                    "html": "<table><tr><th>Variant</th><th>Acc</th></tr><tr><td>Base</td><td>91.0</td></tr></table>",
                },
            },
        ],
    ]
    (root / "demo_content_list_v2.json").write_text(
        json.dumps(pages, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    doc = MinerUDocument(root)
    parents, children = build_parent_child(doc, paper_id)
    index = VisualIndex(paper_id, doc, text_children=children, parents=parents)

    fig1_oid = ""
    table1_oid = ""
    table2_oid = ""
    for oid, entry in index._entries.items():
        if entry.get("kind") == "figure":
            fig1_oid = oid
        elif entry.get("kind") == "table":
            caption = str(entry.get("caption_text") or "")
            if "Table 1" in caption:
                table1_oid = oid
            elif "Table 2" in caption:
                table2_oid = oid
    assert fig1_oid and table1_oid and table2_oid
    return doc, index, fig1_oid, table1_oid, table2_oid


class _FakeEmbeddings(Embeddings):
    """零网络假向量模型。"""

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        return [[0.2, 0.4, 0.6, 0.8] for _ in texts]

    def embed_query(self, text: str) -> list[float]:
        return [0.2, 0.4, 0.6, 0.8]


def _extract_user_text(messages: list[dict[str, Any]]) -> str:
    """提取末条用户消息中的全部文本段。"""
    content = messages[-1].get("content")
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(
            str(part.get("text") or "")
            for part in content
            if isinstance(part, dict) and part.get("type") == "text"
        )
    return ""


def _count_image_urls(messages: list[dict[str, Any]]) -> int:
    """统计末条用户消息中的 `image_url` 数量。"""
    content = messages[-1].get("content")
    if not isinstance(content, list):
        return 0
    return sum(
        1 for part in content if isinstance(part, dict) and part.get("type") == "image_url"
    )


def _decode_data_url_size(data_url: str) -> tuple[int, int]:
    """解码 Data URL 图片尺寸。"""
    from PIL import Image

    _, b64 = data_url.split(",", 1)
    with Image.open(io.BytesIO(base64.b64decode(b64))) as img:
        return img.size


class MultiRegionQaTests(unittest.TestCase):
    """覆盖 A45 全部 6 个核心场景。"""

    def test_scenario_1_complementary_crop_and_full_table_zero_dup(self) -> None:
        """场景 1：选区 #1 图 1 局部裁图 + 选区 #2 表 1 整表无裁图 → A42 防重图、自动补齐表 1、双方均保留 [E*]。"""
        with TempDir(prefix="multi-reg-s1-") as tmp:
            root = Path(tmp)
            doc, index, fig1_oid, table1_oid, _ = _create_multi_page_paper(root)
            crop1 = _write_solid_png(root / "images" / "user_uploads" / "thr_s1" / "region_r1_focus.png", 320, 180)
            store = AgentStore(":memory:")

            planner_seen: dict[str, Any] = {}
            answerer_seen: dict[str, Any] = {}

            def fake_planner(payload: dict[str, Any]) -> dict[str, Any]:
                planner_seen.update(payload)
                # 故意尝试重复拉取 fig1_oid（应被 covered_visual_ids 硬拦截），且故意漏填 table1_oid（应自动补齐）。
                return {
                    "route": "paper_qa",
                    "complexity": "complex",
                    "resolved_question": payload["question"],
                    "sub_queries": [{"query": "fusion encoder Table 1 accuracy", "bm25_query": "Fig. 1 Table 1"}],
                    "need_visual_ids": [fig1_oid],
                    "need_parent_ids": [],
                    "calculations": [],
                }

            def fake_reflector(_payload: dict[str, Any]) -> dict[str, Any]:
                return {"sufficient": True, "reason": "ok"}

            def fake_answerer(messages: list[dict[str, Any]]) -> str:
                answerer_seen["messages"] = messages
                return "图 1 局部模块 [E1] 与表 1 指标 [E2] 对应。"

            service = PaperAgentService(
                doc,
                index,
                store,
                planner=fake_planner,
                reflector=fake_reflector,
                answerer=fake_answerer,
                paper_id="demo-multi",
            )
            store.create_thread("demo-multi", thread_id="thr_s1", title="互补测试")
            res = service.ask_in_thread(
                "thr_s1",
                "结合架构图局部模块解释表 1 的结果",
                override_regions=[
                    (Region(pdf_page=1, bbox=(150, 300, 500, 520)), ""),
                    (Region(pdf_page=2, bbox=(100, 260, 900, 600)), "Table 1"),
                ],
                region_crops={
                    "items": [
                        {
                            "region_index": 1,
                            "path": "images/user_uploads/thr_s1/region_r1_focus.png",
                            "abs_path": str(crop1),
                            "name": "fig1-sub.png",
                        }
                    ]
                },
            )

            # 1) Planner 仅将带 crop_focus 的 fig1 并入 covered_visual_ids；预算允许 <=2 / <=5。
            self.assertEqual(planner_seen["covered_visual_ids"], [fig1_oid])
            self.assertEqual(res["budget"]["max_steps"], 2)
            self.assertEqual(res["budget"]["max_tool_calls"], 5)

            # 2) 第 1 轮 inspect_visual 只拉取 table1_oid，绝不重拉 fig1_oid。
            inspect_traces = [t for t in res["tool_traces"] if t["tool_name"] == "inspect_visual"]
            self.assertEqual(len(inspect_traces), 1)
            self.assertEqual(inspect_traces[0]["args"]["object_ids"], [table1_oid])

            # 3) Answerer 恰好收到 2 张互补图（table1 官方整图 + [选区 #1 高清局部裁图]），且两者均有 [E*] 引用。
            msgs = answerer_seen["messages"]
            self.assertEqual(_count_image_urls(msgs), 2)
            user_text = _extract_user_text(msgs)
            self.assertIn("=== 用户文档多选区线索（共 2 处）===", user_text)
            self.assertIn("[选区 #1]", user_text)
            self.assertIn("[选区 #2]", user_text)
            self.assertIn(fig1_oid, user_text)
            self.assertIn(table1_oid, user_text)
            full_labels = " ".join(
                str(part.get("text") or "")
                for part in msgs[-1]["content"]
                if isinstance(part, dict) and part.get("type") == "text"
            )
            self.assertIn("[当前论文选区 #1 高清局部裁图（Focus）]", full_labels)
            self.assertNotIn("[当前论文选区高清局部裁图（Focus）]", full_labels)
            self.assertIn("E1", res["citations"]["valid"])
            self.assertIn("E2", res["citations"]["valid"])

            # 4) 不变量：covered_visual_ids（局部裁图）绝不污染 seen_image_ids。
            epoch = store.get_thread_epoch("thr_s1")
            assert epoch is not None
            self.assertIn(table1_oid, epoch["seen_image_ids"])
            self.assertNotIn(fig1_oid, epoch["seen_image_ids"])

    def test_scenario_2_two_uncovered_tables_auto_fill_and_numbered_prompt(self) -> None:
        """场景 2：两个无 crop_focus 的跨页整表选区 → 两者均自动补齐 need_visual_ids 并收到两张官方表图。"""
        with TempDir(prefix="multi-reg-s2-") as tmp:
            root = Path(tmp)
            doc, index, _, table1_oid, table2_oid = _create_multi_page_paper(root)
            store = AgentStore(":memory:")
            answerer_seen: dict[str, Any] = {}

            def fake_planner(payload: dict[str, Any]) -> dict[str, Any]:
                return {
                    "route": "paper_qa",
                    "complexity": "complex",
                    "resolved_question": payload["question"],
                    "sub_queries": [{"query": "Table 1 Table 2 comparison", "bm25_query": "Table 1 Table 2"}],
                    "need_visual_ids": [],
                    "need_parent_ids": [],
                    "calculations": [],
                }

            def fake_reflector(_payload: dict[str, Any]) -> dict[str, Any]:
                return {"sufficient": True, "reason": "ok"}

            def fake_answerer(messages: list[dict[str, Any]]) -> str:
                answerer_seen["messages"] = messages
                return "表 1 准确率 95.2% [E1]，表 2 基线 91.0% [E2]。"

            service = PaperAgentService(
                doc,
                index,
                store,
                planner=fake_planner,
                reflector=fake_reflector,
                answerer=fake_answerer,
                paper_id="demo-multi",
            )
            res = service.ask_new_thread(
                "对比这两个表格的准确率",
                regions=[
                    (Region(pdf_page=2, bbox=(100, 260, 900, 600)), "Table 1"),
                    (Region(pdf_page=3, bbox=(100, 260, 900, 600)), "Table 2"),
                ],
            )
            inspect_traces = [t for t in res["tool_traces"] if t["tool_name"] == "inspect_visual"]
            self.assertEqual(len(inspect_traces), 1)
            self.assertEqual(set(inspect_traces[0]["args"]["object_ids"]), {table1_oid, table2_oid})
            msgs = answerer_seen["messages"]
            self.assertEqual(_count_image_urls(msgs), 2)
            user_text = _extract_user_text(msgs)
            self.assertIn("[选区 #1]", user_text)
            self.assertIn("[选区 #2]", user_text)

    def test_scenario_3_planner_512px_thumbnail_cap_and_no_path_leak(self) -> None:
        """场景 3：3 个无文字层裁图选区 → Planner 最多收到 2 张 512px 缩略图，且 JSON 载荷零路径泄漏。"""
        with TempDir(prefix="multi-reg-s3-") as tmp:
            root = Path(tmp)
            p1 = _write_solid_png(root / "secret_crop_1.png", 1024, 600, (10, 20, 30))
            p2 = _write_solid_png(root / "secret_crop_2.png", 800, 1200, (40, 50, 60))
            p3 = _write_solid_png(root / "secret_crop_3.png", 900, 900, (70, 80, 90))

            captured_messages: list[Any] = []

            class _FakeClient:
                def __init__(self) -> None:
                    self.chat = SimpleNamespace(
                        completions=SimpleNamespace(create=self._create)
                    )

                def _create(self, **kwargs: Any) -> Any:
                    captured_messages.append(kwargs["messages"])
                    content = json.dumps(
                        {
                            "route": "paper_qa",
                            "complexity": "complex",
                            "resolved_question": "对比三张图",
                            "sub_queries": [{"query": "three figures", "bm25_query": "Fig."}],
                            "need_visual_ids": [],
                            "need_parent_ids": [],
                            "calculations": [],
                        }
                    )
                    return SimpleNamespace(
                        choices=[SimpleNamespace(message=SimpleNamespace(content=content))],
                        usage=None,
                    )

            doc, index, fig1_oid, _, _ = _create_multi_page_paper(root)
            captured_planner_payload: dict[str, Any] = {}

            def spy_planner(payload: dict[str, Any]) -> dict[str, Any]:
                captured_planner_payload.update(payload)
                return make_vlm_planner(_FakeClient(), "qwen3-vl-plus")(payload)  # type: ignore[arg-type]

            deps = AgentDependencies(
                toolchain=PaperToolchain(doc, index, index.parents, budget=RunBudget()),
                planner=spy_planner,
                reflector=lambda _p: {"sufficient": True},
                answerer=lambda _m: "ok",
            )
            plan_and_route_node(
                {
                    "paper_id": "demo-multi",
                    "question": "对比这三处模块",
                    "history": [],
                    "origin_anchors": [
                        {"region_index": 1, "selected_text": "", "matched_objects": [{"object_id": fig1_oid}]},
                        {"region_index": 2, "selected_text": "", "matched_objects": []},
                        {"region_index": 3, "selected_text": "", "matched_objects": []},
                    ],
                    "region_crops": {
                        "items": [
                            {"region_index": 1, "path": "secret_crop_1.png", "abs_path": str(p1), "name": "c1.png"},
                            {"region_index": 2, "path": "secret_crop_2.png", "abs_path": str(p2), "name": "c2.png"},
                            {"region_index": 3, "path": "secret_crop_3.png", "abs_path": str(p3), "name": "c3.png"},
                        ]
                    },
                },
                deps,
            )

            self.assertEqual(len(captured_planner_payload["region_crop_focus_list"]), 2)
            self.assertEqual(len(captured_messages), 1)
            user_content = captured_messages[0][-1]["content"]
            img_parts = [p for p in user_content if isinstance(p, dict) and p.get("type") == "image_url"]
            text_blob = "\n".join(
                str(p.get("text") or "") for p in user_content if isinstance(p, dict) and p.get("type") == "text"
            )
            self.assertEqual(len(img_parts), 2)
            self.assertNotIn("secret_crop_1.png", text_blob)
            self.assertNotIn("secret_crop_2.png", text_blob)
            self.assertNotIn("secret_crop_3.png", text_blob)
            self.assertIn("[当前论文选区 #1 局部裁图", text_blob)
            self.assertIn("[当前论文选区 #2 局部裁图", text_blob)
            for part in img_parts:
                w, h = _decode_data_url_size(part["image_url"]["url"])
                self.assertLessEqual(max(w, h), 512)

    def test_scenario_4_5_6_api_limits_persistence_and_rollback(self) -> None:
        """场景 4/5/6：4 选区 / 3 裁图上限 400、零 DDL 持久化与回显、续聊失败精确清理新落盘裁图。"""
        with TempDir(prefix="multi-reg-web-") as tmp:
            tmp_path = Path(tmp)
            mineru_dir = tmp_path / "demo-multi"
            _create_multi_page_paper(mineru_dir)
            embeddings = _FakeEmbeddings()
            kb = PaperKnowledgeBase(zilliz_uri=":memory:", meta_db_path=tmp_path / "kb.sqlite3")
            kb.ingest_paper("demo-multi", mineru_dir, embeddings=embeddings)
            store = AgentStore(tmp_path / "agent.sqlite3")

            should_fail = {"value": False}

            def fake_planner(payload: dict[str, Any]) -> dict[str, Any]:
                if should_fail["value"]:
                    raise RuntimeError("simulated model crash")
                return {
                    "route": "paper_qa",
                    "complexity": "simple",
                    "resolved_question": payload["question"],
                    "sub_queries": [{"query": "Table 1", "bm25_query": "Table 1"}],
                    "need_visual_ids": [],
                    "need_parent_ids": [],
                    "calculations": [],
                }

            app = create_app(
                kb=kb,
                store=store,
                embeddings=embeddings,
                planner=fake_planner,
                reflector=lambda _p: {"sufficient": True},
                answerer=lambda _m: "回答完成 [E1]。",
            )
            png_url = _make_png_data_url()

            with TestClient(app) as client:
                # 场景 4a：5 个选区 -> 400 中文提示
                r_5 = client.post(
                    "/api/papers/demo-multi/ask",
                    json={
                        "question": "test",
                        "regions": [
                            {"pdf_page": 1, "bbox": [10, 10, 100, 100]} for _ in range(5)
                        ],
                    },
                )
                self.assertEqual(r_5.status_code, 400)
                self.assertIn("4", r_5.json()["detail"])

                # 场景 4b：4 个选区且 4 张 crop_focus -> 400 中文提示
                r_4crops = client.post(
                    "/api/papers/demo-multi/ask",
                    json={
                        "question": "test",
                        "regions": [
                            {
                                "pdf_page": 1,
                                "bbox": [10, 10, 100, 100],
                                "crop_focus": {"data_url": png_url, "name": f"c{i}.png"},
                            }
                            for i in range(4)
                        ],
                    },
                )
                self.assertEqual(r_4crops.status_code, 400)
                self.assertIn("3", r_4crops.json()["detail"])

                # 场景 5a：正常 2 选区请求（无文本也放行）+ SQLite 零 DDL 持久化与回显
                r_ok = client.post(
                    "/api/papers/demo-multi/ask",
                    json={
                        "question": "",
                        "pin_annotation": False,
                        "regions": [
                            {
                                "pdf_page": 1,
                                "bbox": [100, 260, 880, 640],
                                "selected_text": "",
                                "crop_focus": {"data_url": png_url, "name": "r1.png"},
                            },
                            {
                                "pdf_page": 2,
                                "bbox": [100, 260, 900, 600],
                                "selected_text": "Table 1",
                                "crop_focus": {"data_url": png_url, "name": "r2.png"},
                            },
                        ],
                    },
                )
                self.assertEqual(r_ok.status_code, 200, r_ok.text)
                body = r_ok.json()
                thr_id = body["thread_id"]
                self.assertEqual(len(body["region_crops"]["items"]), 2)
                self.assertTrue(body["region_crops"]["items"][0]["url"].startswith("/api/papers/demo-multi/crop?path="))

                thr_resp = client.get(f"/api/threads/{thr_id}")
                self.assertEqual(thr_resp.status_code, 200)
                user_msg = thr_resp.json()["messages"][0]
                self.assertEqual(len(user_msg["regions_meta"]), 2)
                self.assertEqual(user_msg["region_meta"]["pdf_page"], 1)
                self.assertEqual(len(user_msg["region_crops"]["items"]), 2)
                self.assertTrue(user_msg["region_crops"]["items"][1]["url"].startswith("/api/papers/demo-multi/crop?path="))

                # 场景 5b：旧单选区数据读取 100% 兼容
                old_thr = store.create_thread("demo-multi", title="legacy")
                store.append_message(
                    old_thr["thread_id"],
                    "user",
                    "旧单选区",
                    region_meta={"pdf_page": 3, "bbox": [10, 20, 300, 400], "selected_text": "legacy text"},
                )
                old_hist = store.get_thread_history(old_thr["thread_id"])
                self.assertEqual(old_hist[0]["region_meta"]["pdf_page"], 3)
                self.assertEqual(len(old_hist[0]["regions_meta"]), 1)

                # 场景 6：续聊传入 2 张新裁图但模型抛异常 → 仅清理本次新落盘文件，不影响首轮历史文件
                upload_dir = mineru_dir / "images" / "user_uploads" / thr_id
                before_files = set(upload_dir.iterdir())
                self.assertEqual(len(before_files), 2)

                should_fail["value"] = True
                r_fail = client.post(
                    "/api/papers/demo-multi/ask",
                    json={
                        "question": "会失败的续聊",
                        "thread_id": thr_id,
                        "regions": [
                            {
                                "pdf_page": 1,
                                "bbox": [10, 10, 200, 200],
                                "crop_focus": {"data_url": png_url, "name": "f1.png"},
                            },
                            {
                                "pdf_page": 2,
                                "bbox": [20, 20, 220, 220],
                                "crop_focus": {"data_url": png_url, "name": "f2.png"},
                            },
                        ],
                    },
                )
                self.assertGreaterEqual(r_fail.status_code, 500)
                after_files = set(upload_dir.iterdir())
                self.assertEqual(after_files, before_files)


if __name__ == "__main__":
    unittest.main()

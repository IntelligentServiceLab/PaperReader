"""离线验证 A11 多模态截图提问（方案 3：视觉感知双路由 + 硬预算护栏 + 落盘与迁移）。"""

from __future__ import annotations

import base64
import json
from pathlib import Path
import sqlite3
from types import SimpleNamespace
from typing import Any
import unittest

from fastapi.testclient import TestClient
import httpx
from langchain_core.embeddings import Embeddings
from openai import APIStatusError

from deepagents_lab.agent.graph import run_paper_agent
from deepagents_lab.agent.llm_runtime import _VISION_UNSUPPORTED_MESSAGE, make_vlm_planner
from deepagents_lab.agent.prompts import _EMPTY_EVIDENCE_MESSAGE
from deepagents_lab.agent.state import RunBudget
from deepagents_lab.agent.store import AgentStore
from deepagents_lab.agent.tools import PaperToolchain
from deepagents_lab.mineru import MinerUDocument
from deepagents_lab.parent_chlid import build_parent_child
from deepagents_lab.visual_search import VisualIndex
from deepagents_lab.web.api import create_app
from deepagents_lab.web.context import (
    DEFAULT_VISUAL_QUESTION,
    MAX_USER_IMAGE_DATA_URL_LEN,
    delete_thread_user_images,
    enrich_message_user_images,
    save_user_images,
)
from deepagents_lab.zilliz_store import PaperKnowledgeBase
from tests._tmp import TempDir

_ONE_PIXEL_PNG = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc`\x00\x00"
    b"\x00\x02\x00\x01H\xaf\xa4q\x00\x00\x00\x00IEND\xaeB`\x82"
)
_PNG_DATA_URL = "data:image/png;base64," + base64.b64encode(_ONE_PIXEL_PNG).decode("ascii")


class _FakeEmbeddings(Embeddings):
    def _vec(self, text: str) -> list[float]:
        lower = text.lower()
        return [
            1.0 if ("solar" in lower or "光伏" in lower) else 0.1,
            1.0 if ("table" in lower or "表" in lower) else 0.1,
            0.2,
            0.2,
        ]

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        return [self._vec(t) for t in texts]

    def embed_query(self, text: str) -> list[float]:
        return self._vec(text)


def _create_sample_mineru_dir(root: Path) -> Path:
    root.mkdir(parents=True, exist_ok=True)
    (root / "images").mkdir(parents=True, exist_ok=True)
    (root / "demo_origin.pdf").write_bytes(b"%PDF-1.4\n%fake\n%%EOF\n")
    pages = [
        [
            {
                "type": "title",
                "bbox": [80, 60, 720, 110],
                "content": {"level": 1, "title_content": [{"type": "text", "content": "1. 实验与对比"}]},
            },
            {
                "type": "paragraph",
                "bbox": [80, 130, 900, 240],
                "content": {
                    "paragraph_content": [
                        {"type": "text", "content": "本文提出双流融合模型，在光伏预测任务上误差下降 12%。"}
                    ]
                },
            },
        ]
    ]
    (root / "demo_content_list_v2.json").write_text(
        json.dumps(pages, ensure_ascii=False), encoding="utf-8"
    )
    return root


def _make_completion_response(content: str) -> Any:
    return SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(content=content), finish_reason="stop")],
        usage=SimpleNamespace(
            prompt_tokens=100,
            completion_tokens=20,
            total_tokens=120,
            prompt_tokens_details=SimpleNamespace(cached_tokens=0),
        ),
    )


class _FakeOpenAIClient:
    """可记录请求 messages 或模拟 400 拒图错误的假 OpenAI 客户端。"""

    def __init__(self, content: str = "{}", error: Exception | None = None) -> None:
        self.content = content
        self.error = error
        self.calls: list[dict[str, Any]] = []
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self._create))

    def _create(self, **kwargs: Any) -> Any:
        self.calls.append(kwargs)
        if self.error is not None:
            raise self.error
        return _make_completion_response(self.content)


class VisualQaGraphTest(unittest.TestCase):
    def _setup_env(self, tmp_path: Path) -> tuple[MinerUDocument, VisualIndex, AgentStore, Path]:
        mineru_dir = _create_sample_mineru_dir(tmp_path / "demo")
        img_dir = mineru_dir / "images" / "user_uploads"
        img_dir.mkdir(parents=True, exist_ok=True)
        img_path = img_dir / "shot1.png"
        img_path.write_bytes(_ONE_PIXEL_PNG)
        doc = MinerUDocument(mineru_dir)
        parents, children = build_parent_child(doc, "paper-demo")
        index = VisualIndex("paper-demo", doc, text_children=children, parents=parents)
        store = AgentStore(tmp_path / "agent.sqlite3")
        return doc, index, store, img_path

    def test_visual_direct_skips_tools_and_reflector(self) -> None:
        with TempDir() as td:
            doc, index, store, img_path = self._setup_env(Path(td))
            try:
                thread = store.create_thread("paper-demo", title="图提问")
                planner_payloads: list[dict[str, Any]] = []
                reflector_calls = 0
                answerer_messages: list[list[dict[str, Any]]] = []

                def planner(payload: dict[str, Any]) -> dict[str, Any]:
                    planner_payloads.append(payload)
                    return {
                        "route": "visual_direct",
                        "complexity": "simple",
                        "resolved_question": payload["question"],
                        "sub_queries": [],
                    }

                def reflector(_payload: dict[str, Any]) -> dict[str, Any]:
                    nonlocal reflector_calls
                    reflector_calls += 1
                    return {"sufficient": True}

                def answerer(messages: list[dict[str, Any]]) -> str:
                    answerer_messages.append(messages)
                    return "图中公式推导结果如下：$$E=mc^2$$"

                toolchain = PaperToolchain(doc, index, index.parents, budget=RunBudget())
                result = run_paper_agent(
                    paper_id="paper-demo",
                    thread_id=thread["thread_id"],
                    question="推导这张图里的公式",
                    toolchain=toolchain,
                    planner=planner,
                    reflector=reflector,
                    answerer=answerer,
                    store=store,
                    user_images=[
                        {
                            "path": "images/user_uploads/shot1.png",
                            "abs_path": str(img_path),
                            "name": "shot1.png",
                        }
                    ],
                )

                self.assertEqual(result["route"], "visual_direct")
                self.assertEqual(result["stop_reason"], "visual_direct")
                self.assertEqual(result["step_count"], 0)
                self.assertEqual(result["tool_traces"], [])
                self.assertEqual(result["sent_images"], [])
                self.assertEqual(len(result["user_images"]), 1)
                self.assertEqual(result["user_images"][0]["path"], "images/user_uploads/shot1.png")
                self.assertTrue(result["citations"]["ok"])
                self.assertEqual(reflector_calls, 0)
                self.assertIn("user_images", planner_payloads[0])

                # 回答器收到含 image_url 的多模态用户消息
                user_content = answerer_messages[0][-1]["content"]
                self.assertIsInstance(user_content, list)
                self.assertTrue(any(p.get("type") == "image_url" for p in user_content))

                # 历史消息落盘仅存轻量元数据，绝不含 base64 或 abs_path
                history = store.get_thread_history(thread["thread_id"])
                self.assertEqual(len(history), 2)
                stored_imgs = history[0]["user_images"]
                self.assertEqual(stored_imgs, [{"path": "images/user_uploads/shot1.png", "name": "shot1.png"}])
            finally:
                store.close()

    def test_paper_qa_with_images_enforces_hard_budget_guardrail(self) -> None:
        with TempDir() as td:
            doc, index, store, img_path = self._setup_env(Path(td))
            try:
                thread = store.create_thread("paper-demo", title="对照提问")
                reflector_calls = 0
                answerer_messages: list[list[dict[str, Any]]] = []

                def planner(payload: dict[str, Any]) -> dict[str, Any]:
                    return {
                        "route": "paper_qa",
                        "complexity": "complex",  # 即便模型判定 complex，带图也必须锁定 1 步 / <=2 工具
                        "resolved_question": payload["question"],
                        "sub_queries": [
                            {"query": "双流融合 光伏 误差", "bm25_query": "光伏"},
                            {"query": "模型架构 对比", "bm25_query": "架构"},
                            {"query": "第三条多余查询", "bm25_query": "多余"},
                        ],
                    }

                def reflector(_payload: dict[str, Any]) -> dict[str, Any]:
                    nonlocal reflector_calls
                    reflector_calls += 1
                    return {
                        "sufficient": False,
                        "sub_queries": [{"query": "不应该执行的第二轮查询"}],
                    }

                def answerer(messages: list[dict[str, Any]]) -> str:
                    answerer_messages.append(messages)
                    return "结合用户截图与本文 [E1]，误差下降 12%。"

                budget = RunBudget(
                    max_steps=4,
                    max_tool_calls=8,
                    complex_steps=5,
                    complex_tool_calls=10,
                )
                toolchain = PaperToolchain(doc, index, index.parents, budget=budget)
                result = run_paper_agent(
                    paper_id="paper-demo",
                    thread_id=thread["thread_id"],
                    question="这张图的结果和本文相比有什么区别？",
                    toolchain=toolchain,
                    planner=planner,
                    reflector=reflector,
                    answerer=answerer,
                    store=store,
                    user_images=[
                        {
                            "path": "images/user_uploads/shot1.png",
                            "abs_path": str(img_path),
                            "name": "shot1.png",
                        }
                    ],
                )

                self.assertEqual(result["route"], "paper_qa")
                self.assertEqual(result["step_count"], 1)
                self.assertLessEqual(len(result["tool_traces"]), 2)
                self.assertEqual(result["stop_reason"], "budget_reached")
                self.assertEqual(result["budget"]["max_steps"], 1)
                self.assertEqual(result["budget"]["max_tool_calls"], 2)
                self.assertEqual(reflector_calls, 0)
                self.assertNotEqual(result["answer"], _EMPTY_EVIDENCE_MESSAGE)

                user_content = answerer_messages[0][-1]["content"]
                self.assertTrue(any(p.get("type") == "image_url" for p in user_content))
            finally:
                store.close()

    def test_text_only_request_keeps_zero_regression(self) -> None:
        with TempDir() as td:
            doc, index, store, _ = self._setup_env(Path(td))
            try:
                thread = store.create_thread("paper-demo", title="纯文本")
                planner_payloads: list[dict[str, Any]] = []
                reflector_calls = 0

                def planner(payload: dict[str, Any]) -> dict[str, Any]:
                    planner_payloads.append(payload)
                    return {
                        "route": "paper_qa",
                        "complexity": "complex",
                        "resolved_question": payload["question"],
                        "sub_queries": [{"query": "双流融合", "bm25_query": "光伏"}],
                    }

                def reflector(_payload: dict[str, Any]) -> dict[str, Any]:
                    nonlocal reflector_calls
                    reflector_calls += 1
                    return {"sufficient": True}

                def answerer(_messages: list[dict[str, Any]]) -> str:
                    return "本文提出了双流融合模型 [E1]。"

                budget = RunBudget(
                    max_steps=2,
                    max_tool_calls=4,
                    complex_steps=4,
                    complex_tool_calls=8,
                )
                toolchain = PaperToolchain(doc, index, index.parents, budget=budget)
                result = run_paper_agent(
                    paper_id="paper-demo",
                    thread_id=thread["thread_id"],
                    question="总结本文方法",
                    toolchain=toolchain,
                    planner=planner,
                    reflector=reflector,
                    answerer=answerer,
                    store=store,
                )

                # 无图请求：planner payload 不含 user_images，complex 仍正常抬高预算，反思正常执行
                self.assertNotIn("user_images", planner_payloads[0])
                self.assertEqual(result["budget"]["max_steps"], 4)
                self.assertEqual(result["budget"]["max_tool_calls"], 8)
                self.assertEqual(reflector_calls, 1)
                self.assertEqual(result["user_images"], [])
            finally:
                store.close()

    def test_planner_clarify_with_image_falls_back_to_visual_direct(self) -> None:
        with TempDir() as td:
            doc, index, store, img_path = self._setup_env(Path(td))
            try:
                thread = store.create_thread("paper-demo")
                result = run_paper_agent(
                    paper_id="paper-demo",
                    thread_id=thread["thread_id"],
                    question="这个怎么算",
                    toolchain=PaperToolchain(doc, index, index.parents),
                    planner=lambda _p: {"route": "clarify", "clarify_message": "请问指哪张图？"},
                    reflector=lambda _p: {"sufficient": True},
                    answerer=lambda _m: "直接根据截图解释步骤。",
                    store=store,
                    user_images=[
                        {
                            "path": "images/user_uploads/shot1.png",
                            "abs_path": str(img_path),
                            "name": "shot1.png",
                        }
                    ],
                )
                self.assertEqual(result["route"], "visual_direct")
                self.assertEqual(result["stop_reason"], "visual_direct")
                self.assertEqual(result["step_count"], 0)
            finally:
                store.close()

    def test_make_vlm_planner_multimodal_and_text_only_error_translation(self) -> None:
        with TempDir() as td:
            img_path = Path(td) / "paste.png"
            img_path.write_bytes(_ONE_PIXEL_PNG)

            # 1) 无图保持纯字符串 user content
            text_client = _FakeOpenAIClient(content='{"route":"paper_qa","complexity":"simple"}')
            planner = make_vlm_planner(text_client, "qwen3-vl-plus")  # type: ignore[arg-type]
            planner({"paper_id": "p1", "question": "什么是本文贡献"})
            self.assertIsInstance(text_client.calls[0]["messages"][1]["content"], str)

            # 2) 有图发送多模态 content 数组且不把本地路径泄露到文本 JSON
            mm_client = _FakeOpenAIClient(content='{"route":"visual_direct","complexity":"simple"}')
            mm_planner = make_vlm_planner(mm_client, "qwen3-vl-plus")  # type: ignore[arg-type]
            decision = mm_planner(
                {
                    "paper_id": "p1",
                    "question": "解释截图",
                    "user_images": [{"abs_path": str(img_path), "path": "images/user_uploads/paste.png"}],
                }
            )
            self.assertEqual(decision["route"], "visual_direct")
            user_content = mm_client.calls[0]["messages"][1]["content"]
            self.assertIsInstance(user_content, list)
            self.assertTrue(any(p.get("type") == "image_url" for p in user_content))
            self.assertNotIn(str(img_path), user_content[0]["text"])

            # 3) 模拟纯文本模型拒收 image_url，应抛出清晰中文 ValueError
            req = httpx.Request("POST", "https://example.invalid/v1/chat/completions")
            resp = httpx.Response(status_code=400, request=req)
            err = APIStatusError(
                "unknown variant `image_url`, expected `text`",
                response=resp,
                body={"error": {"message": "unknown variant `image_url`, expected `text`"}},
            )
            reject_client = _FakeOpenAIClient(error=err)
            reject_planner = make_vlm_planner(reject_client, "deepseek-chat")  # type: ignore[arg-type]
            with self.assertRaises(ValueError) as ctx:
                reject_planner(
                    {
                        "paper_id": "p1",
                        "question": "解释截图",
                        "user_images": [{"abs_path": str(img_path), "path": "images/user_uploads/paste.png"}],
                    }
                )
            self.assertEqual(str(ctx.exception), _VISION_UNSUPPORTED_MESSAGE)
            # 命中拒图特征后应立即抛出，不做无谓的 extra_body 降级重试
            self.assertEqual(len(reject_client.calls), 1)


class VisualQaStoreAndWebApiTest(unittest.TestCase):
    def test_legacy_sqlite_migration_adds_user_images_json(self) -> None:
        with TempDir() as td:
            db_path = Path(td) / "legacy.sqlite3"
            conn = sqlite3.connect(db_path)
            conn.executescript(
                """
                CREATE TABLE threads (
                    thread_id TEXT PRIMARY KEY,
                    paper_id TEXT NOT NULL,
                    annotation_id TEXT UNIQUE,
                    title TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE messages (
                    message_id TEXT PRIMARY KEY,
                    thread_id TEXT NOT NULL,
                    run_id TEXT,
                    role TEXT NOT NULL,
                    content TEXT NOT NULL,
                    citation_targets_json TEXT NOT NULL DEFAULT '{}',
                    created_at TEXT NOT NULL
                );
                INSERT INTO threads VALUES ('thr_1', 'p1', NULL, 'old', 't1', 't1');
                INSERT INTO messages VALUES ('msg_1', 'thr_1', NULL, 'user', '旧消息', '{}', 't1');
                """
            )
            conn.commit()
            conn.close()

            with AgentStore(db_path) as store:
                hist = store.get_thread_history("thr_1")
                self.assertEqual(len(hist), 1)
                self.assertEqual(hist[0]["user_images"], [])
                store.append_message(
                    "thr_1",
                    "user",
                    "新消息",
                    user_images=[{"path": "images/user_uploads/a.png", "name": "a.png"}],
                )
                hist2 = store.get_thread_history("thr_1")
                self.assertEqual(
                    hist2[1]["user_images"],
                    [{"path": "images/user_uploads/a.png", "name": "a.png"}],
                )

    def test_web_api_image_validation_persistence_and_history_url(self) -> None:
        with TempDir() as td:
            root = Path(td)
            mineru_dir = _create_sample_mineru_dir(root / "demo")
            kb = PaperKnowledgeBase(
                zilliz_uri=":memory:",
                collection_name="test_visual_qa",
                meta_db_path=root / "kb_meta.sqlite3",
            )
            store = AgentStore(root / "agent.sqlite3")
            try:
                kb.ingest_paper(
                    "paper-demo",
                    mineru_dir,
                    embeddings=_FakeEmbeddings(),
                )
                app = create_app(
                    kb=kb,
                    store=store,
                    embeddings=_FakeEmbeddings(),
                    planner=lambda _p: {"route": "visual_direct", "complexity": "simple"},
                    reflector=lambda _p: {"sufficient": True},
                    answerer=lambda _m: "这是截图解析结果。",
                    ingest_output_dir=root / "ingest",
                    ppt_output_dir=root / "ppt",
                )
                client = TestClient(app)

                # 1) 空问题 + 空图 -> 400
                r_empty = client.post("/api/papers/paper-demo/ask", json={"question": "   ", "images": []})
                self.assertEqual(r_empty.status_code, 400)

                # 2) 非法 MIME -> 400
                r_mime = client.post(
                    "/api/papers/paper-demo/ask",
                    json={"question": "看图", "images": [{"data_url": "data:image/svg+xml;base64,PHN2Zz4=", "name": "x.svg"}]},
                )
                self.assertEqual(r_mime.status_code, 400)

                # 3) 魔数不符（伪造 PNG） -> 400
                fake_b64 = base64.b64encode(b"not-a-png-file").decode("ascii")
                r_magic = client.post(
                    "/api/papers/paper-demo/ask",
                    json={"question": "看图", "images": [{"data_url": f"data:image/png;base64,{fake_b64}", "name": "fake.png"}]},
                )
                self.assertEqual(r_magic.status_code, 400)

                # 4) 超过 3 张 -> 400
                r_too_many = client.post(
                    "/api/papers/paper-demo/ask",
                    json={"question": "看图", "images": [{"data_url": _PNG_DATA_URL}] * 4},
                )
                self.assertEqual(r_too_many.status_code, 400)

                # 5) 超大体积 -> 400
                r_big = client.post(
                    "/api/papers/paper-demo/ask",
                    json={
                        "question": "看图",
                        "images": [{"data_url": "data:image/png;base64," + "A" * MAX_USER_IMAGE_DATA_URL_LEN}],
                    },
                )
                self.assertEqual(r_big.status_code, 400)

                # 6) 纯图无文字正常发送 + 落盘 + crop 预览 + 历史回放
                r_ok = client.post(
                    "/api/papers/paper-demo/ask",
                    json={"question": "", "images": [{"data_url": _PNG_DATA_URL, "name": "paste.png"}]},
                )
                self.assertEqual(r_ok.status_code, 200, r_ok.text)
                body = r_ok.json()
                self.assertEqual(body["route"], "visual_direct")
                self.assertEqual(body["question"], DEFAULT_VISUAL_QUESTION)
                self.assertEqual(len(body["user_images"]), 1)
                img_meta = body["user_images"][0]
                expected_prefix = f"images/user_uploads/{body['thread_id']}/"
                self.assertTrue(img_meta["path"].startswith(expected_prefix), img_meta["path"])
                self.assertTrue(
                    img_meta["url"].startswith(
                        f"/api/papers/paper-demo/crop?path={expected_prefix}"
                    ),
                    img_meta["url"],
                )

                # 通过既有 crop 端点直接读取该用户截图
                r_crop = client.get(img_meta["url"])
                self.assertEqual(r_crop.status_code, 200)
                self.assertEqual(r_crop.content, _ONE_PIXEL_PNG)

                # 打开历史会话验证 user_images[].url 被正确补充
                r_thr = client.get(f"/api/threads/{body['thread_id']}")
                self.assertEqual(r_thr.status_code, 200)
                thr_msgs = r_thr.json()["messages"]
                self.assertEqual(thr_msgs[0]["user_images"][0]["url"], img_meta["url"])

                # 路径穿越防护：越界路径不会生成 url
                safe = enrich_message_user_images(
                    [{"role": "user", "user_images": [{"path": "../secret.txt", "name": "s"}]}],
                    paper_id="paper-demo",
                    mineru_dir=mineru_dir,
                )
                self.assertNotIn("url", safe[0]["user_images"][0])
            finally:
                store.close()
                kb.close()

    def test_thread_isolation_legacy_compat_and_delete_annotation_cascade_cleanup(self) -> None:
        with TempDir() as td:
            root = Path(td)
            mineru_dir = _create_sample_mineru_dir(root / "demo")
            kb = PaperKnowledgeBase(
                zilliz_uri=":memory:",
                collection_name="test_visual_qa_cleanup",
                meta_db_path=root / "kb_meta.sqlite3",
            )
            store = AgentStore(root / "agent.sqlite3")
            try:
                kb.ingest_paper(
                    "paper-demo",
                    mineru_dir,
                    embeddings=_FakeEmbeddings(),
                )
                app = create_app(
                    kb=kb,
                    store=store,
                    embeddings=_FakeEmbeddings(),
                    planner=lambda _p: {"route": "visual_direct", "complexity": "simple"},
                    reflector=lambda _p: {"sufficient": True},
                    answerer=lambda _m: "解析完成。",
                    ingest_output_dir=root / "ingest",
                    ppt_output_dir=root / "ppt",
                )
                client = TestClient(app)

                # 1) thread_id 防路径穿越
                with self.assertRaises(ValueError):
                    save_user_images(
                        [{"raw": _ONE_PIXEL_PNG, "ext": "png", "name": "a.png"}],
                        mineru_dir=mineru_dir,
                        thread_id="../evil",
                    )
                self.assertFalse(
                    delete_thread_user_images(mineru_dir=mineru_dir, thread_id="../evil")
                )

                # 2) 历史平铺旧路径兼容读取
                legacy_dir = mineru_dir / "images" / "user_uploads"
                legacy_dir.mkdir(parents=True, exist_ok=True)
                legacy_file = legacy_dir / "legacy_flat.png"
                legacy_file.write_bytes(_ONE_PIXEL_PNG)
                enriched_legacy = enrich_message_user_images(
                    [{"role": "user", "user_images": [{"path": "images/user_uploads/legacy_flat.png", "name": "legacy.png"}]}],
                    paper_id="paper-demo",
                    mineru_dir=mineru_dir,
                )
                legacy_url = enriched_legacy[0]["user_images"][0]["url"]
                self.assertEqual(client.get(legacy_url).status_code, 200)

                # 3) 创建两个带图选区标签，验证按最终 thread_id 隔离落盘
                r1 = client.post(
                    "/api/papers/paper-demo/ask",
                    json={
                        "question": "解释标签1截图",
                        "region": {"pdf_page": 1, "bbox": [100, 100, 300, 200]},
                        "images": [{"data_url": _PNG_DATA_URL, "name": "ann1.png"}],
                    },
                )
                self.assertEqual(r1.status_code, 200, r1.text)
                b1 = r1.json()
                ann1_id, thr1_id = b1["annotation_id"], b1["thread_id"]
                path1 = b1["user_images"][0]["path"]
                self.assertTrue(path1.startswith(f"images/user_uploads/{thr1_id}/"))
                dir1 = mineru_dir / "images" / "user_uploads" / thr1_id
                self.assertTrue(dir1.is_dir())

                r2 = client.post(
                    "/api/papers/paper-demo/ask",
                    json={
                        "question": "解释标签2截图",
                        "region": {"pdf_page": 1, "bbox": [400, 100, 600, 200]},
                        "images": [{"data_url": _PNG_DATA_URL, "name": "ann2.png"}],
                    },
                )
                self.assertEqual(r2.status_code, 200, r2.text)
                b2 = r2.json()
                thr2_id = b2["thread_id"]
                path2 = b2["user_images"][0]["path"]
                self.assertTrue(path2.startswith(f"images/user_uploads/{thr2_id}/"))
                dir2 = mineru_dir / "images" / "user_uploads" / thr2_id
                self.assertTrue(dir2.is_dir())

                # 4) 删除标签 1：仅清理 thr1 目录，绝不影响 thr2 与旧平铺文件
                del_resp = client.delete(f"/api/annotations/{ann1_id}")
                self.assertEqual(del_resp.status_code, 200, del_resp.text)
                self.assertFalse(dir1.exists())
                self.assertTrue(dir2.is_dir())
                self.assertTrue((mineru_dir / path2).is_file())
                self.assertTrue(legacy_file.is_file())

                # 5) 幂等清理不存在目录不报错
                self.assertFalse(
                    delete_thread_user_images(mineru_dir=mineru_dir, thread_id=thr1_id)
                )
                self.assertFalse(
                    delete_thread_user_images(mineru_dir=mineru_dir, thread_id="thr_nonexistent")
                )
            finally:
                store.close()
                kb.close()

    def test_existing_thread_failed_image_rollback_and_visual_direct_self_healing(self) -> None:
        """验证：1) 已有会话续聊传图失败仅删本次新文件、保留历史图片；2) visual_direct 计入纪元且支持超窗自愈。"""
        with TempDir() as td:
            root = Path(td)
            mineru_dir = _create_sample_mineru_dir(root / "demo")
            kb = PaperKnowledgeBase(
                zilliz_uri=":memory:",
                collection_name="test_visual_qa_rollback",
                meta_db_path=root / "kb_meta.sqlite3",
            )
            store = AgentStore(root / "agent.sqlite3")
            state_box = {"fail_next": False, "overflow_once": False, "answer_calls": 0}

            def answerer(messages: list[dict[str, Any]]) -> str:
                joined = str(messages)
                if "待压缩的历史对话" in joined:
                    return "核心结论：已压缩图片对话。"
                state_box["answer_calls"] += 1
                if state_box["fail_next"]:
                    state_box["fail_next"] = False
                    raise RuntimeError("模拟模型不支持视觉报错")
                if state_box["overflow_once"]:
                    state_box["overflow_once"] = False
                    raise RuntimeError(
                        "Error code: 400 - context_length_exceeded: maximum context length is 65536 tokens."
                    )
                return "解析完成。"

            try:
                kb.ingest_paper("paper-demo", mineru_dir, embeddings=_FakeEmbeddings())
                app = create_app(
                    kb=kb,
                    store=store,
                    embeddings=_FakeEmbeddings(),
                    planner=lambda _p: {"route": "visual_direct", "complexity": "simple"},
                    reflector=lambda _p: {"sufficient": True},
                    answerer=answerer,
                    ingest_output_dir=root / "ingest",
                    ppt_output_dir=root / "ppt",
                )
                client = TestClient(app)

                # 第 1 轮：成功上传 1 张图片，确认 epoch_state.image_count == 1
                r1 = client.post(
                    "/api/papers/paper-demo/ask",
                    json={"question": "看看图1", "images": [{"data_url": _PNG_DATA_URL, "name": "t1.png"}]},
                )
                self.assertEqual(r1.status_code, 200, r1.text)
                b1 = r1.json()
                thr_id = b1["thread_id"]
                thr_dir = mineru_dir / "images" / "user_uploads" / thr_id
                first_file = mineru_dir / b1["user_images"][0]["path"]
                self.assertTrue(first_file.is_file())
                ep1 = store.get_thread_epoch(thr_id)
                assert ep1 is not None
                self.assertEqual(ep1["image_count"], 1)

                # 第 2 轮：已有会话续聊传图但 answerer 报错 → 仅回滚本次新文件，保留第 1 轮图片
                state_box["fail_next"] = True
                r2 = client.post(
                    "/api/papers/paper-demo/ask",
                    json={
                        "thread_id": thr_id,
                        "question": "看看图2",
                        "images": [{"data_url": _PNG_DATA_URL, "name": "t2.png"}],
                    },
                )
                self.assertGreaterEqual(r2.status_code, 400)
                self.assertTrue(first_file.is_file())
                self.assertEqual(len(list(thr_dir.glob("*"))), 1)

                # 第 3 轮：visual_direct 触发 context_length_exceeded → 自动提取 65536 上限、压缩并重试成功
                state_box["overflow_once"] = True
                r3 = client.post(
                    "/api/papers/paper-demo/ask",
                    json={
                        "thread_id": thr_id,
                        "question": "看看图3",
                        "images": [{"data_url": _PNG_DATA_URL, "name": "t3.png"}],
                    },
                )
                self.assertEqual(r3.status_code, 200, r3.text)
                b3 = r3.json()
                self.assertTrue(b3["context_status"]["compacted_this_turn"])
                self.assertEqual(b3["context_status"]["context_window_tokens"], 65_536)
                self.assertEqual(b3["context_status"]["context_window_source"], "error")
                self.assertEqual(len(list(thr_dir.glob("*"))), 2)
            finally:
                store.close()
                kb.close()


if __name__ == "__main__":
    unittest.main()

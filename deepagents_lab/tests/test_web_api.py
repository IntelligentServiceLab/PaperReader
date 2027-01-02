"""离线验证工程护栏（瞬态重试 + SQLite 迁移 + 用量统计）与纯 Zilliz FastAPI 工作台后端。"""

from __future__ import annotations

import json
from pathlib import Path
import sqlite3
import threading
import time
from typing import Any
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
import httpx
from langchain_core.embeddings import Embeddings
from openai import APIConnectionError, APIStatusError, RateLimitError

from deepagents_lab.agent.graph import (
    _USAGE_ACCUMULATOR,
    _call_with_retry,
    _record_openai_usage,
    _snapshot_usage,
    create_callers_from_config,
)
from deepagents_lab.agent.store import AgentStore
from deepagents_lab.mineru import MinerUDocument
from deepagents_lab.web.api import (
    IngestRequest,
    _clean_toc_title,
    _cleanup_redundant_mineru_files,
    _extract_user_llm_config,
    _extract_user_mineru_token,
    _infer_toc_level,
    create_app,
)
from deepagents_lab.zilliz_store import PaperKnowledgeBase
from tests._tmp import TempDir

_ONE_PIXEL_PNG = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc`\x00\x00"
    b"\x00\x02\x00\x01H\xaf\xa4q\x00\x00\x00\x00IEND\xaeB`\x82"
)


class _FakeEmbeddings(Embeddings):
    """零网络假向量模型，用于测试 Zilliz + BM25 混合检索闭环。"""

    def _vec(self, text: str) -> list[float]:
        """将输入文本确定性映射为 4 维非零向量。

        参数：
            text：待编码文本。
        """
        lower = text.lower()
        return [
            1.0 if ("solar" in lower or "光伏" in lower) else 0.1,
            1.0 if ("architecture" in lower or "架构" in lower) else 0.1,
            1.0 if ("accuracy" in lower or "准确率" in lower) else 0.1,
            1.0 if ("conclusion" in lower or "结论" in lower) else 0.1,
        ]

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        """批量编码子块文本列表。

        参数：
            texts：子块正文列表。
        """
        return [self._vec(t) for t in texts]

    def embed_query(self, text: str) -> list[float]:
        """编码单条查询文本。

        参数：
            text：查询字符串。
        """
        return self._vec(text)


def _make_api_status_error(status_code: int, message: str = "err") -> APIStatusError:
    """构造指定 HTTP 状态码的 OpenAI APIStatusError 实例。

    参数：
        status_code：HTTP 响应状态码。
        message：错误提示文本。
    """
    request = httpx.Request("POST", "https://example.invalid/v1/chat/completions")
    response = httpx.Response(status_code=status_code, request=request)
    if status_code == 429:
        return RateLimitError(message, response=response, body=None)
    return APIStatusError(message, response=response, body=None)


def _create_sample_mineru_dir(root: Path) -> Path:
    """构造包含标题目录、插图裁图与虚拟 *_origin.pdf 的离线 MinerU 目录。

    参数：
        root：临时目录根路径。
    """
    root.mkdir(parents=True, exist_ok=True)
    images_dir = root / "images"
    images_dir.mkdir(parents=True, exist_ok=True)
    (images_dir / "fig_arch.png").write_bytes(_ONE_PIXEL_PNG)
    (root / "demo_origin.pdf").write_bytes(b"%PDF-1.4\n%fake-pdf\n%%EOF\n")
    (root / "secret.txt").write_text("do-not-leak", encoding="utf-8")

    pages = [
        [
            {
                "type": "title",
                "bbox": [80, 60, 720, 110],
                "content": {"level": 1, "title_content": [{"type": "text", "content": "1. 系统架构设计"}]},
            },
            {
                "type": "paragraph",
                "bbox": [80, 130, 900, 240],
                "content": {
                    "paragraph_content": [
                        {"type": "text", "content": "本文提出双流融合架构用于光伏功率预测，并在图 1 中给出结构图。"}
                    ]
                },
            },
            {
                "type": "image",
                "bbox": [120, 280, 880, 560],
                "content": {
                    "image_source": {"path": "images/fig_arch.png"},
                    "image_caption": [{"type": "text", "content": "图 1 双流融合架构图"}],
                },
            },
        ],
        [
            {
                "type": "title",
                "bbox": [80, 70, 620, 120],
                "content": {"level": 2, "title_content": [{"type": "text", "content": "2. 实验结论"}]},
            },
            {
                "type": "paragraph",
                "bbox": [80, 150, 900, 260],
                "content": {
                    "paragraph_content": [
                        {"type": "text", "content": "实验结果表明，所提架构在测试集上的预测准确率达到 96.4%。"}
                    ]
                },
            },
        ],
    ]
    (root / "demo_content_list_v2.json").write_text(
        json.dumps(pages, ensure_ascii=False),
        encoding="utf-8",
    )
    return root


class GuardrailAndWebApiTests(unittest.TestCase):
    """验证瞬态重试、旧库迁移、用量统计与纯 Zilliz FastAPI 后端全链路。"""

    def test_call_with_retry_transient_vs_client_errors(self) -> None:
        """瞬态连接/限流错误按指数退避重试后成功；400 客户端错误立即抛出不重试。"""
        attempts = {"count": 0}
        request = httpx.Request("POST", "https://example.invalid/v1/chat/completions")

        def flaky() -> str:
            attempts["count"] += 1
            if attempts["count"] == 1:
                raise APIConnectionError(request=request)
            if attempts["count"] == 2:
                raise _make_api_status_error(429, "rate limit")
            return "recovered"

        with patch("deepagents_lab.agent.graph.time.sleep") as mock_sleep:
            result = _call_with_retry(flaky, max_retries=2, base_delay=0.8)

        self.assertEqual(result, "recovered")
        self.assertEqual(attempts["count"], 3)
        self.assertEqual([call.args[0] for call in mock_sleep.call_args_list], [0.8, 1.6])

        bad_attempts = {"count": 0}

        def bad_request() -> str:
            bad_attempts["count"] += 1
            raise _make_api_status_error(400, "bad request")

        with patch("deepagents_lab.agent.graph.time.sleep") as mock_sleep:
            with self.assertRaises(APIStatusError):
                _call_with_retry(bad_request, max_retries=2, base_delay=0.8)

        self.assertEqual(bad_attempts["count"], 1)
        mock_sleep.assert_not_called()

    def test_record_openai_usage_tracks_cached_tokens_and_hit_rate(self) -> None:
        """验证 _record_openai_usage 与 _snapshot_usage 准确统计 cached_tokens 与命中率。"""
        acc = {
            "llm_calls": 2,
            "prompt_tokens": 0,
            "completion_tokens": 0,
            "total_tokens": 0,
            "cached_tokens": 0,
        }
        tok = _USAGE_ACCUMULATOR.set(acc)
        try:
            class _FakeDetails:
                cached_tokens = 1500

            class _FakeUsage:
                prompt_tokens = 2000
                completion_tokens = 300
                total_tokens = 2300
                prompt_tokens_details = _FakeDetails()

            class _FakeResp:
                usage = _FakeUsage()

            _record_openai_usage(_FakeResp())
            snap = _snapshot_usage()
        finally:
            _USAGE_ACCUMULATOR.reset(tok)

        self.assertEqual(snap["prompt_tokens"], 2000)
        self.assertEqual(snap["cached_tokens"], 1500)
        self.assertEqual(snap["cache_hit_rate"], 75.0)

    def test_clean_toc_title_and_infer_level(self) -> None:
        """验证目录清洗去除内联 HTML 标签、规范多级编号空格并正确推导缩进层级。"""
        self.assertEqual(_clean_toc_title("1) 数据预处理<sub>。</sub>"), "1) 数据预处理")
        self.assertEqual(_clean_toc_title("1. 1 分布式并网性能评估框架"), "1.1 分布式并网性能评估框架")
        self.assertEqual(_clean_toc_title("1. 系统架构设计"), "1. 系统架构设计")
        self.assertEqual(_clean_toc_title("4) 频率参数估计<sub>。</sub>"), "4) 频率参数估计")

        self.assertEqual(_infer_toc_level("0 引 言", 2), 1)
        self.assertEqual(_infer_toc_level("1 并网性能评估架构及实现", 2), 1)
        self.assertEqual(_infer_toc_level("1.1 分布式并网性能评估框架", 2), 2)
        self.assertEqual(_infer_toc_level("2.2.1 子方法", 2), 3)
        self.assertEqual(_infer_toc_level("1) 数据预处理", 2), 3)
        self.assertEqual(_infer_toc_level("5 参考文献", 2), 1)

    def test_cleanup_redundant_mineru_files_keeps_json_and_images(self) -> None:
        """验证解包后清理冗余 ZIP 与 PDF，同时完整保留 content_list_v2 与官方裁图。"""
        with TempDir() as tmp:
            tmp_path = Path(tmp)
            mineru_dir = _create_sample_mineru_dir(tmp_path / "p1-mineru")
            (mineru_dir / "p1_layout.pdf").write_bytes(b"%PDF-1.4\n%layout\n")
            zip_file = tmp_path / "p1-mineru.zip"
            zip_file.write_bytes(b"PK\x05\x06" + b"\x00" * 18)

            _cleanup_redundant_mineru_files(mineru_dir, zip_file)

            self.assertFalse(zip_file.exists())
            self.assertEqual(list(mineru_dir.glob("*.pdf")), [])
            self.assertEqual(len(list(mineru_dir.glob("*_content_list_v2.json"))), 1)
            self.assertTrue((mineru_dir / "images" / "fig_arch.png").is_file())

    def test_agent_store_migrates_legacy_runs_and_persists_usage(self) -> None:
        """旧版无 usage_json 列的 SQLite 库可自动迁移，并支持 usage 字典落盘读取。"""
        with TempDir() as tmp:
            db_path = Path(tmp) / "legacy_agent.sqlite3"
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
                CREATE TABLE runs (
                    run_id TEXT PRIMARY KEY,
                    thread_id TEXT NOT NULL,
                    status TEXT NOT NULL,
                    question TEXT NOT NULL,
                    resolved_question TEXT NOT NULL DEFAULT '',
                    trace_json TEXT NOT NULL DEFAULT '[]',
                    sent_images_json TEXT NOT NULL DEFAULT '[]',
                    error TEXT,
                    created_at TEXT NOT NULL,
                    finished_at TEXT
                );
                INSERT INTO threads VALUES ('thr_old', 'p1', NULL, 'old', '2026-01-01', '2026-01-01');
                INSERT INTO runs VALUES (
                    'run_old', 'thr_old', 'completed', 'hi', 'hi', '[]', '[]', NULL, '2026-01-01', '2026-01-01'
                );
                """
            )
            conn.commit()
            conn.close()

            with AgentStore(db_path) as store:
                old_run = store.get_run("run_old")
                self.assertEqual(old_run["usage"], {})

                new_run = store.start_run("thr_old", "new question")
                usage_payload = {
                    "duration_ms": 37,
                    "llm_calls": 3,
                    "prompt_tokens": 120,
                    "completion_tokens": 45,
                    "total_tokens": 165,
                }
                finished = store.finish_run(
                    new_run["run_id"],
                    status="completed",
                    usage=usage_payload,
                )
                self.assertEqual(finished["usage"], usage_payload)

            with AgentStore(db_path) as reopened:
                self.assertEqual(reopened.get_run(new_run["run_id"])["usage"], usage_payload)

    def test_zilliz_web_api_end_to_end(self) -> None:
        """端到端验证纯 Zilliz FastAPI 后端：静态页、目录、PDF/裁图安全、框选提问、标签恢复与中断。"""
        with TempDir() as tmp:
            tmp_path = Path(tmp)
            mineru_dir = _create_sample_mineru_dir(tmp_path / "demo_paper")
            doc = MinerUDocument(mineru_dir)
            embeddings = _FakeEmbeddings()

            kb = PaperKnowledgeBase(
                zilliz_uri=":memory:",
                meta_db_path=tmp_path / "kb_meta.sqlite3",
            )
            kb.ingest_paper(
                "demo_paper",
                mineru_dir,
                embeddings=embeddings,
            )
            store = AgentStore(tmp_path / "agent.sqlite3")

            def fake_planner(payload: dict[str, Any]) -> dict[str, Any]:
                anchor = payload.get("origin_anchor")
                obj_ids = [
                    obj["object_id"]
                    for obj in (anchor.get("matched_objects", []) if anchor else [])
                    if obj.get("object_id")
                ]
                return {
                    "route": "paper_qa",
                    "resolved_question": payload["question"],
                    "sub_queries": ["双流融合架构 准确率"],
                    "need_visual_ids": obj_ids,
                    "need_parent_ids": [],
                    "calculations": [],
                }

            def fake_reflector(_payload: dict[str, Any]) -> dict[str, Any]:
                return {"sufficient": True, "reason": "ok"}

            def fake_answerer(messages: list[dict[str, Any]]) -> str:
                user_text = ""
                for part in messages[-1].get("content", []):
                    if isinstance(part, dict) and part.get("type") == "text":
                        user_text += part.get("text", "")
                if "[E1]" in user_text:
                    return "图 1 展示了双流融合架构 [E1]。"
                return "已依据论文正文回答。"

            app = create_app(
                kb=kb,
                store=store,
                embeddings=embeddings,
                planner=fake_planner,
                reflector=fake_reflector,
                answerer=fake_answerer,
            )

            with TestClient(app) as client:
                # 1. 静态页面、健康检查与论文列表
                home = client.get("/")
                self.assertEqual(home.status_code, 200)
                self.assertIn("NeoRead", home.text)

                health = client.get("/api/health").json()
                self.assertEqual(health, {"status": "ok", "paper_count": 1})

                papers = client.get("/api/papers").json()["papers"]
                self.assertEqual(len(papers), 1)
                self.assertEqual(papers[0]["paper_id"], "demo_paper")
                self.assertEqual(papers[0]["annotation_count"], 0)

                # 2. 目录 TOC、PDF 流式下载与裁图路径安全校验
                toc = client.get("/api/papers/demo_paper/toc").json()
                self.assertEqual(len(toc), 2)
                self.assertEqual(toc[0]["title"], "1. 系统架构设计")
                self.assertEqual(toc[0]["pdf_page"], 1)
                self.assertEqual(toc[1]["pdf_page"], 2)

                pdf_resp = client.get("/api/papers/demo_paper/pdf")
                self.assertEqual(pdf_resp.status_code, 200)
                self.assertEqual(pdf_resp.headers["content-type"], "application/pdf")
                self.assertTrue(pdf_resp.content.startswith(b"%PDF-1.4"))

                self.assertEqual(
                    client.get("/api/papers/demo_paper/crop", params={"path": "../secret.txt"}).status_code,
                    400,
                )
                self.assertEqual(
                    client.get("/api/papers/demo_paper/crop", params={"path": "images/../secret.txt"}).status_code,
                    400,
                )
                self.assertEqual(
                    client.get("/api/papers/demo_paper/crop", params={"path": "other/fig.png"}).status_code,
                    400,
                )
                self.assertEqual(
                    client.get("/api/papers/demo_paper/crop", params={"path": "images/missing.png"}).status_code,
                    404,
                )

                # 3. 框选建标签提问 → 预览返回的裁图 URL → 恢复原会话 → 同标签跨页续聊
                ask_resp = client.post(
                    "/api/papers/demo_paper/ask",
                    json={
                        "question": "这个框里的结构图讲了什么？",
                        "region": {"pdf_page": 1, "bbox": [120, 280, 880, 560]},
                        "selected_text": "图 1 双流融合架构图",
                    },
                )
                self.assertEqual(ask_resp.status_code, 200)
                ask_data = ask_resp.json()
                self.assertTrue(ask_data["annotation_id"])
                self.assertTrue(ask_data["thread_id"])
                self.assertIn("E1", ask_data["citation_targets"])
                self.assertGreaterEqual(ask_data["usage"]["llm_calls"], 3)
                self.assertGreaterEqual(ask_data["usage"]["duration_ms"], 0)
                self.assertEqual(ask_data["usage"]["total_tokens"], 0)

                sent_images = ask_data["sent_images"]
                self.assertEqual(len(sent_images), 1)
                crop_url = sent_images[0]["url"]
                crop_resp = client.get(crop_url)
                self.assertEqual(crop_resp.status_code, 200)
                self.assertTrue(crop_resp.content.startswith(b"\x89PNG"))

                # 4. 恢复标签会话（不重跑模型）
                ann_id = ask_data["annotation_id"]
                reopened = client.get(f"/api/annotations/{ann_id}").json()
                self.assertEqual(reopened["thread_id"], ask_data["thread_id"])
                self.assertEqual(len(reopened["messages"]), 2)

                # 5. 同标签跨页续聊
                followup = client.post(
                    "/api/papers/demo_paper/ask",
                    json={
                        "question": "第 2 页实验结论的准确率是多少？",
                        "annotation_id": ann_id,
                    },
                )
                self.assertEqual(followup.status_code, 200)
                followup_data = followup.json()
                self.assertEqual(followup_data["thread_id"], ask_data["thread_id"])

                threads = client.get("/api/papers/demo_paper/threads").json()["threads"]
                self.assertEqual(len(threads), 1)
                thread_detail = client.get(f"/api/threads/{ask_data['thread_id']}").json()
                self.assertEqual(len(thread_detail["messages"]), 4)

                # 6. 显式中断遗留 running 轮次
                dangling = store.start_run(ask_data["thread_id"], "interrupted question")
                int_resp = client.post(
                    f"/api/runs/{dangling['run_id']}/interrupt",
                    json={"error": "user cancelled"},
                )
                self.assertEqual(int_resp.status_code, 200)
                self.assertEqual(int_resp.json()["status"], "interrupted")

            store.close()
            kb.close()

    def test_async_ingest_and_job_status_completed_and_failed(self) -> None:
        """离线验证异步 PDF 解析入库接口：202 入队、阶段推进至 completed、论文列表可见及异常落为 failed。"""
        with TempDir() as tmp:
            tmp_path = Path(tmp)
            pdf_file = tmp_path / "new_paper.pdf"
            pdf_file.write_bytes(b"%PDF-1.4\n%fake\n")
            parsed_dir = _create_sample_mineru_dir(tmp_path / "parsed_out")

            kb = PaperKnowledgeBase(
                zilliz_uri=":memory:",
                meta_db_path=tmp_path / "kb_meta.sqlite3",
            )
            store = AgentStore(tmp_path / "agent.sqlite3")
            embeddings = _FakeEmbeddings()

            def fake_parse(paper_id: str, pdf_path: Path, _out_dir: Path) -> Path:
                if paper_id == "bad_paper":
                    raise RuntimeError("模拟 MinerU 解析失败（不含敏感信息）")
                self.assertEqual(pdf_path, pdf_file.resolve())
                return parsed_dir

            def fake_enrich(_doc: MinerUDocument, _cache_path: Path) -> dict[str, str]:
                return {"p1-b2": "双流融合网络架构图摘要"}

            app = create_app(
                kb=kb,
                store=store,
                embeddings=embeddings,
                planner=lambda p: {"route": "chitchat", "resolved_question": p["question"]},
                reflector=lambda _p: {"sufficient": True},
                answerer=lambda _m: "ok",
                parse_pdf=fake_parse,
                enrich_paper=fake_enrich,
                ingest_output_dir=tmp_path / "out",
                allowed_ingest_dirs=[tmp_path],
            )

            with TestClient(app) as client:
                # 1. 参数校验：空 paper_id 或不存在的 PDF 返回 400；未知 job_id 返回 404
                self.assertEqual(
                    client.post("/api/papers/ingest", json={"paper_id": "  ", "pdf_path": str(pdf_file)}).status_code,
                    400,
                )
                self.assertEqual(
                    client.post("/api/papers/ingest", json={"paper_id": "p_missing", "pdf_path": str(tmp_path / "no.pdf")}).status_code,
                    400,
                )
                self.assertEqual(client.get("/api/jobs/job_not_exists").status_code, 404)

                # 2. 正常异步入库：立即返回 202，后台推进至 completed 且 GET /api/papers 可查到新论文
                resp = client.post(
                    "/api/papers/ingest",
                    json={"paper_id": "async_paper", "pdf_path": str(pdf_file), "run_enrich": True, "use_vector": True},
                )
                self.assertEqual(resp.status_code, 202)
                body = resp.json()
                self.assertEqual(body["paper_id"], "async_paper")
                self.assertEqual(body["status"], "queued")
                job_id = body["job_id"]

                final_job: dict[str, Any] = {}
                for _ in range(50):
                    final_job = client.get(f"/api/jobs/{job_id}").json()
                    if final_job["status"] in ("completed", "failed"):
                        break
                    time.sleep(0.05)
                self.assertEqual(final_job["status"], "completed")
                self.assertEqual(final_job["stage"], "completed")
                self.assertEqual(final_job["progress"], 100)
                self.assertIsNone(final_job["error"])
                self.assertEqual(final_job["mineru_dir"], str(parsed_dir.resolve()))

                papers = client.get("/api/papers").json()["papers"]
                self.assertTrue(any(p["paper_id"] == "async_paper" for p in papers))

                # 3. 异常路径：解析抛错时任务状态安全落为 failed
                fail_resp = client.post(
                    "/api/papers/ingest",
                    json={"paper_id": "bad_paper", "pdf_path": str(pdf_file)},
                )
                self.assertEqual(fail_resp.status_code, 202)
                fail_job_id = fail_resp.json()["job_id"]
                fail_job: dict[str, Any] = {}
                for _ in range(50):
                    fail_job = client.get(f"/api/jobs/{fail_job_id}").json()
                    if fail_job["status"] in ("completed", "failed"):
                        break
                    time.sleep(0.05)
                self.assertEqual(fail_job["status"], "failed")
                self.assertEqual(fail_job["stage"], "failed")
                self.assertIn("RuntimeError", fail_job["error"] or "")

            store.close()
            kb.close()

    def test_default_parse_pdf_accepts_mineru_api_token_and_reuses_existing_dir(self) -> None:
        """验证默认解析逻辑同时兼容 `.env` 中的 `MINERU_API_TOKEN`，并在已有解包目录时直接复用。"""
        with TempDir() as tmp:
            tmp_path = Path(tmp)
            env_path = tmp_path / ".env"
            env_path.write_text("MINERU_API_TOKEN=fake-mineru-token\n", encoding="utf-8")
            pdf_file = tmp_path / "token_paper.pdf"
            pdf_file.write_bytes(b"%PDF-1.4\n%fake\n")
            parsed_dir = _create_sample_mineru_dir(tmp_path / "sample_parsed")

            kb = PaperKnowledgeBase(
                zilliz_uri=":memory:",
                meta_db_path=tmp_path / "kb_meta.sqlite3",
            )
            store = AgentStore(tmp_path / "agent.sqlite3")
            embeddings = _FakeEmbeddings()
            out_dir = tmp_path / "out"

            def fake_unpack(_zip_path: Path, output_dir: Path) -> None:
                import shutil
                shutil.copytree(parsed_dir, output_dir)

            app = create_app(
                kb=kb,
                store=store,
                embeddings=embeddings,
                planner=lambda p: {"route": "chitchat", "resolved_question": p["question"]},
                reflector=lambda _p: {"sufficient": True},
                answerer=lambda _m: "ok",
                enrich_paper=lambda _doc, _cache: {"p1-b2": "双流融合网络架构图摘要"},
                env_file=env_path,
                ingest_output_dir=out_dir,
                allowed_ingest_dirs=[tmp_path],
            )

            with (
                patch("deepagents_lab.web.api.mineru_submit", return_value="batch_123") as mock_submit,
                patch("deepagents_lab.web.api.mineru_download") as mock_download,
                patch("deepagents_lab.web.api.unpack_result", side_effect=fake_unpack) as mock_unpack,
                TestClient(app) as client,
            ):
                resp = client.post(
                    "/api/papers/ingest",
                    json={"paper_id": "token_paper", "pdf_path": str(pdf_file)},
                )
                self.assertEqual(resp.status_code, 202)
                job_id = resp.json()["job_id"]
                final_job: dict[str, Any] = {}
                for _ in range(50):
                    final_job = client.get(f"/api/jobs/{job_id}").json()
                    if final_job["status"] in ("completed", "failed"):
                        break
                    time.sleep(0.05)

                self.assertEqual(final_job["status"], "completed")
                mock_submit.assert_called_once_with(pdf_file.resolve(), "fake-mineru-token")
                mock_download.assert_called_once()
                mock_unpack.assert_called_once()

                # 二次重试同一 paper_id 时，已有 *-mineru 目录应直接复用，不再重复调 MinerU
                mock_submit.reset_mock()
                resp2 = client.post(
                    "/api/papers/ingest",
                    json={"paper_id": "token_paper", "pdf_path": str(pdf_file)},
                )
                self.assertEqual(resp2.status_code, 202)
                job_id2 = resp2.json()["job_id"]
                for _ in range(50):
                    final_job2 = client.get(f"/api/jobs/{job_id2}").json()
                    if final_job2["status"] in ("completed", "failed"):
                        break
                    time.sleep(0.05)
                self.assertEqual(final_job2["status"], "completed")
                mock_submit.assert_not_called()

            store.close()
            kb.close()

    def test_byok_config_factory_and_header_extraction(self) -> None:
        """离线验证 create_callers_from_config 校验与 BYOK 请求头解析（完整、残缺 400、空头）。"""
        from types import SimpleNamespace
        from fastapi import HTTPException

        with self.assertRaises(ValueError):
            create_callers_from_config("", "https://example.invalid/v1", "m1")
        with self.assertRaises(ValueError):
            create_callers_from_config("k1", "   ", "m1")
        with self.assertRaises(ValueError):
            create_callers_from_config("k1", "https://example.invalid/v1", "")

        client, planner, reflector, answerer = create_callers_from_config(
            "sk-test-only", "https://example.invalid/v1", "test-model", timeout=10.0
        )
        try:
            self.assertTrue(callable(planner))
            self.assertTrue(callable(reflector))
            self.assertTrue(callable(answerer))
        finally:
            client.close()

        # 空头
        empty_req = SimpleNamespace(headers={})
        self.assertIsNone(_extract_user_llm_config(empty_req))  # type: ignore[arg-type]
        self.assertIsNone(_extract_user_mineru_token(empty_req))  # type: ignore[arg-type]

        # 残缺头 -> 400
        partial_req = SimpleNamespace(headers={"X-User-LLM-Api-Key": "sk-only"})
        with self.assertRaises(HTTPException) as ctx:
            _extract_user_llm_config(partial_req)  # type: ignore[arg-type]
        self.assertEqual(ctx.exception.status_code, 400)

        # 完整头
        full_req = SimpleNamespace(
            headers={
                "X-User-LLM-Api-Key": " sk-user ",
                "X-User-LLM-Base-Url": " https://user.invalid/v1 ",
                "X-User-LLM-Model": " user-vlm ",
                "X-User-Mineru-Token": " mineru-user-tok ",
            }
        )
        self.assertEqual(
            _extract_user_llm_config(full_req),  # type: ignore[arg-type]
            ("sk-user", "https://user.invalid/v1", "user-vlm"),
        )
        self.assertEqual(_extract_user_mineru_token(full_req), "mineru-user-tok")  # type: ignore[arg-type]

    def test_byok_mineru_token_overrides_env_in_ingest(self) -> None:
        """离线验证透传 X-User-Mineru-Token 时 _default_parse_pdf 优先使用用户 Token 而非 .env。"""
        from types import SimpleNamespace

        with TempDir() as tmp:
            tmp_path = Path(tmp)
            env_path = tmp_path / ".env"
            env_path.write_text("MINERU_API_TOKEN=env-fallback-token\n", encoding="utf-8")
            pdf_file = tmp_path / "byok.pdf"
            pdf_file.write_bytes(b"%PDF-1.4\n%byok\n")
            out_dir = tmp_path / "out"
            parsed_dir = _create_sample_mineru_dir(out_dir / "byok_paper-mineru")

            kb = PaperKnowledgeBase(
                zilliz_uri=":memory:",
                meta_db_path=tmp_path / "kb_meta.sqlite3",
            )
            store = AgentStore(tmp_path / "agent.sqlite3")
            used_tokens: list[str] = []

            def fake_submit(_pdf: Path, token: str) -> str:
                used_tokens.append(token)
                return "batch-byok"

            def fake_download(_batch_id: str, token: str, _zip_path: Path) -> None:
                used_tokens.append(token)

            app = create_app(
                kb=kb,
                store=store,
                embeddings=_FakeEmbeddings(),
                planner=lambda p: {"route": "chitchat", "resolved_question": p["question"]},
                reflector=lambda _p: {"sufficient": True},
                answerer=lambda _m: "ok",
                env_file=env_path,
                ingest_output_dir=out_dir,
                allowed_ingest_dirs=[tmp_path],
            )
            routes = {r.path: r.endpoint for r in app.routes if hasattr(r, "path")}

            # 删除预建目录，让 _default_parse_pdf 走 submit/download 路径
            import shutil
            shutil.rmtree(parsed_dir)

            def fake_unpack(_zip: Path, target_dir: Path) -> MinerUDocument:
                _create_sample_mineru_dir(target_dir)
                return MinerUDocument(target_dir)

            with (
                patch("deepagents_lab.web.api.mineru_submit", side_effect=fake_submit),
                patch("deepagents_lab.web.api.mineru_download", side_effect=fake_download),
                patch("deepagents_lab.web.api.unpack_result", side_effect=fake_unpack),
            ):
                fake_req = SimpleNamespace(
                    headers={"X-User-Mineru-Token": "user-header-mineru-tok"}
                )
                resp = routes["/api/papers/ingest"](
                    IngestRequest(
                        paper_id="byok_paper",
                        pdf_path=str(pdf_file),
                        run_enrich=False,
                        use_vector=True,
                    ),
                    fake_req,
                )
                self.assertEqual(resp.status_code, 202)
                job_id = json.loads(resp.body)["job_id"]
                final_job: dict[str, Any] = {}
                for _ in range(50):
                    final_job = routes["/api/jobs/{job_id}"](job_id)
                    if final_job["status"] in ("completed", "failed"):
                        break
                    time.sleep(0.05)

            self.assertEqual(final_job["status"], "completed")
            self.assertEqual(used_tokens, ["user-header-mineru-tok", "user-header-mineru-tok"])
            store.close()
            kb.close()

    def test_strict_byok_mode_rejects_missing_headers(self) -> None:
        """离线验证开启严格 BYOK 模式（REQUIRE_USER_BYOK=true）时，未传用户头直接返回 401 拒绝回退 .env。"""
        from types import SimpleNamespace
        from fastapi import HTTPException
        from deepagents_lab.web.api import AskRequest

        with TempDir() as tmp:
            tmp_path = Path(tmp)
            env_path = tmp_path / ".env"
            env_path.write_text("REQUIRE_USER_BYOK=true\n", encoding="utf-8")
            pdf_file = tmp_path / "strict.pdf"
            pdf_file.write_bytes(b"%PDF-1.4\n%strict\n")

            kb = PaperKnowledgeBase(
                zilliz_uri=":memory:",
                meta_db_path=tmp_path / "kb_meta.sqlite3",
            )
            store = AgentStore(tmp_path / "agent.sqlite3")
            app = create_app(
                kb=kb,
                store=store,
                embeddings=_FakeEmbeddings(),
                planner=lambda p: {"route": "chitchat", "resolved_question": p["question"]},
                reflector=lambda _p: {"sufficient": True},
                answerer=lambda _m: "ok",
                env_file=env_path,
            )
            routes = {r.path: r.endpoint for r in app.routes if hasattr(r, "path")}
            empty_req = SimpleNamespace(headers={})

            # 1) 问答 / 流式问答 / 压缩接口缺少 X-User-LLM-* 直接 401
            for path, arg1, arg2 in (
                ("/api/papers/{paper_id}/ask", "demo", AskRequest(question="hi")),
                ("/api/papers/{paper_id}/ask/stream", "demo", AskRequest(question="hi")),
                ("/api/threads/{thread_id}/compact", "thr_x", None),
            ):
                with self.assertRaises(HTTPException) as ctx:
                    if arg2 is not None:
                        routes[path](arg1, arg2, empty_req)
                    else:
                        routes[path](arg1, empty_req)
                self.assertEqual(ctx.exception.status_code, 401)

            # 2) 入库接口缺少 X-User-Mineru-Token 或 run_enrich=True 缺少 X-User-LLM-* 直接 401
            with self.assertRaises(HTTPException) as ctx_mineru:
                routes["/api/papers/ingest"](
                    IngestRequest(paper_id="p_strict", pdf_path=str(pdf_file), run_enrich=False),
                    empty_req,
                )
            self.assertEqual(ctx_mineru.exception.status_code, 401)

            with self.assertRaises(HTTPException) as ctx_llm:
                routes["/api/papers/ingest"](
                    IngestRequest(paper_id="p_strict", pdf_path=str(pdf_file), run_enrich=True),
                    SimpleNamespace(headers={"X-User-Mineru-Token": "tok-only"}),
                )
            self.assertEqual(ctx_llm.exception.status_code, 401)

            store.close()
            kb.close()

    def test_startup_degrades_when_zilliz_unavailable(self) -> None:
        """验证 Zilliz 连接失败时服务仍能启动，健康检查返回 503 降级状态。"""
        with TempDir() as tmp:
            store = AgentStore(":memory:")

            def fake_planner(payload: dict[str, Any]) -> dict[str, Any]:
                """最小规划器，仅供启动测试使用。"""
                question = str(payload.get("question") or "")
                return {
                    "route": "paper_qa",
                    "resolved_question": question,
                    "sub_queries": [],
                    "need_visual_ids": [],
                    "need_parent_ids": [],
                    "calculations": [],
                }

            def fake_reflector(_payload: dict[str, Any]) -> dict[str, Any]:
                """最小反思器，仅供启动测试使用。"""
                return {"sufficient": True}

            def fake_answerer(_messages: list[dict[str, Any]]) -> str:
                """最小回答器，仅供启动测试使用。"""
                return "ok"

            app = create_app(
                store=store,
                planner=fake_planner,
                reflector=fake_reflector,
                answerer=fake_answerer,
                zilliz_uri="http://127.0.0.1:19530",
                db_path=Path(tmp) / "agent.sqlite3",
                use_vector=False,
                env_file=Path(tmp) / "missing.env",
            )
            with patch(
                "deepagents_lab.web.api.PaperKnowledgeBase",
                side_effect=RuntimeError("connection refused"),
            ):
                with patch.dict("os.environ", {"PAPER_READER_KB_RETRIES": "1"}):
                    with TestClient(app) as client:
                        health = client.get("/api/health")
                        self.assertEqual(health.status_code, 503)
                        body = health.json()
                        self.assertEqual(body["status"], "degraded")
                        self.assertIn("connection refused", body["kb_error"])

                        papers = client.get("/api/papers")
                        self.assertEqual(papers.status_code, 503)
                        self.assertIn("Zilliz", papers.json()["detail"])
            store.close()

    def test_internal_token_middleware_protects_api_except_health(self) -> None:
        """验证配置 internal_token 后，除 /api/health 外所有 /api/* 均强制校验 X-Internal-Token。"""
        kb = PaperKnowledgeBase(
            zilliz_uri=":memory:",
            meta_db_path=":memory:",
        )
        store = AgentStore(":memory:")
        app = create_app(
            kb=kb,
            store=store,
            planner=lambda _p: {"route": "chitchat"},
            reflector=lambda _p: {"sufficient": True},
            answerer=lambda _m: "ok",
            use_vector=False,
            internal_token="secret-internal-token-123",
        )
        with TestClient(app) as client:
            self.assertEqual(client.get("/api/health").status_code, 200)
            self.assertEqual(client.get("/api/papers").status_code, 401)
            self.assertEqual(
                client.get("/api/papers", headers={"X-Internal-Token": "wrong"}).status_code,
                401,
            )
            self.assertEqual(
                client.get(
                    "/api/papers",
                    headers={"X-Internal-Token": "secret-internal-token-123"},
                ).status_code,
                200,
            )
        store.close()
        kb.close()

    def test_ingest_rejects_paths_outside_allowed_roots(self) -> None:
        """验证 /api/papers/ingest 严格拒绝白名单目录之外的 pdf_path 和 mineru_dir（防路径遍历）。"""
        with TempDir() as tmp:
            tmp_path = Path(tmp)
            allowed_dir = tmp_path / "allowed"
            outside_dir = tmp_path / "outside"
            allowed_dir.mkdir(parents=True, exist_ok=True)
            outside_dir.mkdir(parents=True, exist_ok=True)
            outside_pdf = outside_dir / "leak.pdf"
            outside_pdf.write_bytes(b"%PDF-1.4\n")

            kb = PaperKnowledgeBase(
                zilliz_uri=":memory:",
                meta_db_path=":memory:",
            )
            store = AgentStore(":memory:")
            app = create_app(
                kb=kb,
                store=store,
                planner=lambda _p: {"route": "chitchat"},
                reflector=lambda _p: {"sufficient": True},
                answerer=lambda _m: "ok",
                use_vector=False,
                ingest_output_dir=allowed_dir,
                allowed_ingest_dirs=[allowed_dir],
            )
            with TestClient(app) as client:
                resp_pdf = client.post(
                    "/api/papers/ingest",
                    json={"paper_id": "p_escape", "pdf_path": str(outside_pdf)},
                )
                self.assertEqual(resp_pdf.status_code, 400)
                self.assertIn("白名单", resp_pdf.json()["detail"])

                resp_dir = client.post(
                    "/api/papers/ingest",
                    json={"paper_id": "p_escape_dir", "mineru_dir": str(outside_dir)},
                )
                self.assertEqual(resp_dir.status_code, 400)
                self.assertIn("白名单", resp_dir.json()["detail"])
            store.close()
            kb.close()

    def test_a19_fast_ingest_pending_count_enrich_singleflight_and_safe_hot_update(self) -> None:
        """覆盖 A19 核心链路：主入库 run_enrich=False 返回 pending_enrich_count、enrich 单飞幂等、重刷判定与 Zilliz 安全热更新。"""
        with TempDir() as tmp:
            tmp_path = Path(tmp)
            parsed_dir = _create_sample_mineru_dir(tmp_path / "p_a19_mineru")
            kb = PaperKnowledgeBase(
                zilliz_uri=":memory:",
                meta_db_path=tmp_path / "kb_meta.sqlite3",
            )
            store = AgentStore(tmp_path / "agent.sqlite3")
            embeddings = _FakeEmbeddings()

            enrich_gate = threading.Event()
            enrich_started = threading.Event()
            enrich_mode = {"kind": "skip_reindex"}
            reindex_calls: list[str] = []
            orig_commit = kb.commit_ingest

            def spy_commit(prepared, *, preserve_on_upsert_error=False):
                reindex_calls.append(f"{prepared.paper_id}:{preserve_on_upsert_error}")
                return orig_commit(prepared, preserve_on_upsert_error=preserve_on_upsert_error)

            def fake_enrich(doc: MinerUDocument, cache_path: Path):
                enrich_started.set()
                enrich_gate.wait(timeout=3.0)
                if enrich_mode["kind"] == "skip_reindex":
                    return {}, {
                        "total": 1,
                        "cached": 0,
                        "newly_enriched": 0,
                        "skipped": 1,
                        "aborted": True,
                        "abort_reason_code": "vision_unsupported",
                        "warning": "模型不支持图片理解",
                    }
                if enrich_mode["kind"] == "cached_complete_must_reindex":
                    # 模拟缓存已全齐（newly_enriched=0, skipped=0, aborted=False），必须重刷索引
                    from deepagents_lab.object_extract import iter_objects
                    all_summaries = {r["source_block_id"]: "缓存完整摘要" for r in iter_objects(doc)}
                    return all_summaries, {
                        "total": len(all_summaries),
                        "cached": len(all_summaries),
                        "newly_enriched": 0,
                        "skipped": 0,
                        "aborted": False,
                        "abort_reason_code": None,
                        "warning": None,
                    }
                # 旧签名兼容：直接返回 dict
                from deepagents_lab.object_extract import iter_objects
                return {r["source_block_id"]: "旧签名摘要" for r in iter_objects(doc)}

            app = create_app(
                kb=kb,
                store=store,
                embeddings=embeddings,
                planner=lambda _p: {"route": "chitchat"},
                reflector=lambda _p: {"sufficient": True},
                answerer=lambda _m: "ok",
                enrich_paper=fake_enrich,  # type: ignore[arg-type]
                ingest_output_dir=tmp_path,
                allowed_ingest_dirs=[tmp_path],
            )
            with patch.object(kb, "commit_ingest", side_effect=spy_commit), TestClient(app) as client:
                # 1) 主入库 run_enrich=False 秒进 completed，返回 pending_enrich_count > 0
                resp = client.post(
                    "/api/papers/ingest",
                    json={
                        "paper_id": "p_a19",
                        "mineru_dir": str(parsed_dir),
                        "run_enrich": False,
                        "use_vector": True,
                    },
                )
                self.assertEqual(resp.status_code, 202)
                job_id = resp.json()["job_id"]
                job: dict[str, Any] = {}
                for _ in range(50):
                    job = client.get(f"/api/jobs/{job_id}").json()
                    if job["status"] in ("completed", "failed"):
                        break
                    time.sleep(0.05)
                self.assertEqual(job["status"], "completed")
                self.assertGreater(job["pending_enrich_count"], 0)
                self.assertEqual(len(reindex_calls), 1)

                # 2) 发起后台增强并验证 active_paper_jobs 单飞幂等 + newly_enriched==0 & skipped>0 跳过重刷
                enrich_resp1 = client.post("/api/papers/p_a19/enrich")
                self.assertEqual(enrich_resp1.status_code, 202)
                e_job_id = enrich_resp1.json()["job_id"]
                self.assertTrue(enrich_started.wait(timeout=2.0))

                # 运行中再次请求 enrich 或 ingest，必须幂等返回同一个 active job_id
                enrich_resp2 = client.post("/api/papers/p_a19/enrich")
                self.assertEqual(enrich_resp2.status_code, 202)
                self.assertEqual(enrich_resp2.json()["job_id"], e_job_id)

                enrich_gate.set()
                e_job: dict[str, Any] = {}
                for _ in range(50):
                    e_job = client.get(f"/api/jobs/{e_job_id}").json()
                    if e_job["status"] in ("completed", "failed"):
                        break
                    time.sleep(0.05)
                self.assertEqual(e_job["status"], "completed")
                self.assertEqual(e_job["abort_reason_code"], "vision_unsupported")
                self.assertEqual(e_job["warning"], "模型不支持图片理解")
                # 跳过了重刷索引，commit_ingest 次数仍为 1
                self.assertEqual(len(reindex_calls), 1)

                # 3) 缓存已全齐（newly_enriched==0 && skipped==0 && not aborted），必须重刷索引
                enrich_mode["kind"] = "cached_complete_must_reindex"
                enrich_resp3 = client.post("/api/papers/p_a19/enrich")
                self.assertEqual(enrich_resp3.status_code, 202)
                e_job_id3 = enrich_resp3.json()["job_id"]
                e_job3: dict[str, Any] = {}
                for _ in range(50):
                    e_job3 = client.get(f"/api/jobs/{e_job_id3}").json()
                    if e_job3["status"] in ("completed", "failed"):
                        break
                    time.sleep(0.05)
                self.assertEqual(e_job3["status"], "completed")
                self.assertIsNone(e_job3["warning"])
                self.assertEqual(e_job3["pending_enrich_count"], 0)
                self.assertEqual(len(reindex_calls), 2)
                self.assertEqual(reindex_calls[-1], "p_a19:True")

                # 4) 验证 Zilliz 安全热更新：upsert 失败时旧向量 100% 保留不被提前清空
                before_count = kb._client.count(kb.collection_name)
                self.assertGreater(before_count, 0)
                prepared = kb.prepare_ingest("p_a19", parsed_dir, embeddings=embeddings)
                with patch.object(kb._client, "upsert", side_effect=RuntimeError("zilliz network timeout")):
                    with self.assertRaises(RuntimeError):
                        kb.commit_ingest(prepared, preserve_on_upsert_error=True)
                self.assertEqual(kb._client.count(kb.collection_name), before_count)

                # 5) 验证旧签名 ctx.enrich_paper（直接返回 dict）向后兼容
                enrich_mode["kind"] = "legacy_dict"
                enrich_resp4 = client.post("/api/papers/p_a19/enrich")
                self.assertEqual(enrich_resp4.status_code, 202)
                e_job_id4 = enrich_resp4.json()["job_id"]
                e_job4: dict[str, Any] = {}
                for _ in range(50):
                    e_job4 = client.get(f"/api/jobs/{e_job_id4}").json()
                    if e_job4["status"] in ("completed", "failed"):
                        break
                    time.sleep(0.05)
                self.assertEqual(e_job4["status"], "completed")
                self.assertIsNone(e_job4["warning"])
                self.assertEqual(e_job4["pending_enrich_count"], 0)

            store.close()
            kb.close()

    def test_ask_thread_and_annotation_with_override_region(self) -> None:
        """验证 Web API 续聊同时携带 thread_id/annotation_id 与 region 时临时覆盖锚点、保留历史、不改原标签，非法坐标返回 400。"""
        with TempDir() as tmp:
            tmp_path = Path(tmp)
            mineru_dir = _create_sample_mineru_dir(tmp_path / "demo_paper_override")
            embeddings = _FakeEmbeddings()
            kb = PaperKnowledgeBase(
                zilliz_uri=":memory:",
                meta_db_path=tmp_path / "kb_meta.sqlite3",
            )
            kb.ingest_paper("demo_paper", mineru_dir, embeddings=embeddings)
            store = AgentStore(tmp_path / "agent.sqlite3")
            seen_anchors: list[dict[str, Any] | None] = []
            seen_history_lens: list[int] = []

            def fake_planner(payload: dict[str, Any]) -> dict[str, Any]:
                seen_anchors.append(payload.get("origin_anchor"))
                seen_history_lens.append(len(payload.get("history") or []))
                return {
                    "route": "paper_qa",
                    "resolved_question": payload["question"],
                    "sub_queries": ["双流融合架构 准确率"],
                    "need_visual_ids": [],
                    "need_parent_ids": [],
                    "calculations": [],
                }

            app = create_app(
                kb=kb,
                store=store,
                embeddings=embeddings,
                planner=fake_planner,
                reflector=lambda _p: {"sufficient": True, "reason": "ok"},
                answerer=lambda _m: "已依据当前上下文回答。",
            )

            with TestClient(app) as client:
                # 1) 先在第 1 页创建原始选区标签
                first = client.post(
                    "/api/papers/demo_paper/ask",
                    json={
                        "question": "解释第 1 页图 1",
                        "region": {"pdf_page": 1, "bbox": [120, 280, 880, 560]},
                        "selected_text": "图 1 双流融合架构图",
                    },
                )
                self.assertEqual(first.status_code, 200)
                first_data = first.json()
                ann_id = first_data["annotation_id"]
                thread_id = first_data["thread_id"]

                # 2) thread_id + 第 2 页临时 region 续聊
                via_thread = client.post(
                    "/api/papers/demo_paper/ask",
                    json={
                        "question": "结合第 2 页结论段说明准确率",
                        "thread_id": thread_id,
                        "region": {"pdf_page": 2, "bbox": [80, 150, 900, 260]},
                        "selected_text": "96.4%",
                    },
                )
                self.assertEqual(via_thread.status_code, 200)
                vt_data = via_thread.json()
                self.assertEqual(vt_data["thread_id"], thread_id)
                self.assertEqual(vt_data["annotation_id"], ann_id)
                self.assertEqual(vt_data["origin_anchor"]["region"]["pdf_page"], 2)
                self.assertEqual(vt_data["origin_anchor"]["selected_text"], "96.4%")
                self.assertEqual(seen_history_lens[-1], 2)
                self.assertIsNotNone(seen_anchors[-1])
                self.assertEqual(seen_anchors[-1]["region"]["pdf_page"], 2)  # type: ignore[index]

                # 3) annotation_id + 第 2 页临时 region 续聊
                via_ann = client.post(
                    "/api/papers/demo_paper/ask",
                    json={
                        "question": "再核对一下这段文字",
                        "annotation_id": ann_id,
                        "region": {"pdf_page": 2, "bbox": [80, 70, 620, 120]},
                        "selected_text": "2. 实验结论",
                    },
                )
                self.assertEqual(via_ann.status_code, 200)
                va_data = via_ann.json()
                self.assertEqual(va_data["thread_id"], thread_id)
                self.assertEqual(va_data["origin_anchor"]["region"]["pdf_page"], 2)
                self.assertEqual(seen_history_lens[-1], 4)

                # 4) 原持久化标签坐标与选中文本保持不变
                opened = client.get(f"/api/annotations/{ann_id}").json()
                self.assertEqual(opened["annotation"]["pdf_page"], 1)
                self.assertEqual(opened["annotation"]["bbox"], [120.0, 280.0, 880.0, 560.0])
                self.assertEqual(opened["annotation"]["selected_text"], "图 1 双流融合架构图")
                self.assertEqual(len(opened["messages"]), 6)

                # 5) 续聊传非法 bbox 时，同步与 SSE 入口均直接返回 HTTP 400
                bad_sync = client.post(
                    "/api/papers/demo_paper/ask",
                    json={
                        "question": "非法坐标",
                        "thread_id": thread_id,
                        "region": {"pdf_page": 2, "bbox": [900, 500, 100, 200]},
                    },
                )
                self.assertEqual(bad_sync.status_code, 400)

                bad_stream = client.post(
                    "/api/papers/demo_paper/ask/stream",
                    json={
                        "question": "非法坐标",
                        "annotation_id": ann_id,
                        "region": {"pdf_page": 2, "bbox": [100, 200, 1200, 500]},
                    },
                )
                self.assertEqual(bad_stream.status_code, 400)

            store.close()
            kb.close()

    def test_region_crops_orthogonal_persisted_guarded_and_cleaned(self) -> None:
        """验证独立 region_crops 契约：不占 3 张贴图配额、防 visual_direct/clarify、不破坏前缀、落盘鉴权预览与级联清理。"""
        import base64

        png_data_url = "data:image/png;base64," + base64.b64encode(_ONE_PIXEL_PNG).decode("ascii")
        with TempDir() as tmp:
            tmp_path = Path(tmp)
            mineru_dir = _create_sample_mineru_dir(tmp_path / "demo_paper_crops")
            embeddings = _FakeEmbeddings()
            kb = PaperKnowledgeBase(
                zilliz_uri=":memory:",
                meta_db_path=tmp_path / "kb_meta.sqlite3",
            )
            kb.ingest_paper("demo_paper", mineru_dir, embeddings=embeddings)
            store = AgentStore(tmp_path / "agent.sqlite3")
            planner_payloads: list[dict[str, Any]] = []
            answerer_calls: list[list[dict[str, Any]]] = []
            turn = {"n": 0}

            def fake_planner(payload: dict[str, Any]) -> dict[str, Any]:
                planner_payloads.append(payload)
                turn["n"] += 1
                if turn["n"] == 1:
                    return {
                        "route": "paper_qa",
                        "resolved_question": payload["question"],
                        "sub_queries": ["双流融合架构"],
                        "need_visual_ids": ["demo_paper:figure:p1-b2"],
                    }
                # 模拟携带 region_crops 时规划器误判 visual_direct，必须被强制纠偏回 paper_qa
                return {
                    "route": "visual_direct",
                    "resolved_question": payload["question"],
                    "sub_queries": ["双流融合架构"],
                    "need_visual_ids": [],
                }

            def fake_answerer(messages: list[dict[str, Any]]) -> str:
                answerer_calls.append(messages)
                return "已依据局部裁图与论文正文回答。"

            app = create_app(
                kb=kb,
                store=store,
                embeddings=embeddings,
                planner=fake_planner,
                reflector=lambda _p: {"sufficient": True, "reason": "ok"},
                answerer=fake_answerer,
            )

            with TestClient(app) as client:
                # 1) 首轮创建标签并查看 Fig. 1（使其进入 seen_image_ids）
                first = client.post(
                    "/api/papers/demo_paper/ask",
                    json={
                        "question": "解释图 1",
                        "region": {"pdf_page": 1, "bbox": [120, 280, 880, 560]},
                    },
                )
                self.assertEqual(first.status_code, 200)
                first_data = first.json()
                ann_id = first_data["annotation_id"]
                thread_id = first_data["thread_id"]

                # 2) 第 2 轮同时传满 3 张外部贴图 + 1 张独立 region_crops.focus
                second = client.post(
                    "/api/papers/demo_paper/ask",
                    json={
                        "question": "仔细解释左半边子模块",
                        "thread_id": thread_id,
                        "region": {"pdf_page": 1, "bbox": [120, 280, 480, 560]},
                        "images": [
                            {"data_url": png_data_url, "name": "ext1.png"},
                            {"data_url": png_data_url, "name": "ext2.png"},
                            {"data_url": png_data_url, "name": "ext3.png"},
                        ],
                        "region_crops": {
                            "focus": {"data_url": png_data_url, "name": "region-p1-focus.png"}
                        },
                    },
                )
                self.assertEqual(second.status_code, 200)
                sec_data = second.json()
                self.assertEqual(sec_data["route"], "paper_qa")
                self.assertTrue(planner_payloads[-1].get("has_region_crops"))
                self.assertEqual(len(planner_payloads[-1].get("user_images") or []), 3)

                # 验证末尾 user 消息包含独立 Focus 裁图且不破坏前序 Append-Only 消息
                self.assertEqual(len(answerer_calls[1]), 4)
                self.assertEqual(answerer_calls[1][0], answerer_calls[0][0])
                self.assertEqual(answerer_calls[1][1], answerer_calls[0][1])
                tail_text = "".join(
                    p.get("text", "")
                    for p in answerer_calls[1][-1]["content"]
                    if isinstance(p, dict) and p.get("type") == "text"
                )
                self.assertIn("[当前论文选区高清局部裁图（Focus）]", tail_text)
                # 已有前端局部裁图时不重复强行重发已见过的官方整图
                self.assertEqual(sec_data["sent_images"], [])

                # 3) 鉴权 crop URL 可访问且会话历史持久化 region_crops
                focus_url = sec_data["region_crops"]["focus"]["url"]
                focus_rel = sec_data["region_crops"]["focus"]["path"]
                self.assertTrue(focus_url.startswith("/api/papers/demo_paper/crop?path="))
                self.assertEqual(client.get(focus_url).status_code, 200)
                self.assertTrue((mineru_dir / focus_rel).is_file())

                opened = client.get(f"/api/annotations/{ann_id}").json()
                self.assertEqual(
                    opened["messages"][2]["region_crops"]["focus"]["url"],
                    focus_url,
                )

                # 4) 非法 MIME 的 region_crops 在同步与流式入口均返回 400
                bad_crop = {"focus": {"data_url": "data:image/svg+xml;base64,PHN2Zz4=", "name": "bad.svg"}}
                self.assertEqual(
                    client.post(
                        "/api/papers/demo_paper/ask",
                        json={"question": "test", "thread_id": thread_id, "region_crops": bad_crop},
                    ).status_code,
                    400,
                )
                self.assertEqual(
                    client.post(
                        "/api/papers/demo_paper/ask/stream",
                        json={"question": "test", "thread_id": thread_id, "region_crops": bad_crop},
                    ).status_code,
                    400,
                )

                # 5) 删除标签时级联清理 region_focus_* 文件
                self.assertEqual(client.delete(f"/api/annotations/{ann_id}").status_code, 200)
                self.assertFalse((mineru_dir / focus_rel).exists())

            store.close()
            kb.close()

    def test_a31_routes_normalize_translation_and_qa_llm_errors(self) -> None:
        """验证单块重译、问答同步/流式接口将上游 429/401 与非标准响应准确归一化透传（绝不返回 500 或裸 AttributeError）。"""
        from deepagents_lab.llm_errors import LlmInvalidResponseError

        with TempDir(prefix="a31-routes-") as tmp:
            tmp_path = Path(tmp)
            mineru_dir = _create_sample_mineru_dir(tmp_path / "demo_paper_a31")
            embeddings = _FakeEmbeddings()
            kb = PaperKnowledgeBase(zilliz_uri=":memory:", meta_db_path=tmp_path / "kb.sqlite3")
            kb.ingest_paper("demo_paper", mineru_dir, embeddings=embeddings)
            store = AgentStore(tmp_path / "agent.sqlite3")

            mode = {"kind": "rate_limit"}

            def flaky_trans_llm(_messages: list[dict[str, str]]):
                if mode["kind"] == "rate_limit":
                    raise _make_api_status_error(429, "rate limit exceeded")
                raise _make_api_status_error(401, "invalid key")

            def flaky_planner(payload: dict[str, Any]) -> dict[str, Any]:
                if mode["kind"] == "invalid_response":
                    raise LlmInvalidResponseError(raw_preview="<html>502 Bad Gateway</html>")
                if mode["kind"] == "quota":
                    req = httpx.Request("POST", "https://example.invalid/v1/chat/completions")
                    resp = httpx.Response(429, request=req)
                    raise RateLimitError(
                        "insufficient_quota",
                        response=resp,
                        body={"error": {"code": "insufficient_quota", "message": "余额不足"}},
                    )
                return {"route": "chitchat", "resolved_question": payload["question"]}

            app = create_app(
                kb=kb,
                store=store,
                embeddings=embeddings,
                planner=flaky_planner,
                reflector=lambda _p: {"sufficient": True},
                answerer=lambda _m: "ok",
                require_user_byok=False,
                translation_llm=flaky_trans_llm,
            )

            with TestClient(app) as client:
                snap = client.get("/api/papers/demo_paper/translation?lang=zh-CN").json()
                bid = snap["pages"][0]["blocks"][0]["block_id"]

                # 1) 单块重译 429 透传 HTTP 429（非 500）
                mode["kind"] = "rate_limit"
                r429 = client.post(
                    f"/api/papers/demo_paper/translation/blocks/{bid}/retry",
                    json={"lang": "zh-CN", "force": True},
                )
                self.assertEqual(r429.status_code, 429)
                self.assertEqual(r429.json()["error_code"], "rate_limited")
                self.assertIn("限流", r429.json()["detail"])

                # 2) 单块重译 401 透传 HTTP 401
                mode["kind"] = "auth_error"
                r401 = client.post(
                    f"/api/papers/demo_paper/translation/blocks/{bid}/retry",
                    json={"lang": "zh-CN", "force": True},
                )
                self.assertEqual(r401.status_code, 401)
                self.assertEqual(r401.json()["error_code"], "auth_error")
                self.assertIn("API Key", r401.json()["detail"])

                # 3) 问答同步与流式遇非标准响应 -> HTTP 502 / SSE error 事件 + invalid_response
                mode["kind"] = "invalid_response"
                ask_sync = client.post("/api/papers/demo_paper/ask", json={"question": "图 1 讲了什么？"})
                self.assertEqual(ask_sync.status_code, 502)
                self.assertEqual(ask_sync.json()["error_code"], "invalid_response")
                self.assertIn("非标准响应", ask_sync.json()["detail"])
                self.assertNotIn("AttributeError", ask_sync.json()["detail"])

                ask_stream = client.post("/api/papers/demo_paper/ask/stream", json={"question": "图 1 讲了什么？"})
                self.assertEqual(ask_stream.status_code, 200)
                stream_events = [
                    json.loads(line[5:].strip())
                    for line in ask_stream.text.splitlines()
                    if line.startswith("data:")
                ]
                err_ev = next(ev for ev in stream_events if ev["type"] == "error")
                self.assertEqual(err_ev["error_code"], "invalid_response")
                self.assertIn("非标准响应", err_ev["detail"])

                # 4) 问答同步遇 429 insufficient_quota -> HTTP 429 + quota_exhausted
                mode["kind"] = "quota"
                ask_quota = client.post("/api/papers/demo_paper/ask", json={"question": "总结一下"})
                self.assertEqual(ask_quota.status_code, 429)
                self.assertEqual(ask_quota.json()["error_code"], "quota_exhausted")
                self.assertIn("余额或配额已用尽", ask_quota.json()["detail"])

            store.close()
            kb.close()

    def test_b12_unified_thread_pin_flag_thread_crud_and_lock_free_quick_translate(self) -> None:
        """验证 B12：pin_annotation 双路径、threads 重命名/删除与图片清理、quick-translate 无锁及错误归一化。"""
        with TempDir() as tmp:
            tmp_path = Path(tmp)
            mineru_dir = _create_sample_mineru_dir(tmp_path / "demo_paper")
            embeddings = _FakeEmbeddings()
            kb = PaperKnowledgeBase(zilliz_uri=":memory:", meta_db_path=tmp_path / "kb_meta.sqlite3")
            kb.ingest_paper("demo_paper", mineru_dir, embeddings=embeddings)
            store = AgentStore(tmp_path / "agent.sqlite3")

            trans_mode = {"kind": "ok"}

            def fake_quick_llm(messages: list[dict[str, str]]) -> tuple[str, dict[str, int]]:
                if trans_mode["kind"] == "rate_limit":
                    raise _make_api_status_error(429, "rate limit exceeded")
                if trans_mode["kind"] == "auth_error":
                    raise _make_api_status_error(401, "invalid api key")
                self.assertTrue(any("Attention" in m["content"] for m in messages))
                return "注意力机制（Attention）是核心模块。", {
                    "prompt_tokens": 20,
                    "completion_tokens": 12,
                    "total_tokens": 32,
                    "cached_tokens": 0,
                }

            app = create_app(
                kb=kb,
                store=store,
                embeddings=embeddings,
                planner=lambda p: {
                    "route": "paper_qa",
                    "resolved_question": p["question"],
                    "sub_queries": ["双流融合架构"],
                    "need_visual_ids": [],
                },
                reflector=lambda _p: {"sufficient": True},
                answerer=lambda _m: "已基于原文回答。",
                require_user_byok=False,
                translation_llm=fake_quick_llm,
            )

            with TestClient(app) as client:
                # 1. pin_annotation=False：带选区建统一会话，不创建旧 annotations，region_meta 落盘
                r_unified = client.post(
                    "/api/papers/demo_paper/ask",
                    json={
                        "question": "解释图 1 架构",
                        "region": {"pdf_page": 1, "bbox": [120, 280, 880, 560]},
                        "selected_text": "图 1 双流融合架构图",
                        "pin_annotation": False,
                    },
                )
                self.assertEqual(r_unified.status_code, 200)
                u_data = r_unified.json()
                self.assertIsNone(u_data["annotation_id"])
                self.assertEqual(client.get("/api/papers/demo_paper/annotations").json()["annotations"], [])
                u_tid = u_data["thread_id"]
                u_detail = client.get(f"/api/threads/{u_tid}").json()
                self.assertEqual(u_detail["messages"][0]["region_meta"]["pdf_page"], 1)

                # 2. 默认 pin_annotation=True：保兼容仍创建旧 annotation
                r_legacy = client.post(
                    "/api/papers/demo_paper/ask",
                    json={
                        "question": "旧契约选区提问",
                        "region": {"pdf_page": 1, "bbox": [120, 280, 880, 560]},
                    },
                )
                self.assertEqual(r_legacy.status_code, 200)
                self.assertIsNotNone(r_legacy.json()["annotation_id"])

                # 3. PATCH 重命名会话
                r_patch = client.patch(f"/api/threads/{u_tid}", json={"title": "图 1 深度解读"})
                self.assertEqual(r_patch.status_code, 200)
                self.assertEqual(r_patch.json()["title"], "图 1 深度解读")
                self.assertEqual(client.patch("/api/threads/thr_missing", json={"title": "x"}).status_code, 404)

                # 4. DELETE 删除会话并同步清理上传图片目录
                upload_dir = mineru_dir / "images" / "user_uploads" / u_tid
                upload_dir.mkdir(parents=True, exist_ok=True)
                (upload_dir / "u1.png").write_bytes(_ONE_PIXEL_PNG)
                r_del = client.delete(f"/api/threads/{u_tid}")
                self.assertEqual(r_del.status_code, 200)
                self.assertTrue(r_del.json()["deleted"])
                self.assertFalse(upload_dir.exists())
                self.assertEqual(client.delete(f"/api/threads/{u_tid}").status_code, 404)

                # 5. POST /api/translate/quick 正常翻译 + 429/401 归一化
                r_qt = client.post(
                    "/api/translate/quick",
                    json={"text": "Attention mechanism is the core.", "target_lang": "zh-CN"},
                )
                self.assertEqual(r_qt.status_code, 200)
                qt_data = r_qt.json()
                self.assertIn("注意力机制", qt_data["translated_text"])
                self.assertEqual(qt_data["usage"]["total_tokens"], 32)
                self.assertEqual(qt_data["usage"]["llm_calls"], 1)

                trans_mode["kind"] = "rate_limit"
                r_qt_429 = client.post("/api/translate/quick", json={"text": "Attention"})
                self.assertEqual(r_qt_429.status_code, 429)
                self.assertEqual(r_qt_429.json()["error_code"], "rate_limited")

                trans_mode["kind"] = "auth_error"
                r_qt_401 = client.post("/api/translate/quick", json={"text": "Attention"})
                self.assertEqual(r_qt_401.status_code, 401)
                self.assertEqual(r_qt_401.json()["error_code"], "auth_error")

                # 6. 验证 POST /api/translate/quick 严禁持有 ctx.lock（持锁时仍可并发完成）
                trans_mode["kind"] = "ok"
                app_ctx = app.state.ctx
                lock_acquired = threading.Event()
                release_lock = threading.Event()

                def _hold_lock() -> None:
                    with app_ctx.lock:
                        lock_acquired.set()
                        release_lock.wait(timeout=3.0)

                holder = threading.Thread(target=_hold_lock, daemon=True)
                holder.start()
                self.assertTrue(lock_acquired.wait(timeout=1.0))
                try:
                    t0 = time.monotonic()
                    r_unlocked = client.post(
                        "/api/translate/quick",
                        json={"text": "Attention works without lock."},
                    )
                    elapsed = time.monotonic() - t0
                    self.assertEqual(r_unlocked.status_code, 200)
                    self.assertLess(elapsed, 1.5, "quick translate must not block on ctx.lock")
                finally:
                    release_lock.set()
                    holder.join(timeout=2.0)

            store.close()
            kb.close()


if __name__ == "__main__":
    unittest.main()

"""B13 无状态精读笔记 AI 梳理整理与 /api/notes/organize 无锁并发测试。"""

from __future__ import annotations

import os
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest

from fastapi.testclient import TestClient
import httpx
from openai import APIStatusError

_SRC = Path(__file__).resolve().parents[1] / "src"
if str(_SRC) not in sys.path:
    sys.path.insert(0, str(_SRC))

from deepagents_lab.agent.store import AgentStore
from deepagents_lab.note_organizer import (
    organize_note_markdown,
    strip_outer_markdown_fence,
)
from deepagents_lab.web.api import create_app
from deepagents_lab.zilliz_store import PaperKnowledgeBase


def _make_api_status_error(status_code: int, message: str) -> APIStatusError:
    req = httpx.Request("POST", "https://example.invalid/v1/chat/completions")
    resp = httpx.Response(status_code, request=req, json={"error": {"message": message}})
    return APIStatusError(message, response=resp, body={"error": {"message": message}})


class NoteOrganizerUnitTests(unittest.TestCase):
    """覆盖三种整理模式、Markdown 围栏清洗、参数校验与 LaTeX 保护提示。"""

    def test_strip_outer_markdown_fence(self) -> None:
        raw = "```markdown\n## 核心结论\n- 公式：$$E=mc^2$$\n```"
        self.assertEqual(
            strip_outer_markdown_fence(raw),
            "## 核心结论\n- 公式：$$E=mc^2$$",
        )
        # 内部代码块不应被误剥离
        inner = "说明如下：\n```python\nprint('hi')\n```"
        self.assertEqual(strip_outer_markdown_fence(inner), inner)

    def test_three_modes_and_fence_cleanup(self) -> None:
        captured: list[tuple[str, str]] = []

        def fake_llm(messages: list[dict[str, str]]) -> tuple[str, dict[str, int]]:
            captured.append((messages[0]["content"], messages[1]["content"]))
            return (
                "```md\n## 整理结果\n- $\\alpha + \\beta = 1$\n```",
                {
                    "prompt_tokens": 120,
                    "completion_tokens": 45,
                    "total_tokens": 165,
                    "cached_tokens": 30,
                },
            )

        for mode, expected_marker in (
            ("merge_dedup", "去重融合"),
            ("bullet_summary", "提炼要点"),
            ("preserve_math", "保留公式与数据"),
        ):
            res = organize_note_markdown(
                existing_note="原推导：$\\alpha = 0.3$",
                incoming_content="补充：$\\beta = 0.7$，二者之和为 1。",
                question_context="核对系数约束",
                mode=mode,  # type: ignore[arg-type]
                custom_instruction="突出约束关系",
                llm_caller=fake_llm,
            )
            self.assertEqual(res["organized_md"], "## 整理结果\n- $\\alpha + \\beta = 1$")
            self.assertEqual(res["usage"]["total_tokens"], 165)
            self.assertEqual(res["usage"]["cached_tokens"], 30)
            self.assertEqual(res["usage"]["llm_calls"], 1)
            sys_prompt, user_prompt = captured[-1]
            self.assertIn(expected_marker, sys_prompt)
            self.assertIn("严禁编造", sys_prompt)
            self.assertIn("$$...$$", sys_prompt)
            self.assertIn("突出约束关系", user_prompt)
            self.assertIn("核对系数约束", user_prompt)

    def test_validation_guards(self) -> None:
        def noop_llm(_msgs: list[dict[str, str]]) -> tuple[str, dict[str, int]]:
            return "ok", {}

        with self.assertRaises(ValueError):
            organize_note_markdown(incoming_content="   ", llm_caller=noop_llm)
        with self.assertRaises(ValueError):
            organize_note_markdown(
                incoming_content="valid",
                mode="unknown_mode",  # type: ignore[arg-type]
                llm_caller=noop_llm,
            )
        with self.assertRaises(ValueError):
            organize_note_markdown(
                existing_note="a" * 50001,
                incoming_content="valid",
                llm_caller=noop_llm,
            )


class NotesRouterApiTests(unittest.TestCase):
    """覆盖 POST /api/notes/organize 错误归一化与严禁持 ctx.lock 并发安全断言。"""

    def test_organize_endpoint_normalization_and_lock_free(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            kb = PaperKnowledgeBase(zilliz_uri=":memory:", meta_db_path=tmp_path / "kb_meta.sqlite3")
            store = AgentStore(tmp_path / "agent.sqlite3")
            mode = {"kind": "ok"}

            def fake_org_llm(messages: list[dict[str, str]]) -> tuple[str, dict[str, int]]:
                if mode["kind"] == "rate_limit":
                    raise _make_api_status_error(429, "rate limit exceeded")
                if mode["kind"] == "auth_error":
                    raise _make_api_status_error(401, "invalid api key")
                if mode["kind"] == "invalid_response":
                    raise RuntimeError("<html>502 Bad Gateway</html>")
                return "```markdown\n- 保留公式 $x_i^2$\n- Accuracy 94.2%\n```", {
                    "prompt_tokens": 80,
                    "completion_tokens": 25,
                    "total_tokens": 105,
                    "cached_tokens": 10,
                }

            app = create_app(
                kb=kb,
                store=store,
                embeddings=None,
                use_vector=False,
                planner=lambda _p: {"route": "paper_qa", "sub_queries": []},
                reflector=lambda _p: {"sufficient": True},
                answerer=lambda _m: "ok",
                require_user_byok=False,
                note_organizer_llm=fake_org_llm,
            )

            with TestClient(app) as client:
                # 1. 正常整理与围栏清洗
                r_ok = client.post(
                    "/api/notes/organize",
                    json={
                        "existing_note": "手写推导：$x_i^2$",
                        "incoming_content": "模型 Accuracy 为 94.2%。",
                        "mode": "preserve_math",
                        "custom_instruction": "保留百分数",
                    },
                )
                self.assertEqual(r_ok.status_code, 200)
                data = r_ok.json()
                self.assertEqual(data["organized_md"], "- 保留公式 $x_i^2$\n- Accuracy 94.2%")
                self.assertEqual(data["usage"]["total_tokens"], 105)
                self.assertEqual(data["usage"]["cached_tokens"], 10)
                self.assertEqual(data["usage"]["llm_calls"], 1)

                # 2. 非法模式 -> 422 Pydantic 校验
                r_bad_mode = client.post(
                    "/api/notes/organize",
                    json={"incoming_content": "abc", "mode": "bad"},
                )
                self.assertEqual(r_bad_mode.status_code, 422)

                # 3. 上游 429 / 401 错误归一化
                mode["kind"] = "rate_limit"
                r_429 = client.post("/api/notes/organize", json={"incoming_content": "abc"})
                self.assertEqual(r_429.status_code, 429)
                self.assertEqual(r_429.json()["error_code"], "rate_limited")

                mode["kind"] = "auth_error"
                r_401 = client.post("/api/notes/organize", json={"incoming_content": "abc"})
                self.assertEqual(r_401.status_code, 401)
                self.assertEqual(r_401.json()["error_code"], "auth_error")

                # 4. 严禁持有 ctx.lock：外部线程长期持锁期间接口必须立刻返回
                mode["kind"] = "ok"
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
                        "/api/notes/organize",
                        json={"incoming_content": "lock-free test", "mode": "bullet_summary"},
                    )
                    elapsed = time.monotonic() - t0
                    self.assertEqual(r_unlocked.status_code, 200)
                    self.assertLess(elapsed, 1.5, "POST /api/notes/organize must not block on ctx.lock")
                finally:
                    release_lock.set()
                    holder.join(timeout=2.0)

            store.close()
            kb.close()


if __name__ == "__main__":
    unittest.main()

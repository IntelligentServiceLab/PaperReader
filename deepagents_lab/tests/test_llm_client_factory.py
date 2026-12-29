"""离线验证统一上游 LLM 客户端工厂、自定义请求头安全校验与路由透传契约。"""

from __future__ import annotations

import base64
import json
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch

from fastapi import HTTPException
from fastapi.testclient import TestClient

from deepagents_lab.llm_client_factory import (
    MAX_HEADER_COUNT,
    build_openai_client,
    is_forbidden_header_key,
    render_custom_headers,
    sanitize_custom_headers,
)
from deepagents_lab.web.api import create_app
from deepagents_lab.web.security import (
    extract_user_llm_config,
    extract_user_llm_custom_headers,
)
from tests._tmp import TempDir


def _encode_headers_b64(payload: dict[str, object]) -> str:
    raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    return base64.b64encode(raw).decode("ascii")


def _fake_request(headers: dict[str, str]) -> SimpleNamespace:
    return SimpleNamespace(headers=headers)


class LlmClientFactoryTests(unittest.TestCase):
    """覆盖安全校验规则、黑名单、动态模板变量渲染与客户端构建。"""

    def test_sanitize_blocks_forbidden_headers_and_prefixes(self) -> None:
        forbidden = [
            "Authorization",
            "authorization",
            "Proxy-Authorization",
            "Cookie",
            "Set-Cookie",
            "Host",
            "Content-Length",
            "Content-Type",
            "Transfer-Encoding",
            "Connection",
            "Upgrade",
            "Accept-Encoding",
            "X-Real-IP",
            "X-Forwarded-For",
            "X-User-LLM-Api-Key",
            "X-User-LLM-Custom-Headers",
            "X-User-Mineru-Token",
            "X-Internal-Token",
        ]
        for key in forbidden:
            self.assertTrue(is_forbidden_header_key(key), f"应拦截黑名单头: {key}")
            with self.assertRaises(ValueError):
                sanitize_custom_headers({key: "evil"}, strict=True)
            self.assertEqual(sanitize_custom_headers({key: "evil"}, strict=False), {})

    def test_sanitize_blocks_crlf_non_ascii_bad_key_duplicates_and_limit(self) -> None:
        # CRLF / 控制字符注入
        for bad_val in ("abc\r\nX-Evil: 1", "abc\n123", "abc\x00def", "中文头值", ""):
            with self.assertRaises(ValueError):
                sanitize_custom_headers({"X-Custom": bad_val}, strict=True)

        # Key 含非法字符
        for bad_key in ("", "X_Custom", "X Custom", "X:Custom", "X\r\nY"):
            with self.assertRaises(ValueError):
                sanitize_custom_headers({bad_key: "ok"}, strict=True)

        # 大小写不敏感重复
        with self.assertRaises(ValueError):
            sanitize_custom_headers({"X-Title": "A", "x-title": "B"}, strict=True)

        # 超过 8 条上限
        too_many = {f"X-Custom-{i}": f"v{i}" for i in range(MAX_HEADER_COUNT + 1)}
        with self.assertRaises(ValueError):
            sanitize_custom_headers(too_many, strict=True)
        self.assertEqual(len(sanitize_custom_headers(too_many, strict=False)), MAX_HEADER_COUNT)

    def test_render_custom_headers_keeps_session_id_stable_and_rotates_request_id(self) -> None:
        tpl = {
            "CommandCode-Session-Id": "{{session_id}}",
            "X-Req-Id": "{{request_id}}",
            "X-Title": "PaperReader",
        }
        r1 = render_custom_headers(tpl, session_id="thr_abc123")
        r2 = render_custom_headers(tpl, session_id="thr_abc123")
        self.assertEqual(r1["CommandCode-Session-Id"], "thr_abc123")
        self.assertEqual(r2["CommandCode-Session-Id"], "thr_abc123")
        self.assertEqual(r1["X-Title"], "PaperReader")
        self.assertNotEqual(r1["X-Req-Id"], r2["X-Req-Id"])
        self.assertEqual(len(r1["X-Req-Id"]), 32)

    def test_build_openai_client_passes_default_headers_only_when_present(self) -> None:
        with patch("deepagents_lab.llm_client_factory.OpenAI") as mock_openai:
            build_openai_client("sk-test", "https://example.invalid/v1")
            kwargs = mock_openai.call_args.kwargs
            self.assertNotIn("default_headers", kwargs)

            build_openai_client(
                "sk-test",
                "https://example.invalid/v1",
                custom_headers={"CommandCode-Session-Id": "{{session_id}}"},
                session_id="thr_xyz",
            )
            kwargs2 = mock_openai.call_args.kwargs
            self.assertEqual(
                kwargs2["default_headers"],
                {"CommandCode-Session-Id": "thr_xyz"},
            )


class CustomHeaderSecurityAndRoutingTests(unittest.TestCase):
    """覆盖 Base64 内网头提取与 qa / translation / notes 路由透传。"""

    def test_extract_user_llm_custom_headers_and_preserve_three_tuple(self) -> None:
        encoded = _encode_headers_b64({"CommandCode-Session-Id": "{{session_id}}", "X-Title": "PR"})
        req = _fake_request(
            {
                "X-User-LLM-Api-Key": "sk-demo",
                "X-User-LLM-Base-Url": "https://example.invalid/v1",
                "X-User-LLM-Model": "demo-model",
                "X-User-LLM-Custom-Headers": encoded,
            }
        )
        # 既有 3 元组签名严格不变
        cfg = extract_user_llm_config(req)  # type: ignore[arg-type]
        self.assertEqual(cfg, ("sk-demo", "https://example.invalid/v1", "demo-model"))
        headers = extract_user_llm_custom_headers(req)  # type: ignore[arg-type]
        self.assertEqual(
            headers,
            {"CommandCode-Session-Id": "{{session_id}}", "X-Title": "PR"},
        )

        # 缺失返回空 dict
        self.assertEqual(extract_user_llm_custom_headers(_fake_request({})), {})  # type: ignore[arg-type]

        # 非法 Base64 / 命中黑名单 -> HTTP 400
        with self.assertRaises(HTTPException) as bad_b64:
            extract_user_llm_custom_headers(
                _fake_request({"X-User-LLM-Custom-Headers": "!!!not-base64!!!"})  # type: ignore[arg-type]
            )
        self.assertEqual(bad_b64.exception.status_code, 400)

        with self.assertRaises(HTTPException) as bad_key:
            extract_user_llm_custom_headers(
                _fake_request(
                    {"X-User-LLM-Custom-Headers": _encode_headers_b64({"Authorization": "Bearer x"})}
                )  # type: ignore[arg-type]
            )
        self.assertEqual(bad_key.exception.status_code, 400)

    def test_qa_new_thread_uses_consistent_thread_id_as_session_id(self) -> None:
        captured: dict[str, object] = {}

        class _FakeClient:
            def __enter__(self) -> _FakeClient:
                return self

            def __exit__(self, *_args: object) -> bool:
                return False

        def _fake_create_callers(
            api_key: str,
            base_url: str,
            model: str,
            *,
            custom_headers: dict[str, str] | None = None,
            session_id: str | None = None,
        ):
            captured["api_key"] = api_key
            captured["custom_headers"] = custom_headers
            captured["session_id"] = session_id
            return _FakeClient(), MagicMock(), MagicMock(), MagicMock()

        def _fake_ask_new_thread(question: str, **kwargs: object) -> dict[str, object]:
            captured["thread_id"] = kwargs.get("thread_id")
            return {
                "thread_id": kwargs.get("thread_id"),
                "answer": f"ok:{question}",
                "sent_images": [],
                "user_images": [],
                "region_crops": {},
            }

        fake_service = SimpleNamespace(ask_new_thread=_fake_ask_new_thread)
        fake_store = SimpleNamespace(list_threads=lambda: [])

        with TempDir() as tmp_root:
            tmp_path = Path(tmp_root)
            app = create_app(
                kb=MagicMock(),
                store=fake_store,  # type: ignore[arg-type]
                embeddings=MagicMock(),
                env_file=tmp_path / ".env",
            )
            client = TestClient(app)
            encoded = _encode_headers_b64({"CommandCode-Session-Id": "{{session_id}}"})
            with (
                patch("deepagents_lab.web.routers.qa.create_callers_from_config", side_effect=_fake_create_callers),
                patch.object(app.state.ctx, "get_service", return_value=(fake_service, tmp_path)),
            ):
                resp = client.post(
                    "/api/papers/paper-1/ask",
                    json={"question": "请总结方法"},
                    headers={
                        "X-User-LLM-Api-Key": "sk-demo",
                        "X-User-LLM-Base-Url": "https://example.invalid/v1",
                        "X-User-LLM-Model": "demo-vl",
                        "X-User-LLM-Custom-Headers": encoded,
                    },
                )
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(captured["custom_headers"], {"CommandCode-Session-Id": "{{session_id}}"})
        self.assertIsNotNone(captured["session_id"])
        self.assertEqual(captured["session_id"], captured["thread_id"])
        self.assertEqual(resp.json()["thread_id"], captured["session_id"])

    def test_notes_and_quick_translate_pass_custom_headers_to_factory(self) -> None:
        recorded: list[dict[str, object]] = []

        class _FakeOpenAI:
            def __enter__(self) -> _FakeOpenAI:
                return self

            def __exit__(self, *_args: object) -> bool:
                return False

        def _fake_build(api_key: str, base_url: str, **kwargs: object) -> _FakeOpenAI:
            recorded.append({"api_key": api_key, "base_url": base_url, **kwargs})
            return _FakeOpenAI()

        encoded = _encode_headers_b64({"CommandCode-Session-Id": "{{session_id}}", "X-Title": "PR"})
        byok_headers = {
            "X-User-LLM-Api-Key": "sk-demo",
            "X-User-LLM-Base-Url": "https://example.invalid/v1",
            "X-User-LLM-Model": "demo-model",
            "X-User-LLM-Custom-Headers": encoded,
        }

        with TempDir() as tmp_root:
            tmp_path = Path(tmp_root)
            app = create_app(
                kb=MagicMock(),
                store=MagicMock(),
                embeddings=MagicMock(),
                env_file=tmp_path / ".env",
            )
            client = TestClient(app)
            with (
                patch("deepagents_lab.web.routers.notes.build_openai_client", side_effect=_fake_build),
                patch("deepagents_lab.web.routers.notes.make_compat_note_organizer_llm", return_value=lambda *_a, **_k: ("# 整理结果", {})),
                patch("deepagents_lab.web.routers.notes.organize_note_markdown", return_value={"markdown": "# ok"}),
                patch("deepagents_lab.web.routers.translation.build_openai_client", side_effect=_fake_build),
                patch("deepagents_lab.web.routers.translation.make_compat_translation_llm", return_value=lambda *_a, **_k: ("你好", {})),
                patch("deepagents_lab.web.routers.translation.quick_translate_text", return_value={"translated": "你好"}),
            ):
                r_note = client.post(
                    "/api/notes/organize",
                    json={"incoming_content": "关键结论", "mode": "merge_dedup"},
                    headers=byok_headers,
                )
                r_qt = client.post(
                    "/api/translate/quick",
                    json={"text": "hello", "target_lang": "zh-CN"},
                    headers=byok_headers,
                )

        self.assertEqual(r_note.status_code, 200)
        self.assertEqual(r_qt.status_code, 200)
        self.assertEqual(len(recorded), 2)
        self.assertTrue(str(recorded[0]["session_id"]).startswith("note-organize:"))
        self.assertTrue(str(recorded[1]["session_id"]).startswith("quick-translate:"))
        for item in recorded:
            self.assertEqual(
                item["custom_headers"],
                {"CommandCode-Session-Id": "{{session_id}}", "X-Title": "PR"},
            )


if __name__ == "__main__":
    unittest.main()

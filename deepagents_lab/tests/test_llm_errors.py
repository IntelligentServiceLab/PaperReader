"""离线验证统一 LLM 响应校验与错误归一化层（llm_errors.py）及各调用点接入。"""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
import unittest

import httpx
from openai import APIStatusError, APITimeoutError, RateLimitError

from deepagents_lab.agent.llm_runtime import (
    _is_transient_llm_error,
    make_vlm_planner,
    make_vlm_reflector,
)
from deepagents_lab.llm_errors import (
    LlmFinishReasonError,
    LlmInvalidResponseError,
    classify_llm_error,
    extract_first_choice,
    extract_first_choice_content,
    log_llm_error,
    validate_stream_response,
)
from deepagents_lab.object_enrich import make_vlm_summarizer
from deepagents_lab.rag_answer import make_vlm_answerer


def _make_status_error(
    status_code: int,
    message: str = "upstream error",
    *,
    body: object | None = None,
    headers: dict[str, str] | None = None,
) -> APIStatusError:
    req = httpx.Request("POST", "https://example.invalid/v1/chat/completions")
    resp = httpx.Response(status_code, request=req, headers=headers or {})
    if status_code == 429:
        return RateLimitError(message, response=resp, body=body)
    return APIStatusError(message, response=resp, body=body)


def _fake_client(return_value: object) -> SimpleNamespace:
    return SimpleNamespace(
        chat=SimpleNamespace(
            completions=SimpleNamespace(create=lambda **_kwargs: return_value)
        )
    )


class LlmErrorsTests(unittest.TestCase):
    """覆盖非标准响应防御、流式校验、429 拆分、响应头优先与脱敏规则。"""

    def test_extract_first_choice_rejects_invalid_and_supports_dict_multimodal(self) -> None:
        for bad in (
            "<html>502 Bad Gateway</html>",
            b"plain bytes error",
            {},
            {"choices": []},
            {"choices": [{}]},
            {"choices": [{"message": "not-a-dict"}]},
            SimpleNamespace(choices=[]),
            None,
        ):
            with self.assertRaises(LlmInvalidResponseError) as ctx:
                extract_first_choice_content(bad)
            self.assertIn("非标准响应", str(ctx.exception))

        # 合法 dict 与多段 content list 应正常提取
        text, reason = extract_first_choice(
            {
                "choices": [
                    {
                        "finish_reason": "stop",
                        "message": {
                            "content": [
                                {"type": "text", "text": "第一段"},
                                {"type": "text", "text": "第二段"},
                            ]
                        },
                    }
                ]
            }
        )
        self.assertEqual(text, "第一段第二段")
        self.assertEqual(reason, "stop")

    def test_validate_stream_response_blocks_string_bytes_dict(self) -> None:
        long_html = "<html>" + ("gateway error " * 30) + "</html>"
        for bad in (long_html, b"raw error", {"error": "bad"}, 123, None):
            with self.assertRaises(LlmInvalidResponseError) as ctx:
                validate_stream_response(bad)
            self.assertLessEqual(len(ctx.exception.raw_preview), 200)

        stream_obj = iter([])
        self.assertIs(validate_stream_response(stream_obj), stream_obj)

    def test_downstream_callers_raise_invalid_response_instead_of_attribute_error(self) -> None:
        bad_str = "upstream proxy returned plain text"
        client = _fake_client(bad_str)

        planner = make_vlm_planner(client, "demo")  # type: ignore[arg-type]
        with self.assertRaises(LlmInvalidResponseError):
            planner({"question": "hello", "history": []})

        reflector = make_vlm_reflector(client, "demo")  # type: ignore[arg-type]
        with self.assertRaises(LlmInvalidResponseError):
            reflector({"question": "hello"})

        # rag_answer 非流式与流式分支
        answerer_sync = make_vlm_answerer(client, "demo")  # type: ignore[arg-type]
        with self.assertRaises(LlmInvalidResponseError):
            answerer_sync([{"role": "user", "content": "hi"}])

        answerer_stream = make_vlm_answerer(
            client,  # type: ignore[arg-type]
            "demo",
            on_token_getter=lambda: (lambda _t: None),
        )
        with self.assertRaises(LlmInvalidResponseError):
            answerer_stream([{"role": "user", "content": "hi"}])

        # object_enrich 摘要器
        summarizer = make_vlm_summarizer(client, "demo")  # type: ignore[arg-type]
        with self.assertRaises(LlmInvalidResponseError):
            summarizer(
                {"kind": "figure", "pdf_page": 1, "caption_text": "Fig 1"},
                None,
                {"section": "1 Intro", "before": [], "after": []},
            )

    def test_classify_429_splits_quota_exhausted_vs_rate_limited_and_headers(self) -> None:
        quota_exc = _make_status_error(
            429,
            "You exceeded your current quota",
            body={"error": {"code": "insufficient_quota", "message": "余额已用尽"}},
        )
        quota_err = classify_llm_error(quota_exc)
        self.assertEqual(quota_err.code, "quota_exhausted")
        self.assertEqual(quota_err.http_status, 429)
        self.assertFalse(quota_err.retryable)
        self.assertIn("余额或配额已用尽", quota_err.user_message)
        self.assertFalse(_is_transient_llm_error(quota_exc))

        rl_exc = _make_status_error(
            429,
            "Rate limit reached",
            headers={"Retry-After": "12.5"},
        )
        rl_err = classify_llm_error(rl_exc)
        self.assertEqual(rl_err.code, "rate_limited")
        self.assertEqual(rl_err.http_status, 429)
        self.assertTrue(rl_err.retryable)
        self.assertEqual(rl_err.retry_after_sec, 12.5)
        self.assertTrue(_is_transient_llm_error(rl_exc))

        # x-should-retry: false 强制禁用重试
        no_retry_exc = _make_status_error(
            429,
            "Rate limit reached",
            headers={"x-should-retry": "false"},
        )
        no_retry_err = classify_llm_error(no_retry_exc)
        self.assertEqual(no_retry_err.code, "rate_limited")
        self.assertFalse(no_retry_err.retryable)
        self.assertFalse(_is_transient_llm_error(no_retry_exc))

        # 非法 Retry-After 应被安全忽略
        bad_hdr_err = classify_llm_error(
            _make_status_error(429, "slow down", headers={"Retry-After": "not-a-number"})
        )
        self.assertIsNone(bad_hdr_err.retry_after_sec)

    def test_classify_status_codes_and_secret_redaction(self) -> None:
        cases = [
            (_make_status_error(401, "Incorrect API key sk-1234567890abcdef"), "auth_error", 401, False),
            (_make_status_error(402, "Payment required"), "quota_exhausted", 402, False),
            (_make_status_error(403, "Forbidden model"), "permission_denied", 403, False),
            (_make_status_error(404, "model_not_found"), "model_not_found", 404, False),
            (_make_status_error(400, "model does not support image_url"), "vision_unsupported", 400, False),
            (_make_status_error(400, "invalid parameter"), "bad_request", 400, False),
            (_make_status_error(503, "service unavailable"), "upstream_transient", 502, True),
            (
                APITimeoutError(
                    request=httpx.Request("POST", "https://example.invalid/v1/chat/completions")
                ),
                "upstream_transient",
                502,
                True,
            ),
            (LlmInvalidResponseError(raw_preview="Bearer secret_token_abc123456"), "invalid_response", 502, False),
        ]
        for exc, exp_code, exp_status, exp_retry in cases:
            norm = classify_llm_error(exc)
            self.assertEqual(norm.code, exp_code)
            self.assertEqual(norm.http_status, exp_status)
            self.assertEqual(norm.retryable, exp_retry)
            self.assertLessEqual(len(norm.raw_detail), 160)
            self.assertNotIn("sk-1234567890abcdef", norm.format_user_detail())
            self.assertNotIn("secret_token_abc123456", norm.format_user_detail())

    def test_finish_reason_errors_classified_with_clear_chinese_messages(self) -> None:
        length_err = classify_llm_error(LlmFinishReasonError("length"))
        self.assertEqual(length_err.code, "output_truncated")
        self.assertEqual(length_err.http_status, 502)
        self.assertFalse(length_err.retryable)
        self.assertIn("截断", length_err.user_message)

        filter_err = classify_llm_error(LlmFinishReasonError("content_filter"))
        self.assertEqual(filter_err.code, "content_filtered")
        self.assertIn("安全审核", filter_err.user_message)

        empty_err = classify_llm_error(LlmFinishReasonError(empty=True))
        self.assertEqual(empty_err.code, "empty_response")
        self.assertIn("未返回有效内容", empty_err.user_message)

        # 验证 rag_answer 在 length / content_filter / 空回答时抛 LlmFinishReasonError
        for reason, content, expected_code in (
            ("length", "half answer", "output_truncated"),
            ("content_filter", "", "content_filtered"),
            ("stop", "   ", "empty_response"),
        ):
            client = _fake_client(
                SimpleNamespace(
                    choices=[
                        SimpleNamespace(
                            finish_reason=reason,
                            message=SimpleNamespace(content=content),
                        )
                    ]
                )
            )
            answerer = make_vlm_answerer(client, "demo")  # type: ignore[arg-type]
            with self.assertRaises(LlmFinishReasonError) as ctx:
                answerer([{"role": "user", "content": "hi"}])
            self.assertEqual(ctx.exception.code, expected_code)

    def test_log_llm_error_redacts_truncates_and_deduplicates(self) -> None:
        long_tail = "x" * 5000
        body_text = (
            f"bad key sk-supersecret1234567890 Bearer tok_abcdef123456 {long_tail}"
        )
        req = httpx.Request("POST", "https://proxy.example.com/v1/chat/completions?token=leak")
        resp = httpx.Response(
            429,
            request=req,
            headers={"Retry-After": "8", "x-request-id": "req_xyz_001"},
        )
        exc = RateLimitError(
            "rate limit hit",
            response=resp,
            body={"error": {"message": body_text}},
        )

        with self.assertLogs("deepagents_lab.llm_errors", level="WARNING") as cm:
            log_llm_error(
                exc,
                stage="qa",
                model="qwen3-vl-plus",
                base_url="https://proxy.example.com/v1?api_key=sk-shouldnotappear",
            )
            # 同一异常重复调用必须防刷屏仅记录一次
            log_llm_error(exc, stage="qa_outer")

        self.assertEqual(len(cm.output), 1)
        line = cm.output[0]
        self.assertIn("stage=qa", line)
        self.assertIn("http_status=429", line)
        self.assertIn("error_code=rate_limited", line)
        self.assertIn("retry_after=8.0s", line)
        self.assertIn("request_id=req_xyz_001", line)
        self.assertIn("model=qwen3-vl-plus", line)
        self.assertIn("host=proxy.example.com", line)
        self.assertNotIn("sk-supersecret1234567890", line)
        self.assertNotIn("tok_abcdef123456", line)
        self.assertNotIn("sk-shouldnotappear", line)
        self.assertNotIn("?token=leak", line)
        self.assertIn("body=", line)
        body_logged = line.split("body=", 1)[1]
        self.assertLessEqual(len(body_logged), 4096)

        # 验证非标准响应用户预览仍 <= 200 字，而日志预览可保留 > 200 且 <= 4096 字
        huge_resp = "<html>" + ("detail " * 80) + "Bearer secret_abc999999" + "</html>"
        inv = LlmInvalidResponseError(raw_preview=huge_resp)
        self.assertLessEqual(len(inv.raw_preview), 200)
        self.assertGreater(len(inv.log_preview), 200)
        self.assertLessEqual(len(inv.log_preview), 4096)
        self.assertNotIn("secret_abc999999", inv.log_preview)


if __name__ == "__main__":
    unittest.main()

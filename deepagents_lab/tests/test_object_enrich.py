"""object_enrich 与 llm_compat（A19：Thinking 模型治理、熔断容错、缓存隔离与计数）单元测试。"""

from __future__ import annotations

import json
from pathlib import Path
from tempfile import TemporaryDirectory as TempDir
from types import SimpleNamespace
import unittest

import httpx
from openai import APIStatusError, APITimeoutError

from deepagents_lab.llm_compat import create_chat_completion_compat, is_vision_unsupported_error
from deepagents_lab.mineru import MinerUDocument
from deepagents_lab.object_enrich import (
    _encode_image_data_url,
    count_pending_enrich_objects,
    detect_image_mime,
    enrich_objects,
    make_vlm_summarizer,
    quarantine_corrupt_cache,
)
from deepagents_lab.web.context import _matches_image_magic


def _make_status_error(status_code: int, message: str = "upstream error") -> APIStatusError:
    """构造离线可用的 OpenAI APIStatusError 实例。"""
    req = httpx.Request("POST", "https://example.invalid/v1/chat/completions")
    resp = httpx.Response(status_code, request=req, json={"error": {"message": message}})
    return APIStatusError(message, response=resp, body={"error": {"message": message}})


def _make_sample_mineru_dir(root: Path, object_count: int = 4) -> Path:
    """构造包含若干图/表/公式对象的最小离线 MinerU v2 目录。"""
    root.mkdir(parents=True, exist_ok=True)
    img_dir = root / "images"
    img_dir.mkdir(exist_ok=True)
    page_blocks: list[dict] = [
        {
            "type": "title",
            "bbox": [50, 50, 300, 80],
            "content": {"level": 1, "title_content": [{"type": "text", "content": "1 Method"}]},
        },
        {
            "type": "paragraph",
            "bbox": [50, 90, 500, 140],
            "content": {"paragraph_content": [{"type": "text", "content": "Method overview paragraph."}]},
        },
    ]
    for idx in range(object_count):
        img_name = f"fig_{idx}.jpg"
        (img_dir / img_name).write_bytes(b"\xff\xd8\xff\xe0fake-jpeg")
        page_blocks.append(
            {
                "type": "image",
                "bbox": [50, 150 + idx * 100, 500, 230 + idx * 100],
                "content": {
                    "image_source": {"path": f"images/{img_name}"},
                    "image_caption": [{"type": "text", "content": f"Figure {idx + 1}: Architecture module {idx + 1}."}],
                },
            }
        )
    (root / "sample_content_list_v2.json").write_text(
        json.dumps([page_blocks], ensure_ascii=False), encoding="utf-8"
    )
    (root / "sample_origin.pdf").write_bytes(b"%PDF-1.4\n%fake\n")
    return root


class _FakeCompletions:
    def __init__(self, handler):
        self._handler = handler
        self.calls: list[dict] = []

    def create(self, **kwargs):
        self.calls.append(dict(kwargs))
        return self._handler(kwargs)


class _FakeClient:
    def __init__(self, handler):
        self.completions = _FakeCompletions(handler)
        self.chat = SimpleNamespace(completions=self.completions)


def _ok_response(content: str, finish_reason: str = "stop"):
    return SimpleNamespace(
        choices=[SimpleNamespace(finish_reason=finish_reason, message=SimpleNamespace(content=content))]
    )


class ObjectEnrichTests(unittest.TestCase):
    def test_make_vlm_summarizer_sends_enable_thinking_false_max_tokens_and_downgrades(self) -> None:
        """验证 summarizer 默认传 enable_thinking=False 与 max_tokens=512，遇到 400 逐项降级并记忆。"""
        seen_calls: list[dict] = []

        def handler(kwargs: dict):
            seen_calls.append(kwargs)
            if "extra_body" in kwargs:
                raise _make_status_error(400, "Unknown parameter: enable_thinking")
            if "max_tokens" in kwargs:
                raise _make_status_error(400, "Unsupported parameter: max_tokens")
            return _ok_response("Figure 1 展示了核心架构。", finish_reason="length")

        client = _FakeClient(handler)
        summarizer = make_vlm_summarizer(client, "qwen3-vl-plus")  # type: ignore[arg-type]
        record = {"kind": "figure", "pdf_page": 1, "caption_text": "Figure 1"}
        ctx = {"section": "1 Method", "before": [], "after": []}

        # 第一次调用：触发 extra_body -> max_tokens 逐项降级，且接受 finish_reason="length" 非空内容
        res1 = summarizer(record, None, ctx)
        self.assertEqual(res1, "Figure 1 展示了核心架构。")
        self.assertEqual(len(seen_calls), 3)
        self.assertEqual(seen_calls[0].get("extra_body"), {"enable_thinking": False})
        self.assertEqual(seen_calls[0].get("max_tokens"), 512)
        self.assertNotIn("extra_body", seen_calls[1])
        self.assertEqual(seen_calls[1].get("max_tokens"), 512)
        self.assertNotIn("max_tokens", seen_calls[2])

        # 第二次调用：已记忆不支持 extra_body 与 max_tokens，单次直接成功
        res2 = summarizer(record, None, ctx)
        self.assertEqual(res2, "Figure 1 展示了核心架构。")
        self.assertEqual(len(seen_calls), 4)
        self.assertNotIn("extra_body", seen_calls[3])
        self.assertNotIn("max_tokens", seen_calls[3])

    def test_compat_does_not_retry_on_401_403_or_vision_unsupported(self) -> None:
        """验证 create_chat_completion_compat 对 401/403 与纯文本模型拒图 400 不降级重试。"""
        for exc in (
            _make_status_error(401, "Invalid API key"),
            _make_status_error(403, "Forbidden"),
            _make_status_error(400, "unknown variant `image_url`, expected string"),
        ):
            client = _FakeClient(lambda _kw, e=exc: (_ for _ in ()).throw(e))
            with self.assertRaises(APIStatusError):
                create_chat_completion_compat(
                    client,  # type: ignore[arg-type]
                    {"model": "deepseek-chat", "max_tokens": 512, "messages": []},
                    temperature=0.0,
                    enable_thinking=False,
                )
            self.assertEqual(len(client.completions.calls), 1)
        self.assertTrue(
            is_vision_unsupported_error(_make_status_error(422, "This model does not support image input"))
        )

    def test_best_effort_immediate_trip_on_fatal_4xx_and_vision_unsupported(self) -> None:
        """验证 best_effort 模式下 401/402/403、视觉拒收与其他 4xx 均立即熔断，不消耗剩余对象调用。"""
        cases = [
            (_make_status_error(401, "Unauthorized"), "auth_error"),
            (_make_status_error(402, "Insufficient balance"), "auth_error"),
            (_make_status_error(403, "Forbidden"), "auth_error"),
            (_make_status_error(400, "model does not support image_url"), "vision_unsupported"),
            (_make_status_error(404, "model not found"), "client_error"),
        ]
        for exc, expected_code in cases:
            with TempDir() as tmp:
                doc = MinerUDocument(_make_sample_mineru_dir(Path(tmp) / "m", object_count=4))
                cache_path = Path(tmp) / "m" / "enrichment_cache.json"
                calls = 0

                def failing_summarizer(_rec, _img, _ctx, e=exc):
                    nonlocal calls
                    calls += 1
                    raise e

                outcome: dict = {}
                summaries = enrich_objects(
                    doc,
                    cache_path,
                    failing_summarizer,
                    max_workers=1,
                    best_effort=True,
                    outcome_out=outcome,
                )
                self.assertEqual(summaries, {})
                self.assertEqual(calls, 1)
                self.assertTrue(outcome["aborted"])
                self.assertEqual(outcome["abort_reason_code"], expected_code)
                self.assertEqual(outcome["skipped"], 4)
                self.assertIsNotNone(outcome["warning"])

    def test_best_effort_transient_skip_reset_and_consecutive_trip(self) -> None:
        """验证瞬态超时单对象跳过、成功后清零连续失败计数，连续 3 次超时触发熔断并保留已落盘缓存。"""
        with TempDir() as tmp:
            doc = MinerUDocument(_make_sample_mineru_dir(Path(tmp) / "m", object_count=6))
            cache_path = Path(tmp) / "m" / "enrichment_cache.json"
            req = httpx.Request("POST", "https://example.invalid/v1/chat/completions")
            # 序列：fail, ok (reset), fail, fail, fail (trip at 3), 6th skipped without call
            seq = ["fail", "ok", "fail", "fail", "fail", "should_not_run"]
            calls = 0
            progress_events: list[tuple[int, int]] = []

            def flaky_summarizer(rec, _img, _ctx):
                nonlocal calls
                action = seq[calls]
                calls += 1
                if action == "fail":
                    raise APITimeoutError(request=req)
                return f"摘要-{rec['source_block_id']}"

            outcome: dict = {}
            summaries = enrich_objects(
                doc,
                cache_path,
                flaky_summarizer,
                max_workers=1,
                best_effort=True,
                max_consecutive_failures=3,
                on_progress=lambda d, t: progress_events.append((d, t)),
                outcome_out=outcome,
            )
            self.assertEqual(calls, 5)
            self.assertEqual(len(summaries), 1)
            self.assertEqual(outcome["newly_enriched"], 1)
            self.assertEqual(outcome["skipped"], 5)
            self.assertTrue(outcome["aborted"])
            self.assertEqual(outcome["abort_reason_code"], "transient_limit")
            self.assertIsNotNone(outcome["warning"])
            # 进度应推进到最终 6/6，不会假死
            self.assertEqual(progress_events[-1], (6, 6))

    def test_quarantine_corrupt_cache_and_count_pending_enrich_objects(self) -> None:
        """验证损坏缓存隔离重命名以及 count_pending_enrich_objects 内存统计准确。"""
        with TempDir() as tmp:
            root = _make_sample_mineru_dir(Path(tmp) / "m", object_count=3)
            doc = MinerUDocument(root)
            cache_path = root / "enrichment_cache.json"
            cache_path.write_text("{bad json", encoding="utf-8")

            quarantined = quarantine_corrupt_cache(cache_path)
            self.assertIsNotNone(quarantined)
            assert quarantined is not None
            self.assertTrue(quarantined.is_file())
            self.assertIn(".corrupt-", quarantined.name)
            self.assertFalse(cache_path.exists())

            # 统计待增强对象数
            self.assertEqual(count_pending_enrich_objects(doc, None), 3)
            all_ids = [r["source_block_id"] for r in list(doc.blocks) if False]
            # 实际读取一个 block_id 测试部分缓存
            from deepagents_lab.object_extract import iter_objects
            block_ids = [r["source_block_id"] for r in iter_objects(doc)]
            self.assertEqual(len(block_ids), 3)
            self.assertEqual(
                count_pending_enrich_objects(doc, {block_ids[0]: "已有摘要", block_ids[1]: "   "}),
                2,
            )
            self.assertEqual(
                count_pending_enrich_objects(doc, {bid: "摘要" for bid in block_ids}),
                0,
            )

    def test_detect_image_mime_and_encode_data_url_use_magic_bytes(self) -> None:
        """验证入站校验与出站编码共用文件头魔数单一真相源，彻底摆脱 Windows mimetypes 误判。"""
        png_bytes = b"\x89PNG\r\n\x1a\nfake-png"
        jpg_bytes = b"\xff\xd8\xff\xe0fake-jpeg"
        webp_bytes = b"RIFF\x24\x00\x00\x00WEBPfake-webp"

        self.assertEqual(detect_image_mime(png_bytes), "image/png")
        self.assertEqual(detect_image_mime(jpg_bytes), "image/jpeg")
        self.assertEqual(detect_image_mime(webp_bytes), "image/webp")
        with self.assertRaises(ValueError):
            detect_image_mime(b"not-an-image")

        self.assertTrue(_matches_image_magic(png_bytes, "png"))
        self.assertTrue(_matches_image_magic(jpg_bytes, "jpeg"))
        self.assertTrue(_matches_image_magic(webp_bytes, "webp"))
        self.assertFalse(_matches_image_magic(webp_bytes, "jpeg"))
        self.assertFalse(_matches_image_magic(b"GIF89a", "png"))

        with TempDir() as tmp:
            root = Path(tmp)
            # 1) .webp 文件即使在 Windows mimetypes 返回 None 时也必须输出 image/webp
            webp_file = root / "shot.webp"
            webp_file.write_bytes(webp_bytes)
            self.assertTrue(_encode_image_data_url(webp_file).startswith("data:image/webp;base64,"))

            # 2) 扩展名与真实内容不符（fake.jpg 实际是 WebP/PNG 字节）时仍以真实魔数为准
            deceptive_file = root / "fake.jpg"
            deceptive_file.write_bytes(webp_bytes)
            self.assertTrue(_encode_image_data_url(deceptive_file).startswith("data:image/webp;base64,"))

            deceptive_png = root / "fake2.jpg"
            deceptive_png.write_bytes(png_bytes)
            self.assertTrue(_encode_image_data_url(deceptive_png).startswith("data:image/png;base64,"))

            # 3) 非法字节拒绝盲猜兜底成 image/jpeg，显式抛出 ValueError
            bad_file = root / "bad.jpg"
            bad_file.write_bytes(b"plain-text-not-image")
            with self.assertRaises(ValueError):
                _encode_image_data_url(bad_file)


if __name__ == "__main__":
    unittest.main()

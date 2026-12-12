"""用 HTTP 替身验证官方 API 入口，不读取 Token 或访问网络。"""

import io
import json
import unittest
from pathlib import Path
from tests._tmp import TempDir as TemporaryDirectory
from unittest.mock import patch
from zipfile import ZipFile

from deepagents_lab.run_mineru_parse import download, submit


class MinerUAPITests(unittest.TestCase):
    """验证认证边界、ZIP 保存与无需重复上传的续查流程。"""

    def test_submit_sends_token_only_to_official_api(self) -> None:
        """申请地址要鉴权，向预签名 URL PUT 文件时不发送 Token。"""
        batch = {"code": 0, "data": {"batch_id": "test", "file_urls": ["https://upload.example/test"]}}
        with TemporaryDirectory() as temp:
            pdf = Path(temp) / "paper.pdf"
            pdf.write_bytes(b"test pdf")
            requests = []
            uploads = []

            def fake_open(request, timeout):
                """request 是待发送请求；timeout 是读取超时秒数。"""
                requests.append((request, request.data))
                return io.BytesIO(json.dumps(batch).encode())

            def fake_put(url, *, content, timeout):
                """url 是预签名地址，content 是上传字节，timeout 是超时秒数。"""
                uploads.append((url, content, timeout))
                return type("Resp", (), {"raise_for_status": staticmethod(lambda: None)})()

            with (
                patch("deepagents_lab.run_mineru_parse.urlopen", side_effect=fake_open),
                patch("deepagents_lab.run_mineru_parse.httpx.put", side_effect=fake_put),
            ):
                self.assertEqual(submit(pdf, "test-token"), "test")
        official, body = requests[0]
        self.assertEqual(official.full_url, "https://mineru.net/api/v4/file-urls/batch")
        self.assertEqual(official.get_header("Authorization"), "Bearer test-token")
        self.assertEqual(json.loads(body), {"model_version": "vlm", "files": [{"name": "paper.pdf"}]})
        self.assertEqual(uploads, [("https://upload.example/test", b"test pdf", 90.0)])

    def test_download_reuses_existing_batch_and_publishes_zip(self) -> None:
        """已有批次仅 GET 状态和 ZIP，不重新申请上传，也不附带站外鉴权。"""
        data = io.BytesIO()
        with ZipFile(data, "w") as archive:
            archive.writestr("full.md", "test")
        status = {"code": 0, "data": {"extract_result": [
            {"state": "done", "full_zip_url": "https://download.example/test"},
        ]}}
        with TemporaryDirectory() as temp:
            output = Path(temp) / "result.zip"
            with patch("deepagents_lab.run_mineru_parse.urlopen", side_effect=[
                io.BytesIO(json.dumps(status).encode()), io.BytesIO(data.getvalue()),
            ]) as send:
                download("test", "test-token", output)
            checked, downloaded = (call.args[0] for call in send.call_args_list)
            self.assertEqual(checked.get_method(), "GET")
            self.assertTrue(checked.full_url.endswith("/extract-results/batch/test"))
            self.assertEqual(checked.get_header("Authorization"), "Bearer test-token")
            self.assertEqual(downloaded, "https://download.example/test")
            with ZipFile(output) as archive:
                self.assertEqual(archive.read("full.md"), b"test")

    def test_failed_status_does_not_publish_zip(self) -> None:
        """解析失败不下载或创建输出 ZIP。"""
        status = {"code": 0, "data": {"extract_result": [{"state": "failed"}]}}
        with TemporaryDirectory() as temp:
            output = Path(temp) / "result.zip"
            with patch("deepagents_lab.run_mineru_parse.urlopen", return_value=io.BytesIO(json.dumps(status).encode())) as send:
                with self.assertRaisesRegex(ValueError, "解析失败"):
                    download("test", "test-token", output)
            self.assertEqual(send.call_count, 1)
            self.assertFalse(output.exists())

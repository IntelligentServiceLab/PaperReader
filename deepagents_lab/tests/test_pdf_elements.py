"""元素提取的合成离线检查，不调用模型或真实渲染器。"""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import pymupdf

from deepagents_lab.documents.elements import (
    build_elements, file_hash, read_element, write_json,
)


class ElementChecks(unittest.TestCase):
    def test_sources_and_reproducibility(self):
        """检查混合内容、来源回查和重复构建。"""
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            pdf = root / "source.pdf"

            with pymupdf.open() as document:
                page = document.new_page(width=240, height=320)
                page.insert_text((25, 50), "Hello source")
                pixmap = pymupdf.Pixmap(
                    pymupdf.csRGB, pymupdf.IRect(0, 0, 2, 2), False
                )
                pixmap.clear_with(120)
                image = pixmap.tobytes("png")
                page.insert_image(
                    pymupdf.Rect(20, 60, 100, 100), stream=image
                )
                page.insert_image(
                    pymupdf.Rect(120, 60, 200, 100), stream=image
                )
                page.insert_text((25, 85), "overlap kept")
                document.new_page(width=240, height=320)
                document.save(pdf)

            imported = root / "imported"
            imported.mkdir()
            digest = file_hash(pdf)
            paper_id = f"sha256:{digest}"
            pages = []
            with pymupdf.open(pdf) as document:
                for number, page in enumerate(document, start=1):
                    text_path = f"page-{number}.txt"
                    image_path = f"page-{number}.png"
                    text = page.get_text(
                        "text",
                        flags=pymupdf.TEXTFLAGS_TEXT,
                        sort=False,
                        clip=pymupdf.INFINITE_RECT(),
                    )
                    (imported / text_path).write_text(
                        text, encoding="utf-8"
                    )
                    # 假文件只检查来源路径，不验证 PNG 图像质量。
                    (imported / image_path).write_bytes(b"fake PNG")
                    pages.append({
                        "source_id": f"{paper_id}:p{number}.page",
                        "pdf_page": number,
                        "text_path": text_path,
                        "image_path": image_path,
                        "text_characters": len(text),
                        "text_status": "present" if text.strip() else "empty",
                    })

            write_json(imported / "manifest.json", {
                "schema_version": "import_manifest_v2",
                "paper_id": paper_id, "source_sha256": digest,
                "source_pdf": str(pdf), "page_count": 2,
                "pages": pages,
            })

            before = {
                path.name: file_hash(path)
                for path in imported.iterdir()
            }
            first = root / "first"
            build_elements(imported, first)
            records = [
                json.loads(line)
                for line in (first / "pages.jsonl")
                .read_text(encoding="utf-8").splitlines()
            ]
            images = [
                item for item in records[0]["elements"]
                if item["type"] == "image"
            ]
            self.assertEqual(len(images), 2)
            self.assertEqual(
                images[0]["image"]["xref"],
                images[1]["image"]["xref"],
            )
            self.assertNotEqual(
                images[0]["element_id"], images[1]["element_id"]
            )
            self.assertIn("overlap kept", records[0]["text"])
            self.assertEqual(records[1]["text_status"], "empty")
            self.assertEqual(records[1]["elements"], [])

            for record in records:
                for item in record["elements"]:
                    result = read_element(
                        first, item["element_id"], imported
                    )
                    self.assertEqual(
                        result["source_page"]["source_id"],
                        item["source_id"],
                    )

            second = root / "second"
            build_elements(imported, second)
            self.assertEqual(
                (first / "pages.jsonl").read_bytes(),
                (second / "pages.jsonl").read_bytes(),
            )

            with patch(
                "deepagents_lab.documents.elements.EXTRACTOR_VERSION",
                "pdf_elements_test_v2",
            ):
                changed = build_elements(imported, root / "changed")
            original = json.loads(
                (first / "report.json").read_text(encoding="utf-8")
            )
            self.assertNotEqual(
                changed["recipe_id"], original["recipe_id"]
            )
            with self.assertRaises(FileExistsError):
                build_elements(imported, first)

            self.assertEqual(before, {
                path.name: file_hash(path)
                for path in imported.iterdir()
            })

            with patch(
                "deepagents_lab.documents.elements.extract_page",
                side_effect=RuntimeError("模拟提取失败"),
            ):
                with self.assertRaises(RuntimeError):
                    build_elements(imported, root / "failed")
            failure = json.loads(
                (root / "failed" / "report.json")
                .read_text(encoding="utf-8")
            )
            self.assertEqual(failure["status"], "failed")


if __name__ == "__main__":
    unittest.main()

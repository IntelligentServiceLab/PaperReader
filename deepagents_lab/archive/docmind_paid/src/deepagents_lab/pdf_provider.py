"""逐页读取 PDF 文本层，不判断阅读顺序或章节结构。"""

import argparse
import json
from collections.abc import Iterator
from pathlib import Path

import pymupdf


def iter_pdf_pages(pdf_path: Path) -> Iterator[dict]:
    """按 PDF 页序产出原始文本结构，一次产出一页。

    参数：
        pdf_path：要读取的本地 PDF 文件。
            pdf_page 从 1 开始；块和行的序号从 0 开始。
            来源 ID 仅在同一 PDF 版本和提取配置内使用。
    """
    flags = pymupdf.TEXTFLAGS_DICT & ~pymupdf.TEXT_PRESERVE_IMAGES

    with pymupdf.open(pdf_path) as document:
        for page in document:
            page_number = page.number + 1
            raw = page.get_text("dict", flags=flags, sort=False)
            blocks = []
            has_text = False

            for block_index, block in enumerate(raw["blocks"]):
                if block["type"] != 0:
                    continue

                block_id = f"p{page_number}-b{block_index}"
                lines = []

                for line_index, line in enumerate(block["lines"]):
                    spans = []
                    for span in line["spans"]:
                        text = span["text"]
                        if text.strip():
                            has_text = True

                        spans.append({
                            "text": text,
                            "font": span["font"],
                            "size": span["size"],
                            "flags": span["flags"],
                            "bbox": span["bbox"],
                        })

                    lines.append({
                        "id": f"{block_id}-l{line_index}",
                        "bbox": line["bbox"],
                        "direction": line["dir"],
                        "writing_mode": line["wmode"],
                        "spans": spans,
                    })

                blocks.append({
                    "id": block_id,
                    "bbox": block["bbox"],
                    "lines": lines,
                })

            yield {
                "pdf_page": page_number,
                "page_rect_unrotated": tuple(page.rect * page.derotation_matrix),
                "rotation": page.rotation,
                "reading_order": "unverified",
                "text_status": "present" if has_text else "no_text_extracted",
                "blocks": blocks,
            }

def main() -> None:
    """读取命令行指定的 PDF，向标准输出逐页写入 JSONL。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdf", type=Path, help="本地 PDF 路径")
    args = parser.parse_args()

    for page in iter_pdf_pages(args.pdf):
        print(json.dumps(page, ensure_ascii=True))


if __name__ == "__main__":
    main()
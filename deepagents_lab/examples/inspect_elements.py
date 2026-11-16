"""运行本地元素提取，并展示一次原页回查。"""

import argparse
import json
from pathlib import Path

from deepagents_lab.documents.elements import build_elements, read_element


def main() -> None:
    """提取到新目录，再回查首个文本和图片记录。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("import_dir", type=Path)
    parser.add_argument("output_dir", type=Path)
    parser.add_argument("--pdf", type=Path)
    args = parser.parse_args()

    report = build_elements(
        args.import_dir, args.output_dir, args.pdf
    )
    print(json.dumps(report, ensure_ascii=False, indent=2))

    shown = set()
    with (args.output_dir / "pages.jsonl").open(
        encoding="utf-8"
    ) as stream:
        for line in stream:
            page = json.loads(line)
            for element in page["elements"]:
                kind = element["type"]
                if kind in shown:
                    continue

                result = read_element(
                    args.output_dir, element["element_id"],
                    args.import_dir, args.pdf,
                )
                print({
                    "type": kind,
                    "element_id": element["element_id"],
                    "source_id": result["source_page"]["source_id"],
                    "bbox": element["bbox"],
                    "image_exists": result["source_page"]["image_exists"],
                })
                shown.add(kind)


if __name__ == "__main__":
    main()

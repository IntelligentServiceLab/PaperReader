import json
from pathlib import Path

from deepagents_lab.paper_access import read_paper_pages


def main():
    project_root = Path(__file__).resolve().parents[2]
    import_dir = project_root / "imports" / "yang2022"

    manifest = json.loads(
        (import_dir / "manifest.json").read_text(encoding="utf-8")
    )
    paper_id = manifest["paper_id"]

    page_number = int(input("读取 PDF 第几页：").strip())

    result = read_paper_pages(
        import_dir=import_dir,
        paper_id=paper_id,
        pdf_pages=[page_number],
    )

    print("\n读取记录：")
    print(
        json.dumps(
            result["reads"],
            ensure_ascii=False,
            indent=2,
        )
    )

    for span in result["evidence"]:
        print("\n证据 ID：", span["id"])
        print("论文 ID：", span["paper_id"])
        print("PDF 页码：", span["pdf_page"])
        print("\n页面原始文本：")
        print(span["text_layer"]["content"])


if __name__ == "__main__":
    main()
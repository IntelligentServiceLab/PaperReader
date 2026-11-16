import json
from pathlib import Path


def read_page(import_dir: Path, pdf_page: int) -> dict:
    """读取指定 PDF 页面的文本、图像路径和核验状态。"""
    if pdf_page < 1:
        raise ValueError("pdf_page 必须从 1 开始")

    evidence_path = import_dir / "evidence.json"

    if not evidence_path.is_file():
        raise FileNotFoundError(
            f"找不到证据文件：{evidence_path}"
        )

    evidence = json.loads(
        evidence_path.read_text(encoding="utf-8")
    )

    page_evidence = next(
        (
            item for item in evidence
            if item["pdf_page"] == pdf_page
        ),
        None,
    )

    if page_evidence is None:
        raise ValueError(
            f"PDF 中不存在第 {pdf_page} 页"
        )

    image_path = (
        import_dir
        / page_evidence["page_region"]["image_path"]
    )

    return {
        "evidence": page_evidence,  # 新增：保留完整证据及原文定位
        "pdf_page": pdf_page,
        "text": page_evidence["text_layer"]["content"],
        "image_path": image_path,
        "image_exists": image_path.is_file(),
        "verification": page_evidence["verification"],
    }

if __name__ == "__main__":
    import_dir = (
        Path(__file__).resolve().parents[2]
        / "imports"
        / "yang2022"
    )

    page = read_page(import_dir, pdf_page=5)

    print("页码：", page["pdf_page"])
    print("图像：", page["image_path"])
    print("图像存在：", page["image_exists"])
    print("核验状态：", page["verification"])

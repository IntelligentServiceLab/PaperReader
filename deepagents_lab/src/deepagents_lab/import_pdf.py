"""PDF 导入工具：保存逐页文本、原页图像、证据记录和导入清单。

阅读顺序建议：main → import_pdf → build_import → render_pages。
这个模块不调用模型。它只准备证据，不负责解释论文或判断公式是否正确。
文本层始终保留原始提取结果，后续原页核验也不应覆盖它。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import subprocess
import tempfile
from importlib.metadata import version
from pathlib import Path

from pypdf import PdfReader


def render_pages(pdf_path: Path, image_dir: Path, dpi: int, pdftoppm: str) -> str:
    """调用外部渲染工具生成 PNG，返回警告信息；渲染失败时抛出异常。

    pdftoppm 是 Poppler 提供的可执行程序，参数传入它的名称或完整路径。
    dpi 决定图像清晰度，也会影响生成时间和文件大小。
    """
    image_dir.mkdir(parents=True, exist_ok=True)
    prefix = image_dir / "page"
    # 用参数列表调用进程，路径包含空格时也能作为一个参数传递。
    command = [
        pdftoppm,
        "-r",
        str(dpi),
        "-png",
        str(pdf_path),
        str(prefix),
    ]
    # 收集输出，避免工具日志直接混入程序的 JSON 结果；最长允许执行 300 秒。
    completed = subprocess.run(command, capture_output=True, text=True, errors="replace", timeout=300)
    if completed.returncode:
        details = completed.stderr.strip() or completed.stdout.strip()
        raise RuntimeError(f"pdftoppm failed ({completed.returncode}): {details}")
    # 返回码为 0 也可能有字体替代等警告，需要保存在清单中供核查。
    return completed.stderr.strip()


def import_pdf(pdf_path: Path, output_dir: Path, dpi: int, pdftoppm: str) -> dict:
    """协调一次完整导入，成功后返回清单，并将结果写入新目录。

    这里负责输入检查和输出发布，具体提取工作交给 build_import。
    """
    # strict=True 要求源文件存在；输出目录还没创建，因此只转换为绝对路径。
    pdf_path = pdf_path.resolve(strict=True)
    output_dir = output_dir.resolve()
    if output_dir.exists():
        # 拒绝覆盖已有导入，避免重跑时损坏用户已核验的证据。
        raise FileExistsError(f"Output already exists; choose a new directory: {output_dir}")
    if not 36 <= dpi <= 300:
        raise ValueError("dpi must be between 36 and 300")
    reader = PdfReader(str(pdf_path))
    if reader.is_encrypted:
        raise ValueError("Encrypted PDFs are not supported by this prototype")
    if not reader.pages:
        raise ValueError("PDF has no pages")
    with pdf_path.open("rb") as source:
        # 根据文件字节生成指纹：相同文件得到相同 ID，但不同版本仍是不同文件。
        digest = hashlib.file_digest(source, "sha256").hexdigest()
    output_dir.parent.mkdir(parents=True, exist_ok=True)
    # 先写临时目录，再移动为正式结果。中途抛出异常时，with 自动清理临时内容。
    # 临时目录放在输出目录的父目录中，确保移动发生在同一文件系统上。
    with tempfile.TemporaryDirectory(prefix=".pdf-import-", dir=output_dir.parent) as temporary:
        staging = Path(temporary) / "result"
        manifest = build_import(reader, pdf_path, staging, dpi, pdftoppm, digest)
        staging.rename(output_dir)
    return manifest


def build_import(reader, pdf_path: Path, output_dir: Path, dpi: int, pdftoppm: str, digest: str) -> dict:
    """在给定目录构建导入结果：文本 → 初始证据 → 图像 → 清单。"""
    pages_dir = output_dir / "pages"
    text_dir = pages_dir / "text"
    image_dir = pages_dir / "images"
    text_dir.mkdir(parents=True, exist_ok=True)
    output_dir.mkdir(parents=True, exist_ok=True)

    pages = []     # 页面索引：告诉后续工具每页文本和图像在哪里。
    evidence = []  # 初始证据：保存正文和核验状态，供后续问答引用。
    paper_id = f"sha256:{digest}"
    for number, page in enumerate(reader.pages, start=1):
        # PDF 内页码从 1 开始；它与期刊印刷页码不同，不能直接当作印刷页码。
        # 扫描页可能没有文本层，此时保留空字符串，后续另做 OCR。
        text = page.extract_text() or ""
        text_path = text_dir / f"page-{number}.txt"
        text_path.write_text(text, encoding="utf-8")

        pages.append(
            {
                "pdf_page": number,
                # 相对于导入目录存路径，整个目录搬动后仍能定位文件。
                "text_path": str(text_path.relative_to(output_dir)).replace("\\", "/"),
                "image_path": f"pages/images/page-{number}.png",
                "text_characters": len(text),
                "text_extraction": "pypdf",
            }
        )

        # 当前只建立整页证据：没有可靠的区域坐标、印刷页码和公式关联时留空。
        # char_start/end 表示页文本中的 [起点, 终点)；整页跨度就是 [0, len(text))。
        # unverified 表示未经视觉核验；有图像不代表已经看过图像。
        evidence.append({
            "id": f"{paper_id}:p{number}.page", "paper_id": paper_id,
            "pdf_page": number, "printed_page": None,
            "locator": f"PDF page {number} (whole page)", "kind": "text",
            "text_layer": {"content": text, "char_start": 0, "char_end": len(text), "extraction_method": "pypdf"},
            "page_region": {"image_path": f"pages/images/page-{number}.png", "x0": None, "y0": None, "x1": None, "y1": None, "render_dpi": dpi},
            "verification": {"status": "unverified", "canonical_content": None, "differences": [], "reason": None, "confidence": "low"},
            "links": {"section_ids": [], "formula_ids": [], "variable_ids": [], "note_ids": []},
        })

    render_warnings = render_pages(pdf_path, image_dir, dpi, pdftoppm)
    # 多页 PDF 的渲染文件可能叫 page-01.png；统一成 page-1.png，匹配页面索引。
    for image in list(image_dir.glob("page-*.png")):
        number = int(image.stem.split("-")[-1])
        destination = image_dir / f"page-{number}.png"
        if image != destination:
            image.rename(destination)
    if len(list(image_dir.glob("page-*.png"))) != len(pages):
        raise RuntimeError("Rendered page count does not match extracted page count")
    # 数量相同也不保证每个页码都有图像，因此再逐页确认路径存在。
    for page in pages:
        if not (output_dir / page["image_path"]).is_file():
            raise RuntimeError(f"Missing image for PDF page {page['pdf_page']}")
    # ensure_ascii=False 保留中文，indent=2 使文件便于人工检查。
    (output_dir / "evidence.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2), encoding="utf-8")
    # manifest 是导入清单，不是论文阅读笔记：记录文件位置、工具版本及已知限制。
    manifest = {
        "schema_version": "import_manifest_v1",
        "paper_id": paper_id,
        "source_sha256": digest,
        "source_pdf": str(pdf_path),
        "source_metadata": "not extracted; title, DOI and printed pages require separate confirmation",
        "page_count": len(pages),
        "extraction": {"tool": "pypdf", "version": version("pypdf")},
        "render": {"tool": "pdftoppm", "dpi": dpi, "format": "png", "stderr": render_warnings},
        "evidence_path": "evidence.json",
        "pages": pages,
        "warnings": [
            "Text extraction is retained as-is; it is not a canonical formula representation.",
            "Formula and table verification must read the corresponding page image.",
            "Rendered images are not visually verified; inspect renderer font warnings before trusting symbols.",
            "Empty page text needs OCR or manual review; OCR is not implemented here.",
        ],
    }
    manifest_path = output_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return manifest


def main() -> None:
    """命令行入口：解析参数 → 调用导入函数 → 打印结果或报错。"""
    parser = argparse.ArgumentParser(description=__doc__)
    # 两个位置参数必须按顺序提供；type=Path 自动把字符串转换为路径对象。
    parser.add_argument("pdf", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--dpi", type=int, default=105)
    # 优先在 PATH 中查找 Poppler；也允许用户显式传入程序的完整路径。
    parser.add_argument("--pdftoppm", default=shutil.which("pdftoppm") or "pdftoppm")
    args = parser.parse_args()
    try:
        manifest = import_pdf(args.pdf, args.output, args.dpi, args.pdftoppm)
    except (FileExistsError, ValueError, RuntimeError, OSError, subprocess.TimeoutExpired) as exc:
        # 以非零退出码结束，便于调用方识别失败，不输出“导入成功”的结果。
        parser.exit(1, f"Import failed: {exc}\n")
    print(json.dumps({"output": str(args.output), "page_count": manifest["page_count"]}, ensure_ascii=False))


if __name__ == "__main__":
    # 直接运行这个文件时才执行；测试中 import 此模块不会启动命令行程序。
    main()

from pathlib import Path

from .read_page import read_page


def read_paper_pages(
    import_dir: Path,
    paper_id: str,
    pdf_pages: list[int],
) -> dict:
    """读取当前论文的指定页面，返回可引用证据和读取记录。"""
    if (
        not isinstance(pdf_pages, list)
        or not pdf_pages
        or any(
            type(page) is not int or page < 1
            for page in pdf_pages
        )
    ):
        raise ValueError("pdf_pages 必须是正整数非空列表")

    # 同一批读取中去掉重复页码，保留请求顺序。
    pages = list(dict.fromkeys(pdf_pages))

    evidence = []
    reads = []

    for page_number in pages:
        page = read_page(import_dir, page_number)
        span = page["evidence"]

        if span["paper_id"] != paper_id:
            raise ValueError("读取的页面不属于当前会话的论文")

        evidence.append(span)

        reads.append({
            "evidence_id": span["id"],
            "pdf_page": page_number,
            "text_status": (
                "available"
                if page["text"].strip()
                else "empty"
            ),
            "image_exists": page["image_exists"],
            "image_input_status": "not_sent",
        })

    return {
        "paper_id": paper_id,
        "method": "direct_page_read",
        "evidence": evidence,
        "reads": reads,
    }
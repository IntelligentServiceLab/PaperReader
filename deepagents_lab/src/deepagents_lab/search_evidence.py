import json
from pathlib import Path


def search_evidence(
    import_dir: Path,
    keywords: list[str],
    pdf_pages: list[int] | None = None,
    top_k: int = 3,
) -> list[dict]:
    """按关键词检索整页证据，返回匹配最多的前几页。"""
    if top_k < 1:
        raise ValueError("top_k 必须大于 0")

    # 去掉空词和重复词，避免重复关键词影响排序。
    keywords = list(dict.fromkeys(
        word.strip().casefold()
        for word in keywords
        if word.strip()
    ))

    if not keywords:
        raise ValueError("至少提供一个非空关键词")

    evidence = json.loads(
        (import_dir / "evidence.json").read_text(encoding="utf-8")
    )

    results = []

    for item in evidence:
        # None 表示不限制页码；空列表表示没有允许检索的页。
        if pdf_pages is not None and item["pdf_page"] not in pdf_pages:
            continue

        text = item["text_layer"]["content"].casefold()

        # 统计命中了哪些不同关键词，不按出现次数计分。
        matched_keywords = [
            keyword for keyword in keywords
            if keyword in text
        ]

        if not matched_keywords:
            continue

        results.append({
            "evidence": item,
            "matched_keywords": matched_keywords,
            "score": len(matched_keywords),
        })

    # 命中关键词越多越靠前，同分时按页码排列。
    results.sort(
        key=lambda result: (
            -result["score"],
            result["evidence"]["pdf_page"],
        )
    )

    return results[:top_k]
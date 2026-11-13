import re


def check_citations(answer: str, evidence: list[dict]) -> dict:
    """检查回答引用的 ID 是否存在于本轮候选证据中。"""
    # 约定模型引用格式为 [E:完整证据ID]。
    cited_ids = set(re.findall(r"\[E:([^\]\s]+)\]", answer))
    available_ids = {item["id"] for item in evidence}

    return {
        "cited_ids": sorted(cited_ids),
        "unknown_ids": sorted(cited_ids - available_ids),
        "has_citations": bool(cited_ids),
    }
"""把混合检索结果整理成可引用的证据和可选补读上下文。"""

from typing import TYPE_CHECKING

from langchain_core.documents import Document
from langchain_core.stores import InMemoryStore

from .hybrid_search import fetch_parent_contexts

if TYPE_CHECKING:
    from .visual_search import VisualIndex, VisualKind


def build_answer_context(
    fused_hits: list[tuple[Document, float, dict[str, int]]],
    parents: InMemoryStore | None,
    *,
    expand_parent: bool = False,
    visual_index: "VisualIndex | None" = None,
    image_kinds: "tuple[VisualKind, ...]" = (),
    top_k: int = 6,
) -> dict:
    """按全局排名选证据，再按类型取原文、对象或本地附件。

    参数：
        fused_hits：按 RRF 排序的 (子块, 融合分, 各路名次)。
        parents：正文父块存储；不补读父块时可传 None。
        expand_parent：是否补读排名最高且有父块的入选证据对应的父块。
        visual_index：产生这批图表命中的索引，用于按对象 ID 回查。
        image_kinds：本轮需要本地截图的类型，默认不取截图。
        top_k：全局证据数上限，正文和对象共用；0 表示不取证据。
    """
    if top_k < 0:
        raise ValueError("top_k 不能小于 0。")
    # selected 保留统一排名；回查和附件检查只在截取后执行。
    selected = fused_hits[:top_k]
    evidence = []
    for position, (doc, score, ranks) in enumerate(selected, start=1):
        # meta 保留命中子块的来源；旧正文没有 kind 时仍按正文处理。
        meta = doc.metadata
        kind = meta.get("kind", "text")
        if kind in ("text", "formula"):
            item = {
                "pdf_pages": list(meta["pdf_pages"]),
                "sources": [source.copy() for source in meta["sources"]],
            }
            if kind == "text":
                item.update(section=meta["section"], text=doc.page_content)
            else:
                # latex 是原始公式块，不从正文引用或编号推断公式。
                item["latex"] = doc.page_content
        elif kind in ("figure", "table"):
            if visual_index is None:
                raise ValueError("回查图表需要对应的索引。")
            item = visual_index.resolve(meta["child_id"], include_image=kind in image_kinds)
        else:
            raise ValueError(f"暂不支持的证据类型：{kind}")
        evidence.append({
            **item,
            "kind": kind,
            "child_id": meta["child_id"],
            "parent_id": meta.get("parent_id"),
            "citation_id": f"E{position}",
            "rrf_score": score,
            "ranks": ranks.copy(),
        })

    # context_child 可为正文、图、表或公式；没有可靠归属的一律跳过。
    context_child = next((doc for doc, _, _ in selected if doc.metadata.get("parent_id")), None)
    parent_contexts = []
    if expand_parent and context_child is not None:
        if parents is None:
            raise ValueError("补读父块需要父块存储。")
        for parent_id, parent in fetch_parent_contexts(parents, [context_child]):
            parent_contexts.append({
                "parent_id": parent_id,
                "text": parent.page_content,
                "object_child_ids": list(parent.metadata.get("object_child_ids", [])),
            })
    return {"evidence": evidence, "parent_contexts": parent_contexts}

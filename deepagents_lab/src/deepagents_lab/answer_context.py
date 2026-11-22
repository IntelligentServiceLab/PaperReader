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
    max_parents: int = 2,
    max_images: int = 4,
) -> dict:
    """按全局排名选证据，展开父块并顺藤摸瓜带出限额内的对象裁图。

    参数：
        fused_hits：按 RRF 排序的 (子块, 融合分, 各路名次)。
        parents：正文父块存储；不补读父块时可传 None。
        expand_parent：是否补读入选证据对应的正文父块。
        visual_index：产生这批图表和公式命中的索引，用于按对象 ID 回查。
        image_kinds：本轮允许附带本地截图的对象类型，默认不取截图。
        top_k：全局证据数上限，正文和对象共用；0 表示不取证据。
        max_parents：最多展开的不重复父块个数，默认 2。
        max_images：单轮返回给多模态模型的本地裁图数量上限，默认 4。
    """
    if top_k < 0 or max_parents < 0 or max_images < 0:
        raise ValueError("top_k、max_parents 和 max_images 不能小于 0。")
    # selected 保留统一排名；回查和附件检查只在截取后执行。
    selected = fused_hits[:top_k]
    evidence = []
    remaining_images = max_images
    seen_image_ids: set[str] = set()

    for position, (doc, score, ranks) in enumerate(selected, start=1):
        # meta 保留命中子块的来源；旧正文没有 kind 时仍按正文处理。
        meta = doc.metadata
        kind = meta.get("kind", "text")
        if kind == "text" or (kind == "formula" and visual_index is None):
            item = {
                "pdf_pages": list(meta["pdf_pages"]),
                "sources": [source.copy() for source in meta["sources"]],
            }
            if kind == "text":
                item.update(section=meta["section"], text=doc.page_content)
            else:
                item["latex"] = doc.page_content
        elif kind in ("figure", "table", "formula"):
            if visual_index is None:
                raise ValueError("回查对象需要对应的索引。")
            want_image = kind in image_kinds and remaining_images > 0
            item = visual_index.resolve(meta["child_id"], include_image=want_image)
            if item.get("image"):
                remaining_images -= 1
                seen_image_ids.add(meta["child_id"])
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

    # 按全局命中顺序收集最多 max_parents 个不重复父块；没有可靠归属的一律跳过。
    context_children: list[Document] = []
    seen_parent_ids: set[str] = set()
    for doc, _, _ in selected:
        pid = doc.metadata.get("parent_id")
        if pid and pid not in seen_parent_ids:
            seen_parent_ids.add(pid)
            context_children.append(doc)
            if len(context_children) >= max_parents:
                break

    parent_contexts = []
    if expand_parent and context_children:
        if parents is None:
            raise ValueError("补读父块需要父块存储。")
        for parent_id, parent in fetch_parent_contexts(parents, context_children):
            object_ids = list(parent.metadata.get("object_child_ids", []))
            related_objects = []
            # 顺藤摸瓜带出同父块下的关联对象，优先补齐未直接命中的裁图。
            if visual_index is not None:
                for object_id in object_ids:
                    if object_id in seen_image_ids:
                        continue
                    want_image = remaining_images > 0 and any(
                        f":{kind}:" in object_id for kind in image_kinds
                    )
                    obj = visual_index.resolve(object_id, include_image=want_image)
                    if obj.get("image"):
                        remaining_images -= 1
                        seen_image_ids.add(object_id)
                    related_objects.append(obj)
            parent_contexts.append({
                "parent_id": parent_id,
                "text": parent.page_content,
                "object_child_ids": object_ids,
                "related_objects": related_objects,
            })
    return {"evidence": evidence, "parent_contexts": parent_contexts}

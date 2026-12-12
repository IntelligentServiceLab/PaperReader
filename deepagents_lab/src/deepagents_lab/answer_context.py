"""把混合检索结果整理成可引用的证据和可选补读上下文。"""

from dataclasses import replace
from typing import TYPE_CHECKING

from langchain_core.documents import Document
from langchain_core.stores import InMemoryStore

from .answer_schema import AnswerContext, ContextItem, ParentContext, SourceRef
from .hybrid_search import fetch_parent_contexts

if TYPE_CHECKING:
    from .visual_search import VisualIndex, VisualKind


def _text_item(
    doc: Document,
    *,
    citation_id: str,
    score: float,
    ranks: dict[str, int],
) -> ContextItem:
    """把正文子块转换为正文证据条目。

    参数：
        doc：命中的正文子块文档，元数据包含 `child_id`、`pdf_pages`、`sources` 与 `section`。
        citation_id：本轮引用编号（如 `E1`）。
        score：RRF 融合分。
        ranks：各召回通道的名次映射。
    """
    meta = doc.metadata
    return ContextItem(
        kind="text",
        citation_id=citation_id,
        child_id=meta["child_id"],
        parent_id=meta.get("parent_id"),
        pdf_pages=list(meta["pdf_pages"]),
        sources=[SourceRef.from_dict(source) for source in meta["sources"]],
        section=meta["section"],
        # 优先取 raw_text 还原干净原文，避免把检索用的章节前缀重复展示给回答器。
        text=meta.get("raw_text", doc.page_content),
        rrf_score=score,
        ranks=ranks.copy(),
    )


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
) -> AnswerContext:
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

    返回：
        `AnswerContext` 证据包，包含带引用编号的直接证据与限额内的展开父块。
    """
    if top_k < 0 or max_parents < 0 or max_images < 0:
        raise ValueError("top_k、max_parents 和 max_images 不能小于 0。")
    # selected 保留统一排名；回查和附件检查只在截取后执行。
    selected = fused_hits[:top_k]
    evidence: list[ContextItem] = []
    # remaining_images 控制本轮发给模型的总裁图预算：优先保障直接检索命中的对象。
    remaining_images = max_images
    # seen_image_ids 记录已分配过裁图的对象 ID，避免后面父块展开时重复送同一张图。
    seen_image_ids: set[str] = set()

    for position, (doc, score, ranks) in enumerate(selected, start=1):
        # meta 保留命中子块的来源；旧正文没有 kind 时仍按正文处理。
        meta = doc.metadata
        kind = meta.get("kind", "text")
        citation_id = f"E{position}"

        if kind == "text" or (kind == "formula" and visual_index is None):
            if kind == "text":
                evidence.append(
                    _text_item(doc, citation_id=citation_id, score=score, ranks=ranks)
                )
            else:
                evidence.append(
                    ContextItem(
                        kind="formula",
                        citation_id=citation_id,
                        child_id=meta["child_id"],
                        parent_id=meta.get("parent_id"),
                        pdf_pages=list(meta["pdf_pages"]),
                        sources=[SourceRef.from_dict(source) for source in meta["sources"]],
                        latex=doc.page_content,
                        rrf_score=score,
                        ranks=ranks.copy(),
                    )
                )
            continue

        if kind not in ("figure", "table", "formula"):
            raise ValueError(f"暂不支持的证据类型：{kind}")
        if visual_index is None:
            raise ValueError("回查对象需要对应的索引。")
        # 只有类型在 image_kinds 中且尚有图片预算时，才解析本地裁图路径。
        want_image = kind in image_kinds and remaining_images > 0
        item = visual_index.resolve(meta["child_id"], include_image=want_image)
        if item.image is not None:
            remaining_images -= 1
            seen_image_ids.add(meta["child_id"])
        evidence.append(
            replace(item, citation_id=citation_id, rrf_score=score, ranks=ranks.copy())
        )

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

    parent_contexts: list[ParentContext] = []
    if expand_parent and context_children:
        if parents is None:
            raise ValueError("补读父块需要父块存储。")
        for parent_id, parent in fetch_parent_contexts(parents, context_children):
            object_ids = list(parent.metadata.get("object_child_ids", []))
            related_objects: list[ContextItem] = []
            # 顺藤摸瓜核心：如果正文父块命中了（例如正文写了“如图 3 所示”），
            # 把挂在同一父块下的未命中图/表/公式一并带出来，用剩余图片预算附带裁图。
            if visual_index is not None:
                for object_id in object_ids:
                    if object_id in seen_image_ids:
                        continue
                    want_image = remaining_images > 0 and any(
                        f":{obj_kind}:" in object_id for obj_kind in image_kinds
                    )
                    obj = visual_index.resolve(object_id, include_image=want_image)
                    if obj.image is not None:
                        remaining_images -= 1
                        seen_image_ids.add(object_id)
                    related_objects.append(obj)
            parent_contexts.append(
                ParentContext(
                    parent_id=parent_id,
                    text=parent.page_content,
                    section=str(parent.metadata.get("section") or ""),
                    pdf_pages=list(parent.metadata.get("pdf_pages") or []),
                    source_block_ids=list(parent.metadata.get("source_block_ids") or []),
                    object_child_ids=object_ids,
                    related_objects=related_objects,
                )
            )
    return AnswerContext(evidence=evidence, parent_contexts=parent_contexts)

"""基于统一 0–1000 坐标系的选区空间锚定与引用回指高亮坐标生成。"""

from typing import Any

from ..mineru import MinerUDocument
from .state import (
    COORD_SPACE,
    CitationHighlight,
    CitationTarget,
    Region,
    SelectionAnchor,
    validate_bbox,
)

_BLOCK_KIND_MAP = {
    "image": "figure",
    "table": "table",
    "equation": "formula",
}


def _bbox_overlap_ratio(
    box_a: tuple[float, float, float, float],
    box_b: tuple[float, float, float, float],
) -> float:
    """计算两个统一 0–1000 归一化矩形框的重叠比例。

    采用 `intersection_area / min(area_a, area_b)`，同时适配“划选大段落中的局部文字”
    和“框选包裹较小图表/公式”两种真实 PDF 交互场景。

    参数：
        box_a：第一个矩形框 `(x0, y0, x1, y1)`，坐标系为 `norm_1000_top_left`。
        box_b：第二个矩形框 `(x0, y0, x1, y1)`，坐标系为 `norm_1000_top_left`。

    返回：
        0.0 到 1.0 之间的重叠比例；无交集时返回 0.0。
    """
    ix0 = max(box_a[0], box_b[0])
    iy0 = max(box_a[1], box_b[1])
    ix1 = min(box_a[2], box_b[2])
    iy1 = min(box_a[3], box_b[3])
    if ix1 <= ix0 or iy1 <= iy0:
        return 0.0
    inter_area = (ix1 - ix0) * (iy1 - iy0)
    area_a = (box_a[2] - box_a[0]) * (box_a[3] - box_a[1])
    area_b = (box_b[2] - box_b[0]) * (box_b[3] - box_b[1])
    denom = min(area_a, area_b)
    return inter_area / denom if denom > 0 else 0.0


def resolve_selection(
    document: MinerUDocument,
    region: Region,
    *,
    selected_text: str = "",
    min_overlap_ratio: float = 0.05,
    paper_id: str | None = None,
) -> SelectionAnchor:
    """在 MinerU 文档同页内解析用户选区命中的正文块与图/表/公式对象。

    仅做同页空间锚定以消解指代，不会限制后续 Agent 的跨页全篇检索范围。

    参数：
        document：已加载的 MinerU 文档对象，其块坐标为左上原点 0–1000 归一化空间。
        region：用户划选或框选的区域对象（1-based `pdf_page` 与 `norm_1000_top_left` 坐标）。
        selected_text：可选的前端划选文本摘录，默认空串。
        min_overlap_ratio：判定命中的最小重叠比例阈值（范围 `[0, 1]`），默认 `0.05`。
        paper_id：可选论文标识，用于生成与 `VisualIndex` 一致的 `object_id`；
            省略时默认使用 `document.directory.name`。

    返回：
        包含 `anchor_block_ids`、`matched_texts` 和 `matched_objects` 的 `SelectionAnchor`。
    """
    if not isinstance(region, Region):
        raise TypeError("region 必须是 Region 实例。")
    if not (0.0 <= min_overlap_ratio <= 1.0):
        raise ValueError(f"min_overlap_ratio 必须在 [0, 1] 之间：{min_overlap_ratio}")

    resolved_paper_id = (paper_id or document.directory.name).strip()
    anchor_block_ids: list[str] = []
    matched_texts: list[dict[str, Any]] = []
    matched_objects: list[dict[str, Any]] = []

    for index, block in enumerate(document.blocks):
        if block["page_idx"] + 1 != region.pdf_page:
            continue
        raw_bbox = block.get("bbox")
        if raw_bbox is None:
            continue
        try:
            block_bbox = validate_bbox(raw_bbox)
        except ValueError:
            continue

        ratio = _bbox_overlap_ratio(region.bbox, block_bbox)
        if ratio < min_overlap_ratio:
            continue

        raw_type = block["type"]
        source_block_id = document.block_id(index)

        if raw_type == "text":
            text = (block.get("text") or "").strip()
            anchor_block_ids.append(source_block_id)
            matched_texts.append({
                "source_block_id": source_block_id,
                "pdf_page": region.pdf_page,
                "bbox": list(block_bbox),
                "coord_space": COORD_SPACE,
                "text": text,
                "overlap_ratio": round(ratio, 4),
            })
            continue

        kind = _BLOCK_KIND_MAP.get(raw_type)
        if kind is None:
            continue

        if kind == "formula":
            image = document.equation_image(index)
            caption_text = ""
            latex = block.get("text") or ""
        else:
            image = document.asset(block.get("img_path"))
            caption_text = "\n".join(block.get(f"{raw_type}_caption") or []).strip()
            latex = ""

        object_id = f"{resolved_paper_id}:{kind}:{source_block_id}"
        anchor_block_ids.append(source_block_id)
        matched_objects.append({
            "object_id": object_id,
            "source_block_id": source_block_id,
            "kind": kind,
            "pdf_page": region.pdf_page,
            "bbox": list(block_bbox),
            "coord_space": COORD_SPACE,
            "caption_text": caption_text,
            "latex": latex,
            "image_path": str(image) if image else None,
            "overlap_ratio": round(ratio, 4),
        })

    return SelectionAnchor(
        region=region,
        selected_text=selected_text,
        anchor_block_ids=anchor_block_ids,
        matched_texts=matched_texts,
        matched_objects=matched_objects,
    )


def _extract_highlights(item: dict[str, Any]) -> list[CitationHighlight]:
    """从单条证据或关联对象字典中提取去重后的统一坐标高亮框列表。

    参数：
        item：证据项或关联对象字典，包含 `sources` 列表或顶层 `pdf_page`/`source_block_id`/`bbox`。
    """
    raw_sources = item.get("sources")
    if not raw_sources and item.get("source_block_id") and item.get("pdf_page"):
        raw_sources = [{
            "pdf_page": item["pdf_page"],
            "source_block_id": item["source_block_id"],
            "bbox": item.get("bbox"),
        }]

    highlights: list[CitationHighlight] = []
    seen: set[tuple[int, str, tuple[float, float, float, float] | None]] = set()
    for src in raw_sources or []:
        page = src.get("pdf_page")
        block_id = src.get("source_block_id")
        if not page or not block_id:
            continue
        raw_bbox = src.get("bbox")
        norm_bbox: tuple[float, float, float, float] | None = None
        if raw_bbox is not None:
            try:
                norm_bbox = validate_bbox(raw_bbox)
            except ValueError:
                norm_bbox = None
        key = (int(page), str(block_id), norm_bbox)
        if key in seen:
            continue
        seen.add(key)
        highlights.append(
            CitationHighlight(
                pdf_page=int(page),
                source_block_id=str(block_id),
                bbox=norm_bbox,
                coord_space=COORD_SPACE,
            )
        )
    return highlights


def _extract_image_path(item: dict[str, Any]) -> str | None:
    """从证据项或关联对象中提取可选官方裁图路径。

    参数：
        item：证据项或关联对象字典，可能含 `image: {"path": ...}` 或 `image_path` 字段。
    """
    image_info = item.get("image")
    if isinstance(image_info, dict) and image_info.get("path"):
        return str(image_info["path"])
    if isinstance(item.get("image_path"), str) and item["image_path"]:
        return item["image_path"]
    return None


def build_citation_targets(
    context: dict[str, Any],
    citation_ids: list[str] | None = None,
) -> dict[str, dict[str, Any]]:
    """将 build_answer_context() 产出的证据与关联对象映射为前端可点击高亮的引用回指字典。

    编号规则与 `rag_answer.build_multimodal_messages()` 严格一致：
    - `context["evidence"]` 使用各项自带的 `citation_id`（`E1`、`E2`...）；
    - `context["parent_contexts"][].related_objects` 按遍历顺序依次编号为 `R1`、`R2`...。

    参数：
        context：`build_answer_context()` 返回的字典，包含 `evidence` 和 `parent_contexts`。
        citation_ids：可选的引用编号白名单（例如仅保留回答实际引用过的 `valid` 列表）；
            为 None 时返回全部可用引用编号的回指目标。

    返回：
        以 `citation_id` 为键、`CitationTarget.to_dict()` 为值的有序字典。
    """
    filter_set = set(citation_ids) if citation_ids is not None else None
    targets: dict[str, dict[str, Any]] = {}

    for index, item in enumerate(context.get("evidence", []), start=1):
        cid = item.get("citation_id") or f"E{index}"
        if filter_set is not None and cid not in filter_set:
            continue
        highlights = _extract_highlights(item)
        pages = list(item.get("pdf_pages") or sorted({h.pdf_page for h in highlights}))
        target = CitationTarget(
            citation_id=cid,
            kind=item.get("kind", "text"),
            pdf_pages=pages,
            highlights=highlights,
            image_path=_extract_image_path(item),
        )
        targets[cid] = target.to_dict()

    related_counter = 0
    for parent in context.get("parent_contexts", []):
        for obj in parent.get("related_objects", []):
            related_counter += 1
            cid = obj.get("citation_id") or f"R{related_counter}"
            if filter_set is not None and cid not in filter_set:
                continue
            highlights = _extract_highlights(obj)
            pages = list(
                obj.get("pdf_pages")
                or ([obj["pdf_page"]] if obj.get("pdf_page") else sorted({h.pdf_page for h in highlights}))
            )
            target = CitationTarget(
                citation_id=cid,
                kind=obj.get("kind", "object"),
                pdf_pages=pages,
                highlights=highlights,
                image_path=_extract_image_path(obj),
            )
            targets[cid] = target.to_dict()

    return targets

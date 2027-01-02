"""导入官方 MinerU 结果 ZIP，基于 content_list_v2 提供内容块、来源与官方裁图。"""

import argparse
import json
import math
import shutil
import tempfile
from pathlib import Path, PurePosixPath
from typing import Any
from zipfile import BadZipFile, ZipFile


def _local_path(root: Path, relative: str) -> Path:
    """解析结果目录内的相对路径，拒绝跨目录或 Windows 盘符路径。

    参数：
        root：已解析为绝对路径的结果根目录。
        relative：ZIP 成员名或 JSON 中的相对资源路径。
    """
    path = PurePosixPath(relative)
    if not path.parts or path.is_absolute() or ".." in path.parts or "\\" in relative or ":" in relative:
        raise ValueError("MinerU 结果包含不安全的路径。")
    result = (root / path).resolve()
    if not result.is_relative_to(root):
        raise ValueError("MinerU 结果路径越出了目录。")
    return result


def _flatten_spans(spans: list | None) -> str:
    """将 MinerU v2 的富文本 span 列表拼回连续字符串。

    参数：
        spans：v2 内容字段中的 span 列表（如 text、equation_inline）；为 None 或空列表时返回空串。
    """
    parts: list[str] = []
    for span in spans or []:
        if not isinstance(span, dict):
            continue
        text = span.get("content") or ""
        if not text:
            continue
        piece = f"${text}$" if span.get("type") == "equation_inline" else text
        if parts and not parts[-1][-1].isspace() and not piece[0].isspace():
            parts.append(" ")
        parts.append(piece)
    return "".join(parts).strip()


def _is_valid_bbox(raw: Any) -> bool:
    """判断对象是否为合法的四元数值矩形框 `[x0, y0, x1, y1]`。"""
    if not isinstance(raw, (list, tuple)) or len(raw) != 4:
        return False
    try:
        x0, y0, x1, y1 = (float(v) for v in raw)
    except (TypeError, ValueError):
        return False
    return (
        math.isfinite(x0)
        and math.isfinite(y0)
        and math.isfinite(x1)
        and math.isfinite(y1)
        and x1 > x0
        and y1 > y0
    )


def _normalize_bbox_to_1000(
    raw: Any,
    page_w: float | None = None,
    page_h: float | None = None,
) -> list[int] | None:
    """将原始坐标框规整为左上原点、0–1000 整数空间并裁剪至 `[0, 1000]`。

    参数：
        raw：原始 `[x0, y0, x1, y1]` 坐标。
        page_w：可选 PDF 页面宽度；同时提供 `page_w` 与 `page_h` 且大于 0 时按页尺寸缩放。
        page_h：可选 PDF 页面高度。
    """
    if not _is_valid_bbox(raw):
        return None
    x0, y0, x1, y1 = (float(v) for v in raw)
    if page_w and page_h and page_w > 0 and page_h > 0:
        x0 = (x0 / page_w) * 1000.0
        y0 = (y0 / page_h) * 1000.0
        x1 = (x1 / page_w) * 1000.0
        y1 = (y1 / page_h) * 1000.0
    nx0 = max(0, min(1000, round(x0)))
    ny0 = max(0, min(1000, round(y0)))
    nx1 = max(0, min(1000, round(x1)))
    ny1 = max(0, min(1000, round(y1)))
    if nx1 <= nx0 or ny1 <= ny0:
        return None
    return [nx0, ny0, nx1, ny1]


def _bbox_iou(a: list[int], b: list[int]) -> float:
    """计算两个归一化矩形框的交并比（IoU）。"""
    ix0 = max(a[0], b[0])
    iy0 = max(a[1], b[1])
    ix1 = min(a[2], b[2])
    iy1 = min(a[3], b[3])
    iw = max(0, ix1 - ix0)
    ih = max(0, iy1 - iy0)
    inter = iw * ih
    if inter <= 0:
        return 0.0
    area_a = max(1, (a[2] - a[0]) * (a[3] - a[1]))
    area_b = max(1, (b[2] - b[0]) * (b[3] - b[1]))
    return inter / (area_a + area_b - inter)


def _union_bbox(boxes: list[list[int]]) -> list[int]:
    """求一组矩形框的紧凑外接矩形。"""
    return [
        min(b[0] for b in boxes),
        min(b[1] for b in boxes),
        max(b[2] for b in boxes),
        max(b[3] for b in boxes),
    ]


def _cluster_lines_to_regions(
    lines: list[tuple[int, list[int], bool]],
    *,
    max_page: int | None = None,
) -> list[dict[str, Any]]:
    """按「页码 + 栏位」聚类有序行框，输出跨栏/跨页物理矩形列表。

    同时兼容 MinerU `layout.json` 中隐式跨页合并（续页行未携带 `page_idx`，但坐标从页底/右栏
    大幅回跳至左上角）的真实数据结构。

    参数：
        lines：按阅读顺序排列的 `(pdf_page_1based, norm_bbox, has_explicit_page)` 列表。
        max_page：可选总页数上限，用于防止隐式跨页页码越界。
    """
    if not lines:
        return []
    groups: list[tuple[int, list[list[int]]]] = []
    prev_page: int | None = None
    prev_box: list[int] | None = None
    implicit_page_offset = 0

    for raw_page, box, has_explicit_page in lines:
        effective_page = raw_page if has_explicit_page else (raw_page + implicit_page_offset)
        if prev_page is None or prev_box is None:
            groups.append((effective_page, [box]))
            prev_page = effective_page
            prev_box = box
            continue

        is_cross_page = effective_page != prev_page
        # 同页换栏判定：前一行位于左半栏、后一行位于右半栏且纵向明显回跳到上方
        is_col_jump = (
            not is_cross_page
            and prev_box[2] < 540
            and box[0] > 460
            and box[0] >= prev_box[2] - 20
            and box[1] < prev_box[1] - 30
        )
        # 隐式跨页判定：MinerU 将下一页续行并入当前页 para_block 且未标 page_idx。
        # 实测 21 篇真实论文发现：若次页顶部有图/表，续行 y0 往往落在 350~850（不一定 < 350）；
        # 而同一栏内相邻行不会大幅上跳，因此只要非同页左→右换栏且 y0 上跳 > 80 即判定为跨页。
        is_implicit_next_page = (
            not is_cross_page
            and not has_explicit_page
            and not is_col_jump
            and (prev_box[1] - box[1]) > 80
        )
        if is_implicit_next_page:
            next_page = prev_page + 1
            if max_page is None or next_page <= max_page:
                implicit_page_offset += 1
                effective_page = next_page
                is_cross_page = True
            else:
                # 越界时不虚构页码，仅切分为独立矩形避免跨越全页合并
                is_col_jump = True

        if is_cross_page or is_col_jump:
            groups.append((effective_page, [box]))
        else:
            groups[-1][1].append(box)
        prev_page = effective_page
        prev_box = box

    return [{"pdf_page": page_num, "bbox": _union_bbox(boxes)} for page_num, boxes in groups]


def _sanitize_source_regions(raw_regions: Any) -> list[dict[str, Any]]:
    """校验并规整 `source_regions` 列表为 `{pdf_page, bbox}` 字典列表。"""
    if not isinstance(raw_regions, list):
        return []
    out: list[dict[str, Any]] = []
    for item in raw_regions:
        if not isinstance(item, dict):
            continue
        raw_page = item.get("pdf_page")
        if raw_page is None and item.get("page_idx") is not None:
            try:
                raw_page = int(item["page_idx"]) + 1
            except (TypeError, ValueError):
                continue
        try:
            pdf_page = int(raw_page)
        except (TypeError, ValueError):
            continue
        bbox = _normalize_bbox_to_1000(item.get("bbox"))
        if pdf_page >= 1 and bbox is not None:
            out.append({"pdf_page": pdf_page, "bbox": bbox})
    return out


def _extract_raw_block_regions(page_idx: int, raw: dict) -> list[dict[str, Any]]:
    """优先从 content_list_v2 单块自带的多框/行框字段提取 `source_regions`。

    参数：
        page_idx：当前块所在的 0-based 页码下标。
        raw：content_list_v2.json 中的原始块字典。
    """
    explicit = _sanitize_source_regions(raw.get("source_regions"))
    if explicit:
        return explicit

    raw_bboxes = raw.get("bboxes")
    if isinstance(raw_bboxes, list):
        regions = []
        for candidate in raw_bboxes:
            bbox = _normalize_bbox_to_1000(candidate)
            if bbox is not None:
                regions.append({"pdf_page": page_idx + 1, "bbox": bbox})
        if regions:
            return regions

    raw_lines = raw.get("lines")
    if isinstance(raw_lines, list):
        line_entries: list[tuple[int, list[int], bool]] = []
        for ln in raw_lines:
            if not isinstance(ln, dict):
                continue
            bbox = _normalize_bbox_to_1000(ln.get("bbox"))
            if bbox is None:
                continue
            ln_page_idx = ln.get("page_idx")
            if isinstance(ln_page_idx, int) and ln_page_idx >= 0:
                ln_page = ln_page_idx + 1
                has_explicit = True
            elif isinstance(ln.get("pdf_page"), int) and ln["pdf_page"] >= 1:
                ln_page = ln["pdf_page"]
                has_explicit = True
            else:
                ln_page = page_idx + 1
                has_explicit = False
            line_entries.append((ln_page, bbox, has_explicit))
        clustered = _cluster_lines_to_regions(line_entries)
        if clustered:
            return clustered

    single = _normalize_bbox_to_1000(raw.get("bbox"))
    if single is not None:
        return [{"pdf_page": page_idx + 1, "bbox": single}]
    return []


def _layout_block_kind(layout_type: str, sub_type: str = "") -> str:
    """将 layout.json 的 `para_blocks[].type`（及可选 `sub_type`）映射为规范化块大类。

    MinerU 在 `layout.json` 中会将算法伪代码表示为 `type="code"`、`sub_type="algorithm"`
    且把实际 `lines` 放在子块 `code_body` 中，此处统一映射回 `"algorithm"`。
    """
    low = (layout_type or "").lower()
    sub_low = (sub_type or "").lower()
    if low in ("text", "title", "list", "paragraph"):
        return "text"
    if low == "ref_text":
        return "ref_text"
    if low == "algorithm" or (low == "code" and sub_low == "algorithm"):
        return "algorithm"
    return low


def _iter_layout_para_blocks(page_entry: dict) -> list[dict[str, Any]]:
    """展平 layout.json 单页中的 `para_blocks`（兼容嵌套 `blocks` 并透传父块语义类型）。"""
    result: list[dict[str, Any]] = []
    stack: list[tuple[dict[str, Any], str]] = [
        (item, "") for item in (page_entry.get("para_blocks") or []) if isinstance(item, dict)
    ]
    while stack:
        item, inherited_kind = stack.pop(0)
        cur_type = str(item.get("type") or "")
        cur_sub = str(item.get("sub_type") or "")
        cur_kind = _layout_block_kind(cur_type, cur_sub)
        # 父块为 code/algorithm 时，向子块 code_body 透传 algorithm 语义，避免展平后丢失归属
        next_inherited = (
            "algorithm"
            if cur_kind == "algorithm"
            else (inherited_kind if cur_type.lower() == "code_body" else "")
        )
        effective_kind = (
            inherited_kind
            if inherited_kind == "algorithm" and cur_type.lower() == "code_body"
            else cur_kind
        )
        if isinstance(item.get("lines"), list) and item.get("lines"):
            if effective_kind != cur_type.lower():
                result.append({**item, "type": effective_kind})
            else:
                result.append(item)
        nested = item.get("blocks")
        if isinstance(nested, list) and nested:
            children = [(child, next_inherited) for child in nested if isinstance(child, dict)]
            stack[0:0] = children
    return result


def _load_layout_page_entries(directory: Path) -> list[dict[str, Any]]:
    """读取 MinerU 同目录下的 `layout.json` 或 `*_middle.json` 分页版面结构；缺失或损坏时返回空列表。"""
    candidates: list[Path] = []
    layout_file = directory / "layout.json"
    if layout_file.is_file():
        candidates.append(layout_file)
    candidates.extend(sorted(directory.glob("*_middle.json")))
    for path in candidates:
        try:
            payload = json.loads(path.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError):
            continue
        pdf_info = payload.get("pdf_info") if isinstance(payload, dict) else None
        if isinstance(pdf_info, list):
            return [p for p in pdf_info if isinstance(p, dict)]
    return []


def _is_empty_table_block(block: dict[str, Any]) -> bool:
    """判断规范化后的 `table` 块是否为空壳续表占位块（表体 HTML、表题与脚注均为空）。"""
    if block.get("type") != "table":
        return False
    if str(block.get("table_body") or "").strip():
        return False
    if any(str(c).strip() for c in (block.get("table_caption") or [])):
        return False
    if any(str(f).strip() for f in (block.get("table_footnote") or [])):
        return False
    return True


def _is_margin_only_block(block: dict[str, Any]) -> bool:
    """判断块是否为页眉/页脚/页码/侧边行号等非正文页边元素，避免打断跨页表格链。"""
    return block.get("type") in (
        "page_number",
        "page_header",
        "page_footer",
        "page_aside_text",
        "header",
        "footer",
        "aside_text",
    )


def _load_deleted_table_body_bboxes(pdf_info: list[dict[str, Any]]) -> dict[int, list[list[int]]]:
    """从 `layout.json` 提取每页被 MinerU 合并后标记 `lines_deleted=True` 的续表 `table_body` 归一化框。"""
    deleted_by_page: dict[int, list[list[int]]] = {}
    for p_idx, page_entry in enumerate(pdf_info):
        page_size = page_entry.get("page_size")
        if (
            not isinstance(page_size, (list, tuple))
            or len(page_size) < 2
            or not isinstance(page_size[0], (int, float))
            or not isinstance(page_size[1], (int, float))
            or page_size[0] <= 0
            or page_size[1] <= 0
        ):
            continue
        pw = float(page_size[0])
        ph = float(page_size[1])
        boxes: list[list[int]] = []
        for pb in page_entry.get("para_blocks") or []:
            if not isinstance(pb, dict) or (str(pb.get("type") or "").lower() != "table"):
                continue
            for sb in pb.get("blocks") or []:
                if (
                    isinstance(sb, dict)
                    and str(sb.get("type") or "").lower() == "table_body"
                    and sb.get("lines_deleted") is True
                    and not (sb.get("lines") or [])
                ):
                    norm = _normalize_bbox_to_1000(sb.get("bbox"), pw, ph)
                    if norm is None:
                        norm = _normalize_bbox_to_1000(pb.get("bbox"), pw, ph)
                    if norm is not None:
                        boxes.append(norm)
        if boxes:
            deleted_by_page[p_idx] = boxes
    return deleted_by_page


def _attach_cross_page_table_regions(
    blocks: list[dict[str, Any]],
    pdf_info: list[dict[str, Any]],
) -> None:
    """将 MinerU 跨页续表空壳块的物理矩形合并至起始表块的 `source_regions`。

    MinerU v2 会将跨页表格（支持 2 页及多页链式跨页）的完整 HTML 合并进起始页 `table` 块，
    并在续页保留无标题、无 HTML、无脚注的空壳 `table` 块（且在 `layout.json` 中对应 `table_body`
    带 `lines_deleted: true`）。保留空壳块本身不删除，以防止后续 `p{page}-b{index}` 编号漂移。
    """
    has_layout = bool(pdf_info)
    deleted_by_page = _load_deleted_table_body_bboxes(pdf_info) if has_layout else {}

    active_table: dict[str, Any] | None = None
    last_table_page: int | None = None

    for block in blocks:
        if _is_margin_only_block(block):
            continue
        cur_page = int(block.get("page_idx", 0)) + 1
        if block.get("type") != "table":
            active_table = None
            last_table_page = None
            continue

        if not _is_empty_table_block(block):
            active_table = block
            last_table_page = cur_page
            continue

        if active_table is None or last_table_page is None or cur_page != last_table_page + 1:
            active_table = None
            last_table_page = None
            continue

        cont_bbox = _normalize_bbox_to_1000(block.get("bbox"))
        if cont_bbox is None:
            continue

        if has_layout:
            candidates = deleted_by_page.get(cur_page - 1) or []
            matched = any(
                _bbox_iou(cont_bbox, cand) >= 0.70
                or all(abs(cont_bbox[k] - cand[k]) <= 15 for k in range(4))
                for cand in candidates
            )
            if not matched:
                active_table = None
                last_table_page = None
                continue

        # 合并至起始表块的 source_regions，同时保持幂等去重
        regions = list(active_table.get("source_regions") or [])
        if not regions:
            primary_bbox = _normalize_bbox_to_1000(active_table.get("bbox"))
            if primary_bbox is not None:
                regions.append(
                    {"pdf_page": int(active_table.get("page_idx", 0)) + 1, "bbox": primary_bbox}
                )
        new_region = {"pdf_page": cur_page, "bbox": cont_bbox}
        if not any(
            int(r.get("pdf_page", 0)) == cur_page and r.get("bbox") == cont_bbox
            for r in regions
            if isinstance(r, dict)
        ):
            regions.append(new_region)
        active_table["source_regions"] = regions
        last_table_page = cur_page


def _attach_source_regions_from_layout(directory: Path, blocks: list[dict[str, Any]]) -> None:
    """利用 `layout.json`/`*_middle.json` 为跨栏/跨页正文块及跨页表格补齐 `source_regions`。

    参数：
        directory：已解包的 MinerU 结果根目录。
        blocks：已规范化的扁平块列表（原地更新 `source_regions`）。
    """
    pdf_info = _load_layout_page_entries(directory)
    # 即使缺少 layout.json，仍可基于 content_list_v2 的相邻空壳续表结构合并跨页表格区域
    _attach_cross_page_table_regions(blocks, pdf_info)
    if not pdf_info:
        return

    layout_by_page: dict[int, list[tuple[str, list[int], list[tuple[int, list[int], bool]]]]] = {}
    for p_idx, page_entry in enumerate(pdf_info):
        page_size = page_entry.get("page_size")
        if (
            not isinstance(page_size, (list, tuple))
            or len(page_size) < 2
            or not isinstance(page_size[0], (int, float))
            or not isinstance(page_size[1], (int, float))
            or page_size[0] <= 0
            or page_size[1] <= 0
        ):
            continue
        pw = float(page_size[0])
        ph = float(page_size[1])
        entries: list[tuple[str, list[int], list[tuple[int, list[int], bool]]]] = []
        for pb in _iter_layout_para_blocks(page_entry):
            kind = _layout_block_kind(str(pb.get("type") or ""), str(pb.get("sub_type") or ""))
            if kind not in ("text", "ref_text", "algorithm"):
                continue
            pb_bbox = _normalize_bbox_to_1000(pb.get("bbox"), pw, ph)
            if pb_bbox is None:
                continue
            line_entries: list[tuple[int, list[int], bool]] = []
            for ln in pb.get("lines") or []:
                if not isinstance(ln, dict):
                    continue
                ln_page_idx = ln.get("page_idx")
                if isinstance(ln_page_idx, int) and ln_page_idx >= 0 and ln_page_idx < len(pdf_info):
                    lp_size = pdf_info[ln_page_idx].get("page_size")
                    lpw = float(lp_size[0]) if isinstance(lp_size, list) and len(lp_size) >= 2 and lp_size[0] > 0 else pw
                    lph = float(lp_size[1]) if isinstance(lp_size, list) and len(lp_size) >= 2 and lp_size[1] > 0 else ph
                    ln_bbox = _normalize_bbox_to_1000(ln.get("bbox"), lpw, lph)
                    ln_page = ln_page_idx + 1
                    has_explicit = True
                else:
                    ln_bbox = _normalize_bbox_to_1000(ln.get("bbox"), pw, ph)
                    ln_page = p_idx + 1
                    has_explicit = False
                if ln_bbox is not None:
                    line_entries.append((ln_page, ln_bbox, has_explicit))
            if len(line_entries) >= 2:
                entries.append((kind, pb_bbox, line_entries))
        if entries:
            layout_by_page[p_idx] = entries

    if not layout_by_page:
        return

    max_page = len(pdf_info)
    for block in blocks:
        if block.get("type") not in ("text", "ref_text", "algorithm"):
            continue
        existing = block.get("source_regions") or []
        if len(existing) > 1:
            continue
        p_idx = int(block.get("page_idx", 0))
        candidates = layout_by_page.get(p_idx)
        if not candidates:
            continue
        v2_bbox = _normalize_bbox_to_1000(block.get("bbox"))
        if v2_bbox is None:
            continue
        bkind = _layout_block_kind(str(block.get("type") or ""))
        best_iou = 0.0
        best_lines: list[tuple[int, list[int], bool]] | None = None
        for cand_kind, cand_bbox, cand_lines in candidates:
            if cand_kind != bkind:
                continue
            iou = _bbox_iou(v2_bbox, cand_bbox)
            edges_close = all(abs(v2_bbox[k] - cand_bbox[k]) <= 12 for k in range(4))
            if (iou >= 0.70 or edges_close) and iou >= best_iou:
                best_iou = iou
                best_lines = cand_lines
        if not best_lines:
            continue
        regions = _cluster_lines_to_regions(best_lines, max_page=max_page)
        if len(regions) > 1:
            block["source_regions"] = regions


def _normalize_v2_block(page_idx: int, raw: dict) -> dict:
    """将单条 content_list_v2 块规范化为下游通用的扁平块结构。

    参数：
        page_idx：当前块所在的页码下标，从 0 开始。
        raw：content_list_v2.json 中单页列表里的原始块字典。
    """
    raw_type = raw["type"]
    content = raw.get("content") if isinstance(raw.get("content"), dict) else {}
    regions = _extract_raw_block_regions(page_idx, raw)
    base: dict[str, Any] = {"page_idx": page_idx, "bbox": raw.get("bbox")}
    if regions:
        base["source_regions"] = regions

    if raw_type == "title":
        level = content.get("level")
        text_level = level if isinstance(level, int) and level > 0 else 1
        return {**base, "type": "text", "text": _flatten_spans(content.get("title_content")), "text_level": text_level}

    if raw_type == "paragraph":
        return {**base, "type": "text", "text": _flatten_spans(content.get("paragraph_content")), "text_level": 0}

    if raw_type == "list":
        lines = [
            _flatten_spans(item.get("item_content"))
            for item in (content.get("list_items") or [])
            if isinstance(item, dict)
        ]
        text = "\n".join(line for line in lines if line)
        # 参考文献列表不混入正文分块；普通正文列表保留为正文参与检索。
        if content.get("list_type") == "reference_list":
            return {**base, "type": "ref_text", "text": text}
        return {**base, "type": "text", "text": text, "text_level": 0}

    if raw_type in ("image", "chart"):
        img_path = (content.get("image_source") or {}).get("path")
        caption = _flatten_spans(content.get(f"{raw_type}_caption"))
        footnote = _flatten_spans(content.get(f"{raw_type}_footnote"))
        return {
            **base,
            "type": "image",
            "img_path": img_path,
            "image_caption": [caption] if caption else [],
            "image_footnote": [footnote] if footnote else [],
        }

    if raw_type == "table":
        img_path = (content.get("image_source") or {}).get("path")
        caption = _flatten_spans(content.get("table_caption"))
        footnote = _flatten_spans(content.get("table_footnote"))
        return {
            **base,
            "type": "table",
            "img_path": img_path,
            "table_caption": [caption] if caption else [],
            "table_footnote": [footnote] if footnote else [],
            "table_body": content.get("html") or "",
        }

    if raw_type == "equation_interline":
        img_path = (content.get("image_source") or {}).get("path")
        return {
            **base,
            "type": "equation",
            "text": content.get("math_content") or "",
            "img_path": img_path,
        }

    if raw_type == "algorithm":
        img_path = (content.get("image_source") or {}).get("path")
        caption = _flatten_spans(content.get("algorithm_caption"))
        body = _flatten_spans(content.get("algorithm_content"))
        text = "\n\n".join(part for part in (caption, body) if part)
        return {
            **base,
            "type": "algorithm",
            "text": text,
            **({"img_path": img_path} if img_path else {}),
            **({"algorithm_caption": [caption]} if caption else {}),
        }

    if raw_type == "code":
        img_path = (content.get("image_source") or {}).get("path")
        caption = _flatten_spans(content.get("code_caption"))
        raw_code = content.get("code_content")
        if isinstance(raw_code, list):
            body = _flatten_spans(raw_code)
        elif isinstance(raw_code, str):
            body = raw_code.strip()
        else:
            raw_fallback = content.get("content")
            body = (
                _flatten_spans(raw_fallback)
                if isinstance(raw_fallback, list)
                else str(raw_fallback or "").strip()
            )
        text = "\n\n".join(part for part in (caption, body) if part)
        return {
            **base,
            "type": "code",
            "text": text,
            **({"img_path": img_path} if img_path else {}),
            **({"code_caption": [caption]} if caption else {}),
        }

    if raw_type == "page_footnote":
        raw_spans = content.get("page_footnote_content")
        text = _flatten_spans(raw_spans) if isinstance(raw_spans, list) else str(raw_spans or "").strip()
        return {**base, "type": "page_footnote", "text": text}

    return {**base, "type": raw_type}


class MinerUDocument:
    """读取同一个 MinerU 结果目录中的 content_list_v2 内容块与官方裁图。"""

    def __init__(self, directory: Path) -> None:
        """加载官方按页分组的 content_list_v2 并展平为保留阅读顺序的内容块。

        参数：
            directory：已解包的官方 ZIP 根目录，包含 *_content_list_v2.json 和图片目录。
        """
        self.directory = directory.resolve()
        listings = list(self.directory.glob("*_content_list_v2.json"))
        if len(listings) != 1:
            raise ValueError("结果目录应包含唯一的 *_content_list_v2.json。")
        pages = json.loads(listings[0].read_text(encoding="utf-8-sig"))
        if not isinstance(pages, list) or any(
            not isinstance(page, list) or any(
                not isinstance(block, dict) or not isinstance(block.get("type"), str)
                for block in page
            )
            for page in pages
        ):
            raise ValueError("MinerU content_list_v2 不是预期的按页分组结构。")

        self.blocks = [
            _normalize_v2_block(page_idx, block)
            for page_idx, page in enumerate(pages)
            for block in page
        ]
        _attach_source_regions_from_layout(self.directory, self.blocks)

    def block_id(self, index: int) -> str:
        """给当前结果中的块分配可回查的 ID。

        参数：
            index：块在扁平内容列表中的下标，从 0 开始。
        """
        return f"p{self.blocks[index]['page_idx'] + 1}-b{index}"

    def source(self, index: int) -> dict:
        """返回原始块来源，坐标使用 MinerU 左上原点、0–1000 归一化空间。

        参数：
            index：块在扁平内容列表中的下标，从 0 开始。
        """
        block = self.blocks[index]
        return {"pdf_page": block["page_idx"] + 1, "source_block_id": self.block_id(index),
                "bbox": block.get("bbox")}

    def asset(self, relative: str | None) -> Path | None:
        """返回本地裁图的绝对路径；不存在时返回 None。

        参数：
            relative：ZIP 内 `images/` 下的路径，或省略该前缀的文件名。
        """
        if not relative:
            return None
        if "/" not in relative:
            relative = "images/" + relative
        path = _local_path(self.directory, relative)
        return path if path.is_relative_to(self.directory / "images") and path.is_file() else None

    def equation_image(self, index: int) -> Path | None:
        """直接返回独立公式块自带的官方本地裁图路径；缺失时返回 None。

        参数：
            index：内容列表中的公式块下标，从 0 开始。
        """
        block = self.blocks[index]
        if block["type"] != "equation":
            return None
        return self.asset(block.get("img_path"))


def unpack_result(zip_path: Path, output: Path) -> MinerUDocument:
    """校验并解包 ZIP 到新目录，不修改原始 ZIP 或任何已有目录。

    参数：
        zip_path：从 MinerU 下载的原始结果 ZIP。
        output：尚不存在的输出目录，其父目录必须存在。
    """
    output = output.resolve()
    if output.exists():
        raise FileExistsError(f"结果目录已存在：{output}")
    with tempfile.TemporaryDirectory(
        prefix="mineru-", dir=output.parent, ignore_cleanup_errors=True
    ) as temp:
        stage = Path(temp).resolve() / "result"
        stage.mkdir()
        with ZipFile(zip_path) as archive:
            for member in archive.infolist():
                target = _local_path(stage, member.filename)
                if member.is_dir():
                    target.mkdir(parents=True, exist_ok=True)
                else:
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with archive.open(member) as source, target.open("xb") as sink:
                        shutil.copyfileobj(source, sink)
        MinerUDocument(stage)
        stage.rename(output)
        # 发布后重新定位资源路径，不保留临时解包路径。
        return MinerUDocument(output)


def main() -> None:
    """离线校验并解包官方结果 ZIP。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("zip", type=Path, help="MinerU 结果 ZIP")
    parser.add_argument("output", type=Path, help="新的结果目录")
    args = parser.parse_args()
    try:
        doc = unpack_result(args.zip, args.output)
    except (OSError, ValueError, KeyError, BadZipFile) as error:
        parser.exit(1, f"解包失败：{error}\n")
    print(f"已导入 {len(doc.blocks)} 个内容块：{doc.directory}")


if __name__ == "__main__":
    main()

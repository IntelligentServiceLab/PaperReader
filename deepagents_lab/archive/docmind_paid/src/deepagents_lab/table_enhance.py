"""用合裁图确认表题归属，表格数据始终沿用 DocMind 原始解析结果。"""

from collections.abc import Callable
from itertools import groupby
from pathlib import Path
from unicodedata import normalize

from .docmind_visual import run_visual_catalog, run_visual_cli
from .table_lookup import (
    build_table_record,
    normalize_table_number,
    table_caption_prefix,
    table_caption_text,
)

_PROMPT = """这是一张论文局部截图。B 开头的紫色编号是布局块 ID，不是表号。
根据画面，把同一页上归属于同一张表的题注块分到该表。中英文题注以及题注的多行都属于同一组。
只从给定的表格候选中选表体 ID，只从给定的题注候选中选题注 ID。每张表只能用一个表体块；
不要合并多张表，不把公式、图、正文、表内的列名或单元格、表下注释当成表题。
不确定就保留空的 caption_ids，并说明不确定点。不抄表格行列或数值。table_number 只抄已配对题注中的表号；不确定为 null。
只返回 JSON 对象，形如 {"tables":[{"table_id":"B3","caption_ids":["B1","B2"],"table_number":"1"}],"uncertainties":[]}。
每个块最多使用一次。"""


def _caption_roles(blocks: list[dict]) -> list[bool]:
    """按已知类型和错标写法圈出表题候选，不建立配对。

    参数：
        blocks：同页、按 index 排序的 DocMind 布局块列表。
    """
    roles = []
    bare_number = False
    for block in blocks:
        text = normalize("NFKC", table_caption_text(block))
        prefix = table_caption_prefix(text)
        kind = block["type"]
        # 英文缓存里 TABLE V 与全大写题名可能是连续的两个 figure_name 块。
        continuation = bare_number and text.isupper()
        roles.append(kind == "table_name" or (kind == "figure_name" and bool(prefix or continuation)))
        bare_number = kind == "figure_name" and prefix is not None and not text[prefix.end():].strip(" .:：")
    return roles


def collect_table_groups(data: dict) -> list[list[dict]]:
    """选择同页连续的表体和表题候选，不跨页拼接续表。

    参数：
        data：DocMind 缓存的 Data，含从 0 开始的 pageNum 和页内 index。
    """
    layouts = sorted(data["layouts"], key=lambda block: (block["pageNum"], block["index"]))
    groups = []
    for _, page in groupby(layouts, key=lambda block: block["pageNum"]):
        blocks = list(page)
        tagged = zip(blocks, _caption_roles(blocks), strict=True)
        for related, run in groupby(tagged, key=lambda pair: pair[1] or pair[0]["type"] == "table"):
            if related:
                group = [block for block, _ in run]
                if any(block["type"] == "table" for block in group):
                    groups.append(group)
    return groups


def _build_group_records(data, pdf, blocks, refs, payload, folder) -> list[dict]:
    """校验表题归属，再从同页 DocMind 块生成记录。

    参数：
        data：本次 DocMind 视觉缓存；表内容直接从 blocks 读取。
        pdf：打开的本地原 PDF；合裁图已由共用流程生成。
        blocks：本组按阅读顺序排列的原始块。
        refs：组内编号到原始页码、index 和来源 ID 的映射。
        payload：模型输出的 JSON 对象，包含 tables 和 uncertainties。
        folder：保存合裁图的组目录，目录名用于生成相对引用。
    """
    if not isinstance(payload, dict) or not isinstance(payload.get("tables"), list):
        raise ValueError("模型未返回 tables 数组。")
    notes = payload.get("uncertainties")
    if not isinstance(notes, list) or not all(isinstance(note, str) for note in notes):
        raise ValueError("模型未返回 uncertainties 字符串数组。")

    # by_tag 回查原块；table_ids 与 caption_ids 分开，防止交换表体和题注。
    by_tag = dict(zip(refs, blocks, strict=True))
    table_ids = [tag for tag, block in by_tag.items() if block["type"] == "table"]
    caption_ids = {tag for tag, is_caption in zip(refs, _caption_roles(blocks), strict=True) if is_caption}
    claims = {}
    used_captions = set()
    for row in payload["tables"]:
        if not isinstance(row, dict):
            raise ValueError("模型返回的表记录不是对象。")
        tag, titles, number = (row.get(key) for key in ("table_id", "caption_ids", "table_number"))
        if not isinstance(tag, str) or tag not in table_ids or tag in claims:
            raise ValueError("表体块不存在、类型不符或重复归属。")
        if (not isinstance(titles, list)
                or any(not isinstance(t, str) or t not in caption_ids for t in titles)
                or len(set(titles)) != len(titles) or used_captions.intersection(titles)):
            raise ValueError("题注块不存在、类型不符或重复归属。")
        if number is not None and not isinstance(number, str):
            raise ValueError("表号必须是字符串或 null。")
        # 模型只提出配对。查号还要有被配对的 DocMind 题注文本支撑，避免模型猜号。
        title_blocks = [block for ref, block in by_tag.items() if ref in titles]
        supported = {
            normalize_table_number(prefix["number"])
            for block in title_blocks if (prefix := table_caption_prefix(table_caption_text(block)))
        }
        supported.discard(None)
        normalized = normalize_table_number(number) if isinstance(number, str) else None
        # 图上编号不清或与已配题注不一致时保留题注，但不开放精确查号。
        table_number = normalized if len(supported) == 1 and normalized in supported else None
        used_captions.update(titles)
        claims[tag] = (table_number, title_blocks)

    records = []
    for tag in table_ids:
        # 无题注的表仍保留可检索内容，不因模型漏报而丢掉原始表格。
        table_number, titles = claims.get(tag, (None, []))
        record = build_table_record(by_tag[tag])
        caption_text = "\n".join(filter(None, (table_caption_text(block) for block in titles)))
        records.append({
            **record,
            "table_number": table_number,
            "caption_text": caption_text or None,
            "caption_status": "vlm_matched" if titles else "unresolved",
            "caption_source_block_ids": [block["uniqueId"] for block in titles],
            "caption_indices": [block["index"] for block in titles],
            "table_index": by_tag[tag]["index"],
            "group_crop_path": f"{folder.name}/group-crop.png",
            "search_text": "\n\n".join(filter(None, (caption_text, record["search_text"]))),
        })
    return records


def build_enhanced_table_catalog(
    data: dict,
    pdf_path: Path,
    output_dir: Path,
    identify: Callable[[Path, str], dict],
    *,
    group: int | None = None,
) -> Path:
    """生成同页视觉配对的表目录，不跨页合并或转写表数据。

    参数：
        data：带 page_images 与布局块坐标的 DocMind 缓存 Data。
        pdf_path：与缓存对应的原 PDF 路径。
        output_dir：本次新输出目录。
        identify：接收局部标注 PNG 的路径和提示词，返回模型 JSON。
        group：可选，从 1 开始的单个合裁组序号，默认处理全篇。
    """
    return run_visual_catalog(
        data, pdf_path, output_dir, identify, groups=collect_table_groups(data),
        instruction=_PROMPT, materialize=_build_group_records, filename="table_catalog.json", group=group,
        candidate_types={"table": "表体候选", "table_name": "题注候选", "figure_name": "题注候选"},
    )


def main() -> None:
    """加载视觉配置，为 DocMind 表格确认同页表题。"""
    run_visual_cli(__doc__, build_enhanced_table_catalog)


if __name__ == "__main__":
    main()

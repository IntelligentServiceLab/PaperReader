"""从 DocMind 布局块登记表格，并记录可回查的表题候选。"""

import argparse
import json
import re
import unicodedata
from itertools import groupby
from pathlib import Path

# 匹配中英文题注开头，不匹配正文中的 «见表 1»；罗马数字另行检查。
_NUMBER = r"(?:[0-9]+|[IVXLCDM]+)"
_TABLE_PREFIX = re.compile(rf"^(?:table\s+|表\s*)(?P<number>{_NUMBER})(?![A-Za-z0-9])", re.IGNORECASE | re.ASCII)
_ROMAN = re.compile(r"M{0,3}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})")
_ROMAN_VALUES = {"I": 1, "V": 5, "X": 10, "L": 50, "C": 100, "D": 500, "M": 1000}


def table_caption_text(block: dict) -> str:
    """从一个 DocMind 题注候选块读取文字。

    参数：
        block：原始 DocMind 布局块，优先读取 text，其次读取 markdownContent。
    """
    text = (block.get("text") or block.get("markdownContent") or "").lstrip(" >\t\r\n")
    return text.strip()


def table_caption_prefix(text: str) -> re.Match[str] | None:
    """在规范化后的题注开头识别候选表号，不做归属判断。

    参数：
        text：原始题注文字；返回的匹配位置对应 NFKC 规范化后的版本。
    """
    return _TABLE_PREFIX.match(unicodedata.normalize("NFKC", text))


def normalize_table_number(reference: str) -> str | None:
    """把独立表号规范为十进制字符串，不从整句提取号码。

    参数：
        reference：一个表号，例如「表 1」「TABLE V」或「5」。
    """
    text = unicodedata.normalize("NFKC", reference).strip()
    match = _TABLE_PREFIX.fullmatch(text)
    number = (match["number"] if match else text).upper()
    if re.fullmatch(r"[0-9]+", number):
        return number.lstrip("0") or None
    if not number or not _ROMAN.fullmatch(number):
        return None
    # 下一个罗马数字更大时，本位执行减法，例如 IV = -1 + 5。
    values = [_ROMAN_VALUES[character] for character in number]
    return str(sum(-value if index + 1 < len(values) and value < values[index + 1] else value
                   for index, value in enumerate(values)))


def build_table_record(block: dict) -> dict:
    """从一个原表块保留数据，并构建不经模型改写的召回文字。

    参数：
        block：同一页的 DocMind table 块，pageNum 从 0 开始；cells 的 xsc、ysc 从 0 开始。
    """
    markdown = block.get("markdownContent") or ""
    cells = block.get("cells") or []
    search_text = markdown.strip()
    if not search_text and cells:
        # Markdown 缺失时按单元格起始行列拼接原文；不凭空填充合并格。
        rows: dict[int, list[str]] = {}
        for cell in sorted(cells, key=lambda item: (item["ysc"], item["xsc"])):
            text = " ".join((part.get("text") or part.get("markdownContent") or "").strip()
                            for part in cell.get("layouts", []))
            rows.setdefault(cell["ysc"], []).append(text)
        search_text = "\n".join(" | ".join(values) for values in rows.values())
    return {
        "source_block_id": block["uniqueId"],
        "pdf_page": block["pageNum"] + 1,
        "markdown": markdown,
        "cells": cells,
        "search_text": search_text,
    }


def build_table_catalog(result: dict) -> list[dict]:
    """登记单篇论文的所有表格，不根据表题文字识别表格。

    参数：
        result：已保存的单篇论文 DocMind 解析结果。
            布局块的 pageNum 从 0 开始；输出的 pdf_page 从 1 开始。

    返回：
        按原文顺序排列的表格记录。表题状态为 unresolved（未定位）、
        adjacent_candidate（相邻候选）或 ambiguous（关联有歧义）。
    """
    # layouts 是按页、按页内序号排列的原始块；block 是其中一块。
    layouts = sorted(
        result["Data"]["layouts"],
        key=lambda block: (block["pageNum"], block["index"]),
    )

    # tables 按块在 layouts 中的位置 position 存放表格。无表题也先登记。
    tables = {
        position: {
            **build_table_record(block),
            "caption_status": "unresolved",
            "caption_candidates": [],
        }
        for position, block in enumerate(layouts)
        if block["type"] == "table"
    }
    # 解决表格标题太长跨行的被错误解析的问题
    # groups 按页和块类型划分连续区域；item 是 (位置, 原始块)。
    groups = groupby(
        enumerate(layouts),
        key=lambda item: (item[1]["pageNum"], item[1]["type"] == "table_name"),
    )
    # 去进行表格标题和表格的匹配
    # page 是从 0 开始的页码；is_caption 表示这组是否为连续的表题块。
    for (page, is_caption), group in groups:
        if not is_caption:
            continue

        # run 是这一组原始表题，可能含中英文两条；neighbors 是同页相邻表的位置。
        run = list(group)
        neighbors = [
            position
            for position in (run[0][0] - 1, run[-1][0] + 1)
            if position in tables and layouts[position]["pageNum"] == page
        ]

        # 没有相邻表则不猜；两边都有表则不能确定这组表题属于哪一张。
        if len(neighbors) != 1:
            for position in neighbors:
                tables[position]["caption_status"] = "ambiguous"
                tables[position]["caption_candidates"] = []
            continue

        # table 是唯一的相邻表；已有另一组候选时，不任选一组覆盖。
        table = tables[neighbors[0]]
        if table["caption_status"] != "unresolved":
            table["caption_status"] = "ambiguous"
            table["caption_candidates"] = []
            continue

        table["caption_status"] = "adjacent_candidate"
        table["caption_candidates"] = [
            {
                "source_block_id": block["uniqueId"],
                "markdown": block.get("markdownContent") or "",
            }
            for _, block in run
        ]

    return list(tables.values())


def lookup_table(catalog_path: Path, reference: str) -> dict:
    """按表号查增强目录，返回包含原表 Markdown、cells 和页码的记录。

    参数：
        catalog_path：已发布的 table_catalog.json 路径，不是原始 DocMind JSON。
        reference：单个表号；表题未编号或归属未确认的记录不参加精确回查。
    """
    number = normalize_table_number(reference)
    if number is None:
        return {"status": "unsupported_reference"}
    records = json.loads(catalog_path.read_text(encoding="utf-8-sig"))
    if not isinstance(records, list):
        raise ValueError("按表号回查需要 table_catalog.json。")
    matches = [record for record in records if record.get("table_number") == number]
    if not matches:
        return {"status": "not_found", "table_number": number}
    if len(matches) > 1:
        return {"status": "ambiguous", "table_number": number, "candidates": [
            {key: record[key] for key in ("pdf_page", "caption_text", "source_block_id")}
            for record in matches
        ]}
    return {"status": "found", "record": matches[0]}


def main() -> None:
    """从 DocMind 缓存预览表目录，或从增强目录按表号取回原表。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("json_path", type=Path, help="DocMind 布局缓存或已识别的表目录 JSON")
    parser.add_argument("--table", help="从增强目录查单个表号，例如『表 1』或『TABLE V』")
    args = parser.parse_args()
    if args.table is None:
        data = json.loads(args.json_path.read_text(encoding="utf-8-sig"))
        result = build_table_catalog(data)
    else:
        result = lookup_table(args.json_path, args.table)
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()

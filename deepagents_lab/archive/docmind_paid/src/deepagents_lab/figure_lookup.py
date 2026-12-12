"""从本地 DocMind 布局缓存预览图目录，不读取远程图片。"""

import argparse
import json
import re
from itertools import groupby
from pathlib import Path
import unicodedata

# 仅排除带明确编号的表题，例如 TABLE V、Table 2、表 3。
# 这不是图题识别器：不匹配只表示没有被这条规则排除。
_TABLE_PREFIX = re.compile(
    r"^\s*(?:table\s+(?:[0-9]+|[ivxlcdm]+)\b|表\s*[0-9]+)",
    re.IGNORECASE,
)


def _is_caption_block(block: dict) -> bool:
    """判断布局块是否可参与图题候选分组。

    参数：
        block：一个 DocMind 原始布局块；用 type 和 text 判断，
            不修改块内容，也不确认图题归属。
    """
    # text 是 DocMind 保存的原文；strip 只用于判断是否为空。
    text = block.get("text") or ""
    return (
        block["type"] == "figure_name"
        and bool(text.strip())
        and _TABLE_PREFIX.match(text) is None
    )


def build_figure_catalog(result: dict) -> list[dict]:
    """按布局顺序登记图块，并标记同页相邻的图题候选。

    参数：
        result：已解析的单篇 DocMind 缓存，布局块位于 Data.layouts。
            pageNum 从 0 开始；输出的 pdf_page 从 1 开始。

    返回：
        每个 figure 块对应一条记录；相邻候选不代表已确认。
    """
    # layouts 是完整的有序布局；block 是其中一个原始块。
    layouts = sorted(
        result["Data"]["layouts"],
        key=lambda block: (block["pageNum"], block["index"]),
    )

    # figures 按 position（块在排序列表里的位置，不是 DocMind index）登记。
    figures = {
        position: {
            "source_block_id": block["uniqueId"],
            "pdf_page": block["pageNum"] + 1,
            "caption_status": "unresolved",
            "caption_candidates": [],
            "image_ref": block.get("markdownContent") or None,
        }
        for position, block in enumerate(layouts)
        if block["type"] == "figure"
    }

    # groups 按页和候选资格分组；item 是 (排序位置, 原始块)。
    # 不预先删除错标表题，否则它两边的块会被误认为相邻。
    groups = groupby(
        enumerate(layouts),
        key=lambda item: (item[1]["pageNum"], _is_caption_block(item[1])),
    )
    # caption_runs 用图题组两端的排序位置指向同一组。
    # 图只可能和组的首块或尾块紧邻，因此不需要登记组内其他位置。
    caption_runs: dict[int, list[tuple[int, dict]]] = {}
    for (_, is_caption), group in groups:
        # is_caption 表示该组是否由图题候选块组成；group 是当前分组。
        if not is_caption:
            continue

        # run 是一组连续的同页图题，每项为（排序位置，原始布局块）。
        run = list(group)
        caption_runs[run[0][0]] = run
        caption_runs[run[-1][0]] = run

    # used_groups 记录已配对的图题组，用组内首块的排序位置作为标识。
    used_groups: set[int] = set()
    for position, figure in figures.items():
        # position 是当前图在完整布局列表中的位置；figure 是图目录记录。
        # neighbor 先取前一块，再取后一块；不跳过正文或其他布局块。
        for neighbor in (position - 1, position + 1):
            run = caption_runs.get(neighbor)
            if run is None:
                continue

            # group_start 是组标识；first_block 的页码代表整组的页码。
            group_start, first_block = run[0]
            if (
                    group_start in used_groups
                    or first_block["pageNum"] != layouts[position]["pageNum"]
            ):
                continue

            # 保留图题原文和来源 ID；标为规则匹配候选，不标为已核实。
            figure["caption_status"] = "adjacent_candidate"
            figure["caption_candidates"] = [
                {"source_block_id": block["uniqueId"], "text": block["text"]}
                for _, block in run
            ]
            used_groups.add(group_start)
            break
    return list(figures.values())

def attach_visual_descriptions(catalog: list[dict], audit_dir: Path) -> list[dict]:
    """把同一 DocMind 任务的逐块视觉描述补到图目录，不改变图题关联。

    参数：
        catalog：build_figure_catalog() 返回的图目录，pdf_page 从 1 开始。
        audit_dir：同一份 DocMind 缓存对应的逐块 VLM 验收结果目录。

    返回：
        新的图目录；没有合格视觉描述的图块，visual_description 为 None。
    """
    if not audit_dir.is_dir():
        raise ValueError(f"视觉验收目录不存在：{audit_dir}")

    # descriptions 用（PDF 页码，原始图块 ID）定位描述，不用图号做关联。
    descriptions: dict[tuple[int, str], str] = {}
    for path in sorted(audit_dir.glob("block-*-vlm.json")):
        # record 是一次逐块调用的保存记录；result 是模型返回的内容。
        record = json.loads(path.read_text(encoding="utf-8"))
        result = record.get("result")
        if (
            record.get("finish_reason") != "stop"
            or not isinstance(result, dict)
            or result.get("target_kind") != "figure"
        ):
            continue

        # description 只取框内画面描述，不读模型图号、标题或框外上下文。
        description = result.get("visible_description")
        if not isinstance(description, str) or not description.strip():
            continue

        # key 标识当前任务中一个可回查的图块；不静默覆盖重复结果。
        key = (record["pdf_page"], record["source_block_id"])
        if key in descriptions:
            raise ValueError(f"同一图块有多份视觉描述：{key}")
        descriptions[key] = description.strip()

    # figure 是已有图目录记录。只增加描述字段，原有候选和状态保持不变。
    return [
        {
            **figure,
            "visual_description": descriptions.get(
                (figure["pdf_page"], figure["source_block_id"])
            ),
        }
        for figure in catalog
    ]

def normalize_figure_number(reference: str) -> str | None:
    """将 reference 指定的单个图号转成统一编号，例如图二、Fig. 2 → 2。

    reference 可以是纯编号或带图前缀的引用，不接受整句问题。
    中文数字第一版支持一到九十九；不支持子图编号或罗马数字。
    """
    # text 经 NFKC 规范化后，全角数字也能按普通数字匹配。
    text = unicodedata.normalize("NFKC", reference).strip()
    match = re.fullmatch(
        r"(?:(?:图|fig(?:ure)?\.?)\s*)?([0-9]+|[一二三四五六七八九十]+)",
        text,
        flags=re.IGNORECASE,
    )
    if not match:
        return None

    number = match[1]  # 去掉图号前缀后的编号，例如「二」或「02」。
    if number.isascii():
        return number.lstrip("0") or None

    digits = {char: i for i, char in enumerate("一二三四五六七八九", 1)}
    if number in digits:
        return str(digits[number])

    # tens 捕获十位和个位；「十二」省略十位的「一」，「二十」省略个位。
    tens = re.fullmatch(r"([一二三四五六七八九]?)十([一二三四五六七八九]?)", number)
    if not tens:
        return None
    return str(10 * digits.get(tens[1], 1) + digits.get(tens[2], 0))


def lookup_figure(catalog_path: Path, reference: str) -> dict:
    """在单篇论文的本地图目录里精确查图号。

    参数：
        catalog_path：图目录 JSON 文件路径；图片路径相对于它所在的目录解析。
        reference：一个图号引用，如「图二」。同号有多条时返回候选，不猜选。
    """
    number = normalize_figure_number(reference)
    if number is None:
        return {"status": "unsupported_reference"}

    # records 是已识别的图目录，不是原始 DocMind 布局 JSON。
    records = json.loads(catalog_path.read_text(encoding="utf-8-sig"))
    if not isinstance(records, list):
        raise ValueError("按图号回查需要 figure_catalog.json，不是布局 JSON。")

    # 增强目录允许保留未配到图题的图；这些记录不参加精确图号查找。
    matches = [
        r for r in records
        if isinstance(r.get("figure_number"), str)
        and normalize_figure_number(r["figure_number"]) == number
    ]
    if not matches:
        return {"status": "not_found", "figure_number": number}
    if len(matches) > 1:
        return {
            "status": "ambiguous",
            "figure_number": number,
            "candidates": [
                {"pdf_page": r["pdf_page"], "caption_text": r["caption_text"]}
                for r in matches
            ],
        }

    record = matches[0]
    image = resolve_catalog_image(record, catalog_path)
    return {
        "status": "found",
        "record": record,
        "display_image_path": image["path"] if image else None,
        "display_image_kind": image["kind"] if image else None,
    }


def resolve_catalog_image(record: dict, catalog_path: Path) -> dict[str, str] | None:
    """解析已保存的本地图像引用，不下载图片也不重新裁图。

    参数：
        record：已按编号或对象 ID 命中的图表目录记录。
        catalog_path：目录 JSON 路径；图像只允许位于此文件的父目录内。
    """
    # base 是资源允许的根目录；单图优先，合裁图只作为明确标注的回退。
    base = catalog_path.resolve().parent
    for field, kind in (("image_path", "local_pdf_render"), ("group_crop_path", "group_crop")):
        relative = record.get(field)
        if not relative or Path(relative).is_absolute():
            continue
        # path 是解析后的本地路径；先检查范围，再检查文件是否存在。
        path = (base / relative).resolve()
        if path.is_relative_to(base) and path.is_file():
            return {"path": str(path), "kind": kind}
    return None


def main() -> None:
    """读取命令行指定的本地 UTF-8 JSON，并打印图目录。"""
    # parser 只接收一个本地文件路径；args 是解析得到的命令行参数。
    parser = argparse.ArgumentParser(description="离线预览 DocMind 图目录")
    parser.add_argument("json_path", type=Path, help="本地 DocMind JSON 文件")
    parser.add_argument("--figure", help="从图目录查单个图号，例如图二")
    args = parser.parse_args()  # 替换原有这行，不重复解析参数。

    if args.figure is not None:
        # 带 --figure 时，位置参数指向识别后的图目录；否则沿用原布局预览。
        hit = lookup_figure(args.json_path, args.figure)
        print(json.dumps(hit, ensure_ascii=False, indent=2))
        return

    # result 是缓存里的原始解析结果；catalog 是本次生成的预览记录。
    result = json.loads(args.json_path.read_text(encoding="utf-8"))
    catalog = build_figure_catalog(result)
    print(json.dumps(catalog, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
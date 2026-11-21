"""用视觉模型识别 DocMind 合裁组，并发布带本地图像的图目录。"""

from collections.abc import Callable
from itertools import groupby
from pathlib import Path

import pymupdf

from .docmind_crop_preview import render_figure_crops
from .docmind_visual import run_visual_catalog, run_visual_cli

_FIGURE_TYPES = {"figure", "figure_name", "figure_note"}
_PROMPT = """这是论文的局部合裁图，可能含多幅独立插图、题注或上下文。
B 开头的标签是程序标注的块 ID，不是论文图号。PDF page N 仅提示裁片的来源页。
按截图里的实际内容，把每幅独立插图和它的中英文总图题配到同一条记录。
共用总图题的子图合成一条记录；不同独立图分开。不要硬配，无法确认的内容写入 uncertainties。
只登记真实插图，不把表格、公式、正文引用或周边文字当成图或题注。图号只从已确认的总图题抄录；
图题无法关联时 caption_ids 为空，figure_number 和 caption_text 为 null。图号模糊时可保留明确关联的题注。
描述用中文，只写插图中可见的信息。不要猜块 ID 或重报坐标。
返回一个 JSON 对象，包含 figures 数组和 uncertainties 字符串数组。每条记录形如：
{"figure_number":"2","figure_ids":["B1"],"caption_ids":["B2","B3"],
 "caption_text":"实际图题","visible_description":"只写可见内容",
 "panels":[{"label":"(a)","figure_id":"B1","label_id":"B4"}]}
figure_ids 只放画面块，caption_ids 只放总图题块，子图标签块只放在 panels 的 label_id 中。
同一图有多个画面块可全部列出；没有独立子图标签块时 panels 为空。每个块最多归属一幅图和一种用途。"""


def collect_figure_groups(data: dict) -> list[list[dict]]:
    """按阅读顺序取连续的图相关布局块，不在这一阶段匹配图题。

    参数：
        data：DocMind 缓存的 Data 字段，块的 pageNum 从 0 开始，index 为页内编号。
    """
    # blocks 保留所有类型，正文或表块会断开连续性；只有相邻页可跨页接续。
    blocks = sorted(data["layouts"], key=lambda block: (block["pageNum"], block["index"]))
    groups = []
    for related, run in groupby(blocks, key=lambda block: block["type"] in _FIGURE_TYPES):
        if not related:
            continue
        current = []
        for block in run:
            if current and block["pageNum"] > current[-1]["pageNum"] + 1:
                groups.append(current)
                current = []
            current.append(block)
        if current:
            groups.append(current)
    return groups


def _read_claims(payload: dict, refs: dict) -> list[dict]:
    """校验模型输出的结构和块归属，失败时不发布可能误绑的目录。

    参数：
        payload：模型输出的 JSON 对象，含 figures 和 uncertainties 两个数组。
        refs：本组合裁中允许模型引用的组内编号及其对应来源。
    """
    if not isinstance(payload, dict) or not isinstance(payload.get("figures"), list):
        raise ValueError("模型未返回 figures 数组。")
    uncertainties = payload.get("uncertainties")
    if not isinstance(uncertainties, list) or not all(isinstance(note, str) for note in uncertainties):
        raise ValueError("模型未返回 uncertainties 字符串数组。")
    used = set()
    claims = []
    for row in payload["figures"]:
        if not isinstance(row, dict):
            raise ValueError("模型返回的图记录不是对象。")
        images, captions, panels = (row.get(key) for key in ("figure_ids", "caption_ids", "panels"))
        if not isinstance(images, list) or not images or not isinstance(captions, list) or not isinstance(panels, list):
            raise ValueError("图记录必须有画面块、题注数组和子图数组。")
        labels = []
        for panel in panels:
            if (not isinstance(panel, dict) or panel.get("figure_id") not in images
                    or not isinstance(panel.get("label"), str) or not panel["label"].strip()):
                raise ValueError("子图标签未指向同一条记录的画面块。")
            labels.append(panel.get("label_id"))
        ids = [*images, *captions, *labels]
        if any(not isinstance(tag, str) or tag not in refs for tag in ids):
            raise ValueError("模型引用了本组不存在的块编号。")
        if len(set(ids)) != len(ids) or used.intersection(ids):
            raise ValueError("模型给同一块声明了重复或冲突的归属。")
        used.update(ids)
        number, title, description = (row.get(key) for key in ("figure_number", "caption_text", "visible_description"))
        if any(value is not None and not isinstance(value, str) for value in (number, title, description)):
            raise ValueError("图号、图题和画面描述必须是字符串或 null。")
        if not captions and (number or title):
            raise ValueError("无关联图题块时，模型不能为图指定图号或图题。")
        # 保留模型从题注抄录的原编号；精确回查时再统一编号写法。
        claims.append({
            **row,
            "figure_number": number.strip() if number and number.strip() else None,
            "caption_text": title.strip() if title else None,
            "visible_description": description.strip() if description else None,
        })
    return claims


def _materialize(data: dict, pdf: pymupdf.Document, refs: dict, claims: list[dict], folder: Path) -> list[dict]:
    """把模型块号回译成 DocMind 证据，复用原 PDF 小图渲染。

    参数：
        data：DocMind 视觉缓存的 Data 字段。
        pdf：与缓存对应的已打开原 PDF。
        refs：组内块编号到原始页码、index 和来源 ID 的映射。
        claims：通过归属校验的本组模型记录。
        folder：本组输出目录；写进目录的图片路径以其父目录为基准。
    """
    records = []
    for row in claims:
        images = sorted((refs[tag] for tag in row["figure_ids"]), key=lambda ref: (ref["pdf_page"], ref["index"]))
        captions = [refs[tag] for tag in row["caption_ids"]]
        panels = [{"label": p["label"], "figure": refs[p["figure_id"]], "source": refs[p["label_id"]]}
                  for p in row["panels"]]
        record = {
            "figure_number": row["figure_number"], "caption_text": row["caption_text"],
            "visible_description": row["visible_description"], "pdf_page": images[0]["pdf_page"],
            "figure_blocks": images, "caption_blocks": captions, "panels": panels,
            "image_source_block_ids": [ref["source_block_id"] for ref in images],
            "caption_source_block_ids": [ref["source_block_id"] for ref in captions],
            "group_source_block_ids": [ref["source_block_id"] for ref in refs.values()],
            "image_path": None, "image_status": "group_crop_only",
            "group_crop_path": f"{folder.name}/group-crop.png",
        }
        # 旧目录中的纯 index 列表只在图与图题同页时有效。跨页请读带页码的块引用。
        if all(ref["pdf_page"] == record["pdf_page"] for ref in [*images, *captions]):
            record["figure_indices"] = [ref["index"] for ref in images]
            record["caption_indices"] = [ref["index"] for ref in captions]
        records.append(record)

    # 按页批量调用，复用小图的去重、避让相邻组块和无可靠小图时的回退逻辑。
    for page_num in sorted({ref["pdf_page"] for ref in refs.values()}):
        same_page = [record for record in records if all(
            ref["pdf_page"] == page_num for ref in record["figure_blocks"]
        ) and all(p["source"]["pdf_page"] == page_num for p in record["panels"])]
        if not same_page:
            continue
        page_indices = [ref["index"] for ref in refs.values() if ref["pdf_page"] == page_num]
        local_rows = [{
            "figure_indices": [ref["index"] for ref in row["figure_blocks"]],
            "caption_indices": [ref["index"] for ref in row["caption_blocks"] if ref["pdf_page"] == page_num],
            "panels": [{"figure_index": p["figure"]["index"], "label_index": p["source"]["index"]}
                       for p in row["panels"] if p["source"]["pdf_page"] == page_num],
        } for row in same_page]
        page_folder = folder / f"page-{page_num}"
        crops = render_figure_crops(
            data, pdf[page_num - 1], page_indices,
            sorted({index for row in local_rows for index in row["figure_indices"]}),
            local_rows, page_folder,
        )
        for record, crop in zip(same_page, crops, strict=True):
            if crop["image_path"]:
                record.update(
                    image_path=f"{folder.name}/{page_folder.name}/{crop['image_path']}",
                    image_status=crop["image_status"],
                    image_source_block_ids=crop["image_source_block_ids"],
                    clip_pdf_pt=crop["clip_pdf_pt"],
                )
    return records

def build_enhanced_figure_catalog(
    data: dict,
    pdf_path: Path,
    output_dir: Path,
    identify: Callable[[Path, str], dict],
    *,
    group: int | None = None,
) -> Path:
    """从本地 PDF 和缓存构建可直接按图号回查的图目录。

    参数：
        data：DocMind 视觉缓存的 Data，须包含 layouts 和 page_images。
        pdf_path：与缓存对应的原 PDF 文件路径。
        output_dir：本次运行新建的目录，不覆盖已有成果。
        identify：接收标注 PNG 路径和提示词，返回模型解析后的 JSON 对象。
        group：可选，只处理这个从 1 开始的合裁组；默认处理全篇。
    """
    return run_visual_catalog(
        data, pdf_path, output_dir, identify, groups=collect_figure_groups(data),
        instruction=_PROMPT, materialize=_build_group_records, filename="figure_catalog.json", group=group,
    )


def _build_group_records(data, pdf, blocks, refs, payload, folder) -> list[dict]:
    """校验识别结果并构建本组图条目。

    参数：
        data：DocMind 视觉缓存的 Data。
        pdf：打开的本地原 PDF。
        blocks：本组原始布局块；图条目的来源信息由 refs 提供。
        refs：组内标注编号到 PDF 页和原始块 ID 的映射。
        payload：模型返回的 JSON 对象。
        folder：本组的本地输出目录。
    """
    return _materialize(data, pdf, refs, _read_claims(payload, refs), folder)


def main() -> None:
    """读取视觉缓存和本地 PDF，通过配置的真实模型生成图目录。"""
    run_visual_cli(__doc__, build_enhanced_figure_catalog)


if __name__ == "__main__":
    main()

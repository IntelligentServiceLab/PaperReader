"""用 DocMind 返回的块坐标，在本地 PDF 上核对并裁剪同页区域。"""

import argparse
import json
from pathlib import Path

import pymupdf
from collections import Counter

def select_region(
    data: dict, pdf_page: int, indices: list[int], limit: pymupdf.Rect | None = None,
) -> tuple[list[dict], pymupdf.Rect, pymupdf.Rect, pymupdf.Rect]:
    """按选择的块合并核心框，并对每边做 5% 外扩。

    参数：
        data：本地缓存的 Data，包含 layouts 和 page_images。
        pdf_page：从 1 开始的 PDF 页码。
        indices：该页要圈入的 DocMind 块编号，不根据 type 过滤。
        limit：可选外扩边界，使用 DocMind 页图左上原点的像素坐标；
            默认只限制在整页范围内。

    返回：
        带来源的选中块、源页框、核心框和外扩框，框都使用源页像素坐标。
    """
    # page_num 是 DocMind 布局块的零基页码；按已验证的样本，以同号页图对齐。
    page_num = pdf_page - 1
    pages = [row for row in data.get("page_images", []) if row["page_id"] == page_num]
    if pdf_page < 1 or len(pages) != 1 or not indices or len(set(indices)) != len(indices):
        raise ValueError("缺少唯一的 DocMind 页图记录，或未选择互不重复的块。")
    width, height = pages[0]["width"], pages[0]["height"]
    if not width or not height or width < 0 or height < 0:
        raise ValueError("DocMind 页图宽高无效。")
    # source_page 是 DocMind 页图的完整范围；allowed 只限制外扩，不裁掉目标。
    source_page = pymupdf.Rect(0, 0, width, height)
    allowed = source_page if limit is None else source_page & limit
    on_page = {b["index"]: b for b in data["layouts"] if b["pageNum"] == page_num}
    selected = []
    #相当于得到一个点
    core = pymupdf.Rect()
    for index in indices:
        block = on_page.get(index)
        points = block.get("pos") if block else None
        if not points:
            raise ValueError(f"块 {index} 不在所选页或缺少 DocMind 坐标。")
        # xs、ys 是顶点横纵坐标；box 是能包住该块全部顶点的矩形。
        xs = [point["x"] for point in points]
        ys = [point["y"] for point in points]
        box = pymupdf.Rect(min(xs), min(ys), max(xs), max(ys))
        if box.is_empty or box not in allowed:
            raise ValueError(f"块 {index} 坐标无效或超出允许范围，不截断目标。")
        selected.append({"index": index, "source_block_id": block["uniqueId"], "box": box})
        #不断扩展成包含box的区域
        core |= box

    # dx、dy 是按核心框宽高算出的单边边距；padded 保留在允许范围内。
    dx, dy = core.width * 0.05, core.height * 0.05
    padded = pymupdf.Rect(core.x0 - dx, core.y0 - dy, core.x1 + dx, core.y1 + dy) & allowed
    return selected, source_page, core, padded

def render_figure_crops(data, page, group_indices, candidate_indices, figures, output_dir):
    """用合裁组已有的坐标，从原 PDF 渲染已识别的图。

    参数：
        data：同一份 DocMind 布局 JSON 的 Data 字段。
        page：原 PDF 的 PyMuPDF 页面，page.number 从 0 开始。
        group_indices：本页参与大裁图的全部 DocMind 块编号。
        candidate_indices：生成大裁图时保留的图块候选编号，不含标题和标签。
        figures：这一次合裁对应的识别记录列表，不传整页的识别结果。
        output_dir：本组专用的 Path 输出目录，避免不同组的图片重名。

    返回：
        带 image_path 和 image_status 的记录。小图路径相对于 output_dir；
        无法确定小图时，image_path 为 None，由上层保留已有的大裁图引用。
    """
    # blocks 按原组块编号索引 DocMind 坐标；不使用模型估算的坐标。
    selected, source, _, _ = select_region(data, page.number + 1, group_indices)
    blocks = {block["index"]: block for block in selected}
    candidates = set(candidate_indices)
    if not candidates or not candidates <= blocks.keys():
        raise ValueError("图块候选不属于本组合裁。")

    # claims 记录每条识别结果指向哪些图块。只有一条记录和一个候选时可直接对应。
    claims = [row.get("figure_indices") or [] for row in figures]
    if len(figures) == 1 and len(candidates) == 1 and not claims[0]:
        claims[0] = list(candidates)
    used = Counter(index for claim in claims for index in set(claim))

    # sx、sy 将 DocMind 页图像素换算成 PDF 点，沿用现有坐标对齐约束。
    sx, sy = page.rect.width / source.width, page.rect.height / source.height
    if page.rotation or abs(sx / sy - 1) > 0.01:
        raise ValueError("PDF 页无法与 DocMind 页图可靠对齐。")
    matrix = pymupdf.Matrix(sx, sy)
    records = []

    for serial, (row, claim) in enumerate(zip(figures, claims), start=1):
        item = {
            **row,
            "pdf_page": page.number + 1,
            "image_path": None,
            "image_status": "group_crop_only",
        }
        records.append(item)
        core_indices = set(claim)
        if not claim or not core_indices <= candidates or any(
            used[i] != 1 for i in core_indices
        ):
            continue

        # labels 是与本图明确关联的子图标签，例如 (a)、(b)。
        labels = {
            panel["label_index"]
            for panel in (row.get("panels") or [])
            if panel["figure_index"] in core_indices
        }
        if labels & candidates or not labels <= blocks.keys():
            continue
        chosen = core_indices | labels
        if chosen.intersection(row.get("caption_indices") or []):
            continue

        # core 只包住属于本图的块；若并框已带进另一张图或主图题，则保留大图引用。
        core = pymupdf.Rect()
        for index in chosen:
            core |= blocks[index]["box"]
        excluded = [block["box"] for i, block in blocks.items() if i not in chosen]
        if any(core.intersects(box) for box in excluded):
            continue

        clip = core * matrix
        filename = f"figure-{serial}.png"
        output_dir.mkdir(parents=True, exist_ok=True)
        page.get_pixmap(dpi=240, clip=clip, alpha=False, annots=False).save(
            output_dir / filename
        )
        item.update(
            image_path=filename,
            image_status="local_pdf_render",
            image_source_block_ids=[
                blocks[i]["source_block_id"] for i in group_indices if i in chosen
            ],
            clip_pdf_pt=list(clip),
        )

    return records

def main() -> None:
    """先列块或保存叠框；显式加 --crop 时另存无标线裁剪。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("json_path", type=Path, help="带视觉布局的 DocMind JSON")
    parser.add_argument("pdf", type=Path, help="与 DocMind 解析时相同的本地 PDF")
    parser.add_argument("output_dir", type=Path, help="本地预览输出目录")
    parser.add_argument("--page", type=int, required=True, help="从 1 开始的 PDF 页码")
    parser.add_argument("--indices", type=int, nargs="+", help="本页要圈入的布局块编号")
    parser.add_argument("--limit", type=float, nargs=4, help="允许外扩的 DocMind 像素范围：左 上 右 下")
    parser.add_argument("--crop", action="store_true", help="核对叠框后保存无标线裁剪")
    args = parser.parse_args()
    data = json.loads(args.json_path.read_text(encoding="utf-8"))["Data"]
    if args.page < 1 or (args.crop and not args.indices):
        parser.error("页码从 1 开始；--crop 必须指定 --indices。")
    if not args.indices:
        # 只列块文本，不打印带临时签名的 Markdown 图片引用。
        for block in data["layouts"]:
            if block["pageNum"] == args.page - 1:
                text = " ".join((block.get("text") or "").split())[:70]
                print(block["index"], block["type"], "有坐标" if block.get("pos") else "无坐标", text)
        return

    limit = pymupdf.Rect(args.limit) if args.limit is not None else None
    selected, source, core, padded = select_region(data, args.page, args.indices, limit)
    with pymupdf.open(args.pdf) as document:
        # page 是本地 PDF 页；先约束旋转与宽高比，再用叠框确认缩放无偏移。
        if not 1 <= args.page <= len(document):
            parser.error("页码不在本地 PDF 范围内。")
        page = document[args.page - 1]
        sx, sy = page.rect.width / source.width, page.rect.height / source.height
        if page.rotation or abs(sx / sy - 1) > 0.01:
            parser.error("页面已旋转或两种页图的宽高比不一致，暂不裁剪。")
        # matrix 把 DocMind 像素坐标换成同页 PDF 点坐标；蓝框是外扩范围。
        matrix = pymupdf.Matrix(sx, sy)
        clip = padded * matrix
        args.output_dir.mkdir(parents=True, exist_ok=True)
        prefix = args.output_dir / f"page-{args.page}"
        if args.crop:
            # 先从未画线的原页渲染，以免让审计标线混进图像内容。
            page.get_pixmap(dpi=144, clip=clip).save(f"{prefix}-crop.png")
        page.draw_rect(clip, color=(0, 0.4, 1), width=1.5)
        for block in selected:
            page.draw_rect(block["box"] * matrix, color=(1, 0, 0), width=1)
            print(f"块 {block['index']} / {block['source_block_id']}：{tuple(block['box'])}")
        page.get_pixmap(dpi=144).save(f"{prefix}-overlay.png")
        print(f"DocMind 核心框：{tuple(core)}；外扩框：{tuple(padded)}")

if __name__ == "__main__":
    main()

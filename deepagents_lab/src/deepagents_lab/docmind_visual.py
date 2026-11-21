"""共享 DocMind 合裁、真实视觉请求和目录发布；不判断图表语义。"""

import argparse
import base64
import json
from collections.abc import Callable
from itertools import groupby
from pathlib import Path

import pymupdf
from dotenv import dotenv_values
from openai import APIError, OpenAI

from .docmind_crop_preview import select_region

_DPI = 144


def render_group(data: dict, pdf: pymupdf.Document, blocks: list[dict], folder: Path) -> dict:
    """逐页合裁并拼接，分别保存无标线回退图和带编号的模型输入。

    参数：
        data：DocMind 视觉缓存的 Data 字段，坐标为页图像素。
        pdf：与缓存对应的已打开原 PDF；页下标从 0 开始。
        blocks：按阅读顺序排列的当前组原始布局块，允许跨相邻页。
        folder：当前组的输出目录，调用方已创建。
    """
    # refs 用组内唯一编号指向原始页、块编号和来源 ID；跨页的同 index 不会混淆。
    refs = {
        f"B{serial}": {"pdf_page": block["pageNum"] + 1, "index": block["index"],
                       "source_block_id": block["uniqueId"]}
        for serial, block in enumerate(blocks, 1)
    }
    parts = []
    for page_num, run in groupby(refs.items(), key=lambda pair: pair[1]["pdf_page"]):
        entries = list(run)
        if not 1 <= page_num <= len(pdf):
            raise ValueError(f"DocMind 第 {page_num} 页不在本地 PDF 内。")
        page = pdf[page_num - 1]
        selected, source, _, padded = select_region(
            data, page_num, [ref["index"] for _, ref in entries]
        )
        # matrix 把同页 DocMind 像素换算成 PDF 点，不能用某页的比例换算其他页。
        sx, sy = page.rect.width / source.width, page.rect.height / source.height
        if page.rotation or abs(sx / sy - 1) > 0.01:
            raise ValueError(f"第 {page_num} 页旋转或宽高比不一致，无法可靠裁剪。")
        matrix = pymupdf.Matrix(sx, sy)
        parts.append((page_num, padded * matrix, [
            (tag, block["box"] * matrix) for (tag, _), block in zip(entries, selected, strict=True)
        ]))

    # canvas 将各页裁片纵向拼接、水平居中。只为跨页组添加页码分隔行。
    width = max(clip.width for _, clip, _ in parts)
    header = 15 if len(parts) > 1 else 0
    height = sum(clip.height + header for _, clip, _ in parts)
    with pymupdf.open() as stitched:
        canvas = stitched.new_page(width=width, height=height)
        offset = 0
        annotations = []
        for page_num, clip, labels in parts:
            left = (width - clip.width) / 2
            if header:
                canvas.insert_text((left + 2, offset + 10), f"PDF page {page_num}", fontsize=8)
            top = offset + header
            target = pymupdf.Rect(left, top, left + clip.width, top + clip.height)
            canvas.show_pdf_page(target, pdf, page_num - 1, clip=clip, keep_proportion=False)
            shift = (left - clip.x0, top - clip.y0)
            annotations.extend((tag, box + (*shift, *shift), target) for tag, box in labels)
            offset = target.y1
        canvas.get_pixmap(dpi=_DPI, alpha=False).save(folder / "group-crop.png")

        # 编号优先放在框上方；不足时放在框下方，仍不足才贴框内侧。
        color = (0.5, 0.08, 0.7)
        for tag, box, target in annotations:
            canvas.draw_rect(box, color=color, width=0.45)
            label_width = pymupdf.get_text_length(tag, fontsize=7) + 4
            x = max(target.x0, min(box.x0, target.x1 - label_width))
            if box.y0 - target.y0 >= 9:
                y = box.y0 - 9
            elif target.y1 - box.y1 >= 9:
                y = box.y1
            else:
                y = box.y0
            canvas.draw_rect(pymupdf.Rect(x, y, x + label_width, y + 9), color=None, fill=(1, 1, 1))
            canvas.insert_text((x + 2, y + 7), tag, fontsize=7, color=color)
        canvas.get_pixmap(dpi=_DPI, alpha=False).save(folder / "model-input.png")
    return refs


def run_visual_catalog(
    data: dict,
    pdf_path: Path,
    output_dir: Path,
    identify: Callable[[Path, str], dict],
    *,
    groups: list[list[dict]],
    instruction: str,
    materialize: Callable[..., list[dict]],
    filename: str,
    group: int | None = None,
    candidate_types: dict[str, str] | None = None,
) -> Path:
    """逐组渲染、请求、落盘，仅在所有选中组处理成功后发布目录。

    参数：
        data：DocMind 视觉缓存的 Data，包含页图尺寸和布局坐标。
        pdf_path：生成这份缓存的本地 PDF 路径。
        output_dir：本次新目录，不覆盖既有目录。
        identify：用标注 PNG 路径和提示词识别一组，返回 JSON 对象。
        groups：已按图或表策略选出的有序布局块组。
        instruction：该类对象的辨认与输出格式指令。
        materialize：校验当前组返回值并从当前布局块生成目录条目的函数。
        filename：目录文件名，例如 table_catalog.json。
        group：可选的单个组号，从 1 开始，默认运行全部组。
        candidate_types：可选，把布局块类型映射为提示词里的候选角色；不决定配对。
    """
    if not data.get("page_images"):
        raise ValueError("需要带 page_images 和布局坐标的 DocMind 视觉缓存。")
    if group is not None and not 1 <= group <= len(groups):
        raise ValueError(f"--group 必须在 1 到 {len(groups)} 之间。")
    output_dir.mkdir(parents=True, exist_ok=False)
    records = []
    with pymupdf.open(pdf_path) as pdf:
        # 先生成所有选中组的输入；坐标有误时在任何模型调用前停止。
        prepared = []
        for serial, blocks in enumerate(groups, 1):
            if group is not None and serial != group:
                continue
            folder = output_dir / f"group-{serial:03}"
            folder.mkdir()
            refs = render_group(data, pdf, blocks, folder)
            prepared.append((folder, blocks, refs))
        print(f"已准备 {len(prepared)} 个合裁组，每组发送 1 张标注 PNG。", flush=True)
        for folder, blocks, refs in prepared:
            prompt = instruction + "\n当前组合法块编号：" + ", ".join(refs)
            if candidate_types:
                # roles 只提供本组块号的候选用途，不把 DocMind 正文发送给模型。
                roles = [f"{tag}: {candidate_types[block['type']]}" for tag, block in zip(refs, blocks, strict=True)]
                prompt += "\n候选角色：" + ", ".join(roles)
            print(f"正在识别 {folder.name}", flush=True)
            try:
                payload = identify(folder / "model-input.png", prompt)
            except ValueError as error:
                raise ValueError(f"{folder.name}：{error}") from error
            (folder / "recognition.json").write_text(json.dumps(
                {"block_refs": refs, "model_result": payload}, ensure_ascii=False, indent=2,
            ), encoding="utf-8")
            try:
                records.extend(materialize(data, pdf, blocks, refs, payload, folder))
            except ValueError as error:
                raise ValueError(f"{folder.name}：{error}") from error
    catalog = output_dir / filename
    pending = catalog.with_suffix(".tmp")
    pending.write_text(json.dumps(records, ensure_ascii=False, indent=2), encoding="utf-8")
    pending.replace(catalog)
    return catalog


def _identify(client: OpenAI, model: str, image: Path, prompt: str) -> dict:
    """对一组合裁图发起一次视觉请求，不自动重试或降级到规则配对。

    参数：
        client：调用方配置好的 OpenAI 兼容视觉服务客户端。
        model：配置中指定的、支持图片输入的模型名。
        image：当前组的本地标注 PNG 文件。
        prompt：要求按当前图或表的协议返回 JSON 的指令。
    """
    encoded = base64.b64encode(image.read_bytes()).decode("ascii")
    completion = client.chat.completions.create(
        model=model,
        messages=[{"role": "user", "content": [
            {"type": "text", "text": prompt},
            {"type": "image_url", "image_url": {"url": f"data:image/png;base64,{encoded}"}},
        ]}],
    )
    if not completion.choices:
        raise ValueError("模型未返回任何选项。")
    choice = completion.choices[0]
    if choice.finish_reason != "stop" or not choice.message.content:
        raise ValueError(f"模型未完整返回结果：finish_reason={choice.finish_reason!r}。")
    text = choice.message.content.strip()
    if text.startswith(("```json\n", "```\n")) and text.endswith("```"):
        text = text.split("\n", 1)[1][:-3].strip()
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        raise ValueError("模型返回的内容不是有效 JSON。") from None


def run_visual_cli(description: str, build_catalog: Callable[..., Path]) -> None:
    """加载共用视觉服务配置并运行相应的目录构建入口。

    参数：
        description：命令行帮助中的简介。
        build_catalog：接收视觉缓存 Data、PDF 路径、新输出目录、识别函数及 group 参数的构建函数。
    """
    parser = argparse.ArgumentParser(description=description)
    parser.add_argument("json_path", type=Path, help="带页图尺寸和坐标的 DocMind 视觉缓存")
    parser.add_argument("pdf", type=Path, help="与视觉缓存对应的原 PDF")
    parser.add_argument("output_dir", type=Path, help="新建的本次运行输出目录")
    parser.add_argument("--env-file", type=Path, default=Path(".env"), help="模型配置文件，默认当前目录的 .env")
    parser.add_argument("--model", help="覆盖配置中的模型名")
    parser.add_argument("--base-url", help="覆盖配置中的 OpenAI 兼容接口地址")
    parser.add_argument("--group", type=int, help="只运行第 N 个合裁组（从 1 起）；默认运行全篇")
    args = parser.parse_args()
    config = dotenv_values(args.env_file, encoding="utf-8-sig", interpolate=False)
    # 一次只选同一前缀下的配置，避免把一个服务的密钥发送到另一个地址。
    prefix = next((name for name in ("DEEPSEEK", "LLM", "OPENAI") if config.get(f"{name}_API_KEY")), None)
    key = config.get(f"{prefix}_API_KEY") if prefix else None
    base_url = args.base_url or (config.get(f"{prefix}_BASE_URL") if prefix else None)
    model = args.model or (config.get(f"{prefix}_MODEL") if prefix else None) or config.get("MODEL_ID")
    if not key or not base_url or not model:
        parser.error("请为同一个视觉服务配置 API key、base URL 和模型名；地址和模型也可通过参数覆盖。")
    try:
        data = json.loads(args.json_path.read_text(encoding="utf-8-sig"))["Data"]
        with OpenAI(api_key=key, base_url=base_url, timeout=90.0, max_retries=0) as client:
            def identify(image: Path, prompt: str) -> dict:
                """向当前客户端发送一组。image 是标注 PNG；prompt 是本组配对指令。"""
                return _identify(client, model, image, prompt)

            catalog = build_catalog(data, args.pdf, args.output_dir, identify, group=args.group)
    except APIError as error:
        # 不打印包含请求地址或服务响应正文的异常内容。
        raise SystemExit(f"视觉模型请求失败：{type(error).__name__}，HTTP={getattr(error, 'status_code', None)}") from None
    except (OSError, KeyError, ValueError) as error:
        raise SystemExit(f"目录未生成：{error}") from None
    print(f"已生成：{catalog.resolve()}")



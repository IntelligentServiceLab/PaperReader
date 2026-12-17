"""导入官方 MinerU 结果 ZIP，基于 content_list_v2 提供内容块、来源与官方裁图。"""

import argparse
import json
import shutil
import tempfile
from pathlib import Path, PurePosixPath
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


def _normalize_v2_block(page_idx: int, raw: dict) -> dict:
    """将单条 content_list_v2 块规范化为下游通用的扁平块结构。

    参数：
        page_idx：当前块所在的页码下标，从 0 开始。
        raw：content_list_v2.json 中单页列表里的原始块字典。
    """
    raw_type = raw["type"]
    content = raw.get("content") if isinstance(raw.get("content"), dict) else {}
    base = {"page_idx": page_idx, "bbox": raw.get("bbox")}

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

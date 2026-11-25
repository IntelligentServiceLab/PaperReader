"""直接登记 MinerU 已关联的图表题注和公式裁图，不重新配对。"""

from collections.abc import Iterator
from html.parser import HTMLParser
from typing import Literal

from .mineru import MinerUDocument

VisualKind = Literal["figure", "table", "formula"]


class _TableText(HTMLParser):
    """只提取表格单元格文字用于召回，不改写原始 HTML。"""

    def __init__(self) -> None:
        """初始化单元格文字缓冲。"""
        super().__init__()
        self.parts: list[str] = []
        self.in_cell = False

    def handle_starttag(self, tag, attrs) -> None:
        """记录单元格的开始；tag 是标签名，attrs 是 HTML 属性列表。"""
        if tag in ("td", "th"):
            self.in_cell = True

    def handle_endtag(self, tag) -> None:
        """记录单元格或行的结束；tag 是标签名。"""
        if tag in ("td", "th"):
            self.in_cell = False
            self.parts.append(" ")
        elif tag == "tr":
            self.parts.append("\n")

    def handle_data(self, data) -> None:
        """保留单元格文本；data 是 HTML 解析器读取的文本片段。"""
        if self.in_cell:
            self.parts.append(data)


def iter_objects(document: MinerUDocument, kinds: tuple[VisualKind, ...] = ("figure", "table", "formula")) -> Iterator[dict]:
    """逐条读取原始对象及可检索文字，不根据相邻正文猜题注。

    参数：
        document：同一篇 PDF 的 MinerU 结果。
        kinds：允许返回的对象类型，默认包括图、表和独立公式。
    """
    for index, block in enumerate(document.blocks):
        # 将 MinerU 原始块类型映射到系统统一的对象类型（其余如 text/discarded 跳过）。
        raw_kind = block["type"]
        kind = {"image": "figure", "table": "table", "equation": "formula"}.get(raw_kind)
        if kind not in kinds:
            continue
        # 记录基础来源：pdf_page（从 1 开始）、source_block_id、bbox。
        source = document.source(index)
        record = {**source, "kind": kind}
        if kind == "formula":
            # 公式保留原始 LaTeX，并直接读取 v2 块自带的官方公式裁图。
            record["latex"] = record["search_text"] = block.get("text", "")
            image = document.equation_image(index)
        else:
            # 图和表只使用 MinerU 原生绑定的题注与脚注，不做脆弱的跨块规则猜配。
            caption = "\n".join(block.get(f"{raw_kind}_caption") or []).strip()
            record.update(caption_text=caption, caption_status="provided" if caption else "missing",
                          footnotes=block.get(f"{raw_kind}_footnote") or [])
            search_parts = [caption, *record["footnotes"]]
            if kind == "table":
                # 表格保留原始 HTML 用于无图兜底，同时剥离标签提取纯单元格文字供初始检索。
                record["html"] = block.get("table_body") or ""
                parser = _TableText()
                parser.feed(record["html"])
                parser.close()
                search_parts.append("".join(parser.parts).strip())
            record["search_text"] = "\n\n".join(part for part in search_parts if part)
            image = document.asset(block.get("img_path"))
        # 统一存相对 MinerU 根目录的 POSIX 路径，便于序列化和跨平台读取。
        record["image_path"] = image.relative_to(document.directory).as_posix() if image else None
        yield record

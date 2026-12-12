"""把现有 DocMind 父子分块结果导出为单文件 HTML，不调用解析 API。"""

import argparse
import json
from collections import defaultdict
from html import escape
from pathlib import Path

from langchain_core.documents import Document
from langchain_core.stores import InMemoryStore

from .parent_chlid import build_parent_child


# REPORT_CSS 是报告的内嵌样式：父块为蓝色，内部子块为橙色，不加载外部资源。
REPORT_CSS = """
:root { color-scheme: light; font: 16px/1.55 system-ui, sans-serif; color: #192437; background: #f3f6fa; }
* { box-sizing: border-box; }
body { margin: 0; }
main { width: min(1120px, 100%); margin: auto; padding: 28px clamp(14px, 4vw, 40px) 60px; }
h1 { margin: 0 0 8px; font-size: clamp(1.55rem, 4vw, 2.15rem); }
h2, h3 { margin: 0 0 6px; }
h2 { font-size: 1.12rem; }
h3 { font-size: 1rem; }
a { color: #164d9a; }
code { overflow-wrap: anywhere; }
.intro { margin: 0 0 18px; color: #40536a; overflow-wrap: anywhere; }
.legend { margin: 12px 0 20px; display: flex; flex-wrap: wrap; gap: 8px; }
.badge { display: inline-block; border-radius: 5px; padding: 2px 8px; font-size: .87rem; font-weight: 650; }
.parent-badge { background: #dceaff; color: #164677; }
.child-badge { background: #ffead4; color: #743700; }
.toc { margin-bottom: 20px; padding: 12px 16px; border-radius: 8px; background: white; }
.toc ol { columns: 2; column-gap: 28px; margin: 10px 0 0; padding-left: 22px; }
.toc li { break-inside: avoid; padding: 3px 0; }
summary { cursor: pointer; }
.parent { margin: 0 0 18px; padding: 14px; border: 2px solid #5684bd; border-radius: 10px; background: #eaf2fe; scroll-margin-top: 12px; }
.parent:target { outline: 3px solid #244f8b; outline-offset: 3px; }
.child { margin-top: 12px; padding: 12px 14px; border: 1px solid #bd6a1d; border-left-width: 4px; border-radius: 6px; background: white; }
.meta { margin: 4px 0; color: #40536a; font-size: .88rem; overflow-wrap: anywhere; }
.text { margin: 12px 0; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; }
.sources { font-size: .88rem; color: #40536a; }
.sources ul { margin: 4px 0 0; padding-left: 24px; }
@media (max-width: 640px) { .toc ol { columns: 1; } .parent, .child { padding: 10px; } }
"""


def _format_pages(pages: list[int]) -> str:
    """把 PDF 页码列表格式化成报告标签。

    参数：
        pages：从 1 开始的 PDF 页码列表；为空时显示「无页码」。
    """
    # page 是列表中的一页；不压成连续范围，以免把未覆盖的页算进去。
    return "、".join(str(page) for page in pages) or "无页码"


def _render_child(child: Document, number: int) -> str:
    """渲染一个子块的正文和可展开的来源。

    参数：
        child：构建器返回的子块，包含正文以及 pdf_pages、sources 和 child_id。
        number：该子块在当前父块下的显示序号，从 1 开始。
    """
    # meta 是子块元数据；sources 是其来源记录，包含页码和 DocMind 块 ID。
    meta = child.metadata
    sources = meta["sources"]
    # source_items 是转义后的来源列表；source 是其中一条原始来源记录。
    source_items = "".join(
        f'<li>PDF 第 {escape(str(source["pdf_page"]))} 页 · '
        f'<code>{escape(str(source["source_block_id"]))}</code></li>'
        for source in sources
    )
    # source_details 只在存在来源时显示；不把缺失来源伪装成某个页码。
    source_details = (
        f'<details class="sources"><summary>来源块（{len(sources)} 条）</summary>'
        f'<ul>{source_items}</ul></details>'
        if sources else '<p class="meta">无来源块</p>'
    )
    # child_id 和 pages 是报告里展示的 ID 与页码；正文也转义，只按文本显示。
    child_id = escape(str(meta["child_id"]))
    pages = escape(_format_pages(meta["pdf_pages"]))
    # pre 标签会吞掉紧随开始标签的第一个换行；先套 span，保留子块前导换行。
    return (
        f'<article class="child"><h3><span class="badge child-badge">子块 {number}</span></h3>'
        f'<p class="meta">PDF 页：{pages} · {len(child.page_content)} 字符 · <code>{child_id}</code></p>'
        f'<pre class="text"><span>{escape(child.page_content)}</span></pre>'
        f'{source_details}</article>'
    )


def render_chunk_report(
    paper_id: str, parents: InMemoryStore, children: list[Document]
) -> str:
    """基于实际父子块输出完整 HTML；只展示，不重新分块。

    参数：
        paper_id：报告里显示的论文标识，与构建分块时使用的一致。
        parents：构建器返回的父块存储，按存储顺序展示。
        children：构建器返回的子块列表，保留同一父块内的原有顺序。
    """
    # by_parent_id 将子块按 parent_id 分组；child 是一条实际进入检索的子块。
    by_parent_id: dict[str, list[Document]] = defaultdict(list)
    for child in children:
        by_parent_id[child.metadata["parent_id"]].append(child)

    # parent_ids 是父块存储里的键；toc_items 和 parent_cards 分别累积目录及正文。
    parent_ids = list(parents.yield_keys())
    toc_items: list[str] = []
    parent_cards: list[str] = []
    # number 是从 1 开始的父块显示序号；entry 配对存储键和取回的 Document。
    for number, entry in enumerate(zip(parent_ids, parents.mget(parent_ids), strict=True), start=1):
        parent_id, parent = entry
        if parent is None:
            raise ValueError(f"父块存储缺少父块：{parent_id}")

        # section 和 pages 取自父块元数据；anchor 是本页目录跳转锚点，不是父块 ID。
        section = escape(str(parent.metadata["section"]))
        pages = escape(_format_pages(parent.metadata["pdf_pages"]))
        anchor = f"parent-{number}"
        # members 是当前父块的所有子块；child_number 是其显示序号。
        members = by_parent_id.pop(parent_id, [])
        child_cards = "".join(
            _render_child(child, child_number)
            for child_number, child in enumerate(members, start=1)
        ) or '<p class="meta">该父块没有可索引的子块。</p>'
        toc_items.append(f'<li><a href="#{anchor}">{section}</a> <span class="meta">· 父块 {number}</span></li>')
        parent_cards.append(
            f'<section class="parent" id="{anchor}"><h2>'
            f'<span class="badge parent-badge">父块 {number}</span> {section}</h2>'
            f'<p class="meta">PDF 页：{pages} · 父块 {len(parent.page_content)} 字符 · '
            f'{len(members)} 个子块 · <code>{escape(parent_id)}</code></p>'
            f'{child_cards}</section>'
        )

    if by_parent_id:
        raise ValueError("存在无法回查父块的子块，未生成报告。")

    # title 是转义后的报告标题；toc_html 和 cards_html 是最终页面的两部分。
    title = f"父子块预览 · {escape(paper_id)}"
    toc_html = (
        f'<details class="toc"><summary>跳转到父块</summary><ol>{"".join(toc_items)}</ol></details>'
        if toc_items else ""
    )
    cards_html = "".join(parent_cards) or "<p>没有可展示的父块。</p>"
    return f"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>{title}</title>
<style>{REPORT_CSS}</style>
</head>
<body><main>
<h1>{title}</h1>
<p class="intro">{len(parent_ids)} 个父块 · {len(children)} 个子块。按分块结果展示原文；页码指向原 PDF，不是页面上的显示顺序。</p>
<p class="legend"><span class="badge parent-badge">蓝色：父块</span><span class="badge child-badge">橙色：子块</span></p>
{toc_html}
{cards_html}
</main></body></html>
"""


def main() -> None:
    r"""读取已保存的 DocMind JSON，并把报告写到指定的本地 HTML 文件。
        Set-Location -LiteralPath 'C:\Users\14426\Documents\ChatGPT\my-agent\deepagents_lab'
    """
    #     & .\.venv\Scripts\python.exe -B -X utf8 -m deepagents_lab.chunk_report `
    #     .\output\pdf\06_2025-docmind.json `
    #     .\output\pdf\06_2025-chunks.html `
    #     --paper-id 06_2025
    # parser 定义命令行接口；args 是用户传入的输入路径、输出路径及论文标识。
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="已保存的 DocMind JSON 路径")
    parser.add_argument("output", type=Path, help="报告输出路径，扩展名为 .html")
    parser.add_argument("--paper-id", help="用于构建分块的论文标识；默认使用输入文件名（不含扩展名）")
    args = parser.parse_args()
    if args.output.suffix.lower() != ".html" or args.output.resolve() == args.input.resolve():
        parser.error("报告必须写入与输入不同的 .html 文件。")

    # result 是完整的 DocMind 返回；paper_id 用于生成父块和子块 ID。
    result = json.loads(args.input.read_text(encoding="utf-8-sig"))
    paper_id = args.paper_id or args.input.stem
    # parents 和 children 是业务模块的原始构建结果；report 只是它们的展示副本。
    parents, children = build_parent_child(result, paper_id)
    report = render_chunk_report(paper_id, parents, children)
    args.output.write_text(report, encoding="utf-8")
    print(f"已生成 HTML 报告：{args.output.resolve()}（{len(children)} 个子块）")


if __name__ == "__main__":
    main()

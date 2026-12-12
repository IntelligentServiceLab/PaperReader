"""对正文、图、表和公式统一进行混合检索，再回查原始证据。"""

import argparse
import json
import sys
from pathlib import Path
from typing import Literal

from langchain_core.documents import Document
from langchain_core.embeddings import Embeddings
from langchain_core.stores import InMemoryStore

from .bm25_search import BM25Search
from .figure_lookup import resolve_catalog_image
from .hybrid_search import search_hybrid
from .parent_chlid import attach_object_children
from .vector_search import build_vector_store

# VisualKind 区分图和表；两类共享召回算法，但回答所需的原始材料不同。
VisualKind = Literal["figure", "table"]


def _collect_entry_sources(kind: VisualKind, record: dict) -> tuple[list[str], list[dict], list[dict]]:
    """从目录记录中拆分本体块 ID、所有来源块列表，以及未确认的候选题注。"""
    page = record["pdf_page"]

    # 1. 本体来源块（figure_blocks 保留跨页图块各自的页码）
    if kind == "figure" and record.get("figure_blocks"):
        object_refs = record["figure_blocks"]
    else:
        raw_ids = record.get("image_source_block_ids") or [record["source_block_id"]]
        object_refs = [{"pdf_page": page, "source_block_id": bid} for bid in raw_ids]
    block_ids = [ref["source_block_id"] for ref in object_refs]

    # 2. 已确认的题注来源块
    if record.get("caption_blocks"):
        caption_refs = record["caption_blocks"]
    else:
        caption_refs = [
            {"pdf_page": page, "source_block_id": bid}
            for bid in record.get("caption_source_block_ids", [])
        ]

    # 3. 相邻规则匹配到的候选题注（仅作辅助召回，不算正式题注）
    candidates = (
        record.get("caption_candidates", [])
        if record.get("caption_status") == "adjacent_candidate"
        else []
    )

    sources = [
        *({**ref, "role": "object"} for ref in object_refs),
        *({**ref, "role": "caption"} for ref in caption_refs),
        *(
            {"pdf_page": page, "source_block_id": row["source_block_id"], "role": "caption_candidate"}
            for row in candidates
        ),
    ]
    return block_ids, sources, candidates


def _build_search_text(kind: VisualKind, record: dict, candidates: list[dict]) -> tuple[str, str | None]:
    """拼接用于 BM25 与向量检索的纯文本，同时返回图的视觉描述。"""
    label = "图" if kind == "figure" else "表"
    number = record.get(f"{kind}_number")
    caption = record.get("caption_text")
    description = (record.get("visible_description") or record.get("visual_description")) if kind == "figure" else None
    table_search_text = (record.get("search_text") or "") if kind == "table" else ""

    parts: list[str] = []
    if number:
        parts.append(f"{label} {number}")

    # 表的 search_text 开头可能已经包含表题，此时不再重复拼接 caption，避免加权失衡。
    caption_already_included = bool(caption) and (
        table_search_text == caption or table_search_text.startswith(caption + "\n\n")
    )
    if caption and not caption_already_included:
        parts.append(caption)

    candidate_text = "\n".join(
        (row.get("text") or row.get("markdown") or "").strip()
        for row in candidates
    ).strip()
    if candidate_text:
        parts.append(f"题注候选（未确认）：{candidate_text}")

    if description:
        parts.append(description)
    if table_search_text:
        parts.append(table_search_text)

    return "\n\n".join(parts), description


def _index_entry(paper_id: str, kind: VisualKind, record: dict) -> tuple[Document, dict]:
    """从一条目录记录拆出召回文档和回答证据。

    参数：
        paper_id：当前论文的稳定标识。
        kind：目录对象类型，figure 或 table。
        record：图表生成器保存的原始目录行。
    """
    block_ids, sources, candidates = _collect_entry_sources(kind, record)
    # 只用本体块 ID 排序去重生成稳定键，避免同号图/表互相覆盖。
    object_id = f"{paper_id}:{kind}:{','.join(sorted(set(block_ids)))}"
    text, description = _build_search_text(kind, record, candidates)
    pdf_pages = sorted({source["pdf_page"] for source in sources})

    evidence = {
        "kind": kind,
        "object_id": object_id,
        "paper_id": paper_id,
        "number": record.get(f"{kind}_number"),
        "caption_text": record.get("caption_text"),
        "caption_status": record.get("caption_status"),
        "caption_candidates": candidates,
        "pdf_pages": pdf_pages,
        "sources": sources,
    }
    if kind == "figure":
        evidence["visible_description"] = description
    else:
        evidence["markdown"] = record.get("markdown", "")
        evidence["cells"] = record.get("cells", [])

    # 检索 Document 的 metadata 不放原表数据，parent_id 稍后按需关联。
    doc = Document(
        page_content=text,
        metadata={
            "child_id": object_id,
            "kind": kind,
            "paper_id": paper_id,
            "parent_id": None,
            "pdf_pages": pdf_pages,
            "sources": sources,
        },
    )
    return doc, evidence



def _formula_children(paper_id: str, result: dict) -> list[Document]:
    """把每个非空公式块原样登记为独立子块，不推断式号。

    参数：
        paper_id：当前论文标识，用于区分不同论文的子块 ID。
        result：含 Data.layouts 的 DocMind 成功解析结果。
    """
    # formulas 保存完整公式；多行共用一个原始块时不拆开。
    formulas: list[Document] = []
    for block in result["Data"]["layouts"]:
        if block["type"] != "formula":
            continue
        latex = block.get("markdownContent") or block.get("text") or ""
        if not latex.strip():
            continue
        # page 转为从 1 开始的 PDF 页码；block_id 指向原始公式布局块。
        page = block["pageNum"] + 1
        block_id = block["uniqueId"]
        formulas.append(Document(page_content=latex, metadata={
            "child_id": f"{paper_id}:formula:{block_id}", "kind": "formula",
            "paper_id": paper_id, "parent_id": None, "pdf_pages": [page],
            "sources": [{"pdf_page": page, "source_block_id": block_id, "role": "object"}],
        }))
    return formulas


class VisualIndex:
    """单篇论文的统一混合索引；构建一次后可反复查询。"""

    def __init__(
        self,
        paper_id: str,
        embeddings: Embeddings,
        *,
        text_children: list[Document] | None = None,
        docmind_result: dict | None = None,
        parents: InMemoryStore | None = None,
        figure_catalog: Path | None = None,
        table_catalog: Path | None = None,
    ) -> None:
        """从同一批子块构建 BM25 和向量索引，不打开或上传截图。

        参数：
            paper_id：当前论文的统一标识，所有输入都须属于这篇论文。
            embeddings：与正文共用的文本向量实现，可用测试替身。
            text_children：已有的正文子块，省略时不索引正文。
            docmind_result：正文同源的解析缓存，用于提取公式和定位图表；可省略。
            parents：同一次分块的父块存储；传入时需要同时提供 docmind_result。
            figure_catalog：图目录 JSON 路径，省略时不索引图。
            table_catalog：表目录 JSON 路径，省略时不索引表。
        """
        # 1. 前置校验：关联对象子块的父块归属需要借助 DocMind 中的页码与块序号位置。
        if parents is not None and docmind_result is None:
            raise ValueError("关联父块需要同源的 DocMind 解析结果。")

        # 2. 汇入正文子块：浅拷贝并统一标为 kind="text"，不篡改调用方数据。
        documents = [
            Document(page_content=child.page_content, metadata={**child.metadata, "kind": "text"})
            for child in (text_children or [])
        ]
        text_count = len(documents)

        # 3. 加载图、表目录：拆出检索 Document 加入语料，同时把原始证据存进 _entries 供后续回查。
        self._entries: dict[str, tuple[dict, dict, Path]] = {}
        for kind, path in (("figure", figure_catalog), ("table", table_catalog)):
            if path is not None:
                self._add_catalog(paper_id, kind, path, documents)

        # 4. 提取公式子块，并为新加入的图/表/公式关联所属的正文父块。
        if docmind_result is not None:
            documents.extend(_formula_children(paper_id, docmind_result))
            if parents is not None:
                attach_object_children(docmind_result, parents, documents[text_count:])

        # 5. 基于同一份多模态语料构建 BM25 与向量两路内存索引（不读取或上传图片）。
        self._document_count = len(documents)
        self._bm25 = BM25Search(documents)
        self._vectors = build_vector_store(documents, embeddings)

    def _add_catalog(
        self,
        paper_id: str,
        kind: VisualKind,
        path: Path,
        documents: list[Document],
    ) -> None:
        """读取单份图或表目录 JSON，登记原始证据并追加可检索子块。"""
        # 锚定目录绝对路径，防止后续工作目录切换影响相对图片路径解析。
        catalog_path = path.resolve()
        records = json.loads(catalog_path.read_text(encoding="utf-8-sig"))
        if not isinstance(records, list):
            raise ValueError(f"需要图表目录 JSON 数组，而非 DocMind 布局：{catalog_path}")

        for record in records:
            doc, evidence = _index_entry(paper_id, kind, record)
            if not doc.page_content.strip():
                continue
            object_id = evidence["object_id"]
            if object_id in self._entries:
                raise ValueError(f"图表目录中有重复对象：{object_id}")
            self._entries[object_id] = (record, evidence, catalog_path)
            documents.append(doc)

    def search(self, query: str, *, k: int = 5) -> list[tuple[Document, float, dict[str, int]]]:
        """用同一个查询和同一份语料得到统一的 RRF 排名。

        参数：
            query：用户本轮的检索问题。
            k：BM25 和向量各自的召回上限，不是最终证据条数。
        """
        if not self._document_count or not query.strip() or k <= 0:
            return []
        return search_hybrid(query, self._bm25, self._vectors, k=k)

    def resolve(self, object_id: str, *, include_image: bool = False) -> dict:
        """按 object_id 取原始证据；include_image 为真时才解析本地截图路径。"""
        # record 保留资源路径，evidence 只包含可引用的内容和出处。
        record, evidence, catalog_path = self._entries[object_id]
        result = evidence.copy()
        if include_image:
            # image 可能是单图、组截图或 None，不访问远程链接。
            result["image"] = resolve_catalog_image(record, catalog_path)
        return result


def main() -> None:
    """使用真实百炼向量检索论文，并按统一排名组装证据。"""
    from dotenv import dotenv_values
    from openai import APIError, OpenAI

    from .answer_context import build_answer_context
    from .parent_chlid import build_parent_child
    from .vector_search import BailianEmbeddings

    # args 从调用方接收已生成的目录、可选正文缓存和本轮附件需求。
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("query", help="自然语言论文问题；本入口不做精确编号查找")
    parser.add_argument("--paper-id", required=True, help="目录和正文所属论文的统一标识")
    parser.add_argument("--figure-catalog", type=Path, help="已有图目录 JSON")
    parser.add_argument("--table-catalog", type=Path, help="已有表目录 JSON")
    parser.add_argument("--docmind", type=Path, help="同篇 DocMind JSON，用于索引正文和公式、关联父块")
    parser.add_argument("--attach", choices=("figure", "table"), action="append", default=[],
                        help="为选中的对应类型证据附加本地截图路径，可重复指定")
    parser.add_argument("--env-file", type=Path, default=Path(".env"), help="百炼配置文件，不输出密钥")
    parser.add_argument("--k", type=int, default=12, help="BM25、向量各自的召回上限（默认 12）")
    parser.add_argument("--top-k", type=int, default=6, help="统一排名中回查的证据条数（默认 6）")
    args = parser.parse_args()
    if not args.query.strip() or not (args.docmind or args.figure_catalog or args.table_catalog):
        parser.error("需要非空查询及至少一份正文缓存或图表目录。")
    if args.k < 1 or args.top_k < 1:
        parser.error("--k 和 --top-k 必须为正整数。")

    # config 沿用正文百炼配置；运行此入口才会读配置并发起向量请求。
    config = dotenv_values(args.env_file, encoding="utf-8-sig", interpolate=False)
    api_key, base_url = config.get("DASHSCOPE_API_KEY"), config.get("DASHSCOPE_BASE_URL")
    if not api_key or not base_url:
        parser.error("配置文件需提供 DASHSCOPE_API_KEY 和 DASHSCOPE_BASE_URL。")
    data = None
    parents, children = (None, [])
    if args.docmind:
        data = json.loads(args.docmind.read_text(encoding="utf-8-sig"))
        parents, children = build_parent_child(data, args.paper_id)
    print("将把索引中的正文、图表召回文本、公式和查询发给配置的百炼接口，可能计费；不上传截图。", file=sys.stderr)
    try:
        with OpenAI(api_key=api_key, base_url=base_url, timeout=60.0, max_retries=0) as client:
            embeddings = BailianEmbeddings(client)
            # index 共用一份语料；hits 是一次查询得到的全局排名。
            index = VisualIndex(
                args.paper_id, embeddings, text_children=children, docmind_result=data,
                parents=parents, figure_catalog=args.figure_catalog, table_catalog=args.table_catalog,
            )
            hits = index.search(args.query, k=args.k)
            context = build_answer_context(
                hits, parents, expand_parent=True, visual_index=index,
                image_kinds=tuple(args.attach), top_k=args.top_k,
            )
    except APIError as error:
        # 不打印可能带有请求信息的原始异常。
        raise SystemExit(f"百炼调用失败：{type(error).__name__}") from None
    print(json.dumps(context, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()

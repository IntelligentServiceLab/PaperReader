"""【测试 / 离线评测与迁移专用】单篇 MinerU 内存索引及本地 JSON 落盘实现。

说明：产品主路径已全面切换到 `zilliz_store.PaperKnowledgeBase`（Zilliz Cloud + SQLite）。
本模块保留用于：
1. 零远端依赖的离线单元测试（`tests/test_visual_search.py`、`tests/test_agent_*.py`）；
2. `eval_rag.py` 离线消融评测基线；
3. `zilliz_store.py import-index` 零费用迁移旧本地索引的来源格式。
"""

import argparse
import json
import sys
from pathlib import Path

from langchain_core.documents import Document
from langchain_core.embeddings import Embeddings
from langchain_core.stores import InMemoryStore

from .bm25_search import BM25Search
from .answer_schema import ContextItem, ImageRef, SourceRef
from .hybrid_search import search_hybrid
from .mineru import MinerUDocument
from .object_extract import VisualKind, iter_objects
from .parent_chlid import attach_object_children, build_parent_child
from .vector_search import build_vector_store


def _text_child_for_index(child: Document) -> Document:
    """为正文子块构建索引副本，将有效章节名拼入检索文本并保留原始正文。

    参数：
        child：build_parent_child() 产出的原始正文子块，不会被原地修改。
    """
    section = (child.metadata.get("section") or "").strip()
    meta = {**child.metadata, "kind": "text"}
    if section and section != "篇首正文":
        # 仅在索引文本前附加章节上下文，同时把干净原文留在 raw_text 供回答展示。
        meta["raw_text"] = child.page_content
        return Document(page_content=f"[章节：{section}]\n{child.page_content}", metadata=meta)
    return Document(page_content=child.page_content, metadata=meta)


class VisualIndex:
    """对同一份来源建立内存索引；无向量配置时只走本地 BM25。"""

    def __init__(self, paper_id: str, result: MinerUDocument, embeddings: Embeddings | None = None, *,
                 text_children: list[Document] | None = None, parents: InMemoryStore | None = None,
                 enriched_summaries: dict[str, str] | None = None) -> None:
        """登记对象原始证据并构建检索索引，不读取或上传图片。

        参数：
            paper_id：当前论文标识，与正文子块的 paper_id 一致。
            result：构建正文分块时使用的同一份 MinerU 结果。
            embeddings：可选文本向量实现；省略时使用离线 BM25。
            text_children：已有正文子块；省略时仅索引图、表和公式。
            parents：同一次分块的正文父块存储；省略时不关联对象归属。
            enriched_summaries：按 source_block_id 映射的可选语义摘要，仅拼接用于检索，
                不覆盖原始对象记录。
        """
        self.paper_id = paper_id
        self._result = result
        self._entries: dict[str, dict] = {}
        self.parents = parents
        documents = [_text_child_for_index(child) for child in (text_children or [])]
        objects = []
        for record in iter_objects(result):
            kind = record["kind"]
            object_id = f"{paper_id}:{kind}:{record['source_block_id']}"
            sources = [{**{k: record[k] for k in ("pdf_page", "source_block_id", "bbox")}, "role": "object"}]
            pdf_pages = [record["pdf_page"]]
            self._entries[object_id] = {**record, "object_id": object_id, "paper_id": paper_id,
                                        "pdf_pages": pdf_pages, "sources": sources}
            summary = (enriched_summaries or {}).get(record["source_block_id"], "").strip()
            # 原始 search_text（题注/公式）与 VLM 语义摘要共同参与召回，原始记录保持不变。
            index_text = "\n\n".join(part for part in (record["search_text"].strip(), summary) if part)
            if index_text:
                objects.append(Document(page_content=index_text, metadata={
                    "child_id": object_id, "kind": kind, "paper_id": paper_id, "parent_id": None,
                    "pdf_pages": pdf_pages, "sources": sources,
                }))
        if parents is not None:
            attach_object_children(result, parents, objects)
        documents.extend(objects)
        self._documents = documents
        self._document_count = len(documents)
        self._bm25 = BM25Search(documents)
        self._vectors = build_vector_store(documents, embeddings) if embeddings is not None and documents else None

    def save(self, index_dir: Path) -> None:
        """将文档块、父块存储、对象原文目录和向量索引持久化到本地目录。

        参数：
            index_dir：目标索引目录；不存在时自动创建。
        """
        index_dir = index_dir.resolve()
        index_dir.mkdir(parents=True, exist_ok=True)
        # 将父块存储展开为纯字典，方便与索引文档一起落盘为单份 index_meta.json。
        serialized_parents: dict[str, dict] | None = None
        if self.parents is not None:
            parent_ids = list(self.parents.yield_keys())
            serialized_parents = {
                pid: {"page_content": doc.page_content, "metadata": doc.metadata}
                for pid, doc in zip(parent_ids, self.parents.mget(parent_ids), strict=True)
                if doc is not None
            }
        meta = {
            "version": 1,
            "paper_id": self.paper_id,
            "documents": [
                {"page_content": doc.page_content, "metadata": doc.metadata}
                for doc in self._documents
            ],
            "entries": self._entries,
            "parents": serialized_parents,
        }
        (index_dir / "index_meta.json").write_text(
            json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        # 向量索引单独存为 vectors.json；后续切换 Qdrant 时只需替换这里的存储后端。
        if self._vectors is not None:
            self._vectors.dump(str(index_dir / "vectors.json"))

    @classmethod
    def load(
        cls,
        index_dir: Path,
        result: MinerUDocument,
        embeddings: Embeddings | None = None,
    ) -> "VisualIndex":
        """从本地目录恢复索引；复用已有向量文件，不重复调用 Embedding API。

        参数：
            index_dir：save() 生成的索引目录。
            result：同篇论文的 MinerU 结果，用于解析本地裁图路径。
            embeddings：存在 vectors.json 时传入，仅用于查询阶段编码 query。
        """
        from langchain_core.vectorstores import InMemoryVectorStore

        index_dir = index_dir.resolve()
        meta = json.loads((index_dir / "index_meta.json").read_text(encoding="utf-8-sig"))
        # 跳过 __init__（避免重复切块与重算文档向量），直接从落盘元数据还原对象状态。
        instance = cls.__new__(cls)
        instance.paper_id = meta["paper_id"]
        instance._result = result
        instance._entries = meta["entries"]
        instance._documents = [
            Document(page_content=item["page_content"], metadata=item["metadata"])
            for item in meta["documents"]
        ]
        instance._document_count = len(instance._documents)
        # BM25 建索引极快（毫秒级离线），直接从恢复的文档列表在内存中重建。
        instance._bm25 = BM25Search(instance._documents)
        raw_parents = meta.get("parents")
        if raw_parents is not None:
            store = InMemoryStore()
            store.mset([
                (pid, Document(page_content=item["page_content"], metadata=item["metadata"]))
                for pid, item in raw_parents.items()
            ])
            instance.parents = store
        else:
            instance.parents = None
        # 复用已持久化的向量文件，加载过程不会调用 embed_documents。
        vectors_path = index_dir / "vectors.json"
        if embeddings is not None and vectors_path.is_file():
            instance._vectors = InMemoryVectorStore.load(str(vectors_path), embeddings)
        else:
            instance._vectors = None
        return instance

    def search(
        self,
        query: str,
        *,
        k: int = 5,
        bm25_query: str | None = None,
    ) -> list[tuple[Document, float, dict[str, int]]]:
        """查询全文和结构化对象。

        参数：
            query：用户的自然语言查询。
            k：每条召回通道的数量上限；无向量时即 BM25 的上限。
            bm25_query：可选的 BM25 专用关键词查询，为空时回退使用 `query`。
        """
        if not self._document_count or not query.strip() or k <= 0:
            return []
        effective_bm25_query = (bm25_query or "").strip() or query
        if self._vectors is None:
            # 单路也返回同样的排名结构，融合分仅反映 BM25 名次。
            return [(doc, 1 / (60 + rank), {"bm25": rank})
                    for rank, (doc, _) in enumerate(self._bm25.search(effective_bm25_query, k=k), 1)]
        return search_hybrid(query, self._bm25, self._vectors, k=k, bm25_query=bm25_query)

    def resolve(self, object_id: str, *, include_image: bool = False) -> ContextItem:
        """读取对象的原文证据及可选裁图。

        参数：
            object_id：当前索引中的对象子块 ID。
            include_image：为真时返回官方本地裁图路径，可缺失；默认不查路径。

        返回：
            该对象的强类型 `ContextItem`，不含检索用的 `search_text` 与原始 `image_path`。
        """
        original = self._entries[object_id]
        image: ImageRef | None = None
        if include_image:
            asset = self._result.asset(original["image_path"])
            image = ImageRef(path=str(asset)) if asset else None
        return ContextItem(
            kind=str(original["kind"]),
            object_id=object_id,
            # 对象块的子块 ID 与对象 ID 相同，显式写入以便下游按 child_id 回查与去重。
            child_id=object_id,
            paper_id=str(original.get("paper_id") or self.paper_id),
            pdf_pages=list(original.get("pdf_pages") or []),
            pdf_page=original.get("pdf_page"),
            bbox=list(original["bbox"]) if original.get("bbox") else None,
            sources=[SourceRef.from_dict(source) for source in original.get("sources") or []],
            source_block_id=original.get("source_block_id"),
            latex=original.get("latex"),
            html=original.get("html"),
            caption_text=str(original.get("caption_text") or ""),
            caption_status=str(original.get("caption_status") or ""),
            footnotes=list(original.get("footnotes") or []),
            image=image,
        )


def main() -> None:
    """从 MinerU 解包目录检索；只有显式开启向量时才请求百炼。"""
    from .answer_context import build_answer_context

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("query", help="自然语言论文问题")
    parser.add_argument("--mineru", type=Path, required=True, help="已解包的 MinerU 结果目录")
    parser.add_argument("--paper-id", help="论文标识，默认使用结果目录名")
    parser.add_argument("--attach", choices=("figure", "table", "formula"), action="append", default=[],
                        help="为入选证据附官方本地裁图，可重复指定")
    parser.add_argument("--vector", action="store_true", help="显式使用百炼向量并启用混合检索，可能计费")
    parser.add_argument("--env-file", type=Path, default=Path(".env"), help="如启用向量，读取此百炼配置")
    parser.add_argument("--k", type=int, default=12, help="各通道召回上限")
    parser.add_argument("--top-k", type=int, default=6, help="回查的证据数上限")
    parser.add_argument("--enrichment", type=Path, help="可选的对象语义增强缓存 JSON")
    parser.add_argument("--index-dir", type=Path, help="可选的本地索引持久化目录；存在时直接加载")
    args = parser.parse_args()
    if not args.query.strip() or args.k < 1 or args.top_k < 1:
        parser.error("查询不得为空，--k 和 --top-k 必须为正整数。")
    document = MinerUDocument(args.mineru)
    paper_id = args.paper_id or document.directory.name
    can_load = (
        args.index_dir is not None
        and (args.index_dir / "index_meta.json").is_file()
        and (not args.vector or (args.index_dir / "vectors.json").is_file())
    )
    enriched = None
    if not can_load and args.enrichment is not None:
        from .object_enrich import load_enrichment_cache

        enriched = load_enrichment_cache(args.enrichment)
    if args.vector:
        from dotenv import dotenv_values
        from openai import APIError, OpenAI
        from .vector_search import BailianEmbeddings

        config = dotenv_values(args.env_file, encoding="utf-8-sig", interpolate=False)
        api_key, base_url = config.get("DASHSCOPE_API_KEY"), config.get("DASHSCOPE_BASE_URL")
        if not api_key or not base_url:
            parser.error("向量检索需要 DASHSCOPE_API_KEY 和 DASHSCOPE_BASE_URL。")
        action = "仅发送本次查询" if can_load else "发送索引文字及查询"
        print(f"将向配置的百炼接口{action}，可能计费；不发送裁图。", file=sys.stderr)
        try:
            with OpenAI(api_key=api_key, base_url=base_url, timeout=60.0, max_retries=0) as client:
                embeddings = BailianEmbeddings(client)
                if can_load:
                    index = VisualIndex.load(args.index_dir, document, embeddings)
                    parents = index.parents
                else:
                    parents, children = build_parent_child(document, paper_id)
                    index = VisualIndex(paper_id, document, embeddings, text_children=children,
                                        parents=parents, enriched_summaries=enriched)
                    if args.index_dir is not None:
                        index.save(args.index_dir)
                hits = index.search(args.query, k=args.k)
        except APIError as error:
            raise SystemExit(f"百炼调用失败：{type(error).__name__}") from None
    else:
        if can_load:
            index = VisualIndex.load(args.index_dir, document)
            parents = index.parents
        else:
            parents, children = build_parent_child(document, paper_id)
            index = VisualIndex(paper_id, document, text_children=children,
                                parents=parents, enriched_summaries=enriched)
            if args.index_dir is not None:
                index.save(args.index_dir)
        hits = index.search(args.query, k=args.k)
    context = build_answer_context(hits, parents, expand_parent=True, visual_index=index,
                                   image_kinds=tuple(args.attach), top_k=args.top_k)
    print(json.dumps(context, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()

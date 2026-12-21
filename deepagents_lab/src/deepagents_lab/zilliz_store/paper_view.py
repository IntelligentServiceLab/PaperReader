"""单篇论文的 Zilliz + BM25 混合检索视图。"""

from __future__ import annotations

from typing import Any

from langchain_core.documents import Document
from langchain_core.stores import InMemoryStore
from langchain_core.vectorstores import VectorStore

from ..answer_schema import ContextItem, ImageRef, SourceRef
from ..bm25_search import BM25Search
from ..hybrid_search import search_hybrid
from ..mineru import MinerUDocument


class ZillizPaperView:
    """面向单篇论文的 Zilliz 知识库视图，与 VisualIndex 核心接口完全兼容。"""

    def __init__(
        self,
        *,
        paper_id: str,
        result: MinerUDocument,
        documents: list[Document],
        parents: InMemoryStore | None,
        entries: dict[str, dict[str, Any]],
        vector_store: VectorStore | None = None,
    ) -> None:
        """初始化单篇论文的混合检索视图，可直接接入 PaperToolchain 与 PaperAgentService。

        参数：
            paper_id：当前论文标识。
            result：同篇论文的 MinerU 文档对象，用于按需解析官方裁图路径。
            documents：该论文在 SQLite 中存储的全部检索子块（正文与图/表/公式）。
            parents：该论文的正文父块存储（InMemoryStore），可为 None。
            entries：按 object_id 索引的原始对象记录字典。
            vector_store：绑定了 `paper_id` 过滤条件的 Zilliz VectorStore；省略时仅走 BM25。
        """
        self.paper_id = paper_id
        self._result = result
        self._documents = list(documents)
        self._document_count = len(self._documents)
        self.parents = parents
        self._entries = entries
        self._bm25 = BM25Search(self._documents)
        self._vectors = vector_store

    def search(
        self,
        query: str,
        *,
        k: int = 5,
        bm25_query: str | None = None,
    ) -> list[tuple[Document, float, dict[str, int]]]:
        """在该论文范围内执行 BM25 + Zilliz 过滤向量检索并做 RRF 融合。

        参数：
            query：用户的自然语言查询。
            k：每条召回通道的数量上限；无向量配置时即 BM25 的上限。
            bm25_query：可选的 BM25 专用关键词查询，为空时回退使用 `query`。
        """
        if not self._document_count or not query.strip() or k <= 0:
            return []
        effective_bm25_query = (bm25_query or "").strip() or query
        if self._vectors is None:
            return [
                (doc, 1 / (60 + rank), {"bm25": rank})
                for rank, (doc, _) in enumerate(self._bm25.search(effective_bm25_query, k=k), 1)
            ]
        return search_hybrid(query, self._bm25, self._vectors, k=k, bm25_query=bm25_query)

    def resolve(self, object_id: str, *, include_image: bool = False) -> ContextItem:
        """读取指定对象的原文证据及可选官方本地裁图路径。

        参数：
            object_id：当前论文视图中的对象子块 ID。
            include_image：为 True 时返回官方本地裁图路径（缺失时为 None）；默认不查路径。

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

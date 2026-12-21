"""面向 MilvusClient 的只读过滤 VectorStore 适配器。"""

from __future__ import annotations

import json
from typing import Any

from langchain_core.documents import Document
from langchain_core.embeddings import Embeddings
from langchain_core.vectorstores import VectorStore


class _ZillizFilteredVectorStore(VectorStore):
    """面向 MilvusClient 的轻量 VectorStore 适配器，支持按 paper_id / kind 过滤并对接 search_hybrid。"""

    def __init__(
        self,
        *,
        client: Any,
        collection_name: str,
        embedding: Embeddings,
        filter_expr: str = "",
        chunk_lookup: dict[str, Document] | None = None,
    ) -> None:
        """构造绑定了过滤表达式的 Zilliz VectorStore 视图。

        参数：
            client：MilvusClient 或兼容客户端实例。
            collection_name：Zilliz 集合名称。
            embedding：用于编码查询文本的 LangChain Embeddings 实例。
            filter_expr：每次检索固定附加的 Milvus 标量过滤表达式。
            chunk_lookup：可选的 `child_id -> Document` 本地精确映射，用于还原未截断正文与完整元数据。
        """
        self._client = client
        self._collection_name = collection_name
        self._embedding = embedding
        self._filter_expr = filter_expr
        self._chunk_lookup = chunk_lookup or {}

    def similarity_search(
        self,
        query: str,
        k: int = 4,
        **kwargs: Any,
    ) -> list[Document]:
        """执行带过滤条件的向量相似度检索，仅返回 Document 列表。

        参数：
            query：用户的自然语言查询字符串。
            k：最多返回的候选子块数。
            kwargs：透传给向量检索的额外参数。
        """
        return [doc for doc, _ in self.similarity_search_with_score(query, k=k, **kwargs)]

    def similarity_search_with_score(
        self,
        query: str,
        k: int = 4,
        **kwargs: Any,
    ) -> list[tuple[Document, float]]:
        """执行带过滤条件的向量相似度检索，返回 (Document, score) 列表。

        参数：
            query：用户的自然语言查询字符串。
            k：最多返回的候选子块数。
            kwargs：支持可选 `filter` 覆盖默认过滤表达式。
        """
        if k <= 0:
            return []
        effective_filter = kwargs.pop("filter", self._filter_expr)
        query_vector = self._embedding.embed_query(query)
        search_res = self._client.search(
            collection_name=self._collection_name,
            data=[query_vector],
            filter=effective_filter,
            limit=k,
            output_fields=[
                "paper_id",
                "child_id",
                "kind",
                "section",
                "page_content",
                "metadata_json",
            ],
        )
        hits = search_res[0] if search_res else []
        results: list[tuple[Document, float]] = []
        for hit in hits:
            entity = hit.get("entity") or {}
            child_id = entity.get("child_id")
            if child_id and child_id in self._chunk_lookup:
                doc = self._chunk_lookup[child_id]
            else:
                raw_meta = entity.get("metadata_json")
                metadata = json.loads(raw_meta) if raw_meta else {
                    "paper_id": entity.get("paper_id"),
                    "child_id": child_id,
                    "kind": entity.get("kind", "text"),
                    "section": entity.get("section", ""),
                }
                doc = Document(
                    page_content=entity.get("page_content", ""),
                    metadata=metadata,
                )
            score = float(hit.get("distance", 0.0))
            results.append((doc, score))
        return results

    @classmethod
    def from_texts(
        cls,
        texts: list[str],
        embedding: Embeddings,
        metadatas: list[dict] | None = None,
        *,
        ids: list[str] | None = None,
        **kwargs: Any,
    ) -> "_ZillizFilteredVectorStore":
        """只读过滤视图不支持直接从文本构建。

        参数：
            texts：文本列表（未使用）。
            embedding：向量模型（未使用）。
            metadatas：元数据列表（未使用）。
            ids：ID 列表（未使用）。
            kwargs：其他关键字参数（未使用）。
        """
        raise NotImplementedError("_ZillizFilteredVectorStore 仅用于只读过滤检索。")

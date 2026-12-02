"""基于 Zilliz Cloud（Milvus）向量层与 SQLite 元数据层的统一多论文知识库（PaperKnowledgeBase）。"""

from __future__ import annotations

import argparse
from contextlib import ExitStack
from datetime import datetime, timezone
import json
import math
from pathlib import Path
import sqlite3
import sys
from typing import Any, Sequence
import uuid

from langchain_core.documents import Document
from langchain_core.embeddings import Embeddings
from langchain_core.stores import InMemoryStore
from langchain_core.vectorstores import VectorStore
from pymilvus import DataType, MilvusClient

from .answer_schema import ContextItem, ImageRef, SourceRef
from .bm25_search import BM25Search
from .hybrid_search import fuse_rrf, search_hybrid
from .mineru import MinerUDocument
from .parent_chlid import build_parent_child
from .visual_search import VisualIndex

DEFAULT_COLLECTION_NAME = "paper_chunks"
DEFAULT_META_DB_NAME = "kb_meta.sqlite3"
_UPSERT_BATCH_SIZE = 128
_MAX_VARCHAR_BYTES = 60000

_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS papers (
    paper_id TEXT PRIMARY KEY,
    mineru_dir TEXT NOT NULL,
    chunk_count INTEGER NOT NULL DEFAULT 0,
    parent_count INTEGER NOT NULL DEFAULT 0,
    object_count INTEGER NOT NULL DEFAULT 0,
    has_vectors INTEGER NOT NULL DEFAULT 0,
    vector_dim INTEGER,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chunks (
    child_id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    page_content TEXT NOT NULL,
    metadata_json TEXT NOT NULL,
    FOREIGN KEY (paper_id) REFERENCES papers(paper_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS parents (
    parent_id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL,
    page_content TEXT NOT NULL,
    metadata_json TEXT NOT NULL,
    FOREIGN KEY (paper_id) REFERENCES papers(paper_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS entries (
    object_id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL,
    record_json TEXT NOT NULL,
    FOREIGN KEY (paper_id) REFERENCES papers(paper_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_chunks_paper_kind
    ON chunks (paper_id, kind);
CREATE INDEX IF NOT EXISTS idx_parents_paper
    ON parents (paper_id);
CREATE INDEX IF NOT EXISTS idx_entries_paper
    ON entries (paper_id);
"""


def _utc_now() -> str:
    """生成 ISO-8601 UTC 时间戳字符串。"""
    return datetime.now(timezone.utc).isoformat()


def _dump_json(value: Any) -> str:
    """将结构化对象序列化为 UTF-8 友好的 JSON 字符串。

    参数：
        value：待序列化的字典、列表或基础 JSON 值。
    """
    return json.dumps(value, ensure_ascii=False)


def _truncate_utf8(text: str, max_bytes: int = _MAX_VARCHAR_BYTES) -> str:
    """按 UTF-8 字节上限安全截断字符串，避免超出 Zilliz VARCHAR 长度限制。

    参数：
        text：原始字符串。
        max_bytes：允许的最大 UTF-8 字节数，默认 60000。
    """
    raw = text.encode("utf-8")
    if len(raw) <= max_bytes:
        return text
    return raw[:max_bytes].decode("utf-8", errors="ignore")


def point_id_for_child(child_id: str) -> str:
    """基于子块 ID 生成确定性的 UUID5 主键，保证同一子块重复写入时幂等覆盖。

    参数：
        child_id：全局唯一的子块或对象标识。
    """
    return str(uuid.uuid5(uuid.NAMESPACE_URL, child_id))


def _cosine_similarity(vec_a: Sequence[float], vec_b: Sequence[float]) -> float:
    """计算两个向量的余弦相似度，用于纯内存测试后端排序。

    参数：
        vec_a：第一个浮点向量。
        vec_b：第二个浮点向量。
    """
    dot = sum(a * b for a, b in zip(vec_a, vec_b, strict=True))
    norm_a = math.sqrt(sum(a * a for a in vec_a))
    norm_b = math.sqrt(sum(b * b for b in vec_b))
    if norm_a == 0.0 or norm_b == 0.0:
        return 0.0
    return dot / (norm_a * norm_b)


def _build_milvus_filter(
    *,
    paper_ids: Sequence[str] | None = None,
    kinds: Sequence[str] | None = None,
) -> str:
    """按论文 ID 与子块类型构造 Milvus/Zilliz 标量过滤表达式。

    参数：
        paper_ids：可选的论文标识白名单；为空或 None 时不按论文过滤。
        kinds：可选的子块类型白名单（如 `text`/`figure`/`table`/`formula`）。
    """
    clauses: list[str] = []
    if paper_ids:
        unique_papers = list(dict.fromkeys(paper_ids))
        if len(unique_papers) == 1:
            clauses.append(f"paper_id == {json.dumps(unique_papers[0], ensure_ascii=False)}")
        else:
            clauses.append(f"paper_id in {json.dumps(unique_papers, ensure_ascii=False)}")
    if kinds:
        unique_kinds = list(dict.fromkeys(kinds))
        if len(unique_kinds) == 1:
            clauses.append(f"kind == {json.dumps(unique_kinds[0], ensure_ascii=False)}")
        else:
            clauses.append(f"kind in {json.dumps(unique_kinds, ensure_ascii=False)}")
    return " and ".join(clauses)


def _row_to_paper_info(row: sqlite3.Row) -> dict[str, Any]:
    """将 papers 表的一行转换为对外返回的结构化论文统计字典。

    参数：
        row：sqlite3.Row 查询结果行。
    """
    return {
        "paper_id": row["paper_id"],
        "mineru_dir": row["mineru_dir"],
        "chunk_count": int(row["chunk_count"]),
        "parent_count": int(row["parent_count"]),
        "object_count": int(row["object_count"]),
        "has_vectors": bool(row["has_vectors"]),
        "vector_dim": int(row["vector_dim"]) if row["vector_dim"] is not None else None,
        "updated_at": row["updated_at"],
    }


class InMemoryMilvusClient:
    """与 pymilvus.MilvusClient 核心接口兼容的纯内存客户端，专供离线单测（零远端、零磁盘）。"""

    def __init__(self) -> None:
        """初始化内存集合字典。"""
        self._collections: dict[str, dict[str, Any]] = {}

    def has_collection(self, collection_name: str) -> bool:
        """检查集合是否已存在。

        参数：
            collection_name：目标集合名称。
        """
        return collection_name in self._collections

    def create_collection(
        self,
        collection_name: str,
        *,
        dimension: int | None = None,
        schema: Any = None,
        metric_type: str = "COSINE",
        **kwargs: Any,
    ) -> None:
        """在内存中创建集合并记录向量维度。

        参数：
            collection_name：目标集合名称。
            dimension：可选向量维度；省略时从 schema 的 `vector` 字段提取。
            schema：可选 Milvus CollectionSchema。
            metric_type：距离度量类型，默认 `"COSINE"`。
            kwargs：其他兼容参数。
        """
        if collection_name in self._collections:
            return
        resolved_dim = dimension
        if resolved_dim is None and schema is not None:
            for field in getattr(schema, "fields", []):
                if getattr(field, "name", "") == "vector":
                    resolved_dim = int(field.params.get("dim"))
                    break
        if resolved_dim is None or resolved_dim <= 0:
            raise ValueError(f"无法确定集合 {collection_name!r} 的向量维度。")
        self._collections[collection_name] = {
            "dim": int(resolved_dim),
            "metric_type": metric_type,
            "rows": {},
        }

    def describe_collection(self, collection_name: str) -> dict[str, Any]:
        """返回与 MilvusClient.describe_collection 兼容的字段描述字典。

        参数：
            collection_name：目标集合名称。
        """
        col = self._collections[collection_name]
        return {
            "collection_name": collection_name,
            "fields": [
                {"name": "id", "type": DataType.VARCHAR},
                {"name": "vector", "type": DataType.FLOAT_VECTOR, "params": {"dim": col["dim"]}},
            ],
        }

    def upsert(self, collection_name: str, data: list[dict[str, Any]]) -> dict[str, int]:
        """按主键 `id` 幂等写入或更新向量记录。

        参数：
            collection_name：目标集合名称。
            data：包含 `id`、`vector` 与标量字段的记录字典列表。
        """
        col = self._collections[collection_name]
        rows = col["rows"]
        for item in data:
            rows[item["id"]] = dict(item)
        return {"upsert_count": len(data)}

    def delete(
        self,
        collection_name: str,
        *,
        ids: Sequence[str] | None = None,
        filter: str | None = None,
    ) -> dict[str, int]:
        """按主键列表或标量过滤表达式删除内存集合中的记录。

        参数：
            collection_name：目标集合名称。
            ids：可选主键列表。
            filter：可选标量过滤表达式（支持 `paper_id == "..."`）。
        """
        col = self._collections[collection_name]
        rows = col["rows"]
        deleted = 0
        if ids is not None:
            for key in ids:
                if key in rows:
                    del rows[key]
                    deleted += 1
        elif filter:
            to_delete = [
                key
                for key, row in rows.items()
                if self._matches_filter(row, filter)
            ]
            for key in to_delete:
                del rows[key]
            deleted = len(to_delete)
        return {"delete_count": deleted}

    def count(self, collection_name: str) -> int:
        """返回指定集合当前存储的向量总条数（测试辅助方法）。

        参数：
            collection_name：目标集合名称。
        """
        if collection_name not in self._collections:
            return 0
        return len(self._collections[collection_name]["rows"])

    @staticmethod
    def _matches_filter(row: dict[str, Any], filter_expr: str) -> bool:
        """解析并匹配简单标量过滤表达式（支持 `==` 与 `in [...]` 及 `and` 组合）。

        参数：
            row：单条向量记录字典。
            filter_expr：Milvus 标量过滤表达式。
        """
        if not filter_expr.strip():
            return True
        for part in filter_expr.split(" and "):
            expr = part.strip()
            if " == " in expr:
                field, raw_val = expr.split(" == ", 1)
                expected = json.loads(raw_val.strip())
                if row.get(field.strip()) != expected:
                    return False
            elif " in " in expr:
                field, raw_list = expr.split(" in ", 1)
                expected_list = json.loads(raw_list.strip())
                if row.get(field.strip()) not in expected_list:
                    return False
            else:
                raise ValueError(f"内存测试客户端不支持的过滤表达式：{expr!r}")
        return True

    def search(
        self,
        collection_name: str,
        data: list[list[float]],
        *,
        filter: str = "",
        limit: int = 10,
        output_fields: list[str] | None = None,
        **kwargs: Any,
    ) -> list[list[dict[str, Any]]]:
        """按余弦相似度检索内存集合，返回与 MilvusClient.search 一致的结果结构。

        参数：
            collection_name：目标集合名称。
            data：查询向量列表（每条为一个浮点列表）。
            filter：可选标量过滤表达式。
            limit：每条查询最多返回的结果数。
            output_fields：需要随结果返回的实体字段名列表。
            kwargs：其他兼容参数。
        """
        col = self._collections[collection_name]
        rows = list(col["rows"].values())
        if filter:
            rows = [row for row in rows if self._matches_filter(row, filter)]
        fields = list(output_fields or ())

        all_results: list[list[dict[str, Any]]] = []
        for query_vec in data:
            scored: list[tuple[float, dict[str, Any]]] = []
            for row in rows:
                sim = _cosine_similarity(query_vec, row["vector"])
                scored.append((sim, row))
            scored.sort(key=lambda item: (-item[0], item[1]["id"]))
            hits: list[dict[str, Any]] = []
            for sim, row in scored[:limit]:
                entity = {field: row.get(field) for field in fields}
                hits.append({"id": row["id"], "distance": float(sim), "entity": entity})
            all_results.append(hits)
        return all_results

    def close(self) -> None:
        """关闭内存客户端（无外部资源需要释放）。"""
        return None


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


class PaperKnowledgeBase:
    """Zilliz Cloud / Milvus 向量层 + SQLite 元数据层的轻量多论文知识库。"""

    def __init__(
        self,
        *,
        zilliz_uri: str | None = None,
        zilliz_token: str | None = None,
        collection_name: str = DEFAULT_COLLECTION_NAME,
        meta_db_path: Path | str | None = None,
        client: Any = None,
    ) -> None:
        """初始化多论文知识库，支持 Zilliz Cloud（含免费版 Serverless）、自建 Milvus 与纯内存测试模式。

        参数：
            zilliz_uri：Zilliz Cloud Endpoint URL（如 `https://in03-xxx.serverless.gcp-us-west1.cloud.zilliz.com`）、
                自建 Milvus URL（如 `http://127.0.0.1:19530`），或 `":memory:"`（纯内存测试模式）。
            zilliz_token：Zilliz Cloud API Key / Token（免费版 Serverless 必填，无鉴权自建可省略）。
            collection_name：统一集合名，默认 `"paper_chunks"`。
            meta_db_path：可选本地 SQLite 元数据文件路径；省略时内存模式用 `":memory:"`，
                远程模式默认当前目录下 `kb_meta.sqlite3`。
            client：可选外部传入的 MilvusClient（或兼容客户端）实例，供高级注入或单测使用。
        """
        if client is None and not zilliz_uri:
            raise ValueError("必须提供 zilliz_uri（如 Zilliz Cloud Endpoint URL 或 ':memory:'）或 client。")
        if not collection_name or not collection_name.strip():
            raise ValueError("collection_name 不能为空。")

        self.collection_name = collection_name.strip()
        self._closed = False
        self._is_memory = zilliz_uri == ":memory:"

        if client is not None:
            self._client = client
        elif self._is_memory:
            self._client = InMemoryMilvusClient()
        else:
            assert zilliz_uri is not None
            kwargs: dict[str, Any] = {"uri": zilliz_uri}
            if zilliz_token:
                kwargs["token"] = zilliz_token
            self._client = MilvusClient(**kwargs)

        if meta_db_path is not None:
            resolved_meta = str(meta_db_path)
        elif self._is_memory:
            resolved_meta = ":memory:"
        else:
            resolved_meta = str(Path(DEFAULT_META_DB_NAME).resolve())

        self.meta_db_path = resolved_meta
        if self.meta_db_path != ":memory:":
            db_file = Path(self.meta_db_path).resolve()
            db_file.parent.mkdir(parents=True, exist_ok=True)
            self.meta_db_path = str(db_file)

        self._conn = sqlite3.connect(self.meta_db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA foreign_keys = ON")
        if self.meta_db_path != ":memory:":
            self._conn.execute("PRAGMA journal_mode = WAL")
        self._conn.executescript(_SCHEMA_SQL)
        self._conn.commit()

    def close(self) -> None:
        """关闭 SQLite 连接与底层 Zilliz/Milvus 客户端。"""
        if self._closed:
            return
        self._closed = True
        try:
            self._conn.close()
        finally:
            if hasattr(self._client, "close"):
                self._client.close()

    def __enter__(self) -> "PaperKnowledgeBase":
        """进入上下文管理器并返回当前知识库实例。"""
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        """退出上下文管理器时自动关闭数据库连接与 Zilliz 客户端；参数为标准异常三元组。"""
        self.close()

    def _collection_exists(self) -> bool:
        """检查当前配置的 Zilliz 集合是否已存在。"""
        return bool(self._client.has_collection(self.collection_name))

    def _get_collection_dim(self) -> int | None:
        """读取已存在集合的向量维度，无法识别时返回 None。"""
        info = self._client.describe_collection(self.collection_name)
        for field in info.get("fields", []):
            if field.get("name") == "vector":
                params = field.get("params") or {}
                dim = params.get("dim")
                if dim is not None:
                    return int(dim)
        return None

    def _ensure_collection(self, vector_dim: int) -> None:
        """确保 Zilliz 集合存在且维度一致；不存在时按 COSINE 距离与 AUTOINDEX 自动创建。

        参数：
            vector_dim：待写入向量的实际维度（须为正整数）。
        """
        if vector_dim <= 0:
            raise ValueError(f"向量维度必须为正整数，当前为：{vector_dim}")
        if self._collection_exists():
            existing_dim = self._get_collection_dim()
            if existing_dim is not None and existing_dim != vector_dim:
                raise ValueError(
                    f"集合 {self.collection_name!r} 现有向量维度为 {existing_dim}，"
                    f"与本次写入维度 {vector_dim} 不一致。"
                )
            return

        if isinstance(self._client, InMemoryMilvusClient):
            self._client.create_collection(
                collection_name=self.collection_name,
                dimension=vector_dim,
                metric_type="COSINE",
            )
            return

        schema = MilvusClient.create_schema(auto_id=False, enable_dynamic_field=True)
        schema.add_field("id", DataType.VARCHAR, max_length=64, is_primary=True)
        schema.add_field("vector", DataType.FLOAT_VECTOR, dim=vector_dim)
        schema.add_field("paper_id", DataType.VARCHAR, max_length=256)
        schema.add_field("child_id", DataType.VARCHAR, max_length=512)
        schema.add_field("kind", DataType.VARCHAR, max_length=32)
        schema.add_field("section", DataType.VARCHAR, max_length=512)
        schema.add_field("parent_id", DataType.VARCHAR, max_length=512)
        schema.add_field("page_content", DataType.VARCHAR, max_length=65535)
        schema.add_field("metadata_json", DataType.VARCHAR, max_length=65535)

        index_params = MilvusClient.prepare_index_params()
        index_params.add_index(
            field_name="vector",
            index_type="AUTOINDEX",
            metric_type="COSINE",
        )
        index_params.add_index(field_name="paper_id", index_type="AUTOINDEX")
        index_params.add_index(field_name="kind", index_type="AUTOINDEX")

        self._client.create_collection(
            collection_name=self.collection_name,
            schema=schema,
            index_params=index_params,
        )

    def _delete_zilliz_paper_points(self, paper_id: str) -> None:
        """删除 Zilliz 集合中指定 paper_id 的全部向量点。

        参数：
            paper_id：目标论文标识。
        """
        if not self._collection_exists():
            return
        expr = _build_milvus_filter(paper_ids=[paper_id])
        self._client.delete(collection_name=self.collection_name, filter=expr)

    def _upsert_points(
        self,
        paper_id: str,
        documents: list[Document],
        vectors: list[list[float]],
    ) -> int:
        """将子块向量与扁平过滤字段分批幂等写入 Zilliz，返回向量维度。

        参数：
            paper_id：当前论文标识。
            documents：待写入的子块 Document 列表，与 vectors 一一对应。
            vectors：与 documents 等长的浮点向量列表。
        """
        if len(documents) != len(vectors):
            raise ValueError(
                f"文档数 ({len(documents)}) 与向量数 ({len(vectors)}) 不一致。"
            )
        if not documents:
            return 0
        vector_dim = len(vectors[0])
        if any(len(vec) != vector_dim for vec in vectors):
            raise ValueError("同一批次内存在向量维度不一致的记录。")
        self._ensure_collection(vector_dim)

        rows: list[dict[str, Any]] = []
        for doc, vec in zip(documents, vectors, strict=True):
            meta = dict(doc.metadata)
            child_id = str(meta["child_id"])
            kind = str(meta.get("kind", "text"))
            section = _truncate_utf8(str(meta.get("section") or ""), 500)
            parent_id = _truncate_utf8(str(meta.get("parent_id") or ""), 500)
            rows.append(
                {
                    "id": point_id_for_child(child_id),
                    "vector": [float(x) for x in vec],
                    "paper_id": _truncate_utf8(paper_id, 250),
                    "child_id": _truncate_utf8(child_id, 500),
                    "kind": _truncate_utf8(kind, 30),
                    "section": section,
                    "parent_id": parent_id,
                    "page_content": _truncate_utf8(doc.page_content),
                    "metadata_json": _truncate_utf8(_dump_json(meta)),
                }
            )

        for start in range(0, len(rows), _UPSERT_BATCH_SIZE):
            self._client.upsert(
                collection_name=self.collection_name,
                data=rows[start : start + _UPSERT_BATCH_SIZE],
            )
        return vector_dim

    def _write_paper_records(
        self,
        *,
        paper_id: str,
        mineru_dir: Path,
        documents: list[Document],
        parents_map: dict[str, Document],
        entries: dict[str, dict[str, Any]],
        vectors: list[list[float]] | None,
    ) -> dict[str, Any]:
        """先清旧数据再原子写入单篇论文的 Zilliz 向量点与 SQLite 元数据。

        参数：
            paper_id：论文唯一标识。
            mineru_dir：已解析的 MinerU 目录绝对路径。
            documents：论文全部检索子块（正文与图/表/公式）。
            parents_map：按 parent_id 映射的正文父块字典。
            entries：按 object_id 映射的原始对象记录字典。
            vectors：可选的与 documents 一一对应的向量列表；为 None 时仅落盘 SQLite。
        """
        child_ids = [doc.metadata["child_id"] for doc in documents]
        if len(child_ids) != len(set(child_ids)):
            raise ValueError(f"论文 {paper_id!r} 中存在重复的 child_id，拒绝入库。")

        # 先清旧点再写入，确保重复入库时旧版本残余子块不会滞留在 Zilliz 中。
        self._delete_zilliz_paper_points(paper_id)

        vector_dim: int | None = None
        has_vectors = False
        if vectors is not None and documents:
            vector_dim = self._upsert_points(paper_id, documents, vectors)
            has_vectors = True

        updated_at = _utc_now()
        with self._conn:
            self._conn.execute("DELETE FROM papers WHERE paper_id = ?", (paper_id,))
            self._conn.execute(
                """
                INSERT INTO papers (
                    paper_id, mineru_dir, chunk_count, parent_count,
                    object_count, has_vectors, vector_dim, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    paper_id,
                    str(mineru_dir.resolve()),
                    len(documents),
                    len(parents_map),
                    len(entries),
                    1 if has_vectors else 0,
                    vector_dim,
                    updated_at,
                ),
            )
            self._conn.executemany(
                """
                INSERT INTO chunks (child_id, paper_id, kind, page_content, metadata_json)
                VALUES (?, ?, ?, ?, ?)
                """,
                [
                    (
                        doc.metadata["child_id"],
                        paper_id,
                        str(doc.metadata.get("kind", "text")),
                        doc.page_content,
                        _dump_json(doc.metadata),
                    )
                    for doc in documents
                ],
            )
            self._conn.executemany(
                """
                INSERT INTO parents (parent_id, paper_id, page_content, metadata_json)
                VALUES (?, ?, ?, ?)
                """,
                [
                    (
                        pid,
                        paper_id,
                        pdoc.page_content,
                        _dump_json(pdoc.metadata),
                    )
                    for pid, pdoc in parents_map.items()
                ],
            )
            self._conn.executemany(
                """
                INSERT INTO entries (object_id, paper_id, record_json)
                VALUES (?, ?, ?)
                """,
                [
                    (oid, paper_id, _dump_json(record))
                    for oid, record in entries.items()
                ],
            )

        return self.get_paper(paper_id)

    def ingest_paper(
        self,
        paper_id: str,
        mineru_dir: Path | str,
        *,
        embeddings: Embeddings | None = None,
        enriched_summaries: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        """从 MinerU 目录构建父子块与对象索引并幂等写入 SQLite 与 Zilliz。

        参数：
            paper_id：论文唯一标识；若已存在则会先清空旧记录再重新写入。
            mineru_dir：已解包的 MinerU 结果目录路径。
            embeddings：可选文本向量实现；传入时计算向量并写入 Zilliz，省略时仅写 SQLite。
            enriched_summaries：可选按 source_block_id 映射的对象语义摘要字典。
        """
        clean_id = paper_id.strip()
        if not clean_id:
            raise ValueError("paper_id 不能为空。")
        mineru_path = Path(mineru_dir).resolve()
        document = MinerUDocument(mineru_path)
        parents_store, text_children = build_parent_child(document, clean_id)
        visual_index = VisualIndex(
            clean_id,
            document,
            embeddings=None,
            text_children=text_children,
            parents=parents_store,
            enriched_summaries=enriched_summaries,
        )
        documents = list(visual_index._documents)
        entries = dict(visual_index._entries)
        parent_ids = list(parents_store.yield_keys())
        parents_map = {
            pid: doc
            for pid, doc in zip(parent_ids, parents_store.mget(parent_ids), strict=True)
            if doc is not None
        }
        vectors: list[list[float]] | None = None
        if embeddings is not None and documents:
            vectors = embeddings.embed_documents([doc.page_content for doc in documents])

        return self._write_paper_records(
            paper_id=clean_id,
            mineru_dir=mineru_path,
            documents=documents,
            parents_map=parents_map,
            entries=entries,
            vectors=vectors,
        )

    def import_from_index_dir(
        self,
        paper_id: str,
        mineru_dir: Path | str,
        index_dir: Path | str,
    ) -> dict[str, Any]:
        """零 Embedding 费用迁移通道：直接从已有 index_meta.json 与可选 vectors.json 导入 Zilliz 知识库。

        参数：
            paper_id：目标论文唯一标识。
            mineru_dir：同篇论文的 MinerU 结果目录（用于后续按需解析官方裁图）。
            index_dir：VisualIndex.save() 生成的持久化目录，须包含 `index_meta.json`。
        """
        clean_id = paper_id.strip()
        if not clean_id:
            raise ValueError("paper_id 不能为空。")
        idx_path = Path(index_dir).resolve()
        meta_path = idx_path / "index_meta.json"
        if not meta_path.is_file():
            raise FileNotFoundError(f"找不到索引元数据文件：{meta_path}")
        mineru_path = Path(mineru_dir).resolve()

        meta = json.loads(meta_path.read_text(encoding="utf-8-sig"))
        documents = [
            Document(
                page_content=item["page_content"],
                metadata={**item["metadata"], "paper_id": clean_id},
            )
            for item in meta.get("documents", [])
        ]
        raw_parents = meta.get("parents") or {}
        parents_map = {
            pid: Document(
                page_content=item["page_content"],
                metadata={**item["metadata"], "paper_id": clean_id},
            )
            for pid, item in raw_parents.items()
        }
        entries = {
            oid: {**record, "paper_id": clean_id}
            for oid, record in (meta.get("entries") or {}).items()
        }

        vectors: list[list[float]] | None = None
        vectors_path = idx_path / "vectors.json"
        if vectors_path.is_file() and documents:
            raw_vectors = json.loads(vectors_path.read_text(encoding="utf-8-sig"))
            matched_vectors: list[list[float]] = []
            for doc in documents:
                cid = doc.metadata["child_id"]
                item = raw_vectors.get(cid)
                if item is None or "vector" not in item:
                    raise KeyError(
                        f"vectors.json 缺少子块 {cid!r} 的向量，无法完成零费用迁移。"
                    )
                matched_vectors.append(item["vector"])
            vectors = matched_vectors

        return self._write_paper_records(
            paper_id=clean_id,
            mineru_dir=mineru_path,
            documents=documents,
            parents_map=parents_map,
            entries=entries,
            vectors=vectors,
        )

    def delete_paper(self, paper_id: str) -> bool:
        """彻底删除指定论文在 Zilliz 中的全部向量点以及 SQLite 中的全部关联记录。

        参数：
            paper_id：待删除的论文标识。

        返回：
            该论文原先存在于知识库中时返回 True，否则返回 False。
        """
        self._delete_zilliz_paper_points(paper_id)
        with self._conn:
            cursor = self._conn.execute(
                "DELETE FROM papers WHERE paper_id = ?",
                (paper_id,),
            )
        return cursor.rowcount > 0

    def get_paper(self, paper_id: str) -> dict[str, Any]:
        """获取单篇已入库论文的统计信息；不存在时抛出 KeyError。

        参数：
            paper_id：目标论文标识。
        """
        row = self._conn.execute(
            "SELECT * FROM papers WHERE paper_id = ?",
            (paper_id,),
        ).fetchone()
        if row is None:
            raise KeyError(f"知识库中未找到论文：{paper_id}")
        return _row_to_paper_info(row)

    def list_papers(self) -> list[dict[str, Any]]:
        """列出知识库中已入库的全部论文及其块数、向量维度与更新时间。"""
        rows = self._conn.execute(
            "SELECT * FROM papers ORDER BY paper_id ASC"
        ).fetchall()
        return [_row_to_paper_info(row) for row in rows]

    def _load_chunks(
        self,
        *,
        paper_ids: Sequence[str] | None = None,
        kinds: Sequence[str] | None = None,
    ) -> list[Document]:
        """从 SQLite 按可选论文范围和子块类型加载子块 Document 列表。

        参数：
            paper_ids：可选的论文标识列表；为 None 时加载全部论文。
            kinds：可选的子块类型列表；为 None 时加载全部类型。
        """
        clauses: list[str] = []
        params: list[Any] = []
        if paper_ids is not None:
            unique_papers = list(dict.fromkeys(paper_ids))
            if not unique_papers:
                return []
            placeholders = ", ".join("?" for _ in unique_papers)
            clauses.append(f"paper_id IN ({placeholders})")
            params.extend(unique_papers)
        if kinds is not None:
            unique_kinds = list(dict.fromkeys(kinds))
            if not unique_kinds:
                return []
            placeholders = ", ".join("?" for _ in unique_kinds)
            clauses.append(f"kind IN ({placeholders})")
            params.extend(unique_kinds)

        sql = "SELECT page_content, metadata_json FROM chunks"
        if clauses:
            sql += " WHERE " + " AND ".join(clauses)
        sql += " ORDER BY rowid ASC"
        rows = self._conn.execute(sql, params).fetchall()
        return [
            Document(
                page_content=row["page_content"],
                metadata=json.loads(row["metadata_json"]),
            )
            for row in rows
        ]

    def open_paper_view(
        self,
        paper_id: str,
        embeddings: Embeddings | None = None,
        *,
        document: MinerUDocument | None = None,
    ) -> ZillizPaperView:
        """打开与 VisualIndex 接口完全兼容的单篇论文视图，严格按 paper_id 隔离检索。

        参数：
            paper_id：已入库的论文标识。
            embeddings：可选查询向量模型；传入且该论文有向量时启用 Zilliz + BM25 混合检索。
            document：可选外部已打开的 MinerUDocument；省略时按 SQLite 记录的 `mineru_dir` 打开。
        """
        paper = self.get_paper(paper_id)
        mineru_doc = document if document is not None else MinerUDocument(Path(paper["mineru_dir"]))
        documents = self._load_chunks(paper_ids=[paper_id])

        parent_rows = self._conn.execute(
            "SELECT parent_id, page_content, metadata_json FROM parents WHERE paper_id = ? ORDER BY rowid ASC",
            (paper_id,),
        ).fetchall()
        parents_store: InMemoryStore | None = None
        if parent_rows:
            parents_store = InMemoryStore()
            parents_store.mset(
                [
                    (
                        row["parent_id"],
                        Document(
                            page_content=row["page_content"],
                            metadata=json.loads(row["metadata_json"]),
                        ),
                    )
                    for row in parent_rows
                ]
            )

        entry_rows = self._conn.execute(
            "SELECT object_id, record_json FROM entries WHERE paper_id = ? ORDER BY rowid ASC",
            (paper_id,),
        ).fetchall()
        entries = {row["object_id"]: json.loads(row["record_json"]) for row in entry_rows}

        filtered_vectors: VectorStore | None = None
        if embeddings is not None and paper["has_vectors"] and self._collection_exists():
            chunk_lookup = {doc.metadata["child_id"]: doc for doc in documents}
            filtered_vectors = _ZillizFilteredVectorStore(
                client=self._client,
                collection_name=self.collection_name,
                embedding=embeddings,
                filter_expr=_build_milvus_filter(paper_ids=[paper_id]),
                chunk_lookup=chunk_lookup,
            )

        return ZillizPaperView(
            paper_id=paper_id,
            result=mineru_doc,
            documents=documents,
            parents=parents_store,
            entries=entries,
            vector_store=filtered_vectors,
        )

    def search_corpus(
        self,
        query: str,
        *,
        embeddings: Embeddings | None = None,
        paper_ids: Sequence[str] | None = None,
        kinds: Sequence[str] | None = None,
        k: int = 10,
        bm25_query: str | None = None,
    ) -> list[tuple[Document, float, dict[str, int]]]:
        """跨论文多文档混合检索（支持按 paper_ids 子集与 kinds 类型过滤），返回 RRF 排名结果。

        参数：
            query：用户的自然语言查询。
            embeddings：可选向量模型；传入且 Zilliz 集合存在时启用 BM25 + 向量混合检索。
            paper_ids：可选限定检索的论文 ID 子集；省略时检索全库。
            kinds：可选限定检索的子块类型（`text`/`figure`/`table`/`formula`）。
            k：每条召回通道的候选数上限，默认 10。
            bm25_query：可选的 BM25 专用关键词查询，为空时回退使用 `query`。
        """
        if not query.strip() or k <= 0:
            return []
        documents = self._load_chunks(paper_ids=paper_ids, kinds=kinds)
        if not documents:
            return []

        effective_bm25_query = (bm25_query or "").strip() or query
        bm25 = BM25Search(documents)
        bm25_hits = bm25.search(effective_bm25_query, k=k)

        vector_hits: list[tuple[Document, float]] = []
        if embeddings is not None and self._collection_exists():
            chunk_lookup = {doc.metadata["child_id"]: doc for doc in documents}
            filtered_vs = _ZillizFilteredVectorStore(
                client=self._client,
                collection_name=self.collection_name,
                embedding=embeddings,
                filter_expr=_build_milvus_filter(paper_ids=paper_ids, kinds=kinds),
                chunk_lookup=chunk_lookup,
            )
            vector_hits = filtered_vs.similarity_search_with_score(query, k=k)

        if not vector_hits:
            return [
                (doc, 1 / (60 + rank), {"bm25": rank})
                for rank, (doc, _) in enumerate(bm25_hits, start=1)
            ]
        return fuse_rrf(bm25_hits, vector_hits)


def _match_mineru_dir(index_name: str, corpus_dirs: list[Path]) -> Path | None:
    """在批量迁移时按精确名或编号/年份前缀将索引目录匹配到对应的 MinerU 解包目录。

    参数：
        index_name：单个索引子目录的名称（如 `02_2025_parallel_fusion_cnn_pq`）。
        corpus_dirs：语料根目录下所有候选 MinerU 子目录列表。
    """
    lower_name = index_name.lower()
    for candidate in corpus_dirs:
        if candidate.name.lower() == lower_name:
            return candidate
    parts = lower_name.split("_")
    # 优先尝试 "编号_年份_" 两段前缀（如 09_2025_ / 09_2026_），再退化到单段编号前缀（如 02_ / s01_）。
    prefixes: list[str] = []
    if len(parts) >= 2 and parts[1].isdigit():
        prefixes.append(f"{parts[0]}_{parts[1]}_")
    if parts[0]:
        prefixes.append(f"{parts[0]}_")
    for pref in prefixes:
        matches = [
            candidate
            for candidate in corpus_dirs
            if candidate.name.lower().startswith(pref)
        ]
        if len(matches) == 1:
            return matches[0]
    return None


def load_zilliz_config_from_env(env_file: Path) -> tuple[str | None, str | None]:
    """从项目 .env 文件静默读取 ZILLIZ_URI 与 ZILLIZ_TOKEN（不输出任何密钥内容）。

    参数：
        env_file：项目 `.env` 文件路径。
    """
    if not env_file.is_file():
        return None, None
    from dotenv import dotenv_values

    config = dotenv_values(env_file, encoding="utf-8-sig", interpolate=False)
    uri = config.get("ZILLIZ_URI") or config.get("MILVUS_URI")
    token = config.get("ZILLIZ_TOKEN") or config.get("MILVUS_TOKEN")
    return (uri.strip() if uri else None), (token.strip() if token else None)


def _open_kb_from_args(args: argparse.Namespace) -> PaperKnowledgeBase:
    """根据 CLI 参数或 .env 中的 ZILLIZ_URI / ZILLIZ_TOKEN 构造 PaperKnowledgeBase 实例。

    参数：
        args：argparse 解析后的命令行参数对象。
    """
    env_uri, env_token = load_zilliz_config_from_env(args.env_file)
    zilliz_uri = args.zilliz_uri or env_uri
    zilliz_token = args.zilliz_token or env_token
    if not zilliz_uri:
        raise ValueError(
            "必须通过 --zilliz-uri 或 .env 中的 ZILLIZ_URI 指定 Zilliz Cloud / Milvus 地址。"
        )
    return PaperKnowledgeBase(
        zilliz_uri=zilliz_uri,
        zilliz_token=zilliz_token,
        collection_name=args.collection,
        meta_db_path=args.meta_db,
    )


def _create_embeddings_from_env(
    env_file: Path,
    stack: ExitStack,
) -> Embeddings:
    """从项目 .env 配置构造百炼向量实现并交由 ExitStack 托管客户端生命周期。

    参数：
        env_file：项目 `.env` 文件路径，不输出配置内容。
        stack：外层 ExitStack 上下文管理器。
    """
    from dotenv import dotenv_values
    from openai import OpenAI
    from .vector_search import BailianEmbeddings

    config = dotenv_values(env_file, encoding="utf-8-sig", interpolate=False)
    api_key = config.get("DASHSCOPE_API_KEY")
    base_url = config.get("DASHSCOPE_BASE_URL")
    if not api_key or not base_url:
        raise ValueError("启用 --vector 需要 .env 中配置 DASHSCOPE_API_KEY 和 DASHSCOPE_BASE_URL。")
    client = stack.enter_context(
        OpenAI(api_key=api_key, base_url=base_url, timeout=60.0, max_retries=0)
    )
    return BailianEmbeddings(client)


def _add_kb_connection_args(subparser: argparse.ArgumentParser) -> None:
    """为子命令注册统一的 Zilliz 连接参数（--zilliz-uri / --zilliz-token / --collection / --meta-db）。

    参数：
        subparser：待添加公共参数的子命令解析器。
    """
    subparser.add_argument(
        "--zilliz-uri",
        help="Zilliz Cloud Endpoint URL 或 Milvus URI（省略时自动读取 .env 中的 ZILLIZ_URI）",
    )
    subparser.add_argument(
        "--zilliz-token",
        help="Zilliz Cloud API Token（省略时自动读取 .env 中的 ZILLIZ_TOKEN）",
    )
    subparser.add_argument(
        "--collection",
        default=DEFAULT_COLLECTION_NAME,
        help=f"Zilliz 集合名称（默认 {DEFAULT_COLLECTION_NAME}）",
    )
    subparser.add_argument(
        "--meta-db",
        type=Path,
        default=Path(DEFAULT_META_DB_NAME),
        help=f"本地 SQLite 元数据路径（默认 {DEFAULT_META_DB_NAME}）",
    )
    subparser.add_argument("--env-file", type=Path, default=Path(".env"), help=".env 配置文件路径")


def _build_cli_parser() -> argparse.ArgumentParser:
    """构建多论文 Zilliz 知识库 CLI 参数解析器。"""
    parser = argparse.ArgumentParser(
        prog="python -m deepagents_lab.zilliz_store",
        description="多论文 Zilliz Cloud + SQLite 知识库管理 CLI（支持入库、零费用迁移、列表、删除与跨论文检索）。",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    # 1) ingest
    ingest_p = subparsers.add_parser("ingest", help="将单篇 MinerU 目录入库到 Zilliz 知识库")
    _add_kb_connection_args(ingest_p)
    ingest_p.add_argument("--mineru", type=Path, required=True, help="已解包的 MinerU 结果目录")
    ingest_p.add_argument("--paper-id", help="论文标识，默认使用 MinerU 目录名")
    ingest_p.add_argument("--enrichment", type=Path, help="可选对象语义增强缓存 JSON")
    ingest_p.add_argument("--vector", action="store_true", help="启用百炼向量计算并写入 Zilliz，可能计费")
    ingest_p.add_argument("--json", action="store_true", help="输出 JSON 格式结果")

    # 2) import-index
    import_p = subparsers.add_parser(
        "import-index",
        help="零 Embedding 费用迁移：将已有 index_meta.json + vectors.json 导入 Zilliz 知识库（支持单篇或批量）",
    )
    _add_kb_connection_args(import_p)
    import_p.add_argument("--index-dir", type=Path, help="单篇迁移：已有索引目录")
    import_p.add_argument("--mineru", type=Path, help="单篇迁移：对应 MinerU 目录")
    import_p.add_argument("--paper-id", help="单篇迁移：论文标识，默认使用索引目录名")
    import_p.add_argument("--indexes-root", type=Path, help="批量迁移：包含多篇索引子目录的根目录")
    import_p.add_argument("--corpus-root", type=Path, help="批量迁移：包含多篇 MinerU 子目录的根目录")
    import_p.add_argument("--json", action="store_true", help="输出 JSON 格式结果")

    # 3) list
    list_p = subparsers.add_parser("list", help="列出知识库中已入库的全部论文")
    _add_kb_connection_args(list_p)
    list_p.add_argument("--json", action="store_true", help="输出 JSON 格式结果")

    # 4) delete
    del_p = subparsers.add_parser("delete", help="从 Zilliz 与本地 SQLite 彻底删除指定论文")
    _add_kb_connection_args(del_p)
    del_p.add_argument("paper_id", help="待删除的论文标识")
    del_p.add_argument("--json", action="store_true", help="输出 JSON 格式结果")

    # 5) search
    search_p = subparsers.add_parser("search", help="执行单篇限定或全库跨论文混合检索")
    _add_kb_connection_args(search_p)
    search_p.add_argument("query", help="自然语言检索问题")
    search_p.add_argument(
        "--paper-id",
        action="append",
        dest="paper_ids",
        help="可选限定论文 ID（可重复指定）；省略时执行全库跨论文检索",
    )
    search_p.add_argument(
        "--kind",
        action="append",
        dest="kinds",
        choices=("text", "figure", "table", "formula"),
        help="可选限定子块类型（可重复指定）",
    )
    search_p.add_argument("--vector", action="store_true", help="启用百炼向量混合检索，可能计费")
    search_p.add_argument("--k", type=int, default=10, help="各召回通道上限（默认 10）")
    search_p.add_argument("--json", action="store_true", help="输出 JSON 格式结果")

    return parser


def main(argv: list[str] | None = None) -> None:
    """多论文 Zilliz 知识库命令行管理入口。

    参数：
        argv：可选命令行参数列表；省略时默认解析 `sys.argv[1:]`。
    """
    parser = _build_cli_parser()
    args = parser.parse_args(argv)

    try:
        with ExitStack() as stack:
            kb = stack.enter_context(_open_kb_from_args(args))

            if args.command == "list":
                papers = kb.list_papers()
                if args.json:
                    print(json.dumps(papers, ensure_ascii=False, indent=2))
                    return
                if not papers:
                    print("知识库暂无已入库论文。")
                    return
                for item in papers:
                    vec_desc = f"dim={item['vector_dim']}" if item["has_vectors"] else "无向量"
                    print(
                        f"{item['paper_id']} | chunks={item['chunk_count']} | "
                        f"parents={item['parent_count']} | objects={item['object_count']} | "
                        f"{vec_desc} | mineru={item['mineru_dir']}"
                    )
                return

            if args.command == "delete":
                deleted = kb.delete_paper(args.paper_id)
                payload = {"paper_id": args.paper_id, "deleted": deleted}
                if args.json:
                    print(json.dumps(payload, ensure_ascii=False, indent=2))
                    return
                print(
                    f"已删除论文 {args.paper_id}。"
                    if deleted
                    else f"知识库中不存在论文 {args.paper_id}。"
                )
                return

            if args.command == "ingest":
                enriched = None
                if args.enrichment is not None:
                    from .object_enrich import load_enrichment_cache

                    enriched = load_enrichment_cache(args.enrichment)
                embeddings = None
                if args.vector:
                    print("将向配置的百炼接口发送子块文本以生成向量，可能计费。", file=sys.stderr)
                    embeddings = _create_embeddings_from_env(args.env_file, stack)
                paper_id = args.paper_id or args.mineru.resolve().name
                info = kb.ingest_paper(
                    paper_id,
                    args.mineru,
                    embeddings=embeddings,
                    enriched_summaries=enriched,
                )
                if args.json:
                    print(json.dumps(info, ensure_ascii=False, indent=2))
                    return
                print(
                    f"已入库 {info['paper_id']}（chunks={info['chunk_count']}, "
                    f"parents={info['parent_count']}, objects={info['object_count']}, "
                    f"has_vectors={info['has_vectors']}, dim={info['vector_dim']}）。"
                )
                return

            if args.command == "import-index":
                single_mode = args.index_dir is not None or args.mineru is not None
                batch_mode = args.indexes_root is not None or args.corpus_root is not None
                if single_mode == batch_mode:
                    parser.error(
                        "请二选一：单篇迁移（--index-dir 与 --mineru）或批量迁移（--indexes-root 与 --corpus-root）。"
                    )
                if single_mode:
                    if args.index_dir is None or args.mineru is None:
                        parser.error("单篇迁移需要同时提供 --index-dir 与 --mineru。")
                    paper_id = args.paper_id or args.index_dir.resolve().name
                    info = kb.import_from_index_dir(paper_id, args.mineru, args.index_dir)
                    if args.json:
                        print(json.dumps(info, ensure_ascii=False, indent=2))
                        return
                    print(
                        f"零费用迁移完成：{info['paper_id']}（chunks={info['chunk_count']}, "
                        f"has_vectors={info['has_vectors']}, dim={info['vector_dim']}）。"
                    )
                    return

                if args.indexes_root is None or args.corpus_root is None:
                    parser.error("批量迁移需要同时提供 --indexes-root 与 --corpus-root。")
                indexes_root = args.indexes_root.resolve()
                corpus_root = args.corpus_root.resolve()
                corpus_dirs = sorted(p for p in corpus_root.iterdir() if p.is_dir())
                imported: list[dict[str, Any]] = []
                skipped: list[dict[str, str]] = []
                for idx_dir in sorted(p for p in indexes_root.iterdir() if p.is_dir()):
                    if not (idx_dir / "index_meta.json").is_file():
                        continue
                    matched_mineru = _match_mineru_dir(idx_dir.name, corpus_dirs)
                    if matched_mineru is None:
                        skipped.append({"index_dir": idx_dir.name, "reason": "未在 corpus-root 找到匹配的 MinerU 目录"})
                        continue
                    info = kb.import_from_index_dir(idx_dir.name, matched_mineru, idx_dir)
                    imported.append(info)
                summary = {"imported": imported, "skipped": skipped}
                if args.json:
                    print(json.dumps(summary, ensure_ascii=False, indent=2))
                    return
                print(f"批量零费用迁移完成：成功 {len(imported)} 篇，跳过 {len(skipped)} 篇。")
                for item in imported:
                    print(
                        f"  + {item['paper_id']} (chunks={item['chunk_count']}, "
                        f"has_vectors={item['has_vectors']}, dim={item['vector_dim']})"
                    )
                for miss in skipped:
                    print(f"  - 跳过 {miss['index_dir']}：{miss['reason']}")
                return

            if args.command == "search":
                if not args.query.strip() or args.k < 1:
                    parser.error("查询不能为空，且 --k 必须为正整数。")
                embeddings = None
                if args.vector:
                    print("将向配置的百炼接口发送本次查询文本，可能计费。", file=sys.stderr)
                    embeddings = _create_embeddings_from_env(args.env_file, stack)
                hits = kb.search_corpus(
                    args.query,
                    embeddings=embeddings,
                    paper_ids=args.paper_ids,
                    kinds=args.kinds,
                    k=args.k,
                )
                results = [
                    {
                        "rank": rank,
                        "paper_id": doc.metadata.get("paper_id"),
                        "child_id": doc.metadata.get("child_id"),
                        "kind": doc.metadata.get("kind", "text"),
                        "pdf_pages": doc.metadata.get("pdf_pages", []),
                        "rrf_score": round(score, 6),
                        "ranks": ranks,
                        "preview": doc.page_content[:200],
                    }
                    for rank, (doc, score, ranks) in enumerate(hits, start=1)
                ]
                if args.json:
                    print(json.dumps(results, ensure_ascii=False, indent=2))
                    return
                if not results:
                    print("未命中相关内容。")
                    return
                for item in results:
                    pages = ",".join(str(p) for p in item["pdf_pages"])
                    print(
                        f"{item['rank']}. [{item['paper_id']}] {item['child_id']} "
                        f"({item['kind']}, p.{pages}, rrf={item['rrf_score']}, ranks={item['ranks']})"
                    )
                    print(f"   {item['preview'].replace(chr(10), ' ')}")
                return
    except (FileNotFoundError, KeyError, RuntimeError, ValueError) as exc:
        raise SystemExit(f"知识库操作失败：{type(exc).__name__}: {exc}") from None


if __name__ == "__main__":
    main()

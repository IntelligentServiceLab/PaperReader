"""Zilliz Cloud（Milvus）向量层与 SQLite 元数据层的多论文知识库实现。"""

from __future__ import annotations

from dataclasses import dataclass
import json
from pathlib import Path
import sqlite3
import threading
from typing import Any, Sequence

from langchain_core.documents import Document
from langchain_core.embeddings import Embeddings
from langchain_core.stores import InMemoryStore
from langchain_core.vectorstores import VectorStore
from pymilvus import DataType, MilvusClient

from ..bm25_search import BM25Search
from ..hybrid_search import fuse_rrf
from ..mineru import MinerUDocument
from ..parent_chlid import build_parent_child
from ..visual_search import VisualIndex
from .common import (
    _MAX_VARCHAR_BYTES,
    _SCHEMA_SQL,
    _UPSERT_BATCH_SIZE,
    DEFAULT_COLLECTION_NAME,
    DEFAULT_META_DB_NAME,
    _build_milvus_filter,
    _dump_json,
    _row_to_paper_info,
    _truncate_utf8,
    _utc_now,
    point_id_for_child,
)
from .memory_client import InMemoryMilvusClient
from .paper_view import ZillizPaperView
from .vector_store import _ZillizFilteredVectorStore


@dataclass
class PreparedPaperIngest:
    """锁外预构建的单篇论文入库载荷（含分块、父块、对象与已计算的向量）。"""

    paper_id: str
    mineru_dir: Path
    documents: list[Document]
    parents_map: dict[str, Document]
    entries: dict[str, dict[str, Any]]
    vectors: list[list[float]] | None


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

        self._db_lock = threading.RLock()
        self._conn = sqlite3.connect(self.meta_db_path, check_same_thread=False)
        with self._db_lock:
            self._conn.row_factory = sqlite3.Row
            self._conn.execute("PRAGMA foreign_keys = ON")
            self._conn.execute("PRAGMA busy_timeout = 5000")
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
            with self._db_lock:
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
        preserve_on_upsert_error: bool = False,
    ) -> dict[str, Any]:
        """写入单篇论文的 Zilliz 向量点与 SQLite 元数据。

        当 `preserve_on_upsert_error=True` 且存在待写向量时，采用安全热更新顺序：
        先按同 `child_id` 主键原地 `upsert` 覆盖 Zilliz，成功后再删除旧版本孤立差集点，
        避免中途网络异常导致 `READY` 论文向量被提前清空。

        参数：
            paper_id：论文唯一标识。
            mineru_dir：已解析的 MinerU 目录绝对路径。
            documents：论文全部检索子块（正文与图/表/公式）。
            parents_map：按 parent_id 映射的正文父块字典。
            entries：按 object_id 映射的原始对象记录字典。
            vectors：可选的与 documents 一一对应的向量列表；为 None 时仅落盘 SQLite。
            preserve_on_upsert_error：是否启用先 upsert 后删差集的安全热更新模式。
        """
        child_ids = [doc.metadata["child_id"] for doc in documents]
        if len(child_ids) != len(set(child_ids)):
            raise ValueError(f"论文 {paper_id!r} 中存在重复的 child_id，拒绝入库。")

        vector_dim: int | None = None
        has_vectors = False
        if preserve_on_upsert_error and vectors is not None and documents:
            with self._db_lock:
                old_rows = self._conn.execute(
                    "SELECT child_id FROM chunks WHERE paper_id = ?",
                    (paper_id,),
                ).fetchall()
            old_child_ids = {str(row["child_id"]) for row in old_rows}

            # 安全热更新：先按同主键原地 upsert 覆盖；若此处抛错，旧向量与 SQLite 均完好无损。
            vector_dim = self._upsert_points(paper_id, documents, vectors)
            has_vectors = True

            orphan_child_ids = sorted(old_child_ids - set(child_ids))
            if orphan_child_ids and self._collection_exists():
                orphan_point_ids = [point_id_for_child(cid) for cid in orphan_child_ids]
                for start in range(0, len(orphan_point_ids), _UPSERT_BATCH_SIZE):
                    self._client.delete(
                        collection_name=self.collection_name,
                        ids=orphan_point_ids[start : start + _UPSERT_BATCH_SIZE],
                    )
        else:
            # 无向量或全新论文入库走原有先清后写路径，避免历史残留点滞留。
            self._delete_zilliz_paper_points(paper_id)
            if vectors is not None and documents:
                vector_dim = self._upsert_points(paper_id, documents, vectors)
                has_vectors = True

        updated_at = _utc_now()
        with self._db_lock:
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

    def prepare_ingest(
        self,
        paper_id: str,
        mineru_dir: Path | str,
        *,
        embeddings: Embeddings | None = None,
        enriched_summaries: dict[str, str] | None = None,
    ) -> PreparedPaperIngest:
        """锁外预构建单篇论文的父子块、对象记录与文本向量（不访问 SQLite 与 Zilliz）。

        参数：
            paper_id：论文唯一标识。
            mineru_dir：已解包的 MinerU 结果目录路径。
            embeddings：可选文本向量实现；传入时在锁外完成远程 Embedding 计算。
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

        return PreparedPaperIngest(
            paper_id=clean_id,
            mineru_dir=mineru_path,
            documents=documents,
            parents_map=parents_map,
            entries=entries,
            vectors=vectors,
        )

    def commit_ingest(
        self,
        prepared: PreparedPaperIngest,
        *,
        preserve_on_upsert_error: bool = False,
    ) -> dict[str, Any]:
        """将 `prepare_ingest` 预构建的论文载荷提交至 Zilliz 与 SQLite（调用方应短持锁）。

        参数：
            prepared：`prepare_ingest` 返回的预构建载荷。
            preserve_on_upsert_error：为 True 时启用先原地 upsert 覆盖、成功后再删孤立差集点的安全热更新顺序。
        """
        return self._write_paper_records(
            paper_id=prepared.paper_id,
            mineru_dir=prepared.mineru_dir,
            documents=prepared.documents,
            parents_map=prepared.parents_map,
            entries=prepared.entries,
            vectors=prepared.vectors,
            preserve_on_upsert_error=preserve_on_upsert_error,
        )

    def ingest_paper(
        self,
        paper_id: str,
        mineru_dir: Path | str,
        *,
        embeddings: Embeddings | None = None,
        enriched_summaries: dict[str, str] | None = None,
        preserve_on_upsert_error: bool = False,
    ) -> dict[str, Any]:
        """从 MinerU 目录构建父子块与对象索引并幂等写入 SQLite 与 Zilliz。

        参数：
            paper_id：论文唯一标识；若已存在则会更新写入。
            mineru_dir：已解包的 MinerU 结果目录路径。
            embeddings：可选文本向量实现；传入时计算向量并写入 Zilliz，省略时仅写 SQLite。
            enriched_summaries：可选按 source_block_id 映射的对象语义摘要字典。
            preserve_on_upsert_error：为 True 时启用先原地 upsert 后删差集的安全热更新顺序。
        """
        prepared = self.prepare_ingest(
            paper_id,
            mineru_dir,
            embeddings=embeddings,
            enriched_summaries=enriched_summaries,
        )
        return self.commit_ingest(
            prepared,
            preserve_on_upsert_error=preserve_on_upsert_error,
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
        with self._db_lock:
            with self._conn:
                cursor = self._conn.execute(
                    "DELETE FROM papers WHERE paper_id = ?",
                    (paper_id,),
                )
        return cursor.rowcount > 0

    def count_papers(self) -> int:
        """轻量统计知识库中已入库论文数量，避免健康检查读取全表并构造字典。"""
        with self._db_lock:
            row = self._conn.execute("SELECT COUNT(*) FROM papers").fetchone()
        return int(row[0]) if row is not None else 0

    def get_paper(self, paper_id: str) -> dict[str, Any]:
        """获取单篇已入库论文的统计信息；不存在时抛出 KeyError。

        参数：
            paper_id：目标论文标识。
        """
        with self._db_lock:
            row = self._conn.execute(
                "SELECT * FROM papers WHERE paper_id = ?",
                (paper_id,),
            ).fetchone()
        if row is None:
            raise KeyError(f"知识库中未找到论文：{paper_id}")
        return _row_to_paper_info(row)

    def list_papers(self) -> list[dict[str, Any]]:
        """列出知识库中已入库的全部论文及其块数、向量维度与更新时间。"""
        with self._db_lock:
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
        with self._db_lock:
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

        with self._db_lock:
            parent_rows = self._conn.execute(
                "SELECT parent_id, page_content, metadata_json FROM parents WHERE paper_id = ? ORDER BY rowid ASC",
                (paper_id,),
            ).fetchall()
            entry_rows = self._conn.execute(
                "SELECT object_id, record_json FROM entries WHERE paper_id = ? ORDER BY rowid ASC",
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

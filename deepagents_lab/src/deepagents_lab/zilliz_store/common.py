"""Zilliz 知识库的公共常量、SQLite 表结构与无状态基础工具函数。"""

from __future__ import annotations

from datetime import datetime, timezone
import json
import math
import sqlite3
from typing import Any, Sequence
import uuid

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

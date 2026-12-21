"""基于 Zilliz Cloud（Milvus）向量层与 SQLite 元数据层的统一多论文知识库。

本包保留原 `zilliz_store.py` 模块的对外导入契约：外部模块与测试可继续通过
`from deepagents_lab.zilliz_store import ...` 使用全部公开与兼容导出。
"""

from .cli import (
    _add_kb_connection_args,
    _build_cli_parser,
    _create_embeddings_from_env,
    _match_mineru_dir,
    _open_kb_from_args,
    load_zilliz_config_from_env,
    main,
)
from .common import (
    _MAX_VARCHAR_BYTES,
    _SCHEMA_SQL,
    _UPSERT_BATCH_SIZE,
    DEFAULT_COLLECTION_NAME,
    DEFAULT_META_DB_NAME,
    _build_milvus_filter,
    _cosine_similarity,
    _dump_json,
    _row_to_paper_info,
    _truncate_utf8,
    _utc_now,
    point_id_for_child,
)
from .knowledge_base import PaperKnowledgeBase
from .memory_client import InMemoryMilvusClient
from .paper_view import ZillizPaperView
from .vector_store import _ZillizFilteredVectorStore

__all__ = [
    "DEFAULT_COLLECTION_NAME",
    "DEFAULT_META_DB_NAME",
    "InMemoryMilvusClient",
    "PaperKnowledgeBase",
    "ZillizPaperView",
    "load_zilliz_config_from_env",
    "main",
    "point_id_for_child",
]

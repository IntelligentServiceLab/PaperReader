"""与 pymilvus.MilvusClient 接口兼容的纯内存客户端，供离线单测与本地演示使用。"""

from __future__ import annotations

import json
from typing import Any, Sequence

from pymilvus import DataType

from .common import _cosine_similarity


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

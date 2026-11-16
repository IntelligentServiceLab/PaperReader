import json
from copy import deepcopy
from dataclasses import dataclass

from .question_plan import QuestionPlan, require_text
from .retrieval import RetrievalRequest

"""
| 字段 | 放什么 | 是否必需 |
|---|---|---|
| `query` | 当前要查清的自然语言问题 | 必需 |
| `keywords` | 已知的相关术语、检索短语 | 可为空 |
| `symbols` | `P2`、`σ` 等符号 | 可为空 |
| `explicit_refs` | 式（5）、图 6、某章节等引用 | 可为空 |
| `anchor` | 选区和当前关注位置 | 无选区时可为空 |
| `intent` | 查定义、解释、比较、复算等需求 | 用于辅助决策 |
| `budget_ref` | 关联程序维护的本轮预算 | 由程序提供 |
"""

REFERENCE_KINDS = {
    "formula", "figure", "table", "section", "page",
}


@dataclass
class ExplicitReference:
    kind: str
    value: str
    source_text: str


@dataclass
class QueryPlan:
    task_id: str
    query: str

    keywords: list[str]

    explicit_refs: list[ExplicitReference]


    symbols: list[str]


    intent: list[str]

    history_span_ids: list[str]


    anchor: dict

    budget_ref: str

    def to_retrieval_request(
        self,
        top_k: int = 5,
    ) -> RetrievalRequest:
        """转换为基础检索请求，不执行引用解析或检索。"""
        focus = self.anchor.get("current_focus") or {}
        origin = self.anchor.get("origin") or {}

        page = focus.get("pdf_page")
        if page is None:
            page = origin.get("pdf_page")

        return RetrievalRequest(
            query=self.query,
            keywords=list(self.keywords),
            exact_terms=list(self.symbols),
            preferred_pages=[] if page is None else [page],
            top_k=top_k,
        )


def read_text_list(data: dict, field: str) -> list[str]:
    values = data.get(field, [])

    if not isinstance(values, list) or any(
        not isinstance(value, str) or not value.strip()
        for value in values
    ):
        raise ValueError(f"{field} 必须是非空字符串组成的列表")

    return list(dict.fromkeys(
        value.strip() for value in values
    ))


def parse_query_plans(
    content: str,
    question_plan: QuestionPlan,
    context: dict,
    *,
    budget_ref: str,
) -> list[QueryPlan]:
    """解析初始取证计划，只校验结构与关联，不判断证据充分性。"""
    if not isinstance(budget_ref, str) or not budget_ref.strip():
        raise ValueError("budget_ref 必须由程序提供")

    data = json.loads(content)
    if not isinstance(data, dict):
        raise ValueError("取证计划必须是 JSON 对象")

    raw_plans = data.get("query_plans")
    if not isinstance(raw_plans, list) or not raw_plans:
        raise ValueError("query_plans 必须是非空列表")

    task_ids = {task.task_id for task in question_plan.tasks}
    available_ids = {
        span["id"] for span in context.get("evidence", [])
    }

    anchor = {
        "origin": deepcopy(context.get("origin")),
        "current_focus": deepcopy(context.get("current_focus")),
    }

    plans = []
    seen_ids = set()

    for raw in raw_plans:
        if not isinstance(raw, dict):
            raise ValueError("每个取证计划必须是 JSON 对象")

        task_id = require_text(raw, "task_id")

        if task_id not in task_ids:
            raise ValueError(f"取证计划引用了未知任务：{task_id}")
        if task_id in seen_ids:
            raise ValueError(f"初始取证计划的任务编号重复：{task_id}")

        intent = read_text_list(raw, "intent")
        if not intent:
            raise ValueError(f"{task_id} 的 intent 不能为空")

        raw_refs = raw.get("explicit_refs", [])
        if not isinstance(raw_refs, list):
            raise ValueError("explicit_refs 必须是列表")

        refs = []
        for ref in raw_refs:
            if not isinstance(ref, dict):
                raise ValueError("显式引用必须是 JSON 对象")

            kind = require_text(ref, "kind")
            if kind not in REFERENCE_KINDS:
                raise ValueError(f"不支持的引用类型：{kind}")

            refs.append(ExplicitReference(
                kind=kind,
                value=require_text(ref, "value"),
                source_text=require_text(ref, "source_text"),
            ))

        history_ids = read_text_list(raw, "history_span_ids")
        unknown_ids = set(history_ids) - available_ids
        if unknown_ids:
            raise ValueError(
                f"历史证据尚未载入上下文：{sorted(unknown_ids)}"
            )

        plans.append(QueryPlan(
            task_id=task_id,
            query=require_text(raw, "query"),
            keywords=read_text_list(raw, "keywords"),
            explicit_refs=refs,
            symbols=read_text_list(raw, "symbols"),
            intent=intent,
            history_span_ids=history_ids,
            anchor=deepcopy(anchor),
            budget_ref=budget_ref.strip(),
        ))
        seen_ids.add(task_id)

    missing = task_ids - seen_ids
    if missing:
        raise ValueError(f"缺少任务的初始取证计划：{sorted(missing)}")

    return plans
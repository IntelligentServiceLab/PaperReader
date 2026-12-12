"""【离线评测脚本】基于 Golden Eval Dataset 对多模态 RAG 链路进行离线/在线消融评测。"""

import argparse
import json
import re
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

from .answer_context import build_answer_context
from .answer_schema import CitationCheck, ContextItem
from .mineru import MinerUDocument
from .object_enrich import _resolve_vlm_config, load_enrichment_cache
from .parent_chlid import build_parent_child
from .rag_answer import AnswerCaller, answer_question, build_multimodal_messages, make_vlm_answerer
from .visual_search import VisualIndex


def _collect_meta_pages(meta: dict) -> set[int]:
    """从 LangChain Document 元数据字典中提取全部来源 PDF 页码。

    参数：
        meta：Document.metadata 字典，可能含 `pdf_pages` 与 `sources` 列表。
    """
    pages = {int(p) for p in (meta.get("pdf_pages") or [])}
    for src in meta.get("sources") or []:
        if src.get("pdf_page") is not None:
            pages.add(int(src["pdf_page"]))
    return pages


def _collect_item_pages(item: ContextItem) -> set[int]:
    """从单条证据或关联对象中提取全部来源 PDF 页码（从 1 开始）。

    参数：
        item：`ContextItem` 证据条目或父块关联对象。
    """
    pages = set(item.pages)
    for src in item.sources:
        pages.add(src.pdf_page)
    return pages


def _collect_item_block_ids(item: ContextItem) -> set[str]:
    """从单条证据或关联对象中提取全部 source_block_id。

    参数：
        item：`ContextItem` 证据条目或父块关联对象。
    """
    ids: set[str] = set()
    if item.source_block_id:
        ids.add(item.source_block_id)
    for src in item.sources:
        ids.add(src.source_block_id)
    return ids


def _has_valid_image(item: ContextItem) -> bool:
    """判断证据或关联对象是否附带了存在的本地官方裁图文件。

    参数：
        item：`ContextItem` 证据条目或父块关联对象。
    """
    if item.image is None or not item.image.path:
        return False
    return Path(item.image.path).is_file()


def evaluate_single_question(
    question_spec: dict,
    index: VisualIndex,
    *,
    k: int = 12,
    top_k: int = 6,
    max_parents: int = 2,
    max_images: int = 4,
    caller: AnswerCaller | None = None,
) -> dict:
    """对单道评测题执行检索、上下文构造与可选多模态回答，返回逐题指标与明细。

    参数：
        question_spec：单题定义字典，包含 id、category、query、answerable、expected_pages 等字段。
        index：已构建或已加载的 VisualIndex 实例。
        k：各检索通道候选上限，默认 12。
        top_k：build_answer_context 截断的全局证据数上限，默认 6。
        max_parents：最多展开的不重复正文父块数，默认 2。
        max_images：单轮允许附带的最大官方裁图数，默认 4。
        caller：可选回答模型调用函数；为 None 时仅评测检索与送图，不调用回答模型。
    """
    query = question_spec["query"]
    expected_pages = {int(p) for p in (question_spec.get("expected_pages") or [])}
    expected_kinds = set(question_spec.get("expected_object_kinds") or [])
    expected_block_ids = set(question_spec.get("expected_block_ids") or [])

    hits = index.search(query, k=k)
    context = build_answer_context(
        hits,
        index.parents,
        expand_parent=True,
        visual_index=index,
        image_kinds=("figure", "table", "formula"),
        top_k=top_k,
        max_parents=max_parents,
        max_images=max_images,
    )

    evidence = context.evidence
    parent_contexts = context.parent_contexts

    # 1) 统计页码命中（Hit@K）与倒数排名（MRR）：
    # MRR 按 evidence 排名计算首个命中预期页的倒数排名；Hit@K 综合 evidence 与展开父块覆盖页码。
    first_hit_rank: int | None = None
    hit_pages: set[int] = set()
    for rank, item in enumerate(evidence, start=1):
        pages = _collect_item_pages(item)
        hit_pages.update(pages)
        if first_hit_rank is None and expected_pages and (pages & expected_pages):
            first_hit_rank = rank

    # 将展开父块自身元数据页码及顺藤摸瓜带出的对象页码也计入上下文覆盖页码。
    parent_store = index.parents
    for parent in parent_contexts:
        if parent_store is not None:
            docs = parent_store.mget([parent.parent_id])
            if docs and docs[0] is not None:
                hit_pages.update(_collect_meta_pages(docs[0].metadata))
        for obj in parent.related_objects:
            hit_pages.update(_collect_item_pages(obj))

    page_hit = bool(expected_pages & hit_pages) if expected_pages else False
    reciprocal_rank = (1.0 / first_hit_rank) if first_hit_rank is not None else 0.0

    # 2) 统计对象命中（Object Hit@K）：区分直接命中 evidence 与父块 related_objects 顺藤摸瓜命中。
    is_object_question = bool(expected_kinds)
    direct_object_hit = False
    related_object_hit = False
    if is_object_question:
        def _matches_target(item: ContextItem) -> bool:
            """校验对象项是否匹配预期类型、目标块 ID（或页码）且附带有效裁图。

            参数：
                item：待校验的 `ContextItem` 证据或父块关联对象。
            """
            if item.kind not in expected_kinds:
                return False
            if not _has_valid_image(item):
                return False
            if expected_block_ids:
                return bool(_collect_item_block_ids(item) & expected_block_ids)
            return bool(_collect_item_pages(item) & expected_pages) if expected_pages else True

        direct_object_hit = any(_matches_target(item) for item in evidence)
        if not direct_object_hit:
            related_object_hit = any(
                _matches_target(obj)
                for parent in parent_contexts
                for obj in parent.related_objects
            )

    # 3) 通过 build_multimodal_messages 准确统计去重后实际可发送的官方裁图数。
    _, _, sent_images = build_multimodal_messages(query, context)

    record: dict = {
        "id": question_spec["id"],
        "paper_id": index.paper_id,
        "category": question_spec.get("category", "unknown"),
        "query": query,
        "answerable": bool(question_spec.get("answerable", True)),
        "expected_pages": sorted(expected_pages),
        "expected_object_kinds": sorted(expected_kinds),
        "expected_block_ids": sorted(expected_block_ids),
        "hit_pages": sorted(hit_pages),
        "page_hit": page_hit,
        "first_hit_rank": first_hit_rank,
        "reciprocal_rank": reciprocal_rank,
        "is_object_question": is_object_question,
        "direct_object_hit": direct_object_hit,
        "related_object_hit": related_object_hit,
        "object_hit": direct_object_hit or related_object_hit,
        "sent_image_count": len(sent_images),
        "evidence_summary": [
            {
                "citation_id": item.citation_id,
                "kind": item.kind,
                "pdf_pages": item.pages,
                "source_block_ids": sorted(_collect_item_block_ids(item)),
                "ranks": dict(item.ranks),
            }
            for item in evidence
        ],
    }

    if caller is not None:
        ans = answer_question(query, context, caller)
        record["answer"] = ans.answer
        record["citations"] = ans.citations.to_dict()
        record["used_model"] = ans.used_model

    return record


_AGENT_ROUTES = {"paper_qa", "clarify", "chitchat"}

# 负样本拒答的文本信号。agent 通常在回答开头明确说“没有/未提及”，
# 而不是走 no_evidence 终止分支，因此结构信号与文本信号需要分开统计。
_REFUSAL_RE = re.compile(
    r"未提及|没有提及|未给出|没有给出|未提供|没有提供|未涉及|没有涉及|"
    r"未报告|没有报告|不存在|没有相关|无法(?:直接)?(?:作答|回答|提供)|证据不足|"
    r"^\s*(?:\*\*)?\s*(?:没有|否|不存在)",
    re.IGNORECASE | re.MULTILINE,
)


def _is_refusal_answer(answer: str) -> bool:
    """判断回答是否以文本形式明确表达了“论文未提供该信息”。

    参数：
        answer：模型回答正文。
    """
    text = (answer or "").strip()
    if not text:
        return False
    return _REFUSAL_RE.search(text) is not None


def _avg_or_none(values: list[float]) -> float | None:
    """计算浮点列表均值并保留 4 位小数；空列表返回 None。

    参数：
        values：待求平均值的数值列表。
    """
    return round(sum(values) / len(values), 4) if values else None


def summarize_agent_trajectories(records: list[dict]) -> dict | None:
    """汇总 agent 轨迹指标：路由合法率、负样本拒答率、预算合规率与调用成本。

    参数：
        records：逐题结果列表；仅带 `agent` 字段的记录参与统计。

    返回：
        轨迹汇总字典；没有任何 agent 记录时返回 None。
    """
    all_items = [
        (record, record["agent"])
        for record in records
        if isinstance(record.get("agent"), dict)
    ]
    if not all_items:
        return None
    error_items = [(record, agent) for record, agent in all_items if agent.get("error")]
    # 失败轮次不参与路由/预算/读图等质量指标，单独计入 error_count。
    agent_items = [(record, agent) for record, agent in all_items if not agent.get("error")]

    route_counter: Counter[str] = Counter()
    stop_counter: Counter[str] = Counter()
    complexity_counter: Counter[str] = Counter()
    route_valid: list[float] = []
    compliance: list[float] = []
    citation_page_hits: list[float] = []
    usage_records: list[dict[str, Any]] = []
    tool_calls_ok = 0
    tool_calls_failed = 0
    step_counts: list[int] = []

    for record, agent in agent_items:
        route = str(agent.get("route") or "")
        stop_reason = str(agent.get("stop_reason") or "")
        route_counter[route or "unknown"] += 1
        stop_counter[stop_reason or "unknown"] += 1
        complexity_counter[str(agent.get("complexity") or "unknown")] += 1
        route_valid.append(1.0 if route in _AGENT_ROUTES else 0.0)

        budget = agent.get("budget") or {}
        max_calls = budget.get("max_tool_calls")
        max_steps = budget.get("max_steps")
        calls_ok = int(agent.get("tool_calls_ok") or 0)
        steps = int(agent.get("step_count") or 0)
        within_budget = True
        if isinstance(max_calls, int) and calls_ok > max_calls:
            within_budget = False
        if isinstance(max_steps, int) and steps > max_steps:
            within_budget = False
        compliance.append(1.0 if within_budget else 0.0)

        if agent.get("citation_page_hit") is not None:
            citation_page_hits.append(1.0 if agent["citation_page_hit"] else 0.0)
        tool_calls_ok += calls_ok
        tool_calls_failed += int(agent.get("tool_calls_failed") or 0)
        step_counts.append(steps)
        usage = agent.get("usage")
        if isinstance(usage, dict):
            usage_records.append(usage)

    negatives = [
        (record, agent) for record, agent in agent_items if not record.get("answerable", True)
    ]
    structured_refusal = [
        1.0 if str(agent.get("stop_reason") or "") == "no_evidence" else 0.0
        for _, agent in negatives
    ]
    text_refusal = [
        1.0 if _is_refusal_answer(str(record.get("answer") or "")) else 0.0
        for record, _ in negatives
    ]
    refusal = [
        1.0 if structured or text else 0.0
        for structured, text in zip(structured_refusal, text_refusal)
    ]

    # 对象题（图表/公式）是否真的调用了 inspect_visual，而不是只靠正文和题注作答。
    object_items = [
        (record, agent)
        for record, agent in agent_items
        if record.get("expected_object_kinds")
    ]

    def _inspected_visual(agent: dict[str, Any]) -> bool:
        """判断单轮轨迹中是否成功调用过 inspect_visual。

        参数：
            agent：单题 agent 轨迹字典。
        """
        return any(
            isinstance(trace, dict)
            and trace.get("tool_name") == "inspect_visual"
            and trace.get("ok", True)
            for trace in (agent.get("tool_traces") or [])
        )

    visual_inspection = [
        1.0 if _inspected_visual(agent) else 0.0 for _, agent in object_items
    ]

    def _sum_usage(key: str) -> int:
        """累加所有 agent 轮次的指定 usage 字段。

        参数：
            key：usage 字典中的整数字段名。
        """
        return sum(int(usage.get(key) or 0) for usage in usage_records)

    durations = [int(usage.get("duration_ms") or 0) for usage in usage_records]
    total_traces = tool_calls_ok + tool_calls_failed

    return {
        "count": len(all_items),
        "error_count": len(error_items),
        "error_rate": round(len(error_items) / len(all_items), 4) if all_items else None,
        "route_valid_rate": _avg_or_none(route_valid),
        "route_distribution": dict(route_counter),
        "stop_reason_distribution": dict(stop_counter),
        "complexity_distribution": dict(complexity_counter),
        "unanswerable_count": len(negatives),
        "unanswerable_refusal_rate": _avg_or_none(refusal),
        "unanswerable_structured_refusal_rate": _avg_or_none(structured_refusal),
        "unanswerable_text_refusal_rate": _avg_or_none(text_refusal),
        "budget_compliance_rate": _avg_or_none(compliance),
        "tool_error_rate": round(tool_calls_failed / total_traces, 4) if total_traces else None,
        "avg_tool_calls": _avg_or_none([float(agent.get("tool_calls_ok") or 0) for _, agent in agent_items]),
        "avg_steps": _avg_or_none([float(step) for step in step_counts]),
        "object_question_count": len(object_items),
        "object_visual_inspection_rate": _avg_or_none(visual_inspection),
        "object_visual_inspection_count": int(sum(visual_inspection)),
        "citation_page_hit_rate": _avg_or_none(citation_page_hits),
        "llm_calls": _sum_usage("llm_calls"),
        "total_tokens": _sum_usage("total_tokens"),
        "avg_duration_ms": round(sum(durations) / len(durations), 1) if durations else None,
    }


def summarize_results(records: list[dict]) -> dict:
    """汇总全部评测题目的检索指标、按类别分项统计及可选引用合法率。

    参数：
        records：evaluate_single_question() 返回的逐题结果列表。
    """
    answerable_records = [r for r in records if r["answerable"]]
    unanswerable_records = [r for r in records if not r["answerable"]]
    object_records = [r for r in answerable_records if r["is_object_question"]]
    answered_records = [
        r for r in records
        if "citations" in r and not (r.get("agent") or {}).get("error")
    ]

    def _safe_avg(values: list[float]) -> float | None:
        """计算非空浮点列表的均值并保留 4 位小数；空列表返回 None。

        参数：
            values：待求平均值的数值列表。
        """
        return round(sum(values) / len(values), 4) if values else None

    def _group_metrics(items: list[dict]) -> dict:
        """计算给定子集题目的核心汇总指标。

        参数：
            items：同一类别或同一论文的逐题结果列表。
        """
        ans_items = [x for x in items if x["answerable"]]
        obj_items = [x for x in ans_items if x["is_object_question"]]
        cited_items = [
            x for x in items
            if "citations" in x and not (x.get("agent") or {}).get("error")
        ]
        page_items = [x for x in ans_items if x.get("page_hit") is not None]
        mrr_items = [x for x in ans_items if x.get("reciprocal_rank") is not None]
        object_hit_items = [x for x in obj_items if x.get("object_hit") is not None]
        return {
            "count": len(items),
            "answerable_count": len(ans_items),
            "hit_at_k": _safe_avg([1.0 if x["page_hit"] else 0.0 for x in page_items]),
            "mrr": _safe_avg([float(x["reciprocal_rank"]) for x in mrr_items]),
            "object_hit_at_k": _safe_avg(
                [1.0 if x["object_hit"] else 0.0 for x in object_hit_items]
            ),
            "direct_object_hit_count": sum(
                1 for x in object_hit_items if x.get("direct_object_hit")
            ),
            "related_object_hit_count": sum(
                1 for x in object_hit_items if x.get("related_object_hit")
            ),
            "avg_sent_images": _safe_avg([float(x["sent_image_count"]) for x in items]),
            "citation_ok_rate": _safe_avg([1.0 if x["citations"]["ok"] else 0.0 for x in cited_items]),
        }

    grouped_cat: dict[str, list[dict]] = defaultdict(list)
    grouped_paper: dict[str, list[dict]] = defaultdict(list)
    for r in records:
        grouped_cat[r["category"]].append(r)
        grouped_paper[r.get("paper_id", "unknown")].append(r)

    page_records = [r for r in answerable_records if r.get("page_hit") is not None]
    mrr_records = [r for r in answerable_records if r.get("reciprocal_rank") is not None]
    object_hit_records = [r for r in object_records if r.get("object_hit") is not None]

    return {
        "total_questions": len(records),
        "answerable_count": len(answerable_records),
        "unanswerable_count": len(unanswerable_records),
        "object_question_count": len(object_records),
        "hit_at_k": _safe_avg([1.0 if r["page_hit"] else 0.0 for r in page_records]),
        "mrr": _safe_avg([float(r["reciprocal_rank"]) for r in mrr_records]),
        "object_hit_at_k": _safe_avg(
            [1.0 if r["object_hit"] else 0.0 for r in object_hit_records]
        ),
        "direct_object_hit_count": sum(
            1 for r in object_hit_records if r.get("direct_object_hit")
        ),
        "related_object_hit_count": sum(
            1 for r in object_hit_records if r.get("related_object_hit")
        ),
        "avg_sent_images": _safe_avg([float(r["sent_image_count"]) for r in records]),
        "citation_ok_rate": _safe_avg(
            [1.0 if r["citations"]["ok"] else 0.0 for r in answered_records]
        ),
        "agent": summarize_agent_trajectories(records),
        "by_category": {cat: _group_metrics(items) for cat, items in grouped_cat.items()},
        "by_paper": {pid: _group_metrics(items) for pid, items in grouped_paper.items()},
    }


def _build_agent_record(
    question_spec: dict,
    result: dict,
    *,
    budget: Any,
) -> dict:
    """把 `PaperAgentService` 的单轮结果投影为评测记录，并保留完整轨迹。

    参数：
        question_spec：单题定义字典。
        result：`run_paper_agent` 返回的结果字典。
        budget：本轮使用的 `RunBudget` 实例，用于预算合规判定。
    """
    expected_pages = {int(p) for p in (question_spec.get("expected_pages") or [])}
    expected_kinds = set(question_spec.get("expected_object_kinds") or [])
    expected_block_ids = set(question_spec.get("expected_block_ids") or [])

    citations = result.get("citations") or {}
    citation_targets = result.get("citation_targets") or {}
    cited_pages: set[int] = set()
    for target in citation_targets.values():
        if isinstance(target, dict):
            cited_pages.update(int(p) for p in (target.get("pdf_pages") or []))

    traces = list(result.get("tool_traces") or [])
    usage = dict(result.get("usage") or {})
    tool_calls_ok = sum(1 for item in traces if item.get("ok"))
    tool_calls_failed = sum(1 for item in traces if not item.get("ok"))

    return {
        "id": question_spec["id"],
        "paper_id": result.get("paper_id"),
        "category": question_spec.get("category", "unknown"),
        "query": question_spec["query"],
        "answerable": bool(question_spec.get("answerable", True)),
        "expected_pages": sorted(expected_pages),
        "expected_object_kinds": sorted(expected_kinds),
        "expected_block_ids": sorted(expected_block_ids),
        # 轨迹模式下 retrieval 指标不适用，统一置 None 由汇总层跳过。
        "page_hit": None,
        "reciprocal_rank": None,
        "is_object_question": bool(expected_kinds),
        "direct_object_hit": False,
        "related_object_hit": False,
        "object_hit": None,
        "sent_image_count": len(result.get("sent_images") or []),
        "answer": result.get("answer", ""),
        "citations": citations,
        "citation_targets": citation_targets,
        "agent": {
            "route": result.get("route", ""),
            "complexity": result.get("complexity", ""),
            "resolved_question": result.get("resolved_question", ""),
            "stop_reason": result.get("stop_reason", ""),
            "step_count": int(result.get("step_count") or 0),
            "tool_traces": traces,
            "tool_calls_ok": tool_calls_ok,
            "tool_calls_failed": tool_calls_failed,
            "citation_page_hit": (
                bool(expected_pages & cited_pages) if expected_pages else None
            ),
            "usage": usage,
            "budget": dict(result.get("budget") or budget.to_dict()),
            "configured_budget": budget.to_dict(),
        },
    }


def _select_questions_stratified(questions: list[dict], limit: int) -> list[dict]:
    """按类别分层轮转抽样，优先纳入负样本，保证限流冒烟也能覆盖拒答路径。

    参数：
        questions：论文的完整题目列表。
        limit：最多抽取的题目数；<=0 或超过总数时返回全部。
    """
    if limit <= 0 or limit >= len(questions):
        return questions

    buckets: dict[str, list[dict]] = defaultdict(list)
    for question in questions:
        buckets[str(question.get("category") or "unknown")].append(question)

    # 负样本优先，其余类别按名称稳定排序，保证结果可复现。
    categories = sorted(
        buckets, key=lambda category: (0 if category == "unanswerable" else 1, category)
    )
    selected: list[dict] = []
    depth = 0
    while len(selected) < limit:
        added = False
        for category in categories:
            items = buckets[category]
            if depth < len(items):
                selected.append(items[depth])
                added = True
                if len(selected) >= limit:
                    break
        if not added:
            break
        depth += 1
    return selected


class _AgentCheckpoint:
    """按题增量落盘的 agent 评测断点，支持网络中断后续跑。"""

    def __init__(self, path: Path | None = None, *, resume: bool = False) -> None:
        """加载或初始化断点文件。

        参数：
            path：断点/报告输出路径；为 None 时仅保存在内存中。
            resume：是否从已存在的断点文件恢复已完成题目。
        """
        self.path = path
        self.results: list[dict] = []
        self.done: set[tuple[str, str]] = set()
        if resume and path is not None and path.is_file():
            data = json.loads(path.read_text(encoding="utf-8-sig"))
            for record in data.get("results") or []:
                if not isinstance(record, dict):
                    continue
                self.results.append(record)
                if self._is_success(record):
                    self.done.add(self._key(record))

    @staticmethod
    def _key(record: dict) -> tuple[str, str]:
        """返回题目跨报告唯一键 `(paper_id, id)`。

        参数：
            record：单题记录。
        """
        return str(record.get("paper_id") or ""), str(record.get("id") or "")

    @staticmethod
    def _is_success(record: dict) -> bool:
        """判断记录是否为成功完成的 agent 轮次。

        参数：
            record：单题记录。
        """
        agent = record.get("agent")
        return isinstance(agent, dict) and not agent.get("error")

    def has(self, paper_id: str, question_id: str) -> bool:
        """判断某题是否已完成且无需重跑。

        参数：
            paper_id：论文标识。
            question_id：题目 ID。
        """
        return (str(paper_id), str(question_id)) in self.done

    def add(self, record: dict) -> None:
        """写入单题记录并立即落盘，保证进程中断后最多丢一题。

        参数：
            record：单题记录。
        """
        key = self._key(record)
        self.results = [item for item in self.results if self._key(item) != key]
        self.results.append(record)
        if self._is_success(record):
            self.done.add(key)
        self.flush()

    def flush(self) -> None:
        """原子写入断点文件。"""
        if self.path is None:
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_name(self.path.name + ".tmp")
        payload = {"checkpoint": True, "results": self.results}
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(self.path)

    def records_for(self, paper_id: str) -> list[dict]:
        """返回指定论文的全部记录。

        参数：
            paper_id：论文标识。
        """
        return [
            item for item in self.results if str(item.get("paper_id") or "") == str(paper_id)
        ]

    def assert_budget(self, budget: dict[str, int]) -> None:
        """校验断点中的预算配置与本次运行一致，防止跨预算误续跑。

        参数：
            budget：本次运行使用的预算字典。
        """
        for item in self.results:
            agent = item.get("agent") or {}
            prior = agent.get("configured_budget") or agent.get("budget")
            if isinstance(prior, dict):
                if prior != budget:
                    raise ValueError(
                        f"断点预算不一致：已有 {prior}，本次 {budget}。"
                        "请更换 --output 或不使用 --resume。"
                    )
                return


def _build_agent_error_record(
    question_spec: dict,
    exc: Exception,
    *,
    budget: Any,
    paper_id: str,
) -> dict:
    """把单题执行失败投影为带 error 标记的评测记录，避免整轮中断。

    参数：
        question_spec：单题定义字典。
        exc：捕获到的异常。
        budget：本轮 `RunBudget` 实例。
        paper_id：论文标识。
    """
    record = _build_agent_record(
        question_spec,
        {
            "paper_id": paper_id,
            "answer": "",
            "citations": CitationCheck().to_dict(),
            "citation_targets": {},
            "tool_traces": [],
            "sent_images": [],
            "usage": {},
            "route": "",
            "resolved_question": "",
            "stop_reason": "error",
            "step_count": 0,
        },
        budget=budget,
    )
    record["agent"]["error"] = f"{type(exc).__name__}: {exc}"
    return record


def _mode_label(use_vector: bool, has_enrichment: bool) -> str:
    """根据是否启用向量与 VLM 语义增强生成标准消融模式名称。

    参数：
        use_vector：是否启用百炼向量混合检索。
        has_enrichment：是否加载了对象语义增强缓存。
    """
    if use_vector and has_enrichment:
        return "hybrid+enrichment"
    if use_vector:
        return "hybrid"
    if has_enrichment:
        return "bm25+enrichment"
    return "bm25"


def run_evaluation(
    dataset_path: Path,
    mineru_dir: Path,
    *,
    paper_id: str | None = None,
    index_dir: Path | None = None,
    use_vector: bool = False,
    enrichment_path: Path | None = None,
    env_file: Path = Path(".env"),
    k: int = 12,
    top_k: int = 6,
    max_parents: int = 2,
    max_images: int = 4,
    with_answer: bool = False,
    caller: AnswerCaller | None = None,
    agent: bool = False,
    agent_callers: tuple[Any, Any, Any] | None = None,
    agent_budget: Any | None = None,
    agent_max_questions: int | None = None,
    agent_store_path: Path | None = None,
    agent_timeout: float = 180.0,
    agent_checkpoint: Any | None = None,
    agent_checkpoint_path: Path | None = None,
    agent_resume: bool = False,
    agent_categories: list[str] | None = None,
) -> dict:
    """加载单篇论文评测集与 MinerU 文档并执行完整评测流程。

    参数：
        dataset_path：Golden Eval Dataset JSON 文件路径。
        mineru_dir：已解包的 MinerU 结果目录。
        paper_id：可选论文标识，默认使用 mineru_dir 目录名。
        index_dir：可选本地索引持久化目录；存在对应索引文件时直接加载复用。
        use_vector：是否启用百炼向量混合检索，默认 False（纯离线 BM25）。
        enrichment_path：可选对象语义增强缓存 JSON 路径。
        env_file：.env 配置文件路径，仅在启用向量或回答模型时读取。
        k：各检索通道候选上限，默认 12。
        top_k：最终入选证据上限，默认 6。
        max_parents：最多展开的不重复父块数，默认 2。
        max_images：单轮最多发送裁图数，默认 4。
        with_answer：是否调用多模态回答模型并校验引用，默认 False。
        caller：可选外部注入的回答函数（主要用于离线单测替换真实 API）。
        agent：是否改走 `PaperAgentService` 的完整五节点图评测；与 `with_answer` 互斥。
        agent_callers：可选的 `(planner, reflector, answerer)` 注入三元组，用于离线单测。
        agent_budget：可选的 `RunBudget` 实例；省略时使用默认预算。
        agent_max_questions：每篇论文最多评测的题目数（分层抽样，负样本优先）。
        agent_store_path：agent 评测使用的 SQLite 路径；省略时使用内存库。
        agent_timeout：模型客户端单次请求超时秒数，默认 180。
        agent_checkpoint：可选的共享断点对象（套件模式下由上层传入）。
        agent_checkpoint_path：断点文件路径；提供后每题结束立即落盘。
        agent_resume：是否从已有断点恢复，跳过已成功完成的题目。
        agent_categories：仅评测指定题型（如 `["formula"]`）；None 表示全部。
    """
    if agent and with_answer:
        raise ValueError("agent 模式与 with_answer 不能同时启用：agent 本身就会生成回答。")

    dataset = json.loads(dataset_path.read_text(encoding="utf-8-sig"))
    questions = dataset["questions"]
    document = MinerUDocument(mineru_dir)
    resolved_paper_id = paper_id or dataset.get("paper_id") or document.directory.name

    can_load = (
        index_dir is not None
        and (index_dir / "index_meta.json").is_file()
        and (not use_vector or (index_dir / "vectors.json").is_file())
    )
    enriched = (
        load_enrichment_cache(enrichment_path)
        if (not can_load and enrichment_path is not None)
        else None
    )

    records: list[dict] = []

    checkpoint = agent_checkpoint
    if checkpoint is None and agent and agent_checkpoint_path is not None:
        checkpoint = _AgentCheckpoint(agent_checkpoint_path, resume=agent_resume)

    def _eval_with_index(idx: VisualIndex, active_caller: AnswerCaller | None) -> None:
        """使用构建好的索引逐题评测并收集明细。

        参数：
            idx：待评测的 VisualIndex 实例。
            active_caller：实际传入 evaluate_single_question 的回答调用器或 None。
        """
        for q in questions:
            records.append(
                evaluate_single_question(
                    q,
                    idx,
                    k=k,
                    top_k=top_k,
                    max_parents=max_parents,
                    max_images=max_images,
                    caller=active_caller,
                )
            )

    def _eval_with_agent(idx: VisualIndex) -> None:
        """通过 PaperAgentService 逐题执行完整五节点图，并收集路由与工具轨迹。

        参数：
            idx：已构建好的 VisualIndex 实例。
        """
        from .agent.runner import PaperAgentService
        from .agent.state import RunBudget
        from .agent.store import AgentStore

        effective_budget = agent_budget if agent_budget is not None else RunBudget()
        if checkpoint is not None:
            checkpoint.assert_budget(effective_budget.to_dict())
        store = AgentStore(str(agent_store_path) if agent_store_path is not None else ":memory:")
        client = None
        try:
            if agent_callers is not None:
                planner, reflector, answerer = agent_callers
            else:
                from .agent.graph import create_default_callers_from_env

                client, planner, reflector, answerer = create_default_callers_from_env(
                    env_file, timeout=agent_timeout
                )
            service = PaperAgentService(
                document,
                idx,
                store,
                planner=planner,
                reflector=reflector,
                answerer=answerer,
                paper_id=resolved_paper_id,
                budget=effective_budget,
            )
            limit = int(agent_max_questions or 0)
            allowed_categories = set(agent_categories or [])
            pool = [
                q for q in questions
                if not allowed_categories or q.get("category") in allowed_categories
            ]
            selected = _select_questions_stratified(pool, limit)
            total = len(selected)
            consecutive_errors = 0
            for index, q in enumerate(selected, start=1):
                question_id = str(q.get("id") or "")
                if checkpoint is not None and checkpoint.has(resolved_paper_id, question_id):
                    print(
                        f"[agent {index}/{total}] {resolved_paper_id}/{question_id} 已完成，跳过",
                        file=sys.stderr,
                        flush=True,
                    )
                    continue
                started = time.perf_counter()
                try:
                    result = service.ask_new_thread(
                        q["query"],
                        title=question_id,
                        budget=effective_budget,
                    )
                except Exception as exc:
                    # 单题失败不终止整轮：记录错误题、落断点，连续 3 次失败才中止。
                    record = _build_agent_error_record(
                        q, exc, budget=effective_budget, paper_id=resolved_paper_id
                    )
                    records.append(record)
                    if checkpoint is not None:
                        checkpoint.add(record)
                    consecutive_errors += 1
                    print(
                        f"[agent {index}/{total}] {resolved_paper_id}/{question_id} "
                        f"失败：{type(exc).__name__}: {exc}",
                        file=sys.stderr,
                        flush=True,
                    )
                    if consecutive_errors >= 3:
                        print(
                            "连续 3 题失败，终止本轮评测；已完成的题目已写入断点。",
                            file=sys.stderr,
                            flush=True,
                        )
                        break
                    continue
                consecutive_errors = 0
                record = _build_agent_record(q, result, budget=effective_budget)
                records.append(record)
                if checkpoint is not None:
                    checkpoint.add(record)
                traces = list(result.get("tool_traces") or [])
                print(
                    f"[agent {index}/{total}] {resolved_paper_id}/{question_id} "
                    f"route={result.get('route')} stop={result.get('stop_reason')} "
                    f"tools={sum(1 for item in traces if item.get('ok'))} "
                    f"{time.perf_counter() - started:.1f}s",
                    file=sys.stderr,
                    flush=True,
                )
        finally:
            store.close()
            if client is not None:
                client.close()

    if use_vector:
        from dotenv import dotenv_values
        from openai import OpenAI
        from .vector_search import BailianEmbeddings

        config = dotenv_values(env_file, encoding="utf-8-sig", interpolate=False)
        emb_key, emb_url = config.get("DASHSCOPE_API_KEY"), config.get("DASHSCOPE_BASE_URL")
        if not emb_key or not emb_url:
            raise ValueError("向量检索需要 DASHSCOPE_API_KEY 和 DASHSCOPE_BASE_URL。")
        with OpenAI(api_key=emb_key, base_url=emb_url, timeout=60.0, max_retries=0) as emb_client:
            embeddings = BailianEmbeddings(emb_client)
            if can_load:
                index = VisualIndex.load(index_dir, document, embeddings)
            else:
                parents, children = build_parent_child(document, resolved_paper_id)
                index = VisualIndex(
                    resolved_paper_id,
                    document,
                    embeddings,
                    text_children=children,
                    parents=parents,
                    enriched_summaries=enriched,
                )
                if index_dir is not None:
                    index.save(index_dir)
            if agent:
                _eval_with_agent(index)
            elif with_answer and caller is None:
                vlm_key, vlm_url, vlm_model = _resolve_vlm_config(env_file)
                with OpenAI(api_key=vlm_key, base_url=vlm_url, timeout=120.0, max_retries=0) as vlm_client:
                    _eval_with_index(index, make_vlm_answerer(vlm_client, vlm_model))
            else:
                _eval_with_index(index, caller if with_answer else None)
    else:
        if can_load:
            index = VisualIndex.load(index_dir, document)
        else:
            parents, children = build_parent_child(document, resolved_paper_id)
            index = VisualIndex(
                resolved_paper_id,
                document,
                text_children=children,
                parents=parents,
                enriched_summaries=enriched,
            )
            if index_dir is not None:
                index.save(index_dir)
        if agent:
            _eval_with_agent(index)
        elif with_answer and caller is None:
            from openai import OpenAI

            vlm_key, vlm_url, vlm_model = _resolve_vlm_config(env_file)
            with OpenAI(api_key=vlm_key, base_url=vlm_url, timeout=120.0, max_retries=0) as vlm_client:
                _eval_with_index(index, make_vlm_answerer(vlm_client, vlm_model))
        else:
            _eval_with_index(index, caller if with_answer else None)

    if agent and checkpoint is not None:
        records = checkpoint.records_for(resolved_paper_id)

    summary = summarize_results(records)
    mode = _mode_label(use_vector, enrichment_path is not None)
    if agent:
        mode = f"{mode}+agent"
    return {
        "dataset_name": dataset.get("dataset_name", dataset_path.stem),
        "mode": mode,
        "pipeline": "agent" if agent else "retrieval",
        "params": {
            "k": k,
            "top_k": top_k,
            "max_parents": max_parents,
            "max_images": max_images,
            "agent_max_questions": agent_max_questions,
            "agent_budget": agent_budget.to_dict() if agent_budget is not None else None,
            "agent_categories": agent_categories,
        },
        "summary": summary,
        "results": records,
    }


def run_suite_evaluation(
    suite_path: Path,
    *,
    base_dir: Path | None = None,
    index_root: Path | None = None,
    use_vector: bool = False,
    env_file: Path = Path(".env"),
    k: int = 12,
    top_k: int = 6,
    max_parents: int = 2,
    max_images: int = 4,
    with_answer: bool = False,
    caller: AnswerCaller | None = None,
    agent: bool = False,
    agent_callers: tuple[Any, Any, Any] | None = None,
    agent_budget: Any | None = None,
    agent_max_questions: int | None = None,
    agent_store_path: Path | None = None,
    agent_timeout: float = 180.0,
    agent_checkpoint_path: Path | None = None,
    agent_resume: bool = False,
    agent_categories: list[str] | None = None,
) -> dict:
    """运行多篇论文组成的评测套件，并将所有逐题结果汇总为统一报告。

    参数：
        suite_path：多论文套件 JSON 路径，包含 suite_name 与 papers 列表。
        base_dir：解析套件中相对路径的基准目录；默认使用当前工作目录。
        index_root：可选的索引根目录；传入时按 <index_root>/<paper_id> 持久化复用各篇索引。
        use_vector：是否启用百炼向量混合检索，默认 False。
        env_file：.env 配置文件路径。
        k：各检索通道候选上限，默认 12。
        top_k：最终入选证据上限，默认 6。
        max_parents：最多展开的不重复父块数，默认 2。
        max_images：单轮最多发送裁图数，默认 4。
        with_answer：是否调用多模态回答模型并校验引用，默认 False。
        caller：可选外部注入的回答函数（用于离线单测）。
        agent：是否走完整 agent 图评测，与 `with_answer` 互斥。
        agent_callers：可选的 `(planner, reflector, answerer)` 注入三元组。
        agent_budget：可选的 `RunBudget` 实例。
        agent_max_questions：每篇论文最多评测的题目数（用于冒烟测试）。
        agent_store_path：agent 评测使用的 SQLite 路径；省略时每篇使用内存库。
        agent_timeout：模型客户端单次请求超时秒数，默认 180。
        agent_checkpoint_path：断点/输出文件路径；提供后每题结束立即落盘。
        agent_resume：是否从已有断点恢复，跳过已成功完成的题目。
        agent_categories：仅评测指定题型（如 `["formula"]`）；None 表示全部。
    """
    suite = json.loads(suite_path.read_text(encoding="utf-8-sig"))
    root = (base_dir or Path.cwd()).resolve()
    all_records: list[dict] = []
    any_enrichment = False
    checkpoint = (
        _AgentCheckpoint(agent_checkpoint_path, resume=agent_resume)
        if agent and agent_checkpoint_path is not None
        else None
    )

    for paper_index, entry in enumerate(suite["papers"], start=1):
        ds_path = (root / entry["dataset"]).resolve()
        mineru_dir = (root / entry["mineru_dir"]).resolve()
        paper_id = entry.get("paper_id") or mineru_dir.name
        print(
            f"[suite {paper_index}/{len(suite['papers'])}] {paper_id}",
            file=sys.stderr,
            flush=True,
        )
        enrich_path = (root / entry["enrichment"]).resolve() if entry.get("enrichment") else None
        if enrich_path is not None:
            any_enrichment = True
        idx_dir = (index_root / paper_id) if index_root is not None else None

        sub_report = run_evaluation(
            ds_path,
            mineru_dir,
            paper_id=paper_id,
            index_dir=idx_dir,
            use_vector=use_vector,
            enrichment_path=enrich_path,
            env_file=env_file,
            k=k,
            top_k=top_k,
            max_parents=max_parents,
            max_images=max_images,
            with_answer=with_answer,
            caller=caller,
            agent=agent,
            agent_callers=agent_callers,
            agent_budget=agent_budget,
            agent_max_questions=agent_max_questions,
            agent_store_path=agent_store_path,
            agent_timeout=agent_timeout,
            agent_checkpoint=checkpoint,
            agent_categories=agent_categories,
        )
        all_records.extend(sub_report["results"])

    if checkpoint is not None:
        all_records = checkpoint.results

    mode = _mode_label(use_vector, any_enrichment)
    if agent:
        mode = f"{mode}+agent"
    return {
        "dataset_name": suite.get("suite_name", suite_path.stem),
        "mode": mode,
        "pipeline": "agent" if agent else "retrieval",
        "params": {
            "k": k,
            "top_k": top_k,
            "max_parents": max_parents,
            "max_images": max_images,
            "agent_max_questions": agent_max_questions,
            "agent_budget": agent_budget.to_dict() if agent_budget is not None else None,
            "agent_timeout": agent_timeout,
            "agent_categories": agent_categories,
        },
        "summary": summarize_results(all_records),
        "results": all_records,
    }


def _format_pct(val: float | None) -> str:
    """将 0~1 比例格式化为百分比字符串；None 时显示 N/A。

    参数：
        val：0~1 之间的浮点数或 None。
    """
    return f"{val * 100:5.1f}%" if val is not None else "  N/A "


def print_report_table(report: dict) -> None:
    """向标准输出打印清晰的评测指标汇总表（总览、按类别及按论文分项）。

    参数：
        report：run_evaluation() 或 run_suite_evaluation() 返回的完整报告字典。
    """
    s = report["summary"]
    top_k = report["params"]["top_k"]
    mrr_total = f"{s['mrr']:.4f}" if s["mrr"] is not None else "N/A"
    avg_img_total = f"{s['avg_sent_images']:.2f}" if s["avg_sent_images"] is not None else "N/A"
    print(f"\n=== RAG 评测报告 ({report['dataset_name']} | 模式: {report['mode']}) ===")
    print(
        f"总题数: {s['total_questions']} | 可回答: {s['answerable_count']} "
        f"| 对象题: {s['object_question_count']} | 负样本: {s['unanswerable_count']}"
    )
    print(
        f"Hit@{top_k}: {_format_pct(s['hit_at_k'])} | "
        f"MRR: {mrr_total} | "
        f"Object Hit@{top_k}: {_format_pct(s['object_hit_at_k'])} "
        f"(直接 {s['direct_object_hit_count']} / 顺藤摸瓜 {s['related_object_hit_count']}) | "
        f"Avg Sent Images: {avg_img_total}"
    )
    if s["citation_ok_rate"] is not None:
        print(f"Citation OK Rate: {_format_pct(s['citation_ok_rate'])}")

    agent_summary = s.get("agent")
    if agent_summary:
        print("\nAgent 轨迹:")
        print(
            f"路由合法率: {_format_pct(agent_summary['route_valid_rate'])} | "
            f"负样本拒答率: {_format_pct(agent_summary['unanswerable_refusal_rate'])} "
            f"(结构化 {_format_pct(agent_summary.get('unanswerable_structured_refusal_rate'))} / "
            f"文本 {_format_pct(agent_summary.get('unanswerable_text_refusal_rate'))}) | "
            f"预算合规率: {_format_pct(agent_summary['budget_compliance_rate'])}"
        )
        print(
            f"路由分布: {agent_summary['route_distribution']} | "
            f"复杂度: {agent_summary.get('complexity_distribution')} | "
            f"停止原因: {agent_summary['stop_reason_distribution']}"
        )
        avg_calls = agent_summary["avg_tool_calls"]
        avg_steps = agent_summary["avg_steps"]
        error_rate = agent_summary["tool_error_rate"]
        print(
            f"平均工具调用: {avg_calls if avg_calls is not None else 'N/A'} | "
            f"平均步数: {avg_steps if avg_steps is not None else 'N/A'} | "
            f"工具错误率: {_format_pct(error_rate)}"
        )
        print(
            f"对象题读图率: {_format_pct(agent_summary['object_visual_inspection_rate'])} "
            f"({agent_summary['object_visual_inspection_count']}/{agent_summary['object_question_count']}) | "
            f"引用页命中率: {_format_pct(agent_summary['citation_page_hit_rate'])}"
        )
        print(
            f"失败题数: {agent_summary.get('error_count', 0)} "
            f"({_format_pct(agent_summary.get('error_rate'))}) | "
            f"LLM 调用: {agent_summary['llm_calls']} | "
            f"Tokens: {agent_summary['total_tokens']} | "
            f"平均耗时: {agent_summary['avg_duration_ms']} ms"
        )

    print("\n分类别明细:")
    print(f"{'Category':22s} | {'N':>3s} | {'Hit@K':>6s} | {'MRR':>6s} | {'ObjHit':>6s} | {'AvgImg':>6s}")
    print("-" * 64)
    for cat, stats in s["by_category"].items():
        mrr_str = f"{stats['mrr']:.4f}" if stats["mrr"] is not None else "  N/A "
        img_str = f"{stats['avg_sent_images']:6.2f}" if stats["avg_sent_images"] is not None else "  N/A "
        print(
            f"{cat:22s} | {stats['count']:3d} | {_format_pct(stats['hit_at_k'])} | "
            f"{mrr_str} | {_format_pct(stats['object_hit_at_k'])} | {img_str}"
        )

    if len(s.get("by_paper", {})) > 1:
        print("\n分论文明细:")
        print(f"{'Paper ID':32s} | {'N':>3s} | {'Hit@K':>6s} | {'MRR':>6s} | {'ObjHit':>6s} | {'AvgImg':>6s}")
        print("-" * 74)
        for pid, stats in s["by_paper"].items():
            mrr_str = f"{stats['mrr']:.4f}" if stats["mrr"] is not None else "  N/A "
            img_str = f"{stats['avg_sent_images']:6.2f}" if stats["avg_sent_images"] is not None else "  N/A "
            print(
                f"{pid[:32]:32s} | {stats['count']:3d} | {_format_pct(stats['hit_at_k'])} | "
                f"{mrr_str} | {_format_pct(stats['object_hit_at_k'])} | {img_str}"
            )


def main() -> None:
    """命令行入口：支持单篇评测（--dataset + --mineru）或多篇套件评测（--suite）。"""
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--dataset", type=Path, help="单篇 Golden Eval Dataset JSON 路径")
    mode.add_argument("--suite", type=Path, help="多篇论文评测套件 JSON 路径")
    parser.add_argument("--mineru", type=Path, help="已解包的 MinerU 结果目录（与 --dataset 配合使用）")
    parser.add_argument("--paper-id", help="论文标识，默认使用结果目录名")
    parser.add_argument("--index-dir", type=Path, help="本地索引持久化目录（套件模式下作为索引根目录）")
    parser.add_argument("--vector", action="store_true", help="启用百炼向量混合检索，可能计费")
    parser.add_argument("--enrichment", type=Path, help="可选对象语义增强缓存 JSON（单篇模式）")
    parser.add_argument("--env-file", type=Path, default=Path(".env"), help="模型配置文件路径，不输出内容")
    parser.add_argument("--k", type=int, default=12, help="各召回通道候选上限（默认 12）")
    parser.add_argument("--top-k", type=int, default=6, help="入选证据上限（默认 6）")
    parser.add_argument("--max-parents", type=int, default=2, help="最多展开父块数（默认 2）")
    parser.add_argument("--max-images", type=int, default=4, help="单轮最多附带裁图数（默认 4）")
    parser.add_argument("--with-answer", action="store_true", help="同时调用回答模型评估引用合法率，可能计费")
    parser.add_argument(
        "--agent",
        action="store_true",
        help="走 PaperAgentService 完整五节点图评测，记录路由/工具轨迹/停止原因，可能计费",
    )
    parser.add_argument(
        "--agent-max-questions",
        type=int,
        default=0,
        help="agent 模式每篇分层抽样 N 题（负样本优先，0=全部，用于冒烟测试）",
    )
    parser.add_argument("--agent-max-tool-calls", type=int, default=6, help="agent 模式单轮工具调用预算（默认 6）")
    parser.add_argument(
        "--agent-complex-tool-calls",
        type=int,
        default=0,
        help="complexity=complex 时抬高的工具调用上限（0=不启用）",
    )
    parser.add_argument(
        "--agent-complex-steps",
        type=int,
        default=0,
        help="complexity=complex 时抬高的反思步数上限（0=不启用）",
    )
    parser.add_argument(
        "--agent-categories",
        help="仅评测指定题型，逗号分隔，如 formula,figure（默认全部）",
    )
    parser.add_argument("--agent-max-steps", type=int, default=2, help="agent 模式单轮反思循环上限（默认 2）")
    parser.add_argument("--agent-db", type=Path, help="agent 模式使用的 SQLite 路径（默认内存库）")
    parser.add_argument("--agent-timeout", type=float, default=180.0, help="agent 模式单次模型请求超时秒数（默认 180）")
    parser.add_argument(
        "--resume",
        action="store_true",
        help="从 --output 已有报告中恢复，跳过已成功完成的题目",
    )
    parser.add_argument("--output", type=Path, help="逐题明细 JSON 报告输出路径；agent 模式下同时作为断点文件")
    args = parser.parse_args()

    if args.k < 1 or args.top_k < 1 or args.max_parents < 0 or args.max_images < 0:
        parser.error("--k 和 --top-k 必须为正整数，--max-parents 和 --max-images 不能为负。")
    if args.dataset is not None and args.mineru is None:
        parser.error("使用 --dataset 时必须同时指定 --mineru。")
    if args.agent and args.with_answer:
        parser.error("--agent 与 --with-answer 不能同时使用：agent 模式本身会生成回答。")
    if args.agent_max_questions < 0 or args.agent_max_tool_calls < 0 or args.agent_max_steps < 0:
        parser.error("--agent 相关数值参数不能为负。")
    if args.agent_complex_tool_calls < 0:
        parser.error("--agent-complex-tool-calls 不能为负。")
    if args.agent_complex_steps < 0:
        parser.error("--agent-complex-steps 不能为负。")
    if args.resume and args.output is None:
        parser.error("--resume 需要同时指定 --output，以便读取已有断点。")

    if args.vector or args.with_answer or args.agent:
        print("提示：已启用在线向量、回答模型或 agent 图，将向 .env 配置接口发送请求并可能计费。", file=sys.stderr)
    if args.agent and args.output is None:
        print("提示：agent 模式建议加 --output，以便中断后按题续跑。", file=sys.stderr)

    agent_budget = None
    if args.agent:
        from .agent.state import RunBudget

        agent_budget = RunBudget(
            max_steps=args.agent_max_steps,
            max_tool_calls=args.agent_max_tool_calls,
            complex_steps=args.agent_complex_steps,
            complex_tool_calls=args.agent_complex_tool_calls,
        )

    agent_categories = (
        [item.strip() for item in args.agent_categories.split(",") if item.strip()]
        if args.agent_categories
        else None
    )

    try:
        if args.suite is not None:
            report = run_suite_evaluation(
                args.suite,
                index_root=args.index_dir,
                use_vector=args.vector,
                env_file=args.env_file,
                k=args.k,
                top_k=args.top_k,
                max_parents=args.max_parents,
                max_images=args.max_images,
                with_answer=args.with_answer,
                agent=args.agent,
                agent_budget=agent_budget,
                agent_max_questions=args.agent_max_questions,
                agent_store_path=args.agent_db,
                agent_timeout=args.agent_timeout,
                agent_checkpoint_path=args.output if args.agent else None,
                agent_resume=args.resume,
                agent_categories=agent_categories,
            )
        else:
            report = run_evaluation(
                args.dataset,
                args.mineru,
                paper_id=args.paper_id,
                index_dir=args.index_dir,
                use_vector=args.vector,
                enrichment_path=args.enrichment,
                env_file=args.env_file,
                k=args.k,
                top_k=args.top_k,
                max_parents=args.max_parents,
                max_images=args.max_images,
                with_answer=args.with_answer,
                agent=args.agent,
                agent_budget=agent_budget,
                agent_max_questions=args.agent_max_questions,
                agent_store_path=args.agent_db,
                agent_timeout=args.agent_timeout,
                agent_checkpoint_path=args.output if args.agent else None,
                agent_resume=args.resume,
                agent_categories=agent_categories,
            )
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        print(f"评测执行失败：{exc}", file=sys.stderr)
        sys.exit(2)

    print_report_table(report)
    if args.output is not None:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"\n逐题明细报告已保存至：{args.output}")


if __name__ == "__main__":
    main()

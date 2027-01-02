"""基于 LangGraph StateGraph 的可控多模态科研阅读状态机编排。

架构说明：
- LLM 运行时（重试、用量统计、流式事件、VLM Caller 工厂）位于 `llm_runtime.py`；
- 证据归并、Epoch 纪元压缩与多模态消息组装位于 `context_manager.py`；
- 集中提示词位于 `prompts.py`；
- 本模块聚焦状态机编排：通过 `AgentDependencies` 显式注入依赖，将 5 个节点拆为独立可单测的顶层函数。
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace
from functools import partial
import logging
from pathlib import Path
import re
import time
from typing import Any

from langgraph.graph import END, START, StateGraph

from ..answer_schema import (
    AnswerContext,
    AvailableObject,
    CalculationRecord,
    CitationCheck,
    SentImage,
    SubQuery,
)
from ..object_enrich import _encode_image_data_url
from ..rag_answer import AnswerCaller, verify_citations
from .context_manager import (
    _EPOCH_MAX_IMAGES,
    _EPOCH_MAX_PROMPT_TOKENS,
    _build_incremental_context,
    _build_normalized_context,
    _build_paper_qa_messages,
    _build_paper_static_prefix,
    _clean_str_list,
    _clean_sub_queries,
    _compact_history,
    _dedup_parent_text,
    _evidence_dedup_key,
    _fallback_epoch_summary,
    _filter_parent_ids,
    _materialize_epoch_messages,
    _merge_available_objects,
    _merge_evidence,
    _merge_inspected_images,
    _merge_parent_contexts,
    _new_epoch_state,
    _normalize_query_key,
    _should_compact_epoch,
    _sub_query_dedup_key,
    compact_thread_epoch,
)
from .llm_runtime import (
    _LLM_STAGE,
    _STATUS_EMITTER,
    _THINKING_MODE,
    _TOKEN_EMITTER,
    _USAGE_ACCUMULATOR,
    PlannerCaller,
    ReflectorCaller,
    _call_with_retry,
    _create_json_completion,
    _emit_status,
    _invoke_guarded_caller,
    _is_transient_llm_error,
    _parse_json_object,
    _record_openai_usage,
    _snapshot_usage,
    _split_prefix_payload,
    create_callers_from_config,
    create_default_callers_from_env,
    make_usage_accumulator,
    make_vlm_planner,
    make_vlm_reflector,
)
from .model_limits import (
    DEFAULT_CONTEXT_WINDOW_TOKENS,
    build_context_status,
    compute_compact_threshold,
    extract_context_limit_from_error,
    is_context_overflow_error,
    resolve_effective_context_window,
)
from .prompts import (
    _CHITCHAT_SYSTEM_PROMPT,
    _COMPACT_SYSTEM_PROMPT,
    _DEFAULT_CLARIFY_MESSAGE,
    _EMPTY_EVIDENCE_MESSAGE,
    _PAPER_QA_SYSTEM_PROMPT,
    _PLANNER_SYSTEM_PROMPT,
    _REFLECTOR_SYSTEM_PROMPT,
    _SHARED_SYSTEM_PROMPT,
    _VISUAL_DIRECT_SYSTEM_PROMPT,
    _build_shared_system_prompt,
)
from .spatial import build_citation_targets
from .state import AgentState, RunBudget, SelectionAnchor, ToolTrace
from .store import AgentStore
from .tools import PaperToolchain

_VALID_ROUTES = {"chitchat", "clarify", "paper_qa", "visual_direct"}
_logger = logging.getLogger(__name__)
_DEFAULT_VISUAL_QUESTION = "请结合图片内容进行详细解析。"
_GENERIC_TITLES_RE = re.compile(
    r"^(?:第\s*\d+\s*页选区|选区对话|新对话|未命名对话|图片提问|解释这段|解释一下|这是什么)$"
)


def _clean_planner_thread_title(raw: Any) -> str:
    """清洗 planner 顺手生成的会话短标题，过滤引号、尾部标点及无意义泛化词。"""
    if not isinstance(raw, str):
        return ""
    cleaned = re.sub(r"\s+", " ", raw).strip()
    cleaned = cleaned.strip("\"'“”‘’「」『』《》`")
    cleaned = cleaned.rstrip("。！？!?.,，;；:：").strip()
    if not cleaned or _GENERIC_TITLES_RE.match(cleaned):
        return ""
    return cleaned[:40]


class GraphState(AgentState, total=False):
    """在公开 AgentState 基础上扩展状态机内部流转字段的强类型状态字典。"""

    complexity: str
    need_visual_ids: list[str]
    need_parent_ids: list[str]
    pending_calculations: list[str]
    executed_queries: list[str]
    new_items_added: int
    calculations: list[CalculationRecord]
    available_objects: list[AvailableObject]
    clarify_message: str
    thread_title: str
    sent_images: list[SentImage]
    user_images: list[dict[str, Any]]
    region_crops: dict[str, Any]
    origin_anchors: list[dict[str, Any]]
    covered_visual_ids: list[str]
    force_reattach_visuals: bool
    allowed_citation_ids: list[str]
    normalized_context: AnswerContext
    epoch_state: dict[str, Any]
    epoch_citation_targets: dict[str, dict[str, Any]]
    context_window_tokens: int
    context_window_source: str
    compacted_this_turn: bool


@dataclass
class AgentDependencies:
    """状态机节点共享的显式依赖容器，替代闭包捕获以便独立单测与演进。

    属性：
        toolchain：绑定单篇论文的受控工具集实例 `PaperToolchain`。
        planner：意图路由、指代消解与复合问题拆解回调。
        reflector：证据充分性反思与补查决策回调。
        answerer：多模态/纯文本回答生成回调。
        store：可选持久化存储；提供时自动读取/落盘消息、运行记录与纪元状态。
    """

    toolchain: PaperToolchain
    planner: PlannerCaller
    reflector: ReflectorCaller
    answerer: AnswerCaller
    store: AgentStore | None = None
    _prefix_cache: dict[str, str] = field(default_factory=dict, repr=False)

    def get_paper_prefix(self, state: GraphState) -> str:
        """按 paper_id 惰性构造并缓存当前论文的确定性固定前缀。

        参数：
            state：当前 LangGraph 状态字典。
        """
        pid = str(state.get("paper_id") or getattr(self.toolchain.visual_index, "paper_id", ""))
        if pid not in self._prefix_cache:
            self._prefix_cache[pid] = _build_paper_static_prefix(self.toolchain.document, pid)
        return self._prefix_cache[pid]


def _extract_covered_visual_ids(origin_anchor: dict[str, Any] | None) -> list[str]:
    """从选区锚点 `matched_objects` 中提取去重后的同源视觉对象 ID（保留 `paper_id` 命名空间前缀）。"""
    if not isinstance(origin_anchor, dict):
        return []
    raw_ids = [
        str(obj.get("object_id") or "").strip()
        for obj in (origin_anchor.get("matched_objects") or [])
        if isinstance(obj, dict) and str(obj.get("object_id") or "").strip()
    ]
    return _clean_str_list(raw_ids)


def _has_crop_slot_path(region_crops: Any, key: str) -> bool:
    """判断 `region_crops` 的指定槽位（focus/context）是否包含非空路径字段。"""
    if not isinstance(region_crops, dict):
        return False
    slot = region_crops.get(key)
    return isinstance(slot, dict) and bool(
        str(slot.get("abs_path") or slot.get("path") or "").strip()
    )


def _get_existing_crop_slot(region_crops: Any, key: str) -> dict[str, Any] | None:
    """返回本地文件真实存在的 `region_crops` 槽位字典；缺失时返回 None。"""
    if not isinstance(region_crops, dict):
        return None
    slot = region_crops.get(key)
    if not isinstance(slot, dict):
        return None
    raw_path = str(slot.get("abs_path") or slot.get("path") or "").strip()
    if raw_path and Path(raw_path).is_file():
        return slot
    return None


def _has_region_crops(region_crops: Any) -> bool:
    """判断 `region_crops` 是否包含旧 `focus`/`context` 或多选区 `items[]`。"""
    if not isinstance(region_crops, dict):
        return False
    if region_crops.get("focus") or region_crops.get("context"):
        return True
    items = region_crops.get("items")
    return isinstance(items, list) and len(items) > 0


def _get_sorted_crop_items(region_crops: Any, *, existing_only: bool = False) -> list[dict[str, Any]]:
    """按 1-based `region_index` 升序提取多选区 `region_crops.items`。"""
    if not isinstance(region_crops, dict):
        return []
    raw_items = region_crops.get("items")
    if not isinstance(raw_items, list) or not raw_items:
        return []
    out: list[dict[str, Any]] = []
    for idx, entry in enumerate(raw_items, start=1):
        if not isinstance(entry, dict):
            continue
        raw_path = str(entry.get("abs_path") or entry.get("path") or "").strip()
        if existing_only and (not raw_path or not Path(raw_path).is_file()):
            continue
        if not existing_only and not raw_path:
            continue
        raw_ridx = entry.get("region_index")
        ridx = (
            raw_ridx
            if isinstance(raw_ridx, int) and not isinstance(raw_ridx, bool) and raw_ridx >= 1
            else idx
        )
        copy_item = dict(entry)
        copy_item["region_index"] = ridx
        out.append(copy_item)
    out.sort(key=lambda item: int(item["region_index"]))
    return out


def _extract_region_anchors(state: GraphState) -> list[dict[str, Any]]:
    """统一提取规范化后的选区锚点列表（每项带 1-based `region_index`）。"""
    raw_list = state.get("origin_anchors")
    if isinstance(raw_list, list) and raw_list:
        out: list[dict[str, Any]] = []
        for idx, item in enumerate(raw_list, start=1):
            if not isinstance(item, dict):
                continue
            copy_item = dict(item)
            raw_ridx = copy_item.get("region_index")
            copy_item["region_index"] = (
                raw_ridx
                if isinstance(raw_ridx, int) and not isinstance(raw_ridx, bool) and raw_ridx >= 1
                else idx
            )
            out.append(copy_item)
        if out:
            return out
    single = state.get("origin_anchor")
    if isinstance(single, dict) and single:
        copy_item = dict(single)
        raw_ridx = copy_item.get("region_index")
        copy_item["region_index"] = (
            raw_ridx
            if isinstance(raw_ridx, int) and not isinstance(raw_ridx, bool) and raw_ridx >= 1
            else 1
        )
        return [copy_item]
    return []


def _get_covered_region_indices(region_crops: Any, anchors: list[dict[str, Any]]) -> set[int]:
    """返回自带前端局部裁图的 1-based 选区编号集合。"""
    items = _get_sorted_crop_items(region_crops, existing_only=False)
    if items:
        return {int(item["region_index"]) for item in items}
    if isinstance(region_crops, dict) and (region_crops.get("focus") or region_crops.get("context")):
        return {int(anchors[0]["region_index"])} if anchors else {1}
    return set()


def _extract_covered_visual_ids_for_anchors(
    anchors: list[dict[str, Any]],
    covered_indices: set[int],
) -> list[str]:
    """仅从带 `crop_focus` 的选区锚点提取同源 `matched_objects` 视觉对象 ID（精确协同 A42）。"""
    if not anchors or not covered_indices:
        return []
    raw_ids: list[str] = []
    for anchor in anchors:
        ridx = int(anchor.get("region_index") or 1)
        if ridx not in covered_indices:
            continue
        raw_ids.extend(_extract_covered_visual_ids(anchor))
    return _clean_str_list(raw_ids)


def _select_best_object_id(anchor: dict[str, Any], exclude: set[str] | None = None) -> str | None:
    """从单个选区锚点的 `matched_objects` 中选取重叠度最高的 `object_id`。"""
    excluded = exclude or set()
    matched_objs = [
        obj
        for obj in (anchor.get("matched_objects") or [])
        if isinstance(obj, dict)
        and str(obj.get("object_id") or "").strip()
        and str(obj.get("object_id")).strip() not in excluded
    ]
    if not matched_objs:
        return None
    best_obj = max(
        matched_objs,
        key=lambda item: float(item.get("overlap_ratio") or 0.0),
    )
    return str(best_obj["object_id"]).strip()


def plan_and_route_node(state: GraphState, deps: AgentDependencies) -> dict[str, Any]:
    """节点 1：执行意图路由、选区/历史指代消解与复合问题拆解。

    参数：
        state：当前 LangGraph 状态字典。
        deps：显式注入的 Agent 依赖容器。
    """
    _emit_status("plan_and_route", "正在理解问题并规划检索路径…")
    question = (state.get("question") or "").strip()
    history = _compact_history(state.get("history") or [], max_messages=8)
    origin_anchors = _extract_region_anchors(state)
    origin_anchor = origin_anchors[0] if origin_anchors else state.get("origin_anchor")
    user_images = list(state.get("user_images") or [])
    region_crops = state.get("region_crops") or {}
    has_region_crops = _has_region_crops(region_crops)
    crop_items_existing = _get_sorted_crop_items(region_crops, existing_only=True)
    has_multi_crop_items = isinstance(region_crops, dict) and isinstance(region_crops.get("items"), list) and bool(region_crops.get("items"))
    covered_indices = _get_covered_region_indices(region_crops, origin_anchors) if has_region_crops else set()
    covered_visual_ids = (
        _extract_covered_visual_ids_for_anchors(origin_anchors, covered_indices)
        if has_region_crops
        else []
    )
    planner_payload: dict[str, Any] = {
        "paper_id": state.get("paper_id", ""),
        "question": question,
        "history": history,
        "origin_anchor": origin_anchor,
        "paper_static_prefix": deps.get_paper_prefix(state),
    }
    if len(origin_anchors) >= 2:
        planner_payload["origin_anchors"] = origin_anchors
    if user_images:
        # 仅在附带外部截图时透传 user_images，保证无图与纯选区裁图载荷严格正交。
        planner_payload["user_images"] = user_images
    if has_region_crops:
        planner_payload["has_region_crops"] = True
        planner_payload["covered_visual_ids"] = list(covered_visual_ids)
        if has_multi_crop_items:
            # 多选区仅给无划选文本（如架构图子块/公式图）的选区附带 512px 缩略图，最多 2 张，零路径泄漏。
            anchor_by_idx = {int(a.get("region_index") or i): a for i, a in enumerate(origin_anchors, start=1)}
            planner_focus_list: list[dict[str, Any]] = []
            for crop_item in crop_items_existing:
                ridx = int(crop_item["region_index"])
                matched_anchor = anchor_by_idx.get(ridx) or {}
                sel_text = str(matched_anchor.get("selected_text") or "").strip()
                if sel_text:
                    continue
                planner_focus_list.append(crop_item)
                if len(planner_focus_list) >= 2:
                    break
            if planner_focus_list:
                planner_payload["region_crop_focus_list"] = planner_focus_list
        else:
            # 仅当无划选文本（如无文本层架构图子模块/公式图/示意图）时才给 Planner 看 512px 局部缩略图；
            # 有文本层的选区 0 额外视觉 Token、KV Cache 零回归。
            selected_text = str((origin_anchor or {}).get("selected_text") or "").strip()
            focus_slot = _get_existing_crop_slot(region_crops, "focus") if not selected_text else None
            if focus_slot is not None:
                planner_payload["region_crop_focus"] = focus_slot
    t_stage = _LLM_STAGE.set("planner")
    try:
        decision = _invoke_guarded_caller(deps.planner, planner_payload) or {}
    finally:
        _LLM_STAGE.reset(t_stage)

    raw_route = str(decision.get("route") or "paper_qa").strip().lower()
    route = raw_route if raw_route in _VALID_ROUTES else "paper_qa"
    if not user_images and route == "visual_direct":
        route = "paper_qa"
    elif has_region_crops and not user_images and route == "visual_direct":
        # 独立 region_crops 代表当前论文选区裁图（非外部截图），严禁误走 visual_direct 丢失 [E*] 引用。
        route = "paper_qa"
    elif user_images and not has_region_crops and route == "clarify":
        # 用户已经粘贴截图，不再反问模糊指代，兜底直接看图作答。
        route = "visual_direct"
    elif (origin_anchor or has_region_crops) and route == "clarify":
        # 确定性防误判护栏：用户已明确框选 PDF/译文选区，禁止反问澄清，强制改走 paper_qa。
        route = "paper_qa"
    elif has_region_crops and route == "visual_direct":
        # 同时带选区裁图和额外截图时仍优先走 paper_qa 以保留论文检索与引用溯源。
        route = "paper_qa"
    raw_complexity = str(decision.get("complexity") or "complex").strip().lower()
    complexity = raw_complexity if raw_complexity in ("simple", "complex") else "complex"
    resolved_question = str(decision.get("resolved_question") or "").strip() or question
    sub_queries = _clean_sub_queries(decision.get("sub_queries"), max_items=2)
    need_visual_ids = _clean_str_list(decision.get("need_visual_ids"))
    need_parent_ids = _filter_parent_ids(decision.get("need_parent_ids"))
    calculations = _clean_str_list(decision.get("calculations"))
    clarify_message = "" if ((user_images or origin_anchor or has_region_crops) and route != "clarify") else str(decision.get("clarify_message") or "").strip()
    # 仅首轮对话（history 为空）采纳 planner 生成的语义短标题，后续追问不篡改既有标题。
    thread_title = _clean_planner_thread_title(decision.get("thread_title")) if not history else ""

    if route == "paper_qa":
        covered_set = set(covered_visual_ids)
        # 第 1 轮防抢跑硬过滤：先剔除带 crop_focus 选区的 covered_visual_ids，
        # 确保即便 Planner 仅输出同源图 ID、未输出 sub_queries，仍会自然兜底触发文本检索；不同源图表正常放行。
        if has_region_crops and covered_set:
            need_visual_ids = [oid for oid in need_visual_ids if oid not in covered_set]
        # 选区级互补补齐（A45 × A42）：
        # - 多选区模式下，为每个「无 crop_focus」的整图/整表选区确定性补齐重叠度最高的主对象（排除已被局部裁图覆盖的同源对象）；
        # - 单选区无 crop_focus 时保留原行为（仅在 Planner 漏填 need_visual_ids 时自动补齐）。
        if not user_images and origin_anchors:
            if len(origin_anchors) >= 2:
                existing_need = set(need_visual_ids)
                for anchor in origin_anchors:
                    ridx = int(anchor.get("region_index") or 1)
                    if ridx in covered_indices:
                        continue
                    anchor_obj_ids = set(_extract_covered_visual_ids(anchor))
                    if anchor_obj_ids and anchor_obj_ids.intersection(existing_need):
                        continue
                    best_oid = _select_best_object_id(anchor, exclude=covered_set | existing_need)
                    if best_oid:
                        need_visual_ids.append(best_oid)
                        existing_need.add(best_oid)
            elif not need_visual_ids and not has_region_crops:
                best_oid = _select_best_object_id(origin_anchors[0])
                if best_oid:
                    need_visual_ids = [best_oid]
        if not sub_queries and not need_visual_ids and not need_parent_ids and not calculations:
            sub_queries = [SubQuery(query=resolved_question)]
    else:
        sub_queries = []
        need_visual_ids = []
        need_parent_ids = []
        calculations = []

    result: dict[str, Any] = {
        "route": route,
        "complexity": complexity,
        "resolved_question": resolved_question,
        "sub_queries": sub_queries,
        "need_visual_ids": need_visual_ids,
        "need_parent_ids": need_parent_ids,
        "pending_calculations": calculations,
        "executed_queries": [],
        "covered_visual_ids": covered_visual_ids,
        "clarify_message": clarify_message,
        "thread_title": thread_title,
    }
    # 带图 paper_qa 强制收紧硬预算：最多 1 步、最多 2 次工具调用，杜绝多轮反思空转。
    if user_images and route == "paper_qa":
        current_budget = deps.toolchain.budget
        target_steps = min(current_budget.max_steps, 1)
        target_tools = min(current_budget.max_tool_calls, 2)
        if (
            target_steps != current_budget.max_steps
            or target_tools != current_budget.max_tool_calls
        ):
            updated_budget = replace(
                current_budget,
                max_steps=target_steps,
                max_tool_calls=target_tools,
            )
            deps.toolchain.budget = updated_budget
            result["budget"] = updated_budget.to_dict()
    # 纯 has_region_crops（无 user_images）预算上限收口：
    # - 单选区维持 A42 的 2 步 / 4 次工具调用；
    # - 多选区（>=2 处选区）放宽至 2 步 / 5 次工具调用，以容纳 2 次检索 + 互补整图核查。
    elif has_region_crops and route == "paper_qa":
        current_budget = deps.toolchain.budget
        max_tools_cap = 5 if len(origin_anchors) >= 2 else 4
        target_steps = min(current_budget.max_steps, 2)
        target_tools = min(current_budget.max_tool_calls, max_tools_cap)
        if (
            target_steps != current_budget.max_steps
            or target_tools != current_budget.max_tool_calls
        ):
            updated_budget = replace(
                current_budget,
                max_steps=target_steps,
                max_tool_calls=target_tools,
            )
            deps.toolchain.budget = updated_budget
            result["budget"] = updated_budget.to_dict()
    # 无图复杂问题按原策略抬高步数与工具额度；对应字段为 0 时保持原行为。
    elif complexity == "complex":
        current_budget = deps.toolchain.budget
        target_steps = max(current_budget.max_steps, current_budget.complex_steps)
        target_tools = max(current_budget.max_tool_calls, current_budget.complex_tool_calls)
        if (
            target_steps != current_budget.max_steps
            or target_tools != current_budget.max_tool_calls
        ):
            updated_budget = replace(
                current_budget,
                max_steps=target_steps,
                max_tool_calls=target_tools,
            )
            deps.toolchain.budget = updated_budget
            result["budget"] = updated_budget.to_dict()
    return result


def execute_tools_node(state: GraphState, deps: AgentDependencies) -> dict[str, Any]:
    """节点 2：按优先级受控执行按需读图、确定性计算、父块展开与去重检索。

    参数：
        state：当前 LangGraph 状态字典。
        deps：显式注入的 Agent 依赖容器。
    """
    _emit_status("execute_tools", "正在检索论文证据并按需核查图表…")
    toolchain = deps.toolchain
    evidence = list(state.get("evidence") or [])
    parent_contexts = list(state.get("parent_contexts") or [])
    available_objects = list(state.get("available_objects") or [])
    inspected_images = list(state.get("inspected_images") or [])
    calculations = list(state.get("calculations") or [])
    executed_queries = list(state.get("executed_queries") or [])
    seen_query_keys = {_normalize_query_key(q) for q in executed_queries}
    before_evidence = len(evidence)
    before_parents = len(parent_contexts)
    before_images = len(inspected_images)
    before_calculations = len(calculations)

    step_count = int(state.get("step_count") or 0)
    covered_visual_ids = _clean_str_list(state.get("covered_visual_ids"))
    covered_set = set(covered_visual_ids)
    region_crops = state.get("region_crops") or {}
    has_region_context = _has_crop_slot_path(region_crops, "context")

    # 零成本保留 [E1] 引用元数据：第 1 轮拦截同源图后，通过纯元数据解析合入 evidence（0 图预算、0 检索）。
    if step_count == 0 and covered_visual_ids:
        anchor_meta_items = toolchain.resolve_anchor_objects_metadata(covered_visual_ids)
        if anchor_meta_items:
            evidence = _merge_evidence(evidence, anchor_meta_items)

    # 优先执行高价值动作（按需看图、确定性复算、父块展开），防止冗余搜索抢光工具额度。
    # 纵深防重图闸门：
    # - 第 1 轮（step_count == 0）硬拦截 covered_visual_ids；
    # - 第 2 轮起仅当前端已附带 context 整图参考时继续拦截同源整图，否则放行 Reflector 主动请求的同源整图。
    inspected_object_ids = {rec.object_id for rec in inspected_images if rec.object_id}
    block_covered_visuals = bool(covered_set) and (step_count == 0 or has_region_context)
    visual_ids = [
        object_id
        for object_id in _clean_str_list(state.get("need_visual_ids"))
        if object_id not in inspected_object_ids
        and not (block_covered_visuals and object_id in covered_set)
    ]
    if visual_ids and toolchain.remaining_tool_calls > 0:
        vis_res = toolchain.inspect_visual(visual_ids)
        if vis_res.ok:
            inspected_images = _merge_inspected_images(inspected_images, vis_res.inspected)

    for expr in _clean_str_list(state.get("pending_calculations")):
        if toolchain.remaining_tool_calls <= 0:
            break
        calculations.append(toolchain.safe_calculate(expr))

    read_parent_ids = {parent.parent_id for parent in parent_contexts}
    parent_ids = [
        parent_id
        for parent_id in _filter_parent_ids(state.get("need_parent_ids"))
        if parent_id not in read_parent_ids
    ]
    if parent_ids and toolchain.remaining_tool_calls > 0:
        parent_res = toolchain.read_parent_context(parent_ids)
        if parent_res.ok:
            incoming_parents = [replace(p, related_objects=[]) for p in parent_res.parents]
            parent_contexts = _merge_parent_contexts(parent_contexts, incoming_parents)

    # 每步最多执行 2 条不重复查询，避免同义/重复检索空耗预算。
    searches_this_step = 0
    for item in _clean_sub_queries(state.get("sub_queries"), max_items=2):
        if toolchain.remaining_tool_calls <= 0 or searches_this_step >= 2:
            break
        qkey = _sub_query_dedup_key(item)
        if qkey in seen_query_keys:
            continue
        seen_query_keys.add(qkey)
        executed_queries.append(qkey)
        searches_this_step += 1
        res = toolchain.search_paper(item.query, bm25_query=item.bm25_query or None)
        if res.ok:
            evidence = _merge_evidence(evidence, res.context.evidence)
            parent_contexts = _merge_parent_contexts(parent_contexts, res.context.parent_contexts)
            available_objects = _merge_available_objects(available_objects, res.available_objects)

    new_items_added = max(
        0,
        (len(evidence) - before_evidence)
        + (len(parent_contexts) - before_parents)
        + (len(inspected_images) - before_images)
        + (len(calculations) - before_calculations),
    )

    return {
        "evidence": evidence,
        "parent_contexts": parent_contexts,
        "available_objects": available_objects,
        "inspected_images": inspected_images,
        "calculations": calculations,
        "executed_queries": executed_queries,
        "tool_traces": list(toolchain.traces),
        "step_count": int(state.get("step_count") or 0) + 1,
        "new_items_added": new_items_added,
        "sub_queries": [],
        "need_visual_ids": [],
        "need_parent_ids": [],
        "pending_calculations": [],
    }


def reflect_and_decide_node(state: GraphState, deps: AgentDependencies) -> dict[str, Any]:
    """节点 3：先执行硬预算熔断，再由反思器判断证据充分性或规划补查动作。

    参数：
        state：当前 LangGraph 状态字典。
        deps：显式注入的 Agent 依赖容器。
    """
    _emit_status("reflect_and_decide", "正在评估证据充分性…")
    toolchain = deps.toolchain
    budget = RunBudget.from_dict(state.get("budget") or toolchain.budget.to_dict())
    step_count = int(state.get("step_count") or 0)

    # 硬预算护栏优先：步数或工具调用额度耗尽时强制收口，绝不死循环。
    if step_count >= budget.max_steps or toolchain.remaining_tool_calls <= 0:
        return {
            "stop_reason": "budget_reached",
            "sub_queries": [],
            "need_visual_ids": [],
            "need_parent_ids": [],
            "pending_calculations": [],
        }

    # 上一轮没有带来任何新证据/父块/裁图/计算时直接收口，避免反思器重复请求空耗预算。
    new_items_added = int(state.get("new_items_added") or 0)
    has_any_context = bool(
        (state.get("evidence") or [])
        or (state.get("parent_contexts") or [])
        or (state.get("inspected_images") or [])
        or (state.get("calculations") or [])
    )
    if new_items_added == 0 and has_any_context:
        _emit_status("reflect_and_decide", "本轮无新增证据，直接生成回答…")
        return {
            "stop_reason": "no_new_evidence",
            "sub_queries": [],
            "need_visual_ids": [],
            "need_parent_ids": [],
            "pending_calculations": [],
        }

    # 简单概念/图示快问且首轮已取到有效证据时，跳过二次反思 LLM 往返，直接生成回答。
    evidence_list = state.get("evidence") or []
    inspected_list = state.get("inspected_images") or []
    calc_list = state.get("calculations") or []
    has_ok_calc = any(item.ok and item.result is not None for item in calc_list)
    if (
        state.get("complexity", "complex") == "simple"
        and step_count == 1
        and (bool(evidence_list) or bool(inspected_list) or has_ok_calc)
        and not (state.get("pending_calculations") or [])
    ):
        _emit_status("reflect_and_decide", "证据已充分，直接生成回答…")
        return {
            "stop_reason": "sufficient",
            "sub_queries": [],
            "need_visual_ids": [],
            "need_parent_ids": [],
            "pending_calculations": [],
        }

    evidence_summary = [
        {
            "child_id": item.child_id,
            "kind": item.kind,
            "pdf_pages": item.pages,
            "section": item.section or "",
            "text_preview": (item.text or item.caption_text or "")[:400],
        }
        for item in evidence_list
    ]
    parent_summary = [
        {
            "parent_id": p.parent_id,
            "pdf_pages": p.pdf_pages,
            "text_preview": (p.text or "")[:400],
            "related_object_ids": [obj.object_id or obj.child_id for obj in p.related_objects],
        }
        for p in (state.get("parent_contexts") or [])
    ]
    inspected_ids = [rec.object_id for rec in inspected_list if rec.object_id]
    inspected_set = set(inspected_ids)
    uninspected_visual_objects = [
        obj.to_dict()
        for obj in (state.get("available_objects") or [])
        if obj.object_id not in inspected_set
    ]

    region_crops = state.get("region_crops") or {}
    has_region_crops = _has_region_crops(region_crops)
    has_region_context = _has_crop_slot_path(region_crops, "context")
    crop_items_existing = _get_sorted_crop_items(region_crops, existing_only=True)
    has_multi_crop_items = isinstance(region_crops, dict) and isinstance(region_crops.get("items"), list) and bool(region_crops.get("items"))
    origin_anchors = _extract_region_anchors(state)
    covered_visual_ids = _clean_str_list(state.get("covered_visual_ids"))
    has_user_images = bool(state.get("user_images"))
    reflector_payload: dict[str, Any] = {
        "question": state.get("question", ""),
        "resolved_question": state.get("resolved_question", ""),
        "origin_anchor": state.get("origin_anchor"),
        "step_count": step_count,
        "budget": budget.to_dict(),
        "remaining_tool_calls": toolchain.remaining_tool_calls,
        "remaining_images": toolchain.remaining_images,
        "executed_queries": list(state.get("executed_queries") or []),
        "evidence": evidence_summary,
        "parent_contexts": parent_summary,
        "uninspected_visual_objects": uninspected_visual_objects,
        "inspected_image_ids": inspected_ids,
        "already_read_parent_ids": [
            parent.parent_id for parent in (state.get("parent_contexts") or [])
        ],
        "new_items_added": new_items_added,
        "calculations": [item.to_dict() for item in calc_list],
        "has_region_crops": has_region_crops,
        "has_region_context": has_region_context,
        "covered_visual_ids": covered_visual_ids,
        "has_user_images": has_user_images,
        "paper_static_prefix": deps.get_paper_prefix(state),
    }
    if len(origin_anchors) >= 2:
        reflector_payload["origin_anchors"] = origin_anchors
    if has_region_crops:
        if has_multi_crop_items:
            if crop_items_existing:
                reflector_payload["region_crop_focus_list"] = crop_items_existing[:2]
        else:
            focus_slot = _get_existing_crop_slot(region_crops, "focus")
            if focus_slot is not None:
                reflector_payload["region_crop_focus"] = focus_slot

    t_stage = _LLM_STAGE.set("reflector")
    try:
        decision = _invoke_guarded_caller(deps.reflector, reflector_payload) or {}
    finally:
        _LLM_STAGE.reset(t_stage)

    if decision.get("sufficient", True):
        return {
            "stop_reason": "sufficient",
            "sub_queries": [],
            "need_visual_ids": [],
            "need_parent_ids": [],
            "pending_calculations": [],
        }

    seen_query_keys = set(state.get("executed_queries") or [])
    next_queries = [
        item
        for item in _clean_sub_queries(decision.get("sub_queries"), max_items=2)
        if _sub_query_dedup_key(item) not in seen_query_keys
    ]
    next_visuals = _clean_str_list(decision.get("need_visual_ids"))
    # 前端已附带 context 整图参考时，代码层兜底剔除同源 covered_visual_ids，避免第 2 轮重复拉整图。
    if has_region_context and covered_visual_ids:
        covered_set = set(covered_visual_ids)
        next_visuals = [oid for oid in next_visuals if oid not in covered_set]
    next_parents = _filter_parent_ids(decision.get("need_parent_ids"))
    next_calcs = _clean_str_list(decision.get("calculations"))

    if not next_queries and not next_visuals and not next_parents and not next_calcs:
        return {
            "stop_reason": "no_further_actions",
            "sub_queries": [],
            "need_visual_ids": [],
            "need_parent_ids": [],
            "pending_calculations": [],
        }

    return {
        "stop_reason": "",
        "sub_queries": next_queries,
        "need_visual_ids": next_visuals,
        "need_parent_ids": next_parents,
        "pending_calculations": next_calcs,
    }


def _invoke_answerer_with_stream(
    answerer: AnswerCaller,
    messages: list[dict[str, Any]],
    *,
    stage: str,
    thinking: bool,
) -> str:
    """在统一阶段标记、思考模式与流式兜底边界内调用回答器。

    参数：
        answerer：回答生成回调。
        messages：OpenAI 兼容多模态/纯文本消息列表。
        stage：统计阶段标识（`chitchat` 或 `answerer`）。
        thinking：是否开启深度思考模式。
    """
    token_cb = _TOKEN_EMITTER.get()
    emitted = {"any": False}
    t_stage = _LLM_STAGE.set(stage)
    t_think = _THINKING_MODE.set(thinking)
    try:
        if token_cb is not None:
            def _track(piece: str) -> None:
                emitted["any"] = True
                token_cb(piece)

            t_tok = _TOKEN_EMITTER.set(_track)
            try:
                answer_text = _invoke_guarded_caller(answerer, messages).strip()
            finally:
                _TOKEN_EMITTER.reset(t_tok)
            if not emitted["any"] and answer_text:
                token_cb(answer_text)
            return answer_text
        return _invoke_guarded_caller(answerer, messages).strip()
    finally:
        _THINKING_MODE.reset(t_think)
        _LLM_STAGE.reset(t_stage)


def synthesize_answer_node(state: GraphState, deps: AgentDependencies) -> dict[str, Any]:
    """节点 4：按路由执行闲聊直出、澄清直出或论文多模态融合生成。

    参数：
        state：当前 LangGraph 状态字典。
        deps：显式注入的 Agent 依赖容器。
    """
    _emit_status("synthesize_answer", "正在生成回答…")
    route = state.get("route", "paper_qa")
    question = (state.get("question") or "").strip()
    user_images_input = list(state.get("user_images") or [])
    region_crops_input = dict(state.get("region_crops") or {})
    has_region_crops = _has_region_crops(region_crops_input)
    token_cb = _TOKEN_EMITTER.get()

    if route == "clarify":
        clarify_text = (state.get("clarify_message") or "").strip() or _DEFAULT_CLARIFY_MESSAGE
        if token_cb is not None:
            token_cb(clarify_text)
        return {
            "answer": clarify_text,
            "sent_images": [],
            "allowed_citation_ids": [],
            "normalized_context": AnswerContext(),
            "stop_reason": "clarify",
        }

    if route == "chitchat":
        messages: list[dict[str, Any]] = [{"role": "system", "content": _CHITCHAT_SYSTEM_PROMPT}]
        for item in _compact_history(state.get("history") or [], max_messages=6):
            messages.append({"role": item["role"], "content": item["content"]})
        messages.append({"role": "user", "content": question})
        answer_text = _invoke_answerer_with_stream(
            deps.answerer, messages, stage="chitchat", thinking=False
        )
        return {
            "answer": answer_text,
            "sent_images": [],
            "allowed_citation_ids": [],
            "normalized_context": AnswerContext(),
            "stop_reason": "chitchat",
        }

    if route == "visual_direct":
        paper_prefix = deps.get_paper_prefix(state)
        thread_id = state.get("thread_id") or ""
        epoch_state = _new_epoch_state(1)
        if deps.store is not None and thread_id:
            try:
                loaded_epoch = deps.store.get_thread_epoch(thread_id)
                if loaded_epoch is not None:
                    epoch_state = loaded_epoch
            except KeyError:
                pass

        effective_window, effective_source = resolve_effective_context_window(
            explicit_tokens=state.get("context_window_tokens"),
            explicit_source=state.get("context_window_source"),
        )
        detected_from_epoch = epoch_state.get("detected_context_window")
        if isinstance(detected_from_epoch, int) and detected_from_epoch > 0:
            effective_window = detected_from_epoch
            effective_source = "error"
        compact_threshold = compute_compact_threshold(effective_window)
        compacted_this_turn = False

        attached_imgs: list[dict[str, str]] = []
        for idx, img in enumerate(user_images_input, start=1):
            raw_path = str(img.get("abs_path") or img.get("path") or "").strip() if isinstance(img, dict) else ""
            if raw_path and Path(raw_path).is_file():
                attached_imgs.append({"label": f"[用户上传图片 {idx}]", "path": raw_path})

        if _should_compact_epoch(
            epoch_state,
            incoming_new_images=len(attached_imgs),
            max_prompt_tokens=compact_threshold,
        ):
            _emit_status("synthesize_answer", "正在压缩前序上下文并开启新纪元…")
            epoch_state = compact_thread_epoch(
                epoch_state,
                answerer=deps.answerer,
                paper_static_prefix=paper_prefix,
            )
            compacted_this_turn = True

        def _build_visual_direct_messages(active_epoch: dict[str, Any]) -> list[dict[str, Any]]:
            msgs: list[dict[str, Any]] = [{"role": "system", "content": _VISUAL_DIRECT_SYSTEM_PROMPT}]
            summary = str(active_epoch.get("summary") or "").strip()
            if summary:
                msgs.append({"role": "user", "content": f"=== 前序工作记忆摘要 ===\n{summary}"})
                msgs.append({"role": "assistant", "content": "已了解前序讨论要点，请继续提问。"})
            else:
                for item in _compact_history(state.get("history") or [], max_messages=6):
                    msgs.append({"role": item["role"], "content": item["content"]})
            user_content: list[dict[str, Any]] = [
                {"type": "text", "text": question or _DEFAULT_VISUAL_QUESTION}
            ]
            for item in attached_imgs:
                user_content.append({"type": "text", "text": item["label"]})
                user_content.append(
                    {"type": "image_url", "image_url": {"url": _encode_image_data_url(Path(item["path"]))}}
                )
            msgs.append({"role": "user", "content": user_content})
            return msgs

        try:
            answer_text = _invoke_answerer_with_stream(
                deps.answerer,
                _build_visual_direct_messages(epoch_state),
                stage="answerer",
                thinking=False,
            )
        except Exception as exc:
            if not is_context_overflow_error(exc) or compacted_this_turn:
                raise
            # 与 paper_qa 一致的运行期自愈保险丝：提取真实窗口上限，压缩并重试一次。
            extracted_limit = extract_context_limit_from_error(exc)
            if extracted_limit is not None:
                effective_window = extracted_limit
                effective_source = "error"
                detected_from_epoch = extracted_limit
            _emit_status("synthesize_answer", "检测到模型上下文超限，正在自动压缩并重试…")
            epoch_state = compact_thread_epoch(
                epoch_state,
                answerer=deps.answerer,
                paper_static_prefix=paper_prefix,
            )
            if detected_from_epoch:
                epoch_state["detected_context_window"] = detected_from_epoch
            compacted_this_turn = True
            answer_text = _invoke_answerer_with_stream(
                deps.answerer,
                _build_visual_direct_messages(epoch_state),
                stage="answerer",
                thinking=False,
            )

        next_epoch_messages = list(epoch_state.get("messages") or [])
        next_epoch_messages.append(
            {
                "role": "user",
                "text": f"用户问题：{question or _DEFAULT_VISUAL_QUESTION}",
                "images": attached_imgs,
            }
        )
        next_epoch_messages.append({"role": "assistant", "text": answer_text, "images": []})
        next_epoch_state = {
            "epoch_index": int(epoch_state.get("epoch_index") or 1),
            "turns": int(epoch_state.get("turns") or 0) + 1,
            "image_count": int(epoch_state.get("image_count") or 0) + len(attached_imgs),
            "last_prompt_tokens": int(epoch_state.get("last_prompt_tokens") or 0),
            "next_e_index": int(epoch_state.get("next_e_index") or 1),
            "next_r_index": int(epoch_state.get("next_r_index") or 1),
            "summary": str(epoch_state.get("summary") or ""),
            "seen_evidence": dict(epoch_state.get("seen_evidence") or {}),
            "seen_related": dict(epoch_state.get("seen_related") or {}),
            "seen_image_ids": list(epoch_state.get("seen_image_ids") or []),
            "image_last_seen": dict(epoch_state.get("image_last_seen") or {}),
            "citation_targets": dict(epoch_state.get("citation_targets") or {}),
            "messages": next_epoch_messages,
        }
        if detected_from_epoch:
            next_epoch_state["detected_context_window"] = detected_from_epoch
        return {
            "answer": answer_text,
            "sent_images": [],
            "allowed_citation_ids": [],
            "normalized_context": AnswerContext(),
            "epoch_state": next_epoch_state,
            "compacted_this_turn": compacted_this_turn,
            "context_window_tokens": effective_window,
            "context_window_source": effective_source,
            "stop_reason": "visual_direct",
        }

    evidence = list(state.get("evidence") or [])
    parent_contexts = list(state.get("parent_contexts") or [])
    inspected_images = list(state.get("inspected_images") or [])
    calculations = list(state.get("calculations") or [])
    has_ok_calc = any(item.ok and item.result is not None for item in calculations)

    if (
        not evidence
        and not parent_contexts
        and not inspected_images
        and not has_ok_calc
        and not user_images_input
        and not has_region_crops
    ):
        if token_cb is not None:
            token_cb(_EMPTY_EVIDENCE_MESSAGE)
        return {
            "answer": _EMPTY_EVIDENCE_MESSAGE,
            "sent_images": [],
            "allowed_citation_ids": [],
            "normalized_context": AnswerContext(),
            "stop_reason": state.get("stop_reason") or "no_evidence",
        }

    paper_prefix = deps.get_paper_prefix(state)
    thread_id = state.get("thread_id") or ""
    epoch_state = _new_epoch_state(1)
    if deps.store is not None and thread_id:
        try:
            loaded_epoch = deps.store.get_thread_epoch(thread_id)
            if loaded_epoch is not None:
                epoch_state = loaded_epoch
        except KeyError:
            pass

    prior_seen_img_ids = set(epoch_state.get("seen_image_ids") or [])
    image_last_seen = dict(epoch_state.get("image_last_seen") or {})
    cur_turns = int(epoch_state.get("turns") or 0)
    cur_img_count = int(epoch_state.get("image_count") or 0)

    anchors_for_reattach = _extract_region_anchors(state)
    covered_indices_for_reattach = (
        _get_covered_region_indices(region_crops_input, anchors_for_reattach)
        if has_region_crops
        else set()
    )
    force_image_ids: set[str] = set()
    if state.get("force_reattach_visuals") and not user_images_input:
        for anchor_item in anchors_for_reattach:
            ridx = int(anchor_item.get("region_index") or 1)
            if ridx in covered_indices_for_reattach:
                continue
            for obj in (anchor_item.get("matched_objects") or []):
                if not isinstance(obj, dict) or not obj.get("object_id"):
                    continue
                oid = str(obj["object_id"])
                last_meta = image_last_seen.get(oid)
                # 跨轮近邻窗口去重：仅在近 2 轮内刚发过且中间未穿插任何新图时跳过重贴 Base64，
                # 改由 reused_citation_ids 引导模型复用前序视觉上下文；否则仍允许重贴以防长上下文衰减。
                is_recent_and_uninterrupted = (
                    isinstance(last_meta, dict)
                    and oid in prior_seen_img_ids
                    and (cur_turns - int(last_meta.get("turn", -999))) <= 2
                    and (cur_img_count - int(last_meta.get("image_seq", -999))) == 0
                )
                if not is_recent_and_uninterrupted:
                    force_image_ids.add(oid)

    crop_items_sorted = _get_sorted_crop_items(region_crops_input, existing_only=False)
    if crop_items_sorted:
        region_crop_count = len(crop_items_sorted) + (
            1 if isinstance(region_crops_input.get("context"), dict) else 0
        )
    else:
        region_crop_count = sum(
            1 for key in ("focus", "context") if isinstance(region_crops_input.get(key), dict)
        )
    incoming_new_images = (
        sum(
            1
            for rec in inspected_images
            if rec.object_id
            and (rec.object_id not in prior_seen_img_ids or rec.object_id in force_image_ids)
            and rec.image_path
        )
        + len(user_images_input)
        + region_crop_count
    )
    effective_window, effective_source = resolve_effective_context_window(
        explicit_tokens=state.get("context_window_tokens"),
        explicit_source=state.get("context_window_source"),
    )
    detected_from_epoch = epoch_state.get("detected_context_window")
    if isinstance(detected_from_epoch, int) and detected_from_epoch > 0:
        effective_window = detected_from_epoch
        effective_source = "error"
    compact_threshold = compute_compact_threshold(effective_window)
    compacted_this_turn = False

    if _should_compact_epoch(
        epoch_state,
        incoming_new_images=incoming_new_images,
        max_prompt_tokens=compact_threshold,
    ):
        _emit_status("synthesize_answer", "正在压缩前序上下文并开启新纪元…")
        epoch_state = compact_thread_epoch(
            epoch_state,
            answerer=deps.answerer,
            paper_static_prefix=paper_prefix,
        )
        compacted_this_turn = True

    def _assemble_and_call(active_epoch: dict[str, Any]) -> tuple[str, AnswerContext, dict[str, Any], list[SentImage], list[dict[str, Any]]]:
        delta_ctx, reused, meta = _build_incremental_context(
            evidence,
            parent_contexts,
            inspected_images,
            active_epoch,
            force_image_ids=force_image_ids or None,
        )
        prior_msgs = list(active_epoch.get("messages") or [])
        built_messages, _, raw_imgs = _build_paper_qa_messages(
            question=question,
            resolved_question=state.get("resolved_question") or question,
            history=state.get("history") or [],
            origin_anchor=state.get("origin_anchor"),
            origin_anchors=anchors_for_reattach if len(anchors_for_reattach) >= 2 else None,
            normalized_context=delta_ctx,
            calculations=calculations,
            paper_static_prefix=paper_prefix,
            complexity=state.get("complexity", "complex"),
            reused_citation_ids=reused,
            include_history=not bool(prior_msgs),
            prior_epoch_messages=prior_msgs,
            user_images=user_images_input or None,
            region_crops=region_crops_input or None,
        )
        want_thinking = state.get("complexity", "complex") == "complex"
        reply = _invoke_answerer_with_stream(
            deps.answerer, built_messages, stage="answerer", thinking=want_thinking
        )
        return reply, delta_ctx, meta, raw_imgs, built_messages

    try:
        answer_text, delta_context, updated_meta, raw_sent_images, messages = _assemble_and_call(epoch_state)
    except Exception as exc:
        if not is_context_overflow_error(exc) or compacted_this_turn:
            raise
        # 运行期自愈保险丝：捕获上游 context_length_exceeded，解析真实上限并压缩重试一次。
        extracted_limit = extract_context_limit_from_error(exc)
        if extracted_limit is not None:
            effective_window = extracted_limit
            effective_source = "error"
            detected_from_epoch = extracted_limit
        _emit_status("synthesize_answer", "检测到模型上下文超限，正在自动压缩并重试…")
        epoch_state = compact_thread_epoch(
            epoch_state,
            answerer=deps.answerer,
            paper_static_prefix=paper_prefix,
        )
        if detected_from_epoch:
            epoch_state["detected_context_window"] = detected_from_epoch
        compacted_this_turn = True
        answer_text, delta_context, updated_meta, raw_sent_images, messages = _assemble_and_call(epoch_state)

    prior_epoch_messages = list(epoch_state.get("messages") or [])
    allowed_ids = list(updated_meta["allowed_ids"])

    user_text = str(messages[-1]["content"][0]["text"])
    user_images = [
        {"label": img.label, "path": img.path} for img in raw_sent_images if img.path
    ]
    crop_items_existing = _get_sorted_crop_items(region_crops_input, existing_only=True)
    if crop_items_existing:
        for item in crop_items_existing:
            raw_path = str(item.get("abs_path") or item.get("path") or "").strip()
            ridx = int(item["region_index"])
            if raw_path and Path(raw_path).is_file():
                user_images.append(
                    {
                        "label": f"[当前论文选区 #{ridx} 高清局部裁图（Focus）]",
                        "path": raw_path,
                    }
                )
        context_slot = region_crops_input.get("context")
        if isinstance(context_slot, dict):
            raw_path = str(context_slot.get("abs_path") or context_slot.get("path") or "").strip()
            if raw_path and Path(raw_path).is_file():
                user_images.append(
                    {
                        "label": "[当前论文选区在整图中的位置参考（Context）]",
                        "path": raw_path,
                    }
                )
    else:
        for key, label in (
            ("focus", "[当前论文选区高清局部裁图（Focus）]"),
            ("context", "[当前论文选区在整图中的位置参考（Context）]"),
        ):
            slot = region_crops_input.get(key)
            if not isinstance(slot, dict):
                continue
            raw_path = str(slot.get("abs_path") or slot.get("path") or "").strip()
            if raw_path and Path(raw_path).is_file():
                user_images.append({"label": label, "path": raw_path})
    for idx, img in enumerate(user_images_input, start=1):
        raw_path = str(img.get("abs_path") or img.get("path") or "").strip() if isinstance(img, dict) else ""
        if raw_path and Path(raw_path).is_file():
            user_images.append({"label": f"[用户上传图片 {idx}]", "path": raw_path})
    # 核心不变量：covered_visual_ids（局部裁图）绝不写入 seen_image_ids；
    # seen_image_ids 仅记录本纪元已发送过的完整 MinerU 官方原图，防止第 1 轮局部裁图导致第 2 轮整图漏发。
    next_seen_images = sorted(
        set(updated_meta["seen_image_ids"])
        | {img.object_id for img in raw_sent_images if img.object_id}
    )
    next_turns = int(epoch_state.get("turns") or 0) + 1
    next_image_count = int(epoch_state.get("image_count") or 0) + len(user_images)
    next_image_last_seen: dict[str, dict[str, int]] = {
        str(k): {
            "turn": int(v.get("turn", 0)),
            "image_seq": int(v.get("image_seq", 0)),
        }
        for k, v in (epoch_state.get("image_last_seen") or {}).items()
        if isinstance(v, dict)
    }
    for img in raw_sent_images:
        if img.object_id:
            next_image_last_seen[img.object_id] = {
                "turn": next_turns,
                "image_seq": next_image_count,
            }
    next_epoch_messages = list(prior_epoch_messages)
    next_epoch_messages.append({"role": "user", "text": user_text, "images": user_images})
    next_epoch_messages.append({"role": "assistant", "text": answer_text, "images": []})
    next_epoch_state = {
        "epoch_index": int(epoch_state.get("epoch_index") or 1),
        "turns": next_turns,
        "image_count": next_image_count,
        "last_prompt_tokens": int(epoch_state.get("last_prompt_tokens") or 0),
        "next_e_index": updated_meta["next_e_index"],
        "next_r_index": updated_meta["next_r_index"],
        "summary": str(epoch_state.get("summary") or ""),
        "seen_evidence": updated_meta["seen_evidence"],
        "seen_related": updated_meta["seen_related"],
        "seen_image_ids": next_seen_images,
        "image_last_seen": next_image_last_seen,
        "citation_targets": updated_meta["citation_targets"],
        "messages": next_epoch_messages,
    }
    if detected_from_epoch:
        next_epoch_state["detected_context_window"] = detected_from_epoch
    return {
        "answer": answer_text,
        "sent_images": list(raw_sent_images),
        "allowed_citation_ids": allowed_ids,
        "normalized_context": delta_context,
        "epoch_state": next_epoch_state,
        "epoch_citation_targets": updated_meta["citation_targets"],
        "compacted_this_turn": compacted_this_turn,
        "context_window_tokens": effective_window,
        "context_window_source": effective_source,
        "stop_reason": state.get("stop_reason") or "sufficient",
    }


def verify_and_persist_node(state: GraphState, deps: AgentDependencies) -> dict[str, Any]:
    """节点 5：对论文问答结果执行引用硬校验、生成 0–1000 回指坐标并写入存储。

    参数：
        state：当前 LangGraph 状态字典。
        deps：显式注入的 Agent 依赖容器。
    """
    route = state.get("route", "paper_qa")
    answer = state.get("answer") or ""
    sent_images: list[SentImage] = list(state.get("sent_images") or [])
    tool_traces: list[ToolTrace] = list(state.get("tool_traces") or deps.toolchain.traces)

    if route == "paper_qa":
        allowed_ids = list(state.get("allowed_citation_ids") or [])
        source_texts = _collect_grounding_source_texts(state)
        calc_outputs = _collect_calc_outputs(state, tool_traces)
        citations = verify_citations(
            answer,
            allowed_ids,
            source_texts=source_texts,
            calc_outputs=calc_outputs,
        )
        has_visual_inputs = (
            bool(sent_images)
            or _has_region_crops(state.get("region_crops"))
            or bool(state.get("user_images"))
        )
        if citations.ungrounded_numbers and not has_visual_inputs:
            _logger.warning(
                "answer_ungrounded_numbers paper_id=%s thread_id=%s run_id=%s numbers=%s",
                state.get("paper_id") or "",
                state.get("thread_id") or "",
                state.get("run_id") or "",
                citations.ungrounded_numbers,
            )
        epoch_targets = state.get("epoch_citation_targets") or {}
        if epoch_targets:
            citation_targets = {
                cid: epoch_targets[cid] for cid in citations.valid if cid in epoch_targets
            }
        else:
            normalized_context = state.get("normalized_context") or AnswerContext()
            citation_targets = build_citation_targets(
                normalized_context, citation_ids=citations.valid
            )
    else:
        citations = CitationCheck()
        citation_targets = {}

    thread_id = state.get("thread_id") or ""
    run_id = state.get("run_id") or ""
    planner_title = _clean_planner_thread_title(state.get("thread_title"))
    usage_snapshot = _snapshot_usage()
    if deps.store is not None and thread_id and run_id:
        if planner_title and not (state.get("history") or []):
            try:
                deps.store.rename_thread(thread_id, planner_title)
            except (KeyError, ValueError):
                pass
        deps.store.append_message(
            thread_id,
            "assistant",
            answer,
            run_id=run_id,
            citation_targets=citation_targets,
        )
        deps.store.finish_run(
            run_id,
            status="completed",
            resolved_question=state.get("resolved_question") or state.get("question", ""),
            # 落盘边界统一转为纯字典，存储层只处理 JSON 可序列化数据。
            trace=[item.to_dict() for item in tool_traces],
            sent_images=[img.to_dict(include_label=False) for img in sent_images],
            usage=usage_snapshot,
        )
        if route in ("paper_qa", "visual_direct") and state.get("epoch_state"):
            ep = dict(state["epoch_state"])
            ans_prompt = int(usage_snapshot.get("answer_prompt_tokens") or 0)
            if ans_prompt > 0:
                ep["last_prompt_tokens"] = ans_prompt
            deps.store.save_thread_epoch(thread_id, ep)

    return {
        "citations": citations,
        "citation_targets": citation_targets,
        "tool_traces": tool_traces,
    }


def _collect_grounding_source_texts(state: GraphState) -> list[str]:
    """收集本轮回答数字回源核对所用的证据正文、题注、父块、选区与历史摘要。"""
    texts: list[str] = []
    for item in state.get("evidence") or []:
        for val in (item.text, item.caption_text, item.html, item.latex):
            if val:
                texts.append(str(val))
        for fn in item.footnotes or []:
            if fn:
                texts.append(str(fn))
    for parent in state.get("parent_contexts") or []:
        if parent.text:
            texts.append(str(parent.text))
        for obj in parent.related_objects or []:
            for val in (obj.text, obj.caption_text, obj.html, obj.latex):
                if val:
                    texts.append(str(val))
    for anchor in _extract_region_anchors(state):
        sel_text = anchor.get("selected_text")
        if sel_text:
            texts.append(str(sel_text))
    epoch_state = state.get("epoch_state")
    if isinstance(epoch_state, dict):
        summary = epoch_state.get("summary")
        if summary:
            texts.append(str(summary))
    return texts


def _collect_calc_outputs(state: GraphState, tool_traces: list[ToolTrace]) -> list[str]:
    """提取本轮确定性计算器产生的合法数值输出文本。"""
    outputs: list[str] = []
    for rec in state.get("calculations") or []:
        if rec.ok and rec.result is not None:
            outputs.append(f"{rec.result:g}")
            outputs.append(f"{round(rec.result, 6):g}")
    for trace in tool_traces:
        if trace.ok and "calculate" in str(trace.tool_name or "").lower() and trace.summary:
            outputs.append(str(trace.summary))
    return outputs


def _route_after_plan(state: GraphState) -> str:
    """规划节点后的条件边路由：paper_qa 进入工具执行，其余直出生成。

    参数：
        state：当前 LangGraph 状态字典。
    """
    return "execute_tools" if state.get("route") == "paper_qa" else "synthesize_answer"


def _route_after_reflect(state: GraphState) -> str:
    """反思节点后的条件边路由：已有停止原因则生成回答，否则回到工具执行。

    参数：
        state：当前 LangGraph 状态字典。
    """
    return "synthesize_answer" if state.get("stop_reason") else "execute_tools"


def build_paper_agent_graph(
    toolchain: PaperToolchain,
    *,
    planner: PlannerCaller,
    reflector: ReflectorCaller,
    answerer: AnswerCaller,
    store: AgentStore | None = None,
) -> Any:
    """使用 LangGraph StateGraph 编译 5 节点可控科研阅读状态机。

    节点流转：
    `plan_and_route` -> (`chitchat`/`clarify` -> `synthesize_answer` | `paper_qa` -> `execute_tools`)
    `execute_tools` -> `reflect_and_decide` -> (`execute_tools` | `synthesize_answer`)
    `synthesize_answer` -> `verify_and_persist` -> `END`

    参数：
        toolchain：绑定单篇论文的受控工具集实例 `PaperToolchain`。
        planner：路由、选区指代消解与复合问题拆解回调。
        reflector：证据充分性反思与补查决策回调。
        answerer：多模态/纯文本回答生成回调。
        store：可选持久化存储；提供时在 `verify_and_persist` 自动落盘消息与运行状态。

    返回：
        已编译的 LangGraph 可执行图对象。
    """
    deps = AgentDependencies(
        toolchain=toolchain,
        planner=planner,
        reflector=reflector,
        answerer=answerer,
        store=store,
    )

    builder = StateGraph(GraphState)
    builder.add_node("plan_and_route", partial(plan_and_route_node, deps=deps))
    builder.add_node("execute_tools", partial(execute_tools_node, deps=deps))
    builder.add_node("reflect_and_decide", partial(reflect_and_decide_node, deps=deps))
    builder.add_node("synthesize_answer", partial(synthesize_answer_node, deps=deps))
    builder.add_node("verify_and_persist", partial(verify_and_persist_node, deps=deps))

    builder.add_edge(START, "plan_and_route")
    builder.add_conditional_edges(
        "plan_and_route",
        _route_after_plan,
        {
            "execute_tools": "execute_tools",
            "synthesize_answer": "synthesize_answer",
        },
    )
    builder.add_edge("execute_tools", "reflect_and_decide")
    builder.add_conditional_edges(
        "reflect_and_decide",
        _route_after_reflect,
        {
            "execute_tools": "execute_tools",
            "synthesize_answer": "synthesize_answer",
        },
    )
    builder.add_edge("synthesize_answer", "verify_and_persist")
    builder.add_edge("verify_and_persist", END)

    return builder.compile()


def run_paper_agent(
    *,
    paper_id: str,
    thread_id: str,
    question: str,
    toolchain: PaperToolchain,
    planner: PlannerCaller,
    reflector: ReflectorCaller,
    answerer: AnswerCaller,
    store: AgentStore | None = None,
    origin_anchor: SelectionAnchor | dict[str, Any] | None = None,
    origin_anchors: list[dict[str, Any]] | None = None,
    history: list[dict[str, Any]] | None = None,
    budget: RunBudget | None = None,
    run_id: str | None = None,
    user_images: list[dict[str, Any]] | None = None,
    region_crops: dict[str, Any] | None = None,
    user_region_meta: dict[str, Any] | None = None,
    force_reattach_visuals: bool = False,
    context_window_tokens: int | None = None,
    context_window_source: str | None = None,
    error_usage_out: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """执行单轮科研阅读 Agent 状态机，并在异常时将运行状态可靠标为 failed。

    参数：
        paper_id：当前论文标识。
        thread_id：目标会话 ID。
        question：用户本轮自然语言提问；若提供 `user_images` 可为空并自动兜底。
        toolchain：绑定同篇论文的 `PaperToolchain` 实例。
        planner：意图路由与查询规划回调。
        reflector：证据充分性反思回调。
        answerer：回答生成回调。
        store：可选持久化存储；提供时自动登记 `start_run`、写入 user/assistant 消息并收口状态。
        origin_anchor：可选选区锚点（`SelectionAnchor` 或字典），用于消解指代。
        history：可选近期会话历史；省略且提供 `store` 时自动从数据库加载。
        budget：可选单轮预算配置；省略时默认复用 `toolchain.budget`。
        run_id：可选自定义运行 ID；省略时自动生成。
        user_images：可选用户上传截图列表（元素含 `path`、`abs_path`、`name`）。

    返回：
        包含 `run_id`、`thread_id`、`route`、`resolved_question`、`answer`、`citations`、
        `citation_targets`、`sent_images`、`user_images`、`tool_traces`、`step_count`、`stop_reason`、`usage` 的结果字典。
    """
    raw_user_images = list(user_images or [])
    stored_user_images = [
        {
            "path": str(item.get("path") or ""),
            "name": str(item.get("name") or ""),
        }
        for item in raw_user_images
        if isinstance(item, dict) and str(item.get("path") or "").strip()
    ]
    raw_region_crops = dict(region_crops or {})
    stored_region_crops: dict[str, Any] = {}
    for key in ("focus", "context"):
        slot = raw_region_crops.get(key)
        if isinstance(slot, dict) and str(slot.get("path") or "").strip():
            stored_region_crops[key] = {
                "path": str(slot.get("path") or ""),
                "name": str(slot.get("name") or ""),
            }
    raw_crop_items = raw_region_crops.get("items")
    if isinstance(raw_crop_items, list) and raw_crop_items:
        stored_items: list[dict[str, Any]] = []
        for idx, entry in enumerate(raw_crop_items, start=1):
            if not isinstance(entry, dict) or not str(entry.get("path") or "").strip():
                continue
            raw_ridx = entry.get("region_index")
            ridx = (
                raw_ridx
                if isinstance(raw_ridx, int) and not isinstance(raw_ridx, bool) and raw_ridx >= 1
                else idx
            )
            stored_items.append(
                {
                    "region_index": ridx,
                    "path": str(entry.get("path") or ""),
                    "name": str(entry.get("name") or ""),
                }
            )
        if stored_items:
            stored_region_crops["items"] = stored_items
    cleaned_question = (question or "").strip()
    if not cleaned_question and (raw_user_images or stored_region_crops):
        cleaned_question = _DEFAULT_VISUAL_QUESTION
    if not cleaned_question:
        raise ValueError("问题不能为空。")

    anchor_dict = (
        origin_anchor.to_dict()
        if isinstance(origin_anchor, SelectionAnchor)
        else (dict(origin_anchor) if isinstance(origin_anchor, dict) else None)
    )
    normalized_origin_anchors: list[dict[str, Any]] = []
    if isinstance(origin_anchors, list) and origin_anchors:
        for idx, item in enumerate(origin_anchors, start=1):
            if not isinstance(item, dict):
                continue
            copy_item = dict(item)
            raw_ridx = copy_item.get("region_index")
            copy_item["region_index"] = (
                raw_ridx
                if isinstance(raw_ridx, int) and not isinstance(raw_ridx, bool) and raw_ridx >= 1
                else idx
            )
            normalized_origin_anchors.append(copy_item)
        if anchor_dict is None and normalized_origin_anchors:
            anchor_dict = dict(normalized_origin_anchors[0])
    elif anchor_dict is not None:
        normalized_origin_anchors = [dict(anchor_dict)]
    effective_budget = budget if budget is not None else toolchain.budget

    prior_history = list(history) if history is not None else (
        store.get_thread_history(thread_id) if store is not None else []
    )

    active_run_id = run_id or ""
    if store is not None:
        run_record = store.start_run(thread_id, cleaned_question, run_id=run_id)
        active_run_id = run_record["run_id"]
        store.append_message(
            thread_id,
            "user",
            cleaned_question,
            run_id=active_run_id,
            user_images=stored_user_images,
            region_crops=stored_region_crops,
            region_meta=user_region_meta,
        )

    graph = build_paper_agent_graph(
        toolchain,
        planner=planner,
        reflector=reflector,
        answerer=answerer,
        store=store,
    )

    effective_window, effective_source = resolve_effective_context_window(
        explicit_tokens=context_window_tokens,
        explicit_source=context_window_source,
    )
    initial_state: GraphState = {
        "paper_id": paper_id,
        "thread_id": thread_id,
        "run_id": active_run_id,
        "question": cleaned_question,
        "resolved_question": cleaned_question,
        "origin_anchor": anchor_dict,
        "origin_anchors": normalized_origin_anchors,
        "history": prior_history,
        "route": "paper_qa",
        "complexity": "complex",
        "sub_queries": [],
        "need_visual_ids": [],
        "need_parent_ids": [],
        "pending_calculations": [],
        "evidence": [],
        "parent_contexts": [],
        "available_objects": [],
        "inspected_images": [],
        "calculations": [],
        "tool_traces": [],
        "step_count": 0,
        "budget": effective_budget.to_dict(),
        "answer": "",
        "citations": CitationCheck(),
        "citation_targets": {},
        "sent_images": [],
        "user_images": raw_user_images,
        "region_crops": raw_region_crops,
        "covered_visual_ids": [],
        "force_reattach_visuals": bool(force_reattach_visuals),
        "allowed_citation_ids": [],
        "stop_reason": "",
        "context_window_tokens": effective_window,
        "context_window_source": effective_source,
        "compacted_this_turn": False,
    }

    usage_acc = make_usage_accumulator()
    usage_token = _USAGE_ACCUMULATOR.set(usage_acc)
    try:
        try:
            final_state = graph.invoke(initial_state)
        except Exception as exc:
            usage_snapshot = _snapshot_usage()
            if error_usage_out is not None:
                error_usage_out.clear()
                error_usage_out.update(usage_snapshot)
                if active_run_id:
                    error_usage_out["run_id"] = active_run_id
                if thread_id:
                    error_usage_out["thread_id"] = thread_id
            if store is not None and active_run_id:
                try:
                    current = store.get_run(active_run_id)
                    if current["status"] == "running":
                        store.finish_run(
                            active_run_id,
                            status="failed",
                            trace=[t.to_dict() for t in toolchain.traces],
                            usage=usage_snapshot,
                            error=f"{type(exc).__name__}: {exc}",
                        )
                except Exception:
                    pass
            raise
        usage_snapshot = _snapshot_usage()
    finally:
        _USAGE_ACCUMULATOR.reset(usage_token)

    # 统一从存储读取最新纪元状态（含已回写的 last_prompt_tokens 与可能的报错探测上限），构建上下文仪表盘快照。
    latest_epoch = final_state.get("epoch_state")
    if not latest_epoch and store is not None and thread_id:
        try:
            latest_epoch = store.get_thread_epoch(thread_id)
        except KeyError:
            latest_epoch = None
    if isinstance(latest_epoch, dict) and final_state.get("route", "paper_qa") in ("paper_qa", "visual_direct"):
        latest_epoch = dict(latest_epoch)
        ans_prompt_tok = int(usage_snapshot.get("answer_prompt_tokens") or 0)
        if ans_prompt_tok > 0:
            latest_epoch["last_prompt_tokens"] = ans_prompt_tok
    context_status = build_context_status(
        latest_epoch,
        context_window_tokens=final_state.get("context_window_tokens") or effective_window,
        context_window_source=final_state.get("context_window_source") or effective_source,
        max_images=_EPOCH_MAX_IMAGES,
        compacted_this_turn=bool(final_state.get("compacted_this_turn")),
    )

    # 对外结果字典是 CLI 与 HTTP 的序列化边界，统一在此处把 dataclass 投影为纯字典。
    citations_result: CitationCheck = final_state.get("citations") or CitationCheck()
    sent_images_result: list[SentImage] = final_state.get("sent_images") or []
    tool_traces_result: list[ToolTrace] = final_state.get("tool_traces") or []

    return {
        "paper_id": paper_id,
        "thread_id": thread_id,
        "thread_title": _clean_planner_thread_title(final_state.get("thread_title")),
        "run_id": active_run_id,
        "route": final_state.get("route", "paper_qa"),
        "complexity": final_state.get("complexity", "complex"),
        "question": cleaned_question,
        "resolved_question": final_state.get("resolved_question", cleaned_question),
        "answer": final_state.get("answer", ""),
        "citations": citations_result.to_dict(),
        "citation_targets": final_state.get("citation_targets", {}),
        "sent_images": [img.to_dict(include_label=False) for img in sent_images_result],
        "user_images": stored_user_images,
        "region_crops": stored_region_crops,
        "tool_traces": [item.to_dict() for item in tool_traces_result],
        "step_count": final_state.get("step_count", 0),
        "stop_reason": final_state.get("stop_reason", ""),
        "budget": dict(final_state.get("budget") or effective_budget.to_dict()),
        "usage": usage_snapshot,
        "context_status": context_status,
    }


__all__ = [
    "AgentDependencies",
    "GraphState",
    "PlannerCaller",
    "ReflectorCaller",
    "build_paper_agent_graph",
    "compact_thread_epoch",
    "create_callers_from_config",
    "create_default_callers_from_env",
    "execute_tools_node",
    "make_vlm_planner",
    "make_vlm_reflector",
    "plan_and_route_node",
    "reflect_and_decide_node",
    "run_paper_agent",
    "synthesize_answer_node",
    "verify_and_persist_node",
]

"""科研阅读工作台 Agent 统一服务入口（PaperAgentService）与多轮/标签交互 CLI。"""

import argparse
from contextlib import ExitStack
import json
from pathlib import Path
import re
import sys
from typing import Any

from dotenv import dotenv_values
from langchain_core.stores import InMemoryStore
from openai import APIError, OpenAI

from ..mineru import MinerUDocument
from ..object_enrich import load_enrichment_cache
from ..parent_chlid import build_parent_child
from ..rag_answer import AnswerCaller
from ..visual_search import VisualIndex
from ..zilliz_store import (
    DEFAULT_COLLECTION_NAME,
    DEFAULT_META_DB_NAME,
    PaperKnowledgeBase,
    ZillizPaperView,
    load_zilliz_config_from_env,
)
from .context_manager import _EPOCH_MAX_IMAGES
from .graph import (
    PlannerCaller,
    ReflectorCaller,
    _build_paper_static_prefix,
    _new_epoch_state,
    compact_thread_epoch,
    create_default_callers_from_env,
    run_paper_agent,
)
from .llm_runtime import _USAGE_ACCUMULATOR, _snapshot_usage, make_usage_accumulator
from .model_limits import build_context_status, resolve_effective_context_window
from .spatial import resolve_selection
from .state import Region, RunBudget, SelectionAnchor
from .store import AgentStore
from .tools import PaperToolchain


_GENERIC_DEFAULT_QUESTIONS = {
    "请结合图片内容进行详细解析。",
    "请结合图片内容进行详细解析",
    "请将我选中的这段内容准确翻译为中文，保留专业术语",
    "请进一步详细解释上述内容",
}


def _build_region_meta(region: Region | None, selected_text: str = "") -> dict[str, Any] | None:
    """将选区坐标与原文摘录投影为可持久化到 `messages.region_json` 的轻量字典。"""
    if region is None:
        return None
    meta: dict[str, Any] = {
        "pdf_page": int(region.pdf_page),
        "bbox": [round(float(v), 2) for v in region.bbox],
    }
    cleaned_text = (selected_text or "").strip()
    if cleaned_text:
        meta["selected_text"] = cleaned_text[:300]
    return meta


def _build_multi_region_meta(
    regions: list[tuple[Region, str]] | None,
) -> dict[str, Any] | list[dict[str, Any]] | None:
    """将多选区列表投影为可持久化结构：1 项存单字典，>=2 项存带 `region_index` 的数组。"""
    items = list(regions or [])
    if not items:
        return None
    if len(items) == 1:
        return _build_region_meta(items[0][0], items[0][1])
    out: list[dict[str, Any]] = []
    for idx, (reg, sel_text) in enumerate(items, start=1):
        meta = _build_region_meta(reg, sel_text)
        if meta is not None:
            meta["region_index"] = idx
            out.append(meta)
    return out if out else None


def _resolve_multi_regions(
    document: MinerUDocument,
    regions: list[tuple[Region, str]],
    paper_id: str,
) -> list[dict[str, Any]]:
    """逐个解析多选区锚点，并在每条锚点字典中写入 1-based `region_index`。"""
    anchors: list[dict[str, Any]] = []
    for idx, (reg, sel_text) in enumerate(regions, start=1):
        anchor_dict = resolve_selection(
            document,
            reg,
            selected_text=sel_text,
            paper_id=paper_id,
        ).to_dict()
        anchor_dict["region_index"] = idx
        anchors.append(anchor_dict)
    return anchors


def _has_any_region_crops(region_crops: dict[str, Any] | None) -> bool:
    """判断 `region_crops` 是否包含旧 `focus`/`context` 或多选区 `items[]`。"""
    if not isinstance(region_crops, dict):
        return False
    if region_crops.get("focus") or region_crops.get("context"):
        return True
    items = region_crops.get("items")
    return isinstance(items, list) and len(items) > 0


def _has_uncovered_region(
    regions: list[tuple[Region, str]],
    region_crops: dict[str, Any] | None,
) -> bool:
    """判断多选区列表中是否至少存在 1 个未附带前端 `crop_focus` 的选区。"""
    if not regions:
        return False
    covered_indices: set[int] = set()
    if isinstance(region_crops, dict):
        items = region_crops.get("items")
        if isinstance(items, list) and items:
            for idx, entry in enumerate(items, start=1):
                if not isinstance(entry, dict):
                    continue
                if not str(entry.get("abs_path") or entry.get("path") or "").strip():
                    continue
                raw_ridx = entry.get("region_index")
                ridx = (
                    raw_ridx
                    if isinstance(raw_ridx, int) and not isinstance(raw_ridx, bool) and raw_ridx >= 1
                    else idx
                )
                covered_indices.add(ridx)
        elif region_crops.get("focus") or region_crops.get("context"):
            covered_indices.add(1)
    return any(idx not in covered_indices for idx in range(1, len(regions) + 1))


def _derive_thread_title(
    question: str,
    selected_text: str = "",
    *,
    has_images: bool = False,
) -> str:
    """从首轮提问与选区摘录提炼干净的会话标题（剥离引用块前缀与通用默认提问文案）。"""
    raw = (question or "").strip()
    # 剥离「> 引用内容\n\n追问」中的 Markdown 引用前缀，优先取用户的核心问题。
    non_quote_lines = [
        line.strip()
        for line in raw.splitlines()
        if line.strip() and not line.lstrip().startswith(">")
    ]
    core_question = re.sub(r"\s+", " ", " ".join(non_quote_lines)).strip()
    if core_question and core_question not in _GENERIC_DEFAULT_QUESTIONS:
        return core_question[:40]
    cleaned_sel = re.sub(r"\s+", " ", (selected_text or "").strip())
    if cleaned_sel:
        return cleaned_sel[:36]
    if has_images:
        return "图表/截图问答"
    cleaned_raw = re.sub(r"\s+", " ", raw).strip()
    return cleaned_raw[:40] if cleaned_raw else "新对话"


def parse_bbox_arg(raw_bbox: str) -> tuple[float, float, float, float]:
    """将 CLI 传入的逗号分隔坐标字符串解析为统一 0–1000 四元组。

    参数：
        raw_bbox：形如 `"120,280,880,560"` 的 4 数值逗号分隔字符串。

    返回：
        四元浮点元组 `(x0, y0, x1, y1)`。
    """
    parts = [part.strip() for part in raw_bbox.split(",")]
    if len(parts) != 4:
        raise ValueError(f"--bbox 必须包含 4 个逗号分隔数值 x0,y0,x1,y1：{raw_bbox!r}")
    try:
        values = tuple(float(part) for part in parts)
    except ValueError as exc:
        raise ValueError(f"--bbox 包含非数字内容：{raw_bbox!r}") from exc
    return values  # type: ignore[return-value]


class PaperAgentService:
    """封装文档标签建聊、历史续聊、状态恢复、轨迹查询与运行中断的工作台服务类。"""

    def __init__(
        self,
        document: MinerUDocument,
        visual_index: VisualIndex | ZillizPaperView,
        store: AgentStore,
        *,
        planner: PlannerCaller,
        reflector: ReflectorCaller,
        answerer: AnswerCaller,
        paper_id: str | None = None,
        parents: InMemoryStore | None = None,
        budget: RunBudget | None = None,
    ) -> None:
        """初始化面向单篇论文的科研阅读工作台 Agent 服务。

        参数：
            document：当前论文的 MinerU 文档对象。
            visual_index：同篇论文的混合/BM25 检索索引。
            store：SQLite 持久化存储 `AgentStore`。
            planner：意图路由、指代消解与复合问题拆解回调。
            reflector：证据充分性反思与补查回调。
            answerer：多模态/纯文本回答生成回调。
            paper_id：可选论文标识；省略时默认使用 `visual_index.paper_id`。
            parents：可选正文父块存储；省略时默认使用 `visual_index.parents`。
            budget：可选默认单轮预算配置；省略时使用 `RunBudget()`。
        """
        self.document = document
        self.visual_index = visual_index
        self.store = store
        self.planner = planner
        self.reflector = reflector
        self.answerer = answerer
        self.paper_id = (paper_id or visual_index.paper_id).strip()
        self.parents = parents if parents is not None else visual_index.parents
        self.budget = budget if budget is not None else RunBudget()

    def _new_toolchain(self, budget: RunBudget | None = None) -> PaperToolchain:
        """为单轮问答构造独立预算计数器的 PaperToolchain 实例。

        参数：
            budget：可选单轮预算覆盖；省略时使用服务默认预算。
        """
        effective_budget = budget if budget is not None else self.budget
        return PaperToolchain(
            self.document,
            self.visual_index,
            self.parents,
            budget=effective_budget,
        )

    def _resolve_thread_anchor(self, thread_id: str) -> tuple[str | None, SelectionAnchor | None]:
        """若指定会话绑定了文档标签，则从 SQLite 恢复坐标并重新解析同页选区锚点。

        参数：
            thread_id：目标会话 ID。

        返回：
            二元组 `(annotation_id, origin_anchor)`；无选区全篇会话返回 `(None, None)`。
        """
        thread_record = next(
            (item for item in self.store.list_threads() if item["thread_id"] == thread_id),
            None,
        )
        if thread_record is None:
            raise KeyError(f"未找到会话：{thread_id}")
        ann_id = thread_record.get("annotation_id")
        if not ann_id:
            return None, None
        opened = self.store.open_annotation(ann_id)
        ann = opened["annotation"]
        region = Region(
            pdf_page=ann["pdf_page"],
            bbox=tuple(ann["bbox"]),  # type: ignore[arg-type]
            coord_space=ann["coord_space"],
        )
        anchor = resolve_selection(
            self.document,
            region,
            selected_text=ann.get("selected_text", ""),
            paper_id=self.paper_id,
        )
        return ann_id, anchor

    def ask_with_selection(
        self,
        question: str,
        region: Region,
        *,
        selected_text: str = "",
        regions: list[tuple[Region, str]] | None = None,
        note: str = "",
        title: str | None = None,
        thread_id: str | None = None,
        budget: RunBudget | None = None,
        user_images: list[dict[str, Any]] | None = None,
        region_crops: dict[str, Any] | None = None,
        context_window_tokens: int | None = None,
        context_window_source: str | None = None,
        error_usage_out: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """基于 PDF 选区创建 1:1 绑定的文档标签与会话，并执行首轮多模态问答（支持可选多选区）。

        参数：
            question：用户针对该选区的首轮提问。
            region：主选区归一化区域（多选区模式下为第 1 项，用于主标签锚定）。
            selected_text：可选划选原文摘录，默认空串。
            regions：可选多选区 `(Region, selected_text)` 列表；非空时优先按多选区锚定。
            note：可选用户笔记，默认空串。
            title：可选会话标题；省略时由存储层生成默认标题。
            thread_id：可选预分配会话 ID，用于按最终会话 ID 隔离归档上传图片。
            budget：可选本轮预算覆盖配置。
            user_images：可选用户上传截图元数据列表。

        返回：
            包含 `annotation_id`、`thread_id`、`run_id`、`answer`、`citations`、
            `citation_targets`、`sent_images`、`tool_traces`、`stop_reason` 等字段的完整字典。
        """
        if regions:
            origin_anchors = _resolve_multi_regions(self.document, regions, self.paper_id)
            anchor = resolve_selection(
                self.document,
                regions[0][0],
                selected_text=regions[0][1],
                paper_id=self.paper_id,
            )
            user_region_meta = _build_multi_region_meta(regions)
        else:
            origin_anchors = []
            anchor = resolve_selection(
                self.document,
                region,
                selected_text=selected_text,
                paper_id=self.paper_id,
            )
            user_region_meta = _build_region_meta(region, selected_text)
        created = self.store.create_annotation_thread(
            paper_id=self.paper_id,
            region=region,
            selected_text=selected_text,
            anchor_block_ids=anchor.anchor_block_ids,
            note=note,
            title=title,
            thread_id=thread_id,
        )
        effective_budget = budget if budget is not None else self.budget
        toolchain = self._new_toolchain(effective_budget)
        result = run_paper_agent(
            paper_id=self.paper_id,
            thread_id=created["thread_id"],
            question=question,
            toolchain=toolchain,
            planner=self.planner,
            reflector=self.reflector,
            answerer=self.answerer,
            store=self.store,
            origin_anchor=origin_anchors[0] if origin_anchors else anchor,
            origin_anchors=origin_anchors or None,
            history=[],
            budget=effective_budget,
            user_images=user_images,
            region_crops=region_crops,
            user_region_meta=user_region_meta,
            context_window_tokens=context_window_tokens,
            context_window_source=context_window_source,
            error_usage_out=error_usage_out,
        )
        return {
            **result,
            "annotation_id": created["annotation_id"],
            "annotation": created["annotation"],
            "origin_anchor": origin_anchors[0] if origin_anchors else anchor.to_dict(),
        }

    def ask_in_thread(
        self,
        thread_id: str,
        question: str,
        *,
        override_region: Region | None = None,
        override_selected_text: str = "",
        override_regions: list[tuple[Region, str]] | None = None,
        budget: RunBudget | None = None,
        user_images: list[dict[str, Any]] | None = None,
        region_crops: dict[str, Any] | None = None,
        context_window_tokens: int | None = None,
        context_window_source: str | None = None,
        error_usage_out: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """在已有会话中续聊：自动加载 SQLite 历史与绑定的选区锚点，且不锁死全篇检索。

        当显式传入 `override_region` 或 `override_regions` 时，仅在本轮临时解析该选区
        作为 `origin_anchor` / `origin_anchors` 传给状态机，不篡改会话原绑定的持久化标签坐标与元数据。

        参数：
            thread_id：已有会话 ID（可来自无选区会话或文档标签绑定会话）。
            question：用户本轮追问文本。
            override_region：可选本轮临时覆盖的单个 PDF/译文选区坐标。
            override_selected_text：可选本轮临时选区对应的划选原文摘录。
            override_regions：可选本轮临时覆盖的多选区 `(Region, selected_text)` 列表。
            budget：可选本轮预算覆盖配置。
            user_images：可选用户上传截图元数据列表。

        返回：
            包含 `annotation_id`、`thread_id`、`run_id`、`answer`、`citations`、
            `citation_targets`、`sent_images`、`tool_traces`、`stop_reason` 等字段的完整字典。
        """
        history = self.store.get_thread_history(thread_id)
        annotation_id, origin_anchor = self._resolve_thread_anchor(thread_id)
        if override_regions:
            origin_anchors = _resolve_multi_regions(self.document, override_regions, self.paper_id)
            effective_anchor_payload: SelectionAnchor | dict[str, Any] | None = origin_anchors[0]
            user_region_meta = _build_multi_region_meta(override_regions)
            force_reattach_visuals = (
                not user_images and _has_uncovered_region(override_regions, region_crops)
            )
        else:
            origin_anchors = []
            effective_anchor_payload = (
                resolve_selection(
                    self.document,
                    override_region,
                    selected_text=override_selected_text,
                    paper_id=self.paper_id,
                )
                if override_region is not None
                else origin_anchor
            )
            user_region_meta = _build_region_meta(override_region, override_selected_text)
            has_region_crops = _has_any_region_crops(region_crops)
            # 用户通过 override_region 新框选追问且前端未附带局部裁图或外部截图时，允许按需重看该对象；
            # 实际是否重贴 Base64 受 synthesize_answer_node 中 image_last_seen 近邻窗口去重约束。
            force_reattach_visuals = (
                override_region is not None and not user_images and not has_region_crops
            )
        effective_budget = budget if budget is not None else self.budget
        toolchain = self._new_toolchain(effective_budget)
        result = run_paper_agent(
            paper_id=self.paper_id,
            thread_id=thread_id,
            question=question,
            toolchain=toolchain,
            planner=self.planner,
            reflector=self.reflector,
            answerer=self.answerer,
            store=self.store,
            origin_anchor=effective_anchor_payload,
            origin_anchors=origin_anchors or None,
            history=history,
            budget=effective_budget,
            user_images=user_images,
            region_crops=region_crops,
            user_region_meta=user_region_meta,
            force_reattach_visuals=force_reattach_visuals,
            context_window_tokens=context_window_tokens,
            context_window_source=context_window_source,
            error_usage_out=error_usage_out,
        )
        return {
            **result,
            "annotation_id": annotation_id,
            "origin_anchor": (
                effective_anchor_payload.to_dict()
                if isinstance(effective_anchor_payload, SelectionAnchor)
                else effective_anchor_payload
            ),
        }

    def ask_new_thread(
        self,
        question: str,
        *,
        region: Region | None = None,
        selected_text: str = "",
        regions: list[tuple[Region, str]] | None = None,
        title: str | None = None,
        thread_id: str | None = None,
        budget: RunBudget | None = None,
        user_images: list[dict[str, Any]] | None = None,
        region_crops: dict[str, Any] | None = None,
        context_window_tokens: int | None = None,
        context_window_source: str | None = None,
        error_usage_out: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """新建统一对话会话并执行首轮问答（支持单选区/多选区上下文，不创建旧 annotations 标签）。

        参数：
            question：用户本轮提问文本。
            region：可选首轮选区坐标；提供时解析为 `origin_anchor` 并持久化至消息 `region_json`。
            selected_text：可选划选原文摘录，用于标题生成与选区锚定。
            regions：可选首轮多选区 `(Region, selected_text)` 列表。
            title：可选会话标题；省略时通过 `_derive_thread_title` 提炼干净标题。
            thread_id：可选预分配会话 ID，用于按最终会话 ID 隔离归档上传图片。
            budget：可选本轮预算覆盖配置。
            user_images：可选用户上传截图元数据列表。

        返回：
            包含 `annotation_id`（为 None）、`thread_id`、`run_id`、`answer`、`citations`、
            `citation_targets`、`sent_images`、`tool_traces`、`stop_reason` 的完整字典。
        """
        has_images = bool(user_images or _has_any_region_crops(region_crops))
        first_sel_text = selected_text
        if not first_sel_text and regions:
            for _, stxt in regions:
                if (stxt or "").strip():
                    first_sel_text = stxt
                    break
        resolved_title = (
            title
            if title is not None
            else _derive_thread_title(question, first_sel_text, has_images=has_images)
        )
        if regions:
            origin_anchors = _resolve_multi_regions(self.document, regions, self.paper_id)
            anchor_payload: SelectionAnchor | dict[str, Any] | None = origin_anchors[0]
            user_region_meta = _build_multi_region_meta(regions)
        else:
            origin_anchors = []
            anchor_payload = (
                resolve_selection(
                    self.document,
                    region,
                    selected_text=selected_text,
                    paper_id=self.paper_id,
                )
                if region is not None
                else None
            )
            user_region_meta = _build_region_meta(region, selected_text)
        thread = self.store.create_thread(
            self.paper_id,
            title=resolved_title,
            thread_id=thread_id,
        )
        effective_budget = budget if budget is not None else self.budget
        toolchain = self._new_toolchain(effective_budget)
        result = run_paper_agent(
            paper_id=self.paper_id,
            thread_id=thread["thread_id"],
            question=question,
            toolchain=toolchain,
            planner=self.planner,
            reflector=self.reflector,
            answerer=self.answerer,
            store=self.store,
            origin_anchor=anchor_payload,
            origin_anchors=origin_anchors or None,
            history=[],
            budget=effective_budget,
            user_images=user_images,
            region_crops=region_crops,
            user_region_meta=user_region_meta,
            context_window_tokens=context_window_tokens,
            context_window_source=context_window_source,
            error_usage_out=error_usage_out,
        )
        return {
            **result,
            "annotation_id": None,
            "origin_anchor": (
                anchor_payload.to_dict()
                if isinstance(anchor_payload, SelectionAnchor)
                else anchor_payload
            ),
        }

    def list_annotations(self, paper_id: str | None = None) -> list[dict[str, Any]]:
        """列出指定论文（默认当前论文）钉在文档上的全部标签。

        参数：
            paper_id：可选论文标识；省略时使用当前服务的 `paper_id`。
        """
        return self.store.list_annotations(paper_id or self.paper_id)

    def open_annotation(self, annotation_id: str) -> dict[str, Any]:
        """恢复指定标签对应的完整历史消息与引用高亮坐标，不重跑模型。

        参数：
            annotation_id：目标标签 ID。
        """
        return self.store.open_annotation(annotation_id)

    def delete_annotation(self, annotation_id: str) -> dict[str, Any]:
        """删除指定标签及其绑定的会话与关联消息、运行记录。

        参数：
            annotation_id：目标标签 ID。
        """
        return self.store.delete_annotation(annotation_id)

    def list_threads(self, paper_id: str | None = None) -> list[dict[str, Any]]:
        """列出指定论文（默认当前论文）的全部会话，按最近更新时间倒序排列。

        参数：
            paper_id：可选论文标识；省略时使用当前服务的 `paper_id`。
        """
        return self.store.list_threads(paper_id or self.paper_id)

    def show_run(self, run_id: str) -> dict[str, Any]:
        """读取单轮问答的完整执行状态、工具调用轨迹与送图清单。

        参数：
            run_id：目标运行轮次 ID。
        """
        return self.store.get_run(run_id)

    def interrupt_run(self, run_id: str, *, error: str | None = None) -> dict[str, Any]:
        """显式将遗留的 `running` 轮次标记为 `interrupted`。

        参数：
            run_id：目标运行轮次 ID。
            error：可选中断原因说明。
        """
        return self.store.interrupt_run(run_id, error=error)

    def compact_thread(
        self,
        thread_id: str,
        *,
        context_window_tokens: int | None = None,
        context_window_source: str | None = None,
    ) -> dict[str, Any]:
        """手动将指定会话当前活跃纪元压缩为结构化工作记忆摘要，并开启新的 Append-Only 纪元。

        同时记录压缩阶段产生的真实 Token 用量（供网关计入 `ai_usage_ledger`），并返回新纪元的 `context_status`。

        参数：
            thread_id：目标会话 ID。
            context_window_tokens：可选生效模型上下文窗口上限。
            context_window_source：可选上下文窗口来源标识。

        返回：
            包含 `thread_id`、`epoch_index`、`summary`、`compacted`、`usage` 与 `context_status` 的状态字典。
        """
        effective_window, effective_source = resolve_effective_context_window(
            explicit_tokens=context_window_tokens,
            explicit_source=context_window_source,
        )
        current = self.store.get_thread_epoch(thread_id)
        if current is None or not current.get("messages"):
            fresh = _new_epoch_state(epoch_index=(int(current["epoch_index"]) if current else 1))
            saved = self.store.save_thread_epoch(thread_id, fresh)
            ctx_status = build_context_status(
                saved,
                context_window_tokens=effective_window,
                context_window_source=effective_source,
                max_images=_EPOCH_MAX_IMAGES,
                compacted_this_turn=False,
            )
            return {
                "thread_id": thread_id,
                "epoch_index": saved["epoch_index"],
                "summary": saved.get("summary", ""),
                "compacted": False,
                "usage": {
                    "duration_ms": 0,
                    "llm_calls": 0,
                    "prompt_tokens": 0,
                    "completion_tokens": 0,
                    "total_tokens": 0,
                    "cached_tokens": 0,
                    "cache_hit_rate": 0.0,
                },
                "context_status": ctx_status,
            }

        paper_prefix = _build_paper_static_prefix(self.document, self.paper_id)
        usage_acc = make_usage_accumulator()
        usage_token = _USAGE_ACCUMULATOR.set(usage_acc)
        try:
            new_epoch = compact_thread_epoch(
                current,
                answerer=self.answerer,
                paper_static_prefix=paper_prefix,
            )
            usage_snapshot = _snapshot_usage()
        finally:
            _USAGE_ACCUMULATOR.reset(usage_token)
        # 保留此前从报错中探测出的真实窗口上限，避免手动压缩丢失自愈记忆。
        if current.get("detected_context_window"):
            new_epoch["detected_context_window"] = current["detected_context_window"]
        saved = self.store.save_thread_epoch(thread_id, new_epoch)
        ctx_status = build_context_status(
            saved,
            context_window_tokens=effective_window,
            context_window_source=effective_source,
            max_images=_EPOCH_MAX_IMAGES,
            compacted_this_turn=True,
        )
        return {
            "thread_id": thread_id,
            "epoch_index": saved["epoch_index"],
            "summary": saved.get("summary", ""),
            "compacted": True,
            "usage": usage_snapshot,
            "context_status": ctx_status,
        }


def _load_or_build_visual_index(
    *,
    document: MinerUDocument,
    paper_id: str,
    index_dir: Path | None,
    enrichment_path: Path | None,
    use_vector: bool,
    env_file: Path,
    stack: ExitStack,
) -> VisualIndex:
    """加载持久化索引或按需构建 VisualIndex，可选启用百炼向量混合检索。

    参数：
        document：已解包的 MinerU 文档对象。
        paper_id：论文标识。
        index_dir：可选本地索引持久化目录；存在且满足条件时直接加载。
        enrichment_path：可选对象语义增强缓存 JSON 路径。
        use_vector：是否启用百炼向量混合检索。
        env_file：项目 `.env` 配置文件路径，不打印配置内容。
        stack：外层 ExitStack，用于托管向量客户端生命周期。
    """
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

    embeddings = None
    if use_vector:
        from ..vector_search import BailianEmbeddings

        config = dotenv_values(env_file, encoding="utf-8-sig", interpolate=False)
        emb_key = config.get("DASHSCOPE_API_KEY")
        emb_url = config.get("DASHSCOPE_BASE_URL")
        if not emb_key or not emb_url:
            raise ValueError("启用 --vector 需要 .env 中配置 DASHSCOPE_API_KEY 和 DASHSCOPE_BASE_URL。")
        emb_client = stack.enter_context(
            OpenAI(api_key=emb_key, base_url=emb_url, timeout=60.0, max_retries=0)
        )
        embeddings = BailianEmbeddings(emb_client)

    if can_load:
        assert index_dir is not None
        return VisualIndex.load(index_dir, document, embeddings)

    parents, children = build_parent_child(document, paper_id)
    index = VisualIndex(
        paper_id,
        document,
        embeddings,
        text_children=children,
        parents=parents,
        enriched_summaries=enriched,
    )
    if index_dir is not None:
        index.save(index_dir)
    return index


def _open_kb_paper_view(
    *,
    paper_id: str | None,
    mineru_dir: Path | None,
    zilliz_uri: str | None,
    zilliz_token: str | None,
    collection_name: str,
    meta_db_path: Path,
    use_vector: bool,
    env_file: Path,
    stack: ExitStack,
) -> tuple[MinerUDocument, str, ZillizPaperView]:
    """从 Zilliz 多论文知识库打开指定论文视图（可选启用百炼查询向量）。

    参数：
        paper_id：目标论文标识；提供 `mineru_dir` 时可省略并默认取目录名。
        mineru_dir：可选 MinerU 结果目录；省略时从本地 SQLite 元数据自动读取。
        zilliz_uri：Zilliz Cloud / Milvus 地址；省略时尝试从 `.env` 读取 `ZILLIZ_URI`。
        zilliz_token：Zilliz Cloud API Token；省略时尝试从 `.env` 读取 `ZILLIZ_TOKEN`。
        collection_name：Zilliz 集合名称。
        meta_db_path：本地 SQLite 元数据文件路径。
        use_vector：是否启用百炼查询向量混合检索。
        env_file：项目 `.env` 配置文件路径，不打印配置内容。
        stack：外层 ExitStack，用于托管知识库与向量客户端生命周期。
    """
    env_uri, env_token = load_zilliz_config_from_env(env_file)
    resolved_uri = zilliz_uri or env_uri
    resolved_token = zilliz_token or env_token
    if not resolved_uri:
        raise ValueError(
            "启用 Zilliz 知识库需要传入 --zilliz-uri 或在 .env 中配置 ZILLIZ_URI。"
        )

    embeddings = None
    if use_vector:
        from ..vector_search import BailianEmbeddings

        config = dotenv_values(env_file, encoding="utf-8-sig", interpolate=False)
        emb_key = config.get("DASHSCOPE_API_KEY")
        emb_url = config.get("DASHSCOPE_BASE_URL")
        if not emb_key or not emb_url:
            raise ValueError("启用 --vector 需要 .env 中配置 DASHSCOPE_API_KEY 和 DASHSCOPE_BASE_URL。")
        emb_client = stack.enter_context(
            OpenAI(api_key=emb_key, base_url=emb_url, timeout=60.0, max_retries=0)
        )
        embeddings = BailianEmbeddings(emb_client)

    kb = stack.enter_context(
        PaperKnowledgeBase(
            zilliz_uri=resolved_uri,
            zilliz_token=resolved_token,
            collection_name=collection_name,
            meta_db_path=meta_db_path,
        )
    )
    resolved_paper_id = (
        paper_id.strip()
        if paper_id and paper_id.strip()
        else (mineru_dir.resolve().name if mineru_dir is not None else "")
    )
    if not resolved_paper_id:
        raise ValueError("使用知识库模式且省略 --mineru 时必须提供 --paper-id。")
    paper_info = kb.get_paper(resolved_paper_id)
    effective_mineru_dir = mineru_dir if mineru_dir is not None else Path(paper_info["mineru_dir"])
    document = MinerUDocument(effective_mineru_dir)
    view = kb.open_paper_view(resolved_paper_id, embeddings, document=document)
    return document, resolved_paper_id, view


def _print_ask_result(result: dict[str, Any], *, as_json: bool) -> None:
    """将单轮问答结果以 JSON 或可读终端格式输出到标准输出。

    参数：
        result：PaperAgentService 返回的问答结果字典。
        as_json：为 True 时输出完整结构化 JSON。
    """
    if as_json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return

    print(result["answer"])
    print("\n--- 会话与运行信息 ---")
    print(
        f"thread_id={result['thread_id']} | run_id={result['run_id']} | "
        f"annotation_id={result.get('annotation_id') or '无'} | "
        f"route={result['route']} | stop_reason={result['stop_reason']} | steps={result['step_count']}"
    )
    c = result["citations"]
    print(f"合法引用：{c['valid'] or '无'} | 非法引用：{c['invalid'] or '无'} | 校验通过：{c['ok']}")
    if result["citation_targets"]:
        print("引用回指高亮：")
        for cid, target in result["citation_targets"].items():
            pages = ",".join(str(p) for p in target.get("pdf_pages", []))
            hl_count = len(target.get("highlights", []))
            print(f"  - [{cid}] {target['kind']} (p.{pages}, highlights={hl_count})")
    if result["sent_images"]:
        print("已发送裁图：")
        for img in result["sent_images"]:
            pages = ",".join(str(p) for p in img.get("pdf_pages", []))
            print(f"  - [{img['citation_id']}] {img['kind']} (p.{pages}): {img['path']}")


def _build_cli_parser() -> argparse.ArgumentParser:
    """构建科研阅读工作台 Agent 的命令行参数解析器。"""
    parser = argparse.ArgumentParser(
        prog="python -m deepagents_lab.agent.runner",
        description="科研阅读工作台可控多模态 Agent CLI（支持选区标签建聊、续聊、状态恢复与轨迹诊断）。",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    # 1) ask 子命令
    ask_parser = subparsers.add_parser("ask", help="新建问答、框选建标签提问或恢复已有会话/标签续聊")
    ask_parser.add_argument("question", help="自然语言论文问题")
    ask_parser.add_argument(
        "--mineru",
        type=Path,
        help="已解包的 MinerU 结果目录（未使用 Zilliz 知识库时必填）",
    )
    ask_parser.add_argument("--paper-id", help="论文标识，默认使用 MinerU 目录名")
    ask_parser.add_argument("--db", type=Path, default=Path(".agent_store.sqlite3"), help="SQLite 数据库路径")
    ask_parser.add_argument("--index-dir", type=Path, help="可选的本地索引持久化目录；存在时直接加载")
    ask_parser.add_argument("--use-zilliz", action="store_true", help="使用 .env 中的 ZILLIZ_URI / ZILLIZ_TOKEN 接入知识库")
    ask_parser.add_argument("--zilliz-uri", help="Zilliz Cloud Endpoint URL 或 Milvus URI")
    ask_parser.add_argument("--zilliz-token", help="Zilliz Cloud API Token（省略时读 .env）")
    ask_parser.add_argument(
        "--collection",
        default=DEFAULT_COLLECTION_NAME,
        help=f"Zilliz 集合名（默认 {DEFAULT_COLLECTION_NAME}）",
    )
    ask_parser.add_argument(
        "--meta-db",
        type=Path,
        default=Path(DEFAULT_META_DB_NAME),
        help=f"知识库本地 SQLite 元数据路径（默认 {DEFAULT_META_DB_NAME}）",
    )
    ask_parser.add_argument("--enrichment", type=Path, help="可选的对象语义增强缓存 JSON")
    ask_parser.add_argument("--vector", action="store_true", help="启用百炼向量混合检索，可能计费")
    ask_parser.add_argument("--env-file", type=Path, default=Path(".env"), help="模型配置文件路径，不输出配置内容")
    ask_parser.add_argument("--page", type=int, help="选区所在 PDF 页码（1-based），需与 --bbox 同用")
    ask_parser.add_argument("--bbox", help="选区 0–1000 坐标框 x0,y0,x1,y1，需与 --page 同用")
    ask_parser.add_argument("--selected-text", default="", help="可选的划选原文摘录")
    ask_parser.add_argument("--note", default="", help="可选的标签备注")
    ask_parser.add_argument("--title", help="可选的新会话标题")
    ask_parser.add_argument("--thread-id", help="已有会话 ID，用于多轮续聊")
    ask_parser.add_argument("--annotation-id", help="已有文档标签 ID，用于恢复该标签绑定的会话续聊")
    ask_parser.add_argument("--max-steps", type=int, default=2, help="反思循环最大步数（默认 2）")
    ask_parser.add_argument("--max-images", type=int, default=4, help="单轮最多加载的裁图数量（默认 4）")
    ask_parser.add_argument("--max-parents", type=int, default=2, help="单次检索最多展开的父块数（默认 2）")
    ask_parser.add_argument("--max-tool-calls", type=int, default=6, help="单轮最大工具调用次数（默认 6）")
    ask_parser.add_argument("--json", action="store_true", help="输出完整结构化 JSON")

    # 2) annotations 子命令
    ann_parser = subparsers.add_parser("annotations", help="列出某篇论文钉在文档上的全部标签")
    ann_parser.add_argument("--db", type=Path, default=Path(".agent_store.sqlite3"), help="SQLite 数据库路径")
    ann_parser.add_argument("--paper-id", required=True, help="论文标识")
    ann_parser.add_argument("--json", action="store_true", help="输出完整结构化 JSON")

    # 3) open-annotation 子命令
    open_parser = subparsers.add_parser("open-annotation", help="恢复指定标签的历史消息与引用高亮坐标（不重跑模型）")
    open_parser.add_argument("annotation_id", help="目标标签 ID")
    open_parser.add_argument("--db", type=Path, default=Path(".agent_store.sqlite3"), help="SQLite 数据库路径")
    open_parser.add_argument("--json", action="store_true", help="输出完整结构化 JSON")

    # 4) threads 子命令
    thr_parser = subparsers.add_parser("threads", help="查看会话列表")
    thr_parser.add_argument("--db", type=Path, default=Path(".agent_store.sqlite3"), help="SQLite 数据库路径")
    thr_parser.add_argument("--paper-id", help="可选论文标识过滤")
    thr_parser.add_argument("--json", action="store_true", help="输出完整结构化 JSON")

    # 5) trace 子命令
    trace_parser = subparsers.add_parser("trace", help="查看单轮工具调用与执行轨迹")
    trace_parser.add_argument("run_id", help="目标运行轮次 ID")
    trace_parser.add_argument("--db", type=Path, default=Path(".agent_store.sqlite3"), help="SQLite 数据库路径")
    trace_parser.add_argument("--json", action="store_true", help="输出完整结构化 JSON")

    # 6) interrupt-run 子命令
    int_parser = subparsers.add_parser("interrupt-run", help="显式将遗留的 running 轮次标记为 interrupted")
    int_parser.add_argument("run_id", help="目标运行轮次 ID")
    int_parser.add_argument("--db", type=Path, default=Path(".agent_store.sqlite3"), help="SQLite 数据库路径")
    int_parser.add_argument("--error", help="可选中断原因说明")
    int_parser.add_argument("--json", action="store_true", help="输出完整结构化 JSON")

    return parser


def main(argv: list[str] | None = None) -> None:
    """命令行统一入口：支持问答、标签恢复、会话管理、轨迹诊断与中断标记。

    参数：
        argv：可选命令行参数列表；省略时默认解析 `sys.argv[1:]`。
    """
    parser = _build_cli_parser()
    args = parser.parse_args(argv)

    if args.command == "annotations":
        with AgentStore(args.db) as store:
            items = store.list_annotations(args.paper_id)
        if args.json:
            print(json.dumps(items, ensure_ascii=False, indent=2))
            return
        if not items:
            print("暂无持久化标签。")
            return
        for ann in items:
            print(
                f"{ann['annotation_id']} | p.{ann['pdf_page']} | bbox={ann['bbox']} | "
                f"thread={ann['thread_id']} | text={ann['selected_text'][:40]!r}"
            )
        return

    if args.command == "open-annotation":
        try:
            with AgentStore(args.db) as store:
                opened = store.open_annotation(args.annotation_id)
        except KeyError as exc:
            raise SystemExit(str(exc)) from None
        if args.json:
            print(json.dumps(opened, ensure_ascii=False, indent=2))
            return
        ann = opened["annotation"]
        print(
            f"标签 {ann['annotation_id']}（p.{ann['pdf_page']}, bbox={ann['bbox']}, "
            f"thread_id={opened['thread_id']}）"
        )
        for msg in opened["messages"]:
            cids = list(msg.get("citation_targets", {}).keys())
            suffix = f" [citations={cids}]" if cids else ""
            print(f"[{msg['role']}]{suffix}: {msg['content']}")
        return

    if args.command == "threads":
        with AgentStore(args.db) as store:
            items = store.list_threads(args.paper_id)
        if args.json:
            print(json.dumps(items, ensure_ascii=False, indent=2))
            return
        if not items:
            print("暂无会话。")
            return
        for thr in items:
            print(
                f"{thr['thread_id']} | paper={thr['paper_id']} | "
                f"ann={thr['annotation_id'] or '-'} | title={thr['title']!r} | updated={thr['updated_at']}"
            )
        return

    if args.command == "trace":
        try:
            with AgentStore(args.db) as store:
                run = store.get_run(args.run_id)
        except KeyError as exc:
            raise SystemExit(str(exc)) from None
        if args.json:
            print(json.dumps(run, ensure_ascii=False, indent=2))
            return
        print(
            f"run_id={run['run_id']} | thread_id={run['thread_id']} | status={run['status']} | "
            f"resolved_question={run['resolved_question']!r}"
        )
        if run.get("error"):
            print(f"error: {run['error']}")
        for idx, step in enumerate(run.get("trace", []), start=1):
            print(f"  {idx}. {step['tool_name']}({step.get('args', {})}) -> ok={step['ok']} | {step['summary']}")
        return

    if args.command == "interrupt-run":
        try:
            with AgentStore(args.db) as store:
                run = store.interrupt_run(args.run_id, error=args.error)
        except (KeyError, ValueError) as exc:
            raise SystemExit(str(exc)) from None
        if args.json:
            print(json.dumps(run, ensure_ascii=False, indent=2))
            return
        print(f"已将运行轮次 {run['run_id']} 标记为 {run['status']}（error={run['error']}）。")
        return

    # ask 子命令
    if not args.question.strip():
        parser.error("问题不能为空。")
    has_page = args.page is not None
    has_bbox = args.bbox is not None
    if has_page != has_bbox:
        parser.error("--page 与 --bbox 必须同时提供。")
    if args.thread_id and args.annotation_id:
        parser.error("--thread-id 与 --annotation-id 不能同时指定。")
    if has_page and (args.thread_id or args.annotation_id):
        parser.error("新建选区标签（--page/--bbox）不能与续聊参数（--thread-id/--annotation-id）同时使用。")

    region: Region | None = None
    if has_page and has_bbox:
        try:
            region = Region(pdf_page=args.page, bbox=parse_bbox_arg(args.bbox))
        except ValueError as exc:
            parser.error(str(exc))

    try:
        budget = RunBudget(
            max_steps=args.max_steps,
            max_images=args.max_images,
            max_parents=args.max_parents,
            max_tool_calls=args.max_tool_calls,
        )
    except ValueError as exc:
        parser.error(str(exc))

    use_kb = args.use_zilliz or args.zilliz_uri is not None
    if not use_kb and args.mineru is None:
        parser.error("未使用 Zilliz 知识库（--use-zilliz / --zilliz-uri）时必须提供 --mineru。")
    if use_kb and args.mineru is None and not args.paper_id:
        parser.error("使用 Zilliz 知识库且省略 --mineru 时必须提供 --paper-id。")

    try:
        with ExitStack() as stack:
            vlm_client, planner, reflector, answerer = create_default_callers_from_env(args.env_file)
            stack.enter_context(vlm_client)
            if use_kb:
                document, paper_id, index = _open_kb_paper_view(
                    paper_id=args.paper_id,
                    mineru_dir=args.mineru,
                    zilliz_uri=args.zilliz_uri,
                    zilliz_token=args.zilliz_token,
                    collection_name=args.collection,
                    meta_db_path=args.meta_db,
                    use_vector=args.vector,
                    env_file=args.env_file,
                    stack=stack,
                )
            else:
                assert args.mineru is not None
                document = MinerUDocument(args.mineru)
                paper_id = args.paper_id or document.directory.name
                index = _load_or_build_visual_index(
                    document=document,
                    paper_id=paper_id,
                    index_dir=args.index_dir,
                    enrichment_path=args.enrichment,
                    use_vector=args.vector,
                    env_file=args.env_file,
                    stack=stack,
                )
            store = stack.enter_context(AgentStore(args.db))
            service = PaperAgentService(
                document,
                index,
                store,
                planner=planner,
                reflector=reflector,
                answerer=answerer,
                paper_id=paper_id,
                parents=index.parents,
                budget=budget,
            )
            print(
                f"将使用 .env 中配置的模型执行 Agent 问答（预算：max_steps={budget.max_steps}, "
                f"max_images={budget.max_images}, max_tool_calls={budget.max_tool_calls}），可能计费。",
                file=sys.stderr,
            )
            if region is not None:
                result = service.ask_with_selection(
                    args.question,
                    region,
                    selected_text=args.selected_text,
                    note=args.note,
                    title=args.title,
                )
            elif args.annotation_id:
                opened = service.open_annotation(args.annotation_id)
                result = service.ask_in_thread(opened["thread_id"], args.question)
            elif args.thread_id:
                result = service.ask_in_thread(args.thread_id, args.question)
            else:
                result = service.ask_new_thread(args.question, title=args.title)
    except (APIError, KeyError, RuntimeError, ValueError) as exc:
        raise SystemExit(f"Agent 执行失败：{type(exc).__name__}: {exc}") from None

    _print_ask_result(result, as_json=args.json)


if __name__ == "__main__":
    main()

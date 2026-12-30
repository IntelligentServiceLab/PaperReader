"""Agent 上下文与工作记忆管理：证据去重归并、Epoch 纪元压缩、KV Cache 前缀与多模态消息组装。"""

from __future__ import annotations

from dataclasses import replace
from pathlib import Path
import re
from typing import Any

from ..answer_schema import (
    AnswerContext,
    AvailableObject,
    CalculationRecord,
    ContextItem,
    ImageRef,
    ParentContext,
    SentImage,
    SubQuery,
)
from ..object_enrich import _encode_image_data_url
from ..rag_answer import AnswerCaller
from .llm_runtime import (
    _LLM_STAGE,
    _THINKING_MODE,
    _TOKEN_EMITTER,
    _invoke_guarded_caller,
)
from .model_limits import (
    DEFAULT_CONTEXT_WINDOW_TOKENS,
    compute_compact_threshold,
)
from .prompts import (
    _COMPACT_SYSTEM_PROMPT,
    _PAPER_QA_SYSTEM_PROMPT,
    _build_shared_system_prompt,
)
from .spatial import build_citation_targets

# 取消按轮次强制压缩（避免短对话无谓失效 KV 前缀缓存）；
# 改为仅按模型真实上下文窗口 85% 软水位线 + 多模态累计图片安全上限触发压缩。
_EPOCH_MAX_IMAGES = 12
_EPOCH_MAX_PROMPT_TOKENS = compute_compact_threshold(DEFAULT_CONTEXT_WINDOW_TOKENS)
_PARENT_PLACEHOLDER_RE = re.compile(r"\[…已见\s*\[E\d+\]\s*原文…\]")


def _normalize_query_key(query: str) -> str:
    """将检索查询规范化为去空白小写键，用于跨步重复搜索去重。

    参数：
        query：待规范化的自然语言查询字符串。
    """
    return re.sub(r"\s+", "", query).casefold()


def _clean_str_list(values: Any, *, max_items: int | None = None) -> list[str]:
    """将任意输入规范化为去重后的非空字符串列表。

    参数：
        values：待规范化的列表或可迭代对象。
        max_items：可选最大保留条数；为 None 时不截断。
    """
    if not isinstance(values, (list, tuple)):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for item in values:
        if not isinstance(item, str):
            continue
        cleaned = item.strip()
        if not cleaned or cleaned in seen:
            continue
        seen.add(cleaned)
        out.append(cleaned)
        if max_items is not None and len(out) >= max_items:
            break
    return out


def _filter_parent_ids(values: Any) -> list[str]:
    """仅保留合法的父块 ID（含 `:parent:`），过滤误填的块 ID（如 `p6-b114`）。

    参数：
        values：模型规划输出的候选父块 ID 列表。
    """
    return [pid for pid in _clean_str_list(values) if ":parent:" in pid]


def _clean_sub_queries(values: Any, *, max_items: int | None = None) -> list[SubQuery]:
    """将规划/反思输出的 sub_queries 规范化为去重后的 `SubQuery` 列表。

    同时兼容新格式对象字典、旧格式纯字符串（自动补空 BM25 查询）与已构造的 `SubQuery`。

    参数：
        values：待规范化的列表或可迭代对象。
        max_items：可选最大保留条数；为 None 时不截断。
    """
    if not isinstance(values, (list, tuple)):
        return []
    out: list[SubQuery] = []
    seen: set[str] = set()
    for item in values:
        if isinstance(item, str):
            query = item.strip()
            bm25_query = ""
        elif isinstance(item, SubQuery):
            query = item.query.strip()
            bm25_query = item.bm25_query.strip()
        elif isinstance(item, dict):
            query = str(item.get("query") or "").strip()
            bm25_query = str(item.get("bm25_query") or "").strip()
        else:
            continue
        if not query:
            continue
        candidate = SubQuery(query=query, bm25_query=bm25_query)
        if candidate.dedup_key in seen:
            continue
        seen.add(candidate.dedup_key)
        out.append(candidate)
        if max_items is not None and len(out) >= max_items:
            break
    return out


def _sub_query_dedup_key(item: SubQuery) -> str:
    """返回结构化子查询的跨步去重键。

    参数：
        item：包含 `query` 与可选 `bm25_query` 的子查询对象。
    """
    return item.dedup_key


def _compact_history(history: list[dict[str, Any]], *, max_messages: int = 8) -> list[dict[str, str]]:
    """裁剪近期会话历史为轻量角色+正文摘要列表，控制提示词长度。

    参数：
        history：会话历史消息列表。
        max_messages：最多保留的最近消息条数，默认 8 条。
    """
    trimmed = history[-max_messages:] if max_messages > 0 else []
    result: list[dict[str, str]] = []
    for msg in trimmed:
        role = msg.get("role")
        content = (msg.get("content") or "").strip()
        if role in ("user", "assistant") and content:
            result.append({"role": role, "content": content[:800]})
    return result


def _evidence_dedup_key(item: ContextItem) -> str:
    """返回单条证据的稳定去重键，统一委托给 `ContextItem.uid`。

    参数：
        item：证据条目，按对象 ID、子块 ID 或来源块 ID 依次降级。
    """
    return item.uid


def _merge_evidence(
    existing: list[ContextItem],
    incoming: list[ContextItem],
) -> list[ContextItem]:
    """按稳定身份键合并去重检索证据列表，保持首次出现顺序。

    参数：
        existing：已有证据列表。
        incoming：本轮新检索到的证据列表。
    """
    merged = [replace(item) for item in existing]
    seen = {item.uid for item in merged}
    for item in incoming:
        if item.uid in seen:
            continue
        seen.add(item.uid)
        merged.append(replace(item))
    return merged


def _merge_parent_contexts(
    existing: list[ParentContext],
    incoming: list[ParentContext],
) -> list[ParentContext]:
    """按 parent_id 合并去重父块上下文，并合并其下的 related_objects。

    参数：
        existing：已有父块上下文列表。
        incoming：本轮新获取的父块上下文列表。
    """
    merged = [replace(item, related_objects=list(item.related_objects)) for item in existing]
    by_id = {item.parent_id: item for item in merged}

    for item in incoming:
        target = by_id.get(item.parent_id)
        if target is None:
            copy_item = replace(item, related_objects=list(item.related_objects))
            merged.append(copy_item)
            by_id[item.parent_id] = copy_item
            continue
        if not target.text and item.text:
            target.text = item.text
        if not target.pdf_pages and item.pdf_pages:
            target.pdf_pages = list(item.pdf_pages)
        seen_rel = {obj.uid for obj in target.related_objects}
        for obj in item.related_objects:
            if obj.uid in seen_rel:
                continue
            seen_rel.add(obj.uid)
            target.related_objects.append(obj)

    return merged


def _merge_available_objects(
    existing: list[AvailableObject],
    incoming: list[AvailableObject],
) -> list[AvailableObject]:
    """按 object_id 合并去重可供按需读图的对象元数据列表。

    参数：
        existing：已有候选对象列表。
        incoming：本轮新发现的候选对象列表。
    """
    merged = [replace(item) for item in existing]
    seen = {item.object_id for item in merged}
    for item in incoming:
        if item.object_id in seen:
            continue
        seen.add(item.object_id)
        merged.append(replace(item))
    return merged


def _merge_inspected_images(
    existing: list[ContextItem],
    incoming: list[ContextItem],
) -> list[ContextItem]:
    """按对象 ID 合并去重已通过 inspect_visual 批准查看的对象记录。

    参数：
        existing：此前已批准查看的对象记录列表。
        incoming：本轮 inspect_visual 返回的对象记录列表。
    """
    merged = [replace(item) for item in existing]
    seen = {item.uid for item in merged}
    for item in incoming:
        if item.uid in seen:
            continue
        seen.add(item.uid)
        merged.append(replace(item))
    return merged


def _new_epoch_state(epoch_index: int = 1, summary: str = "") -> dict[str, Any]:
    """构造一个干净的 Append-Only 会话上下文纪元状态字典。

    参数：
        epoch_index：当前纪元序号（从 1 开始递增）。
        summary：可选的前序纪元结构化工作记忆摘要；非空时自动作为新纪元开场上下文。
    """
    cleaned_summary = (summary or "").strip()
    seed_messages: list[dict[str, Any]] = []
    if cleaned_summary:
        seed_messages = [
            {
                "role": "user",
                "text": f"=== 前序对话工作记忆摘要（第 {max(1, epoch_index - 1)} 纪元）===\n{cleaned_summary}",
                "images": [],
            },
            {
                "role": "assistant",
                "text": "已了解前序讨论的核心结论、符号定义与已查图表线索，请继续提问。",
                "images": [],
            },
        ]
    return {
        "epoch_index": int(epoch_index),
        "turns": 0,
        "image_count": 0,
        "last_prompt_tokens": 0,
        "next_e_index": 1,
        "next_r_index": 1,
        "summary": cleaned_summary,
        "seen_evidence": {},
        "seen_related": {},
        "seen_image_ids": [],
        "image_last_seen": {},
        "citation_targets": {},
        "messages": seed_messages,
    }


def _should_compact_epoch(
    epoch_state: dict[str, Any],
    *,
    incoming_new_images: int = 0,
    max_images: int = _EPOCH_MAX_IMAGES,
    max_prompt_tokens: int = _EPOCH_MAX_PROMPT_TOKENS,
) -> bool:
    """判断当前会话纪元是否达到自动压缩水位线（输入 Token 软水位或累计图片安全上限）。

    说明：已移除按对话轮次强制压缩的限制，防止短对话频繁重置 KV 前缀缓存。

    参数：
        epoch_state：当前纪元状态字典。
        incoming_new_images：本轮即将新增发送的裁图/贴图数量。
        max_images：单纪元累计最大图片数，默认 `_EPOCH_MAX_IMAGES`。
        max_prompt_tokens：单纪元上一轮最大 `prompt_tokens` 软水位线，默认按 128k 的 85% 计算。
    """
    turns = int(epoch_state.get("turns") or 0)
    if turns <= 0:
        return False
    if int(epoch_state.get("last_prompt_tokens") or 0) >= max_prompt_tokens:
        return True
    existing_images = int(epoch_state.get("image_count") or 0)
    if existing_images > 0 and (existing_images + incoming_new_images) > max_images:
        return True
    return False


def _fallback_epoch_summary(epoch_state: dict[str, Any]) -> str:
    """当摘要模型调用失败时，基于当前纪元对话记录生成确定性兜底摘要。

    参数：
        epoch_state：待压缩的旧纪元状态字典。
    """
    lines: list[str] = []
    for msg in (epoch_state.get("messages") or [])[-6:]:
        role = "用户" if msg.get("role") == "user" else "助手"
        text = (msg.get("text") or "").strip()
        if not text:
            continue
        if role == "用户":
            marker = "用户问题："
            idx = text.rfind(marker)
            snippet = text[idx:].strip()[:240] if idx != -1 else text[-240:]
        else:
            snippet = text[:320]
        lines.append(f"- {role}：{snippet}")
    seen_imgs = list(epoch_state.get("seen_image_ids") or [])
    if seen_imgs:
        lines.append(f"- 已查看图表对象：{', '.join(seen_imgs)}")
    return "\n".join(lines) or "前序对话已归档。"


def compact_thread_epoch(
    epoch_state: dict[str, Any],
    *,
    answerer: AnswerCaller,
    paper_static_prefix: str = "",
) -> dict[str, Any]:
    """将旧纪元的多轮对话与多图状态压缩为结构化工作记忆摘要，并开启新的 Append-Only 纪元。

    参数：
        epoch_state：待压缩的旧纪元状态字典。
        answerer：用于生成结构化摘要的回答模型回调（自动关闭思考模式与流式输出）。
        paper_static_prefix：当前论文的共享静态前缀，复用 KV 缓存。

    返回：
        已初始化工作记忆摘要的新纪元状态字典（旧 base64 图片全部释放）。
    """
    next_epoch_idx = int(epoch_state.get("epoch_index") or 1) + 1
    prior_messages = list(epoch_state.get("messages") or [])
    if not prior_messages:
        return _new_epoch_state(epoch_index=next_epoch_idx, summary="")

    transcript_lines: list[str] = []
    for msg in prior_messages:
        role = msg.get("role")
        text = (msg.get("text") or "").strip()
        if not text:
            continue
        if role == "user":
            marker = "用户问题："
            idx = text.rfind(marker)
            q_part = text[idx:].strip()[:400] if idx != -1 else text[-400:]
            img_labels = [img.get("label", "") for img in (msg.get("images") or []) if img.get("label")]
            extra = f"（附带裁图：{'; '.join(img_labels)}）" if img_labels else ""
            transcript_lines.append(f"用户：{q_part}{extra}")
        else:
            transcript_lines.append(f"助手：{text[:800]}")

    seen_imgs = list(epoch_state.get("seen_image_ids") or [])
    if seen_imgs:
        transcript_lines.append(f"本纪元已核查的对象 object_id：{', '.join(seen_imgs)}")

    shared_system = _build_shared_system_prompt(paper_static_prefix)
    compact_user = f"{_COMPACT_SYSTEM_PROMPT}\n\n=== 待压缩的历史对话 ===\n" + "\n".join(transcript_lines)
    compact_messages: list[dict[str, Any]] = [
        {"role": "system", "content": shared_system},
        {"role": "user", "content": [{"type": "text", "text": compact_user}]},
    ]

    # 压缩阶段关闭思考模式且不向前端推送流式正文 token。
    t_stage = _LLM_STAGE.set("compact")
    t_think = _THINKING_MODE.set(False)
    t_tok = _TOKEN_EMITTER.set(None)
    try:
        summary_text = _invoke_guarded_caller(answerer, compact_messages).strip()
    except Exception:
        summary_text = ""
    finally:
        _TOKEN_EMITTER.reset(t_tok)
        _THINKING_MODE.reset(t_think)
        _LLM_STAGE.reset(t_stage)

    if not summary_text:
        summary_text = _fallback_epoch_summary(epoch_state)
    return _new_epoch_state(epoch_index=next_epoch_idx, summary=summary_text)


def _materialize_epoch_messages(epoch_messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """将持久化的纪元消息列表（仅含本地裁图路径）还原为 OpenAI 兼容多模态消息列表。

    参数：
        epoch_messages：纪元状态中保存的 `messages` 列表。
    """
    out: list[dict[str, Any]] = []
    for msg in epoch_messages:
        role = msg.get("role")
        text = str(msg.get("text") or "")
        if role == "assistant":
            out.append({"role": "assistant", "content": text})
            continue
        if role == "user":
            parts: list[dict[str, Any]] = [{"type": "text", "text": text}]
            for img in msg.get("images") or []:
                raw_path = img.get("path")
                if not raw_path:
                    continue
                path = Path(raw_path)
                if path.is_file():
                    parts.append({"type": "text", "text": str(img.get("label") or "")})
                    parts.append(
                        {"type": "image_url", "image_url": {"url": _encode_image_data_url(path)}}
                    )
            out.append({"role": "user", "content": parts})
    return out


def _build_incremental_context(
    evidence: list[ContextItem],
    parent_contexts: list[ParentContext],
    inspected_images: list[ContextItem],
    epoch_state: dict[str, Any],
    *,
    force_image_ids: set[str] | None = None,
) -> tuple[AnswerContext, list[str], dict[str, Any]]:
    """基于当前纪元状态执行跨轮增量去重与单调引用编号，避免重复灌入已有正文与裁图。

    参数：
        evidence：本轮累计去重后的检索证据列表。
        parent_contexts：本轮累计去重后的父块上下文列表。
        inspected_images：本轮通过 `inspect_visual` 批准查看的对象记录列表。
        epoch_state：当前会话活跃的纪元状态字典（该字典会落盘为 JSON，故保持纯字典）。
        force_image_ids：可选强制重发裁图的对象 ID 集合（如用户本轮携带新选区追问已看过的图表时，
            仅在末尾追加新图以保留前序 KV 缓存，同时确保模型本轮能重新看到目标图像）。

    返回：
        三元组 `(delta_context, reused_citation_ids, updated_meta)`，其中 `delta_context`
        仅包含本轮新增或首次看图的条目，`updated_meta` 包含更新后的映射、计数与全纪元 `citation_targets`。
    """
    seen_evidence: dict[str, str] = dict(epoch_state.get("seen_evidence") or {})
    seen_related: dict[str, str] = dict(epoch_state.get("seen_related") or {})
    seen_image_ids: set[str] = set(epoch_state.get("seen_image_ids") or [])
    forced_ids: set[str] = set(force_image_ids or ())
    next_e = int(epoch_state.get("next_e_index") or 1)
    next_r = int(epoch_state.get("next_r_index") or 1)

    approved_by_id: dict[str, ContextItem] = {}
    for rec in inspected_images:
        if rec.object_id:
            approved_by_id[rec.object_id] = rec

    reused_ids: list[str] = []
    seen_reused: set[str] = set()
    delta_evidence: list[ContextItem] = []
    present_object_ids: set[str] = set()
    evidence_object_ids: set[str] = set()

    for raw in evidence:
        item = replace(raw, image=None)
        key = item.uid
        oid = item.object_id or item.child_id
        is_visual = item.is_visual and bool(oid)
        if is_visual and oid:
            present_object_ids.add(oid)
            evidence_object_ids.add(oid)

        if key in seen_evidence:
            existing_cid = seen_evidence[key]
            # 若该视觉对象上轮仅以文本出现、本轮首次批准看图，或本轮被用户新选区强制要求重看，则以原编号补充发送裁图。
            approved = approved_by_id.get(oid) if (is_visual and oid) else None
            should_reattach = bool(oid and oid in forced_ids)
            if approved and approved.image_path and (oid not in seen_image_ids or should_reattach):
                delta_evidence.append(
                    replace(item, citation_id=existing_cid, image=ImageRef(path=approved.image_path))
                )
            else:
                if existing_cid not in seen_reused:
                    seen_reused.add(existing_cid)
                    reused_ids.append(existing_cid)
            continue

        cid = f"E{next_e}"
        next_e += 1
        seen_evidence[key] = cid
        item = replace(item, citation_id=cid)
        if is_visual and oid:
            approved = approved_by_id.get(oid)
            should_reattach = oid in forced_ids
            if approved and approved.image_path and (oid not in seen_image_ids or should_reattach):
                item = replace(item, image=ImageRef(path=approved.image_path))
        delta_evidence.append(item)

    delta_parents: list[ParentContext] = []
    for raw_parent in parent_contexts:
        rel_out: list[ContextItem] = []
        for raw_obj in raw_parent.related_objects:
            obj = replace(raw_obj, image=None)
            oid = obj.object_id or obj.child_id
            if oid and oid in evidence_object_ids:
                continue
            obj_key = obj.uid
            if obj_key in seen_evidence:
                existing_cid = seen_evidence[obj_key]
                if existing_cid not in seen_reused:
                    seen_reused.add(existing_cid)
                    reused_ids.append(existing_cid)
                continue
            if oid and oid in seen_related:
                existing_rcid = seen_related[oid]
                approved = approved_by_id.get(oid)
                should_reattach = oid in forced_ids
                if approved and approved.image_path and (oid not in seen_image_ids or should_reattach):
                    rel_out.append(
                        replace(
                            obj,
                            citation_id=existing_rcid,
                            image=ImageRef(path=approved.image_path),
                        )
                    )
                elif existing_rcid not in seen_reused:
                    seen_reused.add(existing_rcid)
                    reused_ids.append(existing_rcid)
                continue

            rcid = f"R{next_r}"
            next_r += 1
            obj = replace(obj, citation_id=rcid)
            if oid:
                seen_related[oid] = rcid
                present_object_ids.add(oid)
                approved = approved_by_id.get(oid)
                should_reattach = oid in forced_ids
                if approved and approved.image_path and (oid not in seen_image_ids or should_reattach):
                    obj = replace(obj, image=ImageRef(path=approved.image_path))
            rel_out.append(obj)
        delta_parents.append(replace(raw_parent, related_objects=rel_out))

    for rec in inspected_images:
        oid = rec.object_id
        if not oid or oid in present_object_ids:
            continue
        present_object_ids.add(oid)
        key = f"obj:{oid}"
        should_reattach = oid in forced_ids
        if key in seen_evidence:
            existing_cid = seen_evidence[key]
            if (oid not in seen_image_ids or should_reattach) and rec.image_path:
                delta_evidence.append(
                    replace(
                        rec,
                        child_id=oid,
                        citation_id=existing_cid,
                        image=ImageRef(path=rec.image_path),
                    )
                )
            elif existing_cid not in seen_reused:
                seen_reused.add(existing_cid)
                reused_ids.append(existing_cid)
            continue

        cid = f"E{next_e}"
        next_e += 1
        seen_evidence[key] = cid
        image = (
            ImageRef(path=rec.image_path)
            if rec.image_path and (oid not in seen_image_ids or should_reattach)
            else None
        )
        delta_evidence.append(replace(rec, child_id=oid, citation_id=cid, image=image))

    delta_context = AnswerContext(evidence=delta_evidence, parent_contexts=delta_parents)
    delta_targets = build_citation_targets(delta_context)
    merged_targets = dict(epoch_state.get("citation_targets") or {})
    merged_targets.update(delta_targets)

    updated_meta = {
        "next_e_index": next_e,
        "next_r_index": next_r,
        "seen_evidence": seen_evidence,
        "seen_related": seen_related,
        "seen_image_ids": seen_image_ids,
        "citation_targets": merged_targets,
        "allowed_ids": list(merged_targets.keys()),
    }
    return delta_context, reused_ids, updated_meta


def _build_normalized_context(
    evidence: list[ContextItem],
    parent_contexts: list[ParentContext],
    inspected_images: list[ContextItem],
) -> AnswerContext:
    """统一重排 E1.. / R1.. 引用编号，并严格按 inspect_visual 批准清单挂载裁图。

    参数：
        evidence：累计去重后的检索证据列表。
        parent_contexts：累计去重后的父块上下文列表。
        inspected_images：通过 `inspect_visual` 已批准查看的对象记录列表。

    返回：
        重新编号后的 `AnswerContext`。
    """
    approved_by_id: dict[str, ContextItem] = {}
    for rec in inspected_images:
        if rec.object_id:
            approved_by_id[rec.object_id] = rec

    present_object_ids: set[str] = set()
    normalized_evidence: list[ContextItem] = []

    for raw in evidence:
        item = replace(raw, image=None)
        oid = item.object_id or item.child_id
        if item.is_visual and oid:
            present_object_ids.add(oid)
            approved = approved_by_id.get(oid)
            if approved and approved.image_path:
                item = replace(item, image=ImageRef(path=approved.image_path))
        normalized_evidence.append(item)

    evidence_object_ids = set(present_object_ids)
    normalized_parents: list[ParentContext] = []
    for raw_parent in parent_contexts:
        rel_out: list[ContextItem] = []
        for raw_obj in raw_parent.related_objects:
            obj = replace(raw_obj, image=None)
            oid = obj.object_id or obj.child_id
            if oid and oid in evidence_object_ids:
                # 已作为直接证据获得 E* 编号的对象不再重复编为 R*，避免模型同时引用 [E1][R1]。
                continue
            if oid:
                present_object_ids.add(oid)
                approved = approved_by_id.get(oid)
                if approved and approved.image_path:
                    obj = replace(obj, image=ImageRef(path=approved.image_path))
            rel_out.append(obj)
        normalized_parents.append(replace(raw_parent, related_objects=rel_out))

    for rec in inspected_images:
        oid = rec.object_id
        if not oid or oid in present_object_ids:
            continue
        present_object_ids.add(oid)
        image = ImageRef(path=rec.image_path) if rec.image_path else None
        normalized_evidence.append(replace(rec, child_id=oid, image=image))

    normalized_evidence = [
        replace(item, citation_id=f"E{index}")
        for index, item in enumerate(normalized_evidence, start=1)
    ]

    return AnswerContext(evidence=normalized_evidence, parent_contexts=normalized_parents)


def _build_paper_static_prefix(document: Any, paper_id: str) -> str:
    """从 MinerU 文档提取确定性的论文固定前缀（标题目录 + 摘要 + 导言概览），用于最大化模型前缀缓存命中。

    参数：
        document：当前论文的 `MinerUDocument` 实例。
        paper_id：当前论文标识。
    """
    blocks = getattr(document, "blocks", None)
    if not isinstance(blocks, list) or not blocks:
        return ""

    toc_lines: list[str] = []
    abstract_parts: list[str] = []
    abstract_chars = 0
    in_abstract = False
    early_paras: list[str] = []
    early_chars = 0

    for block in blocks:
        if not isinstance(block, dict) or block.get("type") != "text":
            continue
        text = (block.get("text") or "").strip()
        if not text:
            continue
        level = int(block.get("text_level") or 0)
        page = int(block.get("page_idx") or 0) + 1

        if level > 0:
            if len(toc_lines) < 40:
                indent = "  " * max(0, level - 1)
                toc_lines.append(f"{indent}- {text} (p.{page})")
            lowered = text.lower()
            if "摘要" in text or "abstract" in lowered:
                in_abstract = True
            elif in_abstract:
                in_abstract = False
            continue

        lowered = text.lower()
        if in_abstract or lowered.startswith("abstract") or text.startswith("摘要"):
            if abstract_chars < 2000:
                abstract_parts.append(text)
                abstract_chars += len(text)
            if in_abstract and ("关键词" in text or "keywords" in lowered or "key words" in lowered):
                in_abstract = False
        elif page <= 3 and early_chars < 2000 and len(early_paras) < 8:
            early_paras.append(text)
            early_chars += len(text)

    sections: list[str] = [f"=== 当前阅读论文固定背景（{paper_id}） ==="]
    if toc_lines:
        sections.append("目录结构：\n" + "\n".join(toc_lines))
    if abstract_parts:
        sections.append("论文摘要：\n" + "\n\n".join(abstract_parts))
    # 始终补充导言/前几页正文概览（去重摘要），确保共享前缀稳定超过模型商的 1024-token 缓存激活阈值。
    seen_abs = set(abstract_parts)
    unique_early = [p for p in early_paras if p not in seen_abs]
    if unique_early:
        sections.append("导言与前文概览：\n" + "\n\n".join(unique_early))
    return "\n\n".join(sections) if (toc_lines or abstract_parts or unique_early) else ""


def _dedup_parent_text(
    parent_text: str,
    matched_children: list[tuple[str, str]],
) -> str | None:
    """从父块正文中剔除已在 [E*] 证据里完整展示过的子块文本，避免同一原文重复灌入模型。

    参数：
        parent_text：父块完整正文字符串。
        matched_children：属于该父块（或包含在其中）的 `(citation_id, text)` 列表。

    返回：
        去重后仍包含实质性新增上下文的文本；若父块正文已完全被 [E*] 覆盖，则返回 None。
    """
    raw = (parent_text or "").strip()
    if not raw:
        return None
    if not matched_children:
        return raw

    deduped = raw
    replaced_any = False
    # 按文本长度降序替换，防止短片段误抢先替换长片段内部的子串。
    for cid, child_text in sorted(matched_children, key=lambda pair: len(pair[1]), reverse=True):
        snippet = (child_text or "").strip()
        if len(snippet) < 20:
            continue
        if snippet in deduped:
            deduped = deduped.replace(snippet, f"[…已见 [{cid}] 原文…]", 1)
            replaced_any = True

    if not replaced_any:
        return raw

    deduped = re.sub(r"\n{3,}", "\n\n", deduped).strip()
    residual = _PARENT_PLACEHOLDER_RE.sub("", deduped)
    residual = re.sub(r"\s+", "", residual)
    if len(residual) < 15:
        return None
    return deduped


def _build_paper_qa_messages(
    *,
    question: str,
    resolved_question: str,
    history: list[dict[str, Any]],
    origin_anchor: dict[str, Any] | None,
    origin_anchors: list[dict[str, Any]] | None = None,
    normalized_context: AnswerContext,
    calculations: list[CalculationRecord],
    paper_static_prefix: str = "",
    complexity: str = "complex",
    reused_citation_ids: list[str] | None = None,
    include_history: bool = True,
    prior_epoch_messages: list[dict[str, Any]] | None = None,
    user_images: list[dict[str, Any]] | None = None,
    region_crops: dict[str, Any] | None = None,
) -> tuple[list[dict[str, Any]], list[str], list[SentImage]]:
    """将多轮上下文、标准化证据、批准裁图和确定性计算结果拼装为前缀缓存友好的多模态消息。

    参数：
        question：用户本轮原始提问。
        resolved_question：经指代消解后的独立问题。
        history：近期会话历史消息列表（仅在无 Append-Only 纪元前序消息时拼入文本摘要）。
        origin_anchor：可选的文档选区锚点字典（该字典直接发给模型，故保持 JSON 形态）。
        normalized_context：`_build_normalized_context()` 或 `_build_incremental_context()` 产出的证据包。
        calculations：`safe_calculate` 产出的确定性计算记录列表。
        paper_static_prefix：当前论文的固定目录与摘要前缀，用于提升前缀缓存命中率。
        complexity：问题复杂度（`"simple"` 或 `"complex"`），用于控制作答篇幅与详略策略。
        reused_citation_ids：本轮命中但已在上文纪元消息中展示过的引用编号列表。
        include_history：是否将 `history` 文本摘要拼入当前 `user` 消息，默认 True。
        prior_epoch_messages：可选的当前纪元前序 Append-Only 消息列表（按顺序置于 `system` 与本轮 `user` 之间）。

    返回：
        三元组 `(messages, allowed_citation_ids, sent_images)`。
    """
    allowed_ids: list[str] = []
    sent_images: list[SentImage] = []
    seen_image_paths: set[str] = set()
    image_parts: list[tuple[str, Path]] = []

    def _register_image(
        cid: str,
        kind: str,
        pdf_pages: list[int],
        image: ImageRef | None,
        object_id: str | None = None,
    ) -> bool:
        """校验已批准裁图文件存在后登记为待发送图片，按绝对路径去重。

        参数：
            cid：该对象对应的引用编号（如 E1 或 R1）。
            kind：对象类型（figure、table 或 formula）。
            pdf_pages：1-based PDF 页码列表。
            image：包含本地裁图路径的引用或 None。
            object_id：可选对象 ID，写入审计清单便于追溯。
        """
        if image is None or not image.path:
            return False
        path = Path(image.path)
        resolved = str(path.resolve())
        if not path.is_file() or resolved in seen_image_paths:
            return False
        seen_image_paths.add(resolved)
        page_label = ",".join(str(p) for p in pdf_pages) if pdf_pages else "?"
        label = f"以下官方裁图对应 [{cid}]（{kind}，PDF 第 {page_label} 页）："
        image_parts.append((label, path))
        sent_images.append(
            SentImage(
                citation_id=cid,
                kind=kind,
                pdf_pages=list(pdf_pages),
                path=resolved,
                object_id=object_id,
                label=label,
            )
        )
        return True

    text_sections: list[str] = []

    if include_history:
        compact_hist = _compact_history(history, max_messages=6)
        if compact_hist:
            hist_lines = [
                f"- {'用户' if item['role'] == 'user' else '助手'}：{item['content']}"
                for item in compact_hist
            ]
            text_sections.append("=== 近期对话上下文 ===\n" + "\n".join(hist_lines))

    if origin_anchors and len(origin_anchors) >= 2:
        multi_lines: list[str] = []
        for idx, anchor_item in enumerate(origin_anchors, start=1):
            if not isinstance(anchor_item, dict):
                continue
            raw_ridx = anchor_item.get("region_index")
            ridx = (
                raw_ridx
                if isinstance(raw_ridx, int) and not isinstance(raw_ridx, bool) and raw_ridx >= 1
                else idx
            )
            parts: list[str] = []
            region = anchor_item.get("region") or {}
            if region.get("pdf_page"):
                parts.append(f"位置：PDF 第 {region['pdf_page']} 页，bbox={region.get('bbox')}")
            if anchor_item.get("selected_text"):
                parts.append(f"划选原文：{anchor_item['selected_text']}")
            matched_objs = anchor_item.get("matched_objects") or []
            if matched_objs:
                obj_desc = ", ".join(
                    f"{obj.get('object_id')}({obj.get('kind')})" for obj in matched_objs
                )
                parts.append(f"命中对象：{obj_desc}")
            if parts:
                multi_lines.append(f"[选区 #{ridx}] " + "；".join(parts))
        if multi_lines:
            text_sections.append(
                f"=== 用户文档多选区线索（共 {len(multi_lines)} 处）===\n" + "\n".join(multi_lines)
            )
    elif origin_anchor:
        anchor_lines: list[str] = []
        region = origin_anchor.get("region") or {}
        if region.get("pdf_page"):
            anchor_lines.append(f"选区位置：PDF 第 {region['pdf_page']} 页，bbox={region.get('bbox')}")
        if origin_anchor.get("selected_text"):
            anchor_lines.append(f"划选原文：{origin_anchor['selected_text']}")
        matched_objs = origin_anchor.get("matched_objects") or []
        if matched_objs:
            obj_desc = ", ".join(
                f"{obj.get('object_id')}({obj.get('kind')})" for obj in matched_objs
            )
            anchor_lines.append(f"选区命中的对象：{obj_desc}")
        if anchor_lines:
            text_sections.append("=== 用户文档选区线索 ===\n" + "\n".join(anchor_lines))

    if reused_citation_ids:
        reused_str = "、".join(f"[{cid}]" for cid in reused_citation_ids)
        text_sections.append(
            f"=== 上文已复用证据 ===\n本轮检索同时命中了上文已有证据：{reused_str}（正文与已看裁图均见前序消息，可直接引用）。"
        )

    evidence_lines: list[str] = []
    text_evidence_by_parent: dict[str, list[tuple[str, str]]] = {}
    all_text_evidence: list[tuple[str, str]] = []
    for item in normalized_context.evidence:
        if item.citation_id is None:
            raise ValueError(f"证据 {item.uid} 缺少引用编号，无法组装回答消息。")
        cid = item.citation_id
        allowed_ids.append(cid)
        pages = item.pages
        page_str = ",".join(str(p) for p in pages)
        if item.kind == "text":
            section = item.section or "正文"
            item_text = item.text or ""
            all_text_evidence.append((cid, item_text))
            if item.parent_id:
                text_evidence_by_parent.setdefault(item.parent_id, []).append((cid, item_text))
            evidence_lines.append(
                f"[{cid}]（正文，章节：{section}，PDF 第 {page_str} 页）\n{item_text}"
            )
            continue

        oid = item.object_id or item.child_id
        has_img = _register_image(cid, item.kind, pages, item.image, object_id=oid)
        header = f"[{cid}]（{item.kind}，PDF 第 {page_str} 页）"
        details: list[str] = []
        if item.caption_text:
            details.append(f"题注：{item.caption_text}")
        if has_img:
            details.append("已附带官方裁图，请直接查看下方对应图片。")
        else:
            fallback = item.latex or item.html or ""
            if fallback:
                details.append(f"（未附带裁图，解析文本参考）\n{fallback[:2500]}")
        evidence_lines.append(header + ("\n" + "\n".join(details) if details else ""))

    if evidence_lines:
        text_sections.append("=== 检索与查看命中的证据 ===\n" + "\n\n".join(evidence_lines))

    related_counter = 0
    parent_lines: list[str] = []
    for parent in normalized_context.parent_contexts:
        pid = parent.parent_id
        matched_children = text_evidence_by_parent.get(pid, []) if pid else []
        if not matched_children:
            matched_children = all_text_evidence
        deduped_parent_text = _dedup_parent_text(parent.text, matched_children)

        related_lines: list[str] = []
        for obj in parent.related_objects:
            related_counter += 1
            rcid = obj.citation_id or f"R{related_counter}"
            allowed_ids.append(rcid)
            pages = obj.pages
            page_str = ",".join(str(p) for p in pages)
            oid = obj.object_id or obj.child_id
            has_img = _register_image(rcid, obj.kind, pages, obj.image, object_id=oid)
            desc = f"[{rcid}]（同父块关联 {obj.kind}，PDF 第 {page_str} 页）"
            if obj.caption_text:
                desc += f" 题注：{obj.caption_text}"
            if has_img:
                desc += "（已附带官方裁图）"
            elif obj.latex or obj.html:
                raw = (obj.latex or obj.html or "")[:1500]
                desc += f"\n（未附带裁图，解析文本参考）{raw}"
            related_lines.append(desc)

        if deduped_parent_text is None and not related_lines:
            continue

        block_lines: list[str] = []
        if deduped_parent_text is not None:
            block_lines.append(f"父块 {pid} 补充上下文：\n{deduped_parent_text}")
        elif related_lines:
            block_lines.append(f"父块 {pid} 关联对象（正文已见上述证据）：")
        block_lines.extend(related_lines)
        parent_lines.append("\n".join(block_lines))

    if parent_lines:
        text_sections.append("=== 补充正文上下文与关联对象 ===\n" + "\n\n".join(parent_lines))

    ok_calcs = [item for item in calculations if item.ok and item.result is not None]
    if ok_calcs:
        calc_lines = [f"- {item.expression} = {item.result:g}" for item in ok_calcs]
        text_sections.append("=== 确定性计算器复算结果 ===\n" + "\n".join(calc_lines))

    valid_region_crops: list[tuple[str, Path]] = []
    has_multi_crop_items = False
    if isinstance(region_crops, dict):
        raw_items = region_crops.get("items")
        if isinstance(raw_items, list) and raw_items:
            has_multi_crop_items = True
            sorted_items: list[tuple[int, dict[str, Any]]] = []
            for idx, entry in enumerate(raw_items, start=1):
                if not isinstance(entry, dict):
                    continue
                raw_ridx = entry.get("region_index")
                ridx = (
                    raw_ridx
                    if isinstance(raw_ridx, int) and not isinstance(raw_ridx, bool) and raw_ridx >= 1
                    else idx
                )
                sorted_items.append((ridx, entry))
            sorted_items.sort(key=lambda pair: pair[0])
            for ridx, slot in sorted_items:
                raw_path = str(slot.get("abs_path") or slot.get("path") or "").strip()
                if not raw_path:
                    continue
                candidate = Path(raw_path)
                if candidate.is_file():
                    valid_region_crops.append(
                        (f"[当前论文选区 #{ridx} 高清局部裁图（Focus）]", candidate)
                    )
            # 若存在可选 context 仍允许附带，绝不再重复读取 focus 以免双发。
            context_slot = region_crops.get("context")
            if isinstance(context_slot, dict):
                raw_path = str(context_slot.get("abs_path") or context_slot.get("path") or "").strip()
                if raw_path:
                    candidate = Path(raw_path)
                    if candidate.is_file():
                        valid_region_crops.append(
                            ("[当前论文选区在整图中的位置参考（Context）]", candidate)
                        )
        else:
            crop_labels = (
                ("focus", "[当前论文选区高清局部裁图（Focus）]"),
                ("context", "[当前论文选区在整图中的位置参考（Context）]"),
            )
            for key, label in crop_labels:
                slot = region_crops.get(key)
                if not isinstance(slot, dict):
                    continue
                raw_path = str(slot.get("abs_path") or slot.get("path") or "").strip()
                if not raw_path:
                    continue
                candidate = Path(raw_path)
                if candidate.is_file():
                    valid_region_crops.append((label, candidate))

    if valid_region_crops:
        if has_multi_crop_items:
            text_sections.append(
                "=== 当前论文多选区高清裁图 ===\n"
                "用户本轮同时选中了多处论文区域并附带编号对应的局部高清裁图（见下方 [当前论文选区 #N 高清局部裁图（Focus）]）。"
                "请严格按选区编号 #1、#2… 对照裁图内容与已核查官方整图/正文证据作答，标注对应引用编号 [E*]/[R*]；"
                "注意区分选区裁图与用户额外上传的外部截图。"
            )
        else:
            text_sections.append(
                "=== 当前论文选区高清裁图 ===\n"
                "用户本轮已直接在 PDF 中框选目标区域并附带高清局部裁图（见下方 [当前论文选区高清局部裁图（Focus）]）。"
                "请优先紧扣裁图中的局部模块、文字、连线、公式或数值作答，并结合检索到的论文证据标注对应引用编号 [E*]/[R*]；"
                "注意区分该选区裁图与用户额外上传的外部截图。"
            )

    valid_user_images: list[tuple[str, Path]] = []
    for idx, item in enumerate(user_images or [], start=1):
        raw_path = ""
        if isinstance(item, dict):
            raw_path = str(item.get("abs_path") or item.get("path") or "").strip()
        elif isinstance(item, (str, Path)):
            raw_path = str(item).strip()
        if not raw_path:
            continue
        candidate = Path(raw_path)
        if candidate.is_file():
            valid_user_images.append((f"[用户上传图片 {idx}]", candidate))

    if valid_user_images and not valid_region_crops and not evidence_lines and not parent_lines and not ok_calcs:
        text_sections.append(
            "=== 检索结果 ===\n"
            "未在当前论文中检出与本轮问题直接相关的原文片段，请基于用户上传图片客观作答，"
            "并说明未在当前论文中检出对应片段，切勿编造论文引用编号。"
        )
    elif valid_user_images:
        text_sections.append(
            "=== 用户附带图片 ===\n"
            f"用户本轮同时附带了 {len(valid_user_images)} 张截图（见下方 [用户上传图片 N]），"
            "请结合论文官方证据与用户截图进行对照分析；注意区分论文官方引用编号 [E*]/[R*] 与用户截图。"
        )

    if complexity == "simple":
        text_sections.append(
            "【作答模式：简明直答（120~250字）】第一句直接用大白话正面定性回答；"
            "随后用 2~3 条去重核心要点讲清楚，同一事实只说一次；"
            "禁止拆成多级标题长报告，禁止对未问及的细节写免责声明。"
        )
    else:
        text_sections.append(
            "【作答模式：深度解析】结构清晰、分点有据，同一条事实全文只说一次；"
            "涉及对比、数值或公式时给出完整依据与复算结果；禁止对未问及的细节写免责声明。"
        )

    text_sections.append(f"用户问题：{question}")
    if resolved_question and resolved_question.strip() != question.strip():
        text_sections.append(f"指代消解后的问题：{resolved_question}")

    user_text = f"{_PAPER_QA_SYSTEM_PROMPT}\n\n" + "\n\n".join(text_sections)
    user_content: list[dict[str, Any]] = [{"type": "text", "text": user_text}]
    for label, path in image_parts:
        user_content.append({"type": "text", "text": label})
        user_content.append({"type": "image_url", "image_url": {"url": _encode_image_data_url(path)}})
    for label, path in valid_region_crops:
        user_content.append({"type": "text", "text": label})
        user_content.append({"type": "image_url", "image_url": {"url": _encode_image_data_url(path)}})
    for label, path in valid_user_images:
        user_content.append({"type": "text", "text": label})
        user_content.append({"type": "image_url", "image_url": {"url": _encode_image_data_url(path)}})

    shared_system = _build_shared_system_prompt(paper_static_prefix)

    messages: list[dict[str, Any]] = [{"role": "system", "content": shared_system}]
    if prior_epoch_messages:
        messages.extend(_materialize_epoch_messages(prior_epoch_messages))
    messages.append({"role": "user", "content": user_content})
    return messages, allowed_ids, sent_images

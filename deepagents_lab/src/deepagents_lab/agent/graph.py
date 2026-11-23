"""基于 LangGraph StateGraph 的可控多模态科研阅读状态机编排。"""

from collections.abc import Callable
import json
from pathlib import Path
import re
from typing import Any

from langgraph.graph import END, START, StateGraph
from openai import OpenAI

from ..object_enrich import _encode_image_data_url, _resolve_vlm_config
from ..rag_answer import AnswerCaller, make_vlm_answerer, verify_citations
from .spatial import build_citation_targets
from .state import AgentState, RunBudget, SelectionAnchor
from .store import AgentStore
from .tools import PaperToolchain

PlannerCaller = Callable[[dict[str, Any]], dict[str, Any]]
ReflectorCaller = Callable[[dict[str, Any]], dict[str, Any]]

_VALID_ROUTES = {"chitchat", "clarify", "paper_qa"}
_DEFAULT_CLARIFY_MESSAGE = (
    "您的问题中存在指代不够明确的地方，请补充说明具体指向论文中的哪一节、哪张图/表或哪段内容。"
)
_EMPTY_EVIDENCE_MESSAGE = "未在当前论文中检索到与该问题相关的证据片段，无法直接作答。"

_PLANNER_SYSTEM_PROMPT = (
    "你是科研论文阅读工作台的路由与查询规划助手。请根据用户问题、近期对话历史和可选的文档选区锚点，"
    "严格输出一个 JSON 对象，不要输出多余解释。\n"
    "JSON 字段规范：\n"
    "- route: 字符串，仅允许 \"chitchat\"（闲聊/通用背景知识，无需查论文）、"
    "\"clarify\"（指代严重不清且无法从历史或选区补全，需要反问澄清）、"
    "\"paper_qa\"（需要检索或核查论文内容）。\n"
    "- resolved_question: 字符串，结合历史对话和选区锚点补全指代后的完整独立问题。\n"
    "- sub_queries: 字符串数组（单意图仅 1 条，复合问题最多 2 条，禁止输出近义重复查询）；"
    "注意选区仅用于消解指代和提供关注线索，不要把检索范围锁死在选区页。\n"
    "- need_visual_ids: 字符串数组（可空），仅当选区明确框中了图/表/公式且问题直接指向其视觉细节时，"
    "列入对应的 object_id 以便按需看图。\n"
    "- need_parent_ids: 字符串数组（可空），仅允许填入形如 paper:parent:N 的父块 ID，切勿填入块 ID（如 p6-b114），未知时留空 []。\n"
    "- calculations: 字符串数组（可空），需要用确定性计算器复算的纯算术表达式。\n"
    "- clarify_message: 字符串（仅 route 为 clarify 时填写），给用户的简短澄清问题。"
)

_REFLECTOR_SYSTEM_PROMPT = (
    "你是科研论文问答的证据充分性反思器（Corrective Agentic RAG）。"
    "请检查当前已检索到的正文证据、展开父块、尚未查看裁图的候选对象 uninspected_visual_objects、已查看裁图和计算结果，"
    "判断是否足以准确回答 resolved_question。严格输出一个 JSON 对象：\n"
    "- sufficient: 布尔值，现有证据是否已足够回答。\n"
    "- reason: 字符串，简短说明充分或不足的原因。\n"
    "- need_visual_ids: 字符串数组，若问题涉及图结构、表数值或公式符号，且目标对象已在 uninspected_visual_objects 中，"
    "必须优先填入其 object_id 查看裁图，禁止再发同义 search_paper 重复搜索。\n"
    "- sub_queries: 字符串数组（最多 2 条），仅当目标内容完全未命中时才换新词补充检索。\n"
    "- need_parent_ids: 字符串数组，仅允许形如 paper:parent:N 的父块 ID。\n"
    "- calculations: 字符串数组，需要确定性复算的纯算术表达式（如提升比例、差值、均值）。"
)

_CHITCHAT_SYSTEM_PROMPT = (
    "你是严谨友好的科研阅读助手。当前问题属于通用背景知识或日常对话，请直接清晰简洁地回答。"
)

_PAPER_QA_SYSTEM_PROMPT = (
    "你是严谨的科研论文问答助手。请严格依据提供的论文证据片段、展开父块正文、已批准查看的官方裁图"
    "和确定性计算结果回答用户问题。\n"
    "要求：\n"
    "1. 关键事实、方法、数值或图表结论后必须使用对应的引用编号标注出处，例如 [E1]、[R1]；\n"
    "2. 只能使用本轮提供的引用编号，严禁编造不存在的编号；\n"
    "3. 对于已附带官方裁图的图、表、公式，请直接依据裁图仔细核对内容与数值，不要凭空补全看不清的细节；\n"
    "4. 若提供了确定性计算结果，请直接采用该结果并说明依据，不要自行心算覆盖；\n"
    "5. 如果提供的材料不足以回答问题的某一部分，请明确说明缺失的信息，不要猜测。"
)

_JSON_FENCE_RE = re.compile(r"```(?:json)?\s*(\{.*?\})\s*```", re.DOTALL)


class GraphState(AgentState, total=False):
    """在公开 AgentState 基础上扩展状态机内部流转字段的强类型状态字典。"""

    need_visual_ids: list[str]
    need_parent_ids: list[str]
    pending_calculations: list[str]
    executed_queries: list[str]
    calculations: list[dict[str, Any]]
    available_objects: list[dict[str, Any]]
    clarify_message: str
    sent_images: list[dict[str, Any]]
    allowed_citation_ids: list[str]
    normalized_context: dict[str, Any]


def _normalize_query_key(query: str) -> str:
    """将检索查询规范化为去空白小写键，用于跨步重复搜索去重。

    参数：
        query：待规范化的自然语言查询字符串。
    """
    return re.sub(r"\s+", "", query).casefold()


def _filter_parent_ids(values: Any) -> list[str]:
    """仅保留合法的父块 ID（含 `:parent:`），过滤误填的块 ID（如 `p6-b114`）。

    参数：
        values：模型规划输出的候选父块 ID 列表。
    """
    return [pid for pid in _clean_str_list(values) if ":parent:" in pid]


def _parse_json_object(raw_text: str) -> dict[str, Any]:
    """从模型输出文本中稳健解析 JSON 对象，兼容 Markdown 代码块包裹。

    参数：
        raw_text：模型返回的原始文本字符串。

    返回：
        解析得到的 JSON 字典对象；解析失败或非字典时抛出 ValueError。
    """
    text = (raw_text or "").strip()
    if not text:
        raise ValueError("模型返回了空 JSON 文本。")
    fenced = _JSON_FENCE_RE.search(text)
    if fenced:
        text = fenced.group(1).strip()
    else:
        start = text.find("{")
        end = text.rfind("}")
        if start != -1 and end != -1 and end > start:
            text = text[start : end + 1]
    parsed = json.loads(text)
    if not isinstance(parsed, dict):
        raise ValueError("模型返回的 JSON 根节点必须是对象。")
    return parsed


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


def _evidence_dedup_key(item: dict[str, Any]) -> str:
    """为单条检索证据生成稳定去重键。

    参数：
        item：证据字典，可能包含 `child_id`、`object_id` 或 `kind`+`source_block_id`。
    """
    if item.get("child_id"):
        return f"child:{item['child_id']}"
    if item.get("object_id"):
        return f"obj:{item['object_id']}"
    if item.get("source_block_id"):
        return f"blk:{item.get('kind', 'text')}:{item['source_block_id']}"
    return f"fallback:{json.dumps(item, ensure_ascii=False, sort_keys=True)}"


def _merge_evidence(
    existing: list[dict[str, Any]],
    incoming: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """按 child_id / object_id 合并去重检索证据列表，保持首次出现顺序。

    参数：
        existing：已有证据列表。
        incoming：本轮新检索到的证据列表。
    """
    merged = [dict(item) for item in existing]
    seen = {_evidence_dedup_key(item) for item in merged}
    for item in incoming:
        key = _evidence_dedup_key(item)
        if key in seen:
            continue
        seen.add(key)
        merged.append(dict(item))
    return merged


def _merge_parent_contexts(
    existing: list[dict[str, Any]],
    incoming: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """按 parent_id 合并去重父块上下文，并合并其下的 related_objects。

    参数：
        existing：已有父块上下文列表。
        incoming：本轮新获取的父块上下文列表。
    """
    merged: list[dict[str, Any]] = []
    by_id: dict[str, dict[str, Any]] = {}

    for item in existing:
        pid = item.get("parent_id")
        copy_item = dict(item)
        copy_item["related_objects"] = [dict(obj) for obj in item.get("related_objects", [])]
        merged.append(copy_item)
        if pid:
            by_id[pid] = copy_item

    for item in incoming:
        pid = item.get("parent_id")
        if pid and pid in by_id:
            target = by_id[pid]
            if not target.get("text") and item.get("text"):
                target["text"] = item["text"]
            seen_rel = {
                obj.get("object_id") or obj.get("child_id") or obj.get("source_block_id")
                for obj in target.get("related_objects", [])
            }
            for obj in item.get("related_objects", []):
                oid = obj.get("object_id") or obj.get("child_id") or obj.get("source_block_id")
                if oid and oid in seen_rel:
                    continue
                if oid:
                    seen_rel.add(oid)
                target["related_objects"].append(dict(obj))
            continue

        copy_item = dict(item)
        copy_item["related_objects"] = [dict(obj) for obj in item.get("related_objects", [])]
        merged.append(copy_item)
        if pid:
            by_id[pid] = copy_item

    return merged


def _merge_available_objects(
    existing: list[dict[str, Any]],
    incoming: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """按 object_id 合并去重可供按需读图的对象元数据列表。

    参数：
        existing：已有候选对象列表。
        incoming：本轮新发现的候选对象列表。
    """
    merged = [dict(item) for item in existing]
    seen = {item.get("object_id") for item in merged if item.get("object_id")}
    for item in incoming:
        oid = item.get("object_id")
        if oid and oid in seen:
            continue
        if oid:
            seen.add(oid)
        merged.append(dict(item))
    return merged


def _merge_inspected_images(
    existing: list[dict[str, Any]],
    incoming: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """按 object_id 合并去重已通过 inspect_visual 批准查看的对象记录。

    参数：
        existing：此前已批准查看的对象记录列表。
        incoming：本轮 inspect_visual 返回的对象记录列表。
    """
    merged = [dict(item) for item in existing]
    seen = {item.get("object_id") for item in merged if item.get("object_id")}
    for item in incoming:
        oid = item.get("object_id")
        if not oid or oid in seen:
            continue
        seen.add(oid)
        merged.append(dict(item))
    return merged


def _build_normalized_context(
    evidence: list[dict[str, Any]],
    parent_contexts: list[dict[str, Any]],
    inspected_images: list[dict[str, Any]],
) -> dict[str, Any]:
    """统一重排 E1.. / R1.. 引用编号，并严格按 inspect_visual 批准清单挂载裁图。

    未通过 `inspect_visual` 批准的对象不会附带 `image` 字段；通过 `inspect_visual`
    直接查看但不在检索结果中的对象会自动补充到 `evidence` 末尾以便引用和回指高亮。

    参数：
        evidence：累计去重后的检索证据列表。
        parent_contexts：累计去重后的父块上下文列表。
        inspected_images：通过 `inspect_visual` 已批准查看的对象记录列表。

    返回：
        与 `build_citation_targets()` 兼容的标准化字典 `{"evidence": [...], "parent_contexts": [...]}`。
    """
    approved_by_id: dict[str, dict[str, Any]] = {}
    for rec in inspected_images:
        oid = rec.get("object_id")
        if oid:
            approved_by_id[oid] = rec

    present_object_ids: set[str] = set()
    normalized_evidence: list[dict[str, Any]] = []

    for raw in evidence:
        item = dict(raw)
        item.pop("image", None)
        oid = item.get("object_id") or item.get("child_id")
        if item.get("kind") in ("figure", "table", "formula") and oid:
            present_object_ids.add(oid)
            approved = approved_by_id.get(oid)
            if approved and approved.get("image_path"):
                item["image"] = {"path": approved["image_path"]}
        normalized_evidence.append(item)

    evidence_object_ids = set(present_object_ids)
    normalized_parents: list[dict[str, Any]] = []
    for raw_parent in parent_contexts:
        parent = dict(raw_parent)
        rel_out: list[dict[str, Any]] = []
        for raw_obj in raw_parent.get("related_objects", []):
            obj = dict(raw_obj)
            obj.pop("image", None)
            oid = obj.get("object_id") or obj.get("child_id")
            if oid and oid in evidence_object_ids:
                # 已作为直接证据获得 E* 编号的对象不再重复编为 R*，避免模型同时引用 [E1][R1]。
                continue
            if oid:
                present_object_ids.add(oid)
                approved = approved_by_id.get(oid)
                if approved and approved.get("image_path"):
                    obj["image"] = {"path": approved["image_path"]}
            rel_out.append(obj)
        parent["related_objects"] = rel_out
        normalized_parents.append(parent)

    # 若有直接通过 inspect_visual 查看的对象（如选区框中的图表）未出现在检索证据中，
    # 补充进 normalized_evidence，使其获得合法的 E* 编号与 0–1000 引用回指高亮框。
    for rec in inspected_images:
        oid = rec.get("object_id")
        if not oid or oid in present_object_ids:
            continue
        present_object_ids.add(oid)
        item = dict(rec)
        item["child_id"] = oid
        if rec.get("image_path"):
            item["image"] = {"path": rec["image_path"]}
        else:
            item.pop("image", None)
        normalized_evidence.append(item)

    for index, item in enumerate(normalized_evidence, start=1):
        item["citation_id"] = f"E{index}"

    return {
        "evidence": normalized_evidence,
        "parent_contexts": normalized_parents,
    }


def _build_paper_qa_messages(
    *,
    question: str,
    resolved_question: str,
    history: list[dict[str, Any]],
    origin_anchor: dict[str, Any] | None,
    normalized_context: dict[str, Any],
    calculations: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[str], list[dict[str, Any]]]:
    """将多轮上下文、标准化证据、批准裁图和确定性计算结果拼装为多模态消息。

    参数：
        question：用户本轮原始提问。
        resolved_question：经指代消解后的独立问题。
        history：近期会话历史消息列表。
        origin_anchor：可选的文档选区锚点字典。
        normalized_context：`_build_normalized_context()` 产出的标准化上下文。
        calculations：`safe_calculate` 产出的确定性计算记录列表。

    返回：
        三元组 `(messages, allowed_citation_ids, sent_images)`。
    """
    allowed_ids: list[str] = []
    sent_images: list[dict[str, Any]] = []
    seen_image_paths: set[str] = set()
    image_parts: list[tuple[str, Path]] = []

    def _register_image(
        cid: str,
        kind: str,
        pdf_pages: list[int],
        image_info: dict[str, Any] | None,
        object_id: str | None = None,
    ) -> bool:
        """校验已批准裁图文件存在后登记为待发送图片，按绝对路径去重。

        参数：
            cid：该对象对应的引用编号（如 E1 或 R1）。
            kind：对象类型（figure、table 或 formula）。
            pdf_pages：1-based PDF 页码列表。
            image_info：包含 `path` 键的裁图信息字典或 None。
            object_id：可选对象 ID，写入审计清单便于追溯。
        """
        if not isinstance(image_info, dict) or not image_info.get("path"):
            return False
        path = Path(image_info["path"])
        resolved = str(path.resolve())
        if not path.is_file() or resolved in seen_image_paths:
            return False
        seen_image_paths.add(resolved)
        page_label = ",".join(str(p) for p in pdf_pages) if pdf_pages else "?"
        label = f"以下官方裁图对应 [{cid}]（{kind}，PDF 第 {page_label} 页）："
        image_parts.append((label, path))
        sent_images.append({
            "citation_id": cid,
            "object_id": object_id,
            "kind": kind,
            "pdf_pages": list(pdf_pages),
            "path": resolved,
        })
        return True

    text_sections: list[str] = [f"用户问题：{question}"]
    if resolved_question and resolved_question.strip() != question.strip():
        text_sections.append(f"指代消解后的问题：{resolved_question}")

    compact_hist = _compact_history(history, max_messages=6)
    if compact_hist:
        hist_lines = [
            f"- {'用户' if item['role'] == 'user' else '助手'}：{item['content']}"
            for item in compact_hist
        ]
        text_sections.append("=== 近期对话上下文 ===\n" + "\n".join(hist_lines))

    if origin_anchor:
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

    evidence_lines: list[str] = []
    for item in normalized_context.get("evidence", []):
        cid = item["citation_id"]
        allowed_ids.append(cid)
        kind = item.get("kind", "text")
        pages = item.get("pdf_pages") or []
        page_str = ",".join(str(p) for p in pages)
        if kind == "text":
            section = item.get("section") or "正文"
            evidence_lines.append(
                f"[{cid}]（正文，章节：{section}，PDF 第 {page_str} 页）\n{item.get('text', '')}"
            )
            continue

        oid = item.get("object_id") or item.get("child_id")
        has_img = _register_image(cid, kind, pages, item.get("image"), object_id=oid)
        header = f"[{cid}]（{kind}，PDF 第 {page_str} 页）"
        details: list[str] = []
        if item.get("caption_text"):
            details.append(f"题注：{item['caption_text']}")
        if has_img:
            details.append("已附带官方裁图，请直接查看下方对应图片。")
        else:
            fallback = item.get("latex") or item.get("html") or ""
            if fallback:
                details.append(f"（未附带裁图，解析文本参考）\n{fallback[:2500]}")
        evidence_lines.append(header + ("\n" + "\n".join(details) if details else ""))

    if evidence_lines:
        text_sections.append("=== 检索与查看命中的证据 ===\n" + "\n\n".join(evidence_lines))

    related_counter = 0
    parent_lines: list[str] = []
    for parent in normalized_context.get("parent_contexts", []):
        block_lines = [f"父块 {parent.get('parent_id', '')} 正文：\n{parent.get('text', '')}"]
        for obj in parent.get("related_objects", []):
            related_counter += 1
            rcid = f"R{related_counter}"
            allowed_ids.append(rcid)
            kind = obj.get("kind", "object")
            pages = obj.get("pdf_pages") or []
            page_str = ",".join(str(p) for p in pages)
            oid = obj.get("object_id") or obj.get("child_id")
            has_img = _register_image(rcid, kind, pages, obj.get("image"), object_id=oid)
            desc = f"[{rcid}]（同父块关联 {kind}，PDF 第 {page_str} 页）"
            if obj.get("caption_text"):
                desc += f" 题注：{obj['caption_text']}"
            if has_img:
                desc += "（已附带官方裁图）"
            elif obj.get("latex") or obj.get("html"):
                raw = (obj.get("latex") or obj.get("html") or "")[:1500]
                desc += f"\n（未附带裁图，解析文本参考）{raw}"
            block_lines.append(desc)
        parent_lines.append("\n".join(block_lines))

    if parent_lines:
        text_sections.append("=== 展开的正文父块与关联对象 ===\n" + "\n\n".join(parent_lines))

    ok_calcs = [item for item in calculations if item.get("ok") and item.get("result") is not None]
    if ok_calcs:
        calc_lines = [f"- {item['expression']} = {item['result']:g}" for item in ok_calcs]
        text_sections.append("=== 确定性计算器复算结果 ===\n" + "\n".join(calc_lines))

    user_content: list[dict[str, Any]] = [{"type": "text", "text": "\n\n".join(text_sections)}]
    for label, path in image_parts:
        user_content.append({"type": "text", "text": label})
        user_content.append({"type": "image_url", "image_url": {"url": _encode_image_data_url(path)}})

    messages: list[dict[str, Any]] = [
        {"role": "system", "content": _PAPER_QA_SYSTEM_PROMPT},
        {"role": "user", "content": user_content},
    ]
    return messages, allowed_ids, sent_images


def make_vlm_planner(client: OpenAI, model: str) -> PlannerCaller:
    """构造基于 OpenAI 兼容接口的默认意图路由与查询规划器。

    参数：
        client：已配置密钥与地址的 OpenAI 客户端，由调用方管理生命周期。
        model：从 `.env` 读取的模型 ID。
    """
    def call(payload: dict[str, Any]) -> dict[str, Any]:
        """调用对话模型生成结构化路由与子查询计划。

        参数：
            payload：包含 `question`、`history` 和可选 `origin_anchor` 的上下文字典。
        """
        response = client.chat.completions.create(
            model=model,
            messages=[
                {"role": "system", "content": _PLANNER_SYSTEM_PROMPT},
                {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
            ],
            temperature=0.0,
        )
        content = (response.choices[0].message.content or "").strip()
        try:
            return _parse_json_object(content)
        except (ValueError, json.JSONDecodeError):
            # 兜底：若模型未严格返回 JSON，则退化为单查询 paper_qa，保证链路不断裂。
            question = str(payload.get("question") or "").strip()
            return {
                "route": "paper_qa",
                "resolved_question": question,
                "sub_queries": [question] if question else [],
                "need_visual_ids": [],
                "need_parent_ids": [],
                "calculations": [],
            }

    return call


def make_vlm_reflector(client: OpenAI, model: str) -> ReflectorCaller:
    """构造基于 OpenAI 兼容接口的默认证据充分性反思器。

    参数：
        client：已配置密钥与地址的 OpenAI 客户端，由调用方管理生命周期。
        model：从 `.env` 读取的模型 ID。
    """
    def call(payload: dict[str, Any]) -> dict[str, Any]:
        """调用对话模型评估当前证据是否充分，不足时规划下一轮补充动作。

        参数：
            payload：包含已检索证据摘要、可看对象清单、已看裁图与剩余预算的字典。
        """
        response = client.chat.completions.create(
            model=model,
            messages=[
                {"role": "system", "content": _REFLECTOR_SYSTEM_PROMPT},
                {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
            ],
            temperature=0.0,
        )
        content = (response.choices[0].message.content or "").strip()
        try:
            return _parse_json_object(content)
        except (ValueError, json.JSONDecodeError):
            # 兜底：反思解析失败时停止扩展，直接基于已有证据收口回答。
            return {"sufficient": True, "reason": "reflector_parse_fallback"}

    return call


def create_default_callers_from_env(
    env_file: Path = Path(".env"),
    *,
    timeout: float = 120.0,
) -> tuple[OpenAI, PlannerCaller, ReflectorCaller, AnswerCaller]:
    """仅从 `.env` 读取模型配置并构造默认的 planner、reflector 与 answerer。

    参数：
        env_file：项目 `.env` 配置文件路径，不打印或暴露配置值。
        timeout：OpenAI 客户端单次请求超时时间（秒），默认 120.0。

    返回：
        四元组 `(client, planner, reflector, answerer)`，调用方需负责关闭 `client`。
    """
    api_key, base_url, model = _resolve_vlm_config(env_file)
    client = OpenAI(api_key=api_key, base_url=base_url, timeout=timeout, max_retries=0)
    return (
        client,
        make_vlm_planner(client, model),
        make_vlm_reflector(client, model),
        make_vlm_answerer(client, model),
    )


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
        store：可选 SQLite 持久化存储；提供时在 `verify_and_persist` 自动落盘消息与运行状态。

    返回：
        已编译的 LangGraph 可执行图对象。
    """

    def plan_and_route(state: GraphState) -> dict[str, Any]:
        """节点 1：执行意图路由、选区/历史指代消解与复合问题拆解。

        参数：
            state：当前 LangGraph 状态字典。
        """
        question = (state.get("question") or "").strip()
        history = _compact_history(state.get("history") or [], max_messages=8)
        origin_anchor = state.get("origin_anchor")
        decision = planner({
            "question": question,
            "history": history,
            "origin_anchor": origin_anchor,
        }) or {}

        raw_route = str(decision.get("route") or "paper_qa").strip().lower()
        route = raw_route if raw_route in _VALID_ROUTES else "paper_qa"
        resolved_question = str(decision.get("resolved_question") or "").strip() or question
        sub_queries = _clean_str_list(decision.get("sub_queries"), max_items=2)
        need_visual_ids = _clean_str_list(decision.get("need_visual_ids"))
        need_parent_ids = _filter_parent_ids(decision.get("need_parent_ids"))
        calculations = _clean_str_list(decision.get("calculations"))
        clarify_message = str(decision.get("clarify_message") or "").strip()

        if route == "paper_qa":
            if not sub_queries and not need_visual_ids and not need_parent_ids and not calculations:
                sub_queries = [resolved_question]
        else:
            sub_queries = []
            need_visual_ids = []
            need_parent_ids = []
            calculations = []

        return {
            "route": route,
            "resolved_question": resolved_question,
            "sub_queries": sub_queries,
            "need_visual_ids": need_visual_ids,
            "need_parent_ids": need_parent_ids,
            "pending_calculations": calculations,
            "executed_queries": [],
            "clarify_message": clarify_message,
        }

    def execute_tools(state: GraphState) -> dict[str, Any]:
        """节点 2：按优先级受控执行按需读图、确定性计算、父块展开与去重检索。

        参数：
            state：当前 LangGraph 状态字典。
        """
        evidence = list(state.get("evidence") or [])
        parent_contexts = list(state.get("parent_contexts") or [])
        available_objects = list(state.get("available_objects") or [])
        inspected_images = list(state.get("inspected_images") or [])
        calculations = list(state.get("calculations") or [])
        executed_queries = list(state.get("executed_queries") or [])
        seen_query_keys = {_normalize_query_key(q) for q in executed_queries}

        # 优先执行高价值动作（按需看图、确定性复算、父块展开），防止冗余搜索抢光工具额度。
        visual_ids = _clean_str_list(state.get("need_visual_ids"))
        if visual_ids and toolchain.remaining_tool_calls > 0:
            vis_res = toolchain.inspect_visual(visual_ids)
            if vis_res.get("ok"):
                inspected_images = _merge_inspected_images(
                    inspected_images, vis_res.get("inspected", [])
                )

        for expr in _clean_str_list(state.get("pending_calculations")):
            if toolchain.remaining_tool_calls <= 0:
                break
            calc_res = toolchain.safe_calculate(expr)
            calculations.append(calc_res)

        parent_ids = _filter_parent_ids(state.get("need_parent_ids"))
        if parent_ids and toolchain.remaining_tool_calls > 0:
            parent_res = toolchain.read_parent_context(parent_ids)
            if parent_res.get("ok"):
                incoming_parents = [
                    {**p, "related_objects": []} for p in parent_res.get("parents", [])
                ]
                parent_contexts = _merge_parent_contexts(parent_contexts, incoming_parents)

        # 每步最多执行 2 条不重复查询，避免同义/重复检索空耗预算。
        searches_this_step = 0
        for query in _clean_str_list(state.get("sub_queries"), max_items=2):
            if toolchain.remaining_tool_calls <= 0 or searches_this_step >= 2:
                break
            qkey = _normalize_query_key(query)
            if qkey in seen_query_keys:
                continue
            seen_query_keys.add(qkey)
            executed_queries.append(query)
            searches_this_step += 1
            res = toolchain.search_paper(query)
            if res.get("ok"):
                evidence = _merge_evidence(evidence, res.get("evidence", []))
                parent_contexts = _merge_parent_contexts(parent_contexts, res.get("parent_contexts", []))
                available_objects = _merge_available_objects(
                    available_objects, res.get("available_objects", [])
                )

        return {
            "evidence": evidence,
            "parent_contexts": parent_contexts,
            "available_objects": available_objects,
            "inspected_images": inspected_images,
            "calculations": calculations,
            "executed_queries": executed_queries,
            "tool_traces": [trace.to_dict() for trace in toolchain.traces],
            "step_count": int(state.get("step_count") or 0) + 1,
            "sub_queries": [],
            "need_visual_ids": [],
            "need_parent_ids": [],
            "pending_calculations": [],
        }

    def reflect_and_decide(state: GraphState) -> dict[str, Any]:
        """节点 3：先执行硬预算熔断，再由反思器判断证据充分性或规划补查动作。

        参数：
            state：当前 LangGraph 状态字典。
        """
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

        evidence_summary = [
            {
                "child_id": item.get("child_id"),
                "kind": item.get("kind"),
                "pdf_pages": item.get("pdf_pages", []),
                "section": item.get("section", ""),
                "text_preview": (item.get("text") or item.get("caption_text") or "")[:400],
            }
            for item in (state.get("evidence") or [])
        ]
        parent_summary = [
            {
                "parent_id": p.get("parent_id"),
                "pdf_pages": p.get("pdf_pages", []),
                "text_preview": (p.get("text") or "")[:400],
                "related_object_ids": [
                    obj.get("object_id") or obj.get("child_id")
                    for obj in p.get("related_objects", [])
                ],
            }
            for p in (state.get("parent_contexts") or [])
        ]
        inspected_ids = [
            rec.get("object_id") for rec in (state.get("inspected_images") or []) if rec.get("object_id")
        ]
        inspected_set = set(inspected_ids)
        uninspected_visual_objects = [
            obj for obj in (state.get("available_objects") or [])
            if obj.get("object_id") and obj.get("object_id") not in inspected_set
        ]

        decision = reflector({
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
            "available_objects": list(state.get("available_objects") or []),
            "uninspected_visual_objects": uninspected_visual_objects,
            "inspected_image_ids": inspected_ids,
            "calculations": list(state.get("calculations") or []),
        }) or {}

        if decision.get("sufficient", True):
            return {
                "stop_reason": "sufficient",
                "sub_queries": [],
                "need_visual_ids": [],
                "need_parent_ids": [],
                "pending_calculations": [],
            }

        seen_query_keys = {_normalize_query_key(q) for q in (state.get("executed_queries") or [])}
        next_queries = [
            q for q in _clean_str_list(decision.get("sub_queries"), max_items=2)
            if _normalize_query_key(q) not in seen_query_keys
        ]
        next_visuals = _clean_str_list(decision.get("need_visual_ids"))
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

    def synthesize_answer(state: GraphState) -> dict[str, Any]:
        """节点 4：按路由执行闲聊直出、澄清直出或论文多模态融合生成。

        参数：
            state：当前 LangGraph 状态字典。
        """
        route = state.get("route", "paper_qa")
        question = (state.get("question") or "").strip()

        if route == "clarify":
            clarify_text = (state.get("clarify_message") or "").strip() or _DEFAULT_CLARIFY_MESSAGE
            return {
                "answer": clarify_text,
                "sent_images": [],
                "allowed_citation_ids": [],
                "normalized_context": {"evidence": [], "parent_contexts": []},
                "stop_reason": "clarify",
            }

        if route == "chitchat":
            messages: list[dict[str, Any]] = [{"role": "system", "content": _CHITCHAT_SYSTEM_PROMPT}]
            for item in _compact_history(state.get("history") or [], max_messages=6):
                messages.append({"role": item["role"], "content": item["content"]})
            messages.append({"role": "user", "content": question})
            answer_text = answerer(messages).strip()
            return {
                "answer": answer_text,
                "sent_images": [],
                "allowed_citation_ids": [],
                "normalized_context": {"evidence": [], "parent_contexts": []},
                "stop_reason": "chitchat",
            }

        evidence = list(state.get("evidence") or [])
        parent_contexts = list(state.get("parent_contexts") or [])
        inspected_images = list(state.get("inspected_images") or [])
        calculations = list(state.get("calculations") or [])
        has_ok_calc = any(item.get("ok") and item.get("result") is not None for item in calculations)

        if not evidence and not parent_contexts and not inspected_images and not has_ok_calc:
            return {
                "answer": _EMPTY_EVIDENCE_MESSAGE,
                "sent_images": [],
                "allowed_citation_ids": [],
                "normalized_context": {"evidence": [], "parent_contexts": []},
                "stop_reason": state.get("stop_reason") or "no_evidence",
            }

        normalized_context = _build_normalized_context(
            evidence, parent_contexts, inspected_images
        )
        messages, allowed_ids, sent_images = _build_paper_qa_messages(
            question=question,
            resolved_question=state.get("resolved_question") or question,
            history=state.get("history") or [],
            origin_anchor=state.get("origin_anchor"),
            normalized_context=normalized_context,
            calculations=calculations,
        )
        answer_text = answerer(messages).strip()
        return {
            "answer": answer_text,
            "sent_images": sent_images,
            "allowed_citation_ids": allowed_ids,
            "normalized_context": normalized_context,
            "stop_reason": state.get("stop_reason") or "sufficient",
        }

    def verify_and_persist(state: GraphState) -> dict[str, Any]:
        """节点 5：对论文问答结果执行引用硬校验、生成 0–1000 回指坐标并写入 SQLite。

        参数：
            state：当前 LangGraph 状态字典。
        """
        route = state.get("route", "paper_qa")
        answer = state.get("answer") or ""
        sent_images = list(state.get("sent_images") or [])
        tool_traces = list(state.get("tool_traces") or [t.to_dict() for t in toolchain.traces])

        if route == "paper_qa":
            allowed_ids = list(state.get("allowed_citation_ids") or [])
            citations = verify_citations(answer, allowed_ids)
            normalized_context = state.get("normalized_context") or {
                "evidence": [],
                "parent_contexts": [],
            }
            citation_targets = build_citation_targets(
                normalized_context, citation_ids=citations["valid"]
            )
        else:
            citations = {"valid": [], "invalid": [], "allowed": [], "ok": True}
            citation_targets = {}

        thread_id = state.get("thread_id") or ""
        run_id = state.get("run_id") or ""
        if store is not None and thread_id and run_id:
            store.append_message(
                thread_id,
                "assistant",
                answer,
                run_id=run_id,
                citation_targets=citation_targets,
            )
            store.finish_run(
                run_id,
                status="completed",
                resolved_question=state.get("resolved_question") or state.get("question", ""),
                trace=tool_traces,
                sent_images=sent_images,
            )

        return {
            "citations": citations,
            "citation_targets": citation_targets,
            "tool_traces": tool_traces,
        }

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

    builder = StateGraph(GraphState)
    builder.add_node("plan_and_route", plan_and_route)
    builder.add_node("execute_tools", execute_tools)
    builder.add_node("reflect_and_decide", reflect_and_decide)
    builder.add_node("synthesize_answer", synthesize_answer)
    builder.add_node("verify_and_persist", verify_and_persist)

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
    history: list[dict[str, Any]] | None = None,
    budget: RunBudget | None = None,
    run_id: str | None = None,
) -> dict[str, Any]:
    """执行单轮科研阅读 Agent 状态机，并在异常时将 SQLite 运行状态可靠标为 failed。

    参数：
        paper_id：当前论文标识。
        thread_id：目标会话 ID。
        question：用户本轮自然语言提问，不得为空。
        toolchain：绑定同篇论文的 `PaperToolchain` 实例。
        planner：意图路由与查询规划回调。
        reflector：证据充分性反思回调。
        answerer：回答生成回调。
        store：可选 SQLite 持久化存储；提供时自动登记 `start_run`、写入 user/assistant 消息并收口状态。
        origin_anchor：可选选区锚点（`SelectionAnchor` 或字典），用于消解指代。
        history：可选近期会话历史；省略且提供 `store` 时自动从数据库加载。
        budget：可选单轮预算配置；省略时默认复用 `toolchain.budget`。
        run_id：可选自定义运行 ID；省略时自动生成。

    返回：
        包含 `run_id`、`thread_id`、`route`、`resolved_question`、`answer`、`citations`、
        `citation_targets`、`sent_images`、`tool_traces`、`step_count`、`stop_reason` 的完整结果字典。
    """
    cleaned_question = (question or "").strip()
    if not cleaned_question:
        raise ValueError("问题不能为空。")

    anchor_dict = (
        origin_anchor.to_dict()
        if isinstance(origin_anchor, SelectionAnchor)
        else (dict(origin_anchor) if isinstance(origin_anchor, dict) else None)
    )
    effective_budget = budget if budget is not None else toolchain.budget

    prior_history = list(history) if history is not None else (
        store.get_thread_history(thread_id) if store is not None else []
    )

    active_run_id = run_id or ""
    if store is not None:
        run_record = store.start_run(thread_id, cleaned_question, run_id=run_id)
        active_run_id = run_record["run_id"]
        store.append_message(thread_id, "user", cleaned_question, run_id=active_run_id)

    graph = build_paper_agent_graph(
        toolchain,
        planner=planner,
        reflector=reflector,
        answerer=answerer,
        store=store,
    )

    initial_state: GraphState = {
        "paper_id": paper_id,
        "thread_id": thread_id,
        "run_id": active_run_id,
        "question": cleaned_question,
        "resolved_question": cleaned_question,
        "origin_anchor": anchor_dict,
        "history": prior_history,
        "route": "paper_qa",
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
        "citations": {"valid": [], "invalid": [], "allowed": [], "ok": True},
        "citation_targets": {},
        "sent_images": [],
        "allowed_citation_ids": [],
        "stop_reason": "",
    }

    try:
        final_state = graph.invoke(initial_state)
    except Exception as exc:
        if store is not None and active_run_id:
            try:
                current = store.get_run(active_run_id)
                if current["status"] == "running":
                    store.finish_run(
                        active_run_id,
                        status="failed",
                        trace=[t.to_dict() for t in toolchain.traces],
                        error=f"{type(exc).__name__}: {exc}",
                    )
            except Exception:
                pass
        raise

    return {
        "paper_id": paper_id,
        "thread_id": thread_id,
        "run_id": active_run_id,
        "route": final_state.get("route", "paper_qa"),
        "question": cleaned_question,
        "resolved_question": final_state.get("resolved_question", cleaned_question),
        "answer": final_state.get("answer", ""),
        "citations": final_state.get("citations", {"valid": [], "invalid": [], "allowed": [], "ok": True}),
        "citation_targets": final_state.get("citation_targets", {}),
        "sent_images": final_state.get("sent_images", []),
        "tool_traces": final_state.get("tool_traces", []),
        "step_count": final_state.get("step_count", 0),
        "stop_reason": final_state.get("stop_reason", ""),
    }

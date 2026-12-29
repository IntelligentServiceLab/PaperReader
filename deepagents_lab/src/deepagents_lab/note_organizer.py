"""无状态精读笔记 AI 梳理整理模块（支持去重融合、提炼要点、保留公式与数据三种模式）。"""

from __future__ import annotations

from collections.abc import Callable
import re
import time
from typing import Any, Literal

from openai import OpenAI

from .llm_compat import create_chat_completion_compat
from .llm_errors import extract_first_choice_content

OrganizeMode = Literal["merge_dedup", "bullet_summary", "preserve_math"]
NoteOrganizerLLM = Callable[[list[dict[str, str]]], tuple[str, dict[str, Any]]]

MAX_EXISTING_NOTE_CHARS = 50000
MAX_INCOMING_CONTENT_CHARS = 30000
MAX_QUESTION_CONTEXT_CHARS = 2000
MAX_CUSTOM_INSTRUCTION_CHARS = 300

_VALID_MODES = {"merge_dedup", "bullet_summary", "preserve_math"}

_OUTER_MD_FENCE_RE = re.compile(
    r"^\s*```(?:markdown|md)?[ \t]*\r?\n([\s\S]*?)\r?\n```\s*$",
    re.IGNORECASE,
)

_MODE_INSTRUCTIONS: dict[str, str] = {
    "merge_dedup": (
        "【整理模式：去重融合】\n"
        "- 将【待整合新内容】与【原笔记】有机整合为一份结构清晰、无重复冗余的精读笔记；\n"
        "- 若两处表述同一观点，合并为更准确简洁的句子，保留更完整的证据与细节；\n"
        "- 按逻辑小节组织（可使用简洁的 ##/### 标题与列表）。"
    ),
    "bullet_summary": (
        "【整理模式：提炼要点】\n"
        "- 将【原笔记】与【待整合新内容】提炼为高密度、易回顾的结构化要点清单；\n"
        "- 每条要点聚焦单一核心信息，尽量突出关键机制、结论与对比差异；\n"
        "- 如【原笔记】已有个人疑问、批注或 TODO，请单独保留在「个人思考 / 待核验」小节中。"
    ),
    "preserve_math": (
        "【整理模式：保留公式与数据】\n"
        "- 最高优先级：完整保留【原笔记】与【待整合新内容】中的所有数学符号、变量定义、"
        "推导步骤、实验数据/指标数值、对比表格与全部 `$...$` / `$$...$$` LaTeX 公式；\n"
        "- 仅对周围冗余叙述文字做去重和排版梳理，严禁删减、简写或改写任何公式与实验数值。"
    ),
}

_BASE_SYSTEM_PROMPT = (
    "你是严谨的科研论文精读笔记整理助手。你的任务是把用户已有的精读笔记（可能为空）与新传入的 AI 回答/划选精华整理为一份干净、可长期沉淀的纯 Markdown 笔记。\n"
    "必须严格遵守以下红线：\n"
    "1. **零幻觉约束**：严禁编造输入内容中未出现的新论文结论、新实验指标、新引用编号或外部事实；\n"
    "2. **原数据与推导保护**：严格保留【原笔记】中用户的个人手写推导、思考批注、核心结论与数据；\n"
    "3. **LaTeX 语法无损**：严格保留所有行内公式 `$...$` 与块级公式 `$$...$$` 的定界符和内容，不要破坏反斜杠或改写成纯文本；\n"
    "4. **纯 Markdown 输出**：直接输出整理后的笔记正文，不要输出任何开场白、客套话、总结说明，也不要在最外层包裹 ```markdown 代码围栏。"
)


def strip_outer_markdown_fence(text: str) -> str:
    """剥离模型可能错误包裹在整篇输出最外层的 ```markdown ... ``` 代码围栏。

    参数：
        text：模型返回的原始文本。
    """
    cleaned = (text or "").strip()
    if not cleaned:
        return ""
    # 循环最多剥离两次，避免模型嵌套 ```markdown 围栏
    for _ in range(2):
        match = _OUTER_MD_FENCE_RE.match(cleaned)
        if not match:
            break
        cleaned = match.group(1).strip()
    return cleaned


def build_organize_messages(
    *,
    existing_note: str = "",
    incoming_content: str,
    question_context: str = "",
    mode: OrganizeMode = "merge_dedup",
    custom_instruction: str = "",
) -> list[dict[str, str]]:
    """构造笔记整理请求的 system/user 消息列表。

    参数：
        existing_note：已有精读笔记 Markdown（新建整理时可为空）。
        incoming_content：待整合的新内容（AI 回答或划选片段）。
        question_context：可选触发新内容的用户提问，辅助理解脉络。
        mode：整理模式（`merge_dedup` / `bullet_summary` / `preserve_math`）。
        custom_instruction：可选用户额外要求（上限 300 字）。
    """
    normalized_mode = (mode or "merge_dedup").strip()
    if normalized_mode not in _VALID_MODES:
        raise ValueError(f"不支持的整理模式：{mode}")

    incoming = (incoming_content or "").strip()
    if not incoming:
        raise ValueError("待整理的新内容不能为空。")
    if len(incoming) > MAX_INCOMING_CONTENT_CHARS:
        raise ValueError(f"待整理内容超出 {MAX_INCOMING_CONTENT_CHARS} 字上限。")

    existing = (existing_note or "").strip()
    if len(existing) > MAX_EXISTING_NOTE_CHARS:
        raise ValueError(f"原笔记超出 {MAX_EXISTING_NOTE_CHARS} 字上限。")

    question = (question_context or "").strip()[:MAX_QUESTION_CONTEXT_CHARS]
    extra = (custom_instruction or "").strip()[:MAX_CUSTOM_INSTRUCTION_CHARS]

    system_prompt = f"{_BASE_SYSTEM_PROMPT}\n\n{_MODE_INSTRUCTIONS[normalized_mode]}"
    sections: list[str] = []
    if existing:
        sections.append(f"## 原笔记\n{existing}")
    else:
        sections.append("## 原笔记\n（当前为空，请直接基于新内容整理为结构化精读笔记）")

    if question:
        sections.append(f"## 来源提问语境（仅供理解脉络，勿照抄为标题除非确有必要）\n{question}")

    sections.append(f"## 待整合新内容\n{incoming}")

    if extra:
        sections.append(f"## 用户补充要求\n{extra}")

    return [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": "\n\n".join(sections)},
    ]


def _extract_usage_dict(raw_usage: Any) -> dict[str, int]:
    """从 OpenAI 响应 usage 对象或字典中提取标准 Token 统计。"""
    if raw_usage is None:
        return {
            "prompt_tokens": 0,
            "completion_tokens": 0,
            "total_tokens": 0,
            "cached_tokens": 0,
        }
    if isinstance(raw_usage, dict):
        prompt_tokens = int(raw_usage.get("prompt_tokens") or 0)
        completion_tokens = int(raw_usage.get("completion_tokens") or 0)
        cached_tokens = int(raw_usage.get("cached_tokens") or 0)
        details = raw_usage.get("prompt_tokens_details")
        if not cached_tokens and isinstance(details, dict):
            cached_tokens = int(details.get("cached_tokens") or 0)
        total_tokens = int(raw_usage.get("total_tokens") or (prompt_tokens + completion_tokens))
    else:
        prompt_tokens = int(getattr(raw_usage, "prompt_tokens", 0) or 0)
        completion_tokens = int(getattr(raw_usage, "completion_tokens", 0) or 0)
        cached_tokens = 0
        details = getattr(raw_usage, "prompt_tokens_details", None)
        if details is not None:
            cached_tokens = int(getattr(details, "cached_tokens", 0) or 0)
        total_tokens = int(getattr(raw_usage, "total_tokens", 0) or (prompt_tokens + completion_tokens))
    return {
        "prompt_tokens": max(0, prompt_tokens),
        "completion_tokens": max(0, completion_tokens),
        "total_tokens": max(0, total_tokens),
        "cached_tokens": max(0, cached_tokens),
    }


def make_compat_note_organizer_llm(client: OpenAI, model: str) -> NoteOrganizerLLM:
    """基于短生命周期 OpenAI 兼容客户端构造笔记整理回调（复用参数降级与统一响应校验）。

    参数：
        client：已配置的 OpenAI 兼容客户端实例。
        model：目标对话模型名称。
    """

    def _call(messages: list[dict[str, str]]) -> tuple[str, dict[str, int]]:
        resp = create_chat_completion_compat(
            client,
            {
                "model": model,
                "messages": messages,
            },
            temperature=0.2,
            enable_thinking=False,
        )
        content = extract_first_choice_content(resp)
        usage = _extract_usage_dict(getattr(resp, "usage", None))
        return content, usage

    return _call


def organize_note_markdown(
    *,
    existing_note: str = "",
    incoming_content: str,
    question_context: str = "",
    mode: OrganizeMode = "merge_dedup",
    custom_instruction: str = "",
    llm_caller: NoteOrganizerLLM,
) -> dict[str, Any]:
    """无状态执行精读笔记 AI 梳理整理（预览专用，不读写任何数据库）。

    参数：
        existing_note：已有精读笔记 Markdown（可为空）。
        incoming_content：待整合的 AI 回答或划选片段。
        question_context：可选触发新内容的用户提问。
        mode：整理模式（`merge_dedup` / `bullet_summary` / `preserve_math`）。
        custom_instruction：可选用户额外指令（<= 300 字）。
        llm_caller：调用上游模型的回调，返回 `(content, usage)`。

    返回：
        包含 `organized_md` 与 `usage` 的字典。
    """
    messages = build_organize_messages(
        existing_note=existing_note,
        incoming_content=incoming_content,
        question_context=question_context,
        mode=mode,
        custom_instruction=custom_instruction,
    )
    t0 = time.perf_counter()
    raw_reply, call_usage = llm_caller(messages)
    duration_ms = max(0, int((time.perf_counter() - t0) * 1000))
    organized_md = strip_outer_markdown_fence(raw_reply)
    usage = _extract_usage_dict(call_usage)
    return {
        "organized_md": organized_md,
        "usage": {
            **usage,
            "duration_ms": duration_ms,
            "llm_calls": 1,
        },
    }

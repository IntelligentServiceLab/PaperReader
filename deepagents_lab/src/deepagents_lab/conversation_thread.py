from dataclasses import dataclass, field
from copy import deepcopy
from datetime import datetime, timezone
from typing import Literal

from .region_annotation import RegionAnnotation

"""进行AI问答消息处理"""

MessageRole = Literal["user", "assistant", "system"]
ThreadStatus = Literal["open", "resolved", "needs_review"]


@dataclass
class Message:
    role: MessageRole
    content: str
    created_at: str = field(
        default_factory=lambda: datetime.now(timezone.utc).isoformat()
    )
    evidence_ids: list[str] = field(default_factory=list)


@dataclass
class ConversationThread:
    thread_id: str
    paper_id: str
    question: str
    origin: RegionAnnotation | None = None
    evidence_ids: list[str] = field(default_factory=list)
    messages: list[Message] = field(default_factory=list)
    status: ThreadStatus = "open"
    created_at: str = field(
        default_factory=lambda: datetime.now(timezone.utc).isoformat()
    )

def start_thread(
    thread_id: str,
    paper_id: str,
    question: str,
    origin: RegionAnnotation | None = None,
) -> ConversationThread:
    """创建论文内的会话；原始选区可为空，不约束后续关注位置。"""
    if not question.strip():
        raise ValueError("question 不能为空")

    if origin is not None and origin.paper_id != paper_id:
        raise ValueError("原始选区与会话不属于同一篇论文")

    thread = ConversationThread(
        thread_id=thread_id,
        paper_id=paper_id,
        question=question,
        # 保存创建时的副本，避免阅读器后续改变选区时改写原始锚点。
        origin=deepcopy(origin),
    )

    thread.messages.append(
        Message(
            role="user",
            content=question,
        )
    )

    return thread

def append_message(
    thread: ConversationThread,
    role: MessageRole,
    content: str,
    evidence_ids: list[str] | None = None,
) -> None:
    if thread.status != "open":
        raise ValueError("当前问答标签已经关闭")

    if not content.strip():
        raise ValueError("消息内容不能为空")

    message = Message(
        role=role,
        content=content,
        evidence_ids=evidence_ids or [],
    )

    thread.messages.append(message)

    for evidence_id in message.evidence_ids:
        if evidence_id not in thread.evidence_ids:
            thread.evidence_ids.append(evidence_id)

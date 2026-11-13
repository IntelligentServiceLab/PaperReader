from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Literal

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
    pdf_page: int
    question: str
    selected_text: str
    evidence_ids: list[str] = field(default_factory=list)
    messages: list[Message] = field(default_factory=list)
    status: ThreadStatus = "open"
    created_at: str = field(
        default_factory=lambda: datetime.now(timezone.utc).isoformat()
    )

def start_thread(
    thread_id: str,
    paper_id: str,
    pdf_page: int,
    question: str,
    selected_text: str,
) -> ConversationThread:
    if pdf_page < 1:
        raise ValueError("pdf_page 必须从 1 开始")

    if not question.strip():
        raise ValueError("question 不能为空")

    thread = ConversationThread(
        thread_id=thread_id,
        paper_id=paper_id,
        pdf_page=pdf_page,
        question=question,
        selected_text=selected_text,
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
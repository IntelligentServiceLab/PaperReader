from dataclasses import asdict

from conversation_thread import ConversationThread
from region_annotation import RegionAnnotation


def build_context(
    thread: ConversationThread,
    annotation: RegionAnnotation,
    evidence: list[dict],
    confirmed_conclusions: list[str],
    max_recent_messages: int = 6,
) -> dict:
    """准备本轮模型输入，不修改完整会话。"""
    if max_recent_messages < 1:
        raise ValueError("max_recent_messages 必须大于 0")

    if (
        thread.paper_id != annotation.paper_id
        or thread.pdf_page != annotation.pdf_page
    ):
        raise ValueError("会话与框选区域不属于同一篇论文的同一页")

    # 切片得到一个新列表，完整历史仍然保存在 thread.messages 中。
    recent_messages = thread.messages[-max_recent_messages:]

    return {
        "initial_question": thread.question,
        "region": {
            "paper_id": annotation.paper_id,
            "pdf_page": annotation.pdf_page,
            "coordinates": asdict(annotation.region),
            "selected_text": annotation.selected_text,
            "image_path": str(annotation.image_path),
        },
        "messages": [
            {
                "role": message.role,
                "content": message.content,
                "evidence_ids": list(message.evidence_ids),
            }
            for message in recent_messages
        ],
        "confirmed_conclusions": list(confirmed_conclusions),
        "evidence": evidence,
    }


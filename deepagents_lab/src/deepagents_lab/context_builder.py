from dataclasses import asdict

from .conversation_thread import ConversationThread
from .region_annotation import RegionAnnotation


def serialize_region(annotation: RegionAnnotation | None) -> dict | None:
    """保留原文位置；路径只作为定位信息，不表示已经发送图片。"""
    if annotation is None:
        return None
    return {
        "paper_id": annotation.paper_id,
        "pdf_page": annotation.pdf_page,
        "coordinates": asdict(annotation.region),
        "selected_text": annotation.selected_text,
        "image_path": str(annotation.image_path),
    }


def build_context(
    thread: ConversationThread,
    evidence: list[dict],
    confirmed_conclusions: list[str],
    max_recent_messages: int = 6,
    *,
    current_region: RegionAnnotation | None = None,
    current_pdf_page: int | None = None,
) -> dict:
    """组装本轮上下文；原始锚点与当前关注点均不限制证据页码。"""
    if max_recent_messages < 1:
        raise ValueError("max_recent_messages 必须大于 0")

    if current_pdf_page is not None and current_pdf_page < 1:
        raise ValueError("current_pdf_page 必须从 1 开始")
    if current_region is not None:
        if current_region.paper_id != thread.paper_id:
            raise ValueError("本轮选区与会话不属于同一篇论文")
        if current_pdf_page is not None and current_pdf_page != current_region.pdf_page:
            raise ValueError("本轮页码与本轮选区页码不一致")
        current_pdf_page = current_region.pdf_page
    if any(item["paper_id"] != thread.paper_id for item in evidence):
        raise ValueError("本轮证据与会话不属于同一篇论文")

    # 切片得到一个新列表，完整历史仍然保存在 thread.messages 中。
    recent_messages = thread.messages[-max_recent_messages:]

    return {
        "thread_id": thread.thread_id,
        "paper_id": thread.paper_id,
        "initial_question": thread.question,
        "origin": serialize_region(thread.origin),
        "current_focus": {
            "pdf_page": current_pdf_page,
            "region": serialize_region(current_region),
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


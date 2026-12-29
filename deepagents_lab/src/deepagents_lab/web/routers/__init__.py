"""Web API 业务域路由包：按健康检查、论文资产/入库、多模态问答、翻译、PPT 隔离拆分。"""

from .health import build_health_router
from .notes import build_notes_router
from .papers import build_papers_router
from .ppt import build_ppt_router
from .qa import build_qa_router
from .translation import build_translation_router

__all__ = [
    "build_health_router",
    "build_notes_router",
    "build_papers_router",
    "build_ppt_router",
    "build_qa_router",
    "build_translation_router",
]

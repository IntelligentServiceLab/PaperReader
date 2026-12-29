"""无状态精读笔记 AI 梳理整理路由（严禁持有 ctx.lock，仅做预览不改库）。"""

from __future__ import annotations

from contextlib import ExitStack
from typing import Any
import uuid

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse

from ...llm_client_factory import build_openai_client
from ...llm_errors import log_llm_error
from ...note_organizer import make_compat_note_organizer_llm, organize_note_markdown
from ...object_enrich import _resolve_vlm_config
from ..context import AppContext
from ..schemas import OrganizeNoteRequest
from ..security import extract_user_llm_custom_headers


def build_notes_router(ctx: AppContext) -> APIRouter:
    """构造无状态精读笔记 AI 梳理预览路由。

    参数：
        ctx：应用共享上下文实例。
    """
    router = APIRouter(tags=["notes"])

    @router.post("/api/notes/organize")
    def organize_note(
        req: OrganizeNoteRequest,
        request: Request,
    ) -> Any:
        """无状态精读笔记 AI 梳理整理端点：严禁持有 `ctx.lock`，复用统一错误归一化层。"""
        user_llm = ctx.require_user_llm(request)
        user_custom_headers = extract_user_llm_custom_headers(request)
        if not (req.incoming_content or "").strip():
            raise HTTPException(status_code=400, detail="待整理的新内容不能为空。")
        with ExitStack() as req_stack:
            try:
                if ctx.note_organizer_llm is not None:
                    llm_fn = ctx.note_organizer_llm
                else:
                    api_key, base_url, model = (
                        user_llm if user_llm is not None else _resolve_vlm_config(ctx.env_file)
                    )
                    client = req_stack.enter_context(
                        build_openai_client(
                            api_key,
                            base_url,
                            timeout=60.0,
                            max_retries=0,
                            custom_headers=user_custom_headers,
                            session_id=f"note-organize:{uuid.uuid4().hex[:12]}",
                        )
                    )
                    llm_fn = make_compat_note_organizer_llm(client, model)
                return organize_note_markdown(
                    existing_note=req.existing_note,
                    incoming_content=req.incoming_content,
                    question_context=req.question_context,
                    mode=req.mode,
                    custom_instruction=req.custom_instruction,
                    llm_caller=llm_fn,
                )
            except HTTPException:
                raise
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            except Exception as exc:
                err = log_llm_error(
                    exc,
                    stage="note_organize",
                    model=user_llm[2] if user_llm is not None else None,
                    base_url=user_llm[1] if user_llm is not None else None,
                )
                return JSONResponse(
                    status_code=err.http_status,
                    content={
                        "detail": err.format_user_detail(),
                        "message": err.user_message,
                        "raw_detail": err.raw_detail,
                        "error_code": err.code,
                    },
                )

    return router

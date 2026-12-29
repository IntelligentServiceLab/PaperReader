"""论文全文翻译路由（SQLite WAL 缓存 + P0/P1 优先级调度）。"""

from __future__ import annotations

from collections.abc import Callable
from contextlib import ExitStack
import json
from pathlib import Path
import queue
import threading
from typing import Any
from urllib.parse import quote
import uuid

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import JSONResponse, StreamingResponse

from ...llm_client_factory import build_openai_client
from ...llm_errors import log_llm_error
from ...mineru import MinerUDocument
from ...object_enrich import _resolve_vlm_config
from ...translation import (
    TranslationCoordinator,
    TranslationLLM,
    TranslationRateLimiter,
    TranslationStore,
    make_compat_translation_llm,
    quick_translate_text,
    retry_single_block,
)
from ..context import AppContext
from ..schemas import QuickTranslateRequest, TranslateLangRequest, TranslatePagesRequest
from ..security import extract_user_llm_custom_headers


def build_translation_router(ctx: AppContext) -> APIRouter:
    """构造论文全文翻译、按页翻译、取消与单块重试路由。

    参数：
        ctx：应用共享上下文实例。
    """
    router = APIRouter(tags=["translation"])

    def _get_translation_context(
        paper_id: str,
        lang: str,
    ) -> tuple[Path, MinerUDocument, TranslationStore, TranslationCoordinator]:
        """获取指定论文与目标语种的文档、SQLite 翻译缓存与调度器实例。

        参数：
            paper_id：目标论文唯一标识。
            lang：目标翻译语种（如 `zh-CN`）。
        """
        cleaned_lang = (lang or "zh-CN").strip() or "zh-CN"
        with ctx.lock:
            paper = ctx.get_paper_record(paper_id)
            mineru_dir = Path(paper["mineru_dir"])
            doc = ctx.get_document(paper_id)
            t_store = ctx.translation_stores.get(paper_id)
            if t_store is None:
                t_store = TranslationStore(mineru_dir / "translation" / "cache.sqlite3")
                ctx.translation_stores[paper_id] = t_store
            t_store.ensure_initialized(doc, cleaned_lang)
            coord_key = (paper_id, cleaned_lang)
            coord = ctx.translation_coordinators.get(coord_key)
            if coord is None:
                coord = TranslationCoordinator(t_store, doc, cleaned_lang)
                ctx.translation_coordinators[coord_key] = coord
            return mineru_dir, doc, t_store, coord

    def _make_translation_img_builder(paper_id: str, mineru_dir: Path) -> Callable[[str], str | None]:
        """构造将 MinerU 相对裁图路径转为 `/api/papers/{paper_id}/crop?path=...` 的回调。

        参数：
            paper_id：所属论文标识。
            mineru_dir：MinerU 解包根目录。
        """
        resolved_root = mineru_dir.resolve()
        images_root = (resolved_root / "images").resolve()

        def _build(raw_path: str) -> str | None:
            cleaned = (raw_path or "").strip()
            if not cleaned:
                return None
            if "/" not in cleaned:
                cleaned = f"images/{cleaned}"
            candidate = (resolved_root / cleaned).resolve()
            if not candidate.is_relative_to(images_root) or not candidate.is_file():
                return None
            rel = candidate.relative_to(resolved_root).as_posix()
            return f"/api/papers/{quote(paper_id, safe='')}/crop?path={quote(rel, safe='/')}"

        return _build

    def _open_translation_llm(
        user_llm: tuple[str, str, str] | None,
        stack: ExitStack,
        *,
        user_custom_headers: dict[str, str] | None = None,
        session_id: str | None = None,
        rate_limiter: TranslationRateLimiter | None = None,
        cancel_event: threading.Event | None = None,
    ) -> tuple[TranslationLLM, str]:
        """构造当前请求使用的翻译模型回调（支持测试注入、BYOK 与 `.env` 回退）。

        参数：
            user_llm：可选请求级 BYOK 三元组 `(api_key, base_url, model)`。
            stack：用于管理 OpenAI 客户端生命周期的上下文栈。
            user_custom_headers：可选自定义上游请求头（支持 `{{session_id}}` / `{{request_id}}`）。
            session_id：稳定任务标识（如 `translate:{paper_id}:{lang}`）。
            rate_limiter：可选任务级共享限流状态控制器。
            cancel_event：可选取消事件，支持退避/冷却等待期间秒级中断。
        """
        if ctx.translation_llm is not None:
            return ctx.translation_llm, "custom"
        api_key, base_url, model = (
            user_llm if user_llm is not None else _resolve_vlm_config(ctx.env_file)
        )
        client = stack.enter_context(
            build_openai_client(
                api_key,
                base_url,
                timeout=120.0,
                max_retries=0,
                custom_headers=user_custom_headers,
                session_id=session_id,
            )
        )
        return (
            make_compat_translation_llm(
                client,
                model,
                rate_limiter=rate_limiter,
                cancel_event=cancel_event,
            ),
            model,
        )

    def _stream_translation_pages(
        paper_id: str,
        pages: list[int] | None,
        lang: str,
        *,
        priority: int,
        user_llm: tuple[str, str, str] | None,
        user_custom_headers: dict[str, str] | None = None,
    ) -> StreamingResponse:
        """统一执行 P0 按页或 P1 全篇翻译并返回 SSE 事件流。"""
        cleaned_lang = (lang or "zh-CN").strip() or "zh-CN"
        mineru_dir, _doc, t_store, coord = _get_translation_context(paper_id, cleaned_lang)
        img_builder = _make_translation_img_builder(paper_id, mineru_dir)
        target_pages = (
            list(pages)
            if pages is not None
            else t_store.list_pending_pages(cleaned_lang)
        )

        events_q: queue.Queue[dict[str, Any] | None] = queue.Queue()

        def _worker() -> None:
            with ExitStack() as req_stack:
                try:
                    llm_fn, model_name = _open_translation_llm(
                        user_llm,
                        req_stack,
                        user_custom_headers=user_custom_headers,
                        session_id=f"translate:{paper_id}:{cleaned_lang}",
                        rate_limiter=coord.rate_limiter,
                        cancel_event=coord.cancel_event,
                    )
                    for event in coord.run_pages_events(
                        target_pages,
                        llm_fn,
                        priority=priority,
                        model_name=model_name,
                        img_url_builder=img_builder,
                        on_rate_limit=events_q.put,
                    ):
                        events_q.put(event)
                except Exception as exc:
                    err = log_llm_error(
                        exc,
                        stage="translation",
                        model=user_llm[2] if user_llm is not None else None,
                        base_url=user_llm[1] if user_llm is not None else None,
                    )
                    events_q.put(
                        {
                            "type": "error",
                            "detail": err.format_user_detail(),
                            "message": err.user_message,
                            "raw_detail": err.raw_detail,
                            "error_code": err.code,
                        }
                    )
                finally:
                    events_q.put(None)

        threading.Thread(target=_worker, daemon=True).start()

        def _event_stream():
            while True:
                item = events_q.get()
                if item is None:
                    break
                yield f"data: {json.dumps(item, ensure_ascii=False)}\n\n"

        return StreamingResponse(
            _event_stream(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    @router.get("/api/papers/{paper_id}/translation")
    def get_paper_translation(
        paper_id: str,
        lang: str = Query(default="zh-CN"),
    ) -> dict[str, Any]:
        """获取指定论文的全文翻译缓存快照与页级状态。"""
        cleaned_lang = (lang or "zh-CN").strip() or "zh-CN"
        mineru_dir, _doc, t_store, coord = _get_translation_context(paper_id, cleaned_lang)
        img_builder = _make_translation_img_builder(paper_id, mineru_dir)
        snap = t_store.get_snapshot(
            cleaned_lang,
            running=coord.is_running,
            img_url_builder=img_builder,
        )
        return {"paper_id": paper_id, **snap}

    @router.post("/api/papers/{paper_id}/translation/pages")
    def translate_paper_pages(
        paper_id: str,
        req: TranslatePagesRequest,
        request: Request,
    ) -> StreamingResponse:
        """以 P0 高优先级按需翻译指定页，返回 SSE 事件流。"""
        user_llm = ctx.require_user_llm(request)
        user_custom_headers = extract_user_llm_custom_headers(request)
        return _stream_translation_pages(
            paper_id,
            req.pages,
            req.lang,
            priority=0,
            user_llm=user_llm,
            user_custom_headers=user_custom_headers,
        )

    @router.post("/api/papers/{paper_id}/translation/full")
    def translate_paper_full(
        paper_id: str,
        req: TranslateLangRequest,
        request: Request,
    ) -> StreamingResponse:
        """将全篇未完成页以 P1 优先级入队翻译，返回 SSE 事件流（支持期间 P0 插队）。"""
        user_llm = ctx.require_user_llm(request)
        user_custom_headers = extract_user_llm_custom_headers(request)
        return _stream_translation_pages(
            paper_id,
            None,
            req.lang,
            priority=1,
            user_llm=user_llm,
            user_custom_headers=user_custom_headers,
        )

    @router.post("/api/papers/{paper_id}/translation/cancel")
    def cancel_paper_translation(
        paper_id: str,
        req: TranslateLangRequest,
    ) -> dict[str, Any]:
        """取消指定论文后台全篇翻译队列（已完成页保留在 SQLite）。"""
        cleaned_lang = (req.lang or "zh-CN").strip() or "zh-CN"
        _mineru_dir, _doc, _t_store, coord = _get_translation_context(paper_id, cleaned_lang)
        coord.cancel()
        return {"ok": True, "cancelled": True}

    @router.post("/api/papers/{paper_id}/translation/blocks/{block_id}/retry")
    def retry_translation_block(
        paper_id: str,
        block_id: str,
        req: TranslateLangRequest,
        request: Request,
    ) -> Any:
        """重新翻译单个结构化块并写回 SQLite 缓存；上游 LLM 异常归一化为准确 HTTP 状态码。"""
        user_llm = ctx.require_user_llm(request)
        user_custom_headers = extract_user_llm_custom_headers(request)
        cleaned_lang = (req.lang or "zh-CN").strip() or "zh-CN"
        mineru_dir, _doc, t_store, _coord = _get_translation_context(paper_id, cleaned_lang)
        img_builder = _make_translation_img_builder(paper_id, mineru_dir)
        meta = t_store.get_meta(cleaned_lang) or {}
        with ExitStack() as req_stack:
            try:
                llm_fn, _model = _open_translation_llm(
                    user_llm,
                    req_stack,
                    user_custom_headers=user_custom_headers,
                    session_id=f"translate:{paper_id}:{cleaned_lang}",
                )
                updated, usage = retry_single_block(
                    t_store,
                    block_id,
                    cleaned_lang,
                    llm_fn,
                    glossary=meta.get("glossary") or {},
                    force=bool(req.force),
                )
            except KeyError as exc:
                raise HTTPException(status_code=404, detail=f"未找到块：{block_id}") from exc
            except HTTPException:
                raise
            except Exception as exc:
                err = log_llm_error(
                    exc,
                    stage="translation_retry",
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
        raw_img = updated.pop("img_path", "")
        updated["img_url"] = img_builder(raw_img) if raw_img else None
        return {"ok": True, "block": updated, "usage": usage}

    @router.post("/api/translate/quick")
    def quick_translate(
        req: QuickTranslateRequest,
        request: Request,
    ) -> Any:
        """无状态轻量划词快译端点：严禁持有 ctx.lock，遇 429 立即返回归一化错误以免气泡长时间挂起。"""
        user_llm = ctx.require_user_llm(request)
        user_custom_headers = extract_user_llm_custom_headers(request)
        if not (req.text or "").strip():
            raise HTTPException(status_code=400, detail="待翻译文本不能为空。")
        with ExitStack() as req_stack:
            try:
                if ctx.translation_llm is not None:
                    llm_fn = ctx.translation_llm
                else:
                    api_key, base_url, model = (
                        user_llm if user_llm is not None else _resolve_vlm_config(ctx.env_file)
                    )
                    client = req_stack.enter_context(
                        build_openai_client(
                            api_key,
                            base_url,
                            timeout=45.0,
                            max_retries=0,
                            custom_headers=user_custom_headers,
                            session_id=f"quick-translate:{uuid.uuid4().hex[:12]}",
                        )
                    )
                    llm_fn = make_compat_translation_llm(
                        client,
                        model,
                        empty_retries=1,
                        network_retries=1,
                        backoff_delays=(0.5,),
                        rate_limit_retries=0,
                    )
                return quick_translate_text(
                    req.text,
                    llm_fn,
                    target_lang=req.target_lang,
                    context_hint=req.context_hint,
                )
            except HTTPException:
                raise
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            except Exception as exc:
                err = log_llm_error(
                    exc,
                    stage="quick_translate",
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

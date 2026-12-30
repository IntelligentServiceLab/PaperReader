"""单篇多模态问答、文档标签、会话恢复与运行中断路由。"""

from __future__ import annotations

from contextlib import ExitStack
import json
from pathlib import Path
import queue
import threading
from typing import Any
import uuid

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse

from ...agent.context_manager import _EPOCH_MAX_IMAGES
from ...agent.graph import (
    _STATUS_EMITTER,
    _TOKEN_EMITTER,
    PlannerCaller,
    ReflectorCaller,
    create_callers_from_config,
)
from ...agent.model_limits import build_context_status, resolve_effective_context_window
from ...agent.state import Region, RunBudget
from ...llm_errors import log_llm_error
from ...rag_answer import AnswerCaller
from ..security import extract_user_llm_context_window, extract_user_llm_custom_headers
from ..context import (
    DEFAULT_REGION_QUESTION,
    DEFAULT_VISUAL_QUESTION,
    MAX_ASK_REGIONS,
    AppContext,
    delete_thread_user_images,
    enrich_message_user_images,
    enrich_region_crops,
    enrich_sent_images,
    enrich_user_images,
    save_multi_region_crops,
    save_region_crops,
    save_user_images,
    validate_and_decode_multi_region_crops,
    validate_and_decode_region_crops,
    validate_and_decode_user_images,
)
from ..schemas import AskRequest, InterruptRequest, UpdateThreadRequest


def build_qa_router(ctx: AppContext) -> APIRouter:
    """构造文档标签、会话历史、多模态同步/SSE 问答与中断路由。

    参数：
        ctx：应用共享上下文实例。
    """
    router = APIRouter(tags=["qa"])

    def _parse_optional_region(region_payload: Any) -> Region | None:
        """校验并将请求体中的选区载荷转换为 `Region` 对象；坐标非法时抛出 HTTP 400。

        参数：
            region_payload：Pydantic `RegionPayload` 或 `None`。
        """
        if region_payload is None:
            return None
        try:
            return Region(pdf_page=region_payload.pdf_page, bbox=region_payload.bbox)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    def _parse_multi_regions(region_payloads: list[Any] | None) -> list[tuple[Region, str]]:
        """校验多选区数组配额及每项 0–1000 归一化坐标，返回 `(Region, selected_text)` 列表。"""
        items = list(region_payloads or [])
        if not items:
            return []
        if len(items) > MAX_ASK_REGIONS:
            raise HTTPException(
                status_code=400,
                detail=f"单次提问最多同时附加 {MAX_ASK_REGIONS} 个选区。",
            )
        parsed: list[tuple[Region, str]] = []
        for idx, item in enumerate(items, start=1):
            try:
                reg = Region(pdf_page=item.pdf_page, bbox=item.bbox)
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=f"第 {idx} 个选区坐标非法：{exc}") from exc
            parsed.append((reg, str(getattr(item, "selected_text", "") or "")))
        return parsed

    def _remove_saved_image_files(
        saved_user_images: list[dict[str, Any]],
        saved_region_crops: dict[str, Any],
    ) -> None:
        """在已有会话续聊失败时，仅精确删除本次请求新落盘的图片文件（含多选区 items），绝不影响历史图片。"""
        candidates: list[str] = []
        for item in saved_user_images or []:
            if isinstance(item, dict) and item.get("abs_path"):
                candidates.append(str(item["abs_path"]))
        if isinstance(saved_region_crops, dict):
            for key in ("focus", "context"):
                slot = saved_region_crops.get(key)
                if isinstance(slot, dict) and slot.get("abs_path"):
                    candidates.append(str(slot["abs_path"]))
            raw_items = saved_region_crops.get("items")
            if isinstance(raw_items, list):
                for item in raw_items:
                    if isinstance(item, dict) and item.get("abs_path"):
                        candidates.append(str(item["abs_path"]))
        for raw_path in candidates:
            try:
                Path(raw_path).unlink(missing_ok=True)
            except OSError:
                pass

    def _execute_ask(
        paper_id: str,
        req: AskRequest,
        *,
        user_llm: tuple[str, str, str] | None = None,
        user_custom_headers: dict[str, str] | None = None,
        context_window_tokens: int | None = None,
        context_window_source: str | None = None,
        error_usage_out: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """在锁保护下执行一次选区/标签/自由会话问答并补充可预览裁图 URL。

        参数：
            paper_id：目标论文标识。
            req：问答请求体。
            user_llm：可选按请求透传的 `(api_key, base_url, model)`，仅用于本次请求并在结束后关闭客户端。
            user_custom_headers：可选自定义上游请求头（按最终稳定 `thread_id` 渲染 `{{session_id}}`）。
        """
        cleaned_question = (req.question or "").strip()
        decoded_images = validate_and_decode_user_images(req.images)
        has_multi_regions = bool(req.regions)
        multi_regions = _parse_multi_regions(req.regions) if has_multi_regions else []
        decoded_multi_crops = (
            validate_and_decode_multi_region_crops(req.regions) if has_multi_regions else []
        )
        decoded_region_crops = (
            {} if has_multi_regions else validate_and_decode_region_crops(req.region_crops)
        )
        if (
            not cleaned_question
            and not decoded_images
            and not decoded_region_crops
            and not decoded_multi_crops
            and not multi_regions
        ):
            raise HTTPException(status_code=400, detail="问题、图片或论文选区至少提供一项。")
        if not cleaned_question:
            cleaned_question = (
                DEFAULT_VISUAL_QUESTION
                if (decoded_images or decoded_region_crops or decoded_multi_crops)
                else DEFAULT_REGION_QUESTION
            )
        # 在保存图片或获取全局锁前先完成选区坐标校验，确保非法坐标立即返回 HTTP 400。
        validated_region = (
            multi_regions[0][0]
            if multi_regions
            else _parse_optional_region(req.region)
        )
        effective_selected_text = (
            multi_regions[0][1] if multi_regions else req.selected_text
        )

        def _save_request_region_crops(mineru_dir: Path, thread_id: str) -> dict[str, Any]:
            if has_multi_regions:
                saved_items = save_multi_region_crops(
                    decoded_multi_crops, mineru_dir=mineru_dir, thread_id=thread_id
                )
                return {"items": saved_items} if saved_items else {}
            return save_region_crops(
                decoded_region_crops, mineru_dir=mineru_dir, thread_id=thread_id
            )

        default_budget = RunBudget()
        budget = RunBudget(
            max_steps=req.max_steps if req.max_steps is not None else default_budget.max_steps,
            max_images=req.max_images if req.max_images is not None else default_budget.max_images,
            max_parents=req.max_parents if req.max_parents is not None else default_budget.max_parents,
            max_tool_calls=(
                req.max_tool_calls if req.max_tool_calls is not None else default_budget.max_tool_calls
            ),
        )

        with ExitStack() as req_stack:
            def _open_callers_for_session(session_id: str) -> tuple[PlannerCaller | None, ReflectorCaller | None, AnswerCaller | None]:
                if user_llm is None:
                    return None, None, None
                req_client, p_ovr, r_ovr, a_ovr = create_callers_from_config(
                    *user_llm,
                    custom_headers=user_custom_headers,
                    session_id=session_id,
                )
                req_stack.enter_context(req_client)
                return p_ovr, r_ovr, a_ovr

            with ctx.lock:
                store_inst = ctx.get_store()
                if req.thread_id:
                    thread_record = next(
                        (item for item in store_inst.list_threads() if item["thread_id"] == req.thread_id),
                        None,
                    )
                    if thread_record is None:
                        raise HTTPException(status_code=404, detail=f"未找到会话：{req.thread_id}")
                    if thread_record["paper_id"] != paper_id:
                        raise HTTPException(status_code=400, detail="会话与当前论文不匹配。")
                    p_ovr, r_ovr, a_ovr = _open_callers_for_session(req.thread_id)
                    service, mineru_dir = ctx.get_service(
                        paper_id,
                        planner_override=p_ovr,
                        reflector_override=r_ovr,
                        answerer_override=a_ovr,
                    )
                    try:
                        saved_user_images = save_user_images(
                            decoded_images, mineru_dir=mineru_dir, thread_id=req.thread_id
                        )
                        saved_region_crops = _save_request_region_crops(mineru_dir, req.thread_id)
                    except ValueError as exc:
                        raise HTTPException(status_code=400, detail=str(exc)) from exc
                    try:
                        result = service.ask_in_thread(
                            req.thread_id,
                            cleaned_question,
                            override_region=validated_region,
                            override_selected_text=effective_selected_text,
                            override_regions=multi_regions or None,
                            budget=budget,
                            user_images=saved_user_images or None,
                            region_crops=saved_region_crops or None,
                            context_window_tokens=context_window_tokens,
                            context_window_source=context_window_source,
                            error_usage_out=error_usage_out,
                        )
                    except Exception:
                        _remove_saved_image_files(saved_user_images, saved_region_crops)
                        raise
                elif req.annotation_id:
                    try:
                        opened = store_inst.open_annotation(req.annotation_id)
                    except KeyError as exc:
                        raise HTTPException(
                            status_code=404, detail=f"未找到标签：{req.annotation_id}"
                        ) from exc
                    if opened["annotation"]["paper_id"] != paper_id:
                        raise HTTPException(status_code=400, detail="标签与当前论文不匹配。")
                    p_ovr, r_ovr, a_ovr = _open_callers_for_session(opened["thread_id"])
                    service, mineru_dir = ctx.get_service(
                        paper_id,
                        planner_override=p_ovr,
                        reflector_override=r_ovr,
                        answerer_override=a_ovr,
                    )
                    try:
                        saved_user_images = save_user_images(
                            decoded_images, mineru_dir=mineru_dir, thread_id=opened["thread_id"]
                        )
                        saved_region_crops = _save_request_region_crops(mineru_dir, opened["thread_id"])
                    except ValueError as exc:
                        raise HTTPException(status_code=400, detail=str(exc)) from exc
                    try:
                        result = service.ask_in_thread(
                            opened["thread_id"],
                            cleaned_question,
                            override_region=validated_region,
                            override_selected_text=effective_selected_text,
                            override_regions=multi_regions or None,
                            budget=budget,
                            user_images=saved_user_images or None,
                            region_crops=saved_region_crops or None,
                            context_window_tokens=context_window_tokens,
                            context_window_source=context_window_source,
                            error_usage_out=error_usage_out,
                        )
                    except Exception:
                        _remove_saved_image_files(saved_user_images, saved_region_crops)
                        raise
                elif validated_region is not None:
                    new_thread_id = f"thr_{uuid.uuid4().hex[:12]}"
                    p_ovr, r_ovr, a_ovr = _open_callers_for_session(new_thread_id)
                    service, mineru_dir = ctx.get_service(
                        paper_id,
                        planner_override=p_ovr,
                        reflector_override=r_ovr,
                        answerer_override=a_ovr,
                    )
                    saved_user_images = save_user_images(
                        decoded_images, mineru_dir=mineru_dir, thread_id=new_thread_id
                    )
                    saved_region_crops = _save_request_region_crops(mineru_dir, new_thread_id)
                    try:
                        if req.pin_annotation:
                            result = service.ask_with_selection(
                                cleaned_question,
                                validated_region,
                                selected_text=effective_selected_text,
                                regions=multi_regions or None,
                                note=req.note,
                                thread_id=new_thread_id,
                                budget=budget,
                                user_images=saved_user_images or None,
                                region_crops=saved_region_crops or None,
                                context_window_tokens=context_window_tokens,
                                context_window_source=context_window_source,
                                error_usage_out=error_usage_out,
                            )
                        else:
                            # 统一会话模式：携带选区作为首轮上下文芯片落盘至 messages.region_json，不钉永久标签框。
                            result = service.ask_new_thread(
                                cleaned_question,
                                region=validated_region,
                                selected_text=effective_selected_text,
                                regions=multi_regions or None,
                                thread_id=new_thread_id,
                                budget=budget,
                                user_images=saved_user_images or None,
                                region_crops=saved_region_crops or None,
                                context_window_tokens=context_window_tokens,
                                context_window_source=context_window_source,
                                error_usage_out=error_usage_out,
                            )
                    except Exception:
                        if saved_user_images or saved_region_crops:
                            delete_thread_user_images(mineru_dir=mineru_dir, thread_id=new_thread_id)
                        raise
                else:
                    new_thread_id = f"thr_{uuid.uuid4().hex[:12]}"
                    p_ovr, r_ovr, a_ovr = _open_callers_for_session(new_thread_id)
                    service, mineru_dir = ctx.get_service(
                        paper_id,
                        planner_override=p_ovr,
                        reflector_override=r_ovr,
                        answerer_override=a_ovr,
                    )
                    saved_user_images = save_user_images(
                        decoded_images, mineru_dir=mineru_dir, thread_id=new_thread_id
                    )
                    saved_region_crops = save_region_crops(
                        decoded_region_crops, mineru_dir=mineru_dir, thread_id=new_thread_id
                    )
                    try:
                        result = service.ask_new_thread(
                            cleaned_question,
                            thread_id=new_thread_id,
                            budget=budget,
                            user_images=saved_user_images or None,
                            region_crops=saved_region_crops or None,
                            context_window_tokens=context_window_tokens,
                            context_window_source=context_window_source,
                            error_usage_out=error_usage_out,
                        )
                    except Exception:
                        if saved_user_images or saved_region_crops:
                            delete_thread_user_images(mineru_dir=mineru_dir, thread_id=new_thread_id)
                        raise

                result = dict(result)
                result["sent_images"] = enrich_sent_images(
                    result.get("sent_images") or [],
                    paper_id=paper_id,
                    mineru_dir=mineru_dir,
                )
                result["user_images"] = enrich_user_images(
                    result.get("user_images") or [],
                    paper_id=paper_id,
                    mineru_dir=mineru_dir,
                )
                result["region_crops"] = enrich_region_crops(
                    result.get("region_crops") or {},
                    paper_id=paper_id,
                    mineru_dir=mineru_dir,
                )
        return result

    @router.get("/api/papers/{paper_id}/annotations")
    def list_paper_annotations(paper_id: str) -> dict[str, Any]:
        """列出钉在指定论文上的全部持久化文档标签。"""
        with ctx.lock:
            ctx.get_paper_record(paper_id)
            annotations = ctx.get_store().list_annotations(paper_id)
        return {"annotations": annotations}

    @router.get("/api/annotations/{annotation_id}")
    def open_annotation(annotation_id: str, request: Request) -> dict[str, Any]:
        """恢复指定标签、绑定会话、完整历史消息及每条消息的引用坐标（不重跑模型）。"""
        req_window, req_source = extract_user_llm_context_window(request)
        with ctx.lock:
            store_inst = ctx.get_store()
            try:
                opened = store_inst.open_annotation(annotation_id)
            except KeyError as exc:
                raise HTTPException(status_code=404, detail=f"未找到标签：{annotation_id}") from exc
            paper_id = opened["annotation"]["paper_id"]
            try:
                paper = ctx.get_paper_record(paper_id)
                mineru_dir = Path(paper["mineru_dir"])
                latest_run = opened.get("latest_run")
                if isinstance(latest_run, dict) and latest_run.get("sent_images"):
                    latest_run = dict(latest_run)
                    latest_run["sent_images"] = enrich_sent_images(
                        latest_run["sent_images"],
                        paper_id=paper_id,
                        mineru_dir=mineru_dir,
                    )
                    opened["latest_run"] = latest_run
                if opened.get("messages"):
                    opened["messages"] = enrich_message_user_images(
                        opened["messages"],
                        paper_id=paper_id,
                        mineru_dir=mineru_dir,
                    )
            except HTTPException:
                pass
            eff_window, eff_source = resolve_effective_context_window(
                explicit_tokens=req_window,
                explicit_source=req_source,
                model_name=(request.headers.get("X-User-LLM-Model") or "").strip() or None,
            )
            opened["context_status"] = build_context_status(
                store_inst.get_thread_epoch(opened["thread_id"]),
                context_window_tokens=eff_window,
                context_window_source=eff_source,
                max_images=_EPOCH_MAX_IMAGES,
            )
        return opened

    @router.delete("/api/annotations/{annotation_id}")
    def delete_annotation(annotation_id: str) -> dict[str, Any]:
        """删除指定文档标签及其绑定的会话、消息历史、纪元状态与该会话上传的图片目录。"""
        with ctx.lock:
            try:
                deleted = ctx.get_store().delete_annotation(annotation_id)
            except KeyError as exc:
                raise HTTPException(status_code=404, detail=f"未找到标签：{annotation_id}") from exc
            tid = str(deleted.get("thread_id") or "")
            pid = str(deleted.get("paper_id") or "")
            if tid and pid:
                try:
                    paper = ctx.get_paper_record(pid)
                    delete_thread_user_images(
                        mineru_dir=Path(paper["mineru_dir"]),
                        thread_id=tid,
                    )
                except HTTPException:
                    pass
            return deleted

    @router.get("/api/papers/{paper_id}/threads")
    def list_paper_threads(paper_id: str) -> dict[str, Any]:
        """列出指定论文的全部会话列表，按最近更新时间倒序排列。"""
        with ctx.lock:
            ctx.get_paper_record(paper_id)
            threads = ctx.get_store().list_threads(paper_id)
        return {"threads": threads}

    @router.get("/api/threads/{thread_id}")
    def open_thread(thread_id: str, request: Request) -> dict[str, Any]:
        """恢复指定会话的元数据、完整历史消息及最近一次运行状态（不重跑模型）。"""
        req_window, req_source = extract_user_llm_context_window(request)
        with ctx.lock:
            store_inst = ctx.get_store()
            thread_record = next(
                (item for item in store_inst.list_threads() if item["thread_id"] == thread_id),
                None,
            )
            if thread_record is None:
                raise HTTPException(status_code=404, detail=f"未找到会话：{thread_id}")
            messages = store_inst.get_thread_history(thread_id)
            latest_run = store_inst.get_latest_run(thread_id)
            try:
                paper = ctx.get_paper_record(thread_record["paper_id"])
                mineru_dir = Path(paper["mineru_dir"])
                if isinstance(latest_run, dict) and latest_run.get("sent_images"):
                    latest_run = dict(latest_run)
                    latest_run["sent_images"] = enrich_sent_images(
                        latest_run["sent_images"],
                        paper_id=thread_record["paper_id"],
                        mineru_dir=mineru_dir,
                    )
                if messages:
                    messages = enrich_message_user_images(
                        messages,
                        paper_id=thread_record["paper_id"],
                        mineru_dir=mineru_dir,
                    )
            except HTTPException:
                pass
            eff_window, eff_source = resolve_effective_context_window(
                explicit_tokens=req_window,
                explicit_source=req_source,
                model_name=(request.headers.get("X-User-LLM-Model") or "").strip() or None,
            )
            context_status = build_context_status(
                store_inst.get_thread_epoch(thread_id),
                context_window_tokens=eff_window,
                context_window_source=eff_source,
                max_images=_EPOCH_MAX_IMAGES,
            )
        return {
            "thread": thread_record,
            "messages": messages,
            "latest_run": latest_run,
            "context_status": context_status,
        }

    @router.patch("/api/threads/{thread_id}")
    def rename_thread(thread_id: str, req: UpdateThreadRequest) -> dict[str, Any]:
        """重命名指定会话并刷新更新时间。"""
        with ctx.lock:
            try:
                thread = ctx.get_store().rename_thread(thread_id, req.title)
            except KeyError as exc:
                raise HTTPException(status_code=404, detail=f"未找到会话：{thread_id}") from exc
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
        return thread

    @router.delete("/api/threads/{thread_id}")
    def delete_thread(thread_id: str) -> dict[str, Any]:
        """删除指定会话（级联清理消息、运行记录、纪元状态、旧标签与该会话上传图片目录）。"""
        with ctx.lock:
            try:
                deleted = ctx.get_store().delete_thread(thread_id)
            except KeyError as exc:
                raise HTTPException(status_code=404, detail=f"未找到会话：{thread_id}") from exc
            pid = str(deleted.get("paper_id") or "")
            if pid:
                try:
                    paper = ctx.get_paper_record(pid)
                    delete_thread_user_images(
                        mineru_dir=Path(paper["mineru_dir"]),
                        thread_id=thread_id,
                    )
                except HTTPException:
                    pass
            return deleted

    @router.post("/api/papers/{paper_id}/ask")
    def ask_paper(paper_id: str, req: AskRequest, request: Request) -> Any:
        """统一多模态 Agent 问答入口，支持选区新建标签、同标签续聊或全篇自由对话。"""
        user_llm = ctx.require_user_llm(request)
        user_custom_headers = extract_user_llm_custom_headers(request)
        req_window, req_source = extract_user_llm_context_window(request)
        eff_window, eff_source = resolve_effective_context_window(
            explicit_tokens=req_window,
            explicit_source=req_source,
            model_name=user_llm[2] if user_llm is not None else None,
        )
        try:
            return _execute_ask(
                paper_id,
                req,
                user_llm=user_llm,
                user_custom_headers=user_custom_headers,
                context_window_tokens=eff_window,
                context_window_source=eff_source,
            )
        except HTTPException:
            raise
        except Exception as exc:
            err = log_llm_error(
                exc,
                stage="qa",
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

    @router.post("/api/threads/{thread_id}/compact")
    def compact_thread(thread_id: str, request: Request) -> Any:
        """手动压缩指定会话的当前上下文纪元并释放旧图，适合在同一会话中切换话题。"""
        user_llm = ctx.require_user_llm(request)
        user_custom_headers = extract_user_llm_custom_headers(request)
        req_window, req_source = extract_user_llm_context_window(request)
        eff_window, eff_source = resolve_effective_context_window(
            explicit_tokens=req_window,
            explicit_source=req_source,
            model_name=user_llm[2] if user_llm is not None else None,
        )
        try:
            with ExitStack() as req_stack:
                p_ovr: PlannerCaller | None = None
                r_ovr: ReflectorCaller | None = None
                a_ovr: AnswerCaller | None = None
                if user_llm is not None:
                    req_client, p_ovr, r_ovr, a_ovr = create_callers_from_config(
                        *user_llm,
                        custom_headers=user_custom_headers,
                        session_id=thread_id,
                    )
                    req_stack.enter_context(req_client)
                with ctx.lock:
                    store_inst = ctx.get_store()
                    thread_record = next(
                        (item for item in store_inst.list_threads() if item["thread_id"] == thread_id),
                        None,
                    )
                    if thread_record is None:
                        raise HTTPException(status_code=404, detail=f"未找到会话：{thread_id}")
                    service, _ = ctx.get_service(
                        thread_record["paper_id"],
                        planner_override=p_ovr,
                        reflector_override=r_ovr,
                        answerer_override=a_ovr,
                    )
                    return service.compact_thread(
                        thread_id,
                        context_window_tokens=eff_window,
                        context_window_source=eff_source,
                    )
        except HTTPException:
            raise
        except Exception as exc:
            err = log_llm_error(
                exc,
                stage="compact",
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

    @router.post("/api/papers/{paper_id}/ask/stream")
    def ask_paper_stream(paper_id: str, req: AskRequest, request: Request) -> StreamingResponse:
        """SSE 流式问答入口：实时推送节点进度（status）、回答增量（token）与最终结果（done）。"""
        user_llm = ctx.require_user_llm(request)
        user_custom_headers = extract_user_llm_custom_headers(request)
        req_window, req_source = extract_user_llm_context_window(request)
        eff_window, eff_source = resolve_effective_context_window(
            explicit_tokens=req_window,
            explicit_source=req_source,
            model_name=user_llm[2] if user_llm is not None else None,
        )
        has_crops = bool(
            req.region_crops is not None
            and (req.region_crops.focus is not None or req.region_crops.context is not None)
        )
        has_regions = bool(req.regions)
        if not (req.question or "").strip() and not req.images and not has_crops and not has_regions:
            raise HTTPException(status_code=400, detail="问题、图片或论文选区至少提供一项。")
        # 在开启 SSE 流与获取全局锁前完成图片与选区坐标校验，不合法时直接返回 400。
        validate_and_decode_user_images(req.images)
        if has_regions:
            _parse_multi_regions(req.regions)
            validate_and_decode_multi_region_crops(req.regions)
        else:
            validate_and_decode_region_crops(req.region_crops)
            _parse_optional_region(req.region)

        events_q: queue.Queue[dict[str, Any] | None] = queue.Queue()

        def _worker() -> None:
            """在后台线程中运行状态机并将状态与 token 事件推入队列。"""
            t_status = _STATUS_EMITTER.set(lambda ev: events_q.put(ev))
            t_token = _TOKEN_EMITTER.set(
                lambda piece: events_q.put({"type": "token", "content": piece})
            )
            error_usage: dict[str, Any] = {}
            try:
                result = _execute_ask(
                    paper_id,
                    req,
                    user_llm=user_llm,
                    user_custom_headers=user_custom_headers,
                    context_window_tokens=eff_window,
                    context_window_source=eff_source,
                    error_usage_out=error_usage,
                )
                events_q.put({"type": "done", "result": result})
            except HTTPException as exc:
                err_event: dict[str, Any] = {"type": "error", "detail": exc.detail}
                if error_usage:
                    err_event["usage"] = error_usage
                events_q.put(err_event)
            except Exception as exc:
                err = log_llm_error(
                    exc,
                    stage="qa_stream",
                    model=user_llm[2] if user_llm is not None else None,
                    base_url=user_llm[1] if user_llm is not None else None,
                )
                err_event = {
                    "type": "error",
                    "detail": err.format_user_detail(),
                    "message": err.user_message,
                    "raw_detail": err.raw_detail,
                    "error_code": err.code,
                }
                if error_usage:
                    err_event["usage"] = error_usage
                events_q.put(err_event)
            finally:
                _TOKEN_EMITTER.reset(t_token)
                _STATUS_EMITTER.reset(t_status)
                events_q.put(None)

        threading.Thread(target=_worker, daemon=True).start()

        def _event_stream():
            """按 SSE 格式逐条产出 JSON 事件。"""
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

    @router.post("/api/runs/{run_id}/interrupt")
    def interrupt_run(run_id: str, req: InterruptRequest | None = None) -> dict[str, Any]:
        """显式将仍处于 `running` 状态的轮次标记为 `interrupted`。"""
        reason = req.error if req is not None else None
        with ctx.lock:
            try:
                return ctx.get_store().interrupt_run(run_id, error=reason)
            except KeyError as exc:
                raise HTTPException(status_code=404, detail=f"未找到运行记录：{run_id}") from exc
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc

    return router

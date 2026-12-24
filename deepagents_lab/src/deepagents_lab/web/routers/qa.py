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
from fastapi.responses import StreamingResponse

from ...agent.graph import (
    _STATUS_EMITTER,
    _TOKEN_EMITTER,
    PlannerCaller,
    ReflectorCaller,
    create_callers_from_config,
)
from ...agent.state import Region, RunBudget
from ...rag_answer import AnswerCaller
from ..context import (
    DEFAULT_VISUAL_QUESTION,
    AppContext,
    delete_thread_user_images,
    enrich_message_user_images,
    enrich_sent_images,
    enrich_user_images,
    save_user_images,
    validate_and_decode_user_images,
)
from ..schemas import AskRequest, InterruptRequest


def build_qa_router(ctx: AppContext) -> APIRouter:
    """构造文档标签、会话历史、多模态同步/SSE 问答与中断路由。

    参数：
        ctx：应用共享上下文实例。
    """
    router = APIRouter(tags=["qa"])

    def _execute_ask(
        paper_id: str,
        req: AskRequest,
        *,
        user_llm: tuple[str, str, str] | None = None,
    ) -> dict[str, Any]:
        """在锁保护下执行一次选区/标签/自由会话问答并补充可预览裁图 URL。

        参数：
            paper_id：目标论文标识。
            req：问答请求体。
            user_llm：可选按请求透传的 `(api_key, base_url, model)`，仅用于本次请求并在结束后关闭客户端。
        """
        cleaned_question = (req.question or "").strip()
        decoded_images = validate_and_decode_user_images(req.images)
        if not cleaned_question and not decoded_images:
            raise HTTPException(status_code=400, detail="问题或图片至少提供一项。")
        if not cleaned_question and decoded_images:
            cleaned_question = DEFAULT_VISUAL_QUESTION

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
            p_ovr: PlannerCaller | None = None
            r_ovr: ReflectorCaller | None = None
            a_ovr: AnswerCaller | None = None
            if user_llm is not None:
                req_client, p_ovr, r_ovr, a_ovr = create_callers_from_config(*user_llm)
                req_stack.enter_context(req_client)

            with ctx.lock:
                service, mineru_dir = ctx.get_service(
                    paper_id,
                    planner_override=p_ovr,
                    reflector_override=r_ovr,
                    answerer_override=a_ovr,
                )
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
                    try:
                        saved_user_images = save_user_images(
                            decoded_images, mineru_dir=mineru_dir, thread_id=req.thread_id
                        )
                    except ValueError as exc:
                        raise HTTPException(status_code=400, detail=str(exc)) from exc
                    result = service.ask_in_thread(
                        req.thread_id,
                        cleaned_question,
                        budget=budget,
                        user_images=saved_user_images or None,
                    )
                elif req.annotation_id:
                    try:
                        opened = store_inst.open_annotation(req.annotation_id)
                    except KeyError as exc:
                        raise HTTPException(
                            status_code=404, detail=f"未找到标签：{req.annotation_id}"
                        ) from exc
                    if opened["annotation"]["paper_id"] != paper_id:
                        raise HTTPException(status_code=400, detail="标签与当前论文不匹配。")
                    try:
                        saved_user_images = save_user_images(
                            decoded_images, mineru_dir=mineru_dir, thread_id=opened["thread_id"]
                        )
                    except ValueError as exc:
                        raise HTTPException(status_code=400, detail=str(exc)) from exc
                    result = service.ask_in_thread(
                        opened["thread_id"],
                        cleaned_question,
                        budget=budget,
                        user_images=saved_user_images or None,
                    )
                elif req.region is not None:
                    try:
                        region = Region(pdf_page=req.region.pdf_page, bbox=req.region.bbox)
                    except ValueError as exc:
                        raise HTTPException(status_code=400, detail=str(exc)) from exc
                    new_thread_id = f"thr_{uuid.uuid4().hex[:12]}"
                    saved_user_images = save_user_images(
                        decoded_images, mineru_dir=mineru_dir, thread_id=new_thread_id
                    )
                    try:
                        result = service.ask_with_selection(
                            cleaned_question,
                            region,
                            selected_text=req.selected_text,
                            note=req.note,
                            thread_id=new_thread_id,
                            budget=budget,
                            user_images=saved_user_images or None,
                        )
                    except Exception:
                        if saved_user_images:
                            delete_thread_user_images(mineru_dir=mineru_dir, thread_id=new_thread_id)
                        raise
                else:
                    new_thread_id = f"thr_{uuid.uuid4().hex[:12]}"
                    saved_user_images = save_user_images(
                        decoded_images, mineru_dir=mineru_dir, thread_id=new_thread_id
                    )
                    try:
                        result = service.ask_new_thread(
                            cleaned_question,
                            thread_id=new_thread_id,
                            budget=budget,
                            user_images=saved_user_images or None,
                        )
                    except Exception:
                        if saved_user_images:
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
        return result

    @router.get("/api/papers/{paper_id}/annotations")
    def list_paper_annotations(paper_id: str) -> dict[str, Any]:
        """列出钉在指定论文上的全部持久化文档标签。"""
        with ctx.lock:
            ctx.get_paper_record(paper_id)
            annotations = ctx.get_store().list_annotations(paper_id)
        return {"annotations": annotations}

    @router.get("/api/annotations/{annotation_id}")
    def open_annotation(annotation_id: str) -> dict[str, Any]:
        """恢复指定标签、绑定会话、完整历史消息及每条消息的引用坐标（不重跑模型）。"""
        with ctx.lock:
            try:
                opened = ctx.get_store().open_annotation(annotation_id)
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
    def open_thread(thread_id: str) -> dict[str, Any]:
        """恢复指定会话的元数据、完整历史消息及最近一次运行状态（不重跑模型）。"""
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
        return {
            "thread": thread_record,
            "messages": messages,
            "latest_run": latest_run,
        }

    @router.post("/api/papers/{paper_id}/ask")
    def ask_paper(paper_id: str, req: AskRequest, request: Request) -> dict[str, Any]:
        """统一多模态 Agent 问答入口，支持选区新建标签、同标签续聊或全篇自由对话。"""
        user_llm = ctx.require_user_llm(request)
        return _execute_ask(paper_id, req, user_llm=user_llm)

    @router.post("/api/threads/{thread_id}/compact")
    def compact_thread(thread_id: str, request: Request) -> dict[str, Any]:
        """手动压缩指定会话的当前上下文纪元并释放旧图，适合在同一会话中切换话题。"""
        user_llm = ctx.require_user_llm(request)
        with ExitStack() as req_stack:
            p_ovr: PlannerCaller | None = None
            r_ovr: ReflectorCaller | None = None
            a_ovr: AnswerCaller | None = None
            if user_llm is not None:
                req_client, p_ovr, r_ovr, a_ovr = create_callers_from_config(*user_llm)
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
                return service.compact_thread(thread_id)

    @router.post("/api/papers/{paper_id}/ask/stream")
    def ask_paper_stream(paper_id: str, req: AskRequest, request: Request) -> StreamingResponse:
        """SSE 流式问答入口：实时推送节点进度（status）、回答增量（token）与最终结果（done）。"""
        user_llm = ctx.require_user_llm(request)
        if not (req.question or "").strip() and not req.images:
            raise HTTPException(status_code=400, detail="问题或图片至少提供一项。")
        # 在开启 SSE 流与获取全局锁前完成图片格式与体积校验，不合法时直接返回 400。
        validate_and_decode_user_images(req.images)

        events_q: queue.Queue[dict[str, Any] | None] = queue.Queue()

        def _worker() -> None:
            """在后台线程中运行状态机并将状态与 token 事件推入队列。"""
            t_status = _STATUS_EMITTER.set(lambda ev: events_q.put(ev))
            t_token = _TOKEN_EMITTER.set(
                lambda piece: events_q.put({"type": "token", "content": piece})
            )
            try:
                result = _execute_ask(paper_id, req, user_llm=user_llm)
                events_q.put({"type": "done", "result": result})
            except HTTPException as exc:
                events_q.put({"type": "error", "detail": exc.detail})
            except Exception as exc:
                events_q.put({"type": "error", "detail": f"{type(exc).__name__}: {exc}"})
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

"""PPT 自迭代生成、规则库演化与模板管理路由（当前业务暂搁置，独立隔离避免污染知识库主线）。"""

from __future__ import annotations

from contextlib import ExitStack
from pathlib import Path
import re
from typing import Any
from urllib.parse import quote
import uuid

from fastapi import APIRouter, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse
from openai import OpenAI

from ...agent.ppt.builder import inspect_pptx_template
from ...agent.ppt.evolution import (
    EvolutionConfig,
    assist_negative_feedback_attribution,
    consolidate_ppt_rules,
    diagnose_ppt_rules_for_sleep,
    make_openai_feedback_attributor,
    make_openai_ppt_consolidator,
    make_openai_ppt_extractor,
    make_openai_ppt_reconciler,
    propose_rules_from_run,
    record_user_rule_outcome,
)
from ...agent.ppt.graph import (
    make_openai_ppt_planner,
    make_openai_ppt_refiner,
    run_ppt_agent,
)
from ...llm_client_factory import build_openai_client
from ...object_enrich import _resolve_vlm_config
from ..context import AppContext
from ..schemas import (
    PptApproveRuleRequest,
    PptConsolidateRequest,
    PptFeedbackRequest,
    PptGenerateRequest,
    PptOutcomeRequest,
    PptSetTierRequest,
)
from ..security import extract_user_llm_config, extract_user_llm_custom_headers

_MAX_TEMPLATE_BYTES = 20 * 1024 * 1024


def build_ppt_router(ctx: AppContext) -> APIRouter:
    """构造 PPT 生成、反馈归因、规则演化与母版管理路由。

    参数：
        ctx：应用共享上下文实例。
    """
    router = APIRouter(tags=["ppt"])

    def _open_ppt_openai_client(
        user_llm: tuple[str, str, str] | None,
        stack: ExitStack,
        *,
        user_custom_headers: dict[str, str] | None = None,
        session_id: str | None = None,
    ) -> tuple[OpenAI, str]:
        """构造当前 PPT 请求使用的 OpenAI 兼容客户端（优先 BYOK，其次回退 `.env`）。"""
        api_key, base_url, model = (
            user_llm if user_llm is not None else _resolve_vlm_config(ctx.env_file)
        )
        client = stack.enter_context(
            build_openai_client(
                api_key,
                base_url,
                timeout=180.0,
                max_retries=0,
                custom_headers=user_custom_headers,
                session_id=session_id,
            )
        )
        return client, model

    @router.post("/api/papers/{paper_id}/ppt/generate")
    def generate_paper_ppt(
        paper_id: str,
        req: PptGenerateRequest,
        request: Request,
    ) -> dict[str, Any]:
        """基于 MinerU 论文素材与 v3.2 生效规则，运行 LangGraph 子图生成 PPT 与讲稿。"""
        doc = ctx.get_document(paper_id)
        store_inst = ctx.get_store()
        user_llm = extract_user_llm_config(request)
        user_custom_headers = extract_user_llm_custom_headers(request)
        if ctx.strict_byok and user_llm is None and ctx.ppt_planner is None:
            raise HTTPException(
                status_code=403,
                detail="请先在右上角「AI 设置」中配置您自己的 API Key、Base URL 与模型名。",
            )

        with ExitStack() as req_stack:
            if ctx.ppt_planner is not None:
                planner_fn = ctx.ppt_planner
                refiner_fn = ctx.ppt_refiner
                extractor_fn = ctx.ppt_extractor
                reconciler_fn = ctx.ppt_reconciler
            else:
                client, model = _open_ppt_openai_client(
                    user_llm,
                    req_stack,
                    user_custom_headers=user_custom_headers,
                    session_id=f"ppt:{paper_id}",
                )
                planner_fn = make_openai_ppt_planner(client, model=model)
                refiner_fn = ctx.ppt_refiner or make_openai_ppt_refiner(client, model=model)
                extractor_fn = ctx.ppt_extractor or make_openai_ppt_extractor(client, model=model)
                reconciler_fn = ctx.ppt_reconciler or make_openai_ppt_reconciler(client, model=model)

            result = run_ppt_agent(
                paper_id=paper_id,
                document=doc,
                store=store_inst,
                planner=planner_fn,
                refiner=refiner_fn,
                extractor=extractor_fn,
                reconciler=reconciler_fn,
                embedder=ctx.embeddings,
                output_dir=ctx.ppt_output_dir,
                title=req.title,
                audience=req.audience,
                scenes=req.scenes,
                template_id=req.template_id,
                slide_count_hint=req.slide_count_hint,
                max_refines=req.max_refines,
                auto_propose_rules=req.auto_propose_rules,
                config=EvolutionConfig(),
            )

        run_id = result["run_id"]
        return {
            **result,
            "pptx_download_url": f"/api/ppt/runs/{quote(run_id, safe='')}/download?kind=pptx",
            "script_download_url": f"/api/ppt/runs/{quote(run_id, safe='')}/download?kind=script",
        }

    @router.get("/api/papers/{paper_id}/ppt/runs")
    def list_paper_ppt_runs(
        paper_id: str,
        limit: int = Query(default=20, ge=1, le=100),
    ) -> dict[str, Any]:
        """列出指定论文的历史 PPT 生成记录与实际注入规则列表。"""
        store_inst = ctx.get_store()
        runs = store_inst.list_ppt_runs(paper_id=paper_id, limit=limit)
        enriched = []
        for item in runs:
            rid = item["run_id"]
            enriched.append(
                {
                    **item,
                    "injections": store_inst.list_ppt_run_injections(rid),
                    "pptx_download_url": (
                        f"/api/ppt/runs/{quote(rid, safe='')}/download?kind=pptx"
                        if item.get("pptx_path")
                        else None
                    ),
                    "script_download_url": (
                        f"/api/ppt/runs/{quote(rid, safe='')}/download?kind=script"
                        if item.get("script_path")
                        else None
                    ),
                }
            )
        return {"paper_id": paper_id, "runs": enriched}

    @router.get("/api/ppt/runs/{run_id}/download")
    def download_ppt_artifact(
        run_id: str,
        kind: str = Query(default="pptx"),
    ) -> FileResponse:
        """下载指定 PPT 生成任务的 `.pptx` 演示文稿或 `_script.md` 逐页讲稿。"""
        store_inst = ctx.get_store()
        try:
            run = store_inst.get_ppt_run(run_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=f"未找到 PPT 生成记录：{run_id}") from exc

        cleaned_kind = (kind or "pptx").strip().lower()
        if cleaned_kind == "script":
            raw_path = run.get("script_path")
            media_type = "text/markdown; charset=utf-8"
            ext = "_script.md"
        else:
            raw_path = run.get("pptx_path")
            media_type = "application/vnd.openxmlformats-officedocument.presentationml.presentation"
            ext = ".pptx"

        if not raw_path or not Path(raw_path).is_file():
            raise HTTPException(status_code=404, detail="目标 PPT 产物文件不存在。")
        file_path = Path(raw_path).resolve()
        safe_title = re.sub(r'[\\/:*?"<>|\r\n]+', "_", (run.get("title") or run_id).strip())[:60] or run_id
        return FileResponse(path=str(file_path), media_type=media_type, filename=f"{safe_title}{ext}")

    @router.post("/api/ppt/runs/{run_id}/feedback")
    def submit_ppt_feedback(
        run_id: str,
        req: PptFeedbackRequest,
        request: Request,
    ) -> dict[str, Any]:
        """提交 PPT 自然语言反馈：提炼半自动候选规则，并在负反馈时返回只读疑似归因助手建议。"""
        store_inst = ctx.get_store()
        try:
            store_inst.get_ppt_run(run_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=f"未找到 PPT 生成记录：{run_id}") from exc

        cleaned_fb = (req.feedback or "").strip()
        if not cleaned_fb:
            raise HTTPException(status_code=400, detail="反馈内容不能为空。")

        user_llm = extract_user_llm_config(request)
        user_custom_headers = extract_user_llm_custom_headers(request)
        with ExitStack() as req_stack:
            extractor_fn = ctx.ppt_extractor
            reconciler_fn = ctx.ppt_reconciler
            attributor_fn = None
            if req.use_llm and extractor_fn is None:
                try:
                    client, model = _open_ppt_openai_client(
                        user_llm,
                        req_stack,
                        user_custom_headers=user_custom_headers,
                        session_id=f"ppt-feedback:{run_id}",
                    )
                    extractor_fn = make_openai_ppt_extractor(client, model=model)
                    reconciler_fn = reconciler_fn or make_openai_ppt_reconciler(client, model=model)
                    attributor_fn = make_openai_feedback_attributor(client, model=model)
                except Exception:
                    pass

            proposals = propose_rules_from_run(
                store_inst,
                run_id=run_id,
                user_feedback=cleaned_fb,
                extractor=extractor_fn,
                reconciler=reconciler_fn,
                embedder=ctx.embeddings,
            )
            attribution_assist = (
                assist_negative_feedback_attribution(
                    store_inst,
                    run_id=run_id,
                    user_feedback=cleaned_fb,
                    attributor=attributor_fn,
                )
                if req.is_negative
                else {"run_id": run_id, "user_feedback": cleaned_fb, "suspected_rules": []}
            )

        return {
            "ok": True,
            "run_id": run_id,
            "proposals": proposals,
            "attribution_assist": attribution_assist,
        }

    @router.post("/api/ppt/runs/{run_id}/outcome")
    def record_ppt_user_outcome(
        run_id: str,
        req: PptOutcomeRequest,
    ) -> dict[str, Any]:
        """显式记录用户对本次运行注入规则的正/负归因（严格校验 target_rule_ids 属于 ppt_run_injections）。"""
        store_inst = ctx.get_store()
        try:
            store_inst.get_ppt_run(run_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=f"未找到 PPT 生成记录：{run_id}") from exc
        try:
            result = record_user_rule_outcome(
                store_inst,
                run_id=run_id,
                helpful=req.helpful,
                target_rule_ids=req.target_rule_ids,
                reason=req.reason,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"ok": True, **result}

    @router.get("/api/ppt/rules")
    def list_ppt_rules_api(
        status: str | None = Query(default=None),
        category: str | None = Query(default=None),
    ) -> dict[str, Any]:
        """查询 PPT 进化规则列表、当前版本号与离线睡眠诊断分布报告。"""
        store_inst = ctx.get_store()
        rules = store_inst.list_ppt_rules(status=status, category=category)
        diagnosis = diagnose_ppt_rules_for_sleep(store_inst, config=EvolutionConfig())
        latest_version = store_inst.get_latest_ppt_rule_version()
        return {
            "rules": rules,
            "latest_version": latest_version,
            "diagnosis": diagnosis,
        }

    @router.post("/api/ppt/rules/{rule_id}/approve")
    def approve_ppt_rule_api(
        rule_id: str,
        req: PptApproveRuleRequest | None = None,
    ) -> dict[str, Any]:
        """半自动采纳一条候选规则并生成全量版本快照。"""
        store_inst = ctx.get_store()
        payload = req or PptApproveRuleRequest()
        try:
            res = store_inst.approve_ppt_rule(rule_id, tier=payload.tier, note=payload.note)  # type: ignore[arg-type]
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"ok": True, **res}

    @router.post("/api/ppt/rules/{rule_id}/reject")
    def reject_ppt_rule_api(rule_id: str) -> dict[str, Any]:
        """拒绝一条候选规则。"""
        store_inst = ctx.get_store()
        try:
            rule = store_inst.reject_ppt_rule(rule_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"ok": True, "rule": rule}

    @router.post("/api/ppt/rules/{rule_id}/deprecate")
    def deprecate_ppt_rule_api(rule_id: str) -> dict[str, Any]:
        """停用一条已生效的规则并写入全量版本快照。"""
        store_inst = ctx.get_store()
        try:
            res = store_inst.deprecate_ppt_rule(rule_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        return {"ok": True, **res}

    @router.post("/api/ppt/rules/{rule_id}/tier")
    def set_ppt_rule_tier_api(
        rule_id: str,
        req: PptSetTierRequest,
    ) -> dict[str, Any]:
        """在 `pinned` 与 `contextual` 之间调整规则层级并记录快照。"""
        store_inst = ctx.get_store()
        try:
            res = store_inst.set_ppt_rule_tier(rule_id, req.tier, note=req.note)  # type: ignore[arg-type]
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"ok": True, **res}

    @router.post("/api/ppt/rules/consolidate")
    def consolidate_ppt_rules_api(
        req: PptConsolidateRequest,
        request: Request,
    ) -> dict[str, Any]:
        """触发睡眠期压缩控容（apply=False 只读预览；apply=True 严格校验并原子落库）。"""
        store_inst = ctx.get_store()
        user_llm = extract_user_llm_config(request)
        user_custom_headers = extract_user_llm_custom_headers(request)
        with ExitStack() as req_stack:
            if ctx.ppt_consolidator is not None:
                cons_fn = ctx.ppt_consolidator
            else:
                if ctx.strict_byok and user_llm is None:
                    raise HTTPException(
                        status_code=403,
                        detail="请先在右上角「AI 设置」中配置您自己的 API Key、Base URL 与模型名。",
                    )
                client, model = _open_ppt_openai_client(
                    user_llm,
                    req_stack,
                    user_custom_headers=user_custom_headers,
                    session_id=f"ppt-consolidate:{uuid.uuid4().hex[:12]}",
                )
                cons_fn = make_openai_ppt_consolidator(client, model=model)

            try:
                res = consolidate_ppt_rules(
                    store_inst,
                    consolidator=cons_fn,
                    apply=req.apply,
                    min_active_rules=req.min_active_rules,
                    config=EvolutionConfig(),
                )
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"ok": True, **res}

    @router.get("/api/ppt/versions")
    def list_ppt_versions_api(
        limit: int = Query(default=20, ge=1, le=100),
    ) -> dict[str, Any]:
        """列出 PPT 规则集历史版本快照。"""
        store_inst = ctx.get_store()
        return {"versions": store_inst.list_ppt_rule_versions(limit=limit)}

    @router.post("/api/ppt/versions/{version}/rollback")
    def rollback_ppt_version_api(version: int) -> dict[str, Any]:
        """一键保活回滚到指定历史规则版本（保留持续活跃规则的实时计数）。"""
        store_inst = ctx.get_store()
        try:
            res = store_inst.rollback_ppt_rules(version)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        return {"ok": True, **res}

    @router.get("/api/ppt/templates")
    def list_ppt_templates_api() -> dict[str, Any]:
        """列出所有已上传的自定义 `.pptx` 模板元信息。"""
        store_inst = ctx.get_store()
        return {"templates": store_inst.list_ppt_templates()}

    @router.post("/api/ppt/templates")
    async def upload_ppt_template_api(
        file: UploadFile = File(...),
        name: str = Form(""),
    ) -> dict[str, Any]:
        """上传并解析用户自定义 `.pptx` 母版文件（仅支持 `.pptx`，上限 20 MB）。"""
        raw_filename = (file.filename or "").strip()
        if not raw_filename.lower().endswith(".pptx"):
            raise HTTPException(status_code=400, detail="仅支持上传 .pptx 格式的 PowerPoint 模板文件。")
        payload = await file.read()
        if not payload:
            raise HTTPException(status_code=400, detail="上传的模板文件为空。")
        if len(payload) > _MAX_TEMPLATE_BYTES:
            raise HTTPException(status_code=400, detail="模板文件大小不能超过 20 MB。")

        tpl_id = f"tpl_{uuid.uuid4().hex[:12]}"
        tpl_dir = ctx.ppt_output_dir / "templates"
        tpl_dir.mkdir(parents=True, exist_ok=True)
        tpl_path = tpl_dir / f"{tpl_id}.pptx"
        tpl_path.write_bytes(payload)

        try:
            meta = inspect_pptx_template(tpl_path)
        except ValueError as exc:
            tpl_path.unlink(missing_ok=True)
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        display_name = name.strip() or Path(raw_filename).stem or tpl_id
        store_inst = ctx.get_store()
        record = store_inst.create_ppt_template(
            template_id=tpl_id,
            name=display_name,
            file_path=str(tpl_path),
            slide_width_in=meta["slide_width_in"],
            slide_height_in=meta["slide_height_in"],
            layout_map=meta["layout_map"],
            theme_palette=meta["theme_palette"],
            preview_summary=meta["preview_summary"],
        )
        return {"ok": True, "template": record}

    @router.delete("/api/ppt/templates/{template_id}")
    def delete_ppt_template_api(template_id: str) -> dict[str, Any]:
        """删除指定的自定义 `.pptx` 模板及其磁盘文件。"""
        store_inst = ctx.get_store()
        try:
            removed = store_inst.delete_ppt_template(template_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        raw_path = removed.get("file_path")
        if raw_path:
            Path(raw_path).unlink(missing_ok=True)
        return {"ok": True, "deleted": removed}

    return router

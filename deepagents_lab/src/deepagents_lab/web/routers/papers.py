"""论文目录、PDF/裁图资产服务与异步解析入库路由。"""

from __future__ import annotations

from collections.abc import Callable
import html
import os
from pathlib import Path
import re
import threading
from typing import Any
import uuid

from dotenv import dotenv_values
from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse

from ...llm_client_factory import build_openai_client
from ...llm_errors import log_llm_error
from ...mineru import MinerUDocument
from ...object_enrich import (
    _resolve_vlm_config,
    count_pending_enrich_objects,
    enrich_objects,
    load_enrichment_cache,
    make_vlm_summarizer,
    quarantine_corrupt_cache,
)
from ..context import AppContext
from ..schemas import IngestRequest
from ..security import (
    extract_user_llm_config,
    extract_user_llm_custom_headers,
    extract_user_mineru_token,
)

_INLINE_HTML_TAG_RE = re.compile(r"</?(?:sub|sup|i|b|em|strong|span|u|small|br)\b[^>]*>", re.IGNORECASE)
_PUNCT_ONLY_SUB_SUP_RE = re.compile(r"<(?:sub|sup)\b[^>]*>[\s。．.，,；;：:、！？!?]*</(?:sub|sup)>", re.IGNORECASE)
_MULTI_LEVEL_NUM_RE = re.compile(r"^(\d+(?:\s*\.\s*\d+)+)(.*)$")
_SINGLE_CHAPTER_NUM_RE = re.compile(
    r"^(?:\d+\s*[.、]?\s+\S|第\s*[0-9一二三四五六七八九十百]+\s*[章节篇]|[一二三四五六七八九十]+、|[IVX]+\.\s+\S)"
)
_SUB_ITEM_NUM_RE = re.compile(r"^(?:\d+\s*[)）]|[（(]\s*\d+\s*[)）]|[①②③④⑤⑥⑦⑧⑨⑩])")
_TOP_SECTION_NAMES = {
    "摘要",
    "引言",
    "前言",
    "绪论",
    "结论",
    "结语",
    "总结",
    "参考文献",
    "致谢",
    "附录",
    "abstract",
    "introduction",
    "conclusion",
    "conclusions",
    "references",
    "acknowledgment",
    "acknowledgments",
    "acknowledgement",
    "acknowledgements",
    "appendix",
}


def safe_locate_origin_pdf(mineru_dir: Path) -> Path:
    """在 MinerU 结果目录中安全定位唯一的 `*_origin.pdf` 文件，防止路径穿越。

    参数：
        mineru_dir：论文的 MinerU 结果根目录。
    """
    root = mineru_dir.resolve()
    if not root.is_dir():
        raise HTTPException(status_code=404, detail="论文 MinerU 目录不存在。")
    candidates: list[Path] = []
    for item in root.glob("*_origin.pdf"):
        resolved = item.resolve()
        if resolved.is_relative_to(root) and resolved.is_file():
            candidates.append(resolved)
    if len(candidates) != 1:
        raise HTTPException(status_code=404, detail="未找到唯一的 *_origin.pdf 文件。")
    return candidates[0]


def clean_toc_title(raw_title: str) -> str:
    """清理 MinerU 目录标题中的内联 HTML 标签、编号多余空格及末尾孤立标点。

    参数：
        raw_title：MinerU 内容块中的原始标题文本。
    """
    text = html.unescape(raw_title or "")
    text = _PUNCT_ONLY_SUB_SUP_RE.sub("", text)
    text = _INLINE_HTML_TAG_RE.sub("", text)
    text = re.sub(r"\s+", " ", text).strip()

    multi_match = _MULTI_LEVEL_NUM_RE.match(text)
    if multi_match:
        prefix = re.sub(r"\s*\.\s*", ".", multi_match.group(1).strip())
        rest = multi_match.group(2).strip()
        text = f"{prefix} {rest}".strip() if rest else prefix

    text = text.rstrip("。．；;：:").strip()
    return text


def infer_toc_level(title: str, raw_level: int) -> int:
    """结合标题编号规范与 MinerU 原始层级，推导更准确的目录缩进层级（1–4）。

    参数：
        title：已清洗的目录标题文本。
        raw_level：MinerU `text_level` 提供的原始层级（正整数）。
    """
    multi_match = _MULTI_LEVEL_NUM_RE.match(title)
    if multi_match:
        depth = len(multi_match.group(1).split("."))
        return max(1, min(depth, 4))

    if _SUB_ITEM_NUM_RE.match(title):
        return 3

    if _SINGLE_CHAPTER_NUM_RE.match(title):
        return 1

    compact = re.sub(r"\s+", "", title).lower()
    if compact in _TOP_SECTION_NAMES:
        return 1

    return max(1, min(raw_level, 4))


def cleanup_redundant_mineru_files(mineru_out: Path, zip_path: Path | None = None) -> None:
    """清理 MinerU 临时 ZIP 与解包目录中的冗余 PDF，仅保留检索所需的 JSON 与裁图。

    参数：
        mineru_out：已校验解包完成的 MinerU 结果目录。
        zip_path：可选的临时 MinerU 下载压缩包路径，存在时一并删除。
    """
    if zip_path is not None:
        zip_path.unlink(missing_ok=True)
    if mineru_out.is_dir():
        for pdf_file in mineru_out.glob("*.pdf"):
            pdf_file.unlink(missing_ok=True)


def extract_toc(doc: MinerUDocument) -> list[dict[str, Any]]:
    """从 MinerU 内容块中提取 `text_level > 0` 的结构化目录列表并清洗层级与文本。

    参数：
        doc：已加载的 `MinerUDocument` 实例。
    """
    toc: list[dict[str, Any]] = []
    for idx, block in enumerate(doc.blocks):
        if block.get("type") != "text":
            continue
        level = block.get("text_level")
        if not isinstance(level, int) or level <= 0:
            continue
        title = clean_toc_title(block.get("text") or "")
        if not title:
            continue
        source = doc.source(idx)
        toc.append(
            {
                "title": title,
                "level": infer_toc_level(title, level),
                "pdf_page": source["pdf_page"],
                "source_block_id": source["source_block_id"],
                "bbox": source.get("bbox"),
            }
        )
    return toc


def build_papers_router(ctx: AppContext) -> APIRouter:
    """构造论文列表、异步解析入库、目录提取与文件资产路由。

    参数：
        ctx：应用共享上下文实例。
    """
    router = APIRouter(tags=["papers"])

    def _update_job(job_id: str, **fields: Any) -> None:
        """线程安全地更新 SQLite 持久化异步任务状态。"""
        with ctx.lock:
            ctx.get_store().update_ingest_job(job_id, **fields)

    def _default_parse_pdf(
        paper_id: str,
        pdf_path: Path,
        out_root: Path,
        *,
        mineru_token: str | None = None,
    ) -> Path:
        """使用透传的或 `.env` 中配置的 MinerU Token 提交、轮询并解包本地 PDF。

        参数：
            paper_id：目标论文唯一标识，用于构造 ZIP 与解包目录名。
            pdf_path：本地原始 PDF 文件路径。
            out_root：MinerU 压缩包与解包结果的父级输出目录。
            mineru_token：可选按请求透传的用户 MinerU Token；为空时回退 `.env` 或环境变量。
        """
        from .. import api as api_facade

        out_root.mkdir(parents=True, exist_ok=True)
        zip_path = out_root / f"{paper_id}-mineru.zip"
        mineru_out = out_root / f"{paper_id}-mineru"
        if mineru_out.is_dir():
            cleanup_redundant_mineru_files(mineru_out, zip_path)
            return mineru_out
        if zip_path.is_file():
            api_facade.unpack_result(zip_path, mineru_out)
            cleanup_redundant_mineru_files(mineru_out, zip_path)
            return mineru_out

        token = (mineru_token or "").strip()
        if not token:
            cfg = dotenv_values(ctx.env_file, encoding="utf-8-sig", interpolate=False)
            token = (
                cfg.get("MINERU_API_TOKEN")
                or cfg.get("MINERU_API_KEY")
                or os.getenv("MINERU_API_TOKEN")
                or os.getenv("MINERU_API_KEY")
                or ""
            ).strip()
        if not token:
            raise ValueError("未配置 MINERU_API_TOKEN 或 MINERU_API_KEY，无法提交远程 PDF 解析。")
        batch_id = api_facade.mineru_submit(pdf_path, token)
        api_facade.mineru_download(batch_id, token, zip_path)
        api_facade.unpack_result(zip_path, mineru_out)
        cleanup_redundant_mineru_files(mineru_out, zip_path)
        return mineru_out

    def _safe_load_cache(cache_path: Path) -> dict[str, str] | None:
        """安全读取增强缓存；若 JSON 损坏则隔离重命名并返回 None，绝不阻断主流程。"""
        if not cache_path.is_file():
            return None
        try:
            return load_enrichment_cache(cache_path)
        except Exception:
            quarantine_corrupt_cache(cache_path)
            return None

    def _format_ingest_error(exc: Exception) -> str:
        """将主链路致命异常转为直观、脱敏的中文错误说明，避免暴露密钥、URL 或内部堆栈。"""
        log_llm_error(exc, stage="ingest")
        if isinstance(exc, FileNotFoundError):
            return "未找到待解析的 PDF 文件或 MinerU 解析目录，请重新上传。"
        if isinstance(exc, TimeoutError):
            return "PDF 解析或向量入库超时，请稍后重试。"

        status_code = getattr(exc, "status_code", None)
        if status_code is None:
            resp = getattr(exc, "response", None)
            status_code = getattr(resp, "status_code", None)
        if isinstance(status_code, int):
            if status_code in (401, 403):
                return f"MinerU API Token 无效或无权限（HTTP {status_code}），请在「AI 配置」中核对。"
            if status_code == 402:
                return "MinerU 账户额度或余额不足（HTTP 402），请检查额度或更换 Token。"
            if status_code == 429:
                return "MinerU 解析接口触发限流（HTTP 429），请稍后重试。"
            if 500 <= status_code < 600:
                return f"MinerU 云端解析服务暂时波动（HTTP {status_code}），请稍后重试。"

        err_name = type(exc).__name__
        err_lower = f"{err_name} {exc}".lower()
        if any(kw in err_lower for kw in ("zilliz", "milvus", "pymilvus")):
            return "向量知识库服务暂时不可达或写入失败，请稍后重试。"
        if any(kw in err_lower for kw in ("encrypted", "password protected", "corrupt pdf", "invalid pdf")):
            return "PDF 文件可能已加密或损坏，请解密或更换文件后重新上传。"
        if "content_list_v2" in err_lower:
            return "解析产物缺失或格式异常，请重试解析或重新上传 PDF。"
        if isinstance(exc, ConnectionError) or any(
            kw in err_lower for kw in ("connection refused", "connecttimeout", "readtimeout", "networkerror", "connection reset")
        ):
            return "解析或知识库网络连接失败，请检查网络及服务状态后重试。"
        if isinstance(exc, ValueError):
            raw = str(exc).strip()
            if raw and "http://" not in raw.lower() and "https://" not in raw.lower() and "sk-" not in raw.lower():
                return raw[:200]
            return "解析参数或文件格式无效，请检查后重试。"
        return f"PDF 解析或入库失败（{err_name}），请稍后重试。"

    def _default_enrich_paper(
        document: MinerUDocument,
        cache_path: Path,
        *,
        on_progress: Callable[[int, int], None] | None = None,
        llm_config: tuple[str, str, str] | None = None,
        user_custom_headers: dict[str, str] | None = None,
        session_id: str | None = None,
    ) -> tuple[dict[str, str], dict[str, Any]]:
        """使用透传配置或 `.env` 中配置的 VLM 并发为图、表、公式生成语义增强缓存（best-effort 熔断保护）。

        参数：
            document：已解包的单篇 MinerU 文档对象。
            cache_path：语义增强缓存 JSON 落盘路径。
            on_progress：可选进度回调函数，接收 `(done, total)`。
            llm_config：可选 `(api_key, base_url, model)` 用户自定义模型配置，为空时回退 `.env`。
            user_custom_headers：可选自定义上游请求头（支持 `{{session_id}}` / `{{request_id}}`）。
            session_id：稳定任务标识（如 `enrich:{paper_id}`）。
        """
        api_key, base_url, model = (
            llm_config if llm_config is not None else _resolve_vlm_config(ctx.env_file)
        )
        if cache_path.is_file():
            try:
                load_enrichment_cache(cache_path)
            except Exception:
                quarantine_corrupt_cache(cache_path)
        outcome: dict[str, Any] = {}
        with build_openai_client(
            api_key,
            base_url,
            timeout=45.0,
            max_retries=0,
            custom_headers=user_custom_headers,
            session_id=session_id,
        ) as client:
            summarizer = make_vlm_summarizer(client, model)
            summaries = enrich_objects(
                document,
                cache_path,
                summarizer,
                max_workers=3,
                on_progress=on_progress,
                best_effort=True,
                outcome_out=outcome,
            )
            return summaries, outcome

    def _run_ingest_job(
        *,
        job_id: str,
        paper_id: str,
        pdf_path: Path | None,
        mineru_dir: Path | None,
        run_enrich: bool,
        use_vec: bool,
        user_llm: tuple[str, str, str] | None = None,
        user_custom_headers: dict[str, str] | None = None,
        user_mineru_token: str | None = None,
        skip_reindex_if_no_new_enrich: bool = False,
        preserve_on_upsert_error: bool = False,
    ) -> None:
        """在后台线程按阶段推进 PDF 解析、可选对象增强与锁外分块+Zilliz 安全入库。"""
        try:
            resolved_mineru = mineru_dir
            if resolved_mineru is None:
                if pdf_path is None:
                    raise ValueError("缺少 pdf_path 或 mineru_dir。")
                _update_job(job_id, status="running", stage="parsing", progress=15)
                if ctx.parse_pdf is not None:
                    resolved_mineru = Path(ctx.parse_pdf(paper_id, pdf_path, ctx.ingest_output_dir)).resolve()
                else:
                    resolved_mineru = _default_parse_pdf(
                        paper_id,
                        pdf_path,
                        ctx.ingest_output_dir,
                        mineru_token=user_mineru_token,
                    ).resolve()
                _update_job(job_id, mineru_dir=str(resolved_mineru), progress=40)

            doc = MinerUDocument(resolved_mineru)
            cache_path = resolved_mineru / "enrichment_cache.json"
            enriched_summaries: dict[str, str] | None = None
            outcome: dict[str, Any] = {
                "total": 0,
                "cached": 0,
                "newly_enriched": 0,
                "skipped": 0,
                "aborted": False,
                "abort_reason_code": None,
                "warning": None,
            }

            if run_enrich:
                _update_job(job_id, status="running", stage="enriching", progress=55)
                try:
                    if ctx.enrich_paper is not None:
                        raw_enrich_result = ctx.enrich_paper(doc, cache_path)
                        if (
                            isinstance(raw_enrich_result, tuple)
                            and len(raw_enrich_result) == 2
                            and isinstance(raw_enrich_result[0], dict)
                            and isinstance(raw_enrich_result[1], dict)
                        ):
                            enriched_summaries, outcome = raw_enrich_result
                        else:
                            enriched_summaries = raw_enrich_result
                            remaining = count_pending_enrich_objects(doc, enriched_summaries)
                            outcome = {
                                "total": len(enriched_summaries or {}) + remaining,
                                "cached": 0,
                                "newly_enriched": len(enriched_summaries or {}),
                                "skipped": remaining,
                                "aborted": False,
                                "abort_reason_code": None,
                                "warning": (
                                    f"部分图表语义增强暂未完成（待补齐 {remaining} 项），正文问答不受影响。"
                                    if remaining > 0
                                    else None
                                ),
                            }
                    else:
                        def _on_enrich_progress(done: int, total: int) -> None:
                            """按已完成对象占比将进度平滑映射至 55%–79% 区间。

                            参数：
                                done：已完成（含缓存命中）的对象数量。
                                total：本篇论文待增强的对象总数。
                            """
                            ratio = (done / total) if total > 0 else 1.0
                            pct = min(79, 55 + int(ratio * 24))
                            _update_job(job_id, status="running", stage="enriching", progress=pct)

                        enriched_summaries, outcome = _default_enrich_paper(
                            doc,
                            cache_path,
                            on_progress=_on_enrich_progress,
                            llm_config=user_llm,
                            user_custom_headers=user_custom_headers,
                            session_id=f"enrich:{paper_id}",
                        )
                except Exception:
                    # 视觉增强阶段任何未预期异常均软降级，绝不影响主入库或 READY 状态。
                    enriched_summaries = _safe_load_cache(cache_path)
                    remaining = count_pending_enrich_objects(doc, enriched_summaries)
                    outcome = {
                        "total": len(enriched_summaries or {}) + remaining,
                        "cached": len(enriched_summaries or {}),
                        "newly_enriched": 0,
                        "skipped": remaining,
                        "aborted": True,
                        "abort_reason_code": "unexpected_error",
                        "warning": "图表语义增强暂未完成，正文问答不受影响，后续阅读时将自动补齐。",
                    }
            else:
                enriched_summaries = _safe_load_cache(cache_path)

            pending_enrich_count = count_pending_enrich_objects(doc, enriched_summaries)
            should_skip_reindex = (
                run_enrich
                and skip_reindex_if_no_new_enrich
                and int(outcome.get("newly_enriched") or 0) == 0
                and (int(outcome.get("skipped") or 0) > 0 or bool(outcome.get("aborted")))
            )
            if should_skip_reindex:
                _update_job(
                    job_id,
                    status="completed",
                    stage="completed",
                    progress=100,
                    mineru_dir=str(resolved_mineru),
                    error=None,
                    warning=outcome.get("warning"),
                    abort_reason_code=outcome.get("abort_reason_code"),
                    pending_enrich_count=pending_enrich_count,
                )
                return

            _update_job(job_id, status="running", stage="indexing", progress=80)
            with ctx.lock:
                kb_inst = ctx.get_kb()
                emb = ctx.embeddings if use_vec else None

            # 阶段 1（锁外）：分块 + 远程 Embedding，不阻塞其他并发读请求。
            prepared = kb_inst.prepare_ingest(
                paper_id,
                resolved_mineru,
                embeddings=emb,
                enriched_summaries=enriched_summaries,
            )

            # 阶段 2（短持锁）：Zilliz 安全写入（先 upsert 后删差集）+ SQLite 落盘 + 清缓存。
            with ctx.lock:
                kb_inst.commit_ingest(
                    prepared,
                    preserve_on_upsert_error=preserve_on_upsert_error or run_enrich,
                )
                ctx.documents.pop(paper_id, None)
                ctx.views.pop(paper_id, None)

            _update_job(
                job_id,
                status="completed",
                stage="completed",
                progress=100,
                mineru_dir=str(resolved_mineru),
                error=None,
                warning=outcome.get("warning") if run_enrich else None,
                abort_reason_code=outcome.get("abort_reason_code") if run_enrich else None,
                pending_enrich_count=pending_enrich_count,
            )
        except Exception as exc:
            _update_job(
                job_id,
                status="failed",
                stage="failed",
                error=_format_ingest_error(exc),
            )
        finally:
            with ctx.lock:
                if ctx.active_paper_jobs.get(paper_id) == job_id:
                    ctx.active_paper_jobs.pop(paper_id, None)

    @router.get("/api/papers")
    def list_papers() -> dict[str, Any]:
        """列出 Zilliz 知识库已入库论文，并附带每篇论文的持久化标签数。"""
        with ctx.lock:
            papers = ctx.get_kb().list_papers()
            store_inst = ctx.get_store()
            enriched = [
                {
                    **paper,
                    "annotation_count": len(store_inst.list_annotations(paper["paper_id"])),
                }
                for paper in papers
            ]
        return {"papers": enriched}

    @router.post("/api/papers/ingest", status_code=202)
    def ingest_paper_async(req: IngestRequest, request: Request) -> JSONResponse:
        """异步提交 PDF 解析、对象增强与 Zilliz 入库任务，立即返回 202 Accepted。"""
        user_llm = (
            ctx.require_user_llm(request)
            if (req.run_enrich and ctx.enrich_paper is None)
            else extract_user_llm_config(request)
        )
        user_custom_headers = extract_user_llm_custom_headers(request)
        user_mineru_token = (
            ctx.require_user_mineru_token(request)
            if (not req.mineru_dir and ctx.parse_pdf is None)
            else extract_user_mineru_token(request)
        )
        paper_id = (req.paper_id or "").strip()
        if not paper_id:
            raise HTTPException(status_code=400, detail="paper_id 不能为空。")

        resolved_mineru: Path | None = None
        resolved_pdf: Path | None = None
        if req.mineru_dir:
            candidate = ctx.assert_allowed_ingest_path(Path(req.mineru_dir), "mineru_dir")
            if not candidate.is_dir():
                raise HTTPException(status_code=400, detail="mineru_dir 目录不存在。")
            resolved_mineru = candidate
        else:
            raw_pdf = (req.pdf_path or "").strip()
            if not raw_pdf:
                raise HTTPException(status_code=400, detail="未提供 mineru_dir 时必须提供 pdf_path。")
            candidate = ctx.assert_allowed_ingest_path(Path(raw_pdf), "pdf_path")
            if not candidate.is_file() or candidate.suffix.lower() != ".pdf":
                raise HTTPException(status_code=400, detail="pdf_path 必须是存在的本地 .pdf 文件。")
            resolved_pdf = candidate

        with ctx.lock:
            store_inst = ctx.get_store()
            active_job_id = ctx.active_paper_jobs.get(paper_id)
            if active_job_id:
                existing_job = store_inst.get_ingest_job(active_job_id)
                if existing_job is not None and existing_job["status"] in ("queued", "running"):
                    return JSONResponse(
                        status_code=202,
                        content={
                            "job_id": active_job_id,
                            "paper_id": paper_id,
                            "status": existing_job["status"],
                        },
                    )
                ctx.active_paper_jobs.pop(paper_id, None)

            job_id = f"job_{uuid.uuid4().hex[:12]}"
            store_inst.create_ingest_job(
                job_id,
                paper_id,
                mineru_dir=str(resolved_mineru) if resolved_mineru is not None else None,
            )
            ctx.active_paper_jobs[paper_id] = job_id

        threading.Thread(
            target=_run_ingest_job,
            kwargs={
                "job_id": job_id,
                "paper_id": paper_id,
                "pdf_path": resolved_pdf,
                "mineru_dir": resolved_mineru,
                "run_enrich": bool(req.run_enrich),
                "use_vec": bool(req.use_vector),
                "user_llm": user_llm,
                "user_custom_headers": user_custom_headers,
                "user_mineru_token": user_mineru_token,
                "preserve_on_upsert_error": resolved_mineru is not None,
            },
            daemon=True,
        ).start()
        return JSONResponse(
            status_code=202,
            content={"job_id": job_id, "paper_id": paper_id, "status": "queued"},
        )

    @router.post("/api/papers/{paper_id}/enrich", status_code=202)
    def enrich_paper_async(paper_id: str, request: Request) -> JSONResponse:
        """为已入库论文发起零 MinerU 扣费的后台图表语义增强与索引热更新（单飞幂等）。"""
        user_llm = (
            ctx.require_user_llm(request)
            if ctx.enrich_paper is None
            else extract_user_llm_config(request)
        )
        user_custom_headers = extract_user_llm_custom_headers(request)
        cleaned_paper_id = (paper_id or "").strip()
        if not cleaned_paper_id:
            raise HTTPException(status_code=400, detail="paper_id 不能为空。")

        with ctx.lock:
            paper = ctx.get_paper_record(cleaned_paper_id)
            raw_mineru = str(paper.get("mineru_dir") or "").strip()
            if not raw_mineru:
                raise HTTPException(status_code=404, detail="论文缺少 MinerU 解析目录，无法执行视觉增强。")
            resolved_mineru = Path(raw_mineru).resolve()
            if not resolved_mineru.is_dir():
                raise HTTPException(status_code=404, detail="论文 MinerU 目录不存在，无法执行视觉增强。")

            store_inst = ctx.get_store()
            active_job_id = ctx.active_paper_jobs.get(cleaned_paper_id)
            if active_job_id:
                existing_job = store_inst.get_ingest_job(active_job_id)
                if existing_job is not None and existing_job["status"] in ("queued", "running"):
                    return JSONResponse(
                        status_code=202,
                        content={
                            "job_id": active_job_id,
                            "paper_id": cleaned_paper_id,
                            "status": existing_job["status"],
                        },
                    )
                ctx.active_paper_jobs.pop(cleaned_paper_id, None)

            job_id = f"job_{uuid.uuid4().hex[:12]}"
            store_inst.create_ingest_job(
                job_id,
                cleaned_paper_id,
                mineru_dir=str(resolved_mineru),
            )
            ctx.active_paper_jobs[cleaned_paper_id] = job_id

        threading.Thread(
            target=_run_ingest_job,
            kwargs={
                "job_id": job_id,
                "paper_id": cleaned_paper_id,
                "pdf_path": None,
                "mineru_dir": resolved_mineru,
                "run_enrich": True,
                "use_vec": True,
                "user_llm": user_llm,
                "user_custom_headers": user_custom_headers,
                "user_mineru_token": None,
                "skip_reindex_if_no_new_enrich": True,
                "preserve_on_upsert_error": True,
            },
            daemon=True,
        ).start()
        return JSONResponse(
            status_code=202,
            content={"job_id": job_id, "paper_id": cleaned_paper_id, "status": "queued"},
        )

    @router.get("/api/jobs/{job_id}")
    def get_job_status(job_id: str) -> dict[str, Any]:
        """查询持久化异步 PDF 解析入库任务的当前阶段与进度。"""
        with ctx.lock:
            job = ctx.get_store().get_ingest_job(job_id)
            if job is None:
                raise HTTPException(status_code=404, detail=f"未找到任务：{job_id}")
            return dict(job)

    @router.get("/api/papers/{paper_id}/toc")
    def get_paper_toc(paper_id: str) -> list[dict[str, Any]]:
        """从对应论文的 MinerU 内容块提取 `text_level > 0` 的目录标题列表。"""
        with ctx.lock:
            doc = ctx.get_document(paper_id)
            return extract_toc(doc)

    @router.get("/api/papers/{paper_id}/pdf")
    def get_paper_pdf(paper_id: str) -> FileResponse:
        """安全定位并流式返回论文目录中唯一的 `*_origin.pdf` 文件。"""
        with ctx.lock:
            paper = ctx.get_paper_record(paper_id)
            pdf_path = safe_locate_origin_pdf(Path(paper["mineru_dir"]))
        return FileResponse(pdf_path, media_type="application/pdf", filename=pdf_path.name)

    @router.get("/api/papers/{paper_id}/crop")
    def get_paper_crop(
        paper_id: str,
        path: str = Query(..., min_length=1, description="images/ 目录内的相对裁图路径"),
    ) -> FileResponse:
        """安全校验并返回 `images/` 目录内的官方裁图，拒绝任何路径穿越。"""
        cleaned = path.strip()
        if not cleaned or cleaned.startswith("/") or "\\" in cleaned or ":" in cleaned or ".." in cleaned.split("/"):
            raise HTTPException(status_code=400, detail="非法的裁图路径参数。")
        if "/" in cleaned and not cleaned.startswith("images/"):
            raise HTTPException(status_code=400, detail="仅允许访问 images/ 目录内的裁图。")

        with ctx.lock:
            doc = ctx.get_document(paper_id)
            try:
                asset_path = doc.asset(cleaned)
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
        if asset_path is None:
            raise HTTPException(status_code=404, detail="未找到指定的官方裁图。")
        return FileResponse(asset_path)

    return router

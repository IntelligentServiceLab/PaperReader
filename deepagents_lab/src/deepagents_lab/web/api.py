"""纯 Zilliz 产品级 FastAPI 后端装配入口：负责生命周期初始化、内网鉴权中间件与业务路由挂载。"""

from __future__ import annotations

import argparse
from collections.abc import Callable, Sequence
from contextlib import ExitStack, asynccontextmanager
import os
from pathlib import Path
import re
import sys
import time
from typing import Any

from dotenv import dotenv_values
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from langchain_core.embeddings import Embeddings
from openai import OpenAI
import uvicorn

from ..agent.graph import PlannerCaller, ReflectorCaller, create_default_callers_from_env
from ..agent.ppt.evolution import ConsolidatorCaller, ExtractorCaller, ReconcilerCaller
from ..agent.ppt.graph import SlidePlannerCaller, SlideRefinerCaller
from ..agent.store import AgentStore
from ..mineru import MinerUDocument, unpack_result
from ..note_organizer import NoteOrganizerLLM
from ..rag_answer import AnswerCaller
from ..run_mineru_parse import download as mineru_download, submit as mineru_submit
from ..translation import TranslationLLM
from ..vector_search import BailianEmbeddings
from ..zilliz_store import (
    DEFAULT_COLLECTION_NAME,
    DEFAULT_META_DB_NAME,
    PaperKnowledgeBase,
    load_zilliz_config_from_env,
)
from .context import AppContext
from .routers import (
    build_health_router,
    build_notes_router,
    build_papers_router,
    build_ppt_router,
    build_qa_router,
    build_translation_router,
)
from .routers.papers import (
    clean_toc_title as _clean_toc_title,
    cleanup_redundant_mineru_files as _cleanup_redundant_mineru_files,
    infer_toc_level as _infer_toc_level,
)
from .schemas import (
    AskRequest,
    IngestRequest,
    InterruptRequest,
    PptApproveRuleRequest,
    PptConsolidateRequest,
    PptFeedbackRequest,
    PptGenerateRequest,
    PptOutcomeRequest,
    PptSetTierRequest,
    RegionPayload,
    TranslateLangRequest,
    TranslatePagesRequest,
)
from .security import (
    extract_user_llm_config as _extract_user_llm_config,
    extract_user_mineru_token as _extract_user_mineru_token,
    verify_internal_token_header,
)

_DEFAULT_AGENT_DB = "agent_workbench.sqlite3"

__all__ = [
    "AskRequest",
    "IngestRequest",
    "InterruptRequest",
    "PptApproveRuleRequest",
    "PptConsolidateRequest",
    "PptFeedbackRequest",
    "PptGenerateRequest",
    "PptOutcomeRequest",
    "PptSetTierRequest",
    "RegionPayload",
    "TranslateLangRequest",
    "TranslatePagesRequest",
    "_clean_toc_title",
    "_cleanup_redundant_mineru_files",
    "_extract_user_llm_config",
    "_extract_user_mineru_token",
    "_infer_toc_level",
    "create_app",
    "main",
    "mineru_download",
    "mineru_submit",
    "unpack_result",
]


def _resolve_allowed_ingest_roots(
    ingest_output_dir: Path,
    allowed_ingest_dirs: Sequence[Path | str] | None,
    env_cfg: dict[str, str | None],
) -> list[Path]:
    """解析 `/api/papers/ingest` 允许读取的本地根目录白名单。

    参数：
        ingest_output_dir：异步解析产物输出根目录。
        allowed_ingest_dirs：显式传入的白名单目录列表；为 None 时读取环境变量 `ALLOWED_INGEST_DIRS`。
        env_cfg：已加载的 `.env` 键值映射。
    """
    resolved_out = ingest_output_dir.resolve()
    if allowed_ingest_dirs is not None:
        return [Path(p).resolve() for p in allowed_ingest_dirs]
    raw_allowed = (env_cfg.get("ALLOWED_INGEST_DIRS") or os.getenv("ALLOWED_INGEST_DIRS") or "").strip()
    if raw_allowed:
        parts = [p.strip() for p in re.split(r"[,;]", raw_allowed) if p.strip()]
        return [Path(p).resolve() for p in parts]
    return [
        resolved_out,
        resolved_out.parent,
        Path("data/pdfs").resolve(),
        Path("/data/pdfs").resolve(),
    ]


def create_app(
    *,
    kb: PaperKnowledgeBase | None = None,
    store: AgentStore | None = None,
    embeddings: Embeddings | None = None,
    planner: PlannerCaller | None = None,
    reflector: ReflectorCaller | None = None,
    answerer: AnswerCaller | None = None,
    zilliz_uri: str | None = None,
    zilliz_token: str | None = None,
    collection_name: str = DEFAULT_COLLECTION_NAME,
    meta_db_path: Path | str = DEFAULT_META_DB_NAME,
    db_path: Path | str = _DEFAULT_AGENT_DB,
    env_file: Path | str = Path(".env"),
    use_vector: bool = True,
    parse_pdf: Callable[[str, Path, Path], Path] | None = None,
    enrich_paper: Callable[[MinerUDocument, Path], dict[str, str]] | None = None,
    ingest_output_dir: Path | str = Path("output"),
    require_user_byok: bool | None = None,
    internal_token: str | None = None,
    allowed_ingest_dirs: Sequence[Path | str] | None = None,
    translation_llm: TranslationLLM | None = None,
    note_organizer_llm: NoteOrganizerLLM | None = None,
    ppt_planner: SlidePlannerCaller | None = None,
    ppt_refiner: SlideRefinerCaller | None = None,
    ppt_extractor: ExtractorCaller | None = None,
    ppt_reconciler: ReconcilerCaller | None = None,
    ppt_consolidator: ConsolidatorCaller | None = None,
    ppt_output_dir: Path | str | None = None,
) -> FastAPI:
    """构造纯 Zilliz 产品路径的 FastAPI 应用，支持测试注入或从 `.env` 初始化。

    参数：
        kb：可选已构造的 `PaperKnowledgeBase` 实例（传入时应用不负责关闭）。
        store：可选已构造的 `AgentStore` 实例（传入时应用不负责关闭）。
        embeddings：可选查询向量模型实例（如 `BailianEmbeddings` 或测试假向量模型）。
        planner：可选意图路由与查询规划回调；省略时从 `.env` 构造默认调用器。
        reflector：可选证据充分性反思回调；省略时从 `.env` 构造默认调用器。
        answerer：可选多模态回答生成回调；省略时从 `.env` 构造默认调用器。
        zilliz_uri：未注入 `kb` 时的 Zilliz Cloud / Milvus 地址；省略时读取 `.env`。
        zilliz_token：未注入 `kb` 时的 Zilliz Cloud Token；省略时读取 `.env`。
        collection_name：Zilliz 集合名称，默认 `paper_chunks`。
        meta_db_path：知识库 SQLite 元数据路径，默认 `kb_meta.sqlite3`。
        db_path：Agent 会话与标签 SQLite 路径，默认 `agent_workbench.sqlite3`。
        env_file：项目 `.env` 配置文件路径，严格只读不打印。
        use_vector：未注入 `embeddings` 时是否尝试从 `.env` 构造百炼向量模型，默认 True。
        parse_pdf：可选自定义 PDF 解析回调 `(paper_id, pdf_path, out_dir) -> mineru_dir`，用于离线测试注入。
        enrich_paper：可选自定义对象语义增强回调 `(document, cache_path) -> summaries`，用于离线测试注入。
        ingest_output_dir：异步解析产物输出根目录，默认 `output`。
        require_user_byok：是否强制开启严格 BYOK 模式（禁止回退 `.env`）；为 None 时读取 `.env` 中的 `REQUIRE_USER_BYOK`（默认 False）。
        internal_token：服务间内网鉴权令牌（`X-Internal-Token`）；为 None 时读取 `.env` 或环境变量 `INTERNAL_API_TOKEN`（非空即强制校验）。
        allowed_ingest_dirs：允许 `/api/papers/ingest` 读取的本地根目录白名单；为 None 时读取 `ALLOWED_INGEST_DIRS`。
        translation_llm：可选翻译模型回调，用于离线测试注入。
        ppt_planner：可选 PPT 规划器回调，用于离线测试注入。
        ppt_refiner：可选 PPT 优化器回调，用于离线测试注入。
        ppt_extractor：可选 PPT 规则提炼器回调，用于离线测试注入。
        ppt_reconciler：可选 PPT 规则去重整合回调，用于离线测试注入。
        ppt_consolidator：可选 PPT 睡眠压缩控容回调，用于离线测试注入。
        ppt_output_dir：PPT 产物输出目录；省略时默认 `{ingest_output_dir}/ppt`。

    返回：
        已挂载全部工作台 API 与静态页面的 `FastAPI` 实例。
    """
    resolved_env = Path(env_file)
    env_cfg = dotenv_values(resolved_env, encoding="utf-8-sig", interpolate=False)
    if require_user_byok is not None:
        strict_byok = bool(require_user_byok)
    else:
        raw_flag = (env_cfg.get("REQUIRE_USER_BYOK") or os.getenv("REQUIRE_USER_BYOK") or "").strip().lower()
        strict_byok = raw_flag in {"1", "true", "yes", "on"}

    if internal_token is not None:
        expected_internal_token = internal_token.strip()
    else:
        expected_internal_token = (
            env_cfg.get("INTERNAL_API_TOKEN")
            or os.getenv("INTERNAL_API_TOKEN")
            or ""
        ).strip()

    resolved_ingest_dir = Path(ingest_output_dir)
    resolved_ppt_dir = Path(ppt_output_dir) if ppt_output_dir is not None else (resolved_ingest_dir / "ppt")
    ingest_allowed_roots = _resolve_allowed_ingest_roots(resolved_ingest_dir, allowed_ingest_dirs, env_cfg)

    ctx = AppContext(
        env_file=resolved_env,
        ingest_output_dir=resolved_ingest_dir,
        ppt_output_dir=resolved_ppt_dir,
        strict_byok=strict_byok,
        expected_internal_token=expected_internal_token,
        ingest_allowed_roots=ingest_allowed_roots,
        kb=kb,
        store=store,
        embeddings=embeddings,
        planner=planner,
        reflector=reflector,
        answerer=answerer,
        parse_pdf=parse_pdf,
        enrich_paper=enrich_paper,
        translation_llm=translation_llm,
        note_organizer_llm=note_organizer_llm,
        ppt_planner=ppt_planner,
        ppt_refiner=ppt_refiner,
        ppt_extractor=ppt_extractor,
        ppt_reconciler=ppt_reconciler,
        ppt_consolidator=ppt_consolidator,
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        """管理 Zilliz 知识库、SQLite 存储与模型客户端生命周期。"""
        stack = ExitStack()
        try:
            if ctx.kb is None:
                resolved_uri = zilliz_uri
                resolved_token = zilliz_token
                if not resolved_uri:
                    resolved_uri, resolved_token = load_zilliz_config_from_env(resolved_env)
                kb_cfg = dotenv_values(resolved_env, encoding="utf-8-sig", interpolate=False)
                raw_retries = kb_cfg.get("PAPER_READER_KB_RETRIES") or os.getenv("PAPER_READER_KB_RETRIES") or "3"
                try:
                    attempts = max(1, int(raw_retries))
                except ValueError:
                    attempts = 3
                last_error: Exception | None = None
                for attempt in range(1, attempts + 1):
                    try:
                        ctx.kb = stack.enter_context(
                            PaperKnowledgeBase(
                                zilliz_uri=resolved_uri,
                                zilliz_token=resolved_token,
                                collection_name=collection_name,
                                meta_db_path=meta_db_path,
                            )
                        )
                        ctx.kb_error = ""
                        last_error = None
                        break
                    except Exception as exc:  # noqa: BLE001 - 启动阶段兜住全部连接异常以支持降级启动
                        last_error = exc
                        if attempt < attempts:
                            time.sleep(min(2.0, 0.5 * attempt))
                if last_error is not None:
                    ctx.kb = None
                    ctx.kb_error = f"{type(last_error).__name__}: {last_error}"
                    strict_kb = (
                        kb_cfg.get("PAPER_READER_STRICT_KB")
                        or os.getenv("PAPER_READER_STRICT_KB")
                        or ""
                    ).strip().lower() in {"1", "true", "yes", "on"}
                    print(
                        "[WARN] Zilliz 知识库连接失败，服务将以降级模式启动；"
                        f"依赖知识库的接口会返回 503。原因：{ctx.kb_error}",
                        file=sys.stderr,
                        flush=True,
                    )
                    if strict_kb:
                        raise last_error

            if ctx.store is None:
                ctx.store = stack.enter_context(AgentStore(db_path))
            ctx.store.fail_interrupted_ingest_jobs()

            if ctx.embeddings is None and use_vector:
                config = dotenv_values(resolved_env, encoding="utf-8-sig", interpolate=False)
                emb_key = config.get("DASHSCOPE_API_KEY")
                emb_url = config.get("DASHSCOPE_BASE_URL")
                if emb_key and emb_url:
                    emb_client = stack.enter_context(
                        OpenAI(api_key=emb_key, base_url=emb_url, timeout=60.0, max_retries=0)
                    )
                    ctx.embeddings = BailianEmbeddings(emb_client)

            if ctx.planner is None or ctx.reflector is None or ctx.answerer is None:
                try:
                    llm_client, def_planner, def_reflector, def_answerer = create_default_callers_from_env(
                        resolved_env
                    )
                    stack.enter_context(llm_client)
                    if ctx.planner is None:
                        ctx.planner = def_planner
                    if ctx.reflector is None:
                        ctx.reflector = def_reflector
                    if ctx.answerer is None:
                        ctx.answerer = def_answerer
                except ValueError:
                    if not ctx.strict_byok:
                        raise

            yield
        finally:
            ctx.close_translation_resources()
            stack.close()

    app = FastAPI(title="DeepAgents Lab - Zilliz 科研阅读工作台", lifespan=lifespan)
    app.state.ctx = ctx

    @app.middleware("http")
    async def verify_internal_token(request: Request, call_next: Callable[..., Any]) -> Any:
        """统一内网鉴权中间件：配置 `INTERNAL_API_TOKEN` 后，除 `/api/health` 外所有 `/api/*` 请求必须校验 `X-Internal-Token`。"""
        if (
            ctx.expected_internal_token
            and request.url.path.startswith("/api/")
            and request.url.path != "/api/health"
        ):
            if not verify_internal_token_header(request, ctx.expected_internal_token):
                return JSONResponse(
                    status_code=401,
                    content={"detail": "内网鉴权失败：缺少或无效的 X-Internal-Token 请求头。"},
                )
        return await call_next(request)

    for router in (
        build_health_router(ctx),
        build_papers_router(ctx),
        build_qa_router(ctx),
        build_translation_router(ctx),
        build_notes_router(ctx),
        build_ppt_router(ctx),
    ):
        # FastAPI 0.165+ 的 include_router 会生成 _IncludedRouter 包装层；
        # 直接平铺挂载 router.routes 可同时保留 OpenAPI 标签与 app.routes 直接索引兼容性。
        app.router.routes.extend(router.routes)

    return app


def main(argv: list[str] | None = None) -> None:
    """命令行启动纯 Zilliz 产品级科研阅读工作台 Web 服务。

    参数：
        argv：可选命令行参数列表；省略时默认解析 `sys.argv[1:]`。
    """
    parser = argparse.ArgumentParser(description="启动纯 Zilliz 科研阅读工作台 Web 服务")
    parser.add_argument("--meta-db", default=DEFAULT_META_DB_NAME, help="Zilliz 知识库 SQLite 元数据路径")
    parser.add_argument("--collection", default=DEFAULT_COLLECTION_NAME, help="Zilliz 集合名称")
    parser.add_argument("--db", default=_DEFAULT_AGENT_DB, help="Agent 会话与标签 SQLite 路径")
    parser.add_argument("--env-file", default=".env", help="项目 .env 配置文件路径")
    parser.add_argument("--host", default="127.0.0.1", help="监听主机地址，默认 127.0.0.1")
    parser.add_argument("--port", type=int, default=8000, help="监听端口，默认 8000")
    args = parser.parse_args(argv)

    app = create_app(
        collection_name=args.collection,
        meta_db_path=args.meta_db,
        db_path=args.db,
        env_file=args.env_file,
    )
    uvicorn.run(app, host=args.host, port=args.port)


if __name__ == "__main__":
    main()

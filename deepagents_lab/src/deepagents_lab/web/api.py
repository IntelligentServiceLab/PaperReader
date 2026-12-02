"""纯 Zilliz 产品级 FastAPI 后端：对接 PaperKnowledgeBase 与 PaperAgentService，提供类 NeoRead 三栏式工作台接口。"""

from __future__ import annotations

import argparse
from collections.abc import Callable
from contextlib import ExitStack, asynccontextmanager
from datetime import datetime, timezone
import html
import json
import os
from pathlib import Path
import queue
import re
import threading
from typing import Any
from urllib.parse import quote
import uuid

from dotenv import dotenv_values
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from langchain_core.embeddings import Embeddings
from openai import OpenAI
from pydantic import BaseModel, Field
import uvicorn

from ..agent.graph import (
    _STATUS_EMITTER,
    _TOKEN_EMITTER,
    PlannerCaller,
    ReflectorCaller,
    create_callers_from_config,
    create_default_callers_from_env,
)
from ..agent.runner import PaperAgentService
from ..agent.state import Region, RunBudget
from ..agent.store import AgentStore
from ..mineru import MinerUDocument, unpack_result
from ..object_enrich import _resolve_vlm_config, enrich_objects, load_enrichment_cache, make_vlm_summarizer
from ..rag_answer import AnswerCaller
from ..run_mineru_parse import download as mineru_download, submit as mineru_submit
from ..translation import (
    TranslationCoordinator,
    TranslationLLM,
    TranslationStore,
    make_compat_translation_llm,
    retry_single_block,
)
from ..vector_search import BailianEmbeddings
from ..zilliz_store import (
    DEFAULT_COLLECTION_NAME,
    DEFAULT_META_DB_NAME,
    PaperKnowledgeBase,
    load_zilliz_config_from_env,
)

_STATIC_DIR = Path(__file__).resolve().parent / "static"
_DEFAULT_AGENT_DB = "agent_workbench.sqlite3"


class RegionPayload(BaseModel):
    """前端传入的统一 0–1000 归一化选区坐标。"""

    pdf_page: int = Field(ge=1)
    bbox: tuple[float, float, float, float]


class AskRequest(BaseModel):
    """统一多模态科研问答请求体。"""

    question: str
    region: RegionPayload | None = None
    selected_text: str = ""
    note: str = ""
    annotation_id: str | None = None
    thread_id: str | None = None
    max_steps: int | None = Field(default=None, ge=1, le=20)
    max_images: int | None = Field(default=None, ge=0, le=20)
    max_parents: int | None = Field(default=None, ge=0, le=20)
    max_tool_calls: int | None = Field(default=None, ge=1, le=50)


class InterruptRequest(BaseModel):
    """显式中断运行轮次请求体。"""

    error: str | None = None


class IngestRequest(BaseModel):
    """异步 PDF 解析、对象增强与 Zilliz 入库请求体。"""

    paper_id: str
    pdf_path: str = ""
    mineru_dir: str | None = None
    run_enrich: bool = True
    use_vector: bool = True


class TranslatePagesRequest(BaseModel):
    """按页按需翻译请求体（P0 高优先级）。"""

    pages: list[int]
    lang: str = "zh-CN"


class TranslateLangRequest(BaseModel):
    """全篇翻译、取消或单块重试的目标语种请求体。"""

    lang: str = "zh-CN"


def _extract_user_llm_config(request: Request) -> tuple[str, str, str] | None:
    """从请求头读取用户自带的 LLM 配置（BYOK），三者齐全时返回三元组，均未传时返回 None。

    参数：
        request：FastAPI 当前请求对象，读取 `X-User-LLM-Api-Key`、`X-User-LLM-Base-Url` 与 `X-User-LLM-Model`。

    返回：
        `(api_key, base_url, model)` 三元组或 None；若只传了部分字段则抛出 400 `HTTPException`。
    """
    api_key = (request.headers.get("X-User-LLM-Api-Key") or "").strip()
    base_url = (request.headers.get("X-User-LLM-Base-Url") or "").strip()
    model = (request.headers.get("X-User-LLM-Model") or "").strip()
    values = (api_key, base_url, model)
    if not any(values):
        return None
    if all(values):
        return api_key, base_url, model
    raise HTTPException(
        status_code=400,
        detail="用户模型配置不完整，需同时提供 API Key、Base URL 与模型名。",
    )


def _extract_user_mineru_token(request: Request) -> str | None:
    """从请求头读取用户自带的 MinerU Token（`X-User-Mineru-Token`）。

    参数：
        request：FastAPI 当前请求对象。

    返回：
        去空白后的非空 Token 字符串；未提供或为空白时返回 None。
    """
    token = (request.headers.get("X-User-Mineru-Token") or "").strip()
    return token or None


def _enrich_sent_images(
    sent_images: list[dict[str, Any]],
    *,
    paper_id: str,
    mineru_dir: Path,
) -> list[dict[str, Any]]:
    """为 sent_images 中的裁图记录补充可直接预览的 `/api/papers/{paper_id}/crop?path=...` URL。

    参数：
        sent_images：状态机或运行记录中的送图清单。
        paper_id：所属论文标识。
        mineru_dir：该论文对应的 MinerU 结果根目录。
    """
    resolved_root = mineru_dir.resolve()
    images_root = (resolved_root / "images").resolve()
    enriched: list[dict[str, Any]] = []
    for item in sent_images:
        copy_item = dict(item)
        raw_path = copy_item.get("path")
        if isinstance(raw_path, str) and raw_path.strip():
            candidate = Path(raw_path)
            if not candidate.is_absolute():
                candidate = (resolved_root / candidate).resolve()
            else:
                candidate = candidate.resolve()
            if candidate.is_relative_to(images_root) and candidate.is_file():
                rel_path = candidate.relative_to(resolved_root).as_posix()
                copy_item["path"] = rel_path
                copy_item["url"] = f"/api/papers/{quote(paper_id, safe='')}/crop?path={quote(rel_path, safe='/')}"
        enriched.append(copy_item)
    return enriched


def _safe_locate_origin_pdf(mineru_dir: Path) -> Path:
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


_INLINE_HTML_TAG_RE = re.compile(r"</?(?:sub|sup|i|b|em|strong|span|u|small|br)\b[^>]*>", re.IGNORECASE)
_PUNCT_ONLY_SUB_SUP_RE = re.compile(r"<(?:sub|sup)\b[^>]*>[\s。．.，,；;：:、！？!?]*</(?:sub|sup)>", re.IGNORECASE)
_MULTI_LEVEL_NUM_RE = re.compile(r"^(\d+(?:\s*\.\s*\d+)+)(.*)$")
_SINGLE_CHAPTER_NUM_RE = re.compile(r"^(?:\d+\s*[.、]?\s+\S|第\s*[0-9一二三四五六七八九十百]+\s*[章节篇]|[一二三四五六七八九十]+、|[IVX]+\.\s+\S)")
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


def _clean_toc_title(raw_title: str) -> str:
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


def _infer_toc_level(title: str, raw_level: int) -> int:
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


def _cleanup_redundant_mineru_files(mineru_out: Path, zip_path: Path | None = None) -> None:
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


def _extract_toc(doc: MinerUDocument) -> list[dict[str, Any]]:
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
        title = _clean_toc_title(block.get("text") or "")
        if not title:
            continue
        source = doc.source(idx)
        toc.append(
            {
                "title": title,
                "level": _infer_toc_level(title, level),
                "pdf_page": source["pdf_page"],
                "source_block_id": source["source_block_id"],
                "bbox": source.get("bbox"),
            }
        )
    return toc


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
    translation_llm: TranslationLLM | None = None,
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

    返回：
        已挂载全部工作台 API 与静态页面的 `FastAPI` 实例。
    """
    if require_user_byok is not None:
        strict_byok = bool(require_user_byok)
    else:
        env_cfg = dotenv_values(Path(env_file), encoding="utf-8-sig", interpolate=False)
        raw_flag = (env_cfg.get("REQUIRE_USER_BYOK") or os.getenv("REQUIRE_USER_BYOK") or "").strip().lower()
        strict_byok = raw_flag in {"1", "true", "yes", "on"}

    lock = threading.RLock()
    state: dict[str, Any] = {
        "kb": kb,
        "store": store,
        "embeddings": embeddings,
        "planner": planner,
        "reflector": reflector,
        "answerer": answerer,
        "documents": {},
        "views": {},
        "translation_stores": {},
        "translation_coordinators": {},
    }

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        """管理自建资源（知识库、SQLite 与 OpenAI 客户端）的启动与关闭生命周期。"""
        stack = ExitStack()
        resolved_env = Path(env_file)
        try:
            if state["kb"] is None:
                env_uri, env_token = load_zilliz_config_from_env(resolved_env)
                resolved_uri = zilliz_uri or env_uri
                resolved_token = zilliz_token or env_token
                if not resolved_uri:
                    raise ValueError(
                        "启动纯 Zilliz Web 后端需要配置 ZILLIZ_URI（通过参数或 .env）。"
                    )
                state["kb"] = stack.enter_context(
                    PaperKnowledgeBase(
                        zilliz_uri=resolved_uri,
                        zilliz_token=resolved_token,
                        collection_name=collection_name,
                        meta_db_path=meta_db_path,
                    )
                )

            if state["store"] is None:
                state["store"] = stack.enter_context(AgentStore(db_path))
            state["store"].fail_interrupted_ingest_jobs()

            if state["embeddings"] is None and use_vector:
                config = dotenv_values(resolved_env, encoding="utf-8-sig", interpolate=False)
                emb_key = config.get("DASHSCOPE_API_KEY")
                emb_url = config.get("DASHSCOPE_BASE_URL")
                if emb_key and emb_url:
                    emb_client = stack.enter_context(
                        OpenAI(api_key=emb_key, base_url=emb_url, timeout=60.0, max_retries=0)
                    )
                    state["embeddings"] = BailianEmbeddings(emb_client)

            if state["planner"] is None or state["reflector"] is None or state["answerer"] is None:
                try:
                    llm_client, def_planner, def_reflector, def_answerer = create_default_callers_from_env(
                        resolved_env
                    )
                    stack.enter_context(llm_client)
                    if state["planner"] is None:
                        state["planner"] = def_planner
                    if state["reflector"] is None:
                        state["reflector"] = def_reflector
                    if state["answerer"] is None:
                        state["answerer"] = def_answerer
                except ValueError:
                    if not strict_byok:
                        raise

            yield
        finally:
            for coord in state.get("translation_coordinators", {}).values():
                coord.close()
            for t_store in state.get("translation_stores", {}).values():
                t_store.close()
            stack.close()

    app = FastAPI(title="DeepAgents Lab - Zilliz 科研阅读工作台", lifespan=lifespan)

    def _get_kb() -> PaperKnowledgeBase:
        """获取已就绪的 Zilliz 知识库实例。"""
        instance = state.get("kb")
        if instance is None:
            raise HTTPException(status_code=503, detail="知识库尚未初始化。")
        return instance

    def _get_store() -> AgentStore:
        """获取已就绪的 Agent SQLite 存储实例。"""
        instance = state.get("store")
        if instance is None:
            raise HTTPException(status_code=503, detail="会话存储尚未初始化。")
        return instance

    def _get_paper_record(paper_id: str) -> dict[str, Any]:
        """读取单篇论文元数据，未找到时抛出 404。"""
        try:
            return _get_kb().get_paper(paper_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=f"未找到论文：{paper_id}") from exc

    def _get_document(paper_id: str) -> MinerUDocument:
        """按论文 ID 获取并缓存 `MinerUDocument` 实例。"""
        paper = _get_paper_record(paper_id)
        doc = state["documents"].get(paper_id)
        if doc is None:
            doc = MinerUDocument(Path(paper["mineru_dir"]))
            state["documents"][paper_id] = doc
        return doc

    def _get_service(
        paper_id: str,
        *,
        planner_override: PlannerCaller | None = None,
        reflector_override: ReflectorCaller | None = None,
        answerer_override: AnswerCaller | None = None,
    ) -> tuple[PaperAgentService, Path]:
        """为指定论文构造或复用 `ZillizPaperView` 与 `PaperAgentService`，支持按请求覆盖 callers。

        参数：
            paper_id：目标论文标识。
            planner_override：可选当次请求专属规划器，不写入全局状态。
            reflector_override：可选当次请求专属反思器，不写入全局状态。
            answerer_override：可选当次请求专属回答器，不写入全局状态。
        """
        paper = _get_paper_record(paper_id)
        mineru_dir = Path(paper["mineru_dir"])
        doc = _get_document(paper_id)
        view = state["views"].get(paper_id)
        if view is None:
            view = _get_kb().open_paper_view(
                paper_id,
                state.get("embeddings"),
                document=doc,
            )
            state["views"][paper_id] = view
        service = PaperAgentService(
            doc,
            view,
            _get_store(),
            planner=planner_override if planner_override is not None else state["planner"],
            reflector=reflector_override if reflector_override is not None else state["reflector"],
            answerer=answerer_override if answerer_override is not None else state["answerer"],
            paper_id=paper_id,
        )
        return service, mineru_dir

    @app.get("/")
    def index_page() -> FileResponse:
        """返回类 NeoRead 三栏式静态工作台页面。"""
        html_path = _STATIC_DIR / "index.html"
        if not html_path.is_file():
            raise HTTPException(status_code=404, detail="前端页面 index.html 不存在。")
        return FileResponse(html_path, media_type="text/html; charset=utf-8")

    @app.get("/api/health")
    def health() -> dict[str, Any]:
        """返回服务健康状态与 Zilliz 知识库已入库论文数量。"""
        with lock:
            papers = _get_kb().list_papers()
        return {"status": "ok", "paper_count": len(papers)}

    @app.get("/api/papers")
    def list_papers() -> dict[str, Any]:
        """列出 Zilliz 知识库已入库论文，并附带每篇论文的持久化标签数。"""
        with lock:
            papers = _get_kb().list_papers()
            store_inst = _get_store()
            enriched = [
                {
                    **paper,
                    "annotation_count": len(store_inst.list_annotations(paper["paper_id"])),
                }
                for paper in papers
            ]
        return {"papers": enriched}

    def _update_job(job_id: str, **fields: Any) -> None:
        """线程安全地更新 SQLite 持久化异步任务状态。"""
        with lock:
            _get_store().update_ingest_job(job_id, **fields)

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
        out_root.mkdir(parents=True, exist_ok=True)
        zip_path = out_root / f"{paper_id}-mineru.zip"
        mineru_out = out_root / f"{paper_id}-mineru"
        if mineru_out.is_dir():
            _cleanup_redundant_mineru_files(mineru_out, zip_path)
            return mineru_out
        if zip_path.is_file():
            unpack_result(zip_path, mineru_out)
            _cleanup_redundant_mineru_files(mineru_out, zip_path)
            return mineru_out

        token = (mineru_token or "").strip()
        if not token:
            cfg = dotenv_values(Path(env_file), encoding="utf-8-sig", interpolate=False)
            token = (
                cfg.get("MINERU_API_TOKEN")
                or cfg.get("MINERU_API_KEY")
                or os.getenv("MINERU_API_TOKEN")
                or os.getenv("MINERU_API_KEY")
                or ""
            ).strip()
        if not token:
            raise ValueError("未配置 MINERU_API_TOKEN 或 MINERU_API_KEY，无法提交远程 PDF 解析。")
        batch_id = mineru_submit(pdf_path, token)
        mineru_download(batch_id, token, zip_path)
        unpack_result(zip_path, mineru_out)
        _cleanup_redundant_mineru_files(mineru_out, zip_path)
        return mineru_out

    def _default_enrich_paper(
        document: MinerUDocument,
        cache_path: Path,
        *,
        on_progress: Callable[[int, int], None] | None = None,
        llm_config: tuple[str, str, str] | None = None,
    ) -> dict[str, str]:
        """使用透传配置或 `.env` 中配置的 VLM 并发为图、表、公式生成语义增强缓存。

        参数：
            document：已解包的单篇 MinerU 文档对象。
            cache_path：语义增强缓存 JSON 落盘路径。
            on_progress：可选进度回调函数，接收 `(done, total)`。
            llm_config：可选 `(api_key, base_url, model)` 用户自定义模型配置，为空时回退 `.env`。
        """
        api_key, base_url, model = (
            llm_config if llm_config is not None else _resolve_vlm_config(Path(env_file))
        )
        with OpenAI(api_key=api_key, base_url=base_url, timeout=120.0, max_retries=0) as client:
            summarizer = make_vlm_summarizer(client, model)
            return enrich_objects(
                document,
                cache_path,
                summarizer,
                max_workers=4,
                on_progress=on_progress,
            )

    def _run_ingest_job(
        *,
        job_id: str,
        paper_id: str,
        pdf_path: Path | None,
        mineru_dir: Path | None,
        run_enrich: bool,
        use_vec: bool,
        user_llm: tuple[str, str, str] | None = None,
        user_mineru_token: str | None = None,
    ) -> None:
        """在后台线程按阶段推进 PDF 解析、对象增强与 Zilliz 向量入库。"""
        try:
            resolved_mineru = mineru_dir
            if resolved_mineru is None:
                if pdf_path is None:
                    raise ValueError("缺少 pdf_path 或 mineru_dir。")
                _update_job(job_id, status="running", stage="parsing", progress=15)
                if parse_pdf is not None:
                    resolved_mineru = Path(parse_pdf(paper_id, pdf_path, Path(ingest_output_dir))).resolve()
                else:
                    resolved_mineru = _default_parse_pdf(
                        paper_id,
                        pdf_path,
                        Path(ingest_output_dir),
                        mineru_token=user_mineru_token,
                    ).resolve()
                _update_job(job_id, mineru_dir=str(resolved_mineru), progress=40)

            doc = MinerUDocument(resolved_mineru)
            cache_path = resolved_mineru / "enrichment_cache.json"
            enriched_summaries: dict[str, str] | None = None
            if run_enrich:
                _update_job(job_id, status="running", stage="enriching", progress=55)
                if enrich_paper is not None:
                    enriched_summaries = enrich_paper(doc, cache_path)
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

                    enriched_summaries = _default_enrich_paper(
                        doc,
                        cache_path,
                        on_progress=_on_enrich_progress,
                        llm_config=user_llm,
                    )
            elif cache_path.is_file():
                enriched_summaries = load_enrichment_cache(cache_path)

            _update_job(job_id, status="running", stage="indexing", progress=80)
            with lock:
                kb_inst = _get_kb()
                emb = state.get("embeddings") if use_vec else None
                kb_inst.ingest_paper(
                    paper_id,
                    resolved_mineru,
                    embeddings=emb,
                    enriched_summaries=enriched_summaries,
                )
                state["documents"].pop(paper_id, None)
                state["views"].pop(paper_id, None)

            _update_job(
                job_id,
                status="completed",
                stage="completed",
                progress=100,
                mineru_dir=str(resolved_mineru),
                error=None,
            )
        except Exception as exc:
            _update_job(
                job_id,
                status="failed",
                stage="failed",
                error=type(exc).__name__,
            )

    def _require_user_llm(request: Request) -> tuple[str, str, str] | None:
        """提取用户 LLM 配置；严格 BYOK 模式下若缺失则拒绝请求（401），禁止回退 `.env`。

        参数：
            request：FastAPI 当前请求对象。
        """
        cfg = _extract_user_llm_config(request)
        if strict_byok and cfg is None:
            raise HTTPException(
                status_code=401,
                detail="当前服务已开启严格 BYOK 模式，请提供 X-User-LLM-Api-Key、X-User-LLM-Base-Url 与 X-User-LLM-Model 请求头。",
            )
        return cfg

    def _require_user_mineru_token(request: Request) -> str | None:
        """提取用户 MinerU Token；严格 BYOK 模式下若缺失则拒绝请求（401），禁止回退 `.env`。

        参数：
            request：FastAPI 当前请求对象。
        """
        tok = _extract_user_mineru_token(request)
        if strict_byok and tok is None:
            raise HTTPException(
                status_code=401,
                detail="当前服务已开启严格 BYOK 模式，请提供 X-User-Mineru-Token 请求头。",
            )
        return tok

    @app.post("/api/papers/ingest", status_code=202)
    def ingest_paper_async(req: IngestRequest, request: Request) -> JSONResponse:
        """异步提交 PDF 解析、对象增强与 Zilliz 入库任务，立即返回 202 Accepted。"""
        user_llm = _require_user_llm(request) if (req.run_enrich and enrich_paper is None) else _extract_user_llm_config(request)
        user_mineru_token = _require_user_mineru_token(request) if (not req.mineru_dir and parse_pdf is None) else _extract_user_mineru_token(request)
        paper_id = (req.paper_id or "").strip()
        if not paper_id:
            raise HTTPException(status_code=400, detail="paper_id 不能为空。")

        resolved_mineru: Path | None = None
        resolved_pdf: Path | None = None
        if req.mineru_dir:
            candidate = Path(req.mineru_dir).resolve()
            if not candidate.is_dir():
                raise HTTPException(status_code=400, detail="mineru_dir 目录不存在。")
            resolved_mineru = candidate
        else:
            raw_pdf = (req.pdf_path or "").strip()
            if not raw_pdf:
                raise HTTPException(status_code=400, detail="未提供 mineru_dir 时必须提供 pdf_path。")
            candidate = Path(raw_pdf).resolve()
            if not candidate.is_file() or candidate.suffix.lower() != ".pdf":
                raise HTTPException(status_code=400, detail="pdf_path 必须是存在的本地 .pdf 文件。")
            resolved_pdf = candidate

        job_id = f"job_{uuid.uuid4().hex[:12]}"
        with lock:
            _get_store().create_ingest_job(
                job_id,
                paper_id,
                mineru_dir=str(resolved_mineru) if resolved_mineru is not None else None,
            )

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
                "user_mineru_token": user_mineru_token,
            },
            daemon=True,
        ).start()
        return JSONResponse(
            status_code=202,
            content={"job_id": job_id, "paper_id": paper_id, "status": "queued"},
        )

    @app.get("/api/jobs/{job_id}")
    def get_job_status(job_id: str) -> dict[str, Any]:
        """查询持久化异步 PDF 解析入库任务的当前阶段与进度。"""
        with lock:
            job = _get_store().get_ingest_job(job_id)
            if job is None:
                raise HTTPException(status_code=404, detail=f"未找到任务：{job_id}")
            return dict(job)

    @app.get("/api/papers/{paper_id}/toc")
    def get_paper_toc(paper_id: str) -> list[dict[str, Any]]:
        """从对应论文的 MinerU 内容块提取 `text_level > 0` 的目录标题列表。"""
        with lock:
            doc = _get_document(paper_id)
            return _extract_toc(doc)

    @app.get("/api/papers/{paper_id}/pdf")
    def get_paper_pdf(paper_id: str) -> FileResponse:
        """安全定位并流式返回论文目录中唯一的 `*_origin.pdf` 文件。"""
        with lock:
            paper = _get_paper_record(paper_id)
            pdf_path = _safe_locate_origin_pdf(Path(paper["mineru_dir"]))
        return FileResponse(pdf_path, media_type="application/pdf", filename=pdf_path.name)

    @app.get("/api/papers/{paper_id}/crop")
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

        with lock:
            doc = _get_document(paper_id)
            try:
                asset_path = doc.asset(cleaned)
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
        if asset_path is None:
            raise HTTPException(status_code=404, detail="未找到指定的官方裁图。")
        return FileResponse(asset_path)

    @app.get("/api/papers/{paper_id}/annotations")
    def list_paper_annotations(paper_id: str) -> dict[str, Any]:
        """列出钉在指定论文上的全部持久化文档标签。"""
        with lock:
            _get_paper_record(paper_id)
            annotations = _get_store().list_annotations(paper_id)
        return {"annotations": annotations}

    @app.get("/api/annotations/{annotation_id}")
    def open_annotation(annotation_id: str) -> dict[str, Any]:
        """恢复指定标签、绑定会话、完整历史消息及每条消息的引用坐标（不重跑模型）。"""
        with lock:
            try:
                opened = _get_store().open_annotation(annotation_id)
            except KeyError as exc:
                raise HTTPException(status_code=404, detail=f"未找到标签：{annotation_id}") from exc
            paper_id = opened["annotation"]["paper_id"]
            try:
                paper = _get_paper_record(paper_id)
                latest_run = opened.get("latest_run")
                if isinstance(latest_run, dict) and latest_run.get("sent_images"):
                    latest_run = dict(latest_run)
                    latest_run["sent_images"] = _enrich_sent_images(
                        latest_run["sent_images"],
                        paper_id=paper_id,
                        mineru_dir=Path(paper["mineru_dir"]),
                    )
                    opened["latest_run"] = latest_run
            except HTTPException:
                pass
        return opened

    @app.delete("/api/annotations/{annotation_id}")
    def delete_annotation(annotation_id: str) -> dict[str, Any]:
        """删除指定文档标签及其绑定的会话、消息历史与纪元状态。"""
        with lock:
            try:
                return _get_store().delete_annotation(annotation_id)
            except KeyError as exc:
                raise HTTPException(status_code=404, detail=f"未找到标签：{annotation_id}") from exc

    @app.get("/api/papers/{paper_id}/threads")
    def list_paper_threads(paper_id: str) -> dict[str, Any]:
        """列出指定论文的全部会话列表，按最近更新时间倒序排列。"""
        with lock:
            _get_paper_record(paper_id)
            threads = _get_store().list_threads(paper_id)
        return {"threads": threads}

    @app.get("/api/threads/{thread_id}")
    def open_thread(thread_id: str) -> dict[str, Any]:
        """恢复指定会话的元数据、完整历史消息及最近一次运行状态（不重跑模型）。"""
        with lock:
            store_inst = _get_store()
            thread_record = next(
                (item for item in store_inst.list_threads() if item["thread_id"] == thread_id),
                None,
            )
            if thread_record is None:
                raise HTTPException(status_code=404, detail=f"未找到会话：{thread_id}")
            messages = store_inst.get_thread_history(thread_id)
            latest_run = store_inst.get_latest_run(thread_id)
            if isinstance(latest_run, dict) and latest_run.get("sent_images"):
                try:
                    paper = _get_paper_record(thread_record["paper_id"])
                    latest_run = dict(latest_run)
                    latest_run["sent_images"] = _enrich_sent_images(
                        latest_run["sent_images"],
                        paper_id=thread_record["paper_id"],
                        mineru_dir=Path(paper["mineru_dir"]),
                    )
                except HTTPException:
                    pass
        return {
            "thread": thread_record,
            "messages": messages,
            "latest_run": latest_run,
        }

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
        if not cleaned_question:
            raise HTTPException(status_code=400, detail="问题不能为空。")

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

            with lock:
                service, mineru_dir = _get_service(
                    paper_id,
                    planner_override=p_ovr,
                    reflector_override=r_ovr,
                    answerer_override=a_ovr,
                )
                store_inst = _get_store()
                if req.thread_id:
                    thread_record = next(
                        (item for item in store_inst.list_threads() if item["thread_id"] == req.thread_id),
                        None,
                    )
                    if thread_record is None:
                        raise HTTPException(status_code=404, detail=f"未找到会话：{req.thread_id}")
                    if thread_record["paper_id"] != paper_id:
                        raise HTTPException(status_code=400, detail="会话与当前论文不匹配。")
                    result = service.ask_in_thread(req.thread_id, cleaned_question, budget=budget)
                elif req.annotation_id:
                    try:
                        opened = store_inst.open_annotation(req.annotation_id)
                    except KeyError as exc:
                        raise HTTPException(
                            status_code=404, detail=f"未找到标签：{req.annotation_id}"
                        ) from exc
                    if opened["annotation"]["paper_id"] != paper_id:
                        raise HTTPException(status_code=400, detail="标签与当前论文不匹配。")
                    result = service.ask_in_thread(
                        opened["thread_id"], cleaned_question, budget=budget
                    )
                elif req.region is not None:
                    try:
                        region = Region(pdf_page=req.region.pdf_page, bbox=req.region.bbox)
                    except ValueError as exc:
                        raise HTTPException(status_code=400, detail=str(exc)) from exc
                    result = service.ask_with_selection(
                        cleaned_question,
                        region,
                        selected_text=req.selected_text,
                        note=req.note,
                        budget=budget,
                    )
                else:
                    result = service.ask_new_thread(cleaned_question, budget=budget)

                result = dict(result)
                result["sent_images"] = _enrich_sent_images(
                    result.get("sent_images") or [],
                    paper_id=paper_id,
                    mineru_dir=mineru_dir,
                )
        return result

    @app.post("/api/papers/{paper_id}/ask")
    def ask_paper(paper_id: str, req: AskRequest, request: Request) -> dict[str, Any]:
        """统一多模态 Agent 问答入口，支持选区新建标签、同标签续聊或全篇自由对话。"""
        user_llm = _require_user_llm(request)
        return _execute_ask(paper_id, req, user_llm=user_llm)

    @app.post("/api/threads/{thread_id}/compact")
    def compact_thread(thread_id: str, request: Request) -> dict[str, Any]:
        """手动压缩指定会话的当前上下文纪元并释放旧图，适合在同一会话中切换话题。"""
        user_llm = _require_user_llm(request)
        with ExitStack() as req_stack:
            p_ovr: PlannerCaller | None = None
            r_ovr: ReflectorCaller | None = None
            a_ovr: AnswerCaller | None = None
            if user_llm is not None:
                req_client, p_ovr, r_ovr, a_ovr = create_callers_from_config(*user_llm)
                req_stack.enter_context(req_client)
            with lock:
                store_inst = _get_store()
                thread_record = next(
                    (item for item in store_inst.list_threads() if item["thread_id"] == thread_id),
                    None,
                )
                if thread_record is None:
                    raise HTTPException(status_code=404, detail=f"未找到会话：{thread_id}")
                service, _ = _get_service(
                    thread_record["paper_id"],
                    planner_override=p_ovr,
                    reflector_override=r_ovr,
                    answerer_override=a_ovr,
                )
                return service.compact_thread(thread_id)

    @app.post("/api/papers/{paper_id}/ask/stream")
    def ask_paper_stream(paper_id: str, req: AskRequest, request: Request) -> StreamingResponse:
        """SSE 流式问答入口：实时推送节点进度（status）、回答增量（token）与最终结果（done）。"""
        user_llm = _require_user_llm(request)
        if not (req.question or "").strip():
            raise HTTPException(status_code=400, detail="问题不能为空。")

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

    @app.post("/api/runs/{run_id}/interrupt")
    def interrupt_run(run_id: str, req: InterruptRequest | None = None) -> dict[str, Any]:
        """显式将仍处于 `running` 状态的轮次标记为 `interrupted`。"""
        reason = req.error if req is not None else None
        with lock:
            try:
                return _get_store().interrupt_run(run_id, error=reason)
            except KeyError as exc:
                raise HTTPException(status_code=404, detail=f"未找到运行记录：{run_id}") from exc
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc

    # -----------------------------------------------------------------------
    # 论文全文翻译接口（SQLite WAL 缓存 + P0/P1 优先级调度）
    # -----------------------------------------------------------------------

    def _get_translation_context(
        paper_id: str,
        lang: str,
    ) -> tuple[Path, MinerUDocument, TranslationStore, TranslationCoordinator]:
        """获取指定论文与目标语种的文档、SQLite 翻译缓存与调度器实例。"""
        cleaned_lang = (lang or "zh-CN").strip() or "zh-CN"
        with lock:
            paper = _get_paper_record(paper_id)
            mineru_dir = Path(paper["mineru_dir"])
            doc = _get_document(paper_id)
            t_store = state["translation_stores"].get(paper_id)
            if t_store is None:
                t_store = TranslationStore(mineru_dir / "translation" / "cache.sqlite3")
                state["translation_stores"][paper_id] = t_store
            t_store.ensure_initialized(doc, cleaned_lang)
            coord_key = (paper_id, cleaned_lang)
            coord = state["translation_coordinators"].get(coord_key)
            if coord is None:
                coord = TranslationCoordinator(t_store, doc, cleaned_lang)
                state["translation_coordinators"][coord_key] = coord
            return mineru_dir, doc, t_store, coord

    def _make_translation_img_builder(paper_id: str, mineru_dir: Path) -> Callable[[str], str | None]:
        """构造将 MinerU 相对裁图路径转为 `/api/papers/{paper_id}/crop?path=...` 的回调。"""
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
    ) -> tuple[TranslationLLM, str]:
        """构造当前请求使用的翻译模型回调（支持测试注入、BYOK 与 `.env` 回退）。"""
        if translation_llm is not None:
            return translation_llm, "custom"
        api_key, base_url, model = (
            user_llm if user_llm is not None else _resolve_vlm_config(Path(env_file))
        )
        client = stack.enter_context(
            OpenAI(api_key=api_key, base_url=base_url, timeout=120.0, max_retries=0)
        )
        return make_compat_translation_llm(client, model), model

    def _stream_translation_pages(
        paper_id: str,
        pages: list[int] | None,
        lang: str,
        *,
        priority: int,
        user_llm: tuple[str, str, str] | None,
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
                    llm_fn, model_name = _open_translation_llm(user_llm, req_stack)
                    for event in coord.run_pages_events(
                        target_pages,
                        llm_fn,
                        priority=priority,
                        model_name=model_name,
                        img_url_builder=img_builder,
                    ):
                        events_q.put(event)
                except Exception as exc:
                    events_q.put({"type": "error", "detail": f"{type(exc).__name__}: {exc}"})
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

    @app.get("/api/papers/{paper_id}/translation")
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

    @app.post("/api/papers/{paper_id}/translation/pages")
    def translate_paper_pages(
        paper_id: str,
        req: TranslatePagesRequest,
        request: Request,
    ) -> StreamingResponse:
        """以 P0 高优先级按需翻译指定页，返回 SSE 事件流。"""
        user_llm = _require_user_llm(request)
        return _stream_translation_pages(
            paper_id,
            req.pages,
            req.lang,
            priority=0,
            user_llm=user_llm,
        )

    @app.post("/api/papers/{paper_id}/translation/full")
    def translate_paper_full(
        paper_id: str,
        req: TranslateLangRequest,
        request: Request,
    ) -> StreamingResponse:
        """将全篇未完成页以 P1 优先级入队翻译，返回 SSE 事件流（支持期间 P0 插队）。"""
        user_llm = _require_user_llm(request)
        return _stream_translation_pages(
            paper_id,
            None,
            req.lang,
            priority=1,
            user_llm=user_llm,
        )

    @app.post("/api/papers/{paper_id}/translation/cancel")
    def cancel_paper_translation(
        paper_id: str,
        req: TranslateLangRequest,
    ) -> dict[str, Any]:
        """取消指定论文后台全篇翻译队列（已完成页保留在 SQLite）。"""
        cleaned_lang = (req.lang or "zh-CN").strip() or "zh-CN"
        _mineru_dir, _doc, _t_store, coord = _get_translation_context(paper_id, cleaned_lang)
        coord.cancel()
        return {"ok": True, "cancelled": True}

    @app.post("/api/papers/{paper_id}/translation/blocks/{block_id}/retry")
    def retry_translation_block(
        paper_id: str,
        block_id: str,
        req: TranslateLangRequest,
        request: Request,
    ) -> dict[str, Any]:
        """重新翻译单个结构化块并写回 SQLite 缓存。"""
        user_llm = _require_user_llm(request)
        cleaned_lang = (req.lang or "zh-CN").strip() or "zh-CN"
        mineru_dir, _doc, t_store, _coord = _get_translation_context(paper_id, cleaned_lang)
        img_builder = _make_translation_img_builder(paper_id, mineru_dir)
        meta = t_store.get_meta(cleaned_lang) or {}
        with ExitStack() as req_stack:
            llm_fn, _model = _open_translation_llm(user_llm, req_stack)
            try:
                updated, usage = retry_single_block(
                    t_store,
                    block_id,
                    cleaned_lang,
                    llm_fn,
                    glossary=meta.get("glossary") or {},
                )
            except KeyError as exc:
                raise HTTPException(status_code=404, detail=f"未找到块：{block_id}") from exc
        raw_img = updated.pop("img_path", "")
        updated["img_url"] = img_builder(raw_img) if raw_img else None
        return {"ok": True, "block": updated, "usage": usage}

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

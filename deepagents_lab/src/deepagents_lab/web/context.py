"""Web API 统一应用上下文（AppContext）：集中管理知识库、会话存储、并发锁与服务装配。"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
import threading
from typing import Any
from urllib.parse import quote

from fastapi import HTTPException, Request
from langchain_core.embeddings import Embeddings

from ..agent.graph import PlannerCaller, ReflectorCaller
from ..agent.ppt.evolution import ConsolidatorCaller, ExtractorCaller, ReconcilerCaller
from ..agent.ppt.graph import SlidePlannerCaller, SlideRefinerCaller
from ..agent.runner import PaperAgentService
from ..agent.store import AgentStore
from ..mineru import MinerUDocument
from ..rag_answer import AnswerCaller
from ..translation import TranslationCoordinator, TranslationLLM, TranslationStore
from ..zilliz_store import PaperKnowledgeBase
from .security import (
    assert_allowed_ingest_path,
    require_user_llm,
    require_user_mineru_token,
)


def enrich_sent_images(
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
                copy_item["url"] = (
                    f"/api/papers/{quote(paper_id, safe='')}/crop?path={quote(rel_path, safe='/')}"
                )
        enriched.append(copy_item)
    return enriched


@dataclass
class AppContext:
    """FastAPI 应用级共享上下文，取代闭包字典并支持依赖注入与离线单测隔离。"""

    env_file: Path
    ingest_output_dir: Path
    ppt_output_dir: Path
    strict_byok: bool
    expected_internal_token: str
    ingest_allowed_roots: list[Path]

    kb: PaperKnowledgeBase | None = None
    kb_error: str = ""
    store: AgentStore | None = None
    embeddings: Embeddings | None = None
    planner: PlannerCaller | None = None
    reflector: ReflectorCaller | None = None
    answerer: AnswerCaller | None = None

    # 可选测试注入回调
    parse_pdf: Callable[[str, Path, Path], Path] | None = None
    enrich_paper: Callable[[MinerUDocument, Path], dict[str, str]] | None = None
    translation_llm: TranslationLLM | None = None
    ppt_planner: SlidePlannerCaller | None = None
    ppt_refiner: SlideRefinerCaller | None = None
    ppt_extractor: ExtractorCaller | None = None
    ppt_reconciler: ReconcilerCaller | None = None
    ppt_consolidator: ConsolidatorCaller | None = None

    # 运行期缓存与互斥锁
    lock: threading.RLock = field(default_factory=threading.RLock)
    documents: dict[str, MinerUDocument] = field(default_factory=dict)
    views: dict[str, Any] = field(default_factory=dict)
    translation_stores: dict[str, TranslationStore] = field(default_factory=dict)
    translation_coordinators: dict[tuple[str, str], TranslationCoordinator] = field(default_factory=dict)

    def get_kb(self) -> PaperKnowledgeBase:
        """获取已就绪的 Zilliz 知识库实例；降级启动时返回带原因的 503。"""
        if self.kb is None:
            detail = "知识库尚未初始化。"
            if self.kb_error:
                detail = f"知识库不可用（Zilliz 连接失败）：{self.kb_error}"
            raise HTTPException(status_code=503, detail=detail)
        return self.kb

    def get_store(self) -> AgentStore:
        """获取已就绪的 SQLite 会话存储实例。"""
        if self.store is None:
            raise HTTPException(status_code=503, detail="会话存储尚未初始化。")
        return self.store

    def get_paper_record(self, paper_id: str) -> dict[str, Any]:
        """按论文 ID 从知识库元数据表读取论文记录，不存在时返回 404。

        参数：
            paper_id：目标论文唯一标识。
        """
        try:
            return self.get_kb().get_paper(paper_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=f"未找到论文：{paper_id}") from exc

    def get_document(self, paper_id: str) -> MinerUDocument:
        """按论文 ID 获取并缓存 `MinerUDocument` 实例。

        参数：
            paper_id：目标论文唯一标识。
        """
        paper = self.get_paper_record(paper_id)
        doc = self.documents.get(paper_id)
        if doc is None:
            doc = MinerUDocument(Path(paper["mineru_dir"]))
            self.documents[paper_id] = doc
        return doc

    def get_service(
        self,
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
        paper = self.get_paper_record(paper_id)
        mineru_dir = Path(paper["mineru_dir"])
        doc = self.get_document(paper_id)
        view = self.views.get(paper_id)
        if view is None:
            view = self.get_kb().open_paper_view(
                paper_id,
                self.embeddings,
                document=doc,
            )
            self.views[paper_id] = view
        service = PaperAgentService(
            doc,
            view,
            self.get_store(),
            planner=planner_override if planner_override is not None else self.planner,
            reflector=reflector_override if reflector_override is not None else self.reflector,
            answerer=answerer_override if answerer_override is not None else self.answerer,
            paper_id=paper_id,
        )
        return service, mineru_dir

    def require_user_llm(self, request: Request) -> tuple[str, str, str] | None:
        """提取用户 LLM 配置；严格 BYOK 模式下缺失直接返回 401。

        参数：
            request：FastAPI 当前请求对象。
        """
        return require_user_llm(request, strict_byok=self.strict_byok)

    def require_user_mineru_token(self, request: Request) -> str | None:
        """提取用户 MinerU Token；严格 BYOK 模式下缺失直接返回 401。

        参数：
            request：FastAPI 当前请求对象。
        """
        return require_user_mineru_token(request, strict_byok=self.strict_byok)

    def assert_allowed_ingest_path(self, target: Path, field_name: str) -> Path:
        """校验入库路径必须落在允许的根目录白名单内。

        参数：
            target：待校验的本地文件或目录路径。
            field_name：接口字段名（`mineru_dir` 或 `pdf_path`）。
        """
        return assert_allowed_ingest_path(target, field_name, self.ingest_allowed_roots)

    def close_translation_resources(self) -> None:
        """释放已打开的论文翻译调度器与 SQLite 缓存连接。"""
        for coord in self.translation_coordinators.values():
            coord.close()
        for t_store in self.translation_stores.values():
            t_store.close()

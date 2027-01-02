"""Web API 统一应用上下文（AppContext）：集中管理知识库、会话存储、并发锁与服务装配。"""

from __future__ import annotations

import base64
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
import re
import shutil
import threading
from typing import Any
from urllib.parse import quote
import uuid

from fastapi import HTTPException, Request
from langchain_core.embeddings import Embeddings

from ..agent.graph import PlannerCaller, ReflectorCaller
from ..agent.ppt.evolution import ConsolidatorCaller, ExtractorCaller, ReconcilerCaller
from ..agent.ppt.graph import SlidePlannerCaller, SlideRefinerCaller
from ..agent.runner import PaperAgentService
from ..agent.store import AgentStore
from ..mineru import MinerUDocument
from ..note_organizer import NoteOrganizerLLM
from ..object_enrich import detect_image_mime
from ..rag_answer import AnswerCaller
from ..translation import TranslationCoordinator, TranslationLLM, TranslationStore
from ..zilliz_store import PaperKnowledgeBase
from .security import (
    assert_allowed_ingest_path,
    require_user_llm,
    require_user_mineru_token,
)


MAX_USER_IMAGES = 3
MAX_ASK_REGIONS = 4
MAX_REGION_FOCUS_CROPS = 3
MAX_USER_IMAGE_BYTES = 2 * 1024 * 1024
MAX_USER_IMAGE_DATA_URL_LEN = 2_900_000
DEFAULT_VISUAL_QUESTION = "请结合图片内容进行详细解析。"
DEFAULT_REGION_QUESTION = "请结合选中的内容进行详细解析。"
_USER_IMAGE_DATA_URL_RE = re.compile(
    r"^data:image/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$",
    re.IGNORECASE,
)
_SAFE_THREAD_ID_RE = re.compile(r"^[A-Za-z0-9_-]+$")


def _validate_thread_id_segment(thread_id: str) -> str:
    """校验会话 ID 仅含安全字符 `[A-Za-z0-9_-]+`，防止目录路径穿越。"""
    cleaned = str(thread_id or "").strip()
    if not cleaned or not _SAFE_THREAD_ID_RE.fullmatch(cleaned):
        raise ValueError(f"非法的 thread_id 目录段：{thread_id!r}")
    return cleaned


def _matches_image_magic(raw: bytes, subtype: str) -> bool:
    """校验解码后的图片字节头魔数是否与声明的 MIME 子类型一致，防止伪造扩展名。"""
    try:
        return detect_image_mime(raw) == f"image/{subtype}"
    except ValueError:
        return False


def _sanitize_image_name(raw_name: str, index: int, ext: str) -> str:
    """清理用户图片文件名，避免路径字符或超长名称污染元数据。"""
    cleaned = Path(str(raw_name or "").replace("\\", "/")).name.strip()
    cleaned = re.sub(r"[\x00-\x1f\x7f]", "", cleaned)
    if not cleaned:
        return f"paste-{index}.{ext}"
    return cleaned[:120]


def _validate_and_decode_single_image(
    item: Any,
    *,
    label: str,
    fallback_index: int,
) -> dict[str, Any]:
    """校验并解码单张 Base64 Data URL 图片（MIME 白名单、头魔数、体积上限 2MB）。

    参数：
        item：字典或 `UserImagePayload` 对象。
        label：报错提示中的中文标签（如 `"第 1 张图片"` 或 `"选区局部裁图（focus）"`）。
        fallback_index：无文件名时用于生成兜底文件名的序号。
    """
    if isinstance(item, dict):
        data_url = str(item.get("data_url") or "")
        raw_name = str(item.get("name") or "")
    else:
        data_url = str(getattr(item, "data_url", "") or "")
        raw_name = str(getattr(item, "name", "") or "")

    if not data_url or len(data_url) > MAX_USER_IMAGE_DATA_URL_LEN:
        raise HTTPException(
            status_code=400,
            detail=f"{label}体积超出限制（单张最大 2MB）。",
        )
    match = _USER_IMAGE_DATA_URL_RE.match(data_url.strip())
    if match is None:
        raise HTTPException(
            status_code=400,
            detail=f"{label}格式不支持，仅允许 PNG、JPEG 或 WebP。",
        )
    subtype = match.group(1).lower()
    b64_body = re.sub(r"\s+", "", match.group(2))
    try:
        raw = base64.b64decode(b64_body, validate=True)
    except Exception as exc:
        raise HTTPException(
            status_code=400,
            detail=f"{label} Base64 数据损坏。",
        ) from exc

    if not (1 <= len(raw) <= MAX_USER_IMAGE_BYTES):
        raise HTTPException(
            status_code=400,
            detail=f"{label}体积超出限制（单张最大 2MB）。",
        )
    if not _matches_image_magic(raw, subtype):
        raise HTTPException(
            status_code=400,
            detail=f"{label}文件内容与声明格式（{subtype}）不匹配。",
        )

    ext = "jpg" if subtype == "jpeg" else subtype
    return {
        "raw": raw,
        "ext": ext,
        "name": _sanitize_image_name(raw_name, fallback_index, ext),
    }


def validate_and_decode_user_images(images: list[Any] | None) -> list[dict[str, Any]]:
    """在写盘前完成用户附图的无状态校验与 Base64 解码（可在全局锁外执行）。

    参数：
        images：请求体传入的 `UserImagePayload` 或等价字典列表。

    返回：
        含 `raw`、`ext`、`name` 的解码结果列表；任一项不合法时抛出 `HTTPException(400)`。
    """
    items = list(images or [])
    if not items:
        return []
    if len(items) > MAX_USER_IMAGES:
        raise HTTPException(
            status_code=400,
            detail=f"单条消息最多支持上传 {MAX_USER_IMAGES} 张图片。",
        )
    return [
        _validate_and_decode_single_image(item, label=f"第 {idx} 张图片", fallback_index=idx)
        for idx, item in enumerate(items, start=1)
    ]


def validate_and_decode_region_crops(region_crops: Any | None) -> dict[str, dict[str, Any]]:
    """校验并解码独立契约 `region_crops` 中的 `focus` 与可选 `context` 裁图。

    与 `user_images` 彼此正交，不占用用户贴图配额；复用单图魔数与 2MB 上限校验。

    参数：
        region_crops：Pydantic `RegionCropsPayload` 或等价字典。
    """
    if region_crops is None:
        return {}
    decoded: dict[str, dict[str, Any]] = {}
    slot_specs = (
        ("focus", "选区局部裁图（focus）", 1),
        ("context", "选区整图上下文（context）", 2),
    )
    for key, label, idx in slot_specs:
        raw_slot = (
            region_crops.get(key)
            if isinstance(region_crops, dict)
            else getattr(region_crops, key, None)
        )
        if raw_slot is None:
            continue
        decoded[key] = _validate_and_decode_single_image(
            raw_slot,
            label=label,
            fallback_index=idx,
        )
    return decoded


def validate_and_decode_multi_region_crops(
    regions: list[Any] | None,
) -> list[dict[str, Any]]:
    """校验多选区数组配额（选区 <= 4、非空 `crop_focus` <= 3）并解码各选区局部裁图。

    参数：
        regions：`RegionAttachmentPayload` 或等价字典列表。

    返回：
        解码后的裁图列表，元素含 `region_index`（1-based）、`raw`、`ext`、`name`。
    """
    items = list(regions or [])
    if not items:
        return []
    if len(items) > MAX_ASK_REGIONS:
        raise HTTPException(
            status_code=400,
            detail=f"单次提问最多同时附加 {MAX_ASK_REGIONS} 个选区。",
        )
    decoded_items: list[dict[str, Any]] = []
    for idx, region_item in enumerate(items, start=1):
        raw_crop = (
            region_item.get("crop_focus")
            if isinstance(region_item, dict)
            else getattr(region_item, "crop_focus", None)
        )
        if raw_crop is None:
            continue
        if len(decoded_items) >= MAX_REGION_FOCUS_CROPS:
            raise HTTPException(
                status_code=400,
                detail=f"单次提问最多附加 {MAX_REGION_FOCUS_CROPS} 张选区局部裁图。",
            )
        decoded = _validate_and_decode_single_image(
            raw_crop,
            label=f"第 {idx} 个选区局部裁图",
            fallback_index=idx,
        )
        decoded_items.append({"region_index": idx, **decoded})
    return decoded_items


def save_multi_region_crops(
    decoded_items: list[dict[str, Any]],
    *,
    mineru_dir: Path,
    thread_id: str,
) -> list[dict[str, Any]]:
    """将多选区局部裁图按会话隔离落盘，文件名包含 1-based `region_index`。

    参数：
        decoded_items：`validate_and_decode_multi_region_crops` 返回的解码列表。
        mineru_dir：当前论文 MinerU 结果根目录。
        thread_id：归属会话 ID（仅允许 `[A-Za-z0-9_-]+`）。
    """
    if not decoded_items:
        return []
    safe_tid = _validate_thread_id_segment(thread_id)
    uploads_root = (mineru_dir.resolve() / "images" / "user_uploads").resolve()
    upload_dir = (uploads_root / safe_tid).resolve()
    if upload_dir == uploads_root or not upload_dir.is_relative_to(uploads_root):
        raise ValueError(f"非法的用户图片目录：{upload_dir}")
    upload_dir.mkdir(parents=True, exist_ok=True)
    saved: list[dict[str, Any]] = []
    for item in decoded_items:
        region_index = int(item.get("region_index") or 1)
        ext = item["ext"]
        filename = f"region_r{region_index}_focus_{uuid.uuid4().hex[:12]}.{ext}"
        abs_path = (upload_dir / filename).resolve()
        abs_path.write_bytes(item["raw"])
        rel_path = f"images/user_uploads/{safe_tid}/{filename}"
        saved.append(
            {
                "region_index": region_index,
                "path": rel_path,
                "abs_path": str(abs_path),
                "name": item["name"],
            }
        )
    return saved


def save_user_images(
    decoded_images: list[dict[str, Any]],
    *,
    mineru_dir: Path,
    thread_id: str,
) -> list[dict[str, Any]]:
    """将已校验的用户截图按会话隔离落盘到 `mineru_dir/images/user_uploads/{thread_id}/`。

    参数：
        decoded_images：`validate_and_decode_user_images` 返回的解码结果。
        mineru_dir：当前论文的 MinerU 结果根目录。
        thread_id：归属会话 ID（仅允许 `[A-Za-z0-9_-]+`）。
    """
    if not decoded_images:
        return []
    safe_tid = _validate_thread_id_segment(thread_id)
    uploads_root = (mineru_dir.resolve() / "images" / "user_uploads").resolve()
    upload_dir = (uploads_root / safe_tid).resolve()
    if upload_dir == uploads_root or not upload_dir.is_relative_to(uploads_root):
        raise ValueError(f"非法的用户图片目录：{upload_dir}")
    upload_dir.mkdir(parents=True, exist_ok=True)
    saved: list[dict[str, Any]] = []
    for item in decoded_images:
        ext = item["ext"]
        filename = f"{uuid.uuid4().hex}.{ext}"
        abs_path = (upload_dir / filename).resolve()
        abs_path.write_bytes(item["raw"])
        rel_path = f"images/user_uploads/{safe_tid}/{filename}"
        saved.append(
            {
                "path": rel_path,
                "abs_path": str(abs_path),
                "name": item["name"],
            }
        )
    return saved


def delete_thread_user_images(*, mineru_dir: Path, thread_id: str) -> bool:
    """安全级联删除指定会话对应的 `mineru_dir/images/user_uploads/{thread_id}/` 目录。

    目录不存在或 thread_id 不合法时幂等返回 False，绝不影响同论文其他会话目录。

    参数：
        mineru_dir：对应论文的 MinerU 结果根目录。
        thread_id：待清理的会话 ID。
    """
    try:
        safe_tid = _validate_thread_id_segment(thread_id)
    except ValueError:
        return False
    uploads_root = (mineru_dir.resolve() / "images" / "user_uploads").resolve()
    target_dir = (uploads_root / safe_tid).resolve()
    if target_dir == uploads_root or not target_dir.is_relative_to(uploads_root):
        return False
    if not target_dir.is_dir():
        return False
    shutil.rmtree(target_dir, ignore_errors=True)
    return True


def enrich_user_images(
    user_images: list[dict[str, Any]],
    *,
    paper_id: str,
    mineru_dir: Path,
) -> list[dict[str, Any]]:
    """为用户附图元数据补充可直接预览的 `/api/papers/{paper_id}/crop?path=...` URL。

    参数：
        user_images：消息或运行结果中的用户附图元数据列表。
        paper_id：所属论文标识。
        mineru_dir：该论文对应的 MinerU 结果根目录。
    """
    if not user_images:
        return []
    resolved_root = mineru_dir.resolve()
    images_root = (resolved_root / "images").resolve()
    enriched: list[dict[str, Any]] = []
    for item in user_images:
        if not isinstance(item, dict):
            continue
        copy_item: dict[str, Any] = {
            "path": item.get("path", ""),
            "name": item.get("name", ""),
        }
        raw_path = copy_item["path"]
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


def save_region_crops(
    decoded_crops: dict[str, dict[str, Any]],
    *,
    mineru_dir: Path,
    thread_id: str,
) -> dict[str, dict[str, Any]]:
    """将选区裁图按会话隔离落盘到 `mineru_dir/images/user_uploads/{thread_id}/`，便于级联清理。"""
    if not decoded_crops:
        return {}
    safe_tid = _validate_thread_id_segment(thread_id)
    uploads_root = (mineru_dir.resolve() / "images" / "user_uploads").resolve()
    upload_dir = (uploads_root / safe_tid).resolve()
    if upload_dir == uploads_root or not upload_dir.is_relative_to(uploads_root):
        raise ValueError(f"非法的用户图片目录：{upload_dir}")
    upload_dir.mkdir(parents=True, exist_ok=True)
    saved: dict[str, dict[str, Any]] = {}
    for key in ("focus", "context"):
        item = decoded_crops.get(key)
        if not item:
            continue
        ext = item["ext"]
        filename = f"region_{key}_{uuid.uuid4().hex[:12]}.{ext}"
        abs_path = (upload_dir / filename).resolve()
        abs_path.write_bytes(item["raw"])
        rel_path = f"images/user_uploads/{safe_tid}/{filename}"
        saved[key] = {
            "path": rel_path,
            "abs_path": str(abs_path),
            "name": item["name"],
        }
    return saved


def _enrich_single_crop_item(
    item: dict[str, Any],
    *,
    paper_id: str,
    resolved_root: Path,
    images_root: Path,
) -> dict[str, Any]:
    """为单个裁图条目补充可直接预览的鉴权 crop URL（并保留可选 `region_index`）。"""
    copy_item: dict[str, Any] = {
        "path": item.get("path", ""),
        "name": item.get("name", ""),
    }
    raw_idx = item.get("region_index")
    if isinstance(raw_idx, int) and not isinstance(raw_idx, bool) and raw_idx >= 1:
        copy_item["region_index"] = raw_idx
    raw_path = copy_item["path"]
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
    return copy_item


def enrich_region_crops(
    region_crops: dict[str, Any] | None,
    *,
    paper_id: str,
    mineru_dir: Path,
) -> dict[str, Any]:
    """为 `region_crops` 中的 `focus`/`context` 与多选区 `items[]` 补充可预览 URL。"""
    if not isinstance(region_crops, dict) or not region_crops:
        return {}
    resolved_root = mineru_dir.resolve()
    images_root = (resolved_root / "images").resolve()
    enriched: dict[str, Any] = {}
    for key in ("focus", "context"):
        item = region_crops.get(key)
        if not isinstance(item, dict):
            continue
        enriched[key] = _enrich_single_crop_item(
            item,
            paper_id=paper_id,
            resolved_root=resolved_root,
            images_root=images_root,
        )
    raw_items = region_crops.get("items")
    if isinstance(raw_items, list) and raw_items:
        enriched_items = [
            _enrich_single_crop_item(
                item,
                paper_id=paper_id,
                resolved_root=resolved_root,
                images_root=images_root,
            )
            for item in raw_items
            if isinstance(item, dict)
        ]
        if enriched_items:
            enriched["items"] = enriched_items
    return enriched


def enrich_message_user_images(
    messages: list[dict[str, Any]],
    *,
    paper_id: str,
    mineru_dir: Path,
) -> list[dict[str, Any]]:
    """为历史消息列表中所有携带 `user_images` 或 `region_crops` 的用户消息补充鉴权预览 URL。"""
    if not messages:
        return []
    out: list[dict[str, Any]] = []
    for msg in messages:
        if not isinstance(msg, dict):
            out.append(msg)
            continue
        has_user_imgs = bool(msg.get("user_images"))
        has_crops = isinstance(msg.get("region_crops"), dict) and bool(msg.get("region_crops"))
        if not has_user_imgs and not has_crops:
            out.append(msg)
            continue
        copy_msg = dict(msg)
        if has_user_imgs:
            copy_msg["user_images"] = enrich_user_images(
                msg["user_images"],
                paper_id=paper_id,
                mineru_dir=mineru_dir,
            )
        if has_crops:
            copy_msg["region_crops"] = enrich_region_crops(
                msg["region_crops"],
                paper_id=paper_id,
                mineru_dir=mineru_dir,
            )
        out.append(copy_msg)
    return out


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
    note_organizer_llm: NoteOrganizerLLM | None = None
    ppt_planner: SlidePlannerCaller | None = None
    ppt_refiner: SlideRefinerCaller | None = None
    ppt_extractor: ExtractorCaller | None = None
    ppt_reconciler: ReconcilerCaller | None = None
    ppt_consolidator: ConsolidatorCaller | None = None

    # 运行期缓存与互斥锁（ctx.lock 仅保护共享内存字典/懒初始化，会话慢 I/O 走 thread_locks）
    lock: threading.RLock = field(default_factory=threading.RLock)
    thread_locks: dict[str, threading.RLock] = field(default_factory=dict)
    documents: dict[str, MinerUDocument] = field(default_factory=dict)
    views: dict[str, Any] = field(default_factory=dict)
    active_paper_jobs: dict[str, str] = field(default_factory=dict)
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

    def get_thread_lock(self, thread_id: str) -> threading.RLock:
        """获取或创建指定会话的细粒度互斥锁（仅短持全局锁查表）。

        参数：
            thread_id：目标会话标识。
        """
        key = str(thread_id or "").strip()
        with self.lock:
            thread_lock = self.thread_locks.get(key)
            if thread_lock is None:
                thread_lock = threading.RLock()
                self.thread_locks[key] = thread_lock
            return thread_lock

    def release_thread_lock(self, thread_id: str) -> None:
        """在删除会话或标签时移除对应的细粒度锁引用，防止锁表长期增长。

        参数：
            thread_id：已删除的会话标识。
        """
        key = str(thread_id or "").strip()
        if not key:
            return
        with self.lock:
            self.thread_locks.pop(key, None)

    def close_translation_resources(self) -> None:
        """释放已打开的论文翻译调度器与 SQLite 缓存连接。"""
        for coord in self.translation_coordinators.values():
            coord.close()
        for t_store in self.translation_stores.values():
            t_store.close()

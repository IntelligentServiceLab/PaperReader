"""RAG 问答与 Agent 工具链的强类型数据模型。

约定：模块之间传递的语义结构一律使用本文件的 dataclass；只有三类边界允许出现裸字典：
1) LangGraph 状态中需要落盘的部分（`epoch_state`、`citation_targets`、`tool_traces` 的 JSON 投影）；
2) SQLite 行记录与 HTTP 响应体；
3) 发给模型的 OpenAI 兼容消息载荷。
每个结构都带 `schema_version`，`from_dict()` 在版本不匹配时直接失败，避免旧结构被静默读入。
"""

from dataclasses import dataclass, field, replace
from typing import Any, Literal

# 全量上下文结构的版本号；字段增删或语义变更时必须递增。
SCHEMA_VERSION = 1

# 证据项允许的类型；text 为正文，其余为 MinerU 图表公式对象。
ContextKind = Literal["text", "figure", "table", "formula"]
_VALID_KINDS: tuple[str, ...] = ("text", "figure", "table", "formula")
_VISUAL_KINDS: tuple[str, ...] = ("figure", "table", "formula")


def _validate_page_list(pdf_pages: list[int], owner: str) -> list[int]:
    """校验 1-based 页码列表并返回去重前的原顺序列表。

    参数：
        pdf_pages：待校验的页码列表，元素须为大于等于 1 的整数。
        owner：用于错误信息定位的调用方名称。
    """
    for page in pdf_pages:
        if isinstance(page, bool) or not isinstance(page, int) or page < 1:
            raise ValueError(f"{owner} 的 pdf_pages 必须全部是 >= 1 的整数：{pdf_pages!r}")
    return pdf_pages


@dataclass
class SourceRef:
    """单条原始来源定位，对应 MinerU 的一个内容块。"""

    pdf_page: int
    source_block_id: str
    bbox: list[float] | None = None
    role: str = "text"

    def __post_init__(self) -> None:
        """初始化后校验页码与来源块 ID。"""
        if isinstance(self.pdf_page, bool) or not isinstance(self.pdf_page, int) or self.pdf_page < 1:
            raise ValueError(f"SourceRef 的 pdf_page 必须是 >= 1 的整数：{self.pdf_page!r}")
        if not isinstance(self.source_block_id, str) or not self.source_block_id.strip():
            raise ValueError("SourceRef 的 source_block_id 必须为非空字符串。")

    def to_dict(self) -> dict[str, Any]:
        """序列化为原始 MinerU 来源字典。"""
        return {
            "pdf_page": self.pdf_page,
            "source_block_id": self.source_block_id,
            "bbox": list(self.bbox) if self.bbox is not None else None,
            "role": self.role,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "SourceRef":
        """从来源字典反序列化。

        参数：
            data：包含 `pdf_page`、`source_block_id`，可选 `bbox` 与 `role` 的字典。
        """
        raw_bbox = data.get("bbox")
        return cls(
            pdf_page=int(data["pdf_page"]),
            source_block_id=str(data["source_block_id"]),
            bbox=list(raw_bbox) if raw_bbox is not None else None,
            role=str(data.get("role") or "text"),
        )


@dataclass
class ImageRef:
    """官方裁图引用；`kind` 记录裁图来源（如 `mineru_crop`）。"""

    path: str
    kind: str = "mineru_crop"

    def to_dict(self) -> dict[str, Any]:
        """序列化为 `{"path", "kind"}` 字典，兼容既有落盘结构。"""
        return {"path": self.path, "kind": self.kind}

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "ImageRef":
        """从裁图字典反序列化。

        参数：
            data：至少包含 `path`，可选 `kind` 的字典。
        """
        return cls(path=str(data["path"]), kind=str(data.get("kind") or "mineru_crop"))


@dataclass
class ContextItem:
    """单条上下文条目：正文证据、图表公式证据、父块关联对象或已查看对象共用同一模型。

    `citation_id` 仅在获得引用编号时非空：直接证据为 `E*`，父块关联对象为 `R*`，
    父块下尚未编号的关联对象为 None。
    """

    kind: str
    citation_id: str | None = None
    child_id: str | None = None
    object_id: str | None = None
    parent_id: str | None = None
    # 定位信息：对象取自 MinerU 原始记录，正文取自子块元数据。
    pdf_pages: list[int] = field(default_factory=list)
    pdf_page: int | None = None
    bbox: list[float] | None = None
    sources: list[SourceRef] = field(default_factory=list)
    source_block_id: str | None = None
    section: str | None = None
    paper_id: str | None = None
    # 内容：正文用 text，公式用 latex，表格用 html。
    text: str | None = None
    latex: str | None = None
    html: str | None = None
    caption_text: str = ""
    caption_status: str = ""
    footnotes: list[str] = field(default_factory=list)
    # 检索元信息，仅直接证据携带。
    rrf_score: float | None = None
    ranks: dict[str, int] = field(default_factory=dict)
    # 视觉信息：evidence 上的 image 表示本轮实际附带的裁图；image_path 为批准查看的缓存路径。
    image: ImageRef | None = None
    image_path: str | None = None
    reused: bool = False

    def __post_init__(self) -> None:
        """初始化后校验类型、引用编号、页码与来源结构。"""
        if self.kind not in _VALID_KINDS:
            raise ValueError(f"暂不支持的证据类型：{self.kind!r}，仅支持 {_VALID_KINDS}。")
        if self.citation_id is not None and not self.citation_id.strip():
            raise ValueError("citation_id 为空字符串时应显式传 None。")
        _validate_page_list(self.pdf_pages, "ContextItem")
        if self.pdf_page is not None:
            _validate_page_list([self.pdf_page], "ContextItem")
        for source in self.sources:
            if not isinstance(source, SourceRef):
                raise TypeError("ContextItem.sources 只接受 SourceRef 实例。")

    @property
    def is_visual(self) -> bool:
        """是否为图、表或公式对象。"""
        return self.kind in _VISUAL_KINDS

    @property
    def uid(self) -> str:
        """返回跨轮去重使用的稳定身份键，避免各调用方重复实现 `object_id or child_id` 逻辑。"""
        if self.object_id:
            return f"obj:{self.object_id}"
        if self.child_id:
            return f"child:{self.child_id}"
        if self.source_block_id:
            return f"blk:{self.kind}:{self.source_block_id}"
        return f"blk:{self.kind}:{self.section or ''}"

    @property
    def pages(self) -> list[int]:
        """返回可用于展示与回指的页码列表，缺 `pdf_pages` 时回退单页字段。"""
        if self.pdf_pages:
            return list(self.pdf_pages)
        return [self.pdf_page] if self.pdf_page else []

    def to_dict(self) -> dict[str, Any]:
        """序列化为原始字典；省略值为 None 的字段，保持与旧结构等价的语义。"""
        payload: dict[str, Any] = {"kind": self.kind}
        for name, value in (
            ("citation_id", self.citation_id),
            ("child_id", self.child_id),
            ("object_id", self.object_id),
            ("parent_id", self.parent_id),
            ("pdf_page", self.pdf_page),
            ("bbox", list(self.bbox) if self.bbox is not None else None),
            ("source_block_id", self.source_block_id),
            ("section", self.section),
            ("paper_id", self.paper_id),
            ("text", self.text),
            ("latex", self.latex),
            ("html", self.html),
            ("image_path", self.image_path),
            ("rrf_score", self.rrf_score),
        ):
            if value is not None:
                payload[name] = value
        payload["pdf_pages"] = list(self.pdf_pages)
        if self.sources:
            payload["sources"] = [source.to_dict() for source in self.sources]
        if self.caption_text:
            payload["caption_text"] = self.caption_text
        if self.caption_status:
            payload["caption_status"] = self.caption_status
        if self.footnotes:
            payload["footnotes"] = list(self.footnotes)
        if self.ranks:
            payload["ranks"] = dict(self.ranks)
        if self.image is not None:
            payload["image"] = self.image.to_dict()
        if self.reused:
            payload["reused"] = True
        return payload

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "ContextItem":
        """从历史字典反序列化，兼容旧结构中的 `image` 与顶层定位字段。

        参数：
            data：至少包含 `kind`；可含 `citation_id`、`object_id`、`child_id`、`pdf_pages`、
                `sources`、`latex`、`html`、`caption_text`、`image`、`image_path` 等字段。
        """
        raw_image = data.get("image")
        image = ImageRef.from_dict(raw_image) if isinstance(raw_image, dict) and raw_image.get("path") else None
        raw_sources = data.get("sources") or []
        return cls(
            kind=str(data.get("kind") or "text"),
            citation_id=data.get("citation_id"),
            child_id=data.get("child_id"),
            object_id=data.get("object_id"),
            parent_id=data.get("parent_id"),
            pdf_pages=list(data.get("pdf_pages") or []),
            pdf_page=data.get("pdf_page"),
            bbox=list(data["bbox"]) if data.get("bbox") else None,
            sources=[SourceRef.from_dict(item) for item in raw_sources],
            source_block_id=data.get("source_block_id"),
            section=data.get("section"),
            paper_id=data.get("paper_id"),
            text=data.get("text"),
            latex=data.get("latex"),
            html=data.get("html"),
            caption_text=str(data.get("caption_text") or ""),
            caption_status=str(data.get("caption_status") or ""),
            footnotes=list(data.get("footnotes") or []),
            rrf_score=float(data["rrf_score"]) if data.get("rrf_score") is not None else None,
            ranks=dict(data.get("ranks") or {}),
            image=image,
            image_path=data.get("image_path"),
            reused=bool(data.get("reused", False)),
        )


@dataclass
class ParentContext:
    """展开的正文父块及其挂载的图表公式关联对象。"""

    parent_id: str
    text: str = ""
    section: str = ""
    pdf_pages: list[int] = field(default_factory=list)
    source_block_ids: list[str] = field(default_factory=list)
    object_child_ids: list[str] = field(default_factory=list)
    related_objects: list[ContextItem] = field(default_factory=list)

    def __post_init__(self) -> None:
        """初始化后校验父块 ID、页码与关联对象类型。"""
        if not isinstance(self.parent_id, str) or not self.parent_id.strip():
            raise ValueError("ParentContext 的 parent_id 必须为非空字符串。")
        _validate_page_list(self.pdf_pages, "ParentContext")
        for obj in self.related_objects:
            if not isinstance(obj, ContextItem):
                raise TypeError("ParentContext.related_objects 只接受 ContextItem 实例。")

    def to_dict(self) -> dict[str, Any]:
        """序列化为父块上下文字典。"""
        return {
            "parent_id": self.parent_id,
            "text": self.text,
            "section": self.section,
            "pdf_pages": list(self.pdf_pages),
            "source_block_ids": list(self.source_block_ids),
            "object_child_ids": list(self.object_child_ids),
            "related_objects": [obj.to_dict() for obj in self.related_objects],
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "ParentContext":
        """从父块字典反序列化。

        参数：
            data：包含 `parent_id`，可含 `text`、`section`、`pdf_pages`、
                `source_block_ids`、`object_child_ids` 与 `related_objects` 的字典。
        """
        return cls(
            parent_id=str(data["parent_id"]),
            text=str(data.get("text") or ""),
            section=str(data.get("section") or ""),
            pdf_pages=list(data.get("pdf_pages") or []),
            source_block_ids=list(data.get("source_block_ids") or []),
            object_child_ids=list(data.get("object_child_ids") or []),
            related_objects=[ContextItem.from_dict(item) for item in data.get("related_objects") or []],
        )


@dataclass
class AnswerContext:
    """一次检索产出的完整证据包：直接证据 + 展开父块，是问答链路的唯一输入结构。"""

    evidence: list[ContextItem] = field(default_factory=list)
    parent_contexts: list[ParentContext] = field(default_factory=list)
    schema_version: int = SCHEMA_VERSION

    def __post_init__(self) -> None:
        """初始化后校验版本号与元素类型。"""
        if self.schema_version != SCHEMA_VERSION:
            raise ValueError(
                f"AnswerContext 版本不匹配：期望 {SCHEMA_VERSION}，实际 {self.schema_version}。"
            )
        for item in self.evidence:
            if not isinstance(item, ContextItem):
                raise TypeError("AnswerContext.evidence 只接受 ContextItem 实例。")
        for parent in self.parent_contexts:
            if not isinstance(parent, ParentContext):
                raise TypeError("AnswerContext.parent_contexts 只接受 ParentContext 实例。")

    @property
    def is_empty(self) -> bool:
        """是否既没有直接证据也没有展开父块。"""
        return not self.evidence and not self.parent_contexts

    def merge_parent(self, parent: ParentContext) -> None:
        """按 parent_id 合并一个父块；已存在时补充正文与新的关联对象。

        参数：
            parent：待并入的父块上下文。
        """
        for existing in self.parent_contexts:
            if existing.parent_id != parent.parent_id:
                continue
            if not existing.text and parent.text:
                existing.text = parent.text
            if not existing.pdf_pages and parent.pdf_pages:
                existing.pdf_pages = list(parent.pdf_pages)
            base = existing
            break
        else:
            self.parent_contexts.append(parent)
            return
        seen = {obj.uid for obj in base.related_objects}
        for obj in parent.related_objects:
            if obj.uid in seen:
                continue
            seen.add(obj.uid)
            base.related_objects.append(obj)

    def to_dict(self) -> dict[str, Any]:
        """序列化为历史兼容的 `{"evidence", "parent_contexts", "schema_version"}` 字典。"""
        return {
            "schema_version": self.schema_version,
            "evidence": [item.to_dict() for item in self.evidence],
            "parent_contexts": [parent.to_dict() for parent in self.parent_contexts],
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "AnswerContext":
        """从历史字典反序列化，缺 `schema_version` 时按当前版本尝试解析。

        参数：
            data：包含 `evidence` 与 `parent_contexts` 的字典。
        """
        return cls(
            evidence=[ContextItem.from_dict(item) for item in data.get("evidence") or []],
            parent_contexts=[ParentContext.from_dict(item) for item in data.get("parent_contexts") or []],
            schema_version=int(data.get("schema_version", SCHEMA_VERSION)),
        )

    @classmethod
    def empty(cls) -> "AnswerContext":
        """构造空证据包，供无检索结果的分支使用。"""
        return cls()


@dataclass
class AvailableObject:
    """可供按需查看裁图的对象摘要，检索阶段不加载图片路径。"""

    object_id: str
    kind: str
    pdf_pages: list[int] = field(default_factory=list)
    source_block_id: str | None = None
    caption_text: str = ""
    source: str = "evidence"
    already_inspected: bool = False

    def __post_init__(self) -> None:
        """初始化后校验对象 ID、类型与页码。"""
        if not self.object_id.strip():
            raise ValueError("AvailableObject 的 object_id 必须为非空字符串。")
        if self.kind not in _VISUAL_KINDS:
            raise ValueError(f"AvailableObject 的 kind 必须是 {_VISUAL_KINDS} 之一：{self.kind!r}")
        _validate_page_list(self.pdf_pages, "AvailableObject")

    def to_dict(self) -> dict[str, Any]:
        """序列化为工具返回字典。"""
        return {
            "object_id": self.object_id,
            "kind": self.kind,
            "pdf_pages": list(self.pdf_pages),
            "source_block_id": self.source_block_id,
            "caption_text": self.caption_text,
            "source": self.source,
            "already_inspected": self.already_inspected,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "AvailableObject":
        """从对象摘要字典反序列化。

        参数：
            data：包含 `object_id`、`kind`，可选 `pdf_pages`、`source_block_id`、
                `caption_text`、`source`、`already_inspected` 的字典。
        """
        return cls(
            object_id=str(data["object_id"]),
            kind=str(data["kind"]),
            pdf_pages=list(data.get("pdf_pages") or []),
            source_block_id=data.get("source_block_id"),
            caption_text=str(data.get("caption_text") or ""),
            source=str(data.get("source") or "evidence"),
            already_inspected=bool(data.get("already_inspected", False)),
        )


@dataclass
class SentImage:
    """实际发送给多模态模型的一张官方裁图，供审计与前端展示。"""

    citation_id: str
    kind: str
    pdf_pages: list[int] = field(default_factory=list)
    path: str = ""
    object_id: str | None = None
    label: str = ""

    def to_dict(self, *, include_label: bool = True) -> dict[str, Any]:
        """序列化为审计字典。

        参数：
            include_label：是否保留为模型生成的分隔标签，落盘审计时通常设为 False。
        """
        payload: dict[str, Any] = {
            "citation_id": self.citation_id,
            "object_id": self.object_id,
            "kind": self.kind,
            "pdf_pages": list(self.pdf_pages),
            "path": self.path,
        }
        if include_label:
            payload["label"] = self.label
        return payload

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "SentImage":
        """从审计字典反序列化。

        参数：
            data：包含 `citation_id`、`kind`、`path`，可选 `pdf_pages`、`object_id`、`label` 的字典。
        """
        return cls(
            citation_id=str(data["citation_id"]),
            kind=str(data.get("kind") or "object"),
            pdf_pages=list(data.get("pdf_pages") or []),
            path=str(data.get("path") or ""),
            object_id=data.get("object_id"),
            label=str(data.get("label") or ""),
        )


@dataclass
class CitationCheck:
    """回答引用编号的硬校验结果（含可选的无出处数字诊断告警列表）。"""

    valid: list[str] = field(default_factory=list)
    invalid: list[str] = field(default_factory=list)
    allowed: list[str] = field(default_factory=list)
    ok: bool = True
    ungrounded_numbers: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        """序列化为向后兼容的引用校验字典。"""
        return {
            "valid": list(self.valid),
            "invalid": list(self.invalid),
            "allowed": list(self.allowed),
            "ok": self.ok,
            "ungrounded_numbers": list(self.ungrounded_numbers),
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "CitationCheck":
        """从引用校验字典反序列化；旧数据缺失 `ungrounded_numbers` 时默认空列表。

        参数：
            data：包含 `valid`、`invalid`、`allowed`、`ok`，可选 `ungrounded_numbers` 的字典。
        """
        return cls(
            valid=list(data.get("valid") or []),
            invalid=list(data.get("invalid") or []),
            allowed=list(data.get("allowed") or []),
            ok=bool(data.get("ok", True)),
            ungrounded_numbers=list(data.get("ungrounded_numbers") or []),
        )


@dataclass
class CalculationRecord:
    """一次确定性计算的输入与结果记录。"""

    expression: str
    ok: bool
    result: float | None = None
    error: str | None = None

    def to_dict(self) -> dict[str, Any]:
        """序列化为计算记录字典。"""
        return {
            "ok": self.ok,
            "expression": self.expression,
            "result": self.result,
            "error": self.error,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "CalculationRecord":
        """从计算记录字典反序列化。

        参数：
            data：包含 `ok`、`expression`，可选 `result` 与 `error` 的字典。
        """
        return cls(
            expression=str(data.get("expression") or ""),
            ok=bool(data.get("ok", False)),
            result=float(data["result"]) if data.get("result") is not None else None,
            error=data.get("error"),
        )


@dataclass
class SubQuery:
    """一条待执行的检索子查询：自然语言查询 + 可选 BM25 关键词查询。"""

    query: str
    bm25_query: str = ""

    def __post_init__(self) -> None:
        """初始化后校验自然语言查询非空。"""
        if not self.query.strip():
            raise ValueError("SubQuery 的 query 必须为非空字符串。")

    @property
    def dedup_key(self) -> str:
        """返回跨步去重键；`bm25_query` 为空时只按自然语言查询归一化。"""
        import re

        q_norm = re.sub(r"\s+", "", self.query).casefold()
        b_norm = re.sub(r"\s+", "", self.bm25_query).casefold()
        return f"{q_norm}|bm25:{b_norm}" if b_norm else q_norm

    def to_dict(self) -> dict[str, str]:
        """序列化为规划器/反思器载荷使用的字典。"""
        return {"query": self.query, "bm25_query": self.bm25_query}


@dataclass
class SearchResult:
    """`search_paper` 的结构化返回。"""

    query: str
    context: AnswerContext = field(default_factory=AnswerContext)
    available_objects: list[AvailableObject] = field(default_factory=list)
    ok: bool = True
    error: str | None = None
    sent_images: list[SentImage] = field(default_factory=list)
    schema_version: int = SCHEMA_VERSION


@dataclass
class InspectResult:
    """`inspect_visual` 的结构化返回。"""

    inspected: list[ContextItem] = field(default_factory=list)
    reused_ids: list[str] = field(default_factory=list)
    skipped_budget: list[str] = field(default_factory=list)
    missing_ids: list[str] = field(default_factory=list)
    images_used: int = 0
    remaining_images: int = 0
    ok: bool = True
    error: str | None = None


@dataclass
class ParentReadResult:
    """`read_parent_context` 的结构化返回。"""

    parents: list[ParentContext] = field(default_factory=list)
    missing_ids: list[str] = field(default_factory=list)
    ok: bool = True
    error: str | None = None


@dataclass
class AnswerResult:
    """单轮问答的最终结果；`to_dict()` 只用于 CLI 与 HTTP 输出。"""

    question: str
    answer: str
    context: AnswerContext
    citations: CitationCheck
    sent_images: list[SentImage] = field(default_factory=list)
    used_model: bool = True
    schema_version: int = SCHEMA_VERSION

    def to_dict(self) -> dict[str, Any]:
        """序列化为历史兼容的结果字典。"""
        payload = {
            "schema_version": self.schema_version,
            "question": self.question,
            "answer": self.answer,
            "used_model": self.used_model,
            "citations": self.citations.to_dict(),
            "sent_images": [img.to_dict() for img in self.sent_images],
            "evidence": [item.to_dict() for item in self.context.evidence],
            "parent_contexts": [parent.to_dict() for parent in self.context.parent_contexts],
        }
        return payload


def with_citation(item: ContextItem, citation_id: str) -> ContextItem:
    """返回写入新引用编号的副本，避免规范化流程就地修改上游证据。

    参数：
        item：原始上下文条目。
        citation_id：新的引用编号（如 `E3`、`R2`）。
    """
    return replace(item, citation_id=citation_id)


def with_image(item: ContextItem, image: ImageRef | None) -> ContextItem:
    """返回挂载或清除裁图的副本。

    参数：
        item：原始上下文条目。
        image：新的裁图引用；传 None 表示清除。
    """
    return replace(item, image=image)

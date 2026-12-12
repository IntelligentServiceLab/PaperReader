"""Agent 统一坐标协议、选区锚点、引用回指与 LangGraph 强类型状态定义。"""

from dataclasses import dataclass, field
import math
from typing import Any, Literal, TypedDict

from ..answer_schema import CitationCheck, ContextItem, ParentContext

# 全链路统一采用 MinerU v2 标准化坐标空间：左上原点，x/y 归一化到 [0, 1000]。
COORD_SPACE = "norm_1000_top_left"

RunStatus = Literal["running", "completed", "failed", "interrupted"]
MessageRole = Literal["user", "assistant"]


def validate_bbox(bbox: Any) -> tuple[float, float, float, float]:
    """校验并规范化统一 0–1000 左上原点坐标框。

    参数：
        bbox：待校验的四元组或四元素列表 `[x0, y0, x1, y1]`，坐标系为
            `norm_1000_top_left`（左上原点、取值范围 0 到 1000，且要求 `x0 < x1`、`y0 < y1`）。

    返回：
        规范化后的四元浮点元组 `(x0, y0, x1, y1)`。
    """
    if isinstance(bbox, (str, bytes)) or not isinstance(bbox, (tuple, list)) or len(bbox) != 4:
        raise ValueError("bbox 必须是包含 4 个数值的序列 [x0, y0, x1, y1]。")
    coords: list[float] = []
    for value in bbox:
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError("bbox 的每个坐标值必须是有限数字。")
        num = float(value)
        if not math.isfinite(num):
            raise ValueError("bbox 的每个坐标值必须是有限数字。")
        coords.append(num)
    x0, y0, x1, y1 = coords
    if not (0.0 <= x0 < x1 <= 1000.0 and 0.0 <= y0 < y1 <= 1000.0):
        raise ValueError(
            f"bbox 超出 {COORD_SPACE} 合法范围（需满足 0 <= x0 < x1 <= 1000 且 0 <= y0 < y1 <= 1000）：{bbox}"
        )
    return (x0, y0, x1, y1)


def validate_pdf_page(pdf_page: Any) -> int:
    """校验 1-based PDF 页码。

    参数：
        pdf_page：PDF 页码，从 1 开始的正整数。

    返回：
        校验通过的整数页码。
    """
    if isinstance(pdf_page, bool) or not isinstance(pdf_page, int) or pdf_page < 1:
        raise ValueError(f"pdf_page 必须是 >= 1 的整数（1-based）：{pdf_page!r}")
    return pdf_page


@dataclass
class Region:
    """PDF 页面上的归一化矩形区域，采用 1-based 页码与 0–1000 左上原点坐标。"""

    pdf_page: int
    bbox: tuple[float, float, float, float]
    coord_space: str = COORD_SPACE

    def __post_init__(self) -> None:
        
        """初始化后校验页码、坐标框和坐标系标识。"""
        self.pdf_page = validate_pdf_page(self.pdf_page)
        self.bbox = validate_bbox(self.bbox)
        if self.coord_space != COORD_SPACE:
            raise ValueError(f"不支持的坐标系：{self.coord_space!r}，仅支持 {COORD_SPACE!r}。")

    def to_dict(self) -> dict[str, Any]:
        """将当前区域序列化为可 JSON 落盘的字典。"""
        return {
            "pdf_page": self.pdf_page,
            "bbox": list(self.bbox),
            "coord_space": self.coord_space,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "Region":
        """从字典反序列化构造 Region 并执行坐标校验。

        参数：
            data：包含 `pdf_page`（1-based）、`bbox`（0–1000 左上原点四元组）及可选
                `coord_space`（默认 `norm_1000_top_left`）的字典。
        """
        return cls(
            pdf_page=data["pdf_page"],
            bbox=tuple(data["bbox"]),  # type: ignore[arg-type]
            coord_space=data.get("coord_space", COORD_SPACE),
        )


@dataclass
class MatchedText:
    """选区内命中的一条正文块定位记录。"""

    source_block_id: str
    pdf_page: int
    text: str = ""
    bbox: tuple[float, float, float, float] | None = None
    coord_space: str = COORD_SPACE
    overlap_ratio: float = 0.0

    def __post_init__(self) -> None:
        """初始化后校验来源块 ID 与 1-based 页码。"""
        if not self.source_block_id.strip():
            raise ValueError("MatchedText 的 source_block_id 必须为非空字符串。")
        self.pdf_page = validate_pdf_page(self.pdf_page)

    def to_dict(self) -> dict[str, Any]:
        """序列化为前端与模型可直接消费的字典。"""
        return {
            "source_block_id": self.source_block_id,
            "pdf_page": self.pdf_page,
            "bbox": list(self.bbox) if self.bbox is not None else None,
            "coord_space": self.coord_space,
            "text": self.text,
            "overlap_ratio": self.overlap_ratio,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "MatchedText":
        """从字典反序列化构造命中正文块记录。

        参数：
            data：包含 `source_block_id`、`pdf_page`，可选 `text`、`bbox`、
                `coord_space`、`overlap_ratio` 的字典。
        """
        raw_bbox = data.get("bbox")
        return cls(
            source_block_id=str(data["source_block_id"]),
            pdf_page=int(data["pdf_page"]),
            text=str(data.get("text") or ""),
            bbox=validate_bbox(raw_bbox) if raw_bbox else None,
            coord_space=str(data.get("coord_space") or COORD_SPACE),
            overlap_ratio=float(data.get("overlap_ratio") or 0.0),
        )


@dataclass
class MatchedObject:
    """选区内命中的一条图/表/公式对象定位记录，含官方便捷裁图路径。"""

    object_id: str
    source_block_id: str
    kind: str
    pdf_page: int
    caption_text: str = ""
    latex: str = ""
    image_path: str | None = None
    bbox: tuple[float, float, float, float] | None = None
    coord_space: str = COORD_SPACE
    overlap_ratio: float = 0.0

    def __post_init__(self) -> None:
        """初始化后校验对象 ID、类型与 1-based 页码。"""
        if not self.object_id.strip() or not self.kind.strip():
            raise ValueError("MatchedObject 的 object_id 与 kind 均必须为非空字符串。")
        self.pdf_page = validate_pdf_page(self.pdf_page)

    def to_dict(self) -> dict[str, Any]:
        """序列化为前端与模型可直接消费的字典。"""
        return {
            "object_id": self.object_id,
            "source_block_id": self.source_block_id,
            "kind": self.kind,
            "pdf_page": self.pdf_page,
            "bbox": list(self.bbox) if self.bbox is not None else None,
            "coord_space": self.coord_space,
            "caption_text": self.caption_text,
            "latex": self.latex,
            "image_path": self.image_path,
            "overlap_ratio": self.overlap_ratio,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "MatchedObject":
        """从字典反序列化构造命中对象记录。

        参数：
            data：包含 `object_id`、`source_block_id`、`kind`、`pdf_page`，可选
                `caption_text`、`latex`、`image_path`、`bbox`、`coord_space`、`overlap_ratio` 的字典。
        """
        raw_bbox = data.get("bbox")
        return cls(
            object_id=str(data["object_id"]),
            source_block_id=str(data["source_block_id"]),
            kind=str(data["kind"]),
            pdf_page=int(data["pdf_page"]),
            caption_text=str(data.get("caption_text") or ""),
            latex=str(data.get("latex") or ""),
            image_path=data.get("image_path"),
            bbox=validate_bbox(raw_bbox) if raw_bbox else None,
            coord_space=str(data.get("coord_space") or COORD_SPACE),
            overlap_ratio=float(data.get("overlap_ratio") or 0.0),
        )


@dataclass
class SelectionAnchor:
    """用户选区经同页空间重叠解析后的锚点上下文，用于消解指代而不锁死全篇检索。"""

    region: Region
    selected_text: str = ""
    anchor_block_ids: list[str] = field(default_factory=list)
    matched_texts: list[MatchedText] = field(default_factory=list)
    matched_objects: list[MatchedObject] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        """将选区锚点序列化为纯字典结构。"""
        return {
            "region": self.region.to_dict(),
            "selected_text": self.selected_text,
            "anchor_block_ids": list(self.anchor_block_ids),
            "matched_texts": [item.to_dict() for item in self.matched_texts],
            "matched_objects": [item.to_dict() for item in self.matched_objects],
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "SelectionAnchor":
        """从字典反序列化构造 SelectionAnchor。

        参数：
            data：包含 `region` 字典及可选 `selected_text`、`anchor_block_ids`、
                `matched_texts`、`matched_objects` 的字典。
        """
        return cls(
            region=Region.from_dict(data["region"]),
            selected_text=data.get("selected_text", ""),
            anchor_block_ids=list(data.get("anchor_block_ids", [])),
            matched_texts=[MatchedText.from_dict(item) for item in data.get("matched_texts", [])],
            matched_objects=[MatchedObject.from_dict(item) for item in data.get("matched_objects", [])],
        )


@dataclass
class CitationHighlight:
    """单条引用在 PDF 页面上的高亮定位框，使用 1-based 页码与 0–1000 左上原点坐标。"""

    pdf_page: int
    source_block_id: str
    bbox: tuple[float, float, float, float] | None = None
    coord_space: str = COORD_SPACE

    def __post_init__(self) -> None:
        """初始化后校验页码、来源块 ID、可选坐标框与坐标系。"""
        self.pdf_page = validate_pdf_page(self.pdf_page)
        if not isinstance(self.source_block_id, str) or not self.source_block_id.strip():
            raise ValueError("source_block_id 必须为非空字符串。")
        if self.bbox is not None:
            self.bbox = validate_bbox(self.bbox)
        if self.coord_space != COORD_SPACE:
            raise ValueError(f"不支持的坐标系：{self.coord_space!r}，仅支持 {COORD_SPACE!r}。")

    def to_dict(self) -> dict[str, Any]:
        """将单条高亮框序列化为可 JSON 落盘的字典。"""
        return {
            "pdf_page": self.pdf_page,
            "source_block_id": self.source_block_id,
            "bbox": list(self.bbox) if self.bbox is not None else None,
            "coord_space": self.coord_space,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "CitationHighlight":
        """从字典反序列化构造 CitationHighlight。

        参数：
            data：包含 `pdf_page`（1-based）、`source_block_id`、可选 `bbox`（0–1000 左上原点）
                和可选 `coord_space` 的字典。
        """
        raw_bbox = data.get("bbox")
        return cls(
            pdf_page=data["pdf_page"],
            source_block_id=data["source_block_id"],
            bbox=tuple(raw_bbox) if raw_bbox is not None else None,  # type: ignore[arg-type]
            coord_space=data.get("coord_space", COORD_SPACE),
        )


@dataclass
class CitationTarget:
    """回答中单条引用编号（如 E1、R1）对应的跳转与高亮目标。"""

    citation_id: str
    kind: str
    pdf_pages: list[int] = field(default_factory=list)
    highlights: list[CitationHighlight] = field(default_factory=list)
    image_path: str | None = None

    def __post_init__(self) -> None:
        """初始化后校验引用编号、类型与 1-based 页码列表。"""
        if not isinstance(self.citation_id, str) or not self.citation_id.strip():
            raise ValueError("citation_id 必须为非空字符串。")
        if not isinstance(self.kind, str) or not self.kind.strip():
            raise ValueError("kind 必须为非空字符串。")
        self.pdf_pages = [validate_pdf_page(page) for page in self.pdf_pages]

    def to_dict(self) -> dict[str, Any]:
        """将引用回指目标序列化为前端可直接消费的字典。"""
        return {
            "citation_id": self.citation_id,
            "kind": self.kind,
            "pdf_pages": list(self.pdf_pages),
            "highlights": [h.to_dict() for h in self.highlights],
            "image_path": self.image_path,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "CitationTarget":
        """从字典反序列化构造 CitationTarget。

        参数：
            data：包含 `citation_id`、`kind`、`pdf_pages`（1-based）、`highlights`
                以及可选 `image_path` 的字典。
        """
        return cls(
            citation_id=data["citation_id"],
            kind=data["kind"],
            pdf_pages=list(data.get("pdf_pages", [])),
            highlights=[
                CitationHighlight.from_dict(item) for item in data.get("highlights", [])
            ],
            image_path=data.get("image_path"),
        )


@dataclass
class RunBudget:
    """单轮 Agent 执行的硬预算护栏，防止无限循环与多模态送图失控。"""

    max_steps: int = 2
    max_images: int = 4
    max_parents: int = 2
    max_tool_calls: int = 6
    # 复杂问题（planner 判定 complexity=complex）的步数与工具上限；0 表示不启用。
    complex_steps: int = 0
    complex_tool_calls: int = 0

    def __post_init__(self) -> None:
        """初始化后校验各项预算上限均为非负整数。"""
        for field_name in (
            "max_steps",
            "max_images",
            "max_parents",
            "max_tool_calls",
            "complex_steps",
            "complex_tool_calls",
        ):
            value = getattr(self, field_name)
            if isinstance(value, bool) or not isinstance(value, int) or value < 0:
                raise ValueError(f"{field_name} 必须为非负整数：{value!r}")

    def to_dict(self) -> dict[str, int]:
        """将预算配置序列化为纯字典。"""
        payload = {
            "max_steps": self.max_steps,
            "max_images": self.max_images,
            "max_parents": self.max_parents,
            "max_tool_calls": self.max_tool_calls,
        }
        if self.complex_steps:
            payload["complex_steps"] = self.complex_steps
        if self.complex_tool_calls:
            payload["complex_tool_calls"] = self.complex_tool_calls
        return payload

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "RunBudget":
        """从字典反序列化构造 RunBudget。

        参数：
            data：可选包含 `max_steps`、`max_images`、`max_parents`、`max_tool_calls`、
                `complex_steps` 与 `complex_tool_calls` 的字典，缺失项使用默认值。
        """
        return cls(
            max_steps=data.get("max_steps", 2),
            max_images=data.get("max_images", 4),
            max_parents=data.get("max_parents", 2),
            max_tool_calls=data.get("max_tool_calls", 6),
            complex_steps=data.get("complex_steps", 0),
            complex_tool_calls=data.get("complex_tool_calls", 0),
        )


@dataclass
class ToolTrace:
    """单次工具调用的结构化审计记录。"""

    tool_name: str
    args: dict[str, Any] = field(default_factory=dict)
    summary: str = ""
    ok: bool = True
    error: str | None = None

    def to_dict(self) -> dict[str, Any]:
        """将单次工具调用轨迹序列化为可落盘字典。"""
        return {
            "tool_name": self.tool_name,
            "args": dict(self.args),
            "summary": self.summary,
            "ok": self.ok,
            "error": self.error,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "ToolTrace":
        """从字典反序列化构造 ToolTrace。

        参数：
            data：包含 `tool_name` 及可选 `args`、`summary`、`ok`、`error` 的字典。
        """
        return cls(
            tool_name=data["tool_name"],
            args=dict(data.get("args", {})),
            summary=data.get("summary", ""),
            ok=bool(data.get("ok", True)),
            error=data.get("error"),
        )


class AgentState(TypedDict, total=False):
    """供 LangGraph 状态机流转使用的强类型状态字典。"""

    paper_id: str
    thread_id: str
    run_id: str
    question: str
    resolved_question: str
    origin_anchor: dict[str, Any] | None
    history: list[dict[str, Any]]
    route: str
    sub_queries: list[str]
    evidence: list[ContextItem]
    parent_contexts: list[ParentContext]
    inspected_images: list[ContextItem]
    tool_traces: list[ToolTrace]
    step_count: int
    budget: dict[str, Any]
    answer: str
    citations: CitationCheck
    citation_targets: dict[str, dict[str, Any]]
    stop_reason: str

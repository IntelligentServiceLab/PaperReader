"""受控学术版式 PPT 生成器（python-pptx）、逐页讲稿导出与确定性静态版面质检。"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.util import Inches, Pt

import re
from xml.etree import ElementTree as ET

LayoutType = Literal[
    "cover",
    "agenda",
    "text_image",
    "two_column",
    "summary",
    "metrics_cards",
    "comparison_table",
    "method_pipeline",
]

VALID_LAYOUTS: tuple[LayoutType, ...] = (
    "cover",
    "agenda",
    "text_image",
    "two_column",
    "summary",
    "metrics_cards",
    "comparison_table",
    "method_pipeline",
)

# 预设学术配色主题：便于风格进化规则直接映射，避免自由配色翻车。
THEMES: dict[str, dict[str, tuple[int, int, int]]] = {
    "academic_navy": {
        "bg": (248, 250, 252),
        "primary": (23, 55, 94),
        "accent": (37, 99, 235),
        "text": (30, 41, 59),
        "muted": (100, 116, 139),
        "card_bg": (255, 255, 255),
        "border": (226, 232, 240),
    },
    "minimal_slate": {
        "bg": (250, 250, 249),
        "primary": (31, 41, 55),
        "accent": (15, 118, 110),
        "text": (39, 39, 42),
        "muted": (113, 113, 122),
        "card_bg": (255, 255, 255),
        "border": (228, 228, 231),
    },
    "warm_sand": {
        "bg": (253, 251, 247),
        "primary": (92, 58, 33),
        "accent": (180, 83, 9),
        "text": (55, 48, 42),
        "muted": (120, 113, 108),
        "card_bg": (255, 255, 255),
        "border": (231, 224, 214),
    },
}

_FONT_NAME = "Microsoft YaHei"


@dataclass
class SlideSpec:
    """单页幻灯片的受控结构化定义。"""

    layout: LayoutType
    title: str
    subtitle: str = ""
    bullets: list[str] = field(default_factory=list)
    left_title: str = ""
    left_bullets: list[str] = field(default_factory=list)
    right_title: str = ""
    right_bullets: list[str] = field(default_factory=list)
    image_object_id: str = ""
    image_path: str = ""
    image_caption: str = ""
    takeaway: str = ""
    speaker_notes: str = ""
    metrics: list[dict[str, str]] = field(default_factory=list)
    table_headers: list[str] = field(default_factory=list)
    table_rows: list[list[str]] = field(default_factory=list)
    steps: list[dict[str, str]] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        """序列化为可落盘的纯字典。"""
        return {
            "layout": self.layout,
            "title": self.title,
            "subtitle": self.subtitle,
            "bullets": list(self.bullets),
            "left_title": self.left_title,
            "left_bullets": list(self.left_bullets),
            "right_title": self.right_title,
            "right_bullets": list(self.right_bullets),
            "image_object_id": self.image_object_id,
            "image_path": self.image_path,
            "image_caption": self.image_caption,
            "takeaway": self.takeaway,
            "speaker_notes": self.speaker_notes,
            "metrics": [dict(m) for m in self.metrics],
            "table_headers": list(self.table_headers),
            "table_rows": [list(r) for r in self.table_rows],
            "steps": [dict(s) for s in self.steps],
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "SlideSpec":
        """从 LLM 输出或持久化 JSON 容错解析单页定义。"""
        raw_layout = str(data.get("layout") or "summary").strip().lower()
        layout: LayoutType = raw_layout if raw_layout in VALID_LAYOUTS else "summary"  # type: ignore[assignment]
        metrics = [
            {
                "label": str(m.get("label") or "").strip(),
                "value": str(m.get("value") or "").strip(),
                "delta": str(m.get("delta") or "").strip(),
            }
            for m in (data.get("metrics") or [])
            if isinstance(m, dict) and (str(m.get("label") or "").strip() or str(m.get("value") or "").strip())
        ]
        table_headers = [str(h).strip() for h in (data.get("table_headers") or []) if str(h).strip()]
        table_rows = [
            [str(c).strip() for c in row]
            for row in (data.get("table_rows") or [])
            if isinstance(row, list) and any(str(c).strip() for c in row)
        ]
        steps = [
            {
                "step": str(s.get("step") or s.get("title") or "").strip(),
                "detail": str(s.get("detail") or s.get("desc") or "").strip(),
            }
            for s in (data.get("steps") or [])
            if isinstance(s, dict) and (str(s.get("step") or s.get("title") or "").strip() or str(s.get("detail") or s.get("desc") or "").strip())
        ]
        return cls(
            layout=layout,
            title=str(data.get("title") or "").strip(),
            subtitle=str(data.get("subtitle") or "").strip(),
            bullets=[str(x).strip() for x in (data.get("bullets") or []) if str(x).strip()],
            left_title=str(data.get("left_title") or "").strip(),
            left_bullets=[str(x).strip() for x in (data.get("left_bullets") or []) if str(x).strip()],
            right_title=str(data.get("right_title") or "").strip(),
            right_bullets=[str(x).strip() for x in (data.get("right_bullets") or []) if str(x).strip()],
            image_object_id=str(data.get("image_object_id") or "").strip(),
            image_path=str(data.get("image_path") or "").strip(),
            image_caption=str(data.get("image_caption") or "").strip(),
            takeaway=str(data.get("takeaway") or "").strip(),
            speaker_notes=str(data.get("speaker_notes") or "").strip(),
            metrics=metrics,
            table_headers=table_headers,
            table_rows=table_rows,
            steps=steps,
        )


@dataclass
class DeckSpec:
    """整份演示文稿的结构化规格。"""

    title: str
    theme: str = "academic_navy"
    audience: str = "学术组会"
    slides: list[SlideSpec] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        """序列化为可落盘的纯字典。"""
        return {
            "title": self.title,
            "theme": self.theme,
            "audience": self.audience,
            "slides": [s.to_dict() for s in self.slides],
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "DeckSpec":
        """从字典反序列化整份演示文稿规格。"""
        raw_theme = str(data.get("theme") or "academic_navy").strip()
        theme = raw_theme if raw_theme in THEMES else "academic_navy"
        slides = [
            SlideSpec.from_dict(item)
            for item in (data.get("slides") or [])
            if isinstance(item, dict)
        ]
        return cls(
            title=str(data.get("title") or "论文汇报").strip(),
            theme=theme,
            audience=str(data.get("audience") or "学术组会").strip(),
            slides=slides,
        )


def _visual_len(text: str) -> float:
    """估算中英文混排的视觉字数（中文按 1.0，ASCII 按 0.55）。"""
    total = 0.0
    for ch in text:
        total += 0.55 if ord(ch) < 128 else 1.0
    return total


STATIC_CHECK_DIMENSIONS: tuple[str, ...] = ("layout", "content", "visual")

_ISSUE_DIMENSION_MAP: dict[str, str] = {
    "empty_deck": "layout",
    "missing_title": "layout",
    "title_too_long": "layout",
    "too_many_bullets": "layout",
    "empty_content": "content",
    "bullet_too_long": "content",
    "dense_slide": "content",
    "missing_speaker_notes": "content",
    "missing_image": "visual",
}


def inspect_deck_static(
    deck: DeckSpec,
    *,
    max_title_len: float = 28.0,
    max_bullets: int = 4,
    max_bullet_len: float = 42.0,
    max_slide_chars: float = 180.0,
) -> dict[str, Any]:
    """对演示文稿执行确定性二元诊断质检（去打分：仅输出硬门禁阻塞项、软建议与零缺陷维度）。

    参数：
        deck：待检查的演示文稿结构。
        max_title_len：单页标题视觉长度上限。
        max_bullets：内容页要点条数上限（`agenda` 放宽至 6，`summary` 放宽至 5）。
        max_bullet_len：单条要点视觉长度上限。
        max_slide_chars：单页正文字数上限。

    返回：
        包含 `passed`、`blocking_issues`、`advisory_issues`、`issues`、`clean_dimensions`、`summary` 的诊断报告。
    """
    issues: list[dict[str, Any]] = []

    def _add_issue(
        *,
        slide_index: int,
        layout: str,
        code: str,
        severity: Literal["error", "warning"],
        message: str,
        suggested_fix: str,
    ) -> None:
        issues.append({
            "slide_index": slide_index,
            "layout": layout,
            "code": code,
            "dimension": _ISSUE_DIMENSION_MAP.get(code, "content"),
            "severity": severity,
            "message": message,
            "suggested_fix": suggested_fix,
        })

    if not deck.slides:
        _add_issue(
            slide_index=0,
            layout="deck",
            code="empty_deck",
            severity="error",
            message="演示文稿没有任何幻灯片页面。",
            suggested_fix="至少生成封面页与核心内容页。",
        )

    for idx, slide in enumerate(deck.slides, start=1):
        # 1. 标题长度检查
        if not slide.title:
            _add_issue(
                slide_index=idx,
                layout=slide.layout,
                code="missing_title",
                severity="error",
                message=f"第 {idx} 页缺少标题。",
                suggested_fix="为该页补充一句简短结论式标题。",
            )
        elif slide.layout != "cover" and _visual_len(slide.title) > max_title_len:
            _add_issue(
                slide_index=idx,
                layout=slide.layout,
                code="title_too_long",
                severity="warning",
                message=f"第 {idx} 页标题过长（约 {_visual_len(slide.title):.0f} 字，建议 ≤ {max_title_len:.0f} 字），容易换行压住正文。",
                suggested_fix=f"将第 {idx} 页标题精简至 {max_title_len:.0f} 字以内。",
            )

        # 2. 按版式检查要点数量、单条长度与信息密度
        if slide.layout == "two_column":
            if not slide.left_bullets and not slide.right_bullets:
                _add_issue(
                    slide_index=idx,
                    layout=slide.layout,
                    code="empty_content",
                    severity="error",
                    message=f"第 {idx} 页双栏内容为空。",
                    suggested_fix="为左右两栏各补充 2~3 条核心对比要点。",
                )
            for side_name, col_bullets in (("左栏", slide.left_bullets), ("右栏", slide.right_bullets)):
                if len(col_bullets) > max_bullets:
                    _add_issue(
                        slide_index=idx,
                        layout=slide.layout,
                        code="too_many_bullets",
                        severity="error",
                        message=f"第 {idx} 页{side_name}有 {len(col_bullets)} 条要点（上限 {max_bullets} 条），存在溢出风险。",
                        suggested_fix=f"将第 {idx} 页{side_name}合并精简至 ≤ {max_bullets} 条，或拆分为两页。",
                    )
                for b_idx, bullet in enumerate(col_bullets, start=1):
                    if _visual_len(bullet) > max_bullet_len:
                        _add_issue(
                            slide_index=idx,
                            layout=slide.layout,
                            code="bullet_too_long",
                            severity="warning",
                            message=f"第 {idx} 页{side_name}第 {b_idx} 条要点过长（约 {_visual_len(bullet):.0f} 字，建议 ≤ {max_bullet_len:.0f} 字）。",
                            suggested_fix="压缩为短句，将展开细节移至 speaker_notes。",
                        )
            total_chars = sum(_visual_len(b) for b in slide.left_bullets + slide.right_bullets)
        elif slide.layout == "metrics_cards":
            if not slide.metrics:
                _add_issue(
                    slide_index=idx,
                    layout=slide.layout,
                    code="empty_content",
                    severity="error",
                    message=f"第 {idx} 页指标卡为空。",
                    suggested_fix="补充 2~4 组核心指标（label/value/delta）。",
                )
            elif len(slide.metrics) > 4:
                _add_issue(
                    slide_index=idx,
                    layout=slide.layout,
                    code="too_many_bullets",
                    severity="error",
                    message=f"第 {idx} 页包含 {len(slide.metrics)} 张指标卡（上限 4 张），容易拥挤。",
                    suggested_fix="精简至 2~4 项最关键指标。",
                )
            total_chars = sum(_visual_len(f"{m.get('label', '')}{m.get('value', '')}{m.get('delta', '')}") for m in slide.metrics)
        elif slide.layout == "comparison_table":
            if not slide.table_headers or not slide.table_rows:
                _add_issue(
                    slide_index=idx,
                    layout=slide.layout,
                    code="empty_content",
                    severity="error",
                    message=f"第 {idx} 页对比表格表头或数据行为空。",
                    suggested_fix="补充表头与 2~6 行对比数据。",
                )
            elif len(slide.table_rows) > 8:
                _add_issue(
                    slide_index=idx,
                    layout=slide.layout,
                    code="dense_slide",
                    severity="error",
                    message=f"第 {idx} 页表格有 {len(slide.table_rows)} 行（上限 8 行），字体会过小。",
                    suggested_fix="仅保留最具代表性的基线与本文方法对比行。",
                )
            total_chars = sum(_visual_len(" ".join(r)) for r in slide.table_rows[:8])
        elif slide.layout == "method_pipeline":
            if not slide.steps:
                _add_issue(
                    slide_index=idx,
                    layout=slide.layout,
                    code="empty_content",
                    severity="error",
                    message=f"第 {idx} 页方法流程图步骤为空。",
                    suggested_fix="补充 3~5 个核心步骤（step/detail）。",
                )
            elif len(slide.steps) > 5:
                _add_issue(
                    slide_index=idx,
                    layout=slide.layout,
                    code="too_many_bullets",
                    severity="error",
                    message=f"第 {idx} 页流程图有 {len(slide.steps)} 步（上限 5 步），横向卡片会过窄。",
                    suggested_fix="合并为 3~5 个主阶段。",
                )
            total_chars = sum(_visual_len(f"{s.get('step', '')}{s.get('detail', '')}") for s in slide.steps)
        elif slide.layout != "cover":
            limit = 6 if slide.layout == "agenda" else (5 if slide.layout == "summary" else max_bullets)
            if not slide.bullets:
                _add_issue(
                    slide_index=idx,
                    layout=slide.layout,
                    code="empty_content",
                    severity="error",
                    message=f"第 {idx} 页正文要点为空。",
                    suggested_fix="补充 2~4 条核心要点。",
                )
            if len(slide.bullets) > limit:
                _add_issue(
                    slide_index=idx,
                    layout=slide.layout,
                    code="too_many_bullets",
                    severity="error",
                    message=f"第 {idx} 页（{slide.layout}）包含 {len(slide.bullets)} 条要点（上限 {limit} 条），容易溢出。",
                    suggested_fix=f"精简或拆分第 {idx} 页，确保要点不超过 {limit} 条。",
                )
            for b_idx, bullet in enumerate(slide.bullets, start=1):
                if _visual_len(bullet) > max_bullet_len:
                    _add_issue(
                        slide_index=idx,
                        layout=slide.layout,
                        code="bullet_too_long",
                        severity="warning",
                        message=f"第 {idx} 页第 {b_idx} 条要点过长（约 {_visual_len(bullet):.0f} 字，建议 ≤ {max_bullet_len:.0f} 字）。",
                        suggested_fix="压缩该要点并把细节放进逐页讲稿。",
                    )
            total_chars = sum(_visual_len(b) for b in slide.bullets) + _visual_len(slide.takeaway)
        else:
            total_chars = 0.0

        if slide.layout != "cover" and total_chars > max_slide_chars:
            _add_issue(
                slide_index=idx,
                layout=slide.layout,
                code="dense_slide",
                severity="error",
                message=f"第 {idx} 页文字总密度过高（约 {total_chars:.0f} 字，建议 ≤ {max_slide_chars:.0f} 字）。",
                suggested_fix="删减冗余描述或拆分为两页，保持充足留白。",
            )

        # 3. 图文页图片有效性检查
        if slide.layout == "text_image":
            img_ok = bool(slide.image_path) and Path(slide.image_path).is_file()
            if not img_ok:
                _add_issue(
                    slide_index=idx,
                    layout=slide.layout,
                    code="missing_image",
                    severity="error",
                    message=f"第 {idx} 页为左文右图版式，但未找到有效图片文件：{slide.image_path!r}。",
                    suggested_fix="绑定真实存在的论文图表裁图路径，或改用 two_column / summary 版式。",
                )

        # 4. 讲稿完整性检查
        if slide.layout != "cover" and not slide.speaker_notes:
            _add_issue(
                slide_index=idx,
                layout=slide.layout,
                code="missing_speaker_notes",
                severity="warning",
                message=f"第 {idx} 页缺少逐页演讲备注。",
                suggested_fix="补充 2~3 句口语化讲解备注。",
            )

    blocking_issues = [item for item in issues if item["severity"] == "error"]
    advisory_issues = [item for item in issues if item["severity"] == "warning"]
    failed_dims = {item["dimension"] for item in issues}
    # 空文稿时不授予任何零缺陷维度；且 style 维度永远不由静态质检加分
    clean_dimensions = (
        [dim for dim in STATIC_CHECK_DIMENSIONS if dim not in failed_dims]
        if deck.slides
        else []
    )
    passed = len(blocking_issues) == 0
    summary = (
        f"静态质检通过（0 处阻塞错误，{len(advisory_issues)} 条优化建议）。"
        if passed
        else f"静态质检未通过（{len(blocking_issues)} 处阻塞错误 / {len(advisory_issues)} 条优化建议）。"
    )
    return {
        "passed": passed,
        "issue_count": len(issues),
        "error_count": len(blocking_issues),
        "warning_count": len(advisory_issues),
        "blocking_issues": blocking_issues,
        "advisory_issues": advisory_issues,
        "issues": issues,
        "clean_dimensions": clean_dimensions,
        "summary": summary,
    }


def _rgb(color: tuple[int, int, int] | list[int]) -> RGBColor:
    return RGBColor(int(color[0]), int(color[1]), int(color[2]))


def _set_slide_bg(slide: Any, color: tuple[int, int, int]) -> None:
    fill = slide.background.fill
    fill.solid()
    fill.fore_color.rgb = _rgb(color)


def _add_rich_runs(
    paragraph: Any,
    text: str,
    *,
    font_size: int,
    color: tuple[int, int, int],
    base_bold: bool = False,
) -> None:
    """将含 `**粗体引导词**` 的文本拆分为多段 run，提升信息层次。"""
    tokens = re.split(r"(\*\*[^*]+\*\*)", text)
    wrote = False
    for tok in tokens:
        if not tok:
            continue
        is_bold = base_bold
        content = tok
        if tok.startswith("**") and tok.endswith("**") and len(tok) > 4:
            content = tok[2:-2]
            is_bold = True
        run = paragraph.add_run()
        run.text = content
        run.font.name = _FONT_NAME
        run.font.size = Pt(font_size)
        run.font.bold = is_bold
        run.font.color.rgb = _rgb(color)
        wrote = True
    if not wrote:
        run = paragraph.add_run()
        run.text = text
        run.font.name = _FONT_NAME
        run.font.size = Pt(font_size)
        run.font.bold = base_bold
        run.font.color.rgb = _rgb(color)


def _add_header(
    slide: Any,
    title: str,
    page_num: int,
    total_pages: int,
    palette: dict[str, tuple[int, int, int]],
    *,
    slide_w: float,
    sx: float,
    sy: float,
) -> None:
    """在内置学术模板内容页顶部绘制色带、结论式标题、页码与分隔线。"""
    bar = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(0), Inches(0), Inches(slide_w), Inches(0.10 * sy))
    bar.fill.solid()
    bar.fill.fore_color.rgb = _rgb(palette["primary"])
    bar.line.fill.background()

    title_box = slide.shapes.add_textbox(Inches(0.65 * sx), Inches(0.28 * sy), Inches(11.1 * sx), Inches(0.75 * sy))
    tf = title_box.text_frame
    tf.word_wrap = True
    p = tf.paragraphs[0]
    p.text = title
    p.font.name = _FONT_NAME
    p.font.size = Pt(max(18, int(24 * min(sx, 1.05))))
    p.font.bold = True
    p.font.color.rgb = _rgb(palette["primary"])

    page_box = slide.shapes.add_textbox(Inches(slide_w - 1.45 * sx), Inches(0.38 * sy), Inches(0.85 * sx), Inches(0.42 * sy))
    ptf = page_box.text_frame
    pp = ptf.paragraphs[0]
    pp.text = f"{page_num:02d} / {total_pages:02d}"
    pp.alignment = PP_ALIGN.RIGHT
    pp.font.name = _FONT_NAME
    pp.font.size = Pt(11)
    pp.font.color.rgb = _rgb(palette["muted"])

    divider = slide.shapes.add_shape(
        MSO_SHAPE.RECTANGLE, Inches(0.65 * sx), Inches(1.08 * sy), Inches(slide_w - 1.3 * sx), Inches(0.025)
    )
    divider.fill.solid()
    divider.fill.fore_color.rgb = _rgb(palette["border"])
    divider.line.fill.background()


def _add_takeaway_footer(
    slide: Any,
    takeaway: str,
    *,
    left: float,
    top: float,
    width: float,
    height: float,
    palette: dict[str, tuple[int, int, int]],
) -> None:
    """在内容页底部绘制精炼的一句话核心结论横条。"""
    strip = slide.shapes.add_shape(
        MSO_SHAPE.ROUNDED_RECTANGLE, Inches(left), Inches(top), Inches(width), Inches(height)
    )
    strip.fill.solid()
    strip.fill.fore_color.rgb = _rgb(palette["card_bg"])
    strip.line.color.rgb = _rgb(palette["accent"])
    tf = strip.text_frame
    tf.word_wrap = True
    tf.vertical_anchor = MSO_ANCHOR.MIDDLE
    p = tf.paragraphs[0]
    _add_rich_runs(p, f"**核心结论：**{takeaway}", font_size=13, color=palette["primary"])


def _add_bullets(
    slide: Any,
    bullets: list[str],
    *,
    left: float,
    top: float,
    width: float,
    height: float,
    palette: dict[str, tuple[int, int, int]],
    font_size: int = 16,
) -> None:
    """在指定矩形区域内绘制支持粗体引导词的自动换行要点列表。"""
    box = slide.shapes.add_textbox(Inches(left), Inches(top), Inches(width), Inches(height))
    tf = box.text_frame
    tf.word_wrap = True
    for idx, text in enumerate(bullets):
        p = tf.paragraphs[0] if idx == 0 else tf.add_paragraph()
        p.space_after = Pt(10)
        lead = p.add_run()
        lead.text = "▪  "
        lead.font.name = _FONT_NAME
        lead.font.size = Pt(font_size)
        lead.font.bold = True
        lead.font.color.rgb = _rgb(palette["accent"])
        _add_rich_runs(p, text, font_size=font_size, color=palette["text"])


def _add_picture_fit(
    slide: Any,
    image_path: Path,
    *,
    left: float,
    top: float,
    max_width: float,
    max_height: float,
) -> None:
    """按原图宽高比等比缩放并居中放置图片，避免拉伸变形。"""
    from PIL import Image

    with Image.open(image_path) as img:
        w_px, h_px = img.size
    if w_px <= 0 or h_px <= 0:
        return
    ratio = w_px / h_px
    box_ratio = max_width / max_height
    if ratio >= box_ratio:
        draw_w = max_width
        draw_h = max_width / ratio
    else:
        draw_h = max_height
        draw_w = max_height * ratio
    offset_x = left + (max_width - draw_w) / 2.0
    offset_y = top + (max_height - draw_h) / 2.0
    slide.shapes.add_picture(str(image_path), Inches(offset_x), Inches(offset_y), width=Inches(draw_w), height=Inches(draw_h))


def _hex_to_rgb(hex_str: str) -> tuple[int, int, int] | None:
    cleaned = hex_str.strip().lstrip("#")
    if len(cleaned) != 6:
        return None
    try:
        return (int(cleaned[0:2], 16), int(cleaned[2:4], 16), int(cleaned[4:6], 16))
    except ValueError:
        return None


def _extract_theme_palette(prs: Presentation) -> dict[str, list[int]]:
    """从 `.pptx` 母版主题 XML 提取主色与强调色，提取失败时回落默认学术色板。"""
    base = {k: list(v) for k, v in THEMES["academic_navy"].items()}
    try:
        master = prs.slide_masters[0]
        theme_part = next(
            (rel.target_part for rel in master.part.rels.values() if "theme" in rel.reltype),
            None,
        )
        if theme_part is None:
            return base
        root = ET.fromstring(theme_part.blob)
        ns = {"a": "http://schemas.openxmlformats.org/drawingml/2006/main"}
        clr_scheme = root.find(".//a:clrScheme", ns)
        if clr_scheme is None:
            return base
        for xml_tag, target_key in (("dk1", "primary"), ("accent1", "accent"), ("dk2", "text")):
            node = clr_scheme.find(f"a:{xml_tag}", ns)
            if node is None:
                continue
            srgb = node.find("a:srgbClr", ns)
            if srgb is not None and srgb.attrib.get("val"):
                rgb = _hex_to_rgb(srgb.attrib["val"])
                if rgb is not None:
                    base[target_key] = list(rgb)
    except Exception:
        return base
    return base


def inspect_pptx_template(template_path: str | Path) -> dict[str, Any]:
    """解析用户上传的 `.pptx` 模板，识别画布尺寸、母版版式映射与主题色板。"""
    path = Path(template_path)
    if not path.is_file():
        raise ValueError(f"模板文件不存在：{path}")
    try:
        prs = Presentation(str(path))
    except Exception as exc:
        raise ValueError(f"无法解析 .pptx 模板文件，请确认未加密且格式正确：{exc}") from exc

    slide_w = round(float(prs.slide_width) / 914400.0, 3) if prs.slide_width else 13.333
    slide_h = round(float(prs.slide_height) / 914400.0, 3) if prs.slide_height else 7.5
    if not prs.slide_layouts:
        raise ValueError("该 .pptx 文件不包含任何可用的幻灯片母版版式。")

    cover_idx = 0
    content_idx = 1 if len(prs.slide_layouts) > 1 else 0
    blank_idx = len(prs.slide_layouts) - 1
    min_ph_count = 999
    found_cover = False
    found_content = False

    for idx, layout in enumerate(prs.slide_layouts):
        name_l = (layout.name or "").lower()
        ph_types = {int(ph.placeholder_format.type) for ph in layout.placeholders}
        ph_count = len(layout.placeholders)
        if ph_count < min_ph_count or any(k in name_l for k in ("blank", "空白")):
            if any(k in name_l for k in ("blank", "空白")):
                blank_idx = idx
                min_ph_count = -1
            elif ph_count < min_ph_count:
                min_ph_count = ph_count
                blank_idx = idx
        # PP_PLACEHOLDER: TITLE=1, CENTER_TITLE=3, SUBTITLE=4, BODY=2, OBJECT=7
        if not found_cover and ((3 in ph_types) or (1 in ph_types and 4 in ph_types) or any(k in name_l for k in ("cover", "title slide", "封面", "标题幻灯片"))):
            cover_idx = idx
            found_cover = True
        if not found_content and ((1 in ph_types and (2 in ph_types or 7 in ph_types)) or any(k in name_l for k in ("title and content", "标题和内容", "content"))):
            content_idx = idx
            found_content = True

    ratio_label = "16:9" if slide_w / max(slide_h, 0.1) > 1.55 else "4:3"
    palette = _extract_theme_palette(prs)
    layout_map = {
        "cover": cover_idx,
        "content": content_idx,
        "blank": blank_idx,
        "layout_count": len(prs.slide_layouts),
    }
    return {
        "slide_width_in": slide_w,
        "slide_height_in": slide_h,
        "layout_map": layout_map,
        "theme_palette": palette,
        "preview_summary": f"{ratio_label}（{slide_w:.1f}×{slide_h:.1f} in）· 识别到 {len(prs.slide_layouts)} 个母版版式",
    }


def _clear_existing_slides(prs: Presentation) -> None:
    """清空模板自带的示例页面，同时完整保留母版、主题与背景图片资源。"""
    sld_id_lst = prs.slides._sldIdLst
    for sld_id in list(sld_id_lst)[::-1]:
        r_id = sld_id.rId
        prs.part.drop_rel(r_id)
        sld_id_lst.remove(sld_id)


def _remove_unused_placeholders(slide: Any, keep_idxs: set[int]) -> None:
    """移除未写入内容的占位符，防止生成 `"单击此处添加文本"` 残留框。"""
    for ph in list(slide.placeholders):
        if int(ph.placeholder_format.idx) not in keep_idxs:
            elem = ph._element
            parent = elem.getparent()
            if parent is not None:
                parent.remove(elem)


def _fill_template_title(slide: Any, title_text: str, palette: dict[str, tuple[int, int, int]]) -> tuple[set[int], float]:
    """写入模板的标题占位符并返回保留的占位符 idx 集合及安全正文起始 top（英寸）。"""
    for ph in slide.placeholders:
        ph_type = int(ph.placeholder_format.type)
        if ph_type in (1, 3):  # TITLE or CENTER_TITLE
            tf = ph.text_frame
            tf.word_wrap = True
            p = tf.paragraphs[0]
            p.text = title_text
            top_in = float(ph.top) / 914400.0
            height_in = float(ph.height) / 914400.0
            return {int(ph.placeholder_format.idx)}, max(1.15, top_in + height_in + 0.15)
    return set(), 1.25


def _render_slide(
    prs: Presentation,
    spec: SlideSpec,
    *,
    page_num: int,
    total_pages: int,
    palette: dict[str, tuple[int, int, int]],
    audience: str,
    using_template: bool = False,
    layout_map: dict[str, Any] | None = None,
) -> None:
    slide_w = float(prs.slide_width) / 914400.0 if prs.slide_width else 13.333
    slide_h = float(prs.slide_height) / 914400.0 if prs.slide_height else 7.5
    sx = slide_w / 13.333
    sy = slide_h / 7.5

    if using_template and layout_map:
        if spec.layout == "cover":
            target_idx = int(layout_map.get("cover", 0))
        else:
            target_idx = int(layout_map.get("content", layout_map.get("blank", 0)))
        target_idx = max(0, min(target_idx, len(prs.slide_layouts) - 1))
        slide = prs.slides.add_slide(prs.slide_layouts[target_idx])
    else:
        blank_idx = 6 if len(prs.slide_layouts) > 6 else len(prs.slide_layouts) - 1
        slide = prs.slides.add_slide(prs.slide_layouts[blank_idx])
        _set_slide_bg(slide, palette["bg"])

    if spec.layout == "cover":
        if using_template:
            kept: set[int] = set()
            has_title_ph = False
            has_sub_ph = False
            for ph in slide.placeholders:
                ph_type = int(ph.placeholder_format.type)
                if ph_type in (1, 3) and not has_title_ph:
                    ph.text_frame.word_wrap = True
                    ph.text_frame.paragraphs[0].text = spec.title
                    kept.add(int(ph.placeholder_format.idx))
                    has_title_ph = True
                elif ph_type == 4 and not has_sub_ph:
                    sub_val = spec.subtitle or (audience or "学术汇报")
                    ph.text_frame.word_wrap = True
                    ph.text_frame.paragraphs[0].text = sub_val
                    kept.add(int(ph.placeholder_format.idx))
                    has_sub_ph = True
            _remove_unused_placeholders(slide, kept)
            if not has_title_ph:
                tbox = slide.shapes.add_textbox(Inches(1.0 * sx), Inches(2.2 * sy), Inches(11.2 * sx), Inches(2.0 * sy))
                tbox.text_frame.word_wrap = True
                tp = tbox.text_frame.paragraphs[0]
                tp.text = spec.title
                tp.font.name = _FONT_NAME
                tp.font.size = Pt(34)
                tp.font.bold = True
                tp.font.color.rgb = _rgb(palette["primary"])
        else:
            banner = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(0), Inches(0), Inches(0.45 * sx), Inches(slide_h))
            banner.fill.solid()
            banner.fill.fore_color.rgb = _rgb(palette["primary"])
            banner.line.fill.background()

            tag = slide.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Inches(1.1 * sx), Inches(1.45 * sy), Inches(2.5 * sx), Inches(0.45 * sy))
            tag.fill.solid()
            tag.fill.fore_color.rgb = _rgb(palette["accent"])
            tag.line.fill.background()
            ttf = tag.text_frame
            ttf.vertical_anchor = MSO_ANCHOR.MIDDLE
            tp = ttf.paragraphs[0]
            tp.text = audience or "学术组会"
            tp.alignment = PP_ALIGN.CENTER
            tp.font.name = _FONT_NAME
            tp.font.size = Pt(13)
            tp.font.bold = True
            tp.font.color.rgb = RGBColor(255, 255, 255)

            title_box = slide.shapes.add_textbox(Inches(1.1 * sx), Inches(2.2 * sy), Inches(11.2 * sx), Inches(2.0 * sy))
            tf = title_box.text_frame
            tf.word_wrap = True
            p = tf.paragraphs[0]
            p.text = spec.title
            p.font.name = _FONT_NAME
            p.font.size = Pt(36)
            p.font.bold = True
            p.font.color.rgb = _rgb(palette["primary"])

            if spec.subtitle:
                sub_box = slide.shapes.add_textbox(Inches(1.1 * sx), Inches(4.4 * sy), Inches(10.8 * sx), Inches(1.2 * sy))
                stf = sub_box.text_frame
                stf.word_wrap = True
                sp = stf.paragraphs[0]
                sp.text = spec.subtitle
                sp.font.name = _FONT_NAME
                sp.font.size = Pt(18)
                sp.font.color.rgb = _rgb(palette["muted"])
        if spec.speaker_notes:
            slide.notes_slide.notes_text_frame.text = spec.speaker_notes
        return

    # 内容页统一处理标题区与安全正文区域
    if using_template:
        kept_idxs, content_top = _fill_template_title(slide, spec.title, palette)
        _remove_unused_placeholders(slide, kept_idxs)
        if not kept_idxs:
            tbox = slide.shapes.add_textbox(Inches(0.65 * sx), Inches(0.32 * sy), Inches(11.5 * sx), Inches(0.75 * sy))
            tbox.text_frame.word_wrap = True
            tp = tbox.text_frame.paragraphs[0]
            tp.text = spec.title
            tp.font.name = _FONT_NAME
            tp.font.size = Pt(24)
            tp.font.bold = True
            tp.font.color.rgb = _rgb(palette["primary"])
    else:
        _add_header(slide, spec.title, page_num, total_pages, palette, slide_w=slide_w, sx=sx, sy=sy)
        content_top = 1.32 * sy

    has_footer_takeaway = bool(spec.takeaway) and spec.layout != "summary"
    content_bottom = slide_h - (1.05 * sy if has_footer_takeaway else 0.42 * sy)
    content_h = max(2.8, content_bottom - content_top)
    margin_x = 0.68 * sx
    usable_w = slide_w - 2 * margin_x

    if spec.layout == "agenda":
        items = spec.bullets[:6]
        cols = 2
        gap_x = 0.45 * sx
        gap_y = 0.28 * sy
        card_w = (usable_w - gap_x) / cols
        rows_cnt = max(1, (len(items) + 1) // 2)
        card_h = min(1.45 * sy, (content_h - gap_y * max(0, rows_cnt - 1)) / rows_cnt)
        for idx, text in enumerate(items):
            col = idx % 2
            row = idx // 2
            card_left = margin_x + col * (card_w + gap_x)
            card_top = content_top + 0.1 * sy + row * (card_h + gap_y)
            card = slide.shapes.add_shape(
                MSO_SHAPE.ROUNDED_RECTANGLE, Inches(card_left), Inches(card_top), Inches(card_w), Inches(card_h)
            )
            card.fill.solid()
            card.fill.fore_color.rgb = _rgb(palette["card_bg"])
            card.line.color.rgb = _rgb(palette["border"])
            ctf = card.text_frame
            ctf.word_wrap = True
            ctf.vertical_anchor = MSO_ANCHOR.MIDDLE
            cp = ctf.paragraphs[0]
            _add_rich_runs(cp, f"**0{idx + 1}**   {text}", font_size=16, color=palette["primary"])

    elif spec.layout == "metrics_cards":
        cards = spec.metrics[:4]
        n = max(1, len(cards))
        gap_x = 0.35 * sx
        card_w = (usable_w - gap_x * (n - 1)) / n
        card_h = min(2.8 * sy, content_h * 0.56)
        card_top = content_top + 0.15 * sy
        for idx, m in enumerate(cards):
            cx = margin_x + idx * (card_w + gap_x)
            card = slide.shapes.add_shape(
                MSO_SHAPE.ROUNDED_RECTANGLE, Inches(cx), Inches(card_top), Inches(card_w), Inches(card_h)
            )
            card.fill.solid()
            card.fill.fore_color.rgb = _rgb(palette["card_bg"])
            card.line.color.rgb = _rgb(palette["border"])

            accent_bar = slide.shapes.add_shape(
                MSO_SHAPE.RECTANGLE, Inches(cx + 0.08), Inches(card_top + 0.06), Inches(card_w - 0.16), Inches(0.08)
            )
            accent_bar.fill.solid()
            accent_bar.fill.fore_color.rgb = _rgb(palette["accent"])
            accent_bar.line.fill.background()

            val_box = slide.shapes.add_textbox(Inches(cx + 0.2), Inches(card_top + 0.45 * sy), Inches(card_w - 0.4), Inches(0.95 * sy))
            vtf = val_box.text_frame
            vtf.word_wrap = True
            vp = vtf.paragraphs[0]
            vp.text = m.get("value") or "-"
            vp.alignment = PP_ALIGN.CENTER
            vp.font.name = _FONT_NAME
            vp.font.size = Pt(30 if n <= 3 else 26)
            vp.font.bold = True
            vp.font.color.rgb = _rgb(palette["primary"])

            lbl_box = slide.shapes.add_textbox(Inches(cx + 0.18), Inches(card_top + 1.45 * sy), Inches(card_w - 0.36), Inches(0.75 * sy))
            ltf = lbl_box.text_frame
            ltf.word_wrap = True
            lp = ltf.paragraphs[0]
            lp.text = m.get("label") or ""
            lp.alignment = PP_ALIGN.CENTER
            lp.font.name = _FONT_NAME
            lp.font.size = Pt(14)
            lp.font.bold = True
            lp.font.color.rgb = _rgb(palette["text"])
            if m.get("delta"):
                dp = ltf.add_paragraph()
                dp.text = m["delta"]
                dp.alignment = PP_ALIGN.CENTER
                dp.font.name = _FONT_NAME
                dp.font.size = Pt(12)
                dp.font.color.rgb = _rgb(palette["accent"])
        if spec.bullets:
            _add_bullets(
                slide,
                spec.bullets[:3],
                left=margin_x,
                top=card_top + card_h + 0.25 * sy,
                width=usable_w,
                height=max(1.2, content_bottom - (card_top + card_h + 0.25 * sy)),
                palette=palette,
                font_size=15,
            )

    elif spec.layout == "comparison_table":
        headers = spec.table_headers
        rows = spec.table_rows[:8]
        col_cnt = max(1, len(headers), max((len(r) for r in rows), default=1))
        row_cnt = 1 + len(rows)
        tbl_h = min(content_h * 0.86, max(1.8, row_cnt * 0.54 * sy))
        tbl_shape = slide.shapes.add_table(
            row_cnt, col_cnt, Inches(margin_x), Inches(content_top + 0.12 * sy), Inches(usable_w), Inches(tbl_h)
        )
        tbl = tbl_shape.table
        for c_idx in range(col_cnt):
            cell = tbl.cell(0, c_idx)
            cell.fill.solid()
            cell.fill.fore_color.rgb = _rgb(palette["primary"])
            cell.vertical_anchor = MSO_ANCHOR.MIDDLE
            p = cell.text_frame.paragraphs[0]
            p.text = headers[c_idx] if c_idx < len(headers) else ""
            p.alignment = PP_ALIGN.CENTER if c_idx > 0 else PP_ALIGN.LEFT
            p.font.name = _FONT_NAME
            p.font.size = Pt(13)
            p.font.bold = True
            p.font.color.rgb = RGBColor(255, 255, 255)
        for r_idx, row_data in enumerate(rows, start=1):
            bg_color = palette["card_bg"] if r_idx % 2 == 1 else palette["bg"]
            is_last = r_idx == len(rows)
            for c_idx in range(col_cnt):
                cell = tbl.cell(r_idx, c_idx)
                cell.fill.solid()
                cell.fill.fore_color.rgb = _rgb(bg_color)
                cell.vertical_anchor = MSO_ANCHOR.MIDDLE
                p = cell.text_frame.paragraphs[0]
                p.text = row_data[c_idx] if c_idx < len(row_data) else ""
                p.alignment = PP_ALIGN.CENTER if c_idx > 0 else PP_ALIGN.LEFT
                p.font.name = _FONT_NAME
                p.font.size = Pt(12)
                p.font.bold = is_last or c_idx == 0
                p.font.color.rgb = _rgb(palette["primary"] if is_last else palette["text"])

    elif spec.layout == "method_pipeline":
        steps = spec.steps[:5]
        n = max(1, len(steps))
        arrow_w = 0.26 * sx
        card_w = (usable_w - arrow_w * max(0, n - 1)) / n
        card_h = min(3.4 * sy, content_h * 0.66)
        card_top = content_top + 0.18 * sy
        for idx, st in enumerate(steps):
            cx = margin_x + idx * (card_w + arrow_w)
            card = slide.shapes.add_shape(
                MSO_SHAPE.ROUNDED_RECTANGLE, Inches(cx), Inches(card_top), Inches(card_w), Inches(card_h)
            )
            card.fill.solid()
            card.fill.fore_color.rgb = _rgb(palette["card_bg"])
            card.line.color.rgb = _rgb(palette["border"])

            badge = slide.shapes.add_shape(
                MSO_SHAPE.OVAL, Inches(cx + 0.2), Inches(card_top + 0.22 * sy), Inches(0.46), Inches(0.46)
            )
            badge.fill.solid()
            badge.fill.fore_color.rgb = _rgb(palette["accent"])
            badge.line.fill.background()
            btf = badge.text_frame
            btf.vertical_anchor = MSO_ANCHOR.MIDDLE
            bp = btf.paragraphs[0]
            bp.text = str(idx + 1)
            bp.alignment = PP_ALIGN.CENTER
            bp.font.name = _FONT_NAME
            bp.font.size = Pt(14)
            bp.font.bold = True
            bp.font.color.rgb = RGBColor(255, 255, 255)

            st_box = slide.shapes.add_textbox(
                Inches(cx + 0.18), Inches(card_top + 0.82 * sy), Inches(card_w - 0.36), Inches(card_h - 0.95 * sy)
            )
            stf = st_box.text_frame
            stf.word_wrap = True
            sp = stf.paragraphs[0]
            sp.text = st.get("step") or f"Step {idx + 1}"
            sp.space_after = Pt(8)
            sp.font.name = _FONT_NAME
            sp.font.size = Pt(15 if n <= 4 else 14)
            sp.font.bold = True
            sp.font.color.rgb = _rgb(palette["primary"])
            if st.get("detail"):
                dp = stf.add_paragraph()
                _add_rich_runs(dp, st["detail"], font_size=13, color=palette["text"])

            if idx < n - 1:
                arr = slide.shapes.add_shape(
                    MSO_SHAPE.RIGHT_ARROW,
                    Inches(cx + card_w + 0.03 * sx),
                    Inches(card_top + card_h * 0.45),
                    Inches(arrow_w - 0.06 * sx),
                    Inches(0.28 * sy),
                )
                arr.fill.solid()
                arr.fill.fore_color.rgb = _rgb(palette["accent"])
                arr.line.fill.background()
        if spec.bullets:
            _add_bullets(
                slide,
                spec.bullets[:2],
                left=margin_x,
                top=card_top + card_h + 0.22 * sy,
                width=usable_w,
                height=max(1.0, content_bottom - (card_top + card_h + 0.22 * sy)),
                palette=palette,
                font_size=14,
            )

    elif spec.layout == "text_image":
        left_w = usable_w * 0.47
        right_w = usable_w * 0.50
        right_x = margin_x + left_w + usable_w * 0.03
        _add_bullets(slide, spec.bullets, left=margin_x, top=content_top + 0.12 * sy, width=left_w, height=content_h - 0.2 * sy, palette=palette, font_size=16)

        frame_h = content_h - 0.2 * sy
        frame = slide.shapes.add_shape(
            MSO_SHAPE.ROUNDED_RECTANGLE, Inches(right_x), Inches(content_top + 0.08 * sy), Inches(right_w), Inches(frame_h)
        )
        frame.fill.solid()
        frame.fill.fore_color.rgb = _rgb(palette["card_bg"])
        frame.line.color.rgb = _rgb(palette["border"])

        img_file = Path(spec.image_path) if spec.image_path else None
        if img_file is not None and img_file.is_file():
            _add_picture_fit(
                slide,
                img_file,
                left=right_x + 0.15,
                top=content_top + 0.20 * sy,
                max_width=right_w - 0.30,
                max_height=frame_h - 0.72 * sy,
            )
        if spec.image_caption:
            cap_box = slide.shapes.add_textbox(
                Inches(right_x + 0.12), Inches(content_top + frame_h - 0.45 * sy), Inches(right_w - 0.24), Inches(0.42 * sy)
            )
            ctf = cap_box.text_frame
            ctf.word_wrap = True
            cp = ctf.paragraphs[0]
            cp.text = spec.image_caption
            cp.alignment = PP_ALIGN.CENTER
            cp.font.name = _FONT_NAME
            cp.font.size = Pt(11)
            cp.font.color.rgb = _rgb(palette["muted"])

    elif spec.layout == "two_column":
        gap_x = 0.42 * sx
        col_w = (usable_w - gap_x) / 2
        columns = [
            (margin_x, spec.left_title or "维度 A", spec.left_bullets),
            (margin_x + col_w + gap_x, spec.right_title or "维度 B", spec.right_bullets),
        ]
        for left, col_title, col_bullets in columns:
            card = slide.shapes.add_shape(
                MSO_SHAPE.ROUNDED_RECTANGLE, Inches(left), Inches(content_top + 0.1 * sy), Inches(col_w), Inches(content_h - 0.2 * sy)
            )
            card.fill.solid()
            card.fill.fore_color.rgb = _rgb(palette["card_bg"])
            card.line.color.rgb = _rgb(palette["border"])

            head = slide.shapes.add_textbox(Inches(left + 0.28), Inches(content_top + 0.28 * sy), Inches(col_w - 0.56), Inches(0.5 * sy))
            htf = head.text_frame
            hp = htf.paragraphs[0]
            hp.text = col_title
            hp.font.name = _FONT_NAME
            hp.font.size = Pt(18)
            hp.font.bold = True
            hp.font.color.rgb = _rgb(palette["accent"])

            _add_bullets(slide, col_bullets, left=left + 0.28, top=content_top + 0.88 * sy, width=col_w - 0.56, height=content_h - 1.15 * sy, palette=palette, font_size=15)

    else:  # summary
        body_top = content_top + 0.1 * sy
        if spec.takeaway:
            callout = slide.shapes.add_shape(
                MSO_SHAPE.ROUNDED_RECTANGLE, Inches(margin_x), Inches(body_top), Inches(usable_w), Inches(0.95 * sy)
            )
            callout.fill.solid()
            callout.fill.fore_color.rgb = _rgb(palette["primary"])
            callout.line.fill.background()
            ctf = callout.text_frame
            ctf.word_wrap = True
            ctf.vertical_anchor = MSO_ANCHOR.MIDDLE
            cp = ctf.paragraphs[0]
            cp.text = f"核心结论：{spec.takeaway}"
            cp.font.name = _FONT_NAME
            cp.font.size = Pt(17)
            cp.font.bold = True
            cp.font.color.rgb = RGBColor(255, 255, 255)
            body_top += 1.20 * sy
        _add_bullets(slide, spec.bullets, left=margin_x + 0.1, top=body_top, width=usable_w - 0.2, height=max(1.5, content_bottom - body_top), palette=palette, font_size=17)

    if has_footer_takeaway:
        _add_takeaway_footer(
            slide,
            spec.takeaway,
            left=margin_x,
            top=slide_h - 0.85 * sy,
            width=usable_w,
            height=0.55 * sy,
            palette=palette,
        )

    if spec.speaker_notes:
        notes_slide = slide.notes_slide
        notes_slide.notes_text_frame.text = spec.speaker_notes


def build_pptx_and_script(
    deck: DeckSpec,
    *,
    pptx_path: str | Path,
    script_path: str | Path | None = None,
    template_path: str | Path | None = None,
    template_meta: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """根据受控 `DeckSpec` 生成 `.pptx` 文件与可选逐页 Markdown 讲稿（支持自定义 `.pptx` 母版）。

    参数：
        deck：演示文稿规格对象。
        pptx_path：输出 `.pptx` 文件路径。
        script_path：可选逐页讲稿 `.md` 输出路径。
        template_path：可选用户上传的 `.pptx` 模板路径；传入时保留母版与主题并清理示例页。
        template_meta：可选已解析的模板元信息字典（含 `layout_map` 与 `theme_palette`）。

    返回：
        包含输出路径与总页数的结果字典。
    """
    out_pptx = Path(pptx_path)
    out_pptx.parent.mkdir(parents=True, exist_ok=True)

    using_template = False
    layout_map: dict[str, Any] | None = None
    palette = dict(THEMES.get(deck.theme, THEMES["academic_navy"]))

    if template_path is not None and Path(template_path).is_file():
        tpl_file = Path(template_path)
        meta = template_meta or inspect_pptx_template(tpl_file)
        prs = Presentation(str(tpl_file))
        _clear_existing_slides(prs)
        using_template = True
        layout_map = dict(meta.get("layout_map") or {})
        raw_tpl_palette = meta.get("theme_palette") or {}
        for k, v in raw_tpl_palette.items():
            if isinstance(v, (list, tuple)) and len(v) == 3:
                palette[k] = (int(v[0]), int(v[1]), int(v[2]))
    else:
        prs = Presentation()
        prs.slide_width = Inches(13.333)
        prs.slide_height = Inches(7.5)

    total = len(deck.slides)
    for idx, spec in enumerate(deck.slides, start=1):
        _render_slide(
            prs,
            spec,
            page_num=idx,
            total_pages=total,
            palette=palette,
            audience=deck.audience,
            using_template=using_template,
            layout_map=layout_map,
        )
    prs.save(str(out_pptx))

    out_script_str: str | None = None
    if script_path is not None:
        out_script = Path(script_path)
        out_script.parent.mkdir(parents=True, exist_ok=True)
        lines = [f"# {deck.title} — 逐页讲稿\n"]
        for idx, spec in enumerate(deck.slides, start=1):
            lines.append(f"## 第 {idx} 页：{spec.title}（{spec.layout}）")
            lines.append(spec.speaker_notes or "（本页暂无演讲备注）")
            lines.append("")
        out_script.write_text("\n".join(lines), encoding="utf-8")
        out_script_str = str(out_script)

    return {
        "pptx_path": str(out_pptx),
        "script_path": out_script_str,
        "slide_count": total,
        "theme": deck.theme,
        "used_template": using_template,
    }

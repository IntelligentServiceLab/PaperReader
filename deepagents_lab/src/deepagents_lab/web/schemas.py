"""Web API 统一 Pydantic 请求/响应契约模型。"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


class RegionPayload(BaseModel):
    """前端传入的统一 0–1000 归一化选区坐标。"""

    pdf_page: int = Field(ge=1)
    bbox: tuple[float, float, float, float]


class UserImagePayload(BaseModel):
    """前端上传的用户截图载荷（Base64 Data URL 格式）。"""

    data_url: str
    name: str = ""


class RegionCropsPayload(BaseModel):
    """前端按选区重渲染裁剪的独立图像载荷（与 user_images 正交，不占 3 张贴图配额）。"""

    focus: UserImagePayload | None = None
    context: UserImagePayload | None = None


class RegionAttachmentPayload(BaseModel):
    """单个多选区联合提问附件载荷（A45：单轮最多 4 个选区、其中最多 3 张局部裁图）。"""

    pdf_page: int = Field(ge=1)
    bbox: tuple[float, float, float, float]
    selected_text: str = ""
    crop_focus: UserImagePayload | None = None


class AskRequest(BaseModel):
    """统一多模态科研问答请求体。"""

    question: str = ""
    # 最多 3 张；由路由层 validate_and_decode_user_images 统一返回 HTTP 400 中文提示。
    images: list[UserImagePayload] = Field(default_factory=list)
    region: RegionPayload | None = None
    # 多选区联合提问数组（与旧单数 region 并存以保持 100% 向后兼容）。
    regions: list[RegionAttachmentPayload] = Field(default_factory=list)
    region_crops: RegionCropsPayload | None = None
    selected_text: str = ""
    note: str = ""
    # 默认 True 保向后兼容；新统一对话前端显式传 False，使选区提问直接走统一 Thread 而不钉永久标签。
    pin_annotation: bool = True
    annotation_id: str | None = None
    thread_id: str | None = None
    max_steps: int | None = Field(default=None, ge=1, le=20)
    max_images: int | None = Field(default=None, ge=0, le=20)
    max_parents: int | None = Field(default=None, ge=0, le=20)
    max_tool_calls: int | None = Field(default=None, ge=1, le=50)


class UpdateThreadRequest(BaseModel):
    """会话重命名请求体。"""

    title: str = Field(min_length=1, max_length=120)


class QuickTranslateRequest(BaseModel):
    """无状态轻量划词快译请求体。"""

    text: str = Field(min_length=1, max_length=4000)
    target_lang: str = Field(default="zh-CN", max_length=32)
    context_hint: str = Field(default="", max_length=300)


class OrganizeNoteRequest(BaseModel):
    """无状态精读笔记 AI 梳理整理预览请求体。"""

    existing_note: str = Field(default="", max_length=50000)
    incoming_content: str = Field(min_length=1, max_length=30000)
    question_context: str = Field(default="", max_length=2000)
    mode: Literal["merge_dedup", "bullet_summary", "preserve_math"] = "merge_dedup"
    custom_instruction: str = Field(default="", max_length=300)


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
    # 单块重试专用：为 True 时允许用户按需强制翻译默认跳过的 code 块
    force: bool = False


class PptGenerateRequest(BaseModel):
    """科研论文自迭代 PPT 生成请求体。"""

    title: str = ""
    audience: str = "学术组会"
    scenes: list[str] | None = None
    template_id: str | None = None
    slide_count_hint: int = Field(default=7, ge=3, le=20)
    max_refines: int = Field(default=2, ge=0, le=5)
    auto_propose_rules: bool = True


class PptFeedbackRequest(BaseModel):
    """PPT 自然语言反馈与候选规则提炼请求体。"""

    feedback: str
    is_negative: bool = True
    use_llm: bool = True


class PptOutcomeRequest(BaseModel):
    """PPT 显式用户规则归因请求体（helpful=False 时必须显式指定 target_rule_ids）。"""

    helpful: bool
    target_rule_ids: list[str] | None = None
    reason: str = ""


class PptApproveRuleRequest(BaseModel):
    """半自动采纳候选规则请求体。"""

    tier: str | None = None
    note: str = ""


class PptSetTierRequest(BaseModel):
    """调整规则层级（pinned / contextual）请求体。"""

    tier: str
    note: str = ""


class PptConsolidateRequest(BaseModel):
    """睡眠期压缩控容（预览或落库）请求体。"""

    apply: bool = False
    min_active_rules: int = Field(default=4, ge=2, le=50)

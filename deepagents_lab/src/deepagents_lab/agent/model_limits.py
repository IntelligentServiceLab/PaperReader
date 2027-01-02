"""模型上下文窗口上限识别、Token 粗估与纪元压缩水位线计算工具。

采用企业级 4 层瀑布流解析策略（用户显式覆盖 -> 网关/模型元数据探测 -> 内置模型目录 -> 默认 128k 兜底），
并在运行期提供 `context_length_exceeded` 报错解析，用于触发自愈式压缩与重试。
"""

from __future__ import annotations

import math
import re
from typing import Any

# 未知自定义模型保守默认窗口上限（128k tokens），防止静默爆窗。
DEFAULT_CONTEXT_WINDOW_TOKENS = 131_072
# 自动压缩软水位比例（预留 15% 给输出 token、系统提示词抖动与检索证据增量）。
COMPACT_WATERMARK_RATIO = 0.85
MIN_COMPACT_THRESHOLD_TOKENS = 16_384
MAX_REASONABLE_CONTEXT_WINDOW = 2_000_000
MIN_REASONABLE_CONTEXT_WINDOW = 8_192

# 多模态单图粗估 Token（仅在尚无真实上游 prompt_tokens 时用于仪表盘兜底展示）。
_ESTIMATED_TOKENS_PER_IMAGE = 1_200
_CJK_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]")

# 内置精简模型规格目录（按前缀长度降序匹配，覆盖主流 OpenAI 兼容模型）。
MODEL_CONTEXT_REGISTRY: tuple[tuple[str, int], ...] = (
    # OpenAI 系列
    ("gpt-5", 400_000),
    ("gpt-4.1", 1_047_576),
    ("gpt-4o", 128_000),
    ("gpt-4-turbo", 128_000),
    ("gpt-4-32k", 32_768),
    ("gpt-3.5-turbo", 16_385),
    ("o4-mini", 200_000),
    ("o3-mini", 200_000),
    ("o3", 200_000),
    ("o1-mini", 128_000),
    ("o1", 200_000),
    # Anthropic Claude 系列
    ("claude-sonnet-4", 200_000),
    ("claude-opus-4", 200_000),
    ("claude-3-7-sonnet", 200_000),
    ("claude-3.7-sonnet", 200_000),
    ("claude-3-5-sonnet", 200_000),
    ("claude-3.5-sonnet", 200_000),
    ("claude-3-5-haiku", 200_000),
    ("claude-3.5-haiku", 200_000),
    ("claude-3", 200_000),
    # Google Gemini 系列
    ("gemini-2.5", 1_048_576),
    ("gemini-2.0", 1_048_576),
    ("gemini-1.5-pro", 2_097_152),
    ("gemini-1.5-flash", 1_048_576),
    # 通义千问 Qwen 系列
    ("qwen3-vl-plus", 262_144),
    ("qwen3-vl-flash", 262_144),
    ("qwen3-vl", 262_144),
    ("qwen3-max", 262_144),
    ("qwen3-plus", 131_072),
    ("qwen3", 131_072),
    ("qwen2.5-vl", 131_072),
    ("qwen-vl-max", 131_072),
    ("qwen-vl-plus", 131_072),
    ("qwen-long", 1_000_000),
    ("qwen-max", 131_072),
    ("qwen-plus", 131_072),
    ("qwen-turbo", 131_072),
    ("qvq", 131_072),
    # DeepSeek 系列
    ("deepseek-reasoner", 131_072),
    ("deepseek-chat", 131_072),
    ("deepseek-v3", 131_072),
    ("deepseek-r1", 131_072),
    # 智谱 GLM 系列
    ("glm-4.5v", 65_536),
    ("glm-4.5", 131_072),
    ("glm-4v", 65_536),
    ("glm-4", 131_072),
    # Moonshot Kimi / 豆包等
    ("kimi-k2.5", 262_144),
    ("kimi-k2", 131_072),
    ("moonshot-v1-128k", 131_072),
    ("moonshot-v1-32k", 32_768),
    ("moonshot-v1-8k", 8_192),
    ("doubao-1-5", 131_072),
    ("doubao-seed", 262_144),
)

_CONTEXT_LIMIT_ERROR_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(
        r"maximum context length is\s*(\d{4,7})\s*tokens?",
        re.IGNORECASE,
    ),
    re.compile(
        r"context\s*(?:length|window|limit)\s*(?:of|is|exceeded\s*\()\s*(\d{4,7})",
        re.IGNORECASE,
    ),
    re.compile(
        r"input\s+tokens?\s*\(\d+\)\s*exceeds?\s*(?:the\s*)?(?:limit|max(?:imum)?)\s*(?:of\s*)?(\d{4,7})",
        re.IGNORECASE,
    ),
    re.compile(
        r"prompt\s+is\s+too\s+long:\s*\d+\s*tokens?\s*>\s*(\d{4,7})",
        re.IGNORECASE,
    ),
)

_CONTEXT_OVERFLOW_KEYWORDS = (
    "context_length_exceeded",
    "maximum context length",
    "context window",
    "prompt is too long",
    "input length",
    "token limit",
    "too many tokens",
    "range of input length",
)


def normalize_context_window(value: Any) -> int | None:
    """将输入值规范化为合法范围内的上下文窗口整数；非法时返回 None。"""
    if value is None or isinstance(value, bool):
        return None
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return None
    if parsed < MIN_REASONABLE_CONTEXT_WINDOW or parsed > MAX_REASONABLE_CONTEXT_WINDOW:
        return None
    return parsed


def resolve_context_window_from_registry(model_name: str | None) -> tuple[int, str]:
    """根据模型名称匹配内置规格目录；未命中时返回默认 128k 兜底。

    返回：
        `(context_window_tokens, source)`，其中 `source` 为 `"registry"` 或 `"default"`。
    """
    cleaned = (model_name or "").strip().lower()
    if cleaned:
        # 剥离常见网关命名空间前缀（如 `openai/gpt-4o`、`anthropic/claude-sonnet-4`）
        tail = cleaned.rsplit("/", 1)[-1]
        for candidate in (tail, cleaned):
            for prefix, limit in MODEL_CONTEXT_REGISTRY:
                if candidate == prefix or candidate.startswith(prefix):
                    return limit, "registry"
    return DEFAULT_CONTEXT_WINDOW_TOKENS, "default"


def resolve_effective_context_window(
    *,
    explicit_tokens: int | None = None,
    explicit_source: str | None = None,
    model_name: str | None = None,
) -> tuple[int, str]:
    """解析当前请求实际生效的模型上下文窗口上限及来源标签。"""
    normalized = normalize_context_window(explicit_tokens)
    if normalized is not None:
        source = (explicit_source or "user").strip().lower()
        if source not in ("user", "api", "registry", "default", "error"):
            source = "user"
        return normalized, source
    return resolve_context_window_from_registry(model_name)


def compute_compact_threshold(
    context_window_tokens: int,
    *,
    ratio: float = COMPACT_WATERMARK_RATIO,
) -> int:
    """按窗口上限比例计算自动压缩软水位（保留 15% 输出与检索缓冲区）。"""
    window = normalize_context_window(context_window_tokens) or DEFAULT_CONTEXT_WINDOW_TOKENS
    effective_ratio = min(0.95, max(0.5, float(ratio)))
    raw = int(round(window * effective_ratio))
    # 小窗口场景严禁让下限超过窗口自身，保留缓冲区且严格小于 window。
    floor = min(MIN_COMPACT_THRESHOLD_TOKENS, max(1, int(window * 0.75)))
    return max(floor, min(window - 1, raw))


def is_context_overflow_error(exc: Exception) -> bool:
    """判断异常是否属于上游模型上下文窗口超限错误。"""
    text = str(exc or "").lower()
    if any(keyword in text for keyword in _CONTEXT_OVERFLOW_KEYWORDS):
        return True
    return extract_context_limit_from_error(exc) is not None


def extract_context_limit_from_error(exc: Exception) -> int | None:
    """尝试从上游 `context_length_exceeded` 报错文本中提取真实窗口上限。"""
    text = str(exc or "")
    for pattern in _CONTEXT_LIMIT_ERROR_PATTERNS:
        match = pattern.search(text)
        if not match:
            continue
        limit = normalize_context_window(match.group(1))
        if limit is not None:
            return limit
    return None


def estimate_text_tokens(text: str) -> int:
    """轻量零依赖文本 Token 粗估（仅用于尚无真实上游 usage 时的兜底显示）。"""
    if not text:
        return 0
    cjk_count = len(_CJK_RE.findall(text))
    other_count = len(text) - cjk_count
    # 中文经验值约 1.5 token/字，英文/符号约 0.28 token/字符（≈ 3.6 chars/token）。
    return max(1, int(math.ceil(cjk_count * 1.5 + other_count * 0.28)))


def estimate_epoch_context_tokens(epoch_state: dict[str, Any] | None) -> int:
    """在 `last_prompt_tokens` 缺失或刚完成压缩时，粗估当前活跃纪元的上下文大小。"""
    if not epoch_state:
        return 0
    total = 0
    for msg in epoch_state.get("messages") or []:
        if not isinstance(msg, dict):
            continue
        total += estimate_text_tokens(str(msg.get("text") or "")) + 8
        imgs = msg.get("images") or []
        if isinstance(imgs, list):
            total += len(imgs) * _ESTIMATED_TOKENS_PER_IMAGE
    if total == 0:
        summary = str(epoch_state.get("summary") or "").strip()
        if summary:
            total += estimate_text_tokens(summary)
    return total


def build_context_status(
    epoch_state: dict[str, Any] | None,
    *,
    context_window_tokens: int | None = None,
    context_window_source: str | None = None,
    max_images: int = 12,
    compacted_this_turn: bool = False,
) -> dict[str, Any]:
    """构造返回给网关与前端圆环仪表盘的统一 `context_status` 状态快照。"""
    ep = epoch_state or {}
    # 若运行时曾从报错中探测出更精准的真实窗口，优先采用该值。
    detected_window = normalize_context_window(ep.get("detected_context_window"))
    if detected_window is not None:
        window = detected_window
        source = "error"
    else:
        window = normalize_context_window(context_window_tokens) or DEFAULT_CONTEXT_WINDOW_TOKENS
        source = (context_window_source or "default").strip().lower()
        if source not in ("user", "api", "registry", "default", "error"):
            source = "default"

    raw_prompt_tokens = int(ep.get("last_prompt_tokens") or 0)
    if raw_prompt_tokens > 0:
        used_tokens = raw_prompt_tokens
        is_estimated = False
    else:
        used_tokens = estimate_epoch_context_tokens(ep)
        is_estimated = used_tokens > 0

    epoch_index = max(1, int(ep.get("epoch_index") or 1))
    image_count = max(0, int(ep.get("image_count") or 0))
    threshold = compute_compact_threshold(window)
    ratio = round(min(1.0, used_tokens / window), 4) if window > 0 else 0.0

    return {
        "context_tokens": used_tokens,
        "context_window_tokens": window,
        "context_window_source": source,
        "context_usage_ratio": ratio,
        "compact_threshold_tokens": threshold,
        "is_estimated": is_estimated,
        "epoch_index": epoch_index,
        "is_compacted": bool(compacted_this_turn or epoch_index > 1),
        "compacted_this_turn": bool(compacted_this_turn),
        "image_count": image_count,
        "max_images": max(1, int(max_images)),
    }

"""统一 LLM 响应校验与错误归一化层。

为问答 Agent、视觉对象增强与论文全文翻译提供单一真相源的：
1. 非标准上游响应防御（严防第三方中转站返回纯字符串/HTML/空 choices dict 触发裸 AttributeError 或流式逐字误判）；
2. 异常分类与归一化（优先解析 Retry-After / x-should-retry，拆分 429 配额耗尽与限流，脱敏保留原始摘要）。
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
import json
import logging
import math
import re
from typing import Any
from urllib.parse import urlsplit

from openai import (
    APIConnectionError,
    APITimeoutError,
    InternalServerError,
    RateLimitError,
)

from .llm_compat import is_vision_unsupported_error

_DEFAULT_INVALID_RESPONSE_MESSAGE = (
    "上游接口返回了非标准响应，请检查 Base URL、中转站状态或当前模型是否支持多模态输入"
)
_QUOTA_KEYWORDS = (
    "quota",
    "balance",
    "credit",
    "insufficient",
    "余额",
    "欠费",
    "额度",
)
_TRANSIENT_TRANSPORT_MODULES = {"httpx", "httpx2", "httpcore", "httpcore2"}
_TRANSIENT_TRANSPORT_NAMES = {
    "TimeoutException",
    "ConnectTimeout",
    "ReadTimeout",
    "WriteTimeout",
    "PoolTimeout",
    "NetworkError",
    "ConnectError",
    "ReadError",
    "WriteError",
    "RemoteProtocolError",
    "ProtocolError",
    "ProxyError",
}
_TRANSIENT_SDK_NAMES = {
    "APIConnectionError",
    "APITimeoutError",
    "InternalServerError",
}
_SECRET_PATTERNS = (
    re.compile(r"(?i)\bbearer\s+[a-z0-9._\-]{6,}"),
    re.compile(r"\bsk-[a-zA-Z0-9_\-]{6,}"),
    re.compile(r"(?i)(api[_-]?key\s*[:=]\s*['\"]?)([^\s'\",;}]{6,})"),
)
_RAW_PREVIEW_MAX_LEN = 200
_RAW_DETAIL_MAX_LEN = 160
_LOG_BODY_MAX_LEN = 4096

logger = logging.getLogger(__name__)


def _redact_secrets(text: str) -> str:
    """脱敏可能混入上游错误报文中的 API Key / Bearer Token。"""
    cleaned = text or ""
    cleaned = _SECRET_PATTERNS[0].sub("Bearer ***", cleaned)
    cleaned = _SECRET_PATTERNS[1].sub("sk-***", cleaned)
    cleaned = _SECRET_PATTERNS[2].sub(r"\1***", cleaned)
    return cleaned


def _compact_preview(raw: Any, max_len: int = _RAW_PREVIEW_MAX_LEN) -> str:
    """将任意响应或错误对象安全序列化为单行脱敏预览并截断。"""
    if raw is None:
        return ""
    if isinstance(raw, (bytes, bytearray)):
        text = raw.decode("utf-8", errors="replace")
    elif isinstance(raw, str):
        text = raw
    elif isinstance(raw, (dict, list)):
        try:
            text = json.dumps(raw, ensure_ascii=False)
        except Exception:
            text = repr(raw)
    else:
        text = str(raw)
    text = re.sub(r"\s+", " ", _redact_secrets(text)).strip()
    if len(text) > max_len:
        return text[: max_len - 1] + "…"
    return text


def _extract_text_from_content(content: Any) -> str:
    """兼容 OpenAI 字符串或分段 list[dict] 格式提取纯文本 content。"""
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict):
                txt = item.get("text")
                if isinstance(txt, str):
                    parts.append(txt)
            else:
                txt = getattr(item, "text", None)
                if isinstance(txt, str):
                    parts.append(txt)
        return "".join(parts)
    return str(content)


class LlmInvalidResponseError(RuntimeError):
    """上游模型接口返回了非标准或残缺响应结构（如纯字符串、HTML 或空 choices）。"""

    def __init__(
        self,
        message: str = _DEFAULT_INVALID_RESPONSE_MESSAGE,
        *,
        raw_preview: str = "",
    ) -> None:
        self.user_message = (message or _DEFAULT_INVALID_RESPONSE_MESSAGE).strip()
        self.log_preview = _compact_preview(raw_preview, max_len=_LOG_BODY_MAX_LEN)
        self.raw_preview = _compact_preview(raw_preview, max_len=_RAW_PREVIEW_MAX_LEN)
        full = (
            f"{self.user_message}（{self.raw_preview}）"
            if self.raw_preview
            else self.user_message
        )
        super().__init__(full)


class LlmFinishReasonError(RuntimeError):
    """上游模型返回了非正常结束原因（如 length 截断、content_filter 安全拦截或空内容）。"""

    def __init__(self, finish_reason: str | None = None, *, empty: bool = False) -> None:
        reason = (finish_reason or "").strip().lower()
        self.finish_reason = reason
        if empty:
            self.code = "empty_response"
            self.user_message = "模型未返回有效内容，请重试或更换模型"
        elif reason == "length":
            self.code = "output_truncated"
            self.user_message = "模型输出达到长度上限被截断，请缩小问题范围或切换支持更长输出的模型"
        elif reason == "content_filter":
            self.code = "content_filtered"
            self.user_message = "当前请求或模型回复触发上游安全审核策略，请调整提问表述后重试"
        else:
            self.code = "incomplete_response"
            label = finish_reason or "unknown"
            self.user_message = f"模型回答未正常结束（原因：{label}），请稍后重试"
        super().__init__(self.user_message)


def extract_first_choice(response: Any) -> tuple[str, str | None]:
    """安全校验并提取首个 choice 的文本内容与 `finish_reason`。

    参数：
        response：OpenAI SDK 响应对象或兼容 dict。

    返回：
        `(content_text, finish_reason)` 二元组。

    异常：
        当响应为 `str`/`bytes`/非法 `dict` 或缺少非空 `choices`/`message` 时抛出 `LlmInvalidResponseError`。
    """
    if response is None or isinstance(response, (str, bytes, bytearray)):
        raise LlmInvalidResponseError(raw_preview=_compact_preview(response))

    if isinstance(response, dict):
        choices = response.get("choices")
        if not isinstance(choices, (list, tuple)) or not choices:
            raise LlmInvalidResponseError(raw_preview=_compact_preview(response))
        first = choices[0]
        if not isinstance(first, dict):
            raise LlmInvalidResponseError(raw_preview=_compact_preview(response))
        message = first.get("message")
        if not isinstance(message, dict):
            raise LlmInvalidResponseError(raw_preview=_compact_preview(response))
        content = _extract_text_from_content(message.get("content"))
        raw_reason = first.get("finish_reason")
        finish_reason = str(raw_reason) if raw_reason is not None else None
        return content, finish_reason

    choices = getattr(response, "choices", None)
    if not isinstance(choices, (list, tuple)) or not choices:
        raise LlmInvalidResponseError(raw_preview=_compact_preview(response))
    first = choices[0]
    message = getattr(first, "message", None)
    if message is None:
        raise LlmInvalidResponseError(raw_preview=_compact_preview(response))
    if isinstance(message, dict):
        content = _extract_text_from_content(message.get("content"))
    else:
        content = _extract_text_from_content(getattr(message, "content", None))
    raw_reason = getattr(first, "finish_reason", None)
    finish_reason = str(raw_reason) if raw_reason is not None else None
    return content, finish_reason


def extract_first_choice_content(response: Any) -> str:
    """安全提取首个 choice 的去首尾空白文本内容。"""
    content, _finish_reason = extract_first_choice(response)
    return content.strip()


def validate_stream_response(stream: Any) -> Any:
    """校验 `stream=True` 调用返回值确为可迭代事件流对象。

    防御第三方中转站直接返回纯字符串、HTML 错误页或 dict 导致逐字符迭代误报“模型返回了空回答”。
    """
    if stream is None or isinstance(stream, (str, bytes, bytearray, dict)):
        raise LlmInvalidResponseError(raw_preview=_compact_preview(stream))
    if not isinstance(stream, Iterable):
        raise LlmInvalidResponseError(raw_preview=_compact_preview(stream))
    return stream


@dataclass(frozen=True)
class NormalizedLlmError:
    """归一化后的 LLM 调用错误信息，供重试调度、SQLite 落盘与前端展示统一消费。"""

    code: str
    http_status: int
    retryable: bool
    retry_after_sec: float | None
    user_message: str
    raw_detail: str = ""

    def format_user_detail(self) -> str:
        """拼装面向用户的可读中文报错文案，并附带截断脱敏后的原始摘要。"""
        if self.raw_detail:
            return f"{self.user_message}（{self.raw_detail}）"
        return self.user_message


def _get_header_ci(headers: Any, name: str) -> str | None:
    """从响应头映射中大小写不敏感地读取指定头值。"""
    if headers is None:
        return None
    target = name.lower()
    if hasattr(headers, "get"):
        direct = headers.get(name)
        if direct is not None:
            return str(direct).strip()
        lower = headers.get(target)
        if lower is not None:
            return str(lower).strip()
    if hasattr(headers, "items"):
        try:
            for k, v in headers.items():
                if str(k).lower() == target and v is not None:
                    return str(v).strip()
        except Exception:
            return None
    return None


def _parse_retry_after_seconds(raw_value: str | None) -> float | None:
    """解析 Retry-After 秒数（支持整数/浮点秒，忽略 HTTP-date 或非法值）。"""
    if not raw_value:
        return None
    try:
        val = float(raw_value.strip())
    except ValueError:
        return None
    if not math.isfinite(val) or val < 0:
        return None
    return val


def _extract_status_code(exc: Exception) -> int | None:
    """从异常实例或其 `response` 对象中安全提取 HTTP 状态码。"""
    raw = getattr(exc, "status_code", None)
    if raw is None:
        response = getattr(exc, "response", None)
        raw = getattr(response, "status_code", None)
    if isinstance(raw, bool) or raw is None:
        return None
    try:
        code = int(raw)
    except (TypeError, ValueError):
        return None
    return code if 100 <= code <= 599 else None


def _extract_error_body_text(exc: Exception) -> str:
    """提取异常体中的上游错误文本（优先 error.message / message / detail）。"""
    body = getattr(exc, "body", None)
    if isinstance(body, dict):
        err_obj = body.get("error")
        if isinstance(err_obj, dict):
            parts = [
                str(err_obj.get(k) or "").strip()
                for k in ("code", "type", "message")
                if err_obj.get(k)
            ]
            if parts:
                return " | ".join(parts)
        for key in ("detail", "message", "error"):
            val = body.get(key)
            if isinstance(val, str) and val.strip():
                return val.strip()
        return _compact_preview(body, max_len=_RAW_DETAIL_MAX_LEN)
    if isinstance(body, (str, bytes, bytearray)) and body:
        return _compact_preview(body, max_len=_RAW_DETAIL_MAX_LEN)
    return _compact_preview(str(exc), max_len=_RAW_DETAIL_MAX_LEN)


def _is_transient_transport_error(exc: Exception) -> bool:
    """识别未被 OpenAI SDK 统一包装的 httpx/httpx2/httpcore/httpcore2 传输抖动异常。"""
    if isinstance(exc, (APITimeoutError, APIConnectionError, InternalServerError, TimeoutError, ConnectionError)):
        return True
    if type(exc).__name__ in _TRANSIENT_SDK_NAMES:
        return True
    for base in type(exc).__mro__:
        module = str(getattr(base, "__module__", "")).split(".")[0]
        if module in _TRANSIENT_TRANSPORT_MODULES and base.__name__ in _TRANSIENT_TRANSPORT_NAMES:
            return True
    return False


def classify_llm_error(exc: Exception) -> NormalizedLlmError:
    """将任意 LLM 调用异常归一化为包含可读中文提示、精准状态码与重试语义的结构化对象。"""
    if isinstance(exc, LlmFinishReasonError):
        return NormalizedLlmError(
            code=exc.code,
            http_status=502,
            retryable=False,
            retry_after_sec=None,
            user_message=exc.user_message,
            raw_detail=f"finish_reason={exc.finish_reason}" if exc.finish_reason else "",
        )

    if isinstance(exc, LlmInvalidResponseError):
        return NormalizedLlmError(
            code="invalid_response",
            http_status=502,
            retryable=False,
            retry_after_sec=None,
            user_message=exc.user_message,
            raw_detail=_compact_preview(exc.raw_preview, max_len=_RAW_DETAIL_MAX_LEN),
        )

    response = getattr(exc, "response", None)
    headers = getattr(response, "headers", None)
    retry_after_sec = _parse_retry_after_seconds(_get_header_ci(headers, "Retry-After"))
    should_retry_hdr = _get_header_ci(headers, "x-should-retry")
    force_no_retry = should_retry_hdr is not None and should_retry_hdr.lower() == "false"

    status = _extract_status_code(exc)
    body_text = _extract_error_body_text(exc)
    combined_lower = f"{exc} {getattr(exc, 'body', '') or ''}".lower()

    if status is not None:
        raw_detail = f"HTTP {status}: {body_text}" if body_text else f"HTTP {status}"
    else:
        raw_detail = body_text or type(exc).__name__
    raw_detail = _compact_preview(raw_detail, max_len=_RAW_DETAIL_MAX_LEN)

    if status == 429 or isinstance(exc, RateLimitError) or type(exc).__name__ == "RateLimitError":
        if any(kw in combined_lower for kw in _QUOTA_KEYWORDS):
            return NormalizedLlmError(
                code="quota_exhausted",
                http_status=429,
                retryable=False,
                retry_after_sec=None,
                user_message="API 账户余额或配额已用尽，请充值或更换 API Key",
                raw_detail=raw_detail,
            )
        return NormalizedLlmError(
            code="rate_limited",
            http_status=429,
            retryable=not force_no_retry,
            retry_after_sec=retry_after_sec,
            user_message="上游接口触发频率或并发限流，请稍后重试或降低并发",
            raw_detail=raw_detail,
        )

    if status == 401:
        return NormalizedLlmError(
            code="auth_error",
            http_status=401,
            retryable=False,
            retry_after_sec=None,
            user_message="API Key 无效或已过期，请在「AI 配置」中核对",
            raw_detail=raw_detail,
        )
    if status == 402:
        return NormalizedLlmError(
            code="quota_exhausted",
            http_status=402,
            retryable=False,
            retry_after_sec=None,
            user_message="API 账户余额不足，请充值或更换 API Key",
            raw_detail=raw_detail,
        )
    if status == 403:
        return NormalizedLlmError(
            code="permission_denied",
            http_status=403,
            retryable=False,
            retry_after_sec=None,
            user_message="当前 API Key 无权访问该模型，请检查模型开通状态或权限",
            raw_detail=raw_detail,
        )
    if status == 404:
        return NormalizedLlmError(
            code="model_not_found",
            http_status=404,
            retryable=False,
            retry_after_sec=None,
            user_message="模型名称或 Base URL 路径有误，请在「AI 配置」中检查",
            raw_detail=raw_detail,
        )
    if status in (400, 422):
        if is_vision_unsupported_error(exc):
            return NormalizedLlmError(
                code="vision_unsupported",
                http_status=400,
                retryable=False,
                retry_after_sec=None,
                user_message=(
                    "当前配置的模型不支持图片/视觉输入，请切换为多模态模型（如 qwen3-vl-plus、gpt-4o）"
                ),
                raw_detail=raw_detail,
            )
        return NormalizedLlmError(
            code="bad_request",
            http_status=400,
            retryable=False,
            retry_after_sec=None,
            user_message="上游模型接口拒绝了本次请求参数，请检查模型配置或稍后重试",
            raw_detail=raw_detail,
        )
    if (status is not None and 500 <= status < 600) or _is_transient_transport_error(exc):
        return NormalizedLlmError(
            code="upstream_transient",
            http_status=502,
            retryable=not force_no_retry,
            retry_after_sec=retry_after_sec,
            user_message="上游模型服务暂时波动或超时，请稍后重试",
            raw_detail=raw_detail,
        )

    return NormalizedLlmError(
        code="llm_error",
        http_status=502,
        retryable=False,
        retry_after_sec=None,
        user_message="调用上游模型失败，请稍后重试或检查 AI 配置",
        raw_detail=raw_detail,
    )


def _extract_host_safe(exc: Exception, base_url: str | None = None) -> str:
    """安全提取上游 URL 的主机名，绝不含路径、查询参数或凭据。"""
    if base_url:
        try:
            host = urlsplit(str(base_url).strip()).hostname
            if host:
                return host
        except Exception:
            pass
    for candidate in (
        getattr(getattr(exc, "response", None), "request", None),
        getattr(exc, "request", None),
    ):
        url_obj = getattr(candidate, "url", None)
        if url_obj is None:
            continue
        try:
            host = getattr(url_obj, "host", None) or urlsplit(str(url_obj)).hostname
            if host:
                return str(host)
        except Exception:
            continue
    return "-"


def _extract_request_id(headers: Any) -> str:
    """从响应头中提取上游 request-id 便于对账排查。"""
    for name in ("x-request-id", "request-id", "x-oneapi-request-id"):
        val = _get_header_ci(headers, name)
        if val:
            return _compact_preview(val, max_len=128)
    return "-"


def _extract_raw_body_for_log(exc: Exception) -> str:
    """提取用于后台排障日志的脱敏原始响应体（先脱敏再按 4096 字符截断）。"""
    if isinstance(exc, LlmInvalidResponseError):
        return exc.log_preview or "-"
    body = getattr(exc, "body", None)
    if body is not None and body != "":
        return _compact_preview(body, max_len=_LOG_BODY_MAX_LEN)
    response = getattr(exc, "response", None)
    if response is not None:
        try:
            resp_text = getattr(response, "text", None)
            if isinstance(resp_text, str) and resp_text.strip():
                return _compact_preview(resp_text, max_len=_LOG_BODY_MAX_LEN)
        except Exception:
            pass
    return _compact_preview(str(exc), max_len=_LOG_BODY_MAX_LEN) or type(exc).__name__


def log_llm_error(
    exc: Exception,
    norm: NormalizedLlmError | None = None,
    *,
    stage: str = "llm",
    model: str | None = None,
    base_url: str | None = None,
) -> NormalizedLlmError:
    """在错误分支输出一条已脱敏且截断至 4096 字符的结构化 WARN 诊断日志（防重复打印）。

    参数：
        exc：捕获到的原始异常。
        norm：可选已归一化的错误对象；未传入时内部调用 `classify_llm_error(exc)`。
        stage：调用阶段标识（如 `qa` / `translation` / `enrich` / `compact`）。
        model：可选目标模型 ID。
        base_url：可选上游接口地址（仅提取主机名写入日志，不含路径/参数/密钥）。
    """
    resolved = norm if norm is not None else classify_llm_error(exc)
    if getattr(exc, "_llm_error_logged", False):
        return resolved
    try:
        setattr(exc, "_llm_error_logged", True)
    except Exception:
        pass

    response = getattr(exc, "response", None)
    headers = getattr(response, "headers", None)
    request_id = _extract_request_id(headers)
    host = _extract_host_safe(exc, base_url=base_url)
    retry_after = (
        f"{resolved.retry_after_sec:.1f}s"
        if resolved.retry_after_sec is not None
        else (_get_header_ci(headers, "Retry-After") or "-")
    )
    body_preview = _extract_raw_body_for_log(exc)
    logger.warning(
        "llm_error stage=%s http_status=%s error_code=%s retry_after=%s request_id=%s model=%s host=%s body=%s",
        stage,
        resolved.http_status,
        resolved.code,
        retry_after,
        request_id,
        (model or "-").strip() or "-",
        host,
        body_preview,
    )
    return resolved

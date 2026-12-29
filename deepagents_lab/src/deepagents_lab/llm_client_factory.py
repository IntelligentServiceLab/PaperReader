"""统一上游 LLM 客户端工厂：自定义请求头纵深校验、动态模板变量渲染与 OpenAI 客户端构建。

安全规则与 Spring Boot 端 `CustomLlmHeadersHelper.java` 严格对齐：
- 数量上限：最多 8 条自定义请求头；
- Key 规范：去空白后 1..64 字符，仅允许 `^[A-Za-z0-9-]+$`，大小写不敏感去重；
- Value 规范：去空白后 1..256 字符，仅允许可见 ASCII（0x20..0x7E），严禁 CRLF/NUL 等控制字符；
- 强黑名单（大小写不敏感）：拦截 Authorization / Cookie / Host / Content-Length / Content-Type 等
  以及 `X-Forwarded-*`、`X-User-LLM-*`、`X-User-Mineru-*`、`X-Internal-*` 前缀。
"""

from __future__ import annotations

from collections.abc import Mapping
import re
from typing import Any
import uuid

from openai import OpenAI

MAX_HEADER_COUNT = 8
MAX_KEY_LENGTH = 64
MAX_VALUE_LENGTH = 256

_HEADER_KEY_RE = re.compile(r"^[A-Za-z0-9-]+$")

FORBIDDEN_EXACT_KEYS: frozenset[str] = frozenset(
    {
        "authorization",
        "proxy-authorization",
        "cookie",
        "set-cookie",
        "host",
        "content-length",
        "content-type",
        "transfer-encoding",
        "connection",
        "upgrade",
        "accept-encoding",
        "x-real-ip",
    }
)

FORBIDDEN_KEY_PREFIXES: tuple[str, ...] = (
    "x-forwarded-",
    "x-user-llm-",
    "x-user-mineru-",
    "x-internal-",
)


def is_forbidden_header_key(key: str) -> bool:
    """判断请求头名称是否命中精确黑名单或受保护前缀黑名单（大小写不敏感）。"""
    lower = (key or "").strip().lower()
    if not lower:
        return True
    if lower in FORBIDDEN_EXACT_KEYS:
        return True
    return any(lower.startswith(prefix) for prefix in FORBIDDEN_KEY_PREFIXES)


def _is_visible_ascii(value: str) -> bool:
    """判断字符串是否全部由可见 ASCII 字符（0x20..0x7E）构成，防 CRLF 与控制字符注入。"""
    return all(0x20 <= ord(ch) <= 0x7E for ch in value)


def _sanitize_ascii_token(raw: str) -> str:
    """清洗动态模板变量（如 `session_id`），仅保留非空白可见 ASCII 字符。"""
    cleaned = "".join(ch for ch in raw if 0x21 <= ord(ch) <= 0x7E)
    return cleaned or f"sess-{uuid.uuid4().hex[:12]}"


def sanitize_custom_headers(
    raw: Mapping[str, Any] | None,
    *,
    strict: bool = False,
) -> dict[str, str]:
    """校验并规范化自定义上游请求头键值对。

    参数：
        raw：原始请求头字典（可为 `None`）。
        strict：为 `True` 时命中任一非法规则立即抛出 `ValueError`（严禁回显明文 Value）；
                为 `False` 时安全跳过非法项并保留合法项。
    """
    if raw is None:
        return {}
    if not isinstance(raw, Mapping):
        if strict:
            raise ValueError("自定义请求头必须是 JSON 对象键值对。")
        return {}
    if len(raw) > MAX_HEADER_COUNT:
        if strict:
            raise ValueError(f"自定义请求头最多支持 {MAX_HEADER_COUNT} 条。")

    clean: dict[str, str] = {}
    seen_lower: set[str] = set()
    for raw_key, raw_val in raw.items():
        if not strict and len(clean) >= MAX_HEADER_COUNT:
            break
        if not isinstance(raw_key, str) or not isinstance(raw_val, str):
            if strict:
                raise ValueError("自定义请求头的键和值必须均为字符串。")
            continue
        key = raw_key.strip()
        val = raw_val.strip()

        if not key:
            if strict:
                raise ValueError("自定义请求头名称不能为空。")
            continue
        if len(key) > MAX_KEY_LENGTH:
            if strict:
                raise ValueError(f"自定义请求头名称长度不能超过 {MAX_KEY_LENGTH} 个字符。")
            continue
        if not _HEADER_KEY_RE.fullmatch(key):
            if strict:
                raise ValueError(f"自定义请求头名称仅允许英文字母、数字和连字符(-): {key}")
            continue
        if is_forbidden_header_key(key):
            if strict:
                raise ValueError(f"不允许覆盖受保护的系统请求头: {key}")
            continue
        lower = key.lower()
        if lower in seen_lower:
            if strict:
                raise ValueError(f"自定义请求头存在重复项（大小写不敏感）: {key}")
            continue

        if not val:
            if strict:
                raise ValueError(f"自定义请求头值不能为空: {key}")
            continue
        if len(val) > MAX_VALUE_LENGTH:
            if strict:
                raise ValueError(f"自定义请求头值长度不能超过 {MAX_VALUE_LENGTH} 个字符: {key}")
            continue
        if not _is_visible_ascii(val):
            if strict:
                raise ValueError(f"自定义请求头值仅允许可见 ASCII 字符且禁止换行/控制字符: {key}")
            continue

        seen_lower.add(lower)
        clean[key] = val

    return clean


def render_custom_headers(
    headers: Mapping[str, str] | None,
    *,
    session_id: str | None = None,
    request_id: str | None = None,
) -> dict[str, str]:
    """渲染自定义请求头中的 `{{session_id}}` 与 `{{request_id}}` 模板变量。

    参数：
        headers：自定义请求头键值对（内部会再次执行非严格安全清洗）。
        session_id：当前会话/任务稳定标识；为空时自动生成 `sess-{uuid12}`。
        request_id：当前请求唯一标识；为空时每次调用生成新的 `uuid4().hex`。
    """
    safe = sanitize_custom_headers(headers, strict=False)
    if not safe:
        return {}
    eff_session = (
        _sanitize_ascii_token(session_id.strip())
        if isinstance(session_id, str) and session_id.strip()
        else f"sess-{uuid.uuid4().hex[:12]}"
    )
    eff_request = (
        _sanitize_ascii_token(request_id.strip())
        if isinstance(request_id, str) and request_id.strip()
        else uuid.uuid4().hex
    )

    rendered: dict[str, str] = {}
    for key, template in safe.items():
        value = (
            template.replace("{{session_id}}", eff_session)
            .replace("{{request_id}}", eff_request)
        )
        if value and len(value) <= MAX_VALUE_LENGTH and _is_visible_ascii(value):
            rendered[key] = value
    return rendered


def build_openai_client(
    api_key: str,
    base_url: str,
    *,
    timeout: float = 120.0,
    max_retries: int = 0,
    custom_headers: Mapping[str, str] | None = None,
    session_id: str | None = None,
    request_id: str | None = None,
) -> OpenAI:
    """统一构造上游 OpenAI 兼容客户端，按需注入已清洗和渲染的 `default_headers`。

    参数：
        api_key：上游 API Key（严禁打印或落盘）。
        base_url：OpenAI 兼容接口地址。
        timeout：单次请求超时时间（秒）。
        max_retries：SDK 内部自动重试次数（默认 0，统一由上层策略管理）。
        custom_headers：可选自定义请求头字典（支持 `{{session_id}}` / `{{request_id}}`）。
        session_id：可选稳定会话/任务标识，用于渲染 `{{session_id}}`。
        request_id：可选请求唯一标识，用于渲染 `{{request_id}}`。
    """
    rendered = render_custom_headers(
        custom_headers,
        session_id=session_id,
        request_id=request_id,
    )
    kwargs: dict[str, Any] = {
        "api_key": api_key,
        "base_url": base_url,
        "timeout": timeout,
        "max_retries": max_retries,
    }
    if rendered:
        kwargs["default_headers"] = rendered
    return OpenAI(**kwargs)

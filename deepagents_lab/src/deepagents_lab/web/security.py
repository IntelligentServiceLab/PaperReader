"""Web API 安全与鉴权模块：内网令牌校验、BYOK 请求头提取与入库路径白名单。"""

from __future__ import annotations

from collections.abc import Sequence
import hmac
from pathlib import Path

from fastapi import HTTPException, Request

from ..agent.model_limits import normalize_context_window


def extract_user_llm_context_window(request: Request) -> tuple[int | None, str | None]:
    """从请求头读取可选的模型上下文窗口上限与来源标识（不破坏既有 BYOK 三元组契约）。

    读取 `X-User-LLM-Context-Window`（正整数，8192~2000000）与 `X-User-LLM-Context-Source`
    （`user` / `api` / `registry` / `default` / `error`）。
    """
    raw_window = (request.headers.get("X-User-LLM-Context-Window") or "").strip()
    raw_source = (request.headers.get("X-User-LLM-Context-Source") or "").strip().lower()
    window = normalize_context_window(raw_window) if raw_window else None
    source = raw_source if raw_source in ("user", "api", "registry", "default", "error") else None
    return window, source


def extract_user_llm_config(request: Request) -> tuple[str, str, str] | None:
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


def extract_user_mineru_token(request: Request) -> str | None:
    """从请求头读取用户自带的 MinerU Token（`X-User-Mineru-Token`）。

    参数：
        request：FastAPI 当前请求对象。

    返回：
        去空白后的非空 Token 字符串；未提供或为空白时返回 None。
    """
    token = (request.headers.get("X-User-Mineru-Token") or "").strip()
    return token or None


def require_user_llm(request: Request, *, strict_byok: bool) -> tuple[str, str, str] | None:
    """提取用户 LLM 配置；严格 BYOK 模式下若缺失则拒绝请求（401），禁止回退 `.env`。

    参数：
        request：FastAPI 当前请求对象。
        strict_byok：是否开启严格 BYOK 模式。
    """
    cfg = extract_user_llm_config(request)
    if strict_byok and cfg is None:
        raise HTTPException(
            status_code=401,
            detail="当前服务已开启严格 BYOK 模式，请提供 X-User-LLM-Api-Key、X-User-LLM-Base-Url 与 X-User-LLM-Model 请求头。",
        )
    return cfg


def require_user_mineru_token(request: Request, *, strict_byok: bool) -> str | None:
    """提取用户 MinerU Token；严格 BYOK 模式下若缺失则拒绝请求（401），禁止回退 `.env`。

    参数：
        request：FastAPI 当前请求对象。
        strict_byok：是否开启严格 BYOK 模式。
    """
    tok = extract_user_mineru_token(request)
    if strict_byok and tok is None:
        raise HTTPException(
            status_code=401,
            detail="当前服务已开启严格 BYOK 模式，请提供 X-User-Mineru-Token 请求头。",
        )
    return tok


def verify_internal_token_header(request: Request, expected_token: str) -> bool:
    """校验请求头中的 `X-Internal-Token` 是否与预期令牌常数时间一致。

    参数：
        request：FastAPI 当前请求对象。
        expected_token：服务端配置的内网鉴权令牌（非空字符串）。
    """
    provided = (request.headers.get("X-Internal-Token") or "").strip()
    return bool(provided) and hmac.compare_digest(provided, expected_token)


def assert_allowed_ingest_path(
    target: Path,
    field_name: str,
    allowed_roots: Sequence[Path],
) -> Path:
    """校验入库路径必须落在允许的根目录白名单内，防止任意目录读取与路径遍历。

    参数：
        target：待校验的本地文件或目录路径。
        field_name：接口字段名（用于报错提示，如 `mineru_dir` 或 `pdf_path`）。
        allowed_roots：已规范化的允许根目录列表。
    """
    resolved = target.resolve()
    if not any(resolved.is_relative_to(root) for root in allowed_roots):
        raise HTTPException(
            status_code=400,
            detail=f"{field_name} 路径不在允许的目录白名单内。",
        )
    return resolved

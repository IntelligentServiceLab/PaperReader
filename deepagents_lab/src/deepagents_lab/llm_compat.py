"""OpenAI 兼容接口参数降级辅助工具（如 enable_thinking、max_tokens 与 temperature）。"""

from typing import Any

from openai import APIStatusError, OpenAI

_VISION_ERROR_KEYWORDS = (
    "image_url",
    "not support image",
    "does not support image",
    "does not support vision",
    "not support vision",
    "multimodal",
    "vision",
    "unknown variant `image",
    "unknown variant 'image",
    "invalid content type",
    "expected a string",
)


def is_vision_unsupported_error(exc: Exception) -> bool:
    """识别纯文本模型拒绝接收多模态 `image_url` 输入的典型上游 400/422 错误。

    参数：
        exc：上游 OpenAI SDK 抛出的异常实例。
    """
    if isinstance(exc, APIStatusError) and getattr(exc, "status_code", None) in (400, 422):
        err_text = f"{exc} {getattr(exc, 'body', '') or ''}".lower()
        return any(kw in err_text for kw in _VISION_ERROR_KEYWORDS)
    err_text = str(exc).lower()
    return any(
        kw in err_text
        for kw in (
            "image_url",
            "not support image",
            "does not support image",
            "unknown variant `image",
            "unknown variant 'image",
        )
    )


def create_chat_completion_compat(
    client: OpenAI,
    base_kwargs: dict[str, Any],
    *,
    temperature: float | None = None,
    enable_thinking: bool | None = None,
    temperature_supported: dict[str, bool] | None = None,
    thinking_supported: dict[str, bool] | None = None,
    max_tokens_supported: dict[str, bool] | None = None,
) -> Any:
    """调用 `chat.completions.create`，在参数不被上游模型支持时自动降级并记忆。

    参数：
        client：OpenAI 兼容客户端实例。
        base_kwargs：传给 `client.chat.completions.create` 的基础参数字典（可含 max_tokens，不含 temperature / extra_body）。
        temperature：期望的采样温度；为 None 或已判定不支持时不传。
        enable_thinking：期望的思考模式开关；为 None 或已判定不支持时不传。
        temperature_supported：可变标记字典，记录当前模型是否支持自定义 `temperature`。
        thinking_supported：可变标记字典，记录当前模型是否支持 `extra_body.enable_thinking`。
        max_tokens_supported：可变标记字典，记录当前模型是否支持 `max_tokens`。
    """
    temp_flag = temperature_supported if temperature_supported is not None else {"value": True}
    think_flag = thinking_supported if thinking_supported is not None else {"value": True}
    max_tokens_flag = max_tokens_supported if max_tokens_supported is not None else {"value": True}

    max_retries = 3
    for _ in range(max_retries + 1):
        call_kwargs = dict(base_kwargs)
        if not max_tokens_flag["value"]:
            call_kwargs.pop("max_tokens", None)
        if temperature is not None and temp_flag["value"]:
            call_kwargs["temperature"] = temperature
        if enable_thinking is not None and think_flag["value"]:
            call_kwargs["extra_body"] = {"enable_thinking": enable_thinking}
        try:
            return client.chat.completions.create(**call_kwargs)
        except APIStatusError as exc:
            status_code = getattr(exc, "status_code", None)
            if status_code in (401, 403) or status_code not in (400, 422):
                raise
            if is_vision_unsupported_error(exc):
                raise
            err_text = f"{exc} {getattr(exc, 'body', '') or ''}".lower()
            if "temperature" in err_text and "temperature" in call_kwargs:
                temp_flag["value"] = False
                continue
            if (
                any(kw in err_text for kw in ("max_tokens", "max_completion_tokens"))
                and "max_tokens" in call_kwargs
            ):
                max_tokens_flag["value"] = False
                continue
            if (
                any(kw in err_text for kw in ("enable_thinking", "thinking", "extra_body"))
                and "extra_body" in call_kwargs
            ):
                think_flag["value"] = False
                continue
            # 未明确点名时按保守顺序逐轮关闭 1 项，最多重试 3 次避免死循环
            if "extra_body" in call_kwargs:
                think_flag["value"] = False
                continue
            if "max_tokens" in call_kwargs:
                max_tokens_flag["value"] = False
                continue
            if "temperature" in call_kwargs:
                temp_flag["value"] = False
                continue
            raise
    raise RuntimeError("参数降级重试次数耗尽。")

"""OpenAI 兼容接口参数降级辅助工具（如 enable_thinking 与 temperature）。"""

from typing import Any

from openai import APIStatusError, OpenAI


def create_chat_completion_compat(
    client: OpenAI,
    base_kwargs: dict[str, Any],
    *,
    temperature: float | None = None,
    enable_thinking: bool | None = None,
    temperature_supported: dict[str, bool] | None = None,
    thinking_supported: dict[str, bool] | None = None,
) -> Any:
    """调用 `chat.completions.create`，在参数不被上游模型支持时自动降级并记忆。

    参数：
        client：OpenAI 兼容客户端实例。
        base_kwargs：传给 `client.chat.completions.create` 的基础参数字典（不含 temperature / extra_body）。
        temperature：期望的采样温度；为 None 或已判定不支持时不传。
        enable_thinking：期望的思考模式开关；为 None 或已判定不支持时不传。
        temperature_supported：可变标记字典，记录当前模型是否支持自定义 `temperature`。
        thinking_supported：可变标记字典，记录当前模型是否支持 `extra_body.enable_thinking`。
    """
    temp_flag = temperature_supported if temperature_supported is not None else {"value": True}
    think_flag = thinking_supported if thinking_supported is not None else {"value": True}

    while True:
        call_kwargs = dict(base_kwargs)
        if temperature is not None and temp_flag["value"]:
            call_kwargs["temperature"] = temperature
        if enable_thinking is not None and think_flag["value"]:
            call_kwargs["extra_body"] = {"enable_thinking": enable_thinking}
        try:
            return client.chat.completions.create(**call_kwargs)
        except APIStatusError as exc:
            if getattr(exc, "status_code", None) not in (400, 422):
                raise
            err_text = f"{exc} {getattr(exc, 'body', '') or ''}".lower()
            if any(
                kw in err_text
                for kw in (
                    "image_url",
                    "not support image",
                    "does not support image",
                    "multimodal",
                    "vision",
                    "unknown variant `image",
                    "unknown variant 'image",
                )
            ):
                raise
            if "temperature" in err_text and "temperature" in call_kwargs:
                temp_flag["value"] = False
                continue
            if "extra_body" in call_kwargs:
                think_flag["value"] = False
                continue
            raise

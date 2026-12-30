"""Agent 公共 LLM 运行时底座：重试策略、Token 用量统计、流式事件与模型调用器工厂。

单论文问答 Agent 与后续跨论文知识库 Agent 共用本模块，避免重复编写重试、计费与流式推送逻辑。
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from contextvars import ContextVar
import json
from pathlib import Path
import re
import time
from typing import Any, TypeVar

from openai import OpenAI

from ..answer_schema import SubQuery
from ..llm_client_factory import build_openai_client
from ..llm_compat import create_chat_completion_compat, is_vision_unsupported_error
from ..llm_errors import classify_llm_error, extract_first_choice_content
from ..object_enrich import (
    _encode_image_data_url,
    _encode_thumbnail_data_url,
    _resolve_vlm_config,
)
from ..rag_answer import AnswerCaller, make_vlm_answerer
from .prompts import (
    _PLANNER_SYSTEM_PROMPT,
    _REFLECTOR_SYSTEM_PROMPT,
    _build_shared_system_prompt,
)

PlannerCaller = Callable[[dict[str, Any]], dict[str, Any]]
ReflectorCaller = Callable[[dict[str, Any]], dict[str, Any]]
_T = TypeVar("_T")

_USAGE_ACCUMULATOR: ContextVar[dict[str, Any] | None] = ContextVar(
    "_USAGE_ACCUMULATOR", default=None
)
_STATUS_EMITTER: ContextVar[Callable[[dict[str, Any]], None] | None] = ContextVar(
    "_STATUS_EMITTER", default=None
)
_TOKEN_EMITTER: ContextVar[Callable[[str], None] | None] = ContextVar(
    "_TOKEN_EMITTER", default=None
)
_THINKING_MODE: ContextVar[bool | None] = ContextVar(
    "_THINKING_MODE", default=None
)
_LLM_STAGE: ContextVar[str] = ContextVar(
    "_LLM_STAGE", default="unknown"
)

_JSON_FENCE_RE = re.compile(r"```(?:json)?\s*(\{.*?\})\s*```", re.DOTALL)


def _emit_status(stage: str, message: str) -> None:
    """向当前上下文流式监听器推送节点阶段状态事件。

    参数：
        stage：当前状态机节点名。
        message：面向用户的简短中文进度描述。
    """
    cb = _STATUS_EMITTER.get()
    if cb is not None:
        cb({"type": "status", "stage": stage, "message": message})


def _is_transient_llm_error(exc: Exception) -> bool:
    """判断异常是否为可重试的瞬态网络/限流/服务端错误，统一委托 `classify_llm_error`。

    绝不重试 429 配额耗尽（quota_exhausted）、400/401/402/403/404 与非标准响应错误。

    参数：
        exc：捕获到的异常实例。
    """
    return classify_llm_error(exc).retryable


def _call_with_retry(
    fn: Callable[[], _T],
    *,
    max_retries: int = 2,
    base_delay: float = 0.8,
) -> _T:
    """对瞬态外部模型调用错误执行指数退避重试，客户端错误立即抛出。

    参数：
        fn：无参可调用对象，封装单次外部模型或回调执行。
        max_retries：最大重试次数（不含首次尝试），默认 2 次。
        base_delay：首次重试前的基准退避秒数，后续按 `base_delay * (2 ** attempt)` 指数递增。

    返回：
        `fn()` 成功执行后的返回值。
    """
    attempt = 0
    while True:
        try:
            return fn()
        except Exception as exc:
            if attempt >= max_retries or not _is_transient_llm_error(exc):
                raise
            time.sleep(base_delay * (2**attempt))
            attempt += 1


def make_usage_accumulator() -> dict[str, Any]:
    """构造单轮运行或手动压缩共用的 Token 与流式速度累加器字典。"""
    return {
        "_started_at": time.perf_counter(),
        "llm_calls": 0,
        "prompt_tokens": 0,
        "completion_tokens": 0,
        "total_tokens": 0,
        "cached_tokens": 0,
        "answer_prompt_tokens": 0,
        "answer_completion_tokens": 0,
        "answer_ttft_ms": 0,
        "answer_gen_ms": 0,
        "calls": [],
    }


def _record_stream_timing(ttft_ms: int, gen_ms: int) -> None:
    """记录回答器或闲聊流式首字延迟（TTFT）与正文生成阶段耗时（ms），用于计算真实 tok/s。"""
    acc = _USAGE_ACCUMULATOR.get()
    if acc is None:
        return
    if _LLM_STAGE.get() in ("answerer", "chitchat"):
        acc["answer_ttft_ms"] = max(0, int(ttft_ms))
        acc["answer_gen_ms"] = max(0, int(gen_ms))


def _record_openai_usage(response: Any) -> None:
    """从 OpenAI 兼容响应对象提取真实 Token 用量与缓存命中数并累加到当前轮次上下文。

    参数：
        response：OpenAI `chat.completions.create` 返回的响应对象。
    """
    acc = _USAGE_ACCUMULATOR.get()
    if acc is None:
        return
    usage = getattr(response, "usage", None)
    if usage is None:
        return
    p_tok = int(getattr(usage, "prompt_tokens", 0) or 0)
    c_tok = int(getattr(usage, "completion_tokens", 0) or 0)
    t_tok = int(getattr(usage, "total_tokens", 0) or 0)
    acc["prompt_tokens"] += p_tok
    acc["completion_tokens"] += c_tok
    acc["total_tokens"] += t_tok

    details = getattr(usage, "prompt_tokens_details", None)
    if isinstance(details, dict):
        cached = int(details.get("cached_tokens") or 0)
    elif details is not None:
        cached = int(getattr(details, "cached_tokens", 0) or 0)
    else:
        cached = int(getattr(usage, "cache_read_input_tokens", 0) or 0)
    acc["cached_tokens"] += cached

    stage = _LLM_STAGE.get()
    call_hit_rate = round((cached / p_tok) * 100, 1) if p_tok > 0 else 0.0
    acc.setdefault("calls", []).append({
        "stage": stage,
        "prompt_tokens": p_tok,
        "completion_tokens": c_tok,
        "total_tokens": t_tok,
        "cached_tokens": cached,
        "cache_hit_rate": call_hit_rate,
    })
    if stage in ("answerer", "chitchat"):
        # answerer 写入单次上下文长度供压缩水位线判断；chitchat 同步记录输出 token 供 tok/s 计算。
        if stage == "answerer":
            acc["answer_prompt_tokens"] = p_tok
        acc["answer_completion_tokens"] = c_tok


def _invoke_guarded_caller(fn: Callable[..., _T], *args: Any, **kwargs: Any) -> _T:
    """在重试保护与调用次数统计边界内执行模型回调，避免内部已重试回调被重复重试。

    参数：
        fn：目标模型回调（planner、reflector 或 answerer）。
        args：传递给 `fn` 的位置参数。
        kwargs：传递给 `fn` 的关键字参数。
    """
    acc = _USAGE_ACCUMULATOR.get()
    if acc is not None:
        acc["llm_calls"] += 1
    if getattr(fn, "_has_retry", False):
        return fn(*args, **kwargs)
    return _call_with_retry(lambda: fn(*args, **kwargs))


def _snapshot_usage() -> dict[str, Any]:
    """生成当前轮次的耗时（duration_ms）、调用次数、Token 用量与缓存命中率快照字典。"""
    acc = _USAGE_ACCUMULATOR.get()
    if acc is None:
        return {
            "duration_ms": 0,
            "llm_calls": 0,
            "prompt_tokens": 0,
            "completion_tokens": 0,
            "total_tokens": 0,
            "cached_tokens": 0,
            "cache_hit_rate": 0.0,
            "answer_prompt_tokens": 0,
            "answer_cache_hit_rate": 0.0,
            "answer_ttft_ms": 0,
            "answer_gen_ms": 0,
            "output_tok_per_s": 0.0,
            "calls": [],
        }
    started_at = acc.get("_started_at")
    duration_ms = (
        int(round((time.perf_counter() - started_at) * 1000))
        if isinstance(started_at, float)
        else 0
    )
    prompt_tokens = int(acc.get("prompt_tokens", 0))
    cached_tokens = int(acc.get("cached_tokens", 0))
    hit_rate = round((cached_tokens / prompt_tokens) * 100, 1) if prompt_tokens > 0 else 0.0
    calls = [dict(c) for c in (acc.get("calls") or [])]
    answer_calls = [c for c in calls if c.get("stage") == "answerer"]
    answer_prompt_tokens = int(acc.get("answer_prompt_tokens") or 0)
    answer_completion_tokens = int(acc.get("answer_completion_tokens") or 0)
    answer_ttft_ms = int(acc.get("answer_ttft_ms") or 0)
    answer_gen_ms = int(acc.get("answer_gen_ms") or 0)
    output_tok_per_s = (
        round(answer_completion_tokens / (answer_gen_ms / 1000.0), 1)
        if answer_completion_tokens > 0 and answer_gen_ms >= 50
        else 0.0
    )
    ans_sum_prompt = sum(int(c.get("prompt_tokens") or 0) for c in answer_calls)
    ans_sum_cached = sum(int(c.get("cached_tokens") or 0) for c in answer_calls)
    answer_hit_rate = (
        round((ans_sum_cached / ans_sum_prompt) * 100, 1) if ans_sum_prompt > 0 else 0.0
    )
    return {
        "duration_ms": max(0, duration_ms),
        "llm_calls": int(acc.get("llm_calls", 0)),
        "prompt_tokens": prompt_tokens,
        "completion_tokens": int(acc.get("completion_tokens", 0)),
        "total_tokens": int(acc.get("total_tokens", 0)),
        "cached_tokens": cached_tokens,
        "cache_hit_rate": hit_rate,
        "answer_prompt_tokens": answer_prompt_tokens,
        "answer_cache_hit_rate": answer_hit_rate,
        "answer_ttft_ms": answer_ttft_ms,
        "answer_gen_ms": answer_gen_ms,
        "output_tok_per_s": output_tok_per_s,
        "calls": calls,
    }


def _parse_json_object(raw_text: str) -> dict[str, Any]:
    """从模型输出文本中稳健解析 JSON 对象，兼容 Markdown 代码块包裹。

    参数：
        raw_text：模型返回的原始文本字符串。

    返回：
        解析得到的 JSON 字典对象；解析失败或非字典时抛出 ValueError。
    """
    text = (raw_text or "").strip()
    if not text:
        raise ValueError("模型返回了空 JSON 文本。")
    fenced = _JSON_FENCE_RE.search(text)
    if fenced:
        text = fenced.group(1).strip()
    else:
        start = text.find("{")
        end = text.rfind("}")
        if start != -1 and end != -1 and end > start:
            text = text[start : end + 1]
    parsed = json.loads(text)
    if not isinstance(parsed, dict):
        raise ValueError("模型返回的 JSON 根节点必须是对象。")
    return parsed


def _split_prefix_payload(payload: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    """从 planner/reflector 输入载荷中分离共享静态前缀与动态业务载荷。

    参数：
        payload：节点传入的原始载荷字典。

    返回：
        二元组 `(paper_static_prefix, clean_payload)`。
    """
    clean_payload = dict(payload)
    prefix = str(clean_payload.pop("paper_static_prefix", "") or "")
    return prefix, clean_payload


def _create_json_completion(
    client: OpenAI,
    *,
    model: str,
    messages: list[dict[str, Any]],
    thinking_supported: dict[str, bool],
    temperature_supported: dict[str, bool] | None = None,
) -> Any:
    """调用结构化决策模型并默认关闭思考模式；若上游不支持 enable_thinking 或 temperature 则自动降级。

    参数：
        client：OpenAI 兼容客户端实例。
        model：目标模型 ID。
        messages：待发送的消息列表。
        thinking_supported：可变标记字典，记录当前服务端是否支持 `enable_thinking`。
        temperature_supported：可变标记字典，记录当前服务端是否支持 `temperature=0.0`。
    """
    return create_chat_completion_compat(
        client,
        {
            "model": model,
            "messages": messages,
        },
        temperature=0.0,
        enable_thinking=False,
        temperature_supported=temperature_supported,
        thinking_supported=thinking_supported,
    )


_VISION_UNSUPPORTED_MESSAGE = (
    "当前配置的模型不支持图片理解，请在右上角「AI 配置」中切换为支持视觉的模型"
    "（如 qwen3-vl-plus、gpt-4o 等）。"
)
# 保留私有别名以兼容已有引用，实际逻辑统一收敛至 llm_compat.is_vision_unsupported_error。
_is_vision_unsupported_error = is_vision_unsupported_error


def _messages_have_image_url(messages: list[dict[str, Any]]) -> bool:
    """判断消息列表中是否包含多模态 `image_url` 部件。"""
    for msg in messages:
        content = msg.get("content")
        if isinstance(content, list):
            for part in content:
                if isinstance(part, dict) and part.get("type") == "image_url":
                    return True
    return False


def _resolve_single_image_path(raw_image: Any) -> Path | None:
    """从单个图片槽位（字典或路径字符串）解析出本地存在的图片文件路径。"""
    raw_path = ""
    if isinstance(raw_image, dict):
        raw_path = str(raw_image.get("abs_path") or raw_image.get("path") or "").strip()
    elif isinstance(raw_image, (str, Path)):
        raw_path = str(raw_image).strip()
    if not raw_path:
        return None
    candidate = Path(raw_path)
    return candidate if candidate.is_file() else None


def _resolve_user_image_paths(raw_images: Any) -> list[Path]:
    """从载荷中的 `user_images` 字段提取本地存在的图片文件路径列表。"""
    if not isinstance(raw_images, (list, tuple)):
        return []
    paths: list[Path] = []
    for item in raw_images:
        candidate = _resolve_single_image_path(item)
        if candidate is not None:
            paths.append(candidate)
    return paths


def _resolve_focus_crop_entries(
    raw_list: Any,
    raw_single: Any,
    *,
    max_items: int = 2,
) -> list[tuple[int | None, Path]]:
    """解析可选的多选区或单选区局部裁图路径列表（最多 `max_items` 张）。

    多选区条目保留 1-based `region_index` 用于编号标签；旧单选区条目保持 `None` 兼容原有文案。
    """
    entries: list[tuple[int | None, Path]] = []
    seen_paths: set[str] = set()
    if isinstance(raw_list, (list, tuple)):
        for item in raw_list:
            if not isinstance(item, dict):
                continue
            path = _resolve_single_image_path(item)
            if path is None:
                continue
            key = str(path.resolve())
            if key in seen_paths:
                continue
            seen_paths.add(key)
            raw_idx = item.get("region_index")
            ridx = (
                raw_idx
                if isinstance(raw_idx, int) and not isinstance(raw_idx, bool) and raw_idx >= 1
                else None
            )
            entries.append((ridx, path))
            if len(entries) >= max_items:
                return entries
    single_path = _resolve_single_image_path(raw_single)
    if single_path is not None and not entries:
        entries.append((None, single_path))
    return entries


def make_vlm_planner(client: OpenAI, model: str) -> PlannerCaller:
    """构造基于 OpenAI 兼容接口的默认意图路由与查询规划器。

    参数：
        client：已配置密钥与地址的 OpenAI 客户端，由调用方管理生命周期。
        model：从 `.env` 读取的模型 ID。
    """
    thinking_supported = {"value": True}
    temperature_supported = {"value": True}

    def call(payload: dict[str, Any]) -> dict[str, Any]:
        """调用对话模型生成结构化路由与子查询计划。

        参数：
            payload：包含 `question`、`history` 和可选 `origin_anchor` / `origin_anchors` 的上下文字典。
        """
        paper_prefix, clean_payload = _split_prefix_payload(payload)
        raw_user_images = clean_payload.pop("user_images", None)
        # 必须先 pop 掉局部裁图路径槽位再序列化 JSON，严禁将本地路径泄漏给模型文本。
        raw_focus_crop = clean_payload.pop("region_crop_focus", None)
        raw_focus_crop_list = clean_payload.pop("region_crop_focus_list", None)
        user_image_paths = _resolve_user_image_paths(raw_user_images)
        focus_crop_entries = _resolve_focus_crop_entries(
            raw_focus_crop_list, raw_focus_crop, max_items=2
        )
        has_any_image = bool(user_image_paths or focus_crop_entries)
        shared_system = _build_shared_system_prompt(paper_prefix)
        user_prompt = f"{_PLANNER_SYSTEM_PROMPT}\n\n输入载荷：\n{json.dumps(clean_payload, ensure_ascii=False)}"
        if has_any_image:
            # 仅在附带截图或无文本层选区局部裁图时升级为多模态 content 数组；无图请求保持纯文本以保 KV Cache 零回归。
            user_content: str | list[dict[str, Any]] = [{"type": "text", "text": user_prompt}]
            for idx, img_path in enumerate(user_image_paths, start=1):
                user_content.append({"type": "text", "text": f"[用户附带图片 {idx}]"})
                user_content.append(
                    {
                        "type": "image_url",
                        "image_url": {"url": _encode_image_data_url(img_path)},
                    }
                )
            for ridx, crop_path in focus_crop_entries:
                label = (
                    f"[当前论文选区 #{ridx} 局部裁图（仅用于读出框内术语/模块名）]"
                    if ridx is not None
                    else "[当前论文选区局部裁图（仅用于读出框内术语/模块名）]"
                )
                user_content.append({"type": "text", "text": label})
                user_content.append(
                    {
                        "type": "image_url",
                        "image_url": {
                            "url": _encode_thumbnail_data_url(crop_path, max_edge=512)
                        },
                    }
                )
        else:
            user_content = user_prompt

        try:
            response = _call_with_retry(
                lambda: _create_json_completion(
                    client,
                    model=model,
                    messages=[
                        {"role": "system", "content": shared_system},
                        {"role": "user", "content": user_content},
                    ],
                    thinking_supported=thinking_supported,
                    temperature_supported=temperature_supported,
                )
            )
        except Exception as exc:
            if has_any_image and _is_vision_unsupported_error(exc):
                raise ValueError(_VISION_UNSUPPORTED_MESSAGE) from exc
            raise
        _record_openai_usage(response)
        content = extract_first_choice_content(response)
        try:
            return _parse_json_object(content)
        except (ValueError, json.JSONDecodeError):
            # 兜底：若模型未严格返回 JSON，则退化为单查询 paper_qa，保证链路不断裂。
            question = str(payload.get("question") or "").strip()
            return {
                "route": "paper_qa",
                "resolved_question": question,
                "sub_queries": [SubQuery(query=question)] if question else [],
                "need_visual_ids": [],
                "need_parent_ids": [],
                "calculations": [],
            }

    setattr(call, "_has_retry", True)
    return call


def make_vlm_reflector(client: OpenAI, model: str) -> ReflectorCaller:
    """构造基于 OpenAI 兼容接口的默认证据充分性反思器。

    参数：
        client：已配置密钥与地址的 OpenAI 客户端，由调用方管理生命周期。
        model：从 `.env` 读取的模型 ID。
    """
    thinking_supported = {"value": True}
    temperature_supported = {"value": True}

    def call(payload: dict[str, Any]) -> dict[str, Any]:
        """调用对话模型评估当前证据是否充分，不足时规划下一轮补充动作。

        参数：
            payload：包含已检索证据摘要、可看对象清单、已看裁图与剩余预算的字典。
        """
        paper_prefix, clean_payload = _split_prefix_payload(payload)
        # 必须先 pop 掉局部裁图路径槽位再序列化 JSON，严禁将本地路径泄漏给模型文本。
        raw_focus_crop = clean_payload.pop("region_crop_focus", None)
        raw_focus_crop_list = clean_payload.pop("region_crop_focus_list", None)
        focus_crop_entries = _resolve_focus_crop_entries(
            raw_focus_crop_list, raw_focus_crop, max_items=2
        )
        shared_system = _build_shared_system_prompt(paper_prefix)
        user_prompt = f"{_REFLECTOR_SYSTEM_PROMPT}\n\n输入载荷：\n{json.dumps(clean_payload, ensure_ascii=False)}"
        if focus_crop_entries:
            user_content: str | list[dict[str, Any]] = [{"type": "text", "text": user_prompt}]
            for ridx, crop_path in focus_crop_entries:
                label = (
                    f"[当前论文选区 #{ridx} 高清局部裁图（Focus）]"
                    if ridx is not None
                    else "[当前论文选区局部裁图（Focus）]"
                )
                user_content.append({"type": "text", "text": label})
                user_content.append(
                    {
                        "type": "image_url",
                        "image_url": {
                            "url": _encode_thumbnail_data_url(crop_path, max_edge=512)
                        },
                    }
                )
        else:
            user_content = user_prompt

        try:
            response = _call_with_retry(
                lambda: _create_json_completion(
                    client,
                    model=model,
                    messages=[
                        {"role": "system", "content": shared_system},
                        {"role": "user", "content": user_content},
                    ],
                    thinking_supported=thinking_supported,
                    temperature_supported=temperature_supported,
                )
            )
        except Exception as exc:
            # 附带图片遇到非视觉模型时立即快速失败，避免静默降级后 Answerer 必然再报错。
            if focus_crop_entries and _is_vision_unsupported_error(exc):
                raise ValueError(_VISION_UNSUPPORTED_MESSAGE) from exc
            raise
        _record_openai_usage(response)
        content = extract_first_choice_content(response)
        try:
            return _parse_json_object(content)
        except (ValueError, json.JSONDecodeError):
            # 兜底：反思解析失败时停止扩展，直接基于已有证据收口回答。
            return {"sufficient": True, "reason": "reflector_parse_fallback"}

    setattr(call, "_has_retry", True)
    return call


def create_callers_from_config(
    api_key: str,
    base_url: str,
    model: str,
    *,
    timeout: float = 120.0,
    custom_headers: Mapping[str, str] | None = None,
    session_id: str | None = None,
) -> tuple[OpenAI, PlannerCaller, ReflectorCaller, AnswerCaller]:
    """根据显式传入的模型配置构造独立的 OpenAI 客户端及 planner、reflector、answerer。

    参数：
        api_key：OpenAI 兼容接口密钥，严禁打印或落盘。
        base_url：OpenAI 兼容接口地址。
        model：目标对话/视觉模型 ID。
        timeout：OpenAI 客户端单次请求超时时间（秒），默认 120.0。
        custom_headers：可选自定义上游请求头（支持 `{{session_id}}` / `{{request_id}}`）。
        session_id：可选稳定会话 ID，用于渲染 `{{session_id}}`。

    返回：
        四元组 `(client, planner, reflector, answerer)`，调用方负责关闭 `client`。
    """
    cleaned_key = (api_key or "").strip()
    cleaned_url = (base_url or "").strip()
    cleaned_model = (model or "").strip()
    if not cleaned_key or not cleaned_url or not cleaned_model:
        raise ValueError("api_key、base_url 与 model 均不能为空。")

    client = build_openai_client(
        cleaned_key,
        cleaned_url,
        timeout=timeout,
        max_retries=0,
        custom_headers=custom_headers,
        session_id=session_id,
    )
    raw_answerer = make_vlm_answerer(
        client,
        cleaned_model,
        on_usage=_record_openai_usage,
        on_token_getter=lambda: _TOKEN_EMITTER.get(),
        thinking_getter=lambda: _THINKING_MODE.get(),
        on_stream_timing=_record_stream_timing,
    )

    def guarded_answerer(messages: list[dict[str, Any]]) -> str:
        """在重试保护边界内执行默认多模态回答器。

        参数：
            messages：多模态消息列表。
        """
        try:
            return _call_with_retry(lambda: raw_answerer(messages))
        except Exception as exc:
            if _messages_have_image_url(messages) and _is_vision_unsupported_error(exc):
                raise ValueError(_VISION_UNSUPPORTED_MESSAGE) from exc
            raise

    setattr(guarded_answerer, "_has_retry", True)
    return (
        client,
        make_vlm_planner(client, cleaned_model),
        make_vlm_reflector(client, cleaned_model),
        guarded_answerer,
    )


def create_default_callers_from_env(
    env_file: Path = Path(".env"),
    *,
    timeout: float = 120.0,
) -> tuple[OpenAI, PlannerCaller, ReflectorCaller, AnswerCaller]:
    """仅从 `.env` 读取模型配置并构造默认的 planner、reflector 与 answerer。

    参数：
        env_file：项目 `.env` 配置文件路径，不打印或暴露配置值。
        timeout：OpenAI 客户端单次请求超时时间（秒），默认 120.0。

    返回：
        四元组 `(client, planner, reflector, answerer)`，调用方需负责关闭 `client`。
    """
    api_key, base_url, model = _resolve_vlm_config(env_file)
    return create_callers_from_config(api_key, base_url, model, timeout=timeout)

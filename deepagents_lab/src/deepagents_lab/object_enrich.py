"""用 VLM 结合官方裁图和前后文窗口，为图、表、公式生成可检索语义缓存。"""

import argparse
import base64
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
import io
import json
from pathlib import Path
import sys
import tempfile
import threading
from typing import Any

from dotenv import dotenv_values
from openai import APIError, APIStatusError, OpenAI

from .llm_compat import create_chat_completion_compat, is_vision_unsupported_error
from .llm_errors import LlmFinishReasonError, extract_first_choice, log_llm_error
from .mineru import MinerUDocument
from .object_extract import VisualKind, iter_objects

_SYSTEM_PROMPT = (
    "你是论文检索索引助手。请根据给定的论文对象（官方裁图或原始文本）及其紧邻前后文，"
    "用简洁中文写出一段 2~4 句的可检索语义描述，帮助后续用自然语言或编号搜到该对象。\n"
    "要求：\n"
    "1. 说明该对象展示或定义的核心内容、关键模块/指标/变量含义；\n"
    "2. 如果裁图、题注或前后文中明确提到图号、表号或式号（如 图 3、Table 1、式(5)），请原样保留，不要猜测不存在的编号；\n"
    "3. 不要逐行抄写整张表的全部明细数值，只概括对比对象、指标和主要结论；\n"
    "4. 只输出纯文本描述，不要输出 Markdown 标题、项目符号或 JSON；\n"
    "5. 若原论文为英文，中文描述中必须原样保留核心英文专业术语、模型/方法/数据集名称以及 Figure X / Table X 等原文编号，保证英文关键词检索也能命中该对象。"
)

# Summarizer 接收单条对象记录、官方裁图路径（可空）和前后文窗口，返回可检索摘要。
Summarizer = Callable[[dict, Path | None, dict], str]


def _block_preview(block: dict, max_chars: int = 300) -> str:
    """提取单个 MinerU 块的简短文本预览，用于拼装前后文窗口。

    参数：
        block：MinerU 扁平内容列表中的单个块字典。
        max_chars：单块保留的最大字符数，按 Python len() 计，默认 300。
    """
    block_type = block.get("type")
    if block_type == "text":
        text = (block.get("text") or "").strip()
    elif block_type in ("image", "table"):
        text = "\n".join(block.get(f"{block_type}_caption") or []).strip()
    elif block_type == "equation":
        text = (block.get("text") or "").strip()
    else:
        text = ""
    return text[:max_chars]


def _collect_context_windows(document: MinerUDocument, window: int = 2) -> dict[str, dict]:
    """按阅读顺序为每个对象块收集所属章节及前后相邻文本窗口。

    参数：
        document：已解包的单篇 MinerU 结果对象。
        window：向前后各取的相邻非空块数量，默认各 2 块。
    """
    section = "篇首正文"
    sections: list[str] = []
    previews: list[str] = []
    # 第 1 遍扫描：按阅读顺序追踪每个块所属的章节标题，并生成简短预览文本。
    for block in document.blocks:
        if block.get("type") == "text" and block.get("text_level", 0) > 0:
            heading = (block.get("text") or "").strip()
            if heading:
                section = heading
        sections.append(section)
        previews.append(_block_preview(block))

    # 第 2 遍扫描：只为图、表、公式截取前后各 window 个非空块的预览。
    # 即使 MinerU 漏把“图 3 / 表 1”绑进 caption，只要它落在相邻正文块里，模型也能从窗口看到。
    windows: dict[str, dict] = {}
    for index, block in enumerate(document.blocks):
        if block.get("type") not in ("image", "table", "equation"):
            continue
        before = [text for text in previews[max(0, index - window):index] if text]
        after = [text for text in previews[index + 1:index + 1 + window] if text]
        windows[document.block_id(index)] = {
            "section": sections[index],
            "before": before,
            "after": after,
        }
    return windows


def detect_image_mime(raw: bytes) -> str:
    """根据图片文件头魔数识别真实 MIME 类型（单一真相源，不依赖操作系统注册表或扩展名）。

    参数：
        raw：图片的原始二进制字节内容。

    返回：
        `"image/png"`、`"image/jpeg"` 或 `"image/webp"`；无法识别时抛出 `ValueError`。
    """
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if raw.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return "image/webp"
    raise ValueError("不支持或已损坏的图片格式：无法从文件头魔数识别为 PNG/JPEG/WebP。")


def _encode_image_data_url(image_path: Path) -> str:
    """把本地裁图按真实魔数 MIME 编码为 data URL，仅用于发给配置的视觉模型。

    参数：
        image_path：已确认存在的本地裁图文件路径。
    """
    raw = image_path.read_bytes()
    mime = detect_image_mime(raw)
    encoded = base64.b64encode(raw).decode("ascii")
    return f"data:{mime};base64,{encoded}"


def _encode_thumbnail_data_url(image_path: Path, *, max_edge: int = 512) -> str:
    """在内存中将本地图片等比缩放至长边 `max_edge` 并编码为 data URL（不落盘）。

    设计说明：
    - 若原图宽高均不超过 `max_edge`，直接复用 `_encode_image_data_url` 避免重复编码；
    - 若 `Pillow` 未安装、版本不兼容或图片字节异常（如占位符），优雅回退至 `_encode_image_data_url`；
    - 缩放全程在 `io.BytesIO` 内存中完成，无任何临时文件落盘；优先输出 PNG，体积偏大且无透明通道时改用高质量 JPEG。

    参数：
        image_path：已确认存在的本地图片文件路径。
        max_edge：缩略图长边像素上限，默认 512。
    """
    if max_edge <= 0:
        return _encode_image_data_url(image_path)
    try:
        from PIL import Image
    except ImportError:
        return _encode_image_data_url(image_path)

    try:
        raw = image_path.read_bytes()
        with Image.open(io.BytesIO(raw)) as img:
            width, height = img.size
            if width <= max_edge and height <= max_edge:
                return _encode_image_data_url(image_path)
            working = img.copy()
        resampling = getattr(getattr(Image, "Resampling", Image), "LANCZOS", Image.BICUBIC)
        working.thumbnail((max_edge, max_edge), resampling)
        png_buf = io.BytesIO()
        working.save(png_buf, format="PNG", optimize=True)
        out_bytes = png_buf.getvalue()
        mime = "image/png"
        # 若 PNG 缩略图体积仍偏大且无透明通道，尝试高质量 JPEG 进一步瘦身以节省视觉 Token 与请求体。
        has_alpha = working.mode in ("RGBA", "LA") or (
            working.mode == "P" and "transparency" in working.info
        )
        if len(out_bytes) > 512 * 1024 and not has_alpha:
            jpg_buf = io.BytesIO()
            rgb_img = working if working.mode in ("RGB", "L") else working.convert("RGB")
            rgb_img.save(jpg_buf, format="JPEG", quality=85, optimize=True)
            jpg_bytes = jpg_buf.getvalue()
            if len(jpg_bytes) < len(out_bytes):
                out_bytes = jpg_bytes
                mime = "image/jpeg"
        encoded = base64.b64encode(out_bytes).decode("ascii")
        return f"data:{mime};base64,{encoded}"
    except Exception:
        return _encode_image_data_url(image_path)


def make_vlm_summarizer(client: OpenAI, model: str) -> Summarizer:
    """构造调用 OpenAI 兼容多模态接口的增强函数。

    参数：
        client：已配置密钥与地址的 OpenAI 客户端，由调用方管理生命周期。
        model：支持图像输入的视觉模型 ID。
    """
    temperature_supported = {"value": True}
    thinking_supported = {"value": True}
    max_tokens_supported = {"value": True}

    def summarize(record: dict, image_path: Path | None, context: dict) -> str:
        """基于官方裁图（缺图时回退原文）和前后文窗口生成一段检索摘要。

        参数：
            record：iter_objects() 产出的单条对象记录。
            image_path：官方本地裁图绝对路径；为 None 时回退到原始文本。
            context：含 section、before、after 的紧邻上下文窗口字典。
        """
        kind_label = {"figure": "插图", "table": "表格", "formula": "公式"}[record["kind"]]
        prompt_lines = [
            f"对象类型：{kind_label}（PDF 第 {record['pdf_page']} 页）",
            f"所属章节：{context['section']}",
        ]
        if record.get("caption_text"):
            prompt_lines.append(f"MinerU 附带题注：{record['caption_text']}")
        if context["before"]:
            prompt_lines.append("前文相邻块：\n" + "\n".join(context["before"]))
        if context["after"]:
            prompt_lines.append("后文相邻块：\n" + "\n".join(context["after"]))
        if image_path is None:
            fallback = record.get("latex") or record.get("html") or record.get("search_text") or ""
            prompt_lines.append(f"（无官方裁图，原始对象内容如下）\n{fallback[:2000]}")

        content: list[dict] = [{"type": "text", "text": "\n\n".join(prompt_lines)}]
        if image_path is not None:
            content.append({"type": "image_url", "image_url": {"url": _encode_image_data_url(image_path)}})

        response = create_chat_completion_compat(
            client,
            {
                "model": model,
                "max_tokens": 512,
                "messages": [
                    {"role": "system", "content": _SYSTEM_PROMPT},
                    {"role": "user", "content": content},
                ],
            },
            temperature=0.0,
            enable_thinking=False,
            temperature_supported=temperature_supported,
            thinking_supported=thinking_supported,
            max_tokens_supported=max_tokens_supported,
        )
        raw_text, finish_reason = extract_first_choice(response)
        text = raw_text.strip()
        if finish_reason == "length" and text:
            return text
        if finish_reason != "stop":
            raise LlmFinishReasonError(finish_reason)
        if not text:
            raise LlmFinishReasonError(empty=True)
        return text

    return summarize


def _atomic_write_json(path: Path, payload: dict) -> None:
    """将 JSON 原子写入目标路径，避免中途中断损坏缓存。

    参数：
        path：目标 JSON 文件路径，其父目录必须已存在。
        payload：可序列化为 JSON 的字典对象。
    """
    path = path.resolve()
    with tempfile.NamedTemporaryFile(
        mode="w", encoding="utf-8", dir=path.parent, prefix=".enrich-", suffix=".tmp", delete=False
    ) as handle:
        tmp_path = Path(handle.name)
        json.dump(payload, handle, ensure_ascii=False, indent=2)
    tmp_path.replace(path)


def load_enrichment_cache(cache_path: Path) -> dict[str, str]:
    """读取已保存的对象语义增强缓存，返回 source_block_id 到摘要的映射。

    参数：
        cache_path：enrich_objects() 生成的本地缓存 JSON 路径。
    """
    raw = json.loads(cache_path.read_text(encoding="utf-8-sig"))
    items = raw.get("items") if isinstance(raw, dict) else None
    if not isinstance(items, dict):
        raise ValueError(f"增强缓存格式不正确：{cache_path}")
    return {
        block_id: entry["summary"].strip()
        for block_id, entry in items.items()
        if isinstance(entry, dict) and isinstance(entry.get("summary"), str) and entry["summary"].strip()
    }


def quarantine_corrupt_cache(cache_path: Path) -> Path | None:
    """将损坏的增强缓存 JSON 隔离重命名，防止反复读取失败阻塞后续任务。

    参数：
        cache_path：疑似损坏的缓存 JSON 路径。

    返回：
        隔离后的新路径；若原文件不存在则返回 None。
    """
    resolved = cache_path.resolve()
    if not resolved.is_file():
        return None
    ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    target = resolved.with_name(f"{resolved.stem}.corrupt-{ts}{resolved.suffix}")
    resolved.replace(target)
    return target


def count_pending_enrich_objects(
    document: MinerUDocument,
    cached_summaries: dict[str, str] | None,
    *,
    kinds: tuple[VisualKind, ...] = ("figure", "table", "formula"),
) -> int:
    """在内存中统计尚未命中有效缓存的视觉对象数量（耗时 <1ms，零网络开销）。

    参数：
        document：已解包的单篇 MinerU 结果对象。
        cached_summaries：已加载的 `source_block_id -> summary` 缓存字典，可为 None。
        kinds：纳入统计的对象类型，默认覆盖图、表和独立公式。
    """
    cache = cached_summaries or {}
    pending = 0
    for record in iter_objects(document, kinds=kinds):
        block_id = record["source_block_id"]
        summary = cache.get(block_id)
        if not isinstance(summary, str) or not summary.strip():
            pending += 1
    return pending


def _classify_enrich_error(exc: Exception) -> tuple[bool, str]:
    """区分增强阶段异常属于立即熔断的致命错误还是可跳过的瞬态错误。

    返回：
        `(is_fatal, reason_code)` 二元组。
    """
    if isinstance(exc, APIStatusError):
        status_code = getattr(exc, "status_code", None)
        if status_code in (401, 402, 403):
            return True, "auth_error"
        if is_vision_unsupported_error(exc):
            return True, "vision_unsupported"
        if (
            status_code is not None
            and 400 <= int(status_code) < 500
            and int(status_code) not in (408, 413, 429)
        ):
            return True, "client_error"
        return False, "transient_error"
    if is_vision_unsupported_error(exc):
        return True, "vision_unsupported"
    return False, "transient_error"


def _build_enrich_warning(reason_code: str | None, skipped: int, total: int) -> str:
    """根据熔断原因与跳过计数生成客观中性中文诊断文本（绝不含密钥/URL/原始异常）。"""
    if reason_code == "auth_error":
        return "当前配置的模型鉴权或额度不足，部分图表语义增强已跳过，正文问答不受影响。"
    if reason_code == "vision_unsupported":
        return "当前配置的模型不支持图片理解，图表语义增强已跳过，正文问答不受影响。"
    if reason_code == "client_error":
        return "当前配置的模型请求参数或模型名不可用，部分图表语义增强已跳过，正文问答不受影响。"
    return f"部分图表语义增强暂未完成（待补齐 {skipped}/{total} 项），正文问答不受影响，后续阅读时将自动补齐。"


def enrich_objects(
    document: MinerUDocument,
    cache_path: Path,
    summarizer: Summarizer,
    *,
    kinds: tuple[VisualKind, ...] = ("figure", "table", "formula"),
    window: int = 2,
    limit: int | None = None,
    max_workers: int = 4,
    on_progress: Callable[[int, int], None] | None = None,
    best_effort: bool = False,
    max_consecutive_failures: int = 3,
    outcome_out: dict[str, Any] | None = None,
) -> dict[str, str]:
    """并发或顺序增强 MinerU 对象并增量落盘，已缓存的对象自动跳过并实时回调进度。

    参数：
        document：已解包的单篇 MinerU 结果对象。
        cache_path：语义增强缓存 JSON 路径；存在时自动续跑。
        summarizer：接收 (record, image_path, context) 返回摘要字符串的回调。
        kinds：需要增强的对象类型，默认覆盖图、表和独立公式。
        window：收集前后相邻非空块的窗口大小，默认各 2 块。
        limit：本次最多新增强的对象条数；None 表示处理全部未缓存对象。
        max_workers：并发增强的工作线程数，默认 4；为 1 时保持同步顺序执行。
        on_progress：可选进度回调函数，接收 `(done, total)`（已完成含缓存命中数与总对象数）。
        best_effort：为 True 时开启容错与熔断模式（单对象跳过、致命 4xx 或连续失败熔断，绝不整体崩溃）。
        max_consecutive_failures：best_effort 模式下连续瞬态失败达到该阈值即熔断，默认 3。
        outcome_out：可选输出字典，函数返回前填入 total/cached/newly_enriched/skipped/aborted/warning/abort_reason_code。
    """
    if window < 0:
        raise ValueError("window 不能小于 0。")
    if limit is not None and limit < 0:
        raise ValueError("limit 不能小于 0。")
    if max_workers < 1:
        raise ValueError("max_workers 不能小于 1。")
    if max_consecutive_failures < 1:
        raise ValueError("max_consecutive_failures 不能小于 1。")

    cache_path = cache_path.resolve()
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    # 缓存已存在时直接载入，后续会自动跳过已生成过摘要的对象，实现断点续跑。
    if cache_path.is_file():
        try:
            payload = json.loads(cache_path.read_text(encoding="utf-8-sig"))
            if not isinstance(payload, dict) or not isinstance(payload.get("items"), dict):
                raise ValueError(f"已有增强缓存格式不正确：{cache_path}")
        except (ValueError, json.JSONDecodeError):
            if not best_effort:
                raise
            quarantine_corrupt_cache(cache_path)
            payload = {"version": 1, "source_dir": document.directory.name, "items": {}}
    else:
        payload = {"version": 1, "source_dir": document.directory.name, "items": {}}

    items: dict[str, dict] = payload["items"]
    windows = _collect_context_windows(document, window=window)
    all_records = list(iter_objects(document, kinds=kinds))

    cached_count = 0
    pending: list[dict] = []
    for record in all_records:
        block_id = record["source_block_id"]
        # 已有非空摘要的对象直接跳过，不重复消耗 VLM 费用。
        if block_id in items and (items[block_id].get("summary") or "").strip():
            cached_count += 1
        else:
            pending.append(record)

    # limit 用于小批量试跑（例如 --limit 2），仅截取待增强对象的前 limit 条。
    if limit is not None:
        pending = pending[:limit]

    total = len(all_records)
    done = cached_count
    newly_enriched = 0
    skipped = 0
    aborted = False
    abort_reason_code: str | None = None
    consecutive_failures = 0

    if on_progress is not None:
        on_progress(done, total)

    def _fill_outcome() -> None:
        if outcome_out is None:
            return
        warning = (
            None
            if (skipped == 0 and not aborted)
            else _build_enrich_warning(abort_reason_code, skipped, total)
        )
        outcome_out.clear()
        outcome_out.update(
            {
                "total": total,
                "cached": cached_count,
                "newly_enriched": newly_enriched,
                "skipped": skipped,
                "aborted": aborted,
                "abort_reason_code": abort_reason_code,
                "warning": warning,
            }
        )

    def _enrich_one(record: dict) -> tuple[str, dict]:
        """对单个视觉对象构造上下文窗口并调用 summarizer 生成非空摘要。

        参数：
            record：iter_objects() 产出的单条对象记录字典。
        """
        block_id = record["source_block_id"]
        # 优先使用 MinerU 官方裁图；偶发无裁图时 summarizer 会自动回退到原始 HTML/LaTeX。
        image_path = document.asset(record.get("image_path"))
        context = windows.get(block_id, {"section": "篇首正文", "before": [], "after": []})
        summary = summarizer(record, image_path, context).strip()
        if not summary:
            raise ValueError(f"对象 {block_id} 生成了空摘要。")
        entry = {
            "kind": record["kind"],
            "pdf_page": record["pdf_page"],
            "section": context["section"],
            "used_image": image_path is not None,
            "summary": summary,
        }
        return block_id, entry

    if not pending:
        if not cache_path.is_file():
            _atomic_write_json(cache_path, payload)
        _fill_outcome()
        return load_enrichment_cache(cache_path)

    if not best_effort:
        if max_workers <= 1 or len(pending) <= 1:
            for record in pending:
                block_id, entry = _enrich_one(record)
                items[block_id] = entry
                # 每完成一条就原子落盘，长论文中断后可无损断点续跑。
                _atomic_write_json(cache_path, payload)
                newly_enriched += 1
                done += 1
                if on_progress is not None:
                    on_progress(done, total)
        else:
            persist_lock = threading.Lock()
            with ThreadPoolExecutor(max_workers=min(max_workers, len(pending))) as executor:
                futures = [executor.submit(_enrich_one, record) for record in pending]
                try:
                    for future in as_completed(futures):
                        block_id, entry = future.result()
                        with persist_lock:
                            items[block_id] = entry
                            _atomic_write_json(cache_path, payload)
                            newly_enriched += 1
                            done += 1
                            if on_progress is not None:
                                on_progress(done, total)
                except Exception:
                    for future in futures:
                        future.cancel()
                    raise
        _fill_outcome()
        return load_enrichment_cache(cache_path)

    # best_effort=True：容错跳过 + 熔断保护模式
    trip_breaker = threading.Event()
    state_lock = threading.Lock()

    def _record_success(block_id: str, entry: dict) -> None:
        nonlocal done, newly_enriched, consecutive_failures
        with state_lock:
            items[block_id] = entry
            _atomic_write_json(cache_path, payload)
            newly_enriched += 1
            consecutive_failures = 0
            done += 1
            if on_progress is not None:
                on_progress(done, total)

    def _record_failure(exc: Exception | None) -> None:
        nonlocal done, skipped, aborted, abort_reason_code, consecutive_failures
        with state_lock:
            skipped += 1
            if exc is not None:
                log_llm_error(exc, stage="enrich")
                is_fatal, reason_code = _classify_enrich_error(exc)
                if is_fatal:
                    aborted = True
                    if abort_reason_code is None:
                        abort_reason_code = reason_code
                    trip_breaker.set()
                else:
                    consecutive_failures += 1
                    if consecutive_failures >= max_consecutive_failures:
                        aborted = True
                        if abort_reason_code is None:
                            abort_reason_code = "transient_limit"
                        trip_breaker.set()
            done += 1
            if on_progress is not None:
                on_progress(done, total)

    if max_workers <= 1 or len(pending) <= 1:
        for record in pending:
            if trip_breaker.is_set():
                _record_failure(None)
                continue
            try:
                block_id, entry = _enrich_one(record)
            except Exception as exc:
                _record_failure(exc)
            else:
                _record_success(block_id, entry)
    else:
        def _guarded_worker(record: dict) -> tuple[str, dict | None, Exception | None]:
            if trip_breaker.is_set():
                return "aborted", None, None
            try:
                block_id, entry = _enrich_one(record)
                return "ok", (block_id, entry), None
            except Exception as exc:
                return "err", None, exc

        with ThreadPoolExecutor(max_workers=min(max_workers, len(pending))) as executor:
            futures = [executor.submit(_guarded_worker, record) for record in pending]
            for future in as_completed(futures):
                status, result, exc = future.result()
                if status == "ok" and result is not None:
                    block_id, entry = result
                    _record_success(block_id, entry)
                elif status == "err":
                    _record_failure(exc)
                else:
                    _record_failure(None)

    if not cache_path.is_file():
        _atomic_write_json(cache_path, payload)
    _fill_outcome()
    return load_enrichment_cache(cache_path)


def _resolve_vlm_config(env_file: Path) -> tuple[str, str, str]:
    """仅从 .env 读取视觉/对话模型配置，不打印或暴露任何配置值。

    参数：
        env_file：项目 .env 配置文件路径。
    """
    config = dotenv_values(env_file, encoding="utf-8-sig", interpolate=False)
    api_key = config.get("OPENAI_API_KEY")
    base_url = config.get("OPENAI_BASE_URL")
    model = config.get("MODEL_ID")
    if api_key and base_url and model:
        return api_key, base_url, model
    raise ValueError("请在 .env 中配置 OPENAI_API_KEY、OPENAI_BASE_URL 和 MODEL_ID。")


def main() -> None:
    """命令行入口：为 MinerU 解包目录生成或续跑对象语义增强缓存。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mineru", type=Path, required=True, help="已解包的 MinerU 结果目录")
    parser.add_argument("--output", type=Path, required=True, help="增强缓存 JSON 路径（已存在则断点续跑）")
    parser.add_argument("--env-file", type=Path, default=Path(".env"), help="模型配置文件路径，不输出配置内容")
    parser.add_argument("--window", type=int, default=2, help="前后各附带的相邻块数量（默认 2）")
    parser.add_argument("--limit", type=int, help="本次最多新增强的对象条数，用于先小批量试跑")
    args = parser.parse_args()

    try:
        api_key, base_url, model = _resolve_vlm_config(args.env_file)
    except ValueError as error:
        parser.error(str(error))

    document = MinerUDocument(args.mineru)
    print("将把 MinerU 裁图及前后相邻文本发给 .env 中配置的视觉模型，可能计费。", file=sys.stderr)
    try:
        with OpenAI(api_key=api_key, base_url=base_url, timeout=90.0, max_retries=0) as client:
            summaries = enrich_objects(
                document,
                args.output,
                make_vlm_summarizer(client, model),
                window=args.window,
                limit=args.limit,
            )
    except (APIError, RuntimeError, ValueError) as error:
        raise SystemExit(f"对象语义增强失败：{type(error).__name__}") from None

    print(f"已保存 {len(summaries)} 条对象语义摘要：{args.output.resolve()}")


if __name__ == "__main__":
    main()
from time import perf_counter


def recorded_completion(
    client,
    *,
    stage: str,
    usage_records: list[dict] | None = None,
    **request,
):
    """记录一次模型请求；异常继续向上传递，不保存提示词或回答正文。"""
    started = perf_counter()
    record = {
        "stage": stage,
        "requested_model": request.get("model"),
        "returned_model": None,
        "max_output_tokens": request.get("max_tokens"),
        "response_id": None,
        "status": "request_failed",
        "usage": None,
        "finish_reasons": [],
        "error_type": None,
    }

    try:
        # 不让 SDK 在一次计数内隐式发起重试。
        response = (
            client.with_options(max_retries=0)
            .chat.completions.create(**request)
        )

        usage = getattr(response, "usage", None)
        record.update({
            "returned_model": response.model,
            "response_id": response.id,
            "status": "response_received",
            "usage": (
                usage.model_dump(mode="json")
                if usage is not None
                else None
            ),
            "finish_reasons": [
                choice.finish_reason
                for choice in response.choices
            ],
        })
        return response

    except Exception as exc:
        # 仅记录异常类型，随后原样抛出，不把失败伪装成正常返回。
        record["error_type"] = type(exc).__name__
        raise

    finally:
        record["elapsed_seconds"] = round(
            perf_counter() - started, 3,
        )
        if usage_records is not None:
            usage_records.append(record)


def format_token_usage(summary: dict) -> str:
    """终端只展示 token 总量；缺失用量时避免冒充完整统计。"""
    total = summary["reported_total_tokens"]
    if summary["usage_complete"]:
        return f"本轮消耗 token：{total}"
    return f"本轮已知消耗 token：{total}（部分调用用量未知）"


def summarize_usage(records: list[dict]) -> dict:
    reported_tokens = 0
    unknown_usage = 0

    for record in records:
        usage = record.get("usage")
        total = (
            usage.get("total_tokens")
            if isinstance(usage, dict)
            else None
        )

        if type(total) is int and total >= 0:
            reported_tokens += total
        else:
            unknown_usage += 1

    return {
        "request_attempts": len(records),
        "reported_total_tokens": reported_tokens,
        "unknown_usage_requests": unknown_usage,
        "usage_complete": unknown_usage == 0,
        "summed_request_seconds": round(sum(
            record["elapsed_seconds"]
            for record in records
        ), 3),
    }

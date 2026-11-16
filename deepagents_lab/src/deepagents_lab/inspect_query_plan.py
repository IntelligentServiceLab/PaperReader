import json
from dataclasses import asdict

from .question_plan import parse_question_plan
from .query_plan import parse_query_plans


def main():
    # 模拟已有的回答事项，仅作为验证输入。
    question_plan = parse_question_plan(json.dumps({
        "tasks": [{
            "task_id": "t1",
            "question": "公式（5）中的 P2 和 P3 是什么？",
            "evidence_needs": ["paper"],
        }]
    }, ensure_ascii=False))

    # 模拟当前上下文：知道关注页，但尚未提供论文证据。
    context = {
        "origin": None,
        "current_focus": {
            "pdf_page": 5,
            "region": None,
        },
        "evidence": [],
    }

    # 模拟模型返回的取证计划。
    # 未读到变量定义，因此不预先填写专业术语。
    payload = {
        "query_plans": [{
            "task_id": "t1",
            "query": "查找公式（5）中 P2 和 P3 的定义",
            "keywords": [],
            "explicit_refs": [{
                "kind": "formula",
                "value": "5",
                "source_text": "公式（5）",
            }],
            "symbols": ["P2", "P3"],
            "intent": ["查定义"],
            "history_span_ids": [],
        }]
    }

    plans = parse_query_plans(
        content=json.dumps(payload, ensure_ascii=False),
        question_plan=question_plan,
        context=context,
        budget_ref="offline-demo-turn",
    )

    print("解析后的取证计划：")
    print(json.dumps(
        asdict(plans[0]),
        ensure_ascii=False,
        indent=2,
    ))

    request = plans[0].to_retrieval_request()

    print("\n转换后的检索请求：")
    print(json.dumps(
        asdict(request),
        ensure_ascii=False,
        indent=2,
    ))

    # 验证关键行为。
    assert request.query == payload["query_plans"][0]["query"]
    assert request.keywords == []
    assert request.exact_terms == ["P2", "P3"]
    assert request.preferred_pages == [5]
    assert plans[0].explicit_refs[0].value == "5"

    print("\n正常输入验证通过。")

    # 再验证：引用不存在的任务时，必须拒绝。
    payload["query_plans"][0]["task_id"] = "unknown-task"

    try:
        parse_query_plans(
            content=json.dumps(payload, ensure_ascii=False),
            question_plan=question_plan,
            context=context,
            budget_ref="offline-demo-turn",
        )
    except ValueError as exc:
        print("\n预期拒绝：", exc)
    else:
        raise AssertionError("未知任务未被拒绝")

    print("\n离线验证全部通过。")


if __name__ == "__main__":
    main()
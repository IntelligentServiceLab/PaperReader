import json
from dataclasses import dataclass
from typing import Literal, cast

from .question_plan import QuestionPlan, require_text
from .query_plan import read_text_list


SufficiencyStatus = Literal[
    "sufficient", "partial", "insufficient",
]

ALLOWED_STATUSES = {
    "sufficient", "partial", "insufficient",
}

VisualKind = Literal["formula", "figure", "table", "region"]

ALLOWED_VISUAL_KINDS = {
    "formula", "figure", "table", "region",
}

@dataclass
class PendingVisualRead:
    kind: VisualKind
    pdf_page: int | None
    number: str | None
    question: str

@dataclass
class SufficiencyResult:
    # 关联当前判断所对应的回答事项。
    task_id: str

    # sufficient：当前材料足够。
    # partial：支持部分回答，仍有关键缺口。
    # insufficient：不足以支持主要问题。
    status: SufficiencyStatus

    # 简短说明判断依据，不保存详细内部推理。
    reason: str

    # 当前材料能够支持的信息点。
    # 这是模型的评估结果，不等于程序已证明其正确。
    covered_points: list[str]

    # 影响完成当前事项的关键缺口。
    # 例如缺少变量定义、尚未读取相关图像。
    gaps: list[str]

    # 本次判断实际依据的、已提供的原文证据 ID。
    # 普通背景解释允许没有论文证据。
    used_evidence_ids: list[str]
    # 完成当前事项仍需满足的视觉需求；不是已执行记录。
    pending_visual_reads: list[PendingVisualRead]

def read_pending_visual_reads(data: dict) -> list[PendingVisualRead]:
    values = data.get("pending_visual_reads")

    # 字段必须显式提供，不能把遗漏误当成没有视觉需求。
    if not isinstance(values, list):
        raise ValueError("pending_visual_reads 必须显式提供列表")

    results = []

    for raw in values:
        if not isinstance(raw, dict):
            raise ValueError("每项视觉需求必须是 JSON 对象")

        kind = require_text(raw, "kind")
        if kind not in ALLOWED_VISUAL_KINDS:
            raise ValueError(f"不支持的视觉需求类型：{kind}")

        if "pdf_page" not in raw or "number" not in raw:
            raise ValueError("视觉需求须提供 pdf_page 和 number，未知时用 null")

        page = raw["pdf_page"]
        # bool 在 Python 中也是 int 的子类，这里明确拒绝。
        if page is not None and (
            type(page) is not int or page < 1
        ):
            raise ValueError("pdf_page 必须是正整数或 null")

        number = raw["number"]
        if number is not None:
            if not isinstance(number, str) or not number.strip():
                raise ValueError("number 必须是非空字符串或 null")
            number = number.strip()

        results.append(PendingVisualRead(
            kind=cast(VisualKind, kind),
            pdf_page=page,
            number=number,
            question=require_text(raw, "question"),
        ))

    return results

def parse_sufficiency_results(
    content: str,
    question_plan: QuestionPlan,
    context: dict,
    *,
    results_field: str = "initial_assessments",
) -> list[SufficiencyResult]:
    """检查初评结构和来源关联，不代替语义及视觉核验。"""
    data = json.loads(content)
    if not isinstance(data, dict):
        raise ValueError("充分性结果必须是 JSON 对象")

    raw_results = data.get(results_field)
    if not isinstance(raw_results, list) or not raw_results:
        raise ValueError(f"{results_field} 必须是非空列表")

    tasks = {
        task.task_id: task
        for task in question_plan.tasks
    }

    # 只接受本轮已提供、且属于当前论文的来源。
    evidence_ids = set()
    for span in context.get("evidence", []):
        if span["paper_id"] != context["paper_id"]:
            raise ValueError("上下文包含其他论文的证据")
        evidence_ids.add(span["id"])

    results = []
    seen_ids = set()

    for raw in raw_results:
        if not isinstance(raw, dict):
            raise ValueError("每项充分性结果必须是 JSON 对象")

        task_id = require_text(raw, "task_id")
        if task_id not in tasks:
            raise ValueError(f"充分性结果引用了未知任务：{task_id}")
        if task_id in seen_ids:
            raise ValueError(f"充分性结果任务编号重复：{task_id}")

        status = require_text(raw, "status")
        if status not in ALLOWED_STATUSES:
            raise ValueError(f"不支持的充分性状态：{status}")

        reason = require_text(raw, "reason")
        covered_points = read_text_list(raw, "covered_points")
        gaps = read_text_list(raw, "gaps")
        used_ids = read_text_list(raw, "used_evidence_ids")
        pending_visual_reads = read_pending_visual_reads(raw)

        unknown_ids = set(used_ids) - evidence_ids
        if unknown_ids:
            raise ValueError(
                f"充分性判断引用了未提供的证据：{sorted(unknown_ids)}"
            )

        if status == "sufficient":
            if gaps:
                raise ValueError(
                    f"{task_id} 存在关键缺口，不能标为 sufficient"
                )
            if not covered_points:
                raise ValueError(
                    f"{task_id} 标为 sufficient 时须说明已覆盖内容"
                )

            # 这是必要条件，不能反过来认为有 ID 就足够。
            if "paper" in tasks[task_id].evidence_needs and not used_ids:
                raise ValueError(
                    f"{task_id} 需要本文依据，但未关联来源证据"
                )

            if pending_visual_reads:
                raise ValueError(
                    f"{task_id} 仍有必要视觉需求，不能标为 sufficient"
                )

        elif not gaps:
            raise ValueError(
                f"{task_id} 尚不充分，须说明关键缺口"
            )

        results.append(SufficiencyResult(
            task_id=task_id,
            status=cast(SufficiencyStatus, status),
            reason=reason,
            covered_points=covered_points,
            gaps=gaps,
            used_evidence_ids=used_ids,
            pending_visual_reads=pending_visual_reads,
        ))
        seen_ids.add(task_id)

    missing = set(tasks) - seen_ids
    if missing:
        raise ValueError(
            f"缺少任务的充分性结果：{sorted(missing)}"
        )

    return results

def parse_qa_response(
    content: str,
    question_plan: QuestionPlan,
    context: dict,
) -> tuple[str, list[SufficiencyResult]]:
    """解析回答与终评；复用已有结构及来源检查。"""
    data = json.loads(content)
    if not isinstance(data, dict):
        raise ValueError("问答结果必须是 JSON 对象")

    answer = require_text(data, "answer")

    assessments = parse_sufficiency_results(
        content,
        question_plan,
        context,
        results_field="final_assessments",
    )

    return answer, assessments
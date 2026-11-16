import json
from dataclasses import dataclass
from typing import Literal, cast


EvidenceNeed = Literal["paper", "background", "external"]

ALLOWED_EVIDENCE_NEEDS = {"paper", "background", "external"}


@dataclass
class QuestionTask:
    task_id: str
    question: str
    evidence_needs: list[EvidenceNeed]


@dataclass
class QuestionPlan:
    tasks: list[QuestionTask]


def require_text(data: dict, field: str) -> str:
    """读取必填字符串，拒绝空值和错误类型。"""
    value = data.get(field)

    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{field} 必须是非空字符串")

    return value.strip()


def parse_question_plan(content: str) -> QuestionPlan:
    """把模型返回的 JSON 转成任务计划；只校验结构。"""
    try:
        data = json.loads(content)
    except json.JSONDecodeError as exc:
        raise ValueError("任务计划不是合法 JSON") from exc

    if not isinstance(data, dict):
        raise ValueError("任务计划必须是 JSON 对象")

    raw_tasks = data.get("tasks")

    if not isinstance(raw_tasks, list) or not raw_tasks:
        raise ValueError("tasks 必须是非空列表")

    tasks = []
    seen_ids = set()

    for index, raw_task in enumerate(raw_tasks, start=1):
        if not isinstance(raw_task, dict):
            raise ValueError(f"第 {index} 个任务必须是 JSON 对象")

        task_id = require_text(raw_task, "task_id")
        question = require_text(raw_task, "question")

        if task_id in seen_ids:
            raise ValueError(f"任务编号重复：{task_id}")

        needs = raw_task.get("evidence_needs")

        if not isinstance(needs, list) or not needs:
            raise ValueError(
                f"{task_id} 的 evidence_needs 必须是非空列表"
            )

        for need in needs:
            if (
                not isinstance(need, str)
                or need not in ALLOWED_EVIDENCE_NEEDS
            ):
                raise ValueError(
                    f"{task_id} 包含不支持的依据类型：{need!r}"
                )

        if len(needs) != len(set(needs)):
            raise ValueError(f"{task_id} 的依据类型重复")

        tasks.append(
            QuestionTask(
                task_id=task_id,
                question=question,
                evidence_needs=cast(list[EvidenceNeed], needs),
            )
        )
        seen_ids.add(task_id)

    return QuestionPlan(tasks=tasks)
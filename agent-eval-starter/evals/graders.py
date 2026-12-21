"""Graders turn a finished trial into a GradeResult.

Two kinds:
  code  - a task's grader.py exposes grade(ctx) and returns
          {check_name: bool | (bool, detail) | {"ok": bool, "detail": str}}
          passed = every check ok, score = fraction of checks ok.
  llm   - a rubric judged by a Claude call (see judge.py).
"""
from __future__ import annotations

import importlib.util
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .models import AgentResult, GradeResult, Task


class GraderError(RuntimeError):
    """The grader itself crashed - never counted as an agent failure."""


@dataclass
class GradeContext:
    task: Task
    sandbox: Any                 # live sandbox: ctx.exec / ctx.put_dir go here
    workspace: Path              # host copy of the final workspace
    transcript: list[dict[str, Any]] = field(default_factory=list)
    agent: AgentResult | None = None

    @property
    def task_dir(self) -> Path:
        return self.task.task_dir

    def exec(self, cmd, timeout: int = 60):
        return self.sandbox.exec(cmd, timeout=timeout)

    def put_dir(self, local: Path, dest: str = "") -> None:
        self.sandbox.put_dir(local, dest)

    def transcript_text(self) -> str:
        parts = []
        for turn in self.transcript:
            role = turn.get("role", "?")
            name = f" ({turn['name']})" if turn.get("name") else ""
            parts.append(f"[{role}{name}]\n{turn.get('content', '')}")
        return "\n\n".join(parts)


def _normalize(raw: Any) -> tuple[dict[str, bool], list[str]]:
    if not isinstance(raw, dict) or not raw:
        raise GraderError("grade(ctx) must return a non-empty dict of checks")
    checks: dict[str, bool] = {}
    details: list[str] = []
    for name, value in raw.items():
        if isinstance(value, bool):
            ok, detail = value, ""
        elif isinstance(value, (tuple, list)) and len(value) >= 1:
            ok, detail = bool(value[0]), str(value[1]) if len(value) > 1 else ""
        elif isinstance(value, dict) and "ok" in value:
            ok, detail = bool(value["ok"]), str(value.get("detail", ""))
        else:
            raise GraderError(f"check {name!r} has unsupported value shape: {value!r}")
        checks[name] = ok
        if detail:
            details.append(f"{name}: {detail}")
    return checks, details


def grade_code(ctx: GradeContext) -> GradeResult:
    script = ctx.task.grader_script
    if script is None:
        raise GraderError(f"task {ctx.task.id}: no grader script")
    mod_name = f"_grader_{ctx.task.id.replace('-', '_')}_{uuid.uuid4().hex[:6]}"
    try:
        spec = importlib.util.spec_from_file_location(mod_name, script)
        module = importlib.util.module_from_spec(spec)
        assert spec and spec.loader
        spec.loader.exec_module(module)
        raw = module.grade(ctx)
    except GraderError:
        raise
    except Exception as e:  # noqa: BLE001 - surfaced as grader_error, not agent failure
        raise GraderError(f"{type(e).__name__}: {e}") from e

    checks, details = _normalize(raw)
    score = sum(checks.values()) / len(checks)
    return GradeResult(
        passed=all(checks.values()),
        score=round(score, 4),
        checks=checks,
        detail="\n".join(details)[-4000:],
        grader="code",
    )


def grade_llm(ctx: GradeContext) -> GradeResult:
    from .judge import llm_judge  # deferred: needs the anthropic SDK

    if not ctx.task.rubric:
        raise GraderError(f"task {ctx.task.id}: grader type is llm but no rubric given")
    verdict = llm_judge(
        task_prompt=ctx.task.prompt,
        rubric=ctx.task.rubric,
        transcript_text=ctx.transcript_text(),
        model=ctx.task.judge_model or "claude-opus-5-5",
    )
    return GradeResult(
        passed=verdict["passed"],
        score=verdict["score"],
        checks=verdict["checks"],
        detail=verdict["explanation"][-4000:],
        grader="llm",
        judge_usage=verdict.get("usage", {}),
    )


def grade_task(ctx: GradeContext) -> GradeResult:
    if ctx.task.grader_type == "llm":
        return grade_llm(ctx)
    return grade_code(ctx)

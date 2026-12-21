"""Core data types shared by the harness, graders, and agent adapters."""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any


@dataclass
class Task:
    id: str
    prompt: str
    task_dir: Path
    setup_dir: Path | None = None
    image: str = "python:3.12-slim"
    timeout_s: int = 300
    network: str = "none"
    trials: int | None = None
    tags: list[str] = field(default_factory=list)
    grader_type: str = "code"          # "code" | "llm"
    grader_script: Path | None = None  # for grader_type == "code"
    rubric: str | None = None          # for grader_type == "llm"
    judge_model: str | None = None     # for grader_type == "llm"


@dataclass
class AgentResult:
    """What an agent adapter returns for one trial."""
    transcript: list[dict[str, Any]] = field(default_factory=list)
    status: str = "ok"                 # "ok" | "timeout" | "error"
    error: str | None = None
    turns: int = 0
    tool_calls: int = 0
    usage: dict[str, Any] = field(default_factory=dict)  # e.g. input_tokens/output_tokens/cost_usd


@dataclass
class GradeResult:
    passed: bool
    score: float
    checks: dict[str, bool] = field(default_factory=dict)
    detail: str = ""
    grader: str = "code"
    judge_usage: dict[str, Any] = field(default_factory=dict)


@dataclass
class ExecResult:
    returncode: int
    stdout: str = ""
    stderr: str = ""

    @property
    def output(self) -> str:
        return self.stdout + self.stderr

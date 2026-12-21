"""Load task definitions from tasks/<id>/task.json."""
from __future__ import annotations

import json
from pathlib import Path

from .models import Task


def load_task(task_dir: Path) -> Task:
    cfg = json.loads((task_dir / "task.json").read_text(encoding="utf-8"))
    grader = cfg.get("grader") or {"type": "code", "script": "grader.py"}
    gtype = grader.get("type", "code")
    script = task_dir / grader.get("script", "grader.py") if gtype == "code" else None
    if gtype == "code" and not script.exists():
        raise FileNotFoundError(f"{task_dir}: grader script not found: {script}")

    setup = task_dir / cfg.get("setup_dir", "workspace")
    return Task(
        id=cfg.get("id", task_dir.name),
        prompt=cfg["prompt"],
        task_dir=task_dir,
        setup_dir=setup if setup.exists() else None,
        image=cfg.get("image", "python:3.12-slim"),
        timeout_s=int(cfg.get("timeout_s", 300)),
        network=cfg.get("network", "none"),
        trials=cfg.get("trials"),
        tags=list(cfg.get("tags", [])),
        grader_type=gtype,
        grader_script=script,
        rubric=cfg.get("rubric"),
        judge_model=cfg.get("judge_model"),
    )


def load_tasks(tasks_dir: Path, only: list[str] | None = None) -> list[Task]:
    tasks = []
    for d in sorted(p for p in tasks_dir.iterdir() if p.is_dir() and (p / "task.json").exists()):
        t = load_task(d)
        if only and t.id not in only:
            continue
        tasks.append(t)
    if only:
        missing = set(only) - {t.id for t in tasks}
        if missing:
            raise SystemExit(f"unknown task id(s): {', '.join(sorted(missing))}")
    return tasks

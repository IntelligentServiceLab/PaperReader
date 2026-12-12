"""A deliberately incomplete s07 task-persistence exercise.

Implement the TODOs without consulting the original project first.
"""

from __future__ import annotations

import json
import os
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any


class TaskError(Exception):
    """Base error for invalid task operations."""


class UnknownTask(TaskError):
    pass


class DuplicateTask(TaskError):
    pass


@dataclass
class Task:
    id: str
    description: str
    status: str = "pending"
    blocked_by: list[str] = field(default_factory=list)
    result: str | None = None

    def to_dict(self) -> dict[str, Any]:
        """Return the stable, JSON-serializable representation."""
        raise NotImplementedError("Implement Task.to_dict")

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "Task":
        """Rebuild a Task and validate the persisted shape."""
        raise NotImplementedError("Implement Task.from_dict")


class TaskStore:
    def __init__(self, path: str | os.PathLike[str]):
        self.path = Path(path)
        self.tasks: dict[str, Task] = {}

    def add(self, task: Task) -> None:
        if task.id in self.tasks:
            raise DuplicateTask(task.id)
        self.tasks[task.id] = task

    def save(self) -> None:
        """Atomically persist all tasks as readable JSON."""
        raise NotImplementedError("Implement TaskStore.save")

    def load(self) -> None:
        """Replace in-memory state with the persisted task set."""
        raise NotImplementedError("Implement TaskStore.load")

    def can_start(self, task_id: str) -> bool:
        """Return whether a pending task has all dependencies completed."""
        raise NotImplementedError("Implement TaskStore.can_start")

    def mark_done(self, task_id: str, result: str | None = None) -> None:
        """Mark a task completed and persist the new state."""
        raise NotImplementedError("Implement TaskStore.mark_done")


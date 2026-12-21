"""Fake agent adapters used by the test-suite; also the smallest adapter shape.

Contract: run_agent(task, sandbox) -> AgentResult
Add an optional third parameter `transcript_dir: Path` if your agent wants to
write raw logs next to the trial.
"""
from evals.models import AgentResult


def _transcript(task, note):
    return [
        {"role": "user", "content": task.prompt},
        {"role": "assistant", "content": note},
    ]


def solve(task, sandbox):
    """Plays the reference solution into the sandbox - simulates a competent agent."""
    sandbox.put_dir(task.task_dir / "solution", "")
    return AgentResult(
        transcript=_transcript(task, "Applied the fix."),
        turns=2, tool_calls=3,
        usage={"input_tokens": 1200, "output_tokens": 150},
    )


def noop(task, sandbox):
    """Claims success without changing anything."""
    return AgentResult(
        transcript=_transcript(task, "Looks fine to me, nothing to change."),
        turns=1, tool_calls=0,
        usage={"input_tokens": 400, "output_tokens": 30},
    )


def crash(task, sandbox):
    raise RuntimeError("agent process died")


def timeout(task, sandbox):
    return AgentResult(status="timeout", error="hit agent-side deadline")

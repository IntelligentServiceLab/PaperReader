"""Example agent adapters - replace these with a wrapper around YOUR agent.

The harness only knows this contract:

    run_agent(task: evals.models.Task, sandbox) -> evals.models.AgentResult

`sandbox` is the live sandbox for this trial:
    sandbox.exec(cmd, timeout=...)     run a command in the trial workspace
    sandbox.put_dir(local, dest)       copy host files into the workspace
    sandbox.workspace                  host path to the workspace (LocalSandbox only)
"""
from __future__ import annotations

import json
import subprocess
import time

from evals.models import AgentResult


def run_agent_in_sandbox(task, sandbox) -> AgentResult:
    """For DockerSandbox images that already contain your agent CLI.

    Here: an agent CLI that takes the prompt as an argument and prints a JSON
    line with {transcript, usage} - swap in whatever your product's CLI is.
    """
    started = time.time()
    r = sandbox.exec(["my-agent", "--prompt", task.prompt, "--json"], timeout=task.timeout_s)
    if r.returncode == 124:
        return AgentResult(status="timeout", error="agent cli timed out", tool_calls=0)
    if r.returncode != 0:
        return AgentResult(status="error", error=r.stderr[-2000:])
    try:
        payload = json.loads(r.stdout.strip().splitlines()[-1])
    except (json.JSONDecodeError, IndexError):
        return AgentResult(status="error", error=f"unparseable agent output: {r.stdout[-500:]}")
    return AgentResult(
        transcript=payload.get("transcript", []),
        turns=payload.get("turns", 0),
        tool_calls=payload.get("tool_calls", 0),
        usage=payload.get("usage", {}),
    )


def run_agent_on_host(task, sandbox) -> AgentResult:
    """For LocalSandbox: your existing agent runs on the host against sandbox.workspace."""
    started = time.time()
    proc = subprocess.Popen(
        ["python", "my_agent_cli.py", "--workspace", str(sandbox.workspace),
         "--prompt", task.prompt, "--transcript-out", str(sandbox.workspace / "_transcript.json")],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    )
    try:
        proc.wait(timeout=task.timeout_s)
    except subprocess.TimeoutExpired:
        proc.kill()
        return AgentResult(status="timeout", error="agent exceeded task.timeout_s")
    transcript_path = sandbox.workspace / "_transcript.json"
    transcript = json.loads(transcript_path.read_text(encoding="utf-8")) if transcript_path.exists() else []
    if proc.returncode != 0:
        return AgentResult(status="error", error=(proc.stderr.read() or "")[-2000:], transcript=transcript)
    return AgentResult(transcript=transcript, turns=len([t for t in transcript if t.get("role") == "assistant"]))

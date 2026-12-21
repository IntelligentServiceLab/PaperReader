"""CLI entry point: run trials, report, verify graders.

  python -m evals.runner verify  --tasks tasks
  python -m evals.runner run     --tasks tasks --agent my_agent:run_agent --trials 3 --out runs/dev
  python -m evals.runner report  --run runs/dev --k 3

Layout of a run directory:
  results.jsonl                     one row per scored (task, trial); append-only
  errors.jsonl                      infra / grader / agent-crash attempts; NOT scored, retried on resume
  traces/<task>__trial<k>.json      full transcript of each scored trial
  final/<task>__trial<k>/           workspace as the agent left it
  summary.json                      metrics snapshot from the last `run`/`report`
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import importlib
import json
import sys
import threading
import time
import traceback
from pathlib import Path
from typing import Any, Callable

from .graders import GradeContext, GraderError, grade_code, grade_task
from .metrics import render_report, summarize
from .models import AgentResult, Task
from .sandbox import make_sandbox
from .tasks import load_tasks

ADAPTER_CONTRACT = "def run_agent(task: evals.models.Task, sandbox, transcript_dir: Path) -> evals.models.AgentResult"


# ---------------------------------------------------------------- helpers

def load_jsonl(path: Path) -> list[dict[str, Any]]:
    if not path.exists():
        return []
    rows = []
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            rows.append(json.loads(line))
        except json.JSONDecodeError:
            continue
    return rows


def append_jsonl(path: Path, row: dict[str, Any], lock: threading.Lock) -> None:
    line = json.dumps(row, ensure_ascii=False)
    with lock:
        with path.open("a", encoding="utf-8") as f:
            f.write(line + "\n")
            f.flush()


def load_adapter(spec: str) -> Callable[[Task, Any], AgentResult]:
    module_name, _, func_name = spec.partition(":")
    if not func_name:
        raise SystemExit(f"--agent must be 'module:function' (expected: {ADAPTER_CONTRACT})")
    if str(Path.cwd()) not in sys.path:
        sys.path.insert(0, str(Path.cwd()))
    module = importlib.import_module(module_name)
    fn = getattr(module, func_name)
    if not callable(fn):
        raise SystemExit(f"{spec} is not callable")
    return fn


# ---------------------------------------------------------------- one trial

def run_one_trial(task: Task, trial: int, agent_fn: Callable, out_dir: Path,
                  sandbox_kind: str, results_path: Path, errors_path: Path,
                  lock: threading.Lock) -> dict[str, Any] | None:
    tag = f"{task.id}#{trial}"
    started = time.time()

    def record_error(failure_class: str, message: str, *, usage: dict | None = None,
                     result: AgentResult | None = None) -> None:
        row = {
            "task_id": task.id, "trial": trial, "failure_class": failure_class,
            "error": message[-4000:], "duration_s": round(time.time() - started, 2),
            "usage": usage or {}, "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S"),
        }
        append_jsonl(errors_path, row, lock)
        print(f"[{tag}] ERROR {failure_class}: {message[:160]}", flush=True)

    sb = make_sandbox(task, sandbox_kind)
    try:
        try:
            sb.start()
        except Exception as e:  # noqa: BLE001
            record_error("sandbox_error", f"{type(e).__name__}: {e}")
            return None

        # Agent runs with a hard wall-clock guard. An adapter should also honour
        # task.timeout_s itself; this is the safety net for a hung adapter.
        pool = cf.ThreadPoolExecutor(max_workers=1)
        fut = pool.submit(agent_fn, task, sb)
        try:
            result = fut.result(timeout=task.timeout_s)
        except cf.TimeoutError:
            record_error("agent_timeout", f"agent exceeded wall-clock ceiling of {task.timeout_s}s")
            pool.shutdown(wait=False, cancel_futures=True)
            return None
        except Exception as e:  # noqa: BLE001
            record_error("agent_error", f"{type(e).__name__}: {e}\n{traceback.format_exc()[-1500:]}")
            return None
        pool.shutdown(wait=False)

        if result is None:
            result = AgentResult()
        if result.status != "ok":
            cls = "agent_timeout" if result.status == "timeout" else "agent_error"
            record_error(cls, result.error or f"agent returned status={result.status}",
                         usage=result.usage, result=result)
            return None

        transcript = result.transcript or [{"role": "user", "content": task.prompt}]
        (out_dir / "traces").mkdir(parents=True, exist_ok=True)
        (out_dir / "traces" / f"{task.id}__trial{trial}.json").write_text(
            json.dumps(transcript, ensure_ascii=False, indent=2), encoding="utf-8")

        final_dir = out_dir / "final" / f"{task.id}__trial{trial}"
        try:
            if final_dir.exists():
                import shutil
                shutil.rmtree(final_dir, ignore_errors=True)
            sb.export(final_dir)
        except Exception as e:  # noqa: BLE001
            record_error("sandbox_error", f"export failed: {type(e).__name__}: {e}")
            return None

        ctx = GradeContext(task=task, sandbox=sb, workspace=final_dir,
                           transcript=transcript, agent=result)
        try:
            grade = grade_task(ctx)
        except GraderError as e:
            record_error("grader_error", str(e), usage=result.usage)
            return None

        row = {
            "task_id": task.id, "trial": trial, "tags": task.tags,
            "passed": grade.passed, "score": grade.score, "checks": grade.checks,
            "detail": grade.detail, "grader": grade.grader,
            "judge_usage": grade.judge_usage,
            "turns": result.turns, "tool_calls": result.tool_calls,
            "usage": result.usage, "duration_s": round(time.time() - started, 2),
            "trace": f"traces/{task.id}__trial{trial}.json",
            "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S"),
        }
        append_jsonl(results_path, row, lock)
        print(f"[{tag}] {'PASS' if grade.passed else 'FAIL'} score={grade.score:.2f} "
              f"({row['duration_s']}s)", flush=True)
        return row
    finally:
        try:
            sb.cleanup()
        except Exception:  # noqa: BLE001
            pass


# ---------------------------------------------------------------- commands

def cmd_run(args: argparse.Namespace) -> int:
    tasks = load_tasks(Path(args.tasks), args.task)
    agent_fn = load_adapter(args.agent)
    out_dir = Path(args.out)
    (out_dir / "traces").mkdir(parents=True, exist_ok=True)
    (out_dir / "final").mkdir(parents=True, exist_ok=True)
    results_path, errors_path = out_dir / "results.jsonl", out_dir / "errors.jsonl"

    done = {f"{r['task_id']}#{r['trial']}" for r in load_jsonl(results_path)}
    jobs = []
    for task in tasks:
        n = args.trials if args.trials else (task.trials or 1)
        for i in range(n):
            if f"{task.id}#{i}" not in done:
                jobs.append((task, i))
    print(f"{len(tasks)} task(s), {len(jobs)} trial(s) to run (skipping {len(done)} already scored), "
          f"sandbox={args.sandbox}, concurrency={args.concurrency}", flush=True)

    lock = threading.Lock()
    if jobs:
        with cf.ThreadPoolExecutor(max_workers=args.concurrency) as pool:
            futs = [pool.submit(run_one_trial, t, i, agent_fn, out_dir, args.sandbox,
                                results_path, errors_path, lock) for t, i in jobs]
            for f in cf.as_completed(futs):
                f.result()

    rows, errors = load_jsonl(results_path), load_jsonl(errors_path)
    if not rows:
        print("no scored rows - check errors.jsonl")
        return 2
    summary = summarize(rows, errors, k=args.k)
    (out_dir / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print()
    print(render_report(summary))
    return 0


def cmd_report(args: argparse.Namespace) -> int:
    run_dir = Path(args.run)
    rows, errors = load_jsonl(run_dir / "results.jsonl"), load_jsonl(run_dir / "errors.jsonl")
    if not rows:
        print(f"no results in {run_dir}")
        return 2
    summary = summarize(rows, errors, k=args.k)
    (run_dir / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(render_report(summary))
    if args.verbose:
        print("\nper-trial detail:")
        for r in rows:
            failed = [k for k, v in (r.get("checks") or {}).items() if not v]
            print(f"  {r['task_id']}#{r['trial']}: {'PASS' if r['passed'] else 'FAIL'} "
                  f"score={r['score']:.2f} failed_checks={failed} trace={r['trace']}")
    return 0


def cmd_verify(args: argparse.Namespace) -> int:
    """A grader is only trustworthy if it fails the untouched workspace and
    passes the reference solution."""
    tasks = load_tasks(Path(args.tasks), args.task)
    all_ok = True
    for task in tasks:
        if task.grader_type == "llm":
            print(f"[skip] {task.id}: llm grader - verify by human calibration, not automatically")
            continue
        line = f"{task.id:<28}"

        sb = make_sandbox(task, "local")
        sb.start()
        try:
            base = grade_code(GradeContext(task=task, sandbox=sb, workspace=sb.workspace, transcript=[]))
        finally:
            sb.cleanup()
        base_ok = not base.passed
        line += f" baseline={'FAIL as expected' if base_ok else 'PASSED (grader too weak!)'} (score={base.score:.2f})"

        sol_dir = task.task_dir / "solution"
        sol_ok = True
        if sol_dir.exists():
            sb = make_sandbox(task, "local")
            sb.start()
            try:
                sb.put_dir(sol_dir, "")
                sol = grade_code(GradeContext(task=task, sandbox=sb, workspace=sb.workspace, transcript=[]))
            finally:
                sb.cleanup()
            sol_ok = sol.passed
            line += f"  solution={'PASS' if sol_ok else 'FAILED (grader too strict?!)'} (score={sol.score:.2f})"
            if not sol_ok:
                line += f"\n    detail: {sol.detail[-600:]}"
        else:
            line += "  solution=NOT PROVIDED (task unverified)"
            sol_ok = False

        ok = base_ok and sol_ok and not base.passed
        all_ok = all_ok and ok
        print(f"{'PASS' if ok else 'FAIL'}  {line}")
    return 0 if all_ok else 1


# ---------------------------------------------------------------- main

def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="evals.runner", description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)

    def common(sp: argparse.ArgumentParser) -> None:
        sp.add_argument("--tasks", default="tasks", help="tasks directory (default: tasks)")
        sp.add_argument("--task", action="append", help="only run this task id (repeatable)")

    sp = sub.add_parser("run", help="run trials")
    common(sp)
    sp.add_argument("--agent", required=True, help="agent adapter as module:function")
    sp.add_argument("--out", required=True, help="run directory, e.g. runs/2026-12-15")
    sp.add_argument("--trials", type=int, default=None, help="trials per task (overrides task.json)")
    sp.add_argument("--sandbox", choices=["docker", "local"], default="docker")
    sp.add_argument("--concurrency", type=int, default=4)
    sp.add_argument("--k", type=int, default=1, help="k for pass@k / pass^k in the summary")
    sp.set_defaults(func=cmd_run)

    sp = sub.add_parser("report", help="recompute metrics from an existing run dir")
    sp.add_argument("--run", required=True)
    sp.add_argument("--k", type=int, default=1)
    sp.add_argument("--verbose", action="store_true")
    sp.set_defaults(func=cmd_report)

    sp = sub.add_parser("verify", help="check each code grader fails baseline and passes the reference solution")
    common(sp)
    sp.set_defaults(func=cmd_verify)
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())

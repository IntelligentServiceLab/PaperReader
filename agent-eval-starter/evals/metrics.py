"""Metrics computed from results.jsonl rows.

Per task with n trials and c passing:
  pass@k = P(at least one of k trials passes)   -> capability (ceiling)
           unbiased estimator: 1 - C(n-c, k) / C(n, k)
  pass^k = P(all k trials pass)                 -> consistency (reliability)
           unbiased estimator: C(c, k) / C(n, k)
Overall = mean across tasks (each task weighted equally).
"""
from __future__ import annotations

import math
from collections import defaultdict
from typing import Any


def pass_at_k(n: int, c: int, k: int) -> float:
    if k > n:
        raise ValueError(f"pass@{k} needs at least {k} trials per task, got {n}")
    if n - c < k:
        return 1.0
    return 1.0 - math.comb(n - c, k) / math.comb(n, k)


def pass_pow_k(n: int, c: int, k: int) -> float:
    if k > n:
        raise ValueError(f"pass^{k} needs at least {k} trials per task, got {n}")
    if c < k:
        return 0.0
    return math.comb(c, k) / math.comb(n, k)


def wilson_ci(successes: int, n: int, z: float = 1.96) -> tuple[float, float]:
    """95% Wilson score interval for a proportion."""
    if n == 0:
        return (0.0, 1.0)
    p = successes / n
    denom = 1 + z * z / n
    centre = (p + z * z / (2 * n)) / denom
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / denom
    return (max(0.0, centre - half), min(1.0, centre + half))


def summarize(rows: list[dict[str, Any]], errors: list[dict[str, Any]] | None = None,
              k: int = 1) -> dict[str, Any]:
    by_task: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in rows:
        by_task[r["task_id"]].append(r)

    tasks_summary = []
    for task_id in sorted(by_task):
        rs = by_task[task_id]
        n = len(rs)
        c = sum(1 for r in rs if r["passed"])
        eff_k = min(k, n)
        tasks_summary.append({
            "task_id": task_id,
            "tags": rs[0].get("tags", []),
            "n": n,
            "passed": c,
            "pass_rate": round(c / n, 4),
            f"pass@{eff_k}": round(pass_at_k(n, c, eff_k), 4),
            f"pass^{eff_k}": round(pass_pow_k(n, c, eff_k), 4),
            "avg_score": round(sum(r["score"] for r in rs) / n, 4),
            "avg_duration_s": round(sum(r.get("duration_s", 0) for r in rs) / n, 2),
            "avg_turns": round(sum(r.get("turns", 0) for r in rs) / n, 2),
        })

    def _mean(key: str) -> float:
        return round(sum(t[key] for t in tasks_summary) / len(tasks_summary), 4) if tasks_summary else 0.0

    total_trials = len(rows)
    total_pass = sum(1 for r in rows if r["passed"])
    lo, hi = wilson_ci(total_pass, total_trials)

    by_tag: dict[str, dict[str, Any]] = {}
    tag_buckets: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for t in tasks_summary:
        for tag in t.get("tags") or ["(untagged)"]:
            tag_buckets[tag].append(t)
    for tag, ts in sorted(tag_buckets.items()):
        ek = [key for key in ts[0] if key.startswith("pass@")][0]
        pk = [key for key in ts[0] if key.startswith("pass^")][0]
        by_tag[tag] = {
            "tasks": len(ts),
            ek: round(sum(t[ek] for t in ts) / len(ts), 4),
            pk: round(sum(t[pk] for t in ts) / len(ts), 4),
        }

    usage_totals: dict[str, float] = defaultdict(float)
    for r in rows:
        for key, val in (r.get("usage") or {}).items():
            if isinstance(val, (int, float)):
                usage_totals[key] += val
        for key, val in (r.get("judge_usage") or {}).items():
            if isinstance(val, (int, float)):
                usage_totals[f"judge_{key}"] += val

    eff_k = min(k, max((len(v) for v in by_task.values()), default=k))
    return {
        "k": eff_k,
        "overall": {
            "tasks": len(tasks_summary),
            "trials": total_trials,
            "pass_rate": round(total_pass / total_trials, 4) if total_trials else 0.0,
            "pass_rate_ci95": [round(lo, 4), round(hi, 4)],
            f"pass@{eff_k}": _mean(f"pass@{eff_k}"),
            f"pass^{eff_k}": _mean(f"pass^{eff_k}"),
        },
        "tasks": tasks_summary,
        "by_tag": by_tag,
        "usage_totals": {k2: round(v, 4) for k2, v in usage_totals.items()},
        "errors": len(errors or []),
    }


def render_report(summary: dict[str, Any]) -> str:
    k = summary["k"]
    o = summary["overall"]
    lines = []
    lines.append(f"== Agent eval summary (k={k}) ==")
    lines.append(
        f"tasks={o['tasks']}  trials={o['trials']}  pass@1={o['pass_rate']:.3f} "
        f"(95% CI {o['pass_rate_ci95'][0]:.2f}–{o['pass_rate_ci95'][1]:.2f})  "
        f"pass@{k}={o[f'pass@{k}']:.3f}  pass^{k}={o[f'pass^{k}']:.3f}"
    )
    if summary.get("errors"):
        lines.append(f"infra/grader errors (not scored, will retry on resume): {summary['errors']}")
    lines.append("")
    header = f"{'task':<28} {'n':>3} {'ok':>3} {'pass@1':>7} {f'pass@{k}':>7} {f'pass^{k}':>7} {'score':>6} {'s/trial':>8}"
    lines.append(header)
    lines.append("-" * len(header))
    for t in summary["tasks"]:
        lines.append(
            f"{t['task_id']:<28} {t['n']:>3} {t['passed']:>3} {t['pass_rate']:>7.2f} "
            f"{t[f'pass@{k}']:>7.2f} {t[f'pass^{k}']:>7.2f} {t['avg_score']:>6.2f} {t['avg_duration_s']:>8.1f}"
        )
    if summary["by_tag"]:
        lines.append("")
        lines.append(f"{'tag':<20} {'tasks':>5} {f'pass@{k}':>7} {f'pass^{k}':>7}")
        for tag, d in summary["by_tag"].items():
            lines.append(f"{tag:<20} {d['tasks']:>5} {d[f'pass@{k}']:>7.2f} {d[f'pass^{k}']:>7.2f}")
    if summary["usage_totals"]:
        lines.append("")
        lines.append("usage totals: " + ", ".join(f"{k2}={v:g}" for k2, v in summary["usage_totals"].items()))
    return "\n".join(lines)

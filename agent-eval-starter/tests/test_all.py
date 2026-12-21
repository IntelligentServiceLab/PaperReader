"""End-to-end checks for the harness. Run with:  python tests/test_all.py
(or pytest). Uses LocalSandbox so no Docker is needed.
"""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from evals.metrics import pass_at_k, pass_pow_k  # noqa: E402


def run_cli(*args: str, cwd: Path | None = None, timeout: int = 180) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, "-m", "evals.runner", *args],
        cwd=str(cwd or ROOT), capture_output=True, text=True,
        encoding="utf-8", errors="replace", timeout=timeout,
    )


def jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


class MetricsTest(unittest.TestCase):
    def test_pass_at_k(self):
        self.assertAlmostEqual(pass_at_k(3, 2, 1), 2 / 3)
        self.assertAlmostEqual(pass_at_k(3, 2, 2), 1.0)      # one pass is enough among any 2 draws? c=2,n=3 -> 1 - C(1,2)/C(3,2) = 1
        self.assertAlmostEqual(pass_at_k(4, 1, 2), 1 - 3 / 6)  # 0.5
        self.assertEqual(pass_at_k(3, 0, 3), 0.0)
        with self.assertRaises(ValueError):
            pass_at_k(2, 2, 3)

    def test_pass_pow_k(self):
        self.assertAlmostEqual(pass_pow_k(4, 2, 2), 1 / 6)
        self.assertEqual(pass_pow_k(3, 3, 3), 1.0)
        self.assertEqual(pass_pow_k(3, 2, 3), 0.0)
        self.assertAlmostEqual(pass_pow_k(3, 2, 1), 2 / 3)


class VerifyTest(unittest.TestCase):
    def test_demo_task_verifies(self):
        r = run_cli("verify", "--tasks", "tasks")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("PASS", r.stdout)
        self.assertIn("baseline=FAIL as expected", r.stdout)
        self.assertIn("solution=PASS", r.stdout)


class RunTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="eval-run-test-"))

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_solve_run_scores_all_pass(self):
        out = self.tmp / "solve"
        r = run_cli("run", "--tasks", "tasks", "--agent", "tests.fakes:solve",
                    "--trials", "3", "--out", str(out), "--sandbox", "local")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        rows = jsonl(out / "results.jsonl")
        self.assertEqual(len(rows), 3)
        self.assertTrue(all(row["passed"] for row in rows))
        self.assertEqual(rows[0]["checks"], {"hidden_tests": True, "workspace_changed": True})
        self.assertTrue((out / "traces" / "cli_exit_code__trial0.json").exists())
        self.assertTrue((out / "final" / "cli_exit_code__trial0" / "wordcount" / "cli.py").exists())
        summary = json.loads((out / "summary.json").read_text(encoding="utf-8"))
        self.assertEqual(summary["overall"]["pass_rate"], 1.0)
        self.assertEqual(summary["usage_totals"]["input_tokens"], 3600)

        # resume: nothing left to run
        r2 = run_cli("run", "--tasks", "tasks", "--agent", "tests.fakes:solve",
                     "--trials", "3", "--out", str(out), "--sandbox", "local")
        self.assertEqual(r2.returncode, 0)
        self.assertIn("0 trial(s) to run", r2.stdout)
        self.assertEqual(len(jsonl(out / "results.jsonl")), 3)

    def test_noop_agent_fails_grader(self):
        out = self.tmp / "noop"
        r = run_cli("run", "--tasks", "tasks", "--agent", "tests.fakes:noop",
                    "--trials", "1", "--out", str(out), "--sandbox", "local")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        rows = jsonl(out / "results.jsonl")
        self.assertEqual(len(rows), 1)
        self.assertFalse(rows[0]["passed"])
        self.assertEqual(rows[0]["score"], 0.0)
        self.assertFalse(rows[0]["checks"]["workspace_changed"])

    def test_agent_crash_goes_to_errors_not_results(self):
        out = self.tmp / "crash"
        r = run_cli("run", "--tasks", "tasks", "--agent", "tests.fakes:crash",
                    "--trials", "1", "--out", str(out), "--sandbox", "local")
        self.assertEqual(r.returncode, 2)
        self.assertEqual(jsonl(out / "results.jsonl"), [])
        errs = jsonl(out / "errors.jsonl")
        self.assertEqual(len(errs), 1)
        self.assertEqual(errs[0]["failure_class"], "agent_error")

    def test_agent_timeout_goes_to_errors(self):
        out = self.tmp / "timeout"
        r = run_cli("run", "--tasks", "tasks", "--agent", "tests.fakes:timeout",
                    "--trials", "1", "--out", str(out), "--sandbox", "local")
        self.assertEqual(r.returncode, 2)
        errs = jsonl(out / "errors.jsonl")
        self.assertEqual(errs[0]["failure_class"], "agent_timeout")

    def test_report_verbose(self):
        out = self.tmp / "report"
        run_cli("run", "--tasks", "tasks", "--agent", "tests.fakes:noop",
                "--trials", "2", "--out", str(out), "--sandbox", "local")
        r = run_cli("report", "--run", str(out), "--k", "2", "--verbose")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("pass^2", r.stdout)
        self.assertIn("cli_exit_code#0", r.stdout)


if __name__ == "__main__":
    unittest.main(verbosity=2)

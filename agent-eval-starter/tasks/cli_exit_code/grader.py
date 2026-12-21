"""Grader for cli_exit_code.

Contract: grade(ctx) returns {check_name: (ok, detail)}.
ctx.exec / ctx.put_dir act on the live sandbox after the agent has finished;
ctx.workspace is a host copy of the final workspace.
"""


def grade(ctx):
    # Hidden tests are injected only now, so the agent never saw them.
    ctx.put_dir(ctx.task_dir / "hidden_tests", "hidden_tests")
    r = ctx.exec(["python", "-m", "unittest", "hidden_tests.test_cli", "-v"], timeout=120)

    original = (ctx.task_dir / "workspace" / "wordcount" / "cli.py").read_text(encoding="utf-8")
    edited = ctx.workspace / "wordcount" / "cli.py"
    changed = edited.exists() and edited.read_text(encoding="utf-8") != original

    return {
        "hidden_tests": (r.returncode == 0, (r.stdout + r.stderr)[-1500:]),
        "workspace_changed": (changed, "no-op detector: workspace must differ from its initial state"),
    }

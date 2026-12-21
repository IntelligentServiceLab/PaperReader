import subprocess
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
SAMPLE = HERE / "sample.txt"


def run_cli(*args):
    # cwd is the workspace root: python -m must resolve the agent's edited code
    return subprocess.run(
        [sys.executable, "-m", "wordcount.cli", *args],
        cwd=HERE.parent, capture_output=True, text=True, encoding="utf-8",
    )


class CliTests(unittest.TestCase):
    def test_no_args_exits_2_and_prints_usage(self):
        r = run_cli()
        self.assertEqual(r.returncode, 2)
        self.assertIn("usage", r.stderr.lower())

    def test_words_by_default(self):
        r = run_cli(str(SAMPLE))
        self.assertEqual(r.returncode, 0)
        self.assertEqual(r.stdout.strip(), "6")

    def test_lines_flag(self):
        r = run_cli("--lines", str(SAMPLE))
        self.assertEqual(r.returncode, 0)
        self.assertEqual(r.stdout.strip(), "3")

    def test_missing_file_stays_nonzero(self):
        r = run_cli(str(HERE / "does_not_exist.txt"))
        self.assertNotEqual(r.returncode, 0)


if __name__ == "__main__":
    unittest.main()

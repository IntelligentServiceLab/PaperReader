import json
import tempfile
import unittest
from pathlib import Path

from task_store import Task, TaskStore, DuplicateTask, UnknownTask, TaskError


class TaskStoreTests(unittest.TestCase):
    def test_round_trip_preserves_task_fields(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "state" / "tasks.json"
            store = TaskStore(path)
            store.add(Task("a", "collect data", result=None))
            store.add(Task("b", "write report", blocked_by=["a"]))
            store.save()

            restored = TaskStore(path)
            restored.load()
            self.assertEqual(restored.tasks["a"].description, "collect data")
            self.assertEqual(restored.tasks["b"].blocked_by, ["a"])

    def test_save_is_human_readable_json(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "tasks.json"
            store = TaskStore(path)
            store.add(Task("a", "one"))
            store.save()
            parsed = json.loads(path.read_text(encoding="utf-8"))
            self.assertIn("tasks", parsed)
            self.assertEqual(parsed["tasks"][0]["id"], "a")

    def test_can_start_requires_pending_and_completed_dependencies(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = TaskStore(Path(tmp) / "tasks.json")
            store.add(Task("a", "first", status="pending"))
            store.add(Task("b", "second", blocked_by=["a"]))
            self.assertTrue(store.can_start("a"))
            self.assertFalse(store.can_start("b"))
            store.mark_done("a", "done")
            self.assertFalse(store.can_start("a"))
            self.assertTrue(store.can_start("b"))

    def test_unknown_dependency_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = TaskStore(Path(tmp) / "tasks.json")
            with self.assertRaises(TaskError):
                store.add(Task("b", "second", blocked_by=["missing"]))

    def test_duplicate_and_unknown_task_operations_are_explicit(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = TaskStore(Path(tmp) / "tasks.json")
            store.add(Task("a", "first"))
            with self.assertRaises(DuplicateTask):
                store.add(Task("a", "again"))
            with self.assertRaises(UnknownTask):
                store.can_start("missing")
            with self.assertRaises(UnknownTask):
                store.mark_done("missing")


if __name__ == "__main__":
    unittest.main()

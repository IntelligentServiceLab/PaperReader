"""离线验证统一坐标协议、SQLite 文档标签/会话持久化与运行状态机。"""

import math
from pathlib import Path
import sqlite3
import unittest

from deepagents_lab.agent import (
    COORD_SPACE,
    AgentStore,
    CitationHighlight,
    CitationTarget,
    Region,
    RunBudget,
)
from tests._tmp import TempDir


class AgentStoreTests(unittest.TestCase):
    """覆盖坐标校验、标签与会话 1:1 绑定、重开恢复、多标签隔离及中断状态机。"""

    def test_region_and_budget_boundary_validation(self) -> None:
        """验证 Region 坐标边界与 RunBudget 校验逻辑。"""
        region = Region(pdf_page=2, bbox=(10, 20.5, 400, 600.25))
        restored = Region.from_dict(region.to_dict())
        self.assertEqual(restored, region)
        self.assertEqual(restored.coord_space, COORD_SPACE)

        # 非法页码（0、负数、布尔值、浮点）。
        for bad_page in (0, -1, True, 1.5):
            with self.assertRaises(ValueError):
                Region(pdf_page=bad_page, bbox=(0, 0, 10, 10))  # type: ignore[arg-type]

        # 非法 bbox（越界、反转、退化、长度错误、NaN/inf、布尔值）。
        invalid_bboxes = [
            (-1, 0, 10, 10),
            (0, 0, 1001, 10),
            (10, 0, 10, 20),
            (20, 0, 10, 20),
            (0, 30, 10, 20),
            (0, 0, 10),
            (0, 0, math.nan, 10),
            (0, 0, math.inf, 10),
            (False, 0, 10, 10),
        ]
        for bad_bbox in invalid_bboxes:
            with self.assertRaises(ValueError):
                Region(pdf_page=1, bbox=bad_bbox)  # type: ignore[arg-type]

        # 非法坐标系标识。
        with self.assertRaises(ValueError):
            Region(pdf_page=1, bbox=(0, 0, 10, 10), coord_space="pixel_bottom_left")

        # RunBudget 非负校验。
        with self.assertRaises(ValueError):
            RunBudget(max_images=-1)

    def test_annotation_thread_binding_and_reopen_recovery(self) -> None:
        """验证标签与会话 1:1 钉死，以及关闭重开数据库后完整恢复会话与引用坐标。"""
        with TempDir(prefix="agent-store-") as tmp_dir:
            db_path = Path(tmp_dir) / "agent.sqlite3"
            region = Region(pdf_page=3, bbox=(120, 240, 680, 520))

            with AgentStore(db_path) as store:
                created = store.create_annotation_thread(
                    paper_id="paper-a",
                    region=region,
                    selected_text="Fig. 2 cross-modal fusion",
                    anchor_block_ids=["p3-b12", "p3-b13"],
                    note="重点关注跨模态对齐模块",
                )
                ann_id = created["annotation_id"]
                thr_id = created["thread_id"]
                self.assertEqual(created["annotation"]["thread_id"], thr_id)
                self.assertEqual(created["thread"]["annotation_id"], ann_id)
                self.assertEqual(created["annotation"]["coord_space"], COORD_SPACE)

                # 同一 thread_id 不允许再次绑定第二个标签（1:1 唯一约束）。
                with self.assertRaises(sqlite3.IntegrityError):
                    store.create_annotation_thread(
                        paper_id="paper-a",
                        region=region,
                        thread_id=thr_id,
                    )

                run = store.start_run(
                    thr_id,
                    "这个图里的箭头代表什么？",
                    resolved_question="Fig. 2 中跨模态融合箭头代表什么数据流？",
                )
                store.append_message(
                    thr_id,
                    "user",
                    "这个图里的箭头代表什么？",
                    run_id=run["run_id"],
                )
                target = CitationTarget(
                    citation_id="E1",
                    kind="figure",
                    pdf_pages=[3],
                    highlights=[
                        CitationHighlight(
                            pdf_page=3,
                            source_block_id="p3-b12",
                            bbox=(120, 240, 680, 520),
                        )
                    ],
                    image_path="images/fig2.jpg",
                )
                store.append_message(
                    thr_id,
                    "assistant",
                    "箭头表示文本特征向视觉分支注入上下文 [E1]。",
                    run_id=run["run_id"],
                    citation_targets={"E1": target.to_dict()},
                )
                store.finish_run(
                    run["run_id"],
                    status="completed",
                    trace=[{"tool_name": "inspect_visual", "ok": True}],
                    sent_images=[{"citation_id": "E1", "path": "images/fig2.jpg"}],
                )

            # 模拟关闭应用后重新打开数据库：点标签直接恢复原会话，不新建会话也不重跑。
            with AgentStore(db_path) as reopened:
                anns = reopened.list_annotations("paper-a")
                self.assertEqual(len(anns), 1)
                self.assertEqual(anns[0]["annotation_id"], ann_id)
                self.assertEqual(anns[0]["bbox"], [120.0, 240.0, 680.0, 520.0])

                restored = reopened.open_annotation(ann_id)
                self.assertEqual(restored["thread_id"], thr_id)
                self.assertEqual(len(restored["messages"]), 2)
                self.assertEqual(restored["messages"][0]["role"], "user")
                self.assertEqual(restored["messages"][1]["role"], "assistant")
                restored_e1 = restored["messages"][1]["citation_targets"]["E1"]
                self.assertEqual(restored_e1["highlights"][0]["bbox"], [120.0, 240.0, 680.0, 520.0])
                self.assertEqual(restored_e1["highlights"][0]["coord_space"], COORD_SPACE)
                self.assertEqual(restored["latest_run"]["status"], "completed")
                self.assertEqual(len(restored["latest_run"]["sent_images"]), 1)
                # 验证恢复过程没有额外创建新会话。
                self.assertEqual(len(reopened.list_threads("paper-a")), 1)

    def test_multi_annotation_and_free_thread_isolation(self) -> None:
        """验证同论文多标签会话与无选区全篇会话彼此完全隔离。"""
        with AgentStore(":memory:") as store:
            ann1 = store.create_annotation_thread(
                paper_id="paper-x",
                region=Region(pdf_page=4, bbox=(50, 50, 300, 200)),
                selected_text="Table 1",
            )
            ann2 = store.create_annotation_thread(
                paper_id="paper-x",
                region=Region(pdf_page=1, bbox=(100, 100, 400, 250)),
                selected_text="Abstract",
            )
            free_thread = store.create_thread("paper-x", title="全篇方法总结")
            other_paper = store.create_annotation_thread(
                paper_id="paper-y",
                region=Region(pdf_page=1, bbox=(10, 10, 200, 200)),
            )

            self.assertIsNone(free_thread["annotation_id"])
            store.append_message(ann1["thread_id"], "user", "问题 A")
            store.append_message(ann2["thread_id"], "user", "问题 B")
            store.append_message(free_thread["thread_id"], "user", "全篇问题 C")

            # list_annotations 按 paper_id 过滤并按页码升序排列。
            paper_x_anns = store.list_annotations("paper-x")
            self.assertEqual([a["pdf_page"] for a in paper_x_anns], [1, 4])
            self.assertEqual(len(store.list_annotations("paper-y")), 1)
            self.assertEqual(other_paper["annotation"]["paper_id"], "paper-y")

            # 三个会话的历史严格隔离。
            self.assertEqual(
                [m["content"] for m in store.get_thread_history(ann1["thread_id"])],
                ["问题 A"],
            )
            self.assertEqual(
                [m["content"] for m in store.get_thread_history(ann2["thread_id"])],
                ["问题 B"],
            )
            self.assertEqual(
                [m["content"] for m in store.get_thread_history(free_thread["thread_id"])],
                ["全篇问题 C"],
            )

    def test_run_state_machine_and_interrupt_run(self) -> None:
        """验证运行轮次状态流转及遗留 running 轮次的显式中断标记。"""
        with AgentStore(":memory:") as store:
            thr = store.create_thread("paper-z", title="状态机测试")
            run1 = store.start_run(thr["thread_id"], "第一问")
            self.assertEqual(run1["status"], "running")
            self.assertIsNone(run1["finished_at"])

            interrupted = store.interrupt_run(run1["run_id"], error="进程意外退出")
            self.assertEqual(interrupted["status"], "interrupted")
            self.assertEqual(interrupted["error"], "进程意外退出")
            self.assertIsNotNone(interrupted["finished_at"])

            # 已中断的轮次不能再 finish_run 或重复 interrupt_run。
            with self.assertRaises(ValueError):
                store.finish_run(run1["run_id"], status="completed")
            with self.assertRaises(ValueError):
                store.interrupt_run(run1["run_id"])

            run2 = store.start_run(thr["thread_id"], "第二问")
            failed = store.finish_run(run2["run_id"], status="failed", error="检索超时")
            self.assertEqual(failed["status"], "failed")
            self.assertEqual(failed["error"], "检索超时")
            self.assertEqual(store.get_latest_run(thr["thread_id"])["run_id"], run2["run_id"])

    def test_delete_annotation_cascades_thread_messages_runs_and_epoch(self) -> None:
        """验证删除标签会原子级联清理关联会话、消息、运行轨迹与纪元状态。"""
        with AgentStore(":memory:") as store:
            created = store.create_annotation_thread(
                paper_id="paper-del",
                region=Region(pdf_page=2, bbox=(100, 100, 500, 300)),
                selected_text="待删除标签",
            )
            ann_id = created["annotation_id"]
            thr_id = created["thread_id"]
            run = store.start_run(thr_id, "测试问题")
            store.append_message(thr_id, "user", "测试问题", run_id=run["run_id"])
            store.finish_run(run["run_id"], status="completed")
            store.save_thread_epoch(thr_id, {"epoch_index": 1, "turns": 1, "messages": []})

            deleted = store.delete_annotation(ann_id)
            self.assertTrue(deleted["deleted"])
            self.assertEqual(deleted["annotation_id"], ann_id)
            self.assertEqual(deleted["thread_id"], thr_id)
            self.assertEqual(store.list_annotations("paper-del"), [])
            self.assertEqual(store.list_threads("paper-del"), [])
            with self.assertRaises(KeyError):
                store.open_annotation(ann_id)
            with self.assertRaises(KeyError):
                store.get_run(run["run_id"])
            with self.assertRaises(KeyError):
                store.delete_annotation(ann_id)

    def test_ingest_jobs_persistence_and_restart_recovery(self) -> None:
        """验证异步解析任务跨进程 SQLite 持久化，且重启时残留 running/queued 任务自动标为 failed。"""
        with TempDir(prefix="agent-store-jobs-") as tmp:
            db_path = Path(tmp) / "agent.sqlite3"
            with AgentStore(db_path) as store:
                j1 = store.create_ingest_job("job_run_1", "paper_1")
                self.assertEqual(j1["status"], "queued")
                store.update_ingest_job("job_run_1", status="running", stage="parsing", progress=25)

                store.create_ingest_job("job_done_1", "paper_2")
                store.update_ingest_job(
                    "job_done_1", status="completed", stage="completed", progress=100, mineru_dir="/tmp/p2"
                )

            # 模拟服务重启：重新打开 SQLite 并执行启动自愈
            with AgentStore(db_path) as restarted:
                interrupted = restarted.fail_interrupted_ingest_jobs()
                self.assertEqual(interrupted, 1)

                failed_job = restarted.get_ingest_job("job_run_1")
                assert failed_job is not None
                self.assertEqual(failed_job["status"], "failed")
                self.assertEqual(failed_job["stage"], "failed")
                self.assertIn("重启", failed_job["error"] or "")

                done_job = restarted.get_ingest_job("job_done_1")
                assert done_job is not None
                self.assertEqual(done_job["status"], "completed")
                self.assertEqual(done_job["progress"], 100)
                self.assertEqual(done_job["mineru_dir"], "/tmp/p2")

    def test_ingest_jobs_migration_adds_warning_abort_code_and_pending_count(self) -> None:
        """验证旧版 ingest_jobs 表经零停机 PRAGMA 迁移后支持 warning/abort_reason_code/pending_enrich_count。"""
        import sqlite3

        with TempDir(prefix="agent-store-migrate-") as tmp:
            db_path = Path(tmp) / "legacy.sqlite3"
            # 模拟旧版不含新 3 列的 ingest_jobs 表
            conn = sqlite3.connect(str(db_path))
            conn.execute(
                """
                CREATE TABLE ingest_jobs (
                    job_id TEXT PRIMARY KEY,
                    paper_id TEXT NOT NULL,
                    status TEXT NOT NULL,
                    stage TEXT NOT NULL DEFAULT 'queued',
                    progress INTEGER NOT NULL DEFAULT 0,
                    mineru_dir TEXT,
                    error TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                )
                """
            )
            conn.execute(
                """
                INSERT INTO ingest_jobs (job_id, paper_id, status, stage, progress, mineru_dir, error, created_at, updated_at)
                VALUES ('job_old', 'paper_old', 'completed', 'completed', 100, '/tmp/old', NULL, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')
                """
            )
            conn.commit()
            conn.close()

            with AgentStore(db_path) as store:
                old_job = store.get_ingest_job("job_old")
                assert old_job is not None
                self.assertIsNone(old_job["warning"])
                self.assertIsNone(old_job["abort_reason_code"])
                self.assertIsNone(old_job["pending_enrich_count"])

                store.create_ingest_job("job_new", "paper_new")
                updated = store.update_ingest_job(
                    "job_new",
                    status="completed",
                    stage="completed",
                    progress=100,
                    warning="部分图表跳过",
                    abort_reason_code="vision_unsupported",
                    pending_enrich_count=4,
                )
                assert updated is not None
                self.assertEqual(updated["warning"], "部分图表跳过")
                self.assertEqual(updated["abort_reason_code"], "vision_unsupported")
                self.assertEqual(updated["pending_enrich_count"], 4)

    def test_messages_region_json_migration_and_thread_lifecycle(self) -> None:
        """验证 B12：messages.region_json 增量迁移、选区持久化读写、rename_thread 与 delete_thread 级联清理。"""
        with TempDir(prefix="agent-store-b12-") as tmp:
            db_path = Path(tmp) / "legacy_msg.sqlite3"
            conn = sqlite3.connect(str(db_path))
            conn.executescript(
                """
                CREATE TABLE threads (
                    thread_id TEXT PRIMARY KEY,
                    paper_id TEXT NOT NULL,
                    annotation_id TEXT UNIQUE,
                    title TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE annotations (
                    annotation_id TEXT PRIMARY KEY,
                    paper_id TEXT NOT NULL,
                    thread_id TEXT NOT NULL UNIQUE,
                    pdf_page INTEGER NOT NULL,
                    bbox_json TEXT NOT NULL,
                    coord_space TEXT NOT NULL,
                    selected_text TEXT NOT NULL DEFAULT '',
                    anchor_block_ids_json TEXT NOT NULL DEFAULT '[]',
                    note TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (thread_id) REFERENCES threads(thread_id) ON DELETE CASCADE
                );
                CREATE TABLE runs (
                    run_id TEXT PRIMARY KEY,
                    thread_id TEXT NOT NULL,
                    status TEXT NOT NULL,
                    question TEXT NOT NULL,
                    resolved_question TEXT NOT NULL DEFAULT '',
                    trace_json TEXT NOT NULL DEFAULT '[]',
                    sent_images_json TEXT NOT NULL DEFAULT '[]',
                    usage_json TEXT NOT NULL DEFAULT '{}',
                    error TEXT,
                    created_at TEXT NOT NULL,
                    finished_at TEXT,
                    FOREIGN KEY (thread_id) REFERENCES threads(thread_id) ON DELETE CASCADE
                );
                CREATE TABLE messages (
                    message_id TEXT PRIMARY KEY,
                    thread_id TEXT NOT NULL,
                    run_id TEXT,
                    role TEXT NOT NULL,
                    content TEXT NOT NULL,
                    citation_targets_json TEXT NOT NULL DEFAULT '{}',
                    user_images_json TEXT NOT NULL DEFAULT '[]',
                    region_crops_json TEXT NOT NULL DEFAULT '{}',
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (thread_id) REFERENCES threads(thread_id) ON DELETE CASCADE
                );
                INSERT INTO threads VALUES ('thr_legacy', 'p1', NULL, '旧标题', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
                INSERT INTO messages VALUES ('msg_legacy', 'thr_legacy', NULL, 'user', '你好', '{}', '[]', '{}', '2026-01-01T00:00:00Z');
                """
            )
            conn.commit()
            conn.close()

            with AgentStore(db_path) as store:
                # 1. 旧消息 region_meta 平滑返回 None
                history = store.get_thread_history("thr_legacy")
                self.assertEqual(len(history), 1)
                self.assertIsNone(history[0]["region_meta"])

                # 2. 新消息持久化 region_meta
                meta = {"pdf_page": 3, "bbox": [100, 200, 500, 400], "selected_text": "Attention is all you need"}
                store.append_message("thr_legacy", "user", "解释这段", region_meta=meta)
                history2 = store.get_thread_history("thr_legacy")
                self.assertEqual(history2[1]["region_meta"], {
                    "pdf_page": 3,
                    "bbox": [100.0, 200.0, 500.0, 400.0],
                    "selected_text": "Attention is all you need",
                })

                # 3. rename_thread 清洗空白与 120 字截断
                renamed = store.rename_thread("thr_legacy", "  " + "标" * 135 + "  ")
                self.assertEqual(len(renamed["title"]), 120)
                with self.assertRaises(ValueError):
                    store.rename_thread("thr_legacy", "   ")
                with self.assertRaises(KeyError):
                    store.rename_thread("thr_missing", "ok")

                # 4. delete_thread 级联清理消息与旧标签
                ann = store.create_annotation_thread(
                    paper_id="p1",
                    region=Region(pdf_page=1, bbox=(10, 10, 200, 200)),
                    selected_text="legacy ann",
                )
                run = store.start_run(ann["thread_id"], "q")
                store.append_message(ann["thread_id"], "user", "q", run_id=run["run_id"])
                store.finish_run(run["run_id"], status="completed")

                deleted = store.delete_thread(ann["thread_id"])
                self.assertTrue(deleted["deleted"])
                self.assertEqual(deleted["annotation_id"], ann["annotation_id"])
                self.assertEqual(store.list_annotations("p1"), [])
                with self.assertRaises(KeyError):
                    store.get_run(run["run_id"])
                with self.assertRaises(KeyError):
                    store.delete_thread(ann["thread_id"])


if __name__ == "__main__":
    unittest.main()

"""v3.2 Phase 0 单元测试（存储层）：并发幂等、计数物理隔离、保活计数回滚与旧库/v3 平滑迁移。"""

from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import sqlite3
import threading
import unittest

from deepagents_lab.agent import AgentStore
from tests._tmp import TempDir


class PptRuleStoreV32Tests(unittest.TestCase):
    """覆盖 v3.2 存储层核心不变量：多线程并发幂等、保活计数回滚、计数隔离、updated_at 冻结与迁移。"""

    def test_multithreaded_concurrent_injections_and_outcome_events_idempotency(self) -> None:
        """多线程并发幂等：并发调用同一 run_id 的注入与三类归因事件，各计数严格只增量 1 次且不改 updated_at。"""
        with TempDir(prefix="ppt-v32-conc-") as tmp_dir:
            with AgentStore(Path(tmp_dir) / "agent.sqlite3") as store:
                rule = store.create_ppt_rule(
                    category="layout",
                    instruction="标题控制在 22 字以内。",
                    status="active",
                )
                orig_updated_at = rule["updated_at"]
                run = store.create_ppt_run("paper-c", scenes=["group_meeting"], rule_version=1)
                rid = run["run_id"]
                rule_id = rule["rule_id"]

                workers = 8
                barrier = threading.Barrier(workers)

                def _worker(_: int) -> None:
                    barrier.wait()
                    store.record_ppt_run_injections(rid, [rule])
                    store.record_ppt_rule_outcome_event(
                        run_id=rid, rule_id=rule_id, event_type="static_clean", delta=1
                    )
                    store.record_ppt_rule_outcome_event(
                        run_id=rid, rule_id=rule_id, event_type="user_helpful", delta=1
                    )
                    store.record_ppt_rule_outcome_event(
                        run_id=rid, rule_id=rule_id, event_type="user_harmful", delta=1
                    )

                with ThreadPoolExecutor(max_workers=workers) as pool:
                    list(pool.map(_worker, range(workers)))

                after = store.get_ppt_rule(rule_id)
                self.assertEqual(after["injected_count"], 1)
                self.assertEqual(after["static_clean_count"], 1)
                self.assertEqual(after["user_helpful_count"], 1)
                self.assertEqual(after["user_harmful_count"], 1)
                self.assertEqual(after["updated_at"], orig_updated_at)
                self.assertEqual(len(store.list_ppt_run_injections(rid)), 1)
                self.assertEqual(len(store.list_ppt_rule_outcome_events(run_id=rid)), 3)

    def test_keep_live_counts_rollback_and_revived_rule_restoration_and_legacy_compat(self) -> None:
        """保活计数回滚：持续活跃规则保留实时计数仅还原内容配置；复活规则恢复旧内容与旧计数；兼容旧快照。"""
        with TempDir(prefix="ppt-v32-rb-") as tmp_dir:
            with AgentStore(Path(tmp_dir) / "agent.sqlite3") as store:
                # 1. 创建两条规则 r_stay（将持续活跃）与 r_revive（将被停用后复活）
                r_stay = store.create_ppt_rule(
                    category="content",
                    tier="pinned",
                    scene_tags=["general"],
                    instruction="持续活跃规则 v1 文本",
                    status="active",
                    merged_from=["src_1"],
                )
                r_revive = store.create_ppt_rule(
                    category="style",
                    tier="contextual",
                    scene_tags=["thesis_defense"],
                    instruction="复活规则 v1 文本",
                    status="active",
                    merged_from=["src_2", "src_3"],
                )
                # 先积累一波历史计数再通过 tier 变更拍下带历史计数的目标快照 target_ver
                run0 = store.create_ppt_run("p0", scenes=["thesis_defense"], rule_version=2)
                store.record_ppt_run_injections(run0["run_id"], [r_stay, r_revive])
                store.record_ppt_rule_outcome_event(
                    run_id=run0["run_id"], rule_id=r_revive["rule_id"], event_type="user_helpful", delta=1
                )
                # 通过创建一个临时规则再停用，或直接在 v3 拍下包含上述历史计数的全量快照
                r_tmp = store.create_ppt_rule(category="visual", instruction="临时占位", status="active")
                target_ver = store.deprecate_ppt_rule(r_tmp["rule_id"])["version"]["version"]
                # 此时 target_ver 快照中：r_stay(tier='pinned', inj=1), r_revive(tier='contextual', inj=1, user_helpful=1)

                # 2. 之后：停用 r_revive，并新增 r_new；把 r_stay 降级为 contextual，且在期间积累新的实时计数
                store.deprecate_ppt_rule(r_revive["rule_id"])
                store.set_ppt_rule_tier(r_stay["rule_id"], "contextual")
                r_new = store.create_ppt_rule(category="layout", instruction="后续新增规则", status="active")

                for idx in range(1, 4):
                    rx = store.create_ppt_run(f"p{idx}", scenes=["general"], rule_version=target_ver)
                    store.record_ppt_run_injections(rx["run_id"], [r_stay, r_new])
                    store.record_ppt_rule_outcome_event(
                        run_id=rx["run_id"], rule_id=r_stay["rule_id"], event_type="static_clean", delta=1
                    )
                    if idx == 1:
                        store.record_ppt_rule_outcome_event(
                            run_id=rx["run_id"], rule_id=r_stay["rule_id"], event_type="user_helpful", delta=1
                        )
                    if idx == 2:
                        store.record_ppt_rule_outcome_event(
                            run_id=rx["run_id"], rule_id=r_stay["rule_id"], event_type="user_harmful", delta=1
                        )

                # 人为篡改已停用的 r_revive 计数，验证复活时会从快照准确还原旧计数
                with store._conn:
                    store._conn.execute(
                        "UPDATE ppt_rules SET injected_count = 99, user_helpful_count = 99 WHERE rule_id = ?",
                        (r_revive["rule_id"],),
                    )

                # 3. 回滚到 target_ver
                rb = store.rollback_ppt_rules(target_ver)
                self.assertTrue(rb["used_full_snapshot"])

                # (a) 不在目标快照中的 r_new -> deprecated
                self.assertEqual(store.get_ppt_rule(r_new["rule_id"])["status"], "deprecated")

                # (b) 持续活跃规则 r_stay -> 内容配置恢复（tier 回到 pinned、merged_from 完整），但实时计数绝对保留！
                stay_after = store.get_ppt_rule(r_stay["rule_id"])
                self.assertEqual(stay_after["status"], "active")
                self.assertEqual(stay_after["tier"], "pinned")
                self.assertEqual(stay_after["merged_from"], ["src_1"])
                self.assertEqual(stay_after["injected_count"], 4)  # 1 + 3
                self.assertEqual(stay_after["static_clean_count"], 3)
                self.assertEqual(stay_after["user_helpful_count"], 1)
                self.assertEqual(stay_after["user_harmful_count"], 1)

                # (c) 复活规则 r_revive -> 恢复 active、内容、血缘及快照里的历史计数（而非被篡改的 99）
                rev_after = store.get_ppt_rule(r_revive["rule_id"])
                self.assertEqual(rev_after["status"], "active")
                self.assertEqual(rev_after["scene_tags"], ["thesis_defense"])
                self.assertEqual(rev_after["merged_from"], ["src_2", "src_3"])
                self.assertEqual(rev_after["injected_count"], 1)
                self.assertEqual(rev_after["user_helpful_count"], 1)

                # 4. 兼容旧版 snapshot_json='[]' 快照回滚
                with store._conn:
                    store._conn.execute(
                        """
                        INSERT INTO ppt_rule_versions (active_rule_ids_json, snapshot_json, change_summary, created_at)
                        VALUES (?, '[]', '旧版仅存ID快照', '2026-01-01T00:00:00+00:00')
                        """,
                        (json.dumps([r_new["rule_id"]]),),
                    )
                legacy_ver = store.get_latest_ppt_rule_version()["version"]
                rb_legacy = store.rollback_ppt_rules(legacy_ver)
                self.assertFalse(rb_legacy["used_full_snapshot"])
                self.assertEqual([r["rule_id"] for r in rb_legacy["active_rules"]], [r_new["rule_id"]])

    def test_v3_and_legacy_schema_migration_to_v32(self) -> None:
        """验证从旧表/v3 表（含 scene_tag 与 static_helpful）平滑迁移到 v3.2（scenes_json + 物理拆分整型列 + static_clean）。"""
        with TempDir(prefix="ppt-v32-mig-") as tmp_dir:
            db_path = Path(tmp_dir) / "v3_old.sqlite3"
            conn = sqlite3.connect(str(db_path))
            conn.executescript(
                """
                CREATE TABLE ppt_runs (
                    run_id TEXT PRIMARY KEY, paper_id TEXT NOT NULL, status TEXT NOT NULL,
                    title TEXT NOT NULL DEFAULT '', audience TEXT NOT NULL DEFAULT '学术组会',
                    scene_tag TEXT NOT NULL DEFAULT 'group_meeting',
                    rule_version INTEGER NOT NULL DEFAULT 0, pptx_path TEXT, script_path TEXT,
                    outline_json TEXT NOT NULL DEFAULT '{}', check_report_json TEXT NOT NULL DEFAULT '{}',
                    user_feedback TEXT NOT NULL DEFAULT '', error TEXT,
                    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
                );
                CREATE TABLE ppt_rules (
                    rule_id TEXT PRIMARY KEY, category TEXT NOT NULL, condition TEXT NOT NULL DEFAULT '',
                    instruction TEXT NOT NULL, status TEXT NOT NULL, source TEXT NOT NULL,
                    evidence_count INTEGER NOT NULL DEFAULT 1, source_run_id TEXT,
                    supersedes_rule_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
                );
                CREATE TABLE ppt_rule_versions (
                    version INTEGER PRIMARY KEY AUTOINCREMENT,
                    active_rule_ids_json TEXT NOT NULL DEFAULT '[]',
                    change_summary TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL
                );
                CREATE TABLE ppt_rule_outcome_events (
                    event_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, rule_id TEXT NOT NULL,
                    event_type TEXT NOT NULL CHECK(event_type IN ('static_helpful', 'user_helpful', 'user_harmful')),
                    delta REAL NOT NULL, reason TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL,
                    UNIQUE (run_id, rule_id, event_type)
                );
                INSERT INTO ppt_runs (run_id, paper_id, status, scene_tag, created_at, updated_at)
                VALUES ('ppt_old1', 'paper-old', 'completed', 'thesis_defense', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
                INSERT INTO ppt_rules (rule_id, category, instruction, status, source, created_at, updated_at)
                VALUES ('rule_old1', 'layout', '旧规则', 'active', 'manual', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
                INSERT INTO ppt_rule_outcome_events (event_id, run_id, rule_id, event_type, delta, reason, created_at)
                VALUES ('evt_old1', 'ppt_old1', 'rule_old1', 'static_helpful', 0.25, 'old', '2026-01-01T00:00:00Z');
                """
            )
            conn.commit()
            conn.close()

            with AgentStore(db_path) as store:
                migrated_run = store.get_ppt_run("ppt_old1")
                self.assertEqual(migrated_run["scenes"], ["thesis_defense"])
                migrated_rule = store.get_ppt_rule("rule_old1")
                self.assertEqual(migrated_rule["static_clean_count"], 0)
                self.assertEqual(migrated_rule["user_helpful_count"], 0)
                self.assertEqual(migrated_rule["user_harmful_count"], 0)
                self.assertEqual(migrated_rule["merged_from"], [])
                self.assertNotIn("helpful_count", migrated_rule)
                self.assertNotIn("probation_remaining", migrated_rule)
                # 旧 static_helpful 事件已迁移为 static_clean 且 delta=1
                evts = store.list_ppt_rule_outcome_events(run_id="ppt_old1")
                self.assertEqual(len(evts), 1)
                self.assertEqual(evts[0]["event_type"], "static_clean")
                self.assertEqual(evts[0]["delta"], 1)


if __name__ == "__main__":
    unittest.main()

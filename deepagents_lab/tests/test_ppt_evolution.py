"""v3.2 Phase 0 单元测试（进化引擎）：EvolutionConfig、多选场景、Token 总预算截断/渲染解耦与按源拆分保守归因。"""

from pathlib import Path
from typing import Any
import unittest

from deepagents_lab.agent import AgentStore
from deepagents_lab.agent.ppt_evolution import (
    STANDARD_SCENE_TAGS,
    EvolutionConfig,
    assist_negative_feedback_attribution,
    benchmark_decks,
    compile_ppt_rules_prompt,
    consolidate_ppt_rules,
    diagnose_ppt_rules_for_sleep,
    estimate_rule_tokens,
    extract_candidate_rules,
    normalize_scene_tag,
    propose_rules_from_run,
    record_static_check_outcome,
    record_user_rule_outcome,
    start_ppt_generation,
)
from tests._tmp import TempDir


class PptEvolutionV32Tests(unittest.TestCase):
    """覆盖 v3.2 Phase 0 全部必过断言，确认无 Phase 1/2 越界逻辑与无线上打分。"""

    def test_explicit_multi_scenes_union_and_no_fragment_slugs(self) -> None:
        """显式多选场景与无碎片枚举：scenes=['group_meeting','thesis_defense'] 命中并集；未知 audience 回落 'general'。"""
        self.assertEqual(len(STANDARD_SCENE_TAGS), 5)
        self.assertEqual(normalize_scene_tag("学术组会"), "group_meeting")
        self.assertEqual(normalize_scene_tag("论文答辩"), "thesis_defense")
        self.assertEqual(normalize_scene_tag("学术会议"), "conference_talk")
        self.assertEqual(normalize_scene_tag("课堂展示"), "course_presentation")
        self.assertEqual(normalize_scene_tag("投资人路演专场"), "general")
        self.assertEqual(normalize_scene_tag("custom_slug_xyz"), "general")

        with TempDir(prefix="ppt-v32-scenes-") as tmp_dir:
            with AgentStore(Path(tmp_dir) / "agent.sqlite3") as store:
                r_gen = store.create_ppt_rule(category="layout", scene_tags=["general"], instruction="通用规则", status="active")
                r_grp = store.create_ppt_rule(category="content", scene_tags=["group_meeting"], instruction="组会规则", status="active")
                r_def = store.create_ppt_rule(category="style", scene_tags=["thesis_defense"], instruction="答辩规则", status="active")
                r_cnf = store.create_ppt_rule(category="visual", scene_tags=["conference_talk"], instruction="会议规则", status="active")

                # 显式多选 scenes=['group_meeting', 'thesis_defense'] -> 命中 general ∪ group_meeting ∪ thesis_defense
                c_multi = compile_ppt_rules_prompt(
                    store, scenes=["group_meeting", "thesis_defense"], audience="学术会议"
                )
                self.assertEqual(c_multi["scenes"], ["group_meeting", "thesis_defense"])
                self.assertEqual(set(c_multi["rule_ids"]), {r_gen["rule_id"], r_grp["rule_id"], r_def["rule_id"]})
                self.assertNotIn(r_cnf["rule_id"], c_multi["rule_ids"])

                # scenes 为空且 audience 为未知文案 -> 回落 ['general']，仅命中 general 规则
                c_fallback = compile_ppt_rules_prompt(store, audience="投资人路演专场")
                self.assertEqual(c_fallback["scenes"], ["general"])
                self.assertEqual(c_fallback["rule_ids"], [r_gen["rule_id"]])

                # extract_candidate_rules 默认填 ['general']
                cands = extract_candidate_rules(audience="学术组会", check_report={}, user_feedback="控制字数精简")
                self.assertEqual(cands[0]["scene_tags"], ["general"])

    def test_token_budget_truncation_and_decoupled_render_order(self) -> None:
        """Token 截断与渲染解耦：超 max_rule_tokens 按 (pinned, injected < trial_floor, updated_at) 截断，渲染仍按 (tier, category, created_at, rule_id)。"""
        with TempDir(prefix="ppt-v32-tok-") as tmp_dir:
            with AgentStore(Path(tmp_dir) / "agent.sqlite3") as store:
                # 故意把 created_at 与 keep_priority 交错排列，验证截断与渲染彻底解耦
                r_ctx_vet = store.create_ppt_rule(
                    category="layout", tier="contextual", scene_tags=["general"],
                    instruction="老牌常规布局规则一二三四五六七八九十", status="active", rule_id="rule_a_vet",
                )
                r_ctx_fresh = store.create_ppt_rule(
                    category="visual", tier="contextual", scene_tags=["general"],
                    instruction="新人常规视觉规则一二三四五六七八九十", status="active", rule_id="rule_b_fresh",
                )
                r_pin_style = store.create_ppt_rule(
                    category="style", tier="pinned", scene_tags=["general"],
                    instruction="核心硬偏好风格规则一二三四五六七八九十", status="active", rule_id="rule_c_pin_style",
                )
                r_pin_layout = store.create_ppt_rule(
                    category="layout", tier="pinned", scene_tags=["general"],
                    instruction="核心硬偏好布局规则一二三四五六七八九十", status="active", rule_id="rule_d_pin_layout",
                )
                # 设 r_ctx_vet 为老规则（injected_count = 6 >= trial_floor=5），且 updated_at 更新更晚，
                # 但因 r_ctx_fresh 处于试用保护期（injected_count = 1 < 5），截断时应保留 r_ctx_fresh、截断 r_ctx_vet！
                with store._conn:
                    store._conn.execute(
                        "UPDATE ppt_rules SET injected_count = 6, updated_at = '2026-12-09T00:00:00Z' WHERE rule_id = ?",
                        (r_ctx_vet["rule_id"],),
                    )
                    store._conn.execute(
                        "UPDATE ppt_rules SET injected_count = 1, updated_at = '2026-12-01T00:00:00Z' WHERE rule_id = ?",
                        (r_ctx_fresh["rule_id"],),
                    )
                    store._conn.execute(
                        "UPDATE ppt_rules SET injected_count = 10, created_at = '2026-12-01T00:00:01Z' WHERE rule_id = ?",
                        (r_pin_style["rule_id"],),
                    )
                    store._conn.execute(
                        "UPDATE ppt_rules SET injected_count = 10, created_at = '2026-12-01T00:00:02Z' WHERE rule_id = ?",
                        (r_pin_layout["rule_id"],),
                    )

                # 计算 3 条规则恰好能装下的精确预算（总计 4 条，刚好截断第 4 条 r_ctx_vet）
                tok_sum_top3 = (
                    estimate_rule_tokens(r_pin_style)
                    + estimate_rule_tokens(r_pin_layout)
                    + estimate_rule_tokens(r_ctx_fresh)
                )
                cfg = EvolutionConfig(max_rule_tokens=tok_sum_top3, trial_floor=5, soft_rule_limit=15, max_pinned=6)
                compiled = compile_ppt_rules_prompt(store, scenes=["general"], config=cfg)

                self.assertEqual(compiled["config_version"], "v3.2")
                self.assertTrue(compiled["consolidation_required"])
                self.assertTrue(compiled["consolidation_recommended"])
                self.assertEqual(compiled["truncated_rule_ids"], [r_ctx_vet["rule_id"]])
                # 渲染顺序严格解耦：pinned(layout -> style) 在前，contextual(visual) 在后
                self.assertEqual(
                    compiled["rule_ids"],
                    [r_pin_layout["rule_id"], r_pin_style["rule_id"], r_ctx_fresh["rule_id"]],
                )
                # 验证 prompt_block 内文本顺序与 rule_ids 一致
                txt = compiled["prompt_block"]
                self.assertLess(txt.index("核心硬偏好布局规则"), txt.index("核心硬偏好风格规则"))
                self.assertLess(txt.index("核心硬偏好风格规则"), txt.index("新人常规视觉规则"))

    def test_count_isolation_updated_at_frozen_and_strict_injection_validation(self) -> None:
        """计数物理隔离 + updated_at 冻结 + Prefix Cache 逐字节一致 + 正负反馈严格校验注入列表。"""
        with TempDir(prefix="ppt-v32-iso-") as tmp_dir:
            with AgentStore(Path(tmp_dir) / "agent.sqlite3") as store:
                r_lay = store.create_ppt_rule(category="layout", scene_tags=["general"], instruction="布局约束", status="active")
                r_cnt = store.create_ppt_rule(category="content", scene_tags=["general"], instruction="内容约束", status="active")
                r_sty = store.create_ppt_rule(category="style", scene_tags=["general"], instruction="风格约束", status="active")
                r_vis = store.create_ppt_rule(category="visual", scene_tags=["general"], instruction="视觉约束", status="active")
                r_other = store.create_ppt_rule(
                    category="content", scene_tags=["thesis_defense"], instruction="答辩未注入规则", status="active"
                )

                prompt_before = compile_ppt_rules_prompt(store, scenes=["group_meeting"])["full_system_prompt"]
                orig_ts = {r["rule_id"]: r["updated_at"] for r in store.list_ppt_rules(status="active")}

                started = start_ppt_generation(store, paper_id="paper-1", scenes=["group_meeting"])
                run_id = started["run"]["run_id"]
                self.assertEqual(started["run"]["scenes"], ["group_meeting"])
                self.assertNotIn(r_other["rule_id"], started["injected_rule_ids"])

                # 静态质检：layout 报错，content/visual 零缺陷，style 不加分，报错不记有害
                s1 = record_static_check_outcome(
                    store,
                    run_id=run_id,
                    check_report={"passed": False, "issues": [{"code": "too_many_bullets", "dimension": "layout"}]},
                )
                s2 = record_static_check_outcome(
                    store,
                    run_id=run_id,
                    check_report={"passed": False, "issues": [{"code": "too_many_bullets", "dimension": "layout"}]},
                )
                self.assertEqual(len(s1["recorded_events"]), 2)
                self.assertEqual(len(s2["recorded_events"]), 0)

                # 计数物理隔离：static_clean 只进 static_clean_count，永不混入 user_helpful_count
                cnt_after = store.get_ppt_rule(r_cnt["rule_id"])
                self.assertEqual(cnt_after["static_clean_count"], 1)
                self.assertEqual(cnt_after["user_helpful_count"], 0)
                self.assertEqual(cnt_after["user_harmful_count"], 0)
                self.assertEqual(store.get_ppt_rule(r_sty["rule_id"])["static_clean_count"], 0)
                self.assertEqual(store.get_ppt_rule(r_lay["rule_id"])["user_harmful_count"], 0)

                # 无论 helpful=True 还是 helpful=False，显式传入未注入规则均严格抛 ValueError
                with self.assertRaises(ValueError):
                    record_user_rule_outcome(store, run_id=run_id, helpful=True, target_rule_ids=[r_other["rule_id"]])
                with self.assertRaises(ValueError):
                    record_user_rule_outcome(store, run_id=run_id, helpful=False, target_rule_ids=[r_other["rule_id"]])

                # helpful=False 不指定 target_rule_ids -> 保守拒绝连坐
                u_skip = record_user_rule_outcome(store, run_id=run_id, helpful=False)
                self.assertEqual(u_skip["recorded_events"], [])

                # 显式正向与显式负向归因（物理分列）
                record_user_rule_outcome(store, run_id=run_id, helpful=True, target_rule_ids=[r_vis["rule_id"]])
                record_user_rule_outcome(store, run_id=run_id, helpful=False, target_rule_ids=[r_lay["rule_id"]])
                self.assertEqual(store.get_ppt_rule(r_vis["rule_id"])["static_clean_count"], 1)
                self.assertEqual(store.get_ppt_rule(r_vis["rule_id"])["user_helpful_count"], 1)
                self.assertEqual(store.get_ppt_rule(r_lay["rule_id"])["user_harmful_count"], 1)

                # 所有计数写入后，每条规则的 updated_at 完全冻结，且编译 Prompt 逐字节一致
                for r in store.list_ppt_rules(status="active"):
                    self.assertEqual(r["updated_at"], orig_ts[r["rule_id"]])
                prompt_after = compile_ppt_rules_prompt(store, scenes=["group_meeting"])["full_system_prompt"]
                self.assertEqual(prompt_before, prompt_after)

    def test_deterministic_reconcile_still_protects_numeric_and_scene_differences(self) -> None:
        """验证 v3.2 下无 LLM 裁决依然保护改数字与不同场景规则不误杀。"""
        with TempDir(prefix="ppt-v32-rec-") as tmp_dir:
            with AgentStore(Path(tmp_dir) / "agent.sqlite3") as store:
                r_num = store.create_ppt_rule(
                    category="layout", scene_tags=["general"],
                    instruction="每页要点不超过 4 条，单条不超过 30 字。", status="active",
                )
                run = store.create_ppt_run("p1", scenes=["group_meeting"])
                res = propose_rules_from_run(
                    store, run_id=run["run_id"], user_feedback="每页要点不超过 3 条，单条不超过 20 字。"
                )
                self.assertEqual(len(res["superseded_candidates"]), 1)
                self.assertEqual(res["superseded_candidates"][0]["supersedes_rule_id"], r_num["rule_id"])

    def test_phase1_benchmark_decks_full_vs_zero_rules(self) -> None:
        """Phase 1：验证 benchmark_decks 仅跑「全量规则 vs 零规则」全局缺陷对比曲线。"""
        with TempDir(prefix="ppt-p1-bench-") as tmp_dir:
            with AgentStore(Path(tmp_dir) / "agent.sqlite3") as store:
                store.create_ppt_rule(
                    category="layout",
                    scene_tags=["general"],
                    instruction="每页要点不超过 3 条。",
                    status="active",
                )
                cases = [
                    {"paper_id": "p1", "scenes": ["group_meeting"]},
                    {"paper_id": "p2", "scenes": ["thesis_defense"]},
                ]

                def fake_runner(_case: dict[str, Any], system_prompt: str) -> dict[str, Any]:
                    # 全量规则比零规则减少了布局阻塞缺陷
                    if "每页要点不超过 3 条" in system_prompt:
                        return {"passed": True, "blocking_issues": [], "advisory_issues": []}
                    return {
                        "passed": False,
                        "blocking_issues": [{"code": "too_many_bullets", "dimension": "layout"}],
                        "advisory_issues": [{"code": "title_too_long", "dimension": "layout"}],
                    }

                bench = benchmark_decks(store, cases, runner=fake_runner)
                self.assertEqual(bench["zero_rules"]["pass_rate"], 0.0)
                self.assertEqual(bench["full_rules"]["pass_rate"], 1.0)
                self.assertEqual(bench["global_delta"]["pass_rate_delta"], 1.0)
                self.assertEqual(bench["global_delta"]["blocking_reduction"], 2)
                self.assertEqual(bench["global_delta"]["advisory_reduction"], 2)
                self.assertEqual(len(bench["cases"]), 2)

    def test_phase1_sleep_diagnosis_discrete_thresholds_and_graduate_to_code(self) -> None:
        """Phase 1：验证离散阈值诊断（无伪概率）、pinned 保护与 Graduate to Code 提示。"""
        with TempDir(prefix="ppt-p1-diag-") as tmp_dir:
            with AgentStore(Path(tmp_dir) / "agent.sqlite3") as store:
                r_poor_ctx = store.create_ppt_rule(
                    category="content", tier="contextual", instruction="低效上下文规则", status="active"
                )
                r_poor_pin = store.create_ppt_rule(
                    category="style", tier="pinned", instruction="争议硬偏好", status="active"
                )
                r_grad = store.create_ppt_rule(
                    category="layout", tier="contextual", instruction="严格控制每行像素宽度不超过 600px", status="active"
                )
                with store._conn:
                    # 满足 contextual + injected>=5 + user_harmful>=2 + harmful>helpful -> low_performers
                    store._conn.execute(
                        "UPDATE ppt_rules SET injected_count=6, user_helpful_count=1, user_harmful_count=2 WHERE rule_id=?",
                        (r_poor_ctx["rule_id"],),
                    )
                    # pinned 即使负面高也绝不进 low_performers，只出 demote/compress 建议
                    store._conn.execute(
                        "UPDATE ppt_rules SET injected_count=6, user_helpful_count=0, user_harmful_count=3 WHERE rule_id=?",
                        (r_poor_pin["rule_id"],),
                    )
                    # 高注入(>=8) + 0有害 + 极低静态通过率(1/10=10% < 25%) -> graduate_to_code_candidates
                    store._conn.execute(
                        "UPDATE ppt_rules SET injected_count=10, static_clean_count=1, user_harmful_count=0 WHERE rule_id=?",
                        (r_grad["rule_id"],),
                    )

                diag = diagnose_ppt_rules_for_sleep(store)
                self.assertEqual(diag["distribution"]["total_active"], 3)
                self.assertEqual(diag["distribution"]["total_pinned"], 1)
                self.assertEqual([x["rule_id"] for x in diag["low_performers"]], [r_poor_ctx["rule_id"]])
                self.assertEqual([x["rule_id"] for x in diag["pinned_review_suggestions"]], [r_poor_pin["rule_id"]])
                self.assertEqual(diag["pinned_review_suggestions"][0]["recommended_actions"], ["demote", "compress"])
                self.assertEqual([x["rule_id"] for x in diag["graduate_to_code_candidates"]], [r_grad["rule_id"]])
                self.assertNotIn("posterior_win_rate", diag["low_performers"][0])

    def test_phase1_feedback_attribution_assistant_and_readonly_consolidate_preview(self) -> None:
        """Phase 1：验证轻量负反馈归因助手（只读不写库）与 consolidate_ppt_rules(apply=False) 只读预览及硬校验。"""
        with TempDir(prefix="ppt-p1-prev-") as tmp_dir:
            with AgentStore(Path(tmp_dir) / "agent.sqlite3") as store:
                r_pin = store.create_ppt_rule(
                    category="content", tier="pinned", scene_tags=["general"],
                    source="user_feedback", instruction="每页要点不超过 3 条。", status="active",
                )
                r_ctx = store.create_ppt_rule(
                    category="content", tier="contextual", scene_tags=["general"],
                    source="static_check", instruction="单条要点控制在 25 字以内。", status="active",
                )
                r_def = store.create_ppt_rule(
                    category="content", tier="contextual", scene_tags=["thesis_defense"],
                    source="manual", instruction="答辩页展示创新点编号。", status="active",
                )
                r_ret = store.create_ppt_rule(
                    category="layout", tier="contextual", scene_tags=["general"],
                    source="static_check", instruction="待淘汰低效规则。", status="active",
                )
                with store._conn:
                    store._conn.execute(
                        "UPDATE ppt_rules SET evidence_count=3, injected_count=10, static_clean_count=8, user_helpful_count=4 WHERE rule_id=?",
                        (r_pin["rule_id"],),
                    )
                    store._conn.execute(
                        "UPDATE ppt_rules SET evidence_count=1, injected_count=6, static_clean_count=2, user_harmful_count=2 WHERE rule_id=?",
                        (r_ctx["rule_id"],),
                    )

                # 1. 轻量负反馈归因助手（确定性兜底）：只读建议，绝不写 user_harmful_count
                started = start_ppt_generation(store, paper_id="p1", scenes=["group_meeting"])
                assist = assist_negative_feedback_attribution(
                    store,
                    run_id=started["run"]["run_id"],
                    user_feedback="内容要点还是太多太啰嗦，单条字数超了",
                )
                self.assertGreater(len(assist["suspected_rules"]), 0)
                self.assertEqual(store.get_ppt_rule(r_ctx["rule_id"])["user_harmful_count"], 2)  # 助手未改库

                # 2. consolidate_ppt_rules(apply=False) 只读预览 + 4 重硬校验 + 整数折算
                def mock_consolidator(_: dict[str, Any]) -> dict[str, Any]:
                    return {
                        "retire_rule_ids": [r_ret["rule_id"], r_pin["rule_id"]],  # r_pin 禁止 retire -> 转 demote 并报错
                        "merge_groups": [
                            {
                                "source_rule_ids": [r_pin["rule_id"], r_def["rule_id"]],  # 禁止 general 与专属混并
                                "category": "content",
                                "instruction": "非法混并",
                            },
                            {
                                "source_rule_ids": [r_pin["rule_id"], r_ctx["rule_id"]],  # 合法合并
                                "category": "content",
                                "instruction": "每页 ≤ 3 条要点且单条 ≤ 25 字。",
                            },
                        ],
                        "change_summary": "Phase 1 只读预览测试",
                    }

                preview = consolidate_ppt_rules(store, consolidator=mock_consolidator, apply=False, min_active_rules=4)
                self.assertTrue(preview["preview_only"])
                self.assertFalse(preview["applied"])
                self.assertTrue(preview["needed"])
                self.assertEqual(preview["retire_rule_ids"], [r_ret["rule_id"]])
                self.assertEqual(len(preview["validation_errors"]), 2)
                self.assertEqual(len(preview["merge_groups"]), 1)
                mg = preview["merge_groups"][0]
                self.assertEqual(mg["tier"], "pinned")
                self.assertEqual(mg["source"], "user_feedback")
                # 整数折算 round(mean * 0.8): inj=(11+7)/2*0.8=7.2->7, static=(8+2)/2*0.8=4, helpful=(4+0)/2*0.8=1.6->2
                self.assertEqual(mg["injected_count"], 7)
                self.assertEqual(mg["static_clean_count"], 4)
                self.assertEqual(mg["user_helpful_count"], 2)
                # 验证数据库完全未改动
                self.assertEqual(len(store.list_ppt_rules(status="active")), 4)

                # Phase 2：存在非法项时 apply=True 严格抛 ValueError 阻断，且数据库保持原状
                with self.assertRaises(ValueError):
                    consolidate_ppt_rules(store, consolidator=mock_consolidator, apply=True, min_active_rules=4)
                self.assertEqual(len(store.list_ppt_rules(status="active")), 4)

                # Phase 2：合法提案 apply=True 原子落库（淘汰 + 合并 + 血缘 + 强制 tier/source 继承 + 版本快照 + 回滚）
                def valid_consolidator(_: dict[str, Any]) -> dict[str, Any]:
                    return {
                        "retire_rule_ids": [r_ret["rule_id"]],
                        "merge_groups": [
                            {
                                "source_rule_ids": [r_pin["rule_id"], r_ctx["rule_id"]],
                                "category": "content",
                                "condition": "所有内容页",
                                "instruction": "每页 ≤ 3 条要点且单条 ≤ 25 字。",
                            }
                        ],
                        "change_summary": "Phase 2 睡眠合并落库",
                    }

                pre_ver = store.get_latest_ppt_rule_version()["version"]
                applied = consolidate_ppt_rules(store, consolidator=valid_consolidator, apply=True, min_active_rules=4)
                self.assertTrue(applied["applied"])
                self.assertFalse(applied["preview_only"])
                self.assertEqual(applied["retire_rule_ids"], [r_ret["rule_id"]])
                self.assertEqual(len(applied["created_rules"]), 1)

                merged = applied["created_rules"][0]
                self.assertEqual(merged["status"], "active")
                self.assertEqual(merged["tier"], "pinned")
                self.assertEqual(merged["source"], "user_feedback")
                self.assertEqual(merged["scene_tags"], ["general"])
                self.assertEqual(merged["merged_from"], [r_pin["rule_id"], r_ctx["rule_id"]])
                self.assertEqual(merged["injected_count"], 7)
                self.assertEqual(merged["static_clean_count"], 4)
                self.assertEqual(merged["user_helpful_count"], 2)
                self.assertEqual(store.get_ppt_rule(r_ret["rule_id"])["status"], "deprecated")
                self.assertEqual(store.get_ppt_rule(r_pin["rule_id"])["status"], "deprecated")
                self.assertEqual(store.get_ppt_rule(r_ctx["rule_id"])["status"], "deprecated")
                self.assertEqual({r["rule_id"] for r in store.list_ppt_rules(status="active")}, {merged["rule_id"], r_def["rule_id"]})

                # 回滚到合并前版本：原 4 条规则完整恢复，合并产物停用
                rb = store.rollback_ppt_rules(pre_ver)
                self.assertTrue(rb["used_full_snapshot"])
                self.assertEqual(
                    {r["rule_id"] for r in store.list_ppt_rules(status="active")},
                    {r_pin["rule_id"], r_ctx["rule_id"], r_def["rule_id"], r_ret["rule_id"]},
                )
                self.assertEqual(store.get_ppt_rule(r_pin["rule_id"])["tier"], "pinned")
                self.assertEqual(store.get_ppt_rule(merged["rule_id"])["status"], "deprecated")


if __name__ == "__main__":
    unittest.main()

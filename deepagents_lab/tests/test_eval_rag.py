"""eval_rag 离线单元测试：验证 Hit@K、MRR、Object Hit@K、负样本及端到端假模型评测。"""

import json
import unittest
from pathlib import Path

from tests._tmp import TempDir

from deepagents_lab.eval_rag import (
    _AgentCheckpoint,
    _select_questions_stratified,
    evaluate_single_question,
    run_evaluation,
    run_suite_evaluation,
    summarize_agent_trajectories,
    summarize_results,
)
from deepagents_lab.mineru import MinerUDocument
from deepagents_lab.parent_chlid import build_parent_child
from deepagents_lab.visual_search import VisualIndex


def _write_fake_mineru_dir(root: Path) -> Path:
    """在指定目录下构造包含正文、带题注图、无题注表与公式的最小 MinerU v2 夹具。

    参数：
        root：临时目录根路径，将在其下创建 images/ 与 sample_content_list_v2.json。
    """
    images_dir = root / "images"
    images_dir.mkdir(parents=True, exist_ok=True)
    # 写入最小占位裁图文件，用于离线验证 _has_valid_image 与 sent_images 计数。
    for name in ("fig1.jpg", "table1.jpg", "eq1.jpg"):
        (images_dir / name).write_bytes(b"\xff\xd8\xff\xd9")

    # 第 1 页：标题 + 正文 + 带题注图（直接命中场景）
    # 第 2 页：标题 + 正文（讨论电压暂降与谐波）+ 无题注表（仅正文可命中，靠父块顺藤摸瓜带出表格）
    # 第 3 页：标题 + 公式 + 公式说明正文
    pages = [
        [
            {
                "type": "title",
                "bbox": [50, 50, 500, 90],
                "content": {"level": 1, "title_content": [{"type": "text", "content": "1 架构概览"}]},
            },
            {
                "type": "paragraph",
                "bbox": [50, 100, 900, 220],
                "content": {
                    "paragraph_content": [
                        {
                            "type": "text",
                            "content": "系统采用双流跨模态注意力架构，将时域波形与频域谱图对齐融合。",
                        }
                    ]
                },
            },
            {
                "type": "image",
                "bbox": [100, 240, 850, 520],
                "content": {
                    "image_source": {"path": "images/fig1.jpg"},
                    "image_caption": [{"type": "text", "content": "Fig. 1 双流跨模态注意力整体拓扑结构图"}],
                },
            },
        ],
        [
            {
                "type": "title",
                "bbox": [50, 50, 500, 90],
                "content": {"level": 1, "title_content": [{"type": "text", "content": "2 电能质量扰动实验"}]},
            },
            {
                "type": "paragraph",
                "bbox": [50, 100, 900, 240],
                "content": {
                    "paragraph_content": [
                        {
                            "type": "text",
                            "content": "针对电压暂降、谐波畸变和振荡暂态三类扰动，我们在公开数据集上完成了准确率对比实验。",
                        }
                    ]
                },
            },
            {
                "type": "table",
                "bbox": [80, 260, 900, 500],
                "content": {
                    "image_source": {"path": "images/table1.jpg"},
                    "table_caption": [],
                    "html": "<table><tr><td>Model</td><td>Acc</td></tr><tr><td>Ours</td><td>99.2%</td></tr></table>",
                },
            },
        ],
        [
            {
                "type": "title",
                "bbox": [50, 50, 500, 90],
                "content": {"level": 1, "title_content": [{"type": "text", "content": "3 损失函数定义"}]},
            },
            {
                "type": "equation_interline",
                "bbox": [120, 120, 820, 190],
                "content": {
                    "image_source": {"path": "images/eq1.jpg"},
                    "math_content": r"\mathcal{L}_{total} = \alpha \mathcal{L}_{ce} + \beta \mathcal{L}_{align}",
                },
            },
            {
                "type": "paragraph",
                "bbox": [50, 210, 900, 310],
                "content": {
                    "paragraph_content": [
                        {
                            "type": "text",
                            "content": "其中权重系数 alpha 控制交叉熵分类损失，beta 控制跨模态对齐损失。",
                        }
                    ]
                },
            },
        ],
    ]
    (root / "sample_content_list_v2.json").write_text(
        json.dumps(pages, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    return root


class EvalRagTests(unittest.TestCase):
    """验证 RAG 评测器核心指标与离线端到端流程。"""

    def test_hit_mrr_object_hit_direct_and_related(self) -> None:
        """验证 Hit@K、MRR 以及 Object Hit@K 正确区分直接命中与父块顺藤摸瓜命中。"""
        with TempDir() as tmp:
            mineru_dir = _write_fake_mineru_dir(Path(tmp) / "paper_a")
            doc = MinerUDocument(mineru_dir)
            parents, children = build_parent_child(doc, "paper_a")
            index = VisualIndex("paper_a", doc, text_children=children, parents=parents)

            # 1) 直接命中带题注图（p1-b2）
            q_direct_fig = {
                "id": "q_fig",
                "category": "figure",
                "query": "Fig. 1 双流跨模态注意力整体拓扑结构图",
                "answerable": True,
                "expected_pages": [1],
                "expected_object_kinds": ["figure"],
                "expected_block_ids": ["p1-b2"],
            }
            rec_fig = evaluate_single_question(q_direct_fig, index, k=6, top_k=4)
            self.assertTrue(rec_fig["page_hit"])
            self.assertGreater(rec_fig["reciprocal_rank"], 0.0)
            self.assertTrue(rec_fig["direct_object_hit"])
            self.assertFalse(rec_fig["related_object_hit"])
            self.assertTrue(rec_fig["object_hit"])
            self.assertGreaterEqual(rec_fig["sent_image_count"], 1)

            # 2) 无题注表格（p2-b5）本身不含“电压暂降/谐波畸变”，靠命中第 2 页正文父块顺藤摸瓜带出表格裁图
            q_related_table = {
                "id": "q_tab",
                "category": "table",
                "query": "电压暂降 谐波畸变 振荡暂态 准确率对比实验",
                "answerable": True,
                "expected_pages": [2],
                "expected_object_kinds": ["table"],
                "expected_block_ids": ["p2-b5"],
            }
            rec_tab = evaluate_single_question(q_related_table, index, k=6, top_k=2, max_parents=2)
            self.assertTrue(rec_tab["page_hit"])
            self.assertEqual(rec_tab["reciprocal_rank"], 1.0)
            self.assertFalse(rec_tab["direct_object_hit"])
            self.assertTrue(rec_tab["related_object_hit"])
            self.assertTrue(rec_tab["object_hit"])
            self.assertGreaterEqual(rec_tab["sent_image_count"], 1)

            # 3) 负样本（answerable=False）不应计入可回答题的 Hit@K / MRR 分母
            q_unans = {
                "id": "q_neg",
                "category": "unanswerable",
                "query": "量子退火芯片的低温超导延迟是多少",
                "answerable": False,
                "expected_pages": [],
            }
            rec_neg = evaluate_single_question(q_unans, index, k=6, top_k=4)
            self.assertFalse(rec_neg["answerable"])

            summary = summarize_results([rec_fig, rec_tab, rec_neg])
            self.assertEqual(summary["total_questions"], 3)
            self.assertEqual(summary["answerable_count"], 2)
            self.assertEqual(summary["unanswerable_count"], 1)
            self.assertEqual(summary["object_question_count"], 2)
            self.assertEqual(summary["hit_at_k"], 1.0)
            self.assertEqual(summary["object_hit_at_k"], 1.0)
            self.assertEqual(summary["direct_object_hit_count"], 1)
            self.assertEqual(summary["related_object_hit_count"], 1)

    def test_end_to_end_with_fake_caller_and_suite(self) -> None:
        """验证注入假回答器时的引用合法率统计及多篇套件汇总（零 API 调用）。"""
        with TempDir() as tmp:
            root = Path(tmp)
            mineru_dir = _write_fake_mineru_dir(root / "paper_a")
            dataset_path = root / "eval_a.json"
            dataset_path.write_text(
                json.dumps(
                    {
                        "dataset_name": "demo_eval",
                        "paper_id": "paper_a",
                        "questions": [
                            {
                                "id": "q1",
                                "category": "formula",
                                "query": "alpha 交叉熵分类损失 beta 跨模态对齐损失",
                                "answerable": True,
                                "expected_pages": [3],
                                "expected_object_kinds": ["formula"],
                                "expected_block_ids": ["p3-b7"],
                            },
                            {
                                "id": "q2",
                                "category": "text_fact",
                                "query": "双流跨模态注意力架构",
                                "answerable": True,
                                "expected_pages": [1],
                            },
                        ],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            # 假回答器：第 1 题返回合法引用 [E1]，第 2 题故意捏造非法引用 [E99]
            calls = {"n": 0}

            def fake_caller(messages: list[dict]) -> str:
                """离线假回答器，依次返回合法引用与非法引用以验证校验率统计。

                参数：
                    messages：build_multimodal_messages 构造的消息列表。
                """
                calls["n"] += 1
                if calls["n"] == 1:
                    return "根据公式与正文，alpha 控制交叉熵损失 [E1]。"
                return "本文采用双流架构 [E99]。"

            index_dir = root / "idx_a"
            report = run_evaluation(
                dataset_path,
                mineru_dir,
                index_dir=index_dir,
                with_answer=True,
                caller=fake_caller,
            )
            self.assertTrue((index_dir / "index_meta.json").is_file())
            self.assertEqual(report["mode"], "bm25")
            self.assertEqual(report["summary"]["hit_at_k"], 1.0)
            self.assertEqual(report["summary"]["object_hit_at_k"], 1.0)
            self.assertEqual(report["summary"]["citation_ok_rate"], 0.5)

            # 验证多论文套件入口可复用索引并汇总结果
            suite_path = root / "suite.json"
            suite_path.write_text(
                json.dumps(
                    {
                        "suite_name": "demo_suite",
                        "papers": [
                            {
                                "paper_id": "paper_a",
                                "dataset": "eval_a.json",
                                "mineru_dir": "paper_a",
                            }
                        ],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            suite_report = run_suite_evaluation(suite_path, base_dir=root, index_root=root / "suite_idx")
            self.assertEqual(suite_report["dataset_name"], "demo_suite")
            self.assertEqual(suite_report["summary"]["total_questions"], 2)
            self.assertIn("paper_a", suite_report["summary"]["by_paper"])

    def test_agent_mode_with_fake_callers(self) -> None:
        """验证 --agent 路径可注入假模型跑完整图，并产出轨迹汇总（零 API 调用）。"""
        with TempDir() as tmp:
            root = Path(tmp)
            mineru_dir = _write_fake_mineru_dir(root / "paper_agent")
            dataset_path = root / "eval_agent.json"
            dataset_path.write_text(
                json.dumps(
                    {
                        "dataset_name": "demo_agent_eval",
                        "paper_id": "paper_agent",
                        "questions": [
                            {
                                "id": "a1",
                                "category": "text_fact",
                                "query": "双流跨模态注意力架构",
                                "answerable": True,
                                "expected_pages": [1],
                            },
                            {
                                "id": "a2",
                                "category": "unanswerable",
                                "query": "量子退火芯片的低温超导延迟是多少",
                                "answerable": False,
                                "expected_pages": [],
                            },
                        ],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            def fake_planner(payload: dict) -> dict:
                """离线假规划器：始终按 paper_qa 生成一条子查询。

                参数：
                    payload：图状态中传给 planner 的上下文字典。
                """
                question = str(payload.get("question") or "")
                return {
                    "route": "paper_qa",
                    "complexity": "simple",
                    "resolved_question": question,
                    "sub_queries": [{"query": question, "bm25_query": question}],
                    "need_visual_ids": [],
                    "need_parent_ids": [],
                    "calculations": [],
                }

            def fake_reflector(_payload: dict) -> dict:
                """离线假反思器：一次检索后直接判定证据充分。

                参数：
                    _payload：图状态中传给 reflector 的上下文字典。
                """
                return {"sufficient": True, "reason": "offline_test"}

            def fake_answerer(_messages: list[dict]) -> str:
                """离线假回答器：返回带合法引用编号的固定回答。

                参数：
                    _messages：多模态消息列表。
                """
                return "离线测试回答 [E1]。"

            report = run_evaluation(
                dataset_path,
                mineru_dir,
                agent=True,
                agent_callers=(fake_planner, fake_reflector, fake_answerer),
                agent_max_questions=2,
            )

            self.assertEqual(report["mode"], "bm25+agent")
            self.assertEqual(report["pipeline"], "agent")
            agent_summary = report["summary"]["agent"]
            self.assertIsNotNone(agent_summary)
            self.assertEqual(agent_summary["count"], 2)
            self.assertEqual(agent_summary["route_valid_rate"], 1.0)
            self.assertEqual(agent_summary["budget_compliance_rate"], 1.0)
            # agent 模式不产出检索 Hit/MRR，汇总应为 None 而不是误报。
            self.assertIsNone(report["summary"]["hit_at_k"])
            for record in report["results"]:
                self.assertIn("agent", record)
                self.assertIn("tool_traces", record["agent"])
                self.assertIn("stop_reason", record["agent"])
                self.assertIn("complexity", record["agent"])
                self.assertIsInstance(record["agent"]["usage"], dict)

            # 题型过滤：只保留指定类别，用于公式/图表定向 A/B。
            filtered = run_evaluation(
                dataset_path,
                mineru_dir,
                agent=True,
                agent_callers=(fake_planner, fake_reflector, fake_answerer),
                agent_categories=["unanswerable"],
            )
            self.assertEqual(filtered["summary"]["total_questions"], 1)
            self.assertEqual(filtered["results"][0]["category"], "unanswerable")
            self.assertEqual(filtered["params"]["agent_categories"], ["unanswerable"])

    def test_agent_error_isolation_and_resume(self) -> None:
        """验证单题失败不中断整轮、错误计入 error_count，且 --resume 会跳过已完成题。"""
        with TempDir() as tmp:
            root = Path(tmp)
            mineru_dir = _write_fake_mineru_dir(root / "paper_resume")
            dataset_path = root / "eval_resume.json"
            dataset_path.write_text(
                json.dumps(
                    {
                        "dataset_name": "demo_resume",
                        "paper_id": "paper_resume",
                        "questions": [
                            {
                                "id": "r1",
                                "category": "text_fact",
                                "query": "双流跨模态注意力架构",
                                "answerable": True,
                                "expected_pages": [1],
                            },
                            {
                                "id": "r2",
                                "category": "text_fact",
                                "query": "触发失败的查询",
                                "answerable": True,
                                "expected_pages": [2],
                            },
                        ],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            def fake_reflector(_payload: dict) -> dict:
                """离线假反思器：一次检索后直接判定充分。"""
                return {"sufficient": True, "reason": "offline_test"}

            def fake_answerer(_messages: list[dict]) -> str:
                """离线假回答器：返回合法引用。"""
                return "离线测试回答 [E1]。"

            def failing_planner(payload: dict) -> dict:
                """遇到特定查询时抛错，用于验证单题失败隔离。"""
                question = str(payload.get("question") or "")
                if "触发失败" in question:
                    raise RuntimeError("simulated transport failure")
                return {
                    "route": "paper_qa",
                    "complexity": "simple",
                    "resolved_question": question,
                    "sub_queries": [{"query": question, "bm25_query": question}],
                    "need_visual_ids": [],
                    "need_parent_ids": [],
                    "calculations": [],
                }

            checkpoint_path = root / "checkpoint.json"
            report = run_evaluation(
                dataset_path,
                mineru_dir,
                agent=True,
                agent_callers=(failing_planner, fake_reflector, fake_answerer),
                agent_checkpoint_path=checkpoint_path,
            )
            summary = report["summary"]["agent"]
            self.assertEqual(summary["count"], 2)
            self.assertEqual(summary["error_count"], 1)
            self.assertEqual(summary["error_rate"], 0.5)
            errors = [r for r in report["results"] if r["agent"].get("error")]
            self.assertEqual(len(errors), 1)
            self.assertIn("simulated transport failure", errors[0]["agent"]["error"])
            self.assertTrue(checkpoint_path.is_file())

            # 第二轮：故障消失后从断点续跑，只应重试失败题。
            planner_calls: list[str] = []

            def healthy_planner(payload: dict) -> dict:
                """记录被重跑的题目，并返回正常规划。"""
                question = str(payload.get("question") or "")
                planner_calls.append(question)
                return {
                    "route": "paper_qa",
                    "complexity": "simple",
                    "resolved_question": question,
                    "sub_queries": [{"query": question, "bm25_query": question}],
                    "need_visual_ids": [],
                    "need_parent_ids": [],
                    "calculations": [],
                }

            resumed = run_evaluation(
                dataset_path,
                mineru_dir,
                agent=True,
                agent_callers=(healthy_planner, fake_reflector, fake_answerer),
                agent_checkpoint_path=checkpoint_path,
                agent_resume=True,
            )
            self.assertEqual(planner_calls, ["触发失败的查询"])
            self.assertEqual(resumed["summary"]["agent"]["count"], 2)
            self.assertEqual(resumed["summary"]["agent"]["error_count"], 0)

            # 预算不一致时必须拒绝续跑，避免把不同预算的记录混在一起。
            from deepagents_lab.agent.state import RunBudget

            with self.assertRaises(ValueError):
                run_evaluation(
                    dataset_path,
                    mineru_dir,
                    agent=True,
                    agent_callers=(healthy_planner, fake_reflector, fake_answerer),
                    agent_budget=RunBudget(max_steps=3, max_tool_calls=6),
                    agent_checkpoint_path=checkpoint_path,
                    agent_resume=True,
                )

    def test_checkpoint_uses_configured_budget_for_resume(self) -> None:
        """验证续跑校验使用配置预算，而不是被 complex 策略抬高后的执行预算。"""
        with TempDir() as tmp:
            path = Path(tmp) / "checkpoint.json"
            checkpoint = _AgentCheckpoint(path)
            checkpoint.add(
                {
                    "paper_id": "p",
                    "id": "q",
                    "agent": {
                        "budget": {"max_tool_calls": 8, "complex_tool_calls": 8},
                        "configured_budget": {"max_tool_calls": 6, "complex_tool_calls": 8},
                    },
                }
            )
            loaded = _AgentCheckpoint(path, resume=True)
            loaded.assert_budget({"max_tool_calls": 6, "complex_tool_calls": 8})
            with self.assertRaises(ValueError):
                loaded.assert_budget({"max_tool_calls": 6})

    def test_select_questions_stratified_prefers_unanswerable(self) -> None:
        """验证限流抽样按类别轮转且优先纳入负样本。"""
        questions = [
            {"id": "t1", "category": "text_fact"},
            {"id": "t2", "category": "text_fact"},
            {"id": "f1", "category": "figure"},
            {"id": "n1", "category": "unanswerable"},
            {"id": "b1", "category": "table"},
        ]
        selected = _select_questions_stratified(questions, 2)
        self.assertEqual(len(selected), 2)
        self.assertEqual(selected[0]["id"], "n1")
        self.assertIn(selected[1]["id"], {"b1", "f1"})

        selected_four = _select_questions_stratified(questions, 4)
        self.assertEqual(len(selected_four), 4)
        self.assertIn("n1", [q["id"] for q in selected_four])
        self.assertEqual(len({q["category"] for q in selected_four}), 4)

        self.assertEqual(_select_questions_stratified(questions, 0), questions)
        self.assertEqual(_select_questions_stratified(questions, 9), questions)

    def test_text_refusal_counts_as_refusal(self) -> None:
        """验证负样本即使未走 no_evidence 分支，文本明确拒答也算拒答。"""
        base_agent = {
            "route": "paper_qa",
            "stop_reason": "sufficient",
            "step_count": 1,
            "tool_calls_ok": 1,
            "tool_calls_failed": 0,
            "citation_page_hit": None,
            "usage": {},
            "budget": {"max_tool_calls": 6, "max_steps": 2},
        }
        refused = summarize_agent_trajectories(
            [{"answerable": False, "answer": "没有。论文未提供该数据。", "agent": dict(base_agent)}]
        )
        self.assertEqual(refused["unanswerable_refusal_rate"], 1.0)
        self.assertEqual(refused["unanswerable_structured_refusal_rate"], 0.0)
        self.assertEqual(refused["unanswerable_text_refusal_rate"], 1.0)

        hallucinated = summarize_agent_trajectories(
            [{"answerable": False, "answer": "该数据为 12.5 mW [E1]。", "agent": dict(base_agent)}]
        )
        self.assertEqual(hallucinated["unanswerable_refusal_rate"], 0.0)

    def test_object_visual_inspection_rate(self) -> None:
        """验证对象题读图率只统计成功的 inspect_visual 调用。"""

        def _record(kinds: list[str], traces: list[dict]) -> dict:
            return {
                "answerable": True,
                "expected_object_kinds": kinds,
                "answer": "回答 [E1]",
                "agent": {
                    "route": "paper_qa",
                    "stop_reason": "sufficient",
                    "step_count": 1,
                    "tool_calls_ok": len(traces),
                    "tool_calls_failed": 0,
                    "citation_page_hit": True,
                    "tool_traces": traces,
                    "usage": {},
                    "budget": {"max_tool_calls": 6, "max_steps": 2},
                },
            }

        records = [
            _record(["figure"], [{"tool_name": "inspect_visual", "ok": True}]),
            _record(["table"], [{"tool_name": "search_paper", "ok": True}]),
            _record(["formula"], [{"tool_name": "inspect_visual", "ok": False}]),
            _record([], [{"tool_name": "search_paper", "ok": True}]),
        ]
        summary = summarize_agent_trajectories(records)
        self.assertEqual(summary["object_question_count"], 3)
        self.assertEqual(summary["object_visual_inspection_count"], 1)
        self.assertEqual(summary["object_visual_inspection_rate"], round(1 / 3, 4))

    def test_summarize_agent_trajectories(self) -> None:
        """验证轨迹汇总的路由合法率、负样本拒答率与预算合规率计算。"""
        records = [
            {
                "answerable": True,
                "agent": {
                    "route": "paper_qa",
                    "stop_reason": "answered",
                    "step_count": 1,
                    "tool_calls_ok": 2,
                    "tool_calls_failed": 0,
                    "citation_page_hit": True,
                    "usage": {"llm_calls": 2, "total_tokens": 100, "duration_ms": 50},
                    "budget": {"max_tool_calls": 6, "max_steps": 2},
                },
            },
            {
                "answerable": False,
                "agent": {
                    "route": "clarify",
                    "stop_reason": "no_evidence",
                    "step_count": 0,
                    "tool_calls_ok": 0,
                    "tool_calls_failed": 0,
                    "citation_page_hit": None,
                    "usage": {"llm_calls": 1, "total_tokens": 10, "duration_ms": 20},
                    "budget": {"max_tool_calls": 6, "max_steps": 2},
                },
            },
            {
                "answerable": True,
                "agent": {
                    "route": "invalid_route",
                    "stop_reason": "answered",
                    "step_count": 3,
                    "tool_calls_ok": 7,
                    "tool_calls_failed": 1,
                    "citation_page_hit": False,
                    "usage": {"llm_calls": 3, "total_tokens": 200, "duration_ms": 80},
                    "budget": {"max_tool_calls": 6, "max_steps": 2},
                },
            },
        ]
        summary = summarize_agent_trajectories(records)
        self.assertIsNotNone(summary)
        self.assertEqual(summary["count"], 3)
        self.assertEqual(summary["route_valid_rate"], 0.6667)
        self.assertEqual(summary["unanswerable_refusal_rate"], 1.0)
        self.assertEqual(summary["budget_compliance_rate"], 0.6667)
        self.assertEqual(summary["tool_error_rate"], 0.1)
        self.assertEqual(summary["avg_tool_calls"], 3.0)
        self.assertEqual(summary["citation_page_hit_rate"], 0.5)
        self.assertEqual(summary["total_tokens"], 310)
        self.assertEqual(summary["llm_calls"], 6)


if __name__ == "__main__":
    unittest.main()

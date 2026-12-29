"""端到端离线验证 PaperAgentService 与 CLI：标签建聊、关库恢复、跨页续聊、Trace 与中断。"""

from contextlib import redirect_stdout
import io
import json
from pathlib import Path
from typing import Any
import unittest

from deepagents_lab.agent import (
    COORD_SPACE,
    AgentStore,
    PaperAgentService,
    Region,
    RunBudget,
)
from deepagents_lab.agent.runner import main as runner_main
from deepagents_lab.mineru import MinerUDocument
from deepagents_lab.parent_chlid import build_parent_child
from deepagents_lab.visual_search import VisualIndex
from tests._tmp import TempDir
from tests.test_agent_graph import _create_sample_paper


def _make_offline_callers() -> tuple[Any, Any, Any, list[dict[str, Any]]]:
    """构造支持多轮问答与跨页追问的离线假回调三元组，同时记录规划器收到的输入。

    返回：
        四元组 `(planner, reflector, answerer, planner_inputs)`。
    """
    planner_inputs: list[dict[str, Any]] = []

    def planner(payload: dict[str, Any]) -> dict[str, Any]:
        """根据问题关键词生成检索子查询；首轮针对选区图按需看图，跨页追问全篇查表。

        参数：
            payload：包含 `question`、`history` 和 `origin_anchor` 的字典。
        """
        planner_inputs.append(payload)
        q = payload["question"]
        if "准确率" in q or "Table 1" in q or "第 2 页" in q:
            return {
                "route": "paper_qa",
                "resolved_question": "Table 1 中我们的方法与基线的准确率对比是多少？",
                "sub_queries": ["Table 1 accuracy baseline 88.1 92.4"],
                "need_visual_ids": ["demo-paper:table:p2-b6"],
            }
        matched_objs = (payload.get("origin_anchor") or {}).get("matched_objects") or []
        fig_ids = [obj["object_id"] for obj in matched_objs if obj["kind"] == "figure"]
        return {
            "route": "paper_qa",
            "resolved_question": "Fig. 1 双流融合网络的作用是什么？",
            "sub_queries": ["dual-stream fusion network Fig. 1"],
            "need_visual_ids": fig_ids,
        }

    def reflector(payload: dict[str, Any]) -> dict[str, Any]:
        """首轮取证后直接判定充分。参数：payload 为反思输入字典。"""
        return {"sufficient": True, "reason": "离线测试首轮即充分"}

    def answerer(messages: list[dict[str, Any]]) -> str:
        """根据最新一轮用户消息返回带合法引用的确定性回答。参数：messages 为多模态消息列表。"""
        import re
        user_text = messages[-1]["content"][0]["text"]
        if "Table 1" in user_text and "准确率" in user_text:
            # 在增量单调编号下，提取本轮第 2 页 Table 1 证据编号进行引用。
            e_ids = re.findall(r"\[(E\d+)\]（(?:table|正文，章节：2 Experiments)", user_text)
            cid = e_ids[0] if e_ids else "E1"
            return f"在基准测试中，基线准确率为 88.1%，我们的方法达到 92.4% [{cid}]。"
        return "Fig. 1 展示了用于对齐视觉 token 与文本查询的双流融合网络 [E1]。"

    return planner, reflector, answerer, planner_inputs


class AgentRunnerTests(unittest.TestCase):
    """覆盖 PaperAgentService 完整闭环及离线 CLI 诊断子命令。"""

    def test_selection_annotation_reopen_cross_page_followup_trace_and_interrupt(self) -> None:
        """端到端验证：框选建标签提问 → 关库重开恢复 → 同标签跨页续聊 → 查 Trace → 显式中断。"""
        with TempDir(prefix="agent-runner-e2e-") as tmp_dir:
            root = Path(tmp_dir)
            doc, index = _create_sample_paper(root / "paper")
            db_path = root / "workbench.sqlite3"
            planner, reflector, answerer, planner_inputs = _make_offline_callers()

            # 1) 框选第 1 页插图创建标签并提问
            region = Region(pdf_page=1, bbox=(120, 280, 880, 560))
            with AgentStore(db_path) as store:
                service = PaperAgentService(
                    doc,
                    index,
                    store,
                    planner=planner,
                    reflector=reflector,
                    answerer=answerer,
                    budget=RunBudget(max_steps=2, max_images=2, max_tool_calls=6),
                )
                first_turn = service.ask_with_selection(
                    "这张图讲的是什么？",
                    region,
                    selected_text="Fig. 1",
                    note="重点架构图",
                )
                annotation_id = first_turn["annotation_id"]
                thread_id = first_turn["thread_id"]
                first_run_id = first_turn["run_id"]

                self.assertTrue(annotation_id.startswith("ann_"))
                self.assertTrue(first_turn["citations"]["ok"])
                self.assertIn("E1", first_turn["citation_targets"])
                self.assertEqual(
                    first_turn["citation_targets"]["E1"]["highlights"][0]["coord_space"],
                    COORD_SPACE,
                )
                self.assertEqual(len(first_turn["sent_images"]), 1)

            # 2) 关闭并重新打开 SQLite，按 annotation_id 恢复会话与引用高亮（不重跑模型）
            with AgentStore(db_path) as reopened_store:
                reopened_service = PaperAgentService(
                    doc,
                    index,
                    reopened_store,
                    planner=planner,
                    reflector=reflector,
                    answerer=answerer,
                )
                opened = reopened_service.open_annotation(annotation_id)
                self.assertEqual(opened["thread_id"], thread_id)
                self.assertEqual(len(opened["messages"]), 2)
                self.assertIn("E1", opened["messages"][1]["citation_targets"])
                self.assertEqual(len(reopened_service.list_annotations()), 1)

                # 3) 在同一标签绑定会话中发起跨页追问（验证全篇检索不锁死在第 1 页）
                second_turn = reopened_service.ask_in_thread(
                    thread_id,
                    "那它在第 2 页 Table 1 上的准确率对比是多少？",
                )
                self.assertEqual(second_turn["annotation_id"], annotation_id)
                self.assertEqual(second_turn["thread_id"], thread_id)
                self.assertTrue(second_turn["citations"]["ok"])
                self.assertIn("92.4%", second_turn["answer"])
                # 确认第 2 轮收到了历史上下文与恢复的 origin_anchor，且引用回指指向第 2 页
                self.assertEqual(len(planner_inputs[-1]["history"]), 2)
                self.assertIsNotNone(planner_inputs[-1]["origin_anchor"])
                cited_pages = [
                    p
                    for target in second_turn["citation_targets"].values()
                    for p in target["pdf_pages"]
                ]
                self.assertIn(2, cited_pages)

                # 4) 查看 Trace 与会话列表
                run_detail = reopened_service.show_run(second_turn["run_id"])
                self.assertEqual(run_detail["status"], "completed")
                self.assertTrue(any(t["tool_name"] == "search_paper" for t in run_detail["trace"]))

                # 5) 新建无选区全篇会话并验证与标签会话隔离
                free_turn = reopened_service.ask_new_thread("本文提出了什么双流网络？")
                self.assertIsNone(free_turn["annotation_id"])
                self.assertNotEqual(free_turn["thread_id"], thread_id)
                self.assertEqual(len(reopened_service.list_threads()), 2)

                # 6) 模拟遗留 running 轮次并通过 interrupt_run 显式标记中断
                dangling = reopened_store.start_run(thread_id, "模拟中断轮次")
                interrupted = reopened_service.interrupt_run(dangling["run_id"], error="用户手动终止")
                self.assertEqual(interrupted["status"], "interrupted")
                self.assertEqual(interrupted["error"], "用户手动终止")

            # 7) 离线验证 CLI 查询与诊断子命令（annotations / open-annotation / threads / trace）
            def _run_cli_json(cli_args: list[str]) -> Any:
                """执行 runner CLI 并解析其 JSON 标准输出。参数：cli_args 为命令行参数列表。"""
                buf = io.StringIO()
                with redirect_stdout(buf):
                    runner_main(cli_args)
                return json.loads(buf.getvalue())

            cli_anns = _run_cli_json(
                ["annotations", "--db", str(db_path), "--paper-id", "demo-paper", "--json"]
            )
            self.assertEqual(len(cli_anns), 1)
            self.assertEqual(cli_anns[0]["annotation_id"], annotation_id)

            cli_opened = _run_cli_json(
                ["open-annotation", annotation_id, "--db", str(db_path), "--json"]
            )
            self.assertEqual(len(cli_opened["messages"]), 4)

            cli_threads = _run_cli_json(
                ["threads", "--db", str(db_path), "--paper-id", "demo-paper", "--json"]
            )
            self.assertEqual(len(cli_threads), 2)

            cli_trace = _run_cli_json(["trace", first_run_id, "--db", str(db_path), "--json"])
            self.assertEqual(cli_trace["status"], "completed")
            self.assertTrue(cli_trace["trace"])

    def test_ask_in_thread_override_region_preserves_history_and_original_annotation(self) -> None:
        """验证续聊传 override_region 时仅临时覆盖本轮锚点，不篡改原持久化标签且保留会话历史。"""
        with TempDir(prefix="agent-runner-override-") as tmp_dir:
            root = Path(tmp_dir)
            doc, index = _create_sample_paper(root / "paper")
            db_path = root / "workbench.sqlite3"
            planner, reflector, answerer, planner_inputs = _make_offline_callers()

            orig_region = Region(pdf_page=1, bbox=(120, 280, 880, 560))
            override_region = Region(pdf_page=2, bbox=(100, 120, 900, 650))

            with AgentStore(db_path) as store:
                service = PaperAgentService(
                    doc,
                    index,
                    store,
                    planner=planner,
                    reflector=reflector,
                    answerer=answerer,
                    budget=RunBudget(max_steps=2, max_images=2, max_tool_calls=6),
                )
                first = service.ask_with_selection(
                    "这张图讲的是什么？",
                    orig_region,
                    selected_text="Fig. 1",
                    note="原始标签备注",
                )
                ann_id = first["annotation_id"]
                thread_id = first["thread_id"]

                # 同标签会话续聊并临时附带第 2 页选区
                second = service.ask_in_thread(
                    thread_id,
                    "结合这个第 2 页 Table 1 区域分析准确率",
                    override_region=override_region,
                    override_selected_text="Table 1",
                )
                self.assertEqual(second["thread_id"], thread_id)
                self.assertEqual(second["annotation_id"], ann_id)
                self.assertEqual(second["origin_anchor"]["region"]["pdf_page"], 2)
                self.assertEqual(second["origin_anchor"]["selected_text"], "Table 1")
                self.assertEqual(len(planner_inputs[-1]["history"]), 2)
                self.assertEqual(planner_inputs[-1]["origin_anchor"]["region"]["pdf_page"], 2)
                self.assertEqual(planner_inputs[-1]["origin_anchor"]["selected_text"], "Table 1")

                # 原持久化标签的坐标、文本、备注绝不被篡改
                opened = service.open_annotation(ann_id)
                orig_ann = opened["annotation"]
                self.assertEqual(orig_ann["pdf_page"], 1)
                self.assertEqual(tuple(orig_ann["bbox"]), orig_region.bbox)
                self.assertEqual(orig_ann["selected_text"], "Fig. 1")
                self.assertEqual(orig_ann["note"], "原始标签备注")
                self.assertEqual(len(opened["messages"]), 4)

                # 未传 override_region 的后续轮次仍恢复原第 1 页标签锚点
                third = service.ask_in_thread(thread_id, "回到第 1 页再总结一下这张图")
                self.assertEqual(third["origin_anchor"]["region"]["pdf_page"], 1)
                self.assertEqual(planner_inputs[-1]["origin_anchor"]["region"]["pdf_page"], 1)
                self.assertEqual(planner_inputs[-1]["origin_anchor"]["selected_text"], "Fig. 1")

                # 自由全篇会话同样支持临时挂载 override_region，且不生成绑定标签
                free_first = service.ask_new_thread("本文提出了什么双流网络？")
                free_second = service.ask_in_thread(
                    free_first["thread_id"],
                    "帮我核对第 2 页 Table 1 准确率",
                    override_region=override_region,
                    override_selected_text="Table 1",
                )
                self.assertIsNone(free_second["annotation_id"])
                self.assertEqual(free_second["thread_id"], free_first["thread_id"])
                self.assertEqual(free_second["origin_anchor"]["region"]["pdf_page"], 2)
                self.assertEqual(len(service.list_annotations()), 1)

    def test_unified_new_thread_with_region_and_title_derivation(self) -> None:
        """验证 B12：ask_new_thread 带选区不创建旧标签、region_meta 落盘，且自动标题剥离引用块前缀。"""
        with TempDir(prefix="agent-runner-b12-") as tmp_dir:
            root = Path(tmp_dir)
            doc, index = _create_sample_paper(root / "paper")
            db_path = root / "workbench.sqlite3"
            planner, reflector, answerer, _ = _make_offline_callers()
            sel_region = Region(pdf_page=1, bbox=(120, 280, 880, 560))
            override_region = Region(pdf_page=2, bbox=(100, 120, 900, 650))

            with AgentStore(db_path) as store:
                service = PaperAgentService(
                    doc,
                    index,
                    store,
                    planner=planner,
                    reflector=reflector,
                    answerer=answerer,
                    budget=RunBudget(max_steps=2, max_images=2, max_tool_calls=6),
                )
                first = service.ask_new_thread(
                    "> 这段是引用的原文\n\n请总结这张结构图的核心模块",
                    region=sel_region,
                    selected_text="Fig. 1",
                )
                self.assertIsNone(first["annotation_id"])
                self.assertEqual(first["origin_anchor"]["region"]["pdf_page"], 1)
                self.assertEqual(service.list_annotations(), [])

                thr_list = service.list_threads()
                self.assertEqual(len(thr_list), 1)
                self.assertEqual(thr_list[0]["title"], "请总结这张结构图的核心模块")

                # 续聊带 override_region 也写入 region_meta
                service.ask_in_thread(
                    first["thread_id"],
                    "对比第 2 页 Table 1 准确率",
                    override_region=override_region,
                    override_selected_text="Table 1",
                )
                msgs = store.get_thread_history(first["thread_id"])
                user_msgs = [m for m in msgs if m["role"] == "user"]
                self.assertEqual(user_msgs[0]["region_meta"]["pdf_page"], 1)
                self.assertEqual(user_msgs[0]["region_meta"]["selected_text"], "Fig. 1")
                self.assertEqual(user_msgs[1]["region_meta"]["pdf_page"], 2)
                self.assertEqual(user_msgs[1]["region_meta"]["selected_text"], "Table 1")

    def test_planner_thread_title_saved_on_turn1_only_and_rejects_generic(self) -> None:
        """验证 planner 首轮顺手生成的语义标题落盘并透出；次轮追问与泛化占位词绝不覆盖既有标题。"""
        with TempDir(prefix="agent-runner-title-") as tmp_dir:
            root = Path(tmp_dir)
            doc, index = _create_sample_paper(root / "paper")
            db_path = root / "workbench.sqlite3"
            planner_calls = {"n": 0}

            def titled_planner(payload: dict[str, Any]) -> dict[str, Any]:
                planner_calls["n"] += 1
                if planner_calls["n"] == 1:
                    return {
                        "route": "paper_qa",
                        "resolved_question": payload["question"],
                        "sub_queries": ["dual-stream fusion network"],
                        "thread_title": "「双流融合架构解析。」",
                    }
                if planner_calls["n"] == 2:
                    return {
                        "route": "paper_qa",
                        "resolved_question": payload["question"],
                        "sub_queries": ["Table 1 accuracy"],
                        "thread_title": "不应该覆盖的次轮标题",
                    }
                return {
                    "route": "paper_qa",
                    "resolved_question": payload["question"],
                    "sub_queries": ["dual-stream fusion network"],
                    "thread_title": "第 2 页选区",
                }

            with AgentStore(db_path) as store:
                service = PaperAgentService(
                    doc,
                    index,
                    store,
                    planner=titled_planner,
                    reflector=lambda _p: {"sufficient": True},
                    answerer=lambda _m: "回答完成。",
                )
                t1 = service.ask_new_thread(
                    "解释一下这个",
                    region=Region(pdf_page=1, bbox=(120, 280, 880, 560)),
                )
                self.assertEqual(t1["thread_title"], "双流融合架构解析")
                self.assertEqual(service.list_threads()[0]["title"], "双流融合架构解析")

                # 次轮追问不应覆盖既有标题
                t2 = service.ask_in_thread(t1["thread_id"], "那准确率多少？")
                self.assertEqual(t2["thread_title"], "")
                self.assertEqual(service.list_threads()[0]["title"], "双流融合架构解析")

                # 若 planner 返回泛化词（如「第 2 页选区」），必须被过滤，回退至干净规则标题
                t3 = service.ask_new_thread(
                    "帮我对比表 1 的消融结果",
                    region=Region(pdf_page=2, bbox=(100, 120, 900, 650)),
                )
                self.assertEqual(t3["thread_title"], "")
                thr_map = {t["thread_id"]: t["title"] for t in service.list_threads()}
                self.assertEqual(thr_map[t3["thread_id"]], "帮我对比表 1 的消融结果")


if __name__ == "__main__":
    unittest.main()

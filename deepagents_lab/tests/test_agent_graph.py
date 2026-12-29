"""离线验证 LangGraph 5 节点状态机编排、反思补查、硬预算熔断与异常落盘。"""

import json
from pathlib import Path
from typing import Any
import unittest

from deepagents_lab.agent import (
    COORD_SPACE,
    AgentStore,
    PaperToolchain,
    Region,
    RunBudget,
    resolve_selection,
    run_paper_agent,
)
from deepagents_lab.answer_schema import AnswerContext, SubQuery
from deepagents_lab.mineru import MinerUDocument
from deepagents_lab.parent_chlid import build_parent_child
from deepagents_lab.visual_search import VisualIndex
from tests._tmp import TempDir


def _create_sample_paper(root: Path) -> tuple[MinerUDocument, VisualIndex]:
    """在临时目录中构造包含两页正文、插图、公式与表格的离线测试论文与索引。

    参数：
        root：临时目录根路径，将在其下写入 `sample_content_list_v2.json` 与占位裁图。
    """
    images_dir = root / "images"
    images_dir.mkdir(parents=True, exist_ok=True)
    for name in ("fig1.jpg", "table1.jpg", "eq1.jpg"):
        (images_dir / name).write_bytes(b"\xff\xd8\xff\xd9")

    pages = [
        [
            {
                "type": "title",
                "bbox": [100, 40, 600, 90],
                "content": {"level": 1, "title_content": [{"type": "text", "content": "1 Method"}]},
            },
            {
                "type": "paragraph",
                "bbox": [100, 110, 900, 260],
                "content": {
                    "paragraph_content": [
                        {
                            "type": "text",
                            "content": "Our dual-stream fusion network aligns visual tokens with textual queries as shown in Fig. 1.",
                        }
                    ]
                },
            },
            {
                "type": "image",
                "bbox": [120, 280, 880, 560],
                "content": {
                    "image_source": {"path": "images/fig1.jpg"},
                    "image_caption": [
                        {"type": "text", "content": "Fig. 1 Architecture of the dual-stream fusion network."}
                    ],
                    "image_footnote": [],
                },
            },
            {
                "type": "equation_interline",
                "bbox": [200, 600, 800, 700],
                "content": {
                    "math_content": r"L = \alpha L_{cls} + \beta L_{align}",
                    "image_source": {"path": "images/eq1.jpg"},
                },
            },
        ],
        [
            {
                "type": "title",
                "bbox": [100, 40, 600, 90],
                "content": {"level": 1, "title_content": [{"type": "text", "content": "2 Experiments"}]},
            },
            {
                "type": "paragraph",
                "bbox": [100, 110, 900, 260],
                "content": {
                    "paragraph_content": [
                        {
                            "type": "text",
                            "content": "Table 1 reports accuracy on the benchmark: baseline achieves 88.1% and our model reaches 92.4%.",
                        }
                    ]
                },
            },
            {
                "type": "table",
                "bbox": [120, 280, 880, 560],
                "content": {
                    "image_source": {"path": "images/table1.jpg"},
                    "table_caption": [{"type": "text", "content": "Table 1 Main accuracy comparison."}],
                    "table_footnote": [],
                    "html": "<table><tr><th>Model</th><th>Acc</th></tr><tr><td>Ours</td><td>92.4</td></tr></table>",
                },
            },
        ],
    ]
    (root / "sample_content_list_v2.json").write_text(
        json.dumps(pages, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    doc = MinerUDocument(root)
    parents, children = build_parent_child(doc, "demo-paper")
    index = VisualIndex("demo-paper", doc, text_children=children, parents=parents)
    return doc, index


class AgentGraphTests(unittest.TestCase):
    """覆盖 LangGraph 状态机的 6 条核心路径（全部离线零 API 调用）。"""

    def test_chitchat_route_skips_search_and_images(self) -> None:
        """路径 1：闲聊路由直出（0 检索、0 送图、不强制引用，且正常落盘）。"""
        with TempDir(prefix="agent-graph-chitchat-") as tmp_dir:
            root = Path(tmp_dir)
            doc, index = _create_sample_paper(root / "paper")
            toolchain = PaperToolchain(doc, index, index.parents)
            captured_messages: list[list[dict[str, Any]]] = []

            def fake_planner(payload: dict[str, Any]) -> dict[str, Any]:
                """返回闲聊路由决策。参数：payload 为规划输入字典。"""
                return {"route": "chitchat", "resolved_question": payload["question"]}

            def fake_reflector(payload: dict[str, Any]) -> dict[str, Any]:
                """不应被调用的反思器占位。参数：payload 为反思输入字典。"""
                raise AssertionError("闲聊路由不应触发反思节点。")

            def fake_answerer(messages: list[dict[str, Any]]) -> str:
                """记录纯文本消息并返回通用回答。参数：messages 为对话消息列表。"""
                captured_messages.append(messages)
                return "注意力机制用于动态加权不同特征的重要性。"

            with AgentStore(root / "agent.sqlite3") as store:
                thread = store.create_thread("demo-paper", title="闲聊测试")
                result = run_paper_agent(
                    paper_id="demo-paper",
                    thread_id=thread["thread_id"],
                    question="什么是注意力机制？",
                    toolchain=toolchain,
                    planner=fake_planner,
                    reflector=fake_reflector,
                    answerer=fake_answerer,
                    store=store,
                )
                run_row = store.get_run(result["run_id"])

            self.assertEqual(result["route"], "chitchat")
            self.assertEqual(result["stop_reason"], "chitchat")
            self.assertEqual(result["step_count"], 0)
            self.assertEqual(result["tool_traces"], [])
            self.assertEqual(result["sent_images"], [])
            self.assertTrue(result["citations"]["ok"])
            self.assertEqual(result["citation_targets"], {})
            self.assertEqual(toolchain.tool_calls_used, 0)
            self.assertEqual(len(captured_messages), 1)
            self.assertEqual(run_row["status"], "completed")

    def test_clarify_route_skips_retrieval_and_model_answer(self) -> None:
        """路径 2：指代不清路由直接输出澄清提示（跳过取证与送图）。"""
        with TempDir(prefix="agent-graph-clarify-") as tmp_dir:
            root = Path(tmp_dir)
            doc, index = _create_sample_paper(root / "paper")
            toolchain = PaperToolchain(doc, index, index.parents)

            def fake_planner(payload: dict[str, Any]) -> dict[str, Any]:
                """返回澄清路由与反问文案。参数：payload 为规划输入字典。"""
                return {
                    "route": "clarify",
                    "resolved_question": payload["question"],
                    "clarify_message": "请问“这个指标”具体指第 2 节表格中的哪一项指标？",
                }

            def fake_reflector(payload: dict[str, Any]) -> dict[str, Any]:
                """不应被调用的反思器占位。参数：payload 为反思输入字典。"""
                raise AssertionError("澄清路由不应触发反思节点。")

            def fake_answerer(messages: list[dict[str, Any]]) -> str:
                """不应被调用的回答器占位。参数：messages 为消息列表。"""
                raise AssertionError("澄清路由不应调用回答模型。")

            with AgentStore(root / "agent.sqlite3") as store:
                thread = store.create_thread("demo-paper", title="澄清测试")
                result = run_paper_agent(
                    paper_id="demo-paper",
                    thread_id=thread["thread_id"],
                    question="这个指标为什么提高了？",
                    toolchain=toolchain,
                    planner=fake_planner,
                    reflector=fake_reflector,
                    answerer=fake_answerer,
                    store=store,
                )
                history = store.get_thread_history(thread["thread_id"])

            self.assertEqual(result["route"], "clarify")
            self.assertEqual(result["stop_reason"], "clarify")
            self.assertIn("具体指第 2 节表格", result["answer"])
            self.assertEqual(result["tool_traces"], [])
            self.assertEqual(result["sent_images"], [])
            self.assertEqual(toolchain.tool_calls_used, 0)
            self.assertEqual(len(history), 2)
            self.assertEqual(history[1]["role"], "assistant")

    def test_selection_anchor_visual_inspection_and_citation_targets(self) -> None:
        """路径 3：选区锚定图表 → 消解指代 → 按需 inspect_visual 读图 → 引用校验与 0–1000 高亮坐标。"""
        with TempDir(prefix="agent-graph-selection-") as tmp_dir:
            root = Path(tmp_dir)
            doc, index = _create_sample_paper(root / "paper")
            region = Region(pdf_page=1, bbox=(120, 280, 880, 560))
            anchor = resolve_selection(doc, region, selected_text="Fig. 1", paper_id="demo-paper")
            toolchain = PaperToolchain(doc, index, index.parents, budget=RunBudget(max_images=2))
            seen_planner_anchors: list[dict[str, Any] | None] = []
            seen_messages: list[list[dict[str, Any]]] = []

            def fake_planner(payload: dict[str, Any]) -> dict[str, Any]:
                """读取选区锚点中的图对象并安排检索与按需看图。参数：payload 为规划输入字典。"""
                seen_planner_anchors.append(payload.get("origin_anchor"))
                matched_objs = (payload.get("origin_anchor") or {}).get("matched_objects") or []
                fig_ids = [obj["object_id"] for obj in matched_objs if obj["kind"] == "figure"]
                return {
                    "route": "paper_qa",
                    "resolved_question": "Fig. 1 展示了双流融合网络的什么结构？",
                    "sub_queries": ["dual-stream fusion network Fig. 1"],
                    "need_visual_ids": fig_ids,
                }

            def fake_reflector(payload: dict[str, Any]) -> dict[str, Any]:
                """确认首轮已拿到正文与图裁图，判定证据充分。参数：payload 为反思输入字典。"""
                self.assertIn("demo-paper:figure:p1-b2", payload["inspected_image_ids"])
                return {"sufficient": True, "reason": "已检索正文并查看 Fig. 1 裁图"}

            def fake_answerer(messages: list[dict[str, Any]]) -> str:
                """验证多模态消息携带了官方裁图，并返回带合法引用的回答。参数：messages 为多模态消息。"""
                seen_messages.append(messages)
                return "Fig. 1 展示了将视觉特征与文本查询对齐的双流融合网络结构 [E1][R1]。"

            with AgentStore(root / "agent.sqlite3") as store:
                created = store.create_annotation_thread(
                    paper_id="demo-paper",
                    region=region,
                    selected_text="Fig. 1",
                    anchor_block_ids=anchor.anchor_block_ids,
                )
                result = run_paper_agent(
                    paper_id="demo-paper",
                    thread_id=created["thread_id"],
                    question="这张图展示了什么结构？",
                    toolchain=toolchain,
                    planner=fake_planner,
                    reflector=fake_reflector,
                    answerer=fake_answerer,
                    store=store,
                    origin_anchor=anchor,
                )
                opened = store.open_annotation(created["annotation_id"])

            self.assertIsNotNone(seen_planner_anchors[0])
            self.assertEqual(result["route"], "paper_qa")
            self.assertEqual(result["stop_reason"], "sufficient")
            self.assertTrue(result["citations"]["ok"])
            self.assertIn("E1", result["citations"]["valid"])
            self.assertEqual(len(result["sent_images"]), 1)
            self.assertEqual(result["sent_images"][0]["object_id"], "demo-paper:figure:p1-b2")

            # 验证发给 answerer 的多模态消息中确实包含 data:image/... 编码图。
            user_content = seen_messages[0][1]["content"]
            image_blocks = [part for part in user_content if part.get("type") == "image_url"]
            self.assertEqual(len(image_blocks), 1)
            self.assertTrue(image_blocks[0]["image_url"]["url"].startswith("data:image/"))

            # 验证生成并落盘的引用回指坐标符合 0–1000 统一坐标系。
            self.assertIn("E1", result["citation_targets"])
            first_hl = result["citation_targets"]["E1"]["highlights"][0]
            self.assertEqual(first_hl["coord_space"], COORD_SPACE)
            self.assertEqual(len(first_hl["bbox"]), 4)
            assistant_msg = opened["messages"][-1]
            self.assertIn("E1", assistant_msg["citation_targets"])

    def test_reflection_self_correction_and_safe_calculate(self) -> None:
        """路径 4：第 1 步证据不足 → 反思触发第 2 步补查与 safe_calculate 复算 → 充分后回答。"""
        with TempDir(prefix="agent-graph-reflect-") as tmp_dir:
            root = Path(tmp_dir)
            doc, index = _create_sample_paper(root / "paper")
            toolchain = PaperToolchain(
                doc, index, index.parents, budget=RunBudget(max_steps=3, max_tool_calls=6)
            )
            reflect_calls = 0
            seen_user_text: list[str] = []

            def fake_planner(payload: dict[str, Any]) -> dict[str, Any]:
                """首轮仅查方法章节，故意尚未拿到实验精度数值。参数：payload 为规划输入字典。"""
                return {
                    "route": "paper_qa",
                    "resolved_question": "我们的方法相比基线在 Table 1 上绝对提升了多少个百分点？",
                    "sub_queries": ["dual-stream fusion network"],
                }

            def fake_reflector(payload: dict[str, Any]) -> dict[str, Any]:
                """第 1 次判定不足并安排补查实验章节与安全计算；第 2 次判定充分。参数：payload 为反思输入字典。"""
                nonlocal reflect_calls
                reflect_calls += 1
                if reflect_calls == 1:
                    return {
                        "sufficient": False,
                        "reason": "缺少 Table 1 准确率对比数值与精确差值计算",
                        "sub_queries": ["Table 1 accuracy baseline 88.1 92.4"],
                        "calculations": ["round(92.4 - 88.1, 2)"],
                    }
                self.assertTrue(any(c.get("result") == 4.3 for c in payload["calculations"]))
                return {"sufficient": True, "reason": "已拿到实验表数值并完成确定性复算"}

            def fake_answerer(messages: list[dict[str, Any]]) -> str:
                """捕获汇总文本并返回引用回答。参数：messages 为多模态消息列表。"""
                seen_user_text.append(messages[1]["content"][0]["text"])
                return "实验结果表明模型达到 92.4%，相比基线 88.1% 提升了 4.3 个百分点 [E1]。"

            with AgentStore(root / "agent.sqlite3") as store:
                thread = store.create_thread("demo-paper", title="反思复算测试")
                result = run_paper_agent(
                    paper_id="demo-paper",
                    thread_id=thread["thread_id"],
                    question="我们的方法比基线提升了多少？",
                    toolchain=toolchain,
                    planner=fake_planner,
                    reflector=fake_reflector,
                    answerer=fake_answerer,
                    store=store,
                )

            self.assertEqual(reflect_calls, 2)
            self.assertEqual(result["step_count"], 2)
            self.assertEqual(result["stop_reason"], "sufficient")
            self.assertTrue(result["citations"]["ok"])
            self.assertIn("round(92.4 - 88.1, 2) = 4.3", seen_user_text[0])
            tool_names = [t["tool_name"] for t in result["tool_traces"]]
            self.assertIn("safe_calculate", tool_names)

    def test_hard_budget_circuit_breaker_prevents_infinite_loop(self) -> None:
        """路径 5：反思持续要求补查时，达到 max_steps 立即强制收口，绝不死循环。"""
        with TempDir(prefix="agent-graph-budget-") as tmp_dir:
            root = Path(tmp_dir)
            doc, index = _create_sample_paper(root / "paper")
            budget = RunBudget(max_steps=2, max_tool_calls=10)
            toolchain = PaperToolchain(doc, index, index.parents, budget=budget)

            def fake_planner(payload: dict[str, Any]) -> dict[str, Any]:
                """安排首轮检索。参数：payload 为规划输入字典。"""
                return {
                    "route": "paper_qa",
                    "resolved_question": payload["question"],
                    "sub_queries": ["dual-stream fusion"],
                }

            def stubborn_reflector(payload: dict[str, Any]) -> dict[str, Any]:
                """永远返回不足并不断提出新子查询，验证硬预算熔断。参数：payload 为反思输入字典。"""
                return {
                    "sufficient": False,
                    "reason": "还想继续查",
                    "sub_queries": ["Table 1 accuracy"],
                }

            def fake_answerer(messages: list[dict[str, Any]]) -> str:
                """基于当前已收集证据作答。参数：messages 为多模态消息列表。"""
                return "根据现有证据，本文提出了双流融合网络 [E1]。"

            result = run_paper_agent(
                paper_id="demo-paper",
                thread_id="thr_budget",
                question="请详细介绍本文方法与所有消融实验",
                toolchain=toolchain,
                planner=fake_planner,
                reflector=stubborn_reflector,
                answerer=fake_answerer,
                budget=budget,
            )

            self.assertEqual(result["step_count"], 2)
            self.assertEqual(result["stop_reason"], "budget_reached")
            self.assertTrue(result["citations"]["ok"])

    def test_exception_marks_run_as_failed_in_sqlite(self) -> None:
        """路径 6：执行过程中抛出未捕获异常时，SQLite 中 run.status 必须标记为 failed。"""
        with TempDir(prefix="agent-graph-fail-") as tmp_dir:
            root = Path(tmp_dir)
            doc, index = _create_sample_paper(root / "paper")
            toolchain = PaperToolchain(doc, index, index.parents)

            def fake_planner(payload: dict[str, Any]) -> dict[str, Any]:
                """安排正常论文检索。参数：payload 为规划输入字典。"""
                return {
                    "route": "paper_qa",
                    "resolved_question": payload["question"],
                    "sub_queries": ["dual-stream fusion"],
                }

            def fake_reflector(payload: dict[str, Any]) -> dict[str, Any]:
                """判定充分以进入回答节点。参数：payload 为反思输入字典。"""
                return {"sufficient": True}

            def broken_answerer(messages: list[dict[str, Any]]) -> str:
                """模拟回答模型异常中断。参数：messages 为多模态消息列表。"""
                raise RuntimeError("模拟上游模型超时")

            with AgentStore(root / "agent.sqlite3") as store:
                thread = store.create_thread("demo-paper", title="异常测试")
                with self.assertRaises(RuntimeError):
                    run_paper_agent(
                        paper_id="demo-paper",
                        thread_id=thread["thread_id"],
                        question="本文提出了什么模型？",
                        toolchain=toolchain,
                        planner=fake_planner,
                        reflector=fake_reflector,
                        answerer=broken_answerer,
                        store=store,
                    )
                latest_run = store.get_latest_run(thread["thread_id"])

            self.assertIsNotNone(latest_run)
            assert latest_run is not None
            self.assertEqual(latest_run["status"], "failed")
            self.assertIn("RuntimeError", latest_run["error"] or "")
            self.assertTrue(latest_run["trace"])

    def test_simple_complexity_fast_path_skips_reflector_and_dedups_parent_text(self) -> None:
        """路径 7：simple 复杂度快问首轮有据时跳过反思 LLM 往返，且父块不重复灌入子块原文。"""
        with TempDir(prefix="agent-graph-simple-") as tmp_dir:
            root = Path(tmp_dir)
            doc, index = _create_sample_paper(root / "paper")
            toolchain = PaperToolchain(doc, index, index.parents)
            captured_messages: list[list[dict[str, Any]]] = []

            def fake_planner(payload: dict[str, Any]) -> dict[str, Any]:
                """返回 simple 复杂度规划决策。参数：payload 为规划输入字典。"""
                return {
                    "route": "paper_qa",
                    "complexity": "simple",
                    "resolved_question": "双流融合网络是干嘛的？",
                    "sub_queries": ["dual-stream fusion network"],
                }

            def fail_reflector(payload: dict[str, Any]) -> dict[str, Any]:
                """simple 快路径命中时不应调用反思器。参数：payload 为反思输入字典。"""
                raise AssertionError("simple 复杂度快路径不应调用反思 LLM。")

            def fake_answerer(messages: list[dict[str, Any]]) -> str:
                """记录消息并返回带引用的简明回答。参数：messages 为多模态消息列表。"""
                captured_messages.append(messages)
                return "双流融合网络用于把视觉特征和文本查询对齐 [E1]。"

            result = run_paper_agent(
                paper_id="demo-paper",
                thread_id="thr_simple",
                question="双流融合网络是啥？",
                toolchain=toolchain,
                planner=fake_planner,
                reflector=fail_reflector,
                answerer=fake_answerer,
            )

            self.assertEqual(result["stop_reason"], "sufficient")
            self.assertEqual(result["step_count"], 1)
            self.assertEqual(result["usage"]["llm_calls"], 2)
            self.assertTrue(result["citations"]["ok"])
            self.assertIn("E1", result["citation_targets"])

            user_text = captured_messages[0][1]["content"][0]["text"]
            self.assertIn("【作答模式：简明直答", user_text)
            # 验证已作为 [E1] 展示的正文句子在整段 prompt 中仅出现一次，不会被父块再次复读。
            target_sentence = "Our dual-stream fusion network aligns visual tokens with textual queries as shown in Fig. 1."
            self.assertEqual(user_text.count(target_sentence), 1)

    def test_shared_system_prefix_is_identical_across_planner_reflector_and_answerer(self) -> None:
        """路径 8：验证 planner、reflector 与 answerer 共享完全一致的 system 前缀以最大化 KV 缓存命中。"""
        from types import SimpleNamespace
        from deepagents_lab.agent.graph import (
            _build_paper_qa_messages,
            _build_paper_static_prefix,
            make_vlm_planner,
            make_vlm_reflector,
        )

        with TempDir(prefix="agent-graph-prefix-") as tmp_dir:
            root = Path(tmp_dir)
            doc, _ = _create_sample_paper(root / "paper")
            paper_prefix = _build_paper_static_prefix(doc, "demo-paper")
            self.assertIn("1 Method", paper_prefix)
            self.assertIn("Our dual-stream fusion network", paper_prefix)

            recorded_calls: list[list[dict[str, Any]]] = []

            class _FakeCompletions:
                def create(self, **kwargs: Any) -> Any:
                    recorded_calls.append(kwargs["messages"])
                    msg = SimpleNamespace(content='{"route": "paper_qa", "sufficient": true}')
                    return SimpleNamespace(choices=[SimpleNamespace(message=msg)], usage=None)

            fake_client = SimpleNamespace(chat=SimpleNamespace(completions=_FakeCompletions()))
            planner = make_vlm_planner(fake_client, "fake-model")  # type: ignore[arg-type]
            reflector = make_vlm_reflector(fake_client, "fake-model")  # type: ignore[arg-type]

            planner({"paper_id": "demo-paper", "question": "方法是什么？", "paper_static_prefix": paper_prefix})
            reflector({"question": "方法是什么？", "paper_static_prefix": paper_prefix})
            qa_msgs, _, _ = _build_paper_qa_messages(
                question="方法是什么？",
                resolved_question="方法是什么？",
                history=[],
                origin_anchor=None,
                normalized_context=AnswerContext(),
                calculations=[],
                paper_static_prefix=paper_prefix,
            )

            planner_sys = recorded_calls[0][0]["content"]
            reflector_sys = recorded_calls[1][0]["content"]
            answerer_sys = qa_msgs[0]["content"]

            self.assertEqual(planner_sys, reflector_sys)
            self.assertEqual(planner_sys, answerer_sys)
            self.assertNotIn("paper_static_prefix", recorded_calls[0][1]["content"])
            self.assertNotIn("paper_static_prefix", recorded_calls[1][1]["content"])
            self.assertEqual(recorded_calls[0], recorded_calls[0])  # 结构校验占位

    def test_adaptive_thinking_mode_for_planner_simple_and_complex(self) -> None:
        """路径 9：验证 planner/reflector 默认关闭思考模式，answerer 仅在 complex 题开启思考模式。"""
        from types import SimpleNamespace
        from deepagents_lab.agent.graph import _THINKING_MODE, make_vlm_planner, make_vlm_reflector
        from deepagents_lab.rag_answer import make_vlm_answerer

        with TempDir(prefix="agent-graph-thinking-") as tmp_dir:
            root = Path(tmp_dir)
            doc, index = _create_sample_paper(root / "paper")
            extra_bodies: list[tuple[str, Any]] = []

            class _FakeCompletions:
                def create(self, **kwargs: Any) -> Any:
                    extra_bodies.append((kwargs["messages"][1]["content"][:10] if isinstance(kwargs["messages"][1]["content"], str) else "answerer", kwargs.get("extra_body")))
                    if isinstance(kwargs["messages"][1]["content"], str):
                        if "意图路由" in kwargs["messages"][1]["content"]:
                            payload_q = kwargs["messages"][1]["content"]
                            comp = "simple" if "双流网络是啥" in payload_q else "complex"
                            content = json.dumps({
                                "route": "paper_qa",
                                "complexity": comp,
                                "resolved_question": "测试问题",
                                "sub_queries": ["dual-stream fusion"],
                            })
                        else:
                            content = '{"sufficient": true, "reason": "ok"}'
                    else:
                        content = "双流融合网络用于对齐图文特征 [E1]。"
                    msg = SimpleNamespace(content=content)
                    return SimpleNamespace(
                        choices=[SimpleNamespace(message=msg, finish_reason="stop")],
                        usage=None,
                    )

            fake_client = SimpleNamespace(chat=SimpleNamespace(completions=_FakeCompletions()))
            planner = make_vlm_planner(fake_client, "fake-model")  # type: ignore[arg-type]
            reflector = make_vlm_reflector(fake_client, "fake-model")  # type: ignore[arg-type]
            answerer = make_vlm_answerer(
                fake_client,  # type: ignore[arg-type]
                "fake-model",
                thinking_getter=lambda: _THINKING_MODE.get(),
            )

            # 1) simple 问题：planner 与 answerer 均关闭思考模式
            run_paper_agent(
                paper_id="demo-paper",
                thread_id="thr_t1",
                question="双流网络是啥？",
                toolchain=PaperToolchain(doc, index, index.parents),
                planner=planner,
                reflector=reflector,
                answerer=answerer,
            )
            self.assertEqual(extra_bodies[0][1], {"enable_thinking": False})
            self.assertEqual(extra_bodies[1][1], {"enable_thinking": False})

            # 2) complex 问题：planner/reflector 关闭思考模式，answerer 开启思考模式
            extra_bodies.clear()
            run_paper_agent(
                paper_id="demo-paper",
                thread_id="thr_t2",
                question="请详细推导双流网络的损失函数并对比实验结果",
                toolchain=PaperToolchain(doc, index, index.parents),
                planner=planner,
                reflector=reflector,
                answerer=answerer,
            )
            self.assertEqual(extra_bodies[0][1], {"enable_thinking": False})  # planner
            self.assertEqual(extra_bodies[1][1], {"enable_thinking": False})  # reflector
            self.assertEqual(extra_bodies[2][1], {"enable_thinking": True})   # answerer

    def test_append_only_epoch_delta_dedup_and_auto_compact(self) -> None:
        """路径 10：验证同线程 Append-Only 前缀复用、跨轮证据/图片增量去重、单调编号与自动/手动纪元压缩。"""
        import re
        from deepagents_lab.agent import PaperAgentService

        with TempDir(prefix="agent-graph-epoch-") as tmp_dir:
            root = Path(tmp_dir)
            doc, index = _create_sample_paper(root / "paper")
            captured_calls: list[list[dict[str, Any]]] = []

            def fake_planner(payload: dict[str, Any]) -> dict[str, Any]:
                q = payload["question"]
                if "Table 1" in q:
                    return {
                        "route": "paper_qa",
                        "complexity": "simple",
                        "resolved_question": q,
                        "sub_queries": ["Table 1 accuracy baseline 88.1 92.4"],
                        "need_visual_ids": ["demo-paper:figure:p1-b2", "demo-paper:table:p2-b6"],
                    }
                return {
                    "route": "paper_qa",
                    "complexity": "simple",
                    "resolved_question": q,
                    "sub_queries": ["dual-stream fusion network Fig. 1"],
                    "need_visual_ids": ["demo-paper:figure:p1-b2"],
                }

            def fake_reflector(_payload: dict[str, Any]) -> dict[str, Any]:
                return {"sufficient": True, "reason": "ok"}

            def fake_answerer(messages: list[dict[str, Any]]) -> str:
                captured_calls.append(messages)
                last_text = messages[-1]["content"][0]["text"]
                if "会话工作记忆压缩" in last_text:
                    return "- 核心结论：已讨论 Fig. 1 双流网络与 Table 1 精度。\n- 已查看图表：demo-paper:figure:p1-b2"
                if "Table 1" in last_text:
                    new_ids = re.findall(r"\[(E\d+)\]（(?:table|正文，章节：2 Experiments)", last_text)
                    new_cid = new_ids[0] if new_ids else "E1"
                    return f"结合上文 [E1]，Table 1 精度为 92.4% [{new_cid}]。"
                return "Fig. 1 展示了双流融合网络 [E1]。"

            with AgentStore(root / "agent.sqlite3") as store:
                service = PaperAgentService(
                    doc,
                    index,
                    store,
                    planner=fake_planner,
                    reflector=fake_reflector,
                    answerer=fake_answerer,
                )
                # 第 1 轮：建立自由会话，送出 Fig. 1 裁图
                t1 = service.ask_new_thread("Fig. 1 讲了什么？")
                tid = t1["thread_id"]
                self.assertEqual(len(captured_calls[0]), 2)  # [system, user_1]
                self.assertEqual(len(t1["sent_images"]), 1)

                # 第 2 轮：同线程追问，再次请求 Fig. 1 + 新增 Table 1
                t2 = service.ask_in_thread(tid, "那 Table 1 的准确率是多少？")
                self.assertEqual(len(captured_calls[1]), 4)  # [system, user_1, assistant_1, user_2]
                # 验证前 2 条消息（system + user_1）与第 1 轮逐字完全一致（100% KV Cache 前缀命中）
                self.assertEqual(captured_calls[1][0], captured_calls[0][0])
                self.assertEqual(captured_calls[1][1], captured_calls[0][1])
                self.assertEqual(captured_calls[1][2]["role"], "assistant")
                # Fig. 1 已在第 1 轮发送，第 2 轮只应发送新增的 Table 1 裁图（不重复发 Fig. 1）
                sent_oids_t2 = [img["object_id"] for img in t2["sent_images"]]
                self.assertEqual(sent_oids_t2, ["demo-paper:table:p2-b6"])
                # 第 2 轮回答同时引用第 1 轮的 [E1] 与本轮新增的 [E*]，两者都通过校验并生成高亮目标
                self.assertTrue(t2["citations"]["ok"])
                self.assertIn("E1", t2["citation_targets"])
                self.assertGreaterEqual(len(t2["citation_targets"]), 2)

                # 验证默认 128k 窗口（85% 软水位 = 111,411）：65,000 token 不应过早触发压缩重置前缀缓存
                ep = store.get_thread_epoch(tid)
                assert ep is not None
                ep["last_prompt_tokens"] = 65_000
                store.save_thread_epoch(tid, ep)
                t2_still_ep1 = service.ask_in_thread(tid, "继续补充说明一下 Fig. 1？")
                self.assertTrue(t2_still_ep1["citations"]["ok"])
                ep_mid = store.get_thread_epoch(tid)
                assert ep_mid is not None
                self.assertEqual(ep_mid["epoch_index"], 1)

                # 模拟触及 128k 窗口 85% 软水位（115,000 >= 111,411）
                ep_mid["last_prompt_tokens"] = 115_000
                store.save_thread_epoch(tid, ep_mid)

                # 第 4 轮：触发 Auto-Compact 开启第 2 纪元
                t3 = service.ask_in_thread(tid, "再总结一下 Fig. 1？")
                self.assertTrue(t3["citations"]["ok"])
                self.assertTrue(t3["context_status"]["compacted_this_turn"])
                self.assertTrue(t3["context_status"]["is_compacted"])
                ep_after = store.get_thread_epoch(tid)
                assert ep_after is not None
                self.assertEqual(ep_after["epoch_index"], 2)
                self.assertIn("核心结论", ep_after["summary"])

                # 手动触发 compact_thread 进入第 3 纪元，并返回 usage 与 context_status
                compacted = service.compact_thread(tid)
                self.assertTrue(compacted["compacted"])
                self.assertEqual(compacted["epoch_index"], 3)
                self.assertIn("usage", compacted)
                self.assertTrue(compacted["context_status"]["is_compacted"])
                self.assertEqual(compacted["context_status"]["epoch_index"], 3)

    def test_model_limits_no_turn_compact_and_overflow_self_healing(self) -> None:
        """验证删除按轮次压缩、4 层目录兜底 128k 以及运行期 context_length_exceeded 自动压缩重试。"""
        from deepagents_lab.agent.context_manager import _should_compact_epoch
        from deepagents_lab.agent.model_limits import (
            DEFAULT_CONTEXT_WINDOW_TOKENS,
            compute_compact_threshold,
            extract_context_limit_from_error,
            resolve_context_window_from_registry,
        )
        from deepagents_lab.agent.runner import PaperAgentService
        from deepagents_lab.agent.store import AgentStore

        # 1. 目录与未知模型 128k 兜底
        self.assertEqual(resolve_context_window_from_registry("gpt-4o"), (128_000, "registry"))
        self.assertEqual(resolve_context_window_from_registry("openai/gpt-4.1"), (1_047_576, "registry"))
        self.assertEqual(
            resolve_context_window_from_registry("my-private-custom-model"),
            (DEFAULT_CONTEXT_WINDOW_TOKENS, "default"),
        )
        self.assertEqual(DEFAULT_CONTEXT_WINDOW_TOKENS, 131_072)
        self.assertEqual(compute_compact_threshold(131_072), 111_411)

        # 2. 已移除按轮次强制压缩（50 轮低 Token 不触发压缩）
        self.assertFalse(
            _should_compact_epoch({"turns": 50, "last_prompt_tokens": 12_000, "image_count": 0})
        )
        # 图片安全上限仍保留（超过 12 张触发压缩）
        self.assertTrue(
            _should_compact_epoch(
                {"turns": 3, "last_prompt_tokens": 12_000, "image_count": 11},
                incoming_new_images=2,
            )
        )

        # 3. 报错文本窗口上限提取
        err = RuntimeError("This model's maximum context length is 65536 tokens.")
        self.assertEqual(extract_context_limit_from_error(err), 65_536)

        # 4. 运行期 context_length_exceeded 自愈：自动压缩并重试成功，记录探测到的真实上限
        with TempDir(prefix="agent-graph-heal-") as tmp_dir:
            root = Path(tmp_dir)
            doc, index = _create_sample_paper(root / "paper")
            calls = {"n": 0}

            def fake_planner(payload: dict[str, Any]) -> dict[str, Any]:
                return {
                    "route": "paper_qa",
                    "complexity": "simple",
                    "resolved_question": payload["question"],
                    "sub_queries": [{"query": "accuracy benchmark Table 1", "bm25_query": "accuracy"}],
                    "need_visual_ids": [],
                    "need_parent_ids": [],
                    "calculations": [],
                }

            def fake_reflector(_payload: dict[str, Any]) -> dict[str, Any]:
                return {"sufficient": True, "reason": "ok"}

            def flaky_answerer(messages: list[dict[str, Any]]) -> str:
                joined = str(messages)
                if "待压缩的历史对话" in joined:
                    return "核心结论：已压缩旧讨论。"
                calls["n"] += 1
                if calls["n"] == 1:
                    raise RuntimeError(
                        "Error code: 400 - context_length_exceeded: maximum context length is 65536 tokens."
                    )
                return "重试成功 [E1]。"

            with AgentStore(root / "agent.sqlite3") as store:
                service = PaperAgentService(
                    document=doc,
                    paper_id="demo-paper",
                    visual_index=index,
                    store=store,
                    planner=fake_planner,
                    reflector=fake_reflector,
                    answerer=flaky_answerer,
                )
                res = service.ask_new_thread(
                    "延迟是多少？",
                    context_window_tokens=524_288,
                    context_window_source="user",
                )
                self.assertEqual(calls["n"], 2)
                self.assertIn("重试成功", res["answer"])
                self.assertTrue(res["context_status"]["compacted_this_turn"])
                self.assertEqual(res["context_status"]["context_window_tokens"], 65_536)
                self.assertEqual(res["context_status"]["context_window_source"], "error")

    def test_origin_anchor_prevents_clarify_and_reattaches_seen_visual_on_override(self) -> None:
        """验证有选区锚点时禁用 clarify 误判、近 2 轮无新图跳过重贴改走复用引用，且保留前缀缓存。"""
        from deepagents_lab.agent.runner import PaperAgentService
        from deepagents_lab.agent.store import AgentStore

        with TempDir(prefix="agent-graph-guard-") as tmp_dir:
            root = Path(tmp_dir)
            doc, index = _create_sample_paper(root / "paper")
            captured_calls: list[list[dict[str, Any]]] = []
            turn = {"n": 0}

            def fake_planner(payload: dict[str, Any]) -> dict[str, Any]:
                turn["n"] += 1
                if turn["n"] == 1:
                    # 第 1 轮自由对话：主动查看 Fig. 1，使其进入 seen_image_ids
                    return {
                        "route": "paper_qa",
                        "resolved_question": payload["question"],
                        "sub_queries": ["Fig. 1 dual-stream"],
                        "need_visual_ids": ["demo-paper:figure:p1-b2"],
                    }
                # 第 2 轮用户已框选 Fig. 1 并问“解释这部分内容”，模拟规划器误判 clarify
                return {
                    "route": "clarify",
                    "resolved_question": "解释这部分内容",
                    "clarify_message": "请问您想让我解释哪一部分？",
                    "sub_queries": [],
                    "need_visual_ids": [],
                }

            def fake_reflector(_payload: dict[str, Any]) -> dict[str, Any]:
                return {"sufficient": True, "reason": "ok"}

            def fake_answerer(messages: list[dict[str, Any]]) -> str:
                captured_calls.append(messages)
                return "Fig. 1 展示了双流融合架构 [E1]。"

            with AgentStore(root / "agent.sqlite3") as store:
                service = PaperAgentService(
                    doc,
                    index,
                    store,
                    planner=fake_planner,
                    reflector=fake_reflector,
                    answerer=fake_answerer,
                )
                first = service.ask_new_thread("总结一下本文 Fig. 1")
                self.assertEqual(len(first["sent_images"]), 1)

                # 第 2 轮携带 override_region 紧接追问 Fig. 1：
                # 1) 不得误判 clarify；
                # 2) 按 A42 近邻窗口去重（距上轮 0 轮且未穿插新图），不重复重贴 Base64，改走 reused_citation_ids；
                # 3) Append-Only：前 2 条消息与第 1 轮逐字一致，前缀缓存零破坏。
                second = service.ask_in_thread(
                    first["thread_id"],
                    "解释这部分内容",
                    override_region=Region(pdf_page=1, bbox=(120, 280, 880, 560)),
                )
                self.assertEqual(second["route"], "paper_qa")
                self.assertNotEqual(second["stop_reason"], "clarify")
                self.assertEqual(second["sent_images"], [])
                self.assertIn("上文已复用证据", captured_calls[1][-1]["content"][0]["text"])
                # Append-Only：第 2 轮前 2 条消息与第 1 轮逐字完全一致，前缀缓存零破坏
                self.assertEqual(len(captured_calls[1]), 4)
                self.assertEqual(captured_calls[1][0], captured_calls[0][0])
                self.assertEqual(captured_calls[1][1], captured_calls[0][1])

    def test_vlm_callers_fallback_when_temperature_and_thinking_unsupported(self) -> None:
        """验证 planner/reflector/answerer/summarizer 在上游不支持 temperature 或 enable_thinking 时自动降级并记忆。"""
        import httpx
        from types import SimpleNamespace
        from openai import BadRequestError
        from deepagents_lab.agent.graph import make_vlm_planner
        from deepagents_lab.object_enrich import make_vlm_summarizer
        from deepagents_lab.rag_answer import make_vlm_answerer

        def _bad_request(message: str) -> BadRequestError:
            req = httpx.Request("POST", "https://api.openai.com/v1/chat/completions")
            resp = httpx.Response(status_code=400, request=req)
            return BadRequestError(message, response=resp, body={"error": {"message": message}})

        recorded_kwargs: list[dict[str, Any]] = []

        class _StrictOpenAiCompletions:
            def create(self, **kwargs: Any) -> Any:
                recorded_kwargs.append(dict(kwargs))
                if "extra_body" in kwargs:
                    raise _bad_request("Unknown parameter: 'extra_body.enable_thinking'")
                if "temperature" in kwargs:
                    raise _bad_request(
                        "Unsupported value: 'temperature' does not support 0.0 with this model. Only the default (1) value is supported."
                    )
                user_msg = kwargs["messages"][-1]["content"]
                content = (
                    '{"route":"paper_qa","complexity":"simple","resolved_question":"q","sub_queries":["q"]}'
                    if isinstance(user_msg, str) and "意图路由" in user_msg
                    else "回答正文 [E1]。"
                )
                return SimpleNamespace(
                    choices=[SimpleNamespace(message=SimpleNamespace(content=content), finish_reason="stop")],
                    usage=None,
                )

        fake_client = SimpleNamespace(chat=SimpleNamespace(completions=_StrictOpenAiCompletions()))

        # 1) planner 首次自动剥离 extra_body 与 temperature，二次调用不再携带
        planner = make_vlm_planner(fake_client, "gpt-6.2-sol")  # type: ignore[arg-type]
        out1 = planner({"question": "测试"})
        self.assertEqual(out1["route"], "paper_qa")
        self.assertEqual(len(recorded_kwargs), 3)
        self.assertIn("extra_body", recorded_kwargs[0])
        self.assertIn("temperature", recorded_kwargs[0])
        self.assertNotIn("extra_body", recorded_kwargs[1])
        self.assertIn("temperature", recorded_kwargs[1])
        self.assertNotIn("extra_body", recorded_kwargs[2])
        self.assertNotIn("temperature", recorded_kwargs[2])

        recorded_kwargs.clear()
        planner({"question": "第二次测试"})
        self.assertEqual(len(recorded_kwargs), 1)
        self.assertNotIn("extra_body", recorded_kwargs[0])
        self.assertNotIn("temperature", recorded_kwargs[0])

        # 2) answerer 支持温度降级（包含 thinking 开启时）
        recorded_kwargs.clear()
        answerer = make_vlm_answerer(
            fake_client,  # type: ignore[arg-type]
            "gpt-6.2-sol",
            thinking_getter=lambda: True,
        )
        ans = answerer([{"role": "user", "content": "hi"}])
        self.assertEqual(ans, "回答正文 [E1]。")
        self.assertEqual(len(recorded_kwargs), 3)
        self.assertNotIn("temperature", recorded_kwargs[-1])

        # 3) summarizer 在拒绝 extra_body 与 temperature 时自动逐项降级并记忆
        recorded_kwargs.clear()
        summarizer = make_vlm_summarizer(fake_client, "gpt-6.2-sol")  # type: ignore[arg-type]
        summary = summarizer(
            {"kind": "figure", "pdf_page": 1, "search_text": "Fig. 1"},
            None,
            {"section": "Intro", "before": [], "after": []},
        )
        self.assertEqual(summary, "回答正文 [E1]。")
        self.assertEqual(len(recorded_kwargs), 3)
        self.assertIn("extra_body", recorded_kwargs[0])
        self.assertIn("temperature", recorded_kwargs[0])
        self.assertNotIn("extra_body", recorded_kwargs[1])
        self.assertIn("temperature", recorded_kwargs[1])
        self.assertNotIn("extra_body", recorded_kwargs[2])
        self.assertNotIn("temperature", recorded_kwargs[2])

        recorded_kwargs.clear()
        summarizer(
            {"kind": "figure", "pdf_page": 2, "search_text": "Fig. 2"},
            None,
            {"section": "Method", "before": [], "after": []},
        )
        self.assertEqual(len(recorded_kwargs), 1)
        self.assertNotIn("extra_body", recorded_kwargs[0])
        self.assertNotIn("temperature", recorded_kwargs[0])

        # 4) 非参数类的 400 错误立即正常抛出，不静默吞掉也不多余重试
        bad_calls = 0

        class _BadModelCompletions:
            def create(self, **kwargs: Any) -> Any:
                nonlocal bad_calls
                bad_calls += 1
                raise _bad_request("The model 'missing-model' does not exist")

        bad_client = SimpleNamespace(chat=SimpleNamespace(completions=_BadModelCompletions()))
        bad_summarizer = make_vlm_summarizer(bad_client, "missing-model")  # type: ignore[arg-type]
        with self.assertRaises(BadRequestError):
            bad_summarizer(
                {"kind": "figure", "pdf_page": 1, "search_text": "Fig. 1"},
                None,
                {"section": "Intro", "before": [], "after": []},
            )
        self.assertEqual(bad_calls, 1)

    def test_cross_lingual_bm25_query_decoupling_and_stage_usage_accounting(self) -> None:
        """路径 11：验证中文语义 query 与英文 bm25_query 解耦命中英文正文，以及按阶段记账与 last_prompt_tokens 修复。"""
        from types import SimpleNamespace
        from deepagents_lab.agent.graph import _clean_sub_queries, _record_openai_usage

        # 验证 _clean_sub_queries 同时兼容新字典格式与旧字符串格式并去重
        cleaned = _clean_sub_queries([
            {"query": "双流融合网络原理", "bm25_query": "dual-stream fusion"},
            {"query": "双流融合网络原理", "bm25_query": "dual-stream fusion"},
            "legacy string query",
        ])
        self.assertEqual(
            cleaned,
            [
                SubQuery(query="双流融合网络原理", bm25_query="dual-stream fusion"),
                SubQuery(query="legacy string query", bm25_query=""),
            ],
        )

        with TempDir(prefix="agent-graph-bm25-usage-") as tmp_dir:
            root = Path(tmp_dir)
            doc, index = _create_sample_paper(root / "paper")
            toolchain = PaperToolchain(doc, index, index.parents)

            def _fake_resp(p_tok: int, c_tok: int, cached: int) -> Any:
                return SimpleNamespace(
                    usage=SimpleNamespace(
                        prompt_tokens=p_tok,
                        completion_tokens=c_tok,
                        total_tokens=p_tok + c_tok,
                        prompt_tokens_details=SimpleNamespace(cached_tokens=cached),
                    )
                )

            def fake_planner(payload: dict[str, Any]) -> dict[str, Any]:
                _record_openai_usage(_fake_resp(1000, 80, 0))
                return {
                    "route": "paper_qa",
                    "complexity": "complex",
                    "resolved_question": payload["question"],
                    "sub_queries": [
                        {"query": "双流融合网络如何对齐特征", "bm25_query": "dual-stream fusion aligns visual tokens"}
                    ],
                }

            def fake_reflector(_payload: dict[str, Any]) -> dict[str, Any]:
                _record_openai_usage(_fake_resp(2000, 50, 1000))
                return {"sufficient": True, "reason": "ok"}

            def fake_answerer(_messages: list[dict[str, Any]]) -> str:
                _record_openai_usage(_fake_resp(5000, 300, 4000))
                return "双流融合网络对齐了视觉 token 与文本查询 [E1]。"

            with AgentStore(root / "agent.sqlite3") as store:
                thread = store.create_thread("demo-paper", title="跨语言与分账测试")
                result = run_paper_agent(
                    paper_id="demo-paper",
                    thread_id=thread["thread_id"],
                    question="双流融合网络是怎么工作的？",
                    toolchain=toolchain,
                    planner=fake_planner,
                    reflector=fake_reflector,
                    answerer=fake_answerer,
                    store=store,
                )
                ep = store.get_thread_epoch(thread["thread_id"])

            self.assertTrue(result["citations"]["ok"])
            self.assertEqual(result["tool_traces"][0]["args"]["bm25_query"], "dual-stream fusion aligns visual tokens")
            usage = result["usage"]
            self.assertEqual(usage["prompt_tokens"], 8000)
            self.assertEqual(usage["cached_tokens"], 5000)
            self.assertEqual(usage["answer_prompt_tokens"], 5000)
            self.assertEqual(usage["answer_cache_hit_rate"], 80.0)
            self.assertEqual(
                [c["stage"] for c in usage["calls"]],
                ["planner", "reflector", "answerer"],
            )
            assert ep is not None
            # 验证写入纪元水位线的是 answerer 单次长度 5000，而非整轮累加 8000
            self.assertEqual(ep["last_prompt_tokens"], 5000)

    def test_complex_question_raises_tool_budget(self) -> None:
        """验证 complexity=complex 时按 complex_tool_calls 抬高本论工具上限。"""
        with TempDir(prefix="agent-graph-budget-") as tmp_dir:
            doc, index = _create_sample_paper(Path(tmp_dir) / "paper")
            toolchain = PaperToolchain(
                doc,
                index,
                index.parents,
                budget=RunBudget(
                    max_steps=2,
                    max_tool_calls=6,
                    complex_steps=4,
                    complex_tool_calls=8,
                ),
            )

            def fake_planner(payload: dict[str, Any]) -> dict[str, Any]:
                """返回复杂问题路由。参数：payload 为规划输入字典。"""
                question = str(payload.get("question") or "")
                return {
                    "route": "paper_qa",
                    "complexity": "complex",
                    "resolved_question": question,
                    "sub_queries": [{"query": question}],
                    "need_visual_ids": [],
                    "need_parent_ids": [],
                    "calculations": [],
                }

            def fake_reflector(_payload: dict[str, Any]) -> dict[str, Any]:
                """一次检索后判定证据充分。参数：payload 为反思输入字典。"""
                return {"sufficient": True, "reason": "offline"}

            def fake_answerer(_messages: list[dict[str, Any]]) -> str:
                """返回合法引用回答。参数：messages 为多模态消息列表。"""
                return "根据证据回答 [E1]。"

            result = run_paper_agent(
                paper_id="demo-paper",
                thread_id="thr_complex_budget",
                question="请联合推导多个公式并比较结果",
                toolchain=toolchain,
                planner=fake_planner,
                reflector=fake_reflector,
                answerer=fake_answerer,
            )
            self.assertEqual(result["complexity"], "complex")
            self.assertEqual(result["budget"]["max_tool_calls"], 8)
            self.assertEqual(result["budget"]["max_steps"], 4)
            self.assertEqual(toolchain.budget.max_tool_calls, 8)
            self.assertEqual(toolchain.budget.max_steps, 4)

    def test_repeated_parent_read_stops_on_no_new_evidence(self) -> None:
        """验证重复读取已展开父块会被过滤，并在无新增证据时提前收口。"""
        with TempDir(prefix="agent-graph-noprogress-") as tmp_dir:
            doc, index = _create_sample_paper(Path(tmp_dir) / "paper")
            parent_id = "demo-paper:parent:1"
            toolchain = PaperToolchain(
                doc,
                index,
                index.parents,
                budget=RunBudget(max_steps=4, max_tool_calls=8),
            )

            def fake_planner(payload: dict[str, Any]) -> dict[str, Any]:
                """首轮请求读取父块。参数：payload 为规划输入字典。"""
                question = str(payload.get("question") or "")
                return {
                    "route": "paper_qa",
                    "complexity": "complex",
                    "resolved_question": question,
                    "sub_queries": [],
                    "need_visual_ids": [],
                    "need_parent_ids": [parent_id],
                    "calculations": [],
                }

            def fake_reflector(_payload: dict[str, Any]) -> dict[str, Any]:
                """持续请求同一个已读父块，模拟无效反思循环。"""
                return {
                    "sufficient": False,
                    "reason": "want the same parent again",
                    "sub_queries": [],
                    "need_visual_ids": [],
                    "need_parent_ids": [parent_id],
                    "calculations": [],
                }

            def fake_answerer(_messages: list[dict[str, Any]]) -> str:
                """返回合法引用回答。参数：messages 为多模态消息列表。"""
                return "根据已展开的父块回答 [E1]。"

            result = run_paper_agent(
                paper_id="demo-paper",
                thread_id="thr_no_progress",
                question="需要反复展开同一父块的问题",
                toolchain=toolchain,
                planner=fake_planner,
                reflector=fake_reflector,
                answerer=fake_answerer,
            )
            self.assertEqual(result["stop_reason"], "no_new_evidence")
            self.assertEqual(result["step_count"], 2)
            self.assertEqual(len(result["tool_traces"]), 1)
            self.assertEqual(result["tool_traces"][0]["tool_name"], "read_parent_context")

    def test_transient_transport_errors_are_retryable(self) -> None:
        """验证 httpx2/httpcore2 未被 SDK 映射的传输异常也会触发重试。"""
        from deepagents_lab.agent.graph import _is_transient_llm_error

        read_timeout = type("ReadTimeout", (Exception,), {"__module__": "httpx2"})("timed out")
        protocol_error = type(
            "RemoteProtocolError", (Exception,), {"__module__": "httpcore2"}
        )("disconnected")
        self.assertTrue(_is_transient_llm_error(read_timeout))
        self.assertTrue(_is_transient_llm_error(protocol_error))

        # 非瞬态错误不能被误判为可重试。
        invalid_url = type("InvalidURL", (Exception,), {"__module__": "httpx2"})("bad url")
        self.assertFalse(_is_transient_llm_error(invalid_url))
        self.assertFalse(_is_transient_llm_error(RuntimeError("boom")))


if __name__ == "__main__":
    unittest.main()

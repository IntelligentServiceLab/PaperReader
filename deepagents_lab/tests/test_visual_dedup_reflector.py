"""离线验证 A42：防重复发图、Planner/Reflector 条件 512px 识图、跨轮近邻去重与预算收口。"""

from __future__ import annotations

import base64
import builtins
import io
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any
import unittest
from unittest.mock import patch

from deepagents_lab.agent import (
    AgentStore,
    PaperToolchain,
    RunBudget,
    make_vlm_planner,
    make_vlm_reflector,
    run_paper_agent,
)
from deepagents_lab.agent.graph import (
    AgentDependencies,
    execute_tools_node,
    plan_and_route_node,
)
from deepagents_lab.agent.llm_runtime import _VISION_UNSUPPORTED_MESSAGE
from deepagents_lab.agent.context_manager import compact_thread_epoch
from deepagents_lab.mineru import MinerUDocument
from deepagents_lab.object_enrich import _encode_thumbnail_data_url
from deepagents_lab.parent_chlid import build_parent_child
from deepagents_lab.visual_search import VisualIndex
from tests._tmp import TempDir


def _write_solid_png(path: Path, width: int, height: int, color: tuple[int, int, int] = (40, 120, 200)) -> Path:
    """使用 Pillow 在指定路径生成真实有效的 RGB PNG 图片。

    参数：
        path：目标图片文件路径。
        width：图片宽度（像素）。
        height：图片高度（像素）。
        color：RGB 填充色。
    """
    from PIL import Image

    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", (width, height), color=color).save(path, format="PNG")
    return path


def _create_sample_paper(root: Path, paper_id: str = "demo-paper") -> tuple[MinerUDocument, VisualIndex, str, str]:
    """构造含正文、插图（fig2）与表格（table1）的离线测试论文并返回对象 ID。

    参数：
        root：临时目录根路径。
        paper_id：测试论文标识。

    返回：
        四元组 `(document, visual_index, fig_object_id, table_object_id)`。
    """
    images_dir = root / "images"
    _write_solid_png(images_dir / "fig2.png", 640, 360, (20, 90, 180))
    _write_solid_png(images_dir / "table1.png", 520, 280, (180, 90, 20))

    pages = [
        [
            {
                "type": "title",
                "bbox": [100, 40, 600, 90],
                "content": {"level": 1, "title_content": [{"type": "text", "content": "1 Architecture"}]},
            },
            {
                "type": "paragraph",
                "bbox": [100, 110, 900, 240],
                "content": {
                    "paragraph_content": [
                        {
                            "type": "text",
                            "content": "TEMPR: RECALL retrieves relevant memory items before reranking in Fig. 2.",
                        }
                    ]
                },
            },
            {
                "type": "image",
                "bbox": [120, 260, 880, 620],
                "content": {
                    "image_source": {"path": "images/fig2.png"},
                    "image_caption": [{"type": "text", "content": "Fig. 2 Overall architecture with TEMPR: RECALL."}],
                    "image_footnote": [],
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
                "bbox": [100, 110, 900, 240],
                "content": {
                    "paragraph_content": [
                        {
                            "type": "text",
                            "content": "Table 1 summarizes recall and F1 metrics across all benchmarks.",
                        }
                    ]
                },
            },
            {
                "type": "table",
                "bbox": [120, 260, 880, 560],
                "content": {
                    "image_source": {"path": "images/table1.png"},
                    "table_caption": [{"type": "text", "content": "Table 1 Main benchmark comparison."}],
                    "table_footnote": [],
                    "html": "<table><tr><th>Method</th><th>F1</th></tr><tr><td>Ours</td><td>93.1</td></tr></table>",
                },
            },
        ],
    ]
    (root / "sample_content_list_v2.json").write_text(
        json.dumps(pages, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    doc = MinerUDocument(root)
    parents, children = build_parent_child(doc, paper_id)
    index = VisualIndex(paper_id, doc, text_children=children, parents=parents)

    fig_oid = ""
    table_oid = ""
    for oid, entry in index._entries.items():
        if entry.get("kind") == "figure":
            fig_oid = oid
        elif entry.get("kind") == "table":
            table_oid = oid
    assert fig_oid and table_oid
    return doc, index, fig_oid, table_oid


def _make_fig_anchor(fig_oid: str, *, selected_text: str = "") -> dict[str, Any]:
    """构造命中图对象的选区锚点字典。"""
    return {
        "coord_space": "norm_1000_top_left",
        "pdf_page": 1,
        "bbox": [150, 300, 500, 520],
        "selected_text": selected_text,
        "matched_objects": [
            {
                "object_id": fig_oid,
                "kind": "figure",
                "pdf_page": 1,
                "bbox": [120, 260, 880, 620],
                "overlap_ratio": 0.9,
            }
        ],
    }


def _count_image_urls(messages: list[dict[str, Any]]) -> int:
    """统计最近一条用户消息中附带的 `image_url` 总数。"""
    last_content = messages[-1].get("content")
    if not isinstance(last_content, list):
        return 0
    return sum(
        1 for part in last_content if isinstance(part, dict) and part.get("type") == "image_url"
    )


def _decode_data_url_size(data_url: str) -> tuple[int, int]:
    """解码 Base64 data URL 并返回图片像素尺寸 `(width, height)`。"""
    from PIL import Image

    _, b64 = data_url.split(",", 1)
    raw = base64.b64decode(b64)
    with Image.open(io.BytesIO(raw)) as img:
        return img.size


class _FakeCompletions:
    """捕获请求参数的离线 OpenAI `chat.completions` 替身。"""

    def __init__(self, reply_text: str = "", error: Exception | None = None) -> None:
        self.reply_text = reply_text
        self.error = error
        self.calls: list[dict[str, Any]] = []

    def create(self, **kwargs: Any) -> Any:
        self.calls.append(kwargs)
        if self.error is not None:
            raise self.error
        return SimpleNamespace(
            choices=[SimpleNamespace(message=SimpleNamespace(content=self.reply_text))],
            usage=None,
        )


def _make_fake_openai_client(reply_text: str = "", error: Exception | None = None) -> tuple[Any, _FakeCompletions]:
    """构造最小可用的离线 OpenAI 客户端替身。"""
    completions = _FakeCompletions(reply_text=reply_text, error=error)
    client = SimpleNamespace(chat=SimpleNamespace(completions=completions))
    return client, completions


class VisualDedupReflectorTests(unittest.TestCase):
    """覆盖 A42 交接文档全部 7 个核心场景。"""

    def test_scenario1_planner_conditional_512px_thumbnail(self) -> None:
        """场景 1：无划选文本时 Planner 收到 512px 缩略图且不泄漏路径；有文本层时 0 视觉 Token。"""
        with TempDir(prefix="a42-s1-") as tmp_dir:
            root = Path(tmp_dir)
            doc, index, fig_oid, _ = _create_sample_paper(root / "paper")
            focus_path = _write_solid_png(root / "crops" / "focus_large.png", 1024, 600)
            toolchain = PaperToolchain(doc, index, index.parents)

            # 子用例 A：selected_text 为空 -> 透传 region_crop_focus
            captured_empty_text: list[dict[str, Any]] = []

            def planner_capture_a(payload: dict[str, Any]) -> dict[str, Any]:
                captured_empty_text.append(dict(payload))
                return {
                    "route": "paper_qa",
                    "complexity": "simple",
                    "resolved_question": "TEMPR RECALL 是什么？",
                    "sub_queries": [{"query": "TEMPR RECALL"}],
                    "need_visual_ids": [],
                    "need_parent_ids": [],
                    "calculations": [],
                }

            run_paper_agent(
                paper_id="demo-paper",
                thread_id="thr_s1_a",
                question="这个子模块是干嘛的？",
                toolchain=toolchain,
                planner=planner_capture_a,
                reflector=lambda _p: {"sufficient": True},
                answerer=lambda _m: "基于证据回答 [E1]。",
                origin_anchor=_make_fig_anchor(fig_oid, selected_text=""),
                region_crops={"focus": {"path": "crops/focus_large.png", "abs_path": str(focus_path)}},
            )
            self.assertEqual(len(captured_empty_text), 1)
            self.assertIn("region_crop_focus", captured_empty_text[0])
            self.assertEqual(captured_empty_text[0]["covered_visual_ids"], [fig_oid])

            # 验证 make_vlm_planner 构造的多模态消息包含 <=512px 缩略图，且 JSON 文本不泄漏路径。
            client, completions = _make_fake_openai_client(
                json.dumps(
                    {
                        "route": "paper_qa",
                        "complexity": "simple",
                        "resolved_question": "TEMPR RECALL",
                        "sub_queries": [{"query": "TEMPR RECALL"}],
                    },
                    ensure_ascii=False,
                )
            )
            vlm_planner = make_vlm_planner(client, "qwen3-vl-plus")
            vlm_planner(captured_empty_text[0])
            self.assertEqual(len(completions.calls), 1)
            sent_content = completions.calls[0]["messages"][-1]["content"]
            self.assertIsInstance(sent_content, list)
            text_parts = [p["text"] for p in sent_content if p.get("type") == "text"]
            img_parts = [p["image_url"]["url"] for p in sent_content if p.get("type") == "image_url"]
            self.assertEqual(len(img_parts), 1)
            self.assertNotIn(str(focus_path), "\n".join(text_parts))
            self.assertNotIn("focus_large.png", "\n".join(text_parts))
            w, h = _decode_data_url_size(img_parts[0])
            self.assertLessEqual(max(w, h), 512)
            self.assertEqual(w, 512)

            # 子用例 B：selected_text 非空 -> 不传 region_crop_focus，且 make_vlm_planner 保持纯文本
            captured_with_text: list[dict[str, Any]] = []

            def planner_capture_b(payload: dict[str, Any]) -> dict[str, Any]:
                captured_with_text.append(dict(payload))
                return {
                    "route": "paper_qa",
                    "complexity": "simple",
                    "resolved_question": "解释选中的文本",
                    "sub_queries": [{"query": "TEMPR RECALL"}],
                }

            run_paper_agent(
                paper_id="demo-paper",
                thread_id="thr_s1_b",
                question="解释这里",
                toolchain=PaperToolchain(doc, index, index.parents),
                planner=planner_capture_b,
                reflector=lambda _p: {"sufficient": True},
                answerer=lambda _m: "解释如下 [E1]。",
                origin_anchor=_make_fig_anchor(fig_oid, selected_text="TEMPR: RECALL"),
                region_crops={"focus": {"path": "crops/focus_large.png", "abs_path": str(focus_path)}},
            )
            self.assertNotIn("region_crop_focus", captured_with_text[0])

            client_txt, completions_txt = _make_fake_openai_client(
                json.dumps({"route": "paper_qa", "sub_queries": [{"query": "TEMPR"}]})
            )
            make_vlm_planner(client_txt, "qwen3-vl-plus")(captured_with_text[0])
            self.assertIsInstance(completions_txt.calls[0]["messages"][-1]["content"], str)

    def test_scenario2_round1_double_guard_and_zero_cost_e1_metadata(self) -> None:
        """场景 2：第 1 轮双重硬拦截同源图（兜底前过滤触发检索 + 0 成本保留 [E1] + 不同源图表放行）。"""
        with TempDir(prefix="a42-s2-") as tmp_dir:
            root = Path(tmp_dir)
            doc, index, fig_oid, table_oid = _create_sample_paper(root / "paper")
            focus_path = _write_solid_png(root / "crops" / "focus.png", 400, 300)

            # 子用例 A：Planner 只填同源 fig_oid 且 sub_queries=[] -> 过滤后自动补默认 search_paper
            toolchain_a = PaperToolchain(doc, index, index.parents)
            answerer_msgs_a: list[list[dict[str, Any]]] = []

            def fake_planner_only_same_fig(_payload: dict[str, Any]) -> dict[str, Any]:
                return {
                    "route": "paper_qa",
                    "complexity": "simple",
                    "resolved_question": "解释 Fig. 2 架构",
                    "sub_queries": [],
                    "need_visual_ids": [fig_oid],
                    "need_parent_ids": [],
                    "calculations": [],
                }

            def fake_answerer_a(messages: list[dict[str, Any]]) -> str:
                answerer_msgs_a.append(messages)
                return "Fig. 2 展示了整体架构 [E1]。"

            result_a = run_paper_agent(
                paper_id="demo-paper",
                thread_id="thr_s2_a",
                question="解释这个图",
                toolchain=toolchain_a,
                planner=fake_planner_only_same_fig,
                reflector=lambda _p: {"sufficient": True},
                answerer=fake_answerer_a,
                origin_anchor=_make_fig_anchor(fig_oid),
                region_crops={"focus": {"path": "crops/focus.png", "abs_path": str(focus_path)}},
            )
            # Answerer 仅收到 1 张图（region_crops.focus），未双发 MinerU 原图。
            self.assertEqual(_count_image_urls(answerer_msgs_a[0]), 1)
            self.assertEqual(len(result_a["sent_images"]), 0)
            self.assertEqual(toolchain_a.images_used, 0)
            # 自然兜底触发了 search_paper，且没有执行 inspect_visual。
            tool_names = [t["tool_name"] for t in result_a["tool_traces"]]
            self.assertIn("search_paper", tool_names)
            self.assertNotIn("inspect_visual", tool_names)
            # 保留了 [E1] 引用与点击回跳目标（纯元数据，image_path 为空）。
            self.assertIn("E1", result_a["citations"]["valid"])
            self.assertIn("E1", result_a["citation_targets"])
            target_e1 = result_a["citation_targets"]["E1"]
            self.assertEqual(target_e1["kind"], "figure")
            self.assertEqual(target_e1["pdf_pages"], [1])
            self.assertIsNone(target_e1["image_path"])
            self.assertTrue(target_e1["highlights"])
            self.assertEqual(
                target_e1["highlights"][0]["source_block_id"],
                fig_oid.split(":")[-1],
            )

            # 子用例 B：直接验证 execute_tools_node 纵深防线——拦掉 fig_oid、放行不同源 table_oid、0 预算保留元数据。
            toolchain_b = PaperToolchain(doc, index, index.parents)
            deps_b = AgentDependencies(
                toolchain=toolchain_b,
                planner=fake_planner_only_same_fig,
                reflector=lambda _p: {"sufficient": True},
                answerer=fake_answerer_a,
            )
            out_b = execute_tools_node(
                {
                    "step_count": 0,
                    "covered_visual_ids": [fig_oid],
                    "need_visual_ids": [fig_oid, table_oid],
                    "region_crops": {"focus": {"path": "crops/focus.png", "abs_path": str(focus_path)}},
                },
                deps_b,
            )
            self.assertEqual([rec.object_id for rec in out_b["inspected_images"]], [table_oid])
            self.assertEqual(toolchain_b.images_used, 1)
            self.assertEqual([ev.object_id for ev in out_b["evidence"]], [fig_oid])
            self.assertIsNone(out_b["evidence"][0].image)

    def test_scenario3_simple_fast_path_skips_reflector(self) -> None:
        """场景 3：simple 快路径直接短路跳过 Reflector（调用次数 = 0），发图总数为 1。"""
        with TempDir(prefix="a42-s3-") as tmp_dir:
            root = Path(tmp_dir)
            doc, index, fig_oid, _ = _create_sample_paper(root / "paper")
            focus_path = _write_solid_png(root / "crops" / "focus.png", 480, 320)
            reflector_calls = {"count": 0}
            answerer_msgs: list[list[dict[str, Any]]] = []

            def fake_reflector(_payload: dict[str, Any]) -> dict[str, Any]:
                reflector_calls["count"] += 1
                return {"sufficient": True}

            result = run_paper_agent(
                paper_id="demo-paper",
                thread_id="thr_s3",
                question="简述这个模块作用",
                toolchain=PaperToolchain(doc, index, index.parents),
                planner=lambda _p: {
                    "route": "paper_qa",
                    "complexity": "simple",
                    "resolved_question": "简述 TEMPR: RECALL 作用",
                    "sub_queries": [{"query": "TEMPR RECALL"}],
                    "need_visual_ids": [fig_oid],
                },
                reflector=fake_reflector,
                answerer=lambda msgs: (answerer_msgs.append(msgs), "模块用于召回记忆 [E1]。")[1],
                origin_anchor=_make_fig_anchor(fig_oid),
                region_crops={"focus": {"path": "crops/focus.png", "abs_path": str(focus_path)}},
            )
            self.assertEqual(reflector_calls["count"], 0)
            self.assertEqual(_count_image_urls(answerer_msgs[0]), 1)
            self.assertEqual(result["stop_reason"], "sufficient")

    def test_scenario4_complex_reflector_branches_and_context_guard(self) -> None:
        """场景 4：complex 进 Reflector（够用直出 / 无 context 第 2 轮放行整图 / 有 context 继续拦截）。"""
        with TempDir(prefix="a42-s4-") as tmp_dir:
            root = Path(tmp_dir)
            doc, index, fig_oid, _ = _create_sample_paper(root / "paper")
            focus_path = _write_solid_png(root / "crops" / "focus.png", 800, 500)
            ctx_path = _write_solid_png(root / "crops" / "context.png", 800, 500)

            # 分支 A：够用直出（透传字段 + 512px 缩略图）
            ref_payloads_a: list[dict[str, Any]] = []
            ans_msgs_a: list[list[dict[str, Any]]] = []

            def ref_a(payload: dict[str, Any]) -> dict[str, Any]:
                ref_payloads_a.append(dict(payload))
                return {"sufficient": True, "reason": "enough"}

            run_paper_agent(
                paper_id="demo-paper",
                thread_id="thr_s4_a",
                question="深入分析图中流程与正文的关系",
                toolchain=PaperToolchain(doc, index, index.parents, budget=RunBudget(max_steps=2, max_tool_calls=6)),
                planner=lambda _p: {
                    "route": "paper_qa",
                    "complexity": "complex",
                    "resolved_question": "分析 Fig. 2 与正文关系",
                    "sub_queries": [{"query": "TEMPR RECALL"}],
                    "need_visual_ids": [],
                },
                reflector=ref_a,
                answerer=lambda msgs: (ans_msgs_a.append(msgs), "分析如下 [E1]。")[1],
                origin_anchor=_make_fig_anchor(fig_oid),
                region_crops={"focus": {"path": "crops/focus.png", "abs_path": str(focus_path)}},
            )
            self.assertEqual(len(ref_payloads_a), 1)
            self.assertTrue(ref_payloads_a[0]["has_region_crops"])
            self.assertFalse(ref_payloads_a[0]["has_region_context"])
            self.assertEqual(ref_payloads_a[0]["covered_visual_ids"], [fig_oid])
            self.assertFalse(ref_payloads_a[0]["has_user_images"])
            self.assertIn("region_crop_focus", ref_payloads_a[0])
            self.assertEqual(_count_image_urls(ans_msgs_a[0]), 1)

            # 校验 make_vlm_reflector 强制 thinking=False 并附带 <=512px 缩略图且不泄漏路径
            ref_client, ref_completions = _make_fake_openai_client(
                json.dumps({"sufficient": True, "reason": "ok"})
            )
            make_vlm_reflector(ref_client, "qwen3-vl-plus")(ref_payloads_a[0])
            call_kwargs = ref_completions.calls[0]
            self.assertEqual(call_kwargs.get("extra_body", {}).get("enable_thinking"), False)
            ref_content = call_kwargs["messages"][-1]["content"]
            self.assertIsInstance(ref_content, list)
            ref_texts = [p["text"] for p in ref_content if p.get("type") == "text"]
            ref_imgs = [p["image_url"]["url"] for p in ref_content if p.get("type") == "image_url"]
            self.assertEqual(len(ref_imgs), 1)
            self.assertNotIn(str(focus_path), "\n".join(ref_texts))
            rw, rh = _decode_data_url_size(ref_imgs[0])
            self.assertLessEqual(max(rw, rh), 512)

            # 分支 B：无 context 整图参考时，第 2 轮放行 Reflector 请求的同源整图
            ref_calls_b = {"n": 0}
            ans_msgs_b: list[list[dict[str, Any]]] = []
            toolchain_b = PaperToolchain(doc, index, index.parents, budget=RunBudget(max_steps=2, max_tool_calls=6))

            def ref_b(_payload: dict[str, Any]) -> dict[str, Any]:
                ref_calls_b["n"] += 1
                if ref_calls_b["n"] == 1:
                    return {
                        "sufficient": False,
                        "reason": "need full topology",
                        "need_visual_ids": [fig_oid],
                        "sub_queries": [],
                    }
                return {"sufficient": True, "reason": "done"}

            res_b = run_paper_agent(
                paper_id="demo-paper",
                thread_id="thr_s4_b",
                question="分析该模块在整个系统里的上下游拓扑",
                toolchain=toolchain_b,
                planner=lambda _p: {
                    "route": "paper_qa",
                    "complexity": "complex",
                    "resolved_question": "分析整体上下游拓扑",
                    "sub_queries": [{"query": "TEMPR RECALL"}],
                },
                reflector=ref_b,
                answerer=lambda msgs: (ans_msgs_b.append(msgs), "完整拓扑如下 [E1]。")[1],
                origin_anchor=_make_fig_anchor(fig_oid),
                region_crops={"focus": {"path": "crops/focus.png", "abs_path": str(focus_path)}},
            )
            self.assertEqual(res_b["step_count"], 2)
            self.assertEqual(len(res_b["sent_images"]), 1)
            self.assertEqual(res_b["sent_images"][0]["object_id"], fig_oid)
            self.assertEqual(toolchain_b.images_used, 1)
            # Answerer 收到 1 张整图 + 1 张局部 focus 裁图
            self.assertEqual(_count_image_urls(ans_msgs_b[0]), 2)

            # 分支 C：已含 context 整图参考时，第 2 轮继续拦截同源 fig_oid
            toolchain_c = PaperToolchain(doc, index, index.parents, budget=RunBudget(max_steps=2, max_tool_calls=6))
            res_c = run_paper_agent(
                paper_id="demo-paper",
                thread_id="thr_s4_c",
                question="分析该模块在整个系统里的上下游拓扑",
                toolchain=toolchain_c,
                planner=lambda _p: {
                    "route": "paper_qa",
                    "complexity": "complex",
                    "resolved_question": "分析整体上下游拓扑",
                    "sub_queries": [{"query": "TEMPR RECALL"}],
                },
                reflector=lambda payload: (
                    self.assertTrue(payload["has_region_context"])
                    or {
                        "sufficient": False,
                        "reason": "want same fig",
                        "need_visual_ids": [fig_oid],
                        "sub_queries": [],
                    }
                ),
                answerer=lambda _msgs: "结合整图参考回答 [E1]。",
                origin_anchor=_make_fig_anchor(fig_oid),
                region_crops={
                    "focus": {"path": "crops/focus.png", "abs_path": str(focus_path)},
                    "context": {"path": "crops/context.png", "abs_path": str(ctx_path)},
                },
            )
            self.assertEqual(res_c["step_count"], 1)
            self.assertEqual(res_c["stop_reason"], "no_further_actions")
            self.assertEqual(len(res_c["sent_images"]), 0)
            self.assertEqual(toolchain_c.images_used, 0)

    def test_scenario5_vision_fail_fast_and_thumbnail_fallback(self) -> None:
        """场景 5：make_vlm_reflector 非视觉模型快速失败；缩略图正确缩放且 Pillow 缺失时回退原图。"""
        with TempDir(prefix="a42-s5-") as tmp_dir:
            root = Path(tmp_dir)
            big_path = _write_solid_png(root / "big.png", 1200, 900)
            small_path = _write_solid_png(root / "small.png", 320, 200)

            # 缩略图等比缩放 <= 512
            thumb_url = _encode_thumbnail_data_url(big_path, max_edge=512)
            tw, th = _decode_data_url_size(thumb_url)
            self.assertLessEqual(max(tw, th), 512)
            self.assertEqual((tw, th), (512, 384))

            # 原图本身 <= 512 直接复用原图
            small_url = _encode_thumbnail_data_url(small_path, max_edge=512)
            sw, sh = _decode_data_url_size(small_url)
            self.assertEqual((sw, sh), (320, 200))

            # 模拟 Pillow 不可用 -> 优雅回退原图（不抛异常、尺寸保持原图 1200x900）
            real_import = builtins.__import__

            def fake_import(name: str, *args: Any, **kwargs: Any) -> Any:
                if name == "PIL" or name.startswith("PIL."):
                    raise ImportError("PIL not installed")
                return real_import(name, *args, **kwargs)

            with patch("builtins.__import__", side_effect=fake_import):
                fallback_url = _encode_thumbnail_data_url(big_path, max_edge=512)
            fw, fh = _decode_data_url_size(fallback_url)
            self.assertEqual((fw, fh), (1200, 900))

            # make_vlm_reflector 非视觉模型立即快速失败
            err = RuntimeError("Model does not support image_url input")
            err_client, _ = _make_fake_openai_client(error=err)
            vlm_ref = make_vlm_reflector(err_client, "text-only-model")
            with self.assertRaises(ValueError) as ctx:
                vlm_ref(
                    {
                        "question": "q",
                        "region_crop_focus": {"abs_path": str(big_path)},
                    }
                )
            self.assertEqual(str(ctx.exception), _VISION_UNSUPPORTED_MESSAGE)

    def test_scenario6_cross_turn_near_window_dedup_and_invariants(self) -> None:
        """场景 6：近 2 轮无新图跳过重贴；穿插新图 / >2 轮 / 压缩后允许重贴；局部裁图不污染 seen_image_ids。"""
        with TempDir(prefix="a42-s6-") as tmp_dir:
            root = Path(tmp_dir)
            doc, index, fig_oid, table_oid = _create_sample_paper(root / "paper")
            focus_path = _write_solid_png(root / "crops" / "focus.png", 400, 300)

            with AgentStore(root / "agent.sqlite3") as store:
                # --- 子用例 A：近邻窗口去重 + 穿插新图 + >2 轮 + compact_thread ---
                thr = store.create_thread("demo-paper", title="跨轮去重测试")
                tid = thr["thread_id"]

                def _run_turn(
                    q: str,
                    *,
                    need_visual_ids: list[str] | None = None,
                    anchor: dict[str, Any] | None = None,
                    force_reattach: bool = False,
                ) -> tuple[dict[str, Any], list[dict[str, Any]]]:
                    captured: list[dict[str, Any]] = []
                    res = run_paper_agent(
                        paper_id="demo-paper",
                        thread_id=tid,
                        question=q,
                        toolchain=PaperToolchain(doc, index, index.parents),
                        planner=lambda _p: {
                            "route": "paper_qa",
                            "complexity": "simple",
                            "resolved_question": q,
                            "sub_queries": [{"query": "TEMPR RECALL"}],
                            "need_visual_ids": list(need_visual_ids or []),
                        },
                        reflector=lambda _p: {"sufficient": True},
                        answerer=lambda msgs: (captured.extend(msgs), "答复 [E1]。")[1],
                        store=store,
                        origin_anchor=anchor,
                        force_reattach_visuals=force_reattach,
                    )
                    return res, captured

                # 第 1 轮：查看 fig2 整图 -> 发送 1 张图，写入 image_last_seen
                r1, m1 = _run_turn("看图2", need_visual_ids=[fig_oid], anchor=_make_fig_anchor(fig_oid))
                self.assertEqual(len(r1["sent_images"]), 1)
                self.assertEqual(_count_image_urls(m1), 1)
                ep1 = store.get_thread_epoch(tid)
                assert ep1 is not None
                self.assertIn(fig_oid, ep1["seen_image_ids"])
                self.assertEqual(ep1["image_last_seen"][fig_oid], {"turn": 1, "image_seq": 1})

                # 第 2 轮：紧接着重选 fig2（间隔 0 <= 2，未穿插新图）-> 不重贴 Base64，改走 reused_citation_ids
                r2, m2 = _run_turn("再看图2", anchor=_make_fig_anchor(fig_oid), force_reattach=True)
                self.assertEqual(len(r2["sent_images"]), 0)
                self.assertEqual(_count_image_urls(m2), 0)
                self.assertIn("上文已复用证据", m2[-1]["content"][0]["text"])
                self.assertIn("[E1]", m2[-1]["content"][0]["text"])

                # 第 3 轮：穿插另一张新图 table1 -> image_seq 递增
                r3, m3 = _run_turn("看表1", need_visual_ids=[table_oid])
                self.assertEqual(len(r3["sent_images"]), 1)
                self.assertEqual(_count_image_urls(m3), 1)
                ep3 = store.get_thread_epoch(tid)
                assert ep3 is not None
                self.assertEqual(ep3["image_last_seen"][table_oid]["image_seq"], 2)

                # 第 4 轮：重选 fig2（中间穿插了 table1）-> 允许重贴原图
                r4, m4 = _run_turn("回到图2", anchor=_make_fig_anchor(fig_oid), force_reattach=True)
                self.assertEqual(len(r4["sent_images"]), 1)
                self.assertEqual(_count_image_urls(m4), 1)

                # 连续 3 轮纯文本（不发新图），制造 >2 轮间隔
                _run_turn("纯文本追问1")
                _run_turn("纯文本追问2")
                _run_turn("纯文本追问3")
                # 此时 turns=7, fig2 last_turn=4 -> 7 - 4 = 3 > 2 -> 允许重贴原图
                r8, m8 = _run_turn("隔了3轮再看图2", anchor=_make_fig_anchor(fig_oid), force_reattach=True)
                self.assertEqual(len(r8["sent_images"]), 1)
                self.assertEqual(_count_image_urls(m8), 1)

                # 压缩开启新纪元 -> image_last_seen 与 seen_image_ids 均清空 -> 重选 fig2 正常发送
                ep_before = store.get_thread_epoch(tid)
                assert ep_before is not None
                compacted = compact_thread_epoch(ep_before, answerer=lambda _m: "工作记忆摘要")
                self.assertEqual(compacted["image_last_seen"], {})
                self.assertEqual(compacted["seen_image_ids"], [])
                store.save_thread_epoch(tid, compacted)
                r9, m9 = _run_turn("压缩后看图2", anchor=_make_fig_anchor(fig_oid), force_reattach=True)
                self.assertEqual(len(r9["sent_images"]), 1)
                self.assertEqual(_count_image_urls(m9), 1)

                # --- 子用例 B：局部裁图不污染 seen_image_ids ---
                thr2 = store.create_thread("demo-paper", title="不污染 seen_image_ids")
                tid2 = thr2["thread_id"]
                run_paper_agent(
                    paper_id="demo-paper",
                    thread_id=tid2,
                    question="看这个局部框选",
                    toolchain=PaperToolchain(doc, index, index.parents),
                    planner=lambda _p: {
                        "route": "paper_qa",
                        "complexity": "simple",
                        "resolved_question": "局部框选",
                        "sub_queries": [{"query": "TEMPR RECALL"}],
                        "need_visual_ids": [fig_oid],
                    },
                    reflector=lambda _p: {"sufficient": True},
                    answerer=lambda _m: "局部说明 [E1]。",
                    store=store,
                    origin_anchor=_make_fig_anchor(fig_oid),
                    region_crops={"focus": {"path": "crops/focus.png", "abs_path": str(focus_path)}},
                )
                ep_crop = store.get_thread_epoch(tid2)
                assert ep_crop is not None
                self.assertNotIn(fig_oid, ep_crop["seen_image_ids"])
                self.assertNotIn(fig_oid, ep_crop["image_last_seen"])

                # 第 2 轮整图框选 fig2（无 region_crops）-> 正常发送官方 MinerU 原图
                msgs_full: list[list[dict[str, Any]]] = []
                res_full = run_paper_agent(
                    paper_id="demo-paper",
                    thread_id=tid2,
                    question="现在看整张图2",
                    toolchain=PaperToolchain(doc, index, index.parents),
                    planner=lambda _p: {
                        "route": "paper_qa",
                        "complexity": "simple",
                        "resolved_question": "整张图2",
                        "sub_queries": [{"query": "TEMPR RECALL"}],
                        "need_visual_ids": [],
                    },
                    reflector=lambda _p: {"sufficient": True},
                    answerer=lambda msgs: (msgs_full.append(msgs), "整图说明 [E1]。")[1],
                    store=store,
                    origin_anchor=_make_fig_anchor(fig_oid),
                )
                self.assertEqual(len(res_full["sent_images"]), 1)
                self.assertEqual(res_full["sent_images"][0]["object_id"], fig_oid)
                self.assertEqual(_count_image_urls(msgs_full[0]), 1)

    def test_scenario7_budget_clamping_for_region_crops_and_user_images(self) -> None:
        """场景 7：纯 region_crops 在 complex 下 max_steps<=2, max_tool_calls<=4；带 user_images 维持 <=1 / <=2。"""
        with TempDir(prefix="a42-s7-") as tmp_dir:
            root = Path(tmp_dir)
            doc, index, fig_oid, _ = _create_sample_paper(root / "paper")
            focus_path = _write_solid_png(root / "crops" / "focus.png", 400, 300)
            user_img_path = _write_solid_png(root / "uploads" / "u1.png", 400, 300)

            def complex_planner(_payload: dict[str, Any]) -> dict[str, Any]:
                return {
                    "route": "paper_qa",
                    "complexity": "complex",
                    "resolved_question": "复杂对比分析",
                    "sub_queries": [{"query": "TEMPR RECALL"}],
                }

            # 纯 region_crops：即便原始预算 5/10 且 complex_steps=6/complex_tool_calls=12，仍强制收紧到 2/4
            tc_crop = PaperToolchain(
                doc,
                index,
                index.parents,
                budget=RunBudget(
                    max_steps=5,
                    max_tool_calls=10,
                    complex_steps=6,
                    complex_tool_calls=12,
                ),
            )
            out_crop = plan_and_route_node(
                {
                    "paper_id": "demo-paper",
                    "question": "分析这个框图",
                    "origin_anchor": _make_fig_anchor(fig_oid),
                    "region_crops": {"focus": {"path": "crops/focus.png", "abs_path": str(focus_path)}},
                },
                AgentDependencies(
                    toolchain=tc_crop,
                    planner=complex_planner,
                    reflector=lambda _p: {"sufficient": True},
                    answerer=lambda _m: "",
                ),
            )
            self.assertEqual(out_crop["budget"]["max_steps"], 2)
            self.assertEqual(out_crop["budget"]["max_tool_calls"], 4)
            self.assertEqual(tc_crop.budget.max_steps, 2)
            self.assertEqual(tc_crop.budget.max_tool_calls, 4)

            # 带 user_images（含同时带 region_crops）：维持 max_steps<=1, max_tool_calls<=2
            tc_img = PaperToolchain(
                doc,
                index,
                index.parents,
                budget=RunBudget(
                    max_steps=5,
                    max_tool_calls=10,
                    complex_steps=6,
                    complex_tool_calls=12,
                ),
            )
            out_img = plan_and_route_node(
                {
                    "paper_id": "demo-paper",
                    "question": "对比截图和图2",
                    "origin_anchor": _make_fig_anchor(fig_oid),
                    "user_images": [{"path": "uploads/u1.png", "abs_path": str(user_img_path)}],
                    "region_crops": {"focus": {"path": "crops/focus.png", "abs_path": str(focus_path)}},
                },
                AgentDependencies(
                    toolchain=tc_img,
                    planner=complex_planner,
                    reflector=lambda _p: {"sufficient": True},
                    answerer=lambda _m: "",
                ),
            )
            self.assertEqual(out_img["budget"]["max_steps"], 1)
            self.assertEqual(out_img["budget"]["max_tool_calls"], 2)
            self.assertEqual(tc_img.budget.max_steps, 1)
            self.assertEqual(tc_img.budget.max_tool_calls, 2)


if __name__ == "__main__":
    unittest.main()

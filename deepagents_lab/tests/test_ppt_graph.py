"""Step 4 单元测试：验证 LangGraph PPT 自迭代子图（素材提取 → 规划 → 出片质检 → 局部返工 → 保守归因与候选提炼）。"""

import json
from pathlib import Path
from typing import Any
import unittest

from PIL import Image
from pptx import Presentation

from deepagents_lab.agent import AgentStore
from deepagents_lab.agent.ppt.graph import extract_paper_materials_for_ppt, run_ppt_agent
from deepagents_lab.mineru import MinerUDocument
from tests._tmp import TempDir


def _build_sample_mineru_dir(root: Path) -> MinerUDocument:
    """构造最小但真实的 MinerU v2 目录（含标题、正文与高清图表裁图）。"""
    img_dir = root / "images"
    img_dir.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", (800, 450), color=(37, 99, 235)).save(img_dir / "fig1.png")

    content_list_v2 = [
        [
            {
                "type": "title",
                "bbox": [100, 80, 900, 140],
                "content": {"level": 1, "title_content": [{"type": "text", "content": "分布式新能源并网性能评估研究"}]},
            },
            {
                "type": "paragraph",
                "bbox": [100, 160, 900, 260],
                "content": {
                    "paragraph_content": [
                        {"type": "text", "content": "本文提出一种分布式并行框架，将多场站并网指标评估吞吐量提升 3.2 倍。"}
                    ]
                },
            },
            {
                "type": "image",
                "bbox": [120, 300, 880, 720],
                "content": {
                    "image_source": {"path": "images/fig1.png"},
                    "image_caption": [{"type": "text", "content": "图 1：分布式评估流水线架构"}],
                },
            },
        ]
    ]
    (root / "sample_content_list_v2.json").write_text(
        json.dumps(content_list_v2, ensure_ascii=False), encoding="utf-8"
    )
    return MinerUDocument(root)


class PptGraphTests(unittest.TestCase):
    """覆盖 LangGraph PPT 子图的自动返工闭环、v3.2 保守归因、候选规则提炼与异常收口。"""

    def test_ppt_graph_self_refines_then_persists_and_attributes(self) -> None:
        """首轮规划触发要点溢出与假图片 ID -> 自动路由 refine_slides 修复 -> 质检通过并完成 v3.2 保守归因。"""
        with TempDir(prefix="ppt-graph-ok-") as tmp_dir:
            tmp = Path(tmp_dir)
            doc = _build_sample_mineru_dir(tmp / "paper")
            materials, visual_map = extract_paper_materials_for_ppt(doc)
            self.assertEqual(materials["paper_title"], "分布式新能源并网性能评估研究")
            self.assertEqual(len(visual_map), 1)
            real_obj_id = next(iter(visual_map.keys()))

            with AgentStore(tmp / "agent.sqlite3") as store:
                r_lay = store.create_ppt_rule(category="layout", scene_tags=["general"], instruction="标题简洁", status="active")
                r_sty = store.create_ppt_rule(category="style", scene_tags=["group_meeting"], instruction="深蓝学术风", status="active")

                stages: list[str] = []

                def fake_planner(payload: dict[str, Any]) -> dict[str, Any]:
                    self.assertIn("深蓝学术风", payload["system_prompt"])
                    # 故意返回 5 条要点 + 编造的 image_object_id，触发阻塞项返工
                    return {
                        "title": "分布式新能源并网性能评估",
                        "theme": "academic_navy",
                        "audience": "学术组会",
                        "slides": [
                            {"layout": "cover", "title": "分布式新能源并网性能评估", "subtitle": "组会汇报"},
                            {
                                "layout": "text_image",
                                "title": "核心架构",
                                "bullets": ["要点1", "要点2", "要点3", "要点4", "要点5"],
                                "image_object_id": "hallucinated_id",
                                "speaker_notes": "首轮备注",
                            },
                        ],
                    }

                def fake_refiner(payload: dict[str, Any]) -> dict[str, Any]:
                    codes = {item["code"] for item in payload["check_report"]["blocking_issues"]}
                    self.assertIn("too_many_bullets", codes)
                    self.assertIn("missing_image", codes)
                    # 按诊断修复为 3 条要点 + 绑定 MinerU 真实 object_id
                    return {
                        "title": "分布式新能源并网性能评估",
                        "theme": "academic_navy",
                        "audience": "学术组会",
                        "slides": [
                            {"layout": "cover", "title": "分布式新能源并网性能评估", "subtitle": "组会汇报"},
                            {
                                "layout": "text_image",
                                "title": "分布式评估架构",
                                "bullets": ["分片并行计算降低瓶颈", "内置国标指标实时校验", "实测吞吐提升 3.2 倍"],
                                "image_object_id": real_obj_id,
                                "speaker_notes": "右侧图 1 展示完整分布式评估流水线。",
                            },
                        ],
                    }

                result = run_ppt_agent(
                    paper_id="paper-1",
                    document=doc,
                    store=store,
                    planner=fake_planner,
                    refiner=fake_refiner,
                    output_dir=tmp / "ppt_out",
                    scenes=["group_meeting"],
                    max_refines=2,
                    on_status=lambda stage, _msg: stages.append(stage),
                )

                self.assertEqual(result["refine_count"], 1)
                self.assertTrue(result["check_report"]["passed"])
                self.assertTrue(Path(result["pptx_path"]).is_file())
                self.assertTrue(Path(result["script_path"]).is_file())
                self.assertEqual(len(Presentation(result["pptx_path"]).slides), 2)
                self.assertIn("refine_slides", stages)

                # 验证 v3.2 保守静态归因：layout 零缺陷 +1，style 永不加静态分
                self.assertEqual(store.get_ppt_rule(r_lay["rule_id"])["static_clean_count"], 1)
                self.assertEqual(store.get_ppt_rule(r_sty["rule_id"])["static_clean_count"], 0)
                self.assertEqual(store.get_ppt_run(result["run_id"])["status"], "completed")

    def test_ppt_graph_proposes_candidate_rules_on_remaining_issues(self) -> None:
        """返工次数耗尽仍存在缺陷时：不记 harmful，而是自动提炼半自动 candidate 规则等待人工审核。"""
        with TempDir(prefix="ppt-graph-cand-") as tmp_dir:
            tmp = Path(tmp_dir)
            doc = _build_sample_mineru_dir(tmp / "paper")
            with AgentStore(tmp / "agent.sqlite3") as store:
                r_lay = store.create_ppt_rule(category="layout", scene_tags=["general"], instruction="控制要点数量", status="active")

                def bad_planner(_: dict[str, Any]) -> dict[str, Any]:
                    return {
                        "title": "缺陷测试",
                        "slides": [
                            {
                                "layout": "summary",
                                "title": "要点过多的总结页",
                                "bullets": ["1", "2", "3", "4", "5", "6"],
                                "speaker_notes": "备注",
                            }
                        ],
                    }

                result = run_ppt_agent(
                    paper_id="paper-2",
                    document=doc,
                    store=store,
                    planner=bad_planner,
                    output_dir=tmp / "ppt_out",
                    max_refines=0,
                    auto_propose_rules=True,
                )
                self.assertFalse(result["check_report"]["passed"])
                # 静态报错绝不记有害
                self.assertEqual(store.get_ppt_rule(r_lay["rule_id"])["user_harmful_count"], 0)
                # 自动提炼出 candidate 候选规则，但不自动生效
                self.assertGreaterEqual(len(result["rule_proposals"]["created"]), 1)
                self.assertEqual(len(store.list_ppt_rules(status="candidate")), 1)
                self.assertEqual(len(store.list_ppt_rules(status="active")), 1)

    def test_ppt_graph_marks_run_failed_on_planner_error(self) -> None:
        """规划器抛出异常时，ppt_runs 记录必须可靠收口为 failed 并保留错误信息。"""
        with TempDir(prefix="ppt-graph-fail-") as tmp_dir:
            tmp = Path(tmp_dir)
            doc = _build_sample_mineru_dir(tmp / "paper")
            with AgentStore(tmp / "agent.sqlite3") as store:
                def broken_planner(_: dict[str, Any]) -> dict[str, Any]:
                    raise RuntimeError("模拟模型超时")

                with self.assertRaises(RuntimeError):
                    run_ppt_agent(
                        paper_id="paper-err",
                        document=doc,
                        store=store,
                        planner=broken_planner,
                        output_dir=tmp / "ppt_out",
                        run_id="ppt_fail_case",
                    )

                run = store.get_ppt_run("ppt_fail_case")
                self.assertEqual(run["status"], "failed")
                self.assertIn("模拟模型超时", run["error"])


if __name__ == "__main__":
    unittest.main()

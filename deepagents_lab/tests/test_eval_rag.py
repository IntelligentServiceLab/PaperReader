"""eval_rag 离线单元测试：验证 Hit@K、MRR、Object Hit@K、负样本及端到端假模型评测。"""

import json
import unittest
from pathlib import Path

from tests._tmp import TempDir

from deepagents_lab.eval_rag import (
    evaluate_single_question,
    run_evaluation,
    run_suite_evaluation,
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


if __name__ == "__main__":
    unittest.main()

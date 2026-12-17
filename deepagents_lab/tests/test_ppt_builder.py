"""v3 单元测试（PPT 构建与去打分静态质检）：5 种受控版式、二元门禁、维度映射与建议项。"""

from pathlib import Path
import unittest

from PIL import Image
from pptx import Presentation

from deepagents_lab.agent.ppt.builder import (
    DeckSpec,
    SlideSpec,
    build_pptx_and_script,
    inspect_deck_static,
    inspect_pptx_template,
)
from tests._tmp import TempDir


class PptBuilderTests(unittest.TestCase):
    """覆盖 5 种版式真实出片、原图等比缩放、讲稿导出与无标量打分的二元静态质检。"""

    def test_build_five_layouts_and_pass_binary_static_check(self) -> None:
        """合规 5 页 PPT 通过二元门禁，clean_dimensions 含 layout/content/visual 且绝不含 style、无 score。"""
        with TempDir(prefix="ppt-builder-") as tmp_dir:
            tmp = Path(tmp_dir)
            img_path = tmp / "fig1.png"
            Image.new("RGB", (800, 400), color=(37, 99, 235)).save(img_path)

            deck = DeckSpec(
                title="新能源场站并网性能评估",
                theme="academic_navy",
                audience="学术组会",
                slides=[
                    SlideSpec(
                        layout="cover",
                        title="新能源场站并网性能评估",
                        subtitle="基于分布式框架的实证研究（2022）",
                        speaker_notes="大家好，今天汇报这篇关于新能源并网性能评估的论文。",
                    ),
                    SlideSpec(
                        layout="agenda",
                        title="汇报提纲",
                        bullets=["研究背景与痛点", "分布式评估框架", "实验对比与结论"],
                        speaker_notes="本次汇报分为三个部分。",
                    ),
                    SlideSpec(
                        layout="text_image",
                        title="分布式评估架构",
                        bullets=[
                            "将场站数据分片并行计算，降低单节点瓶颈",
                            "实时接入国标并网指标校验规则",
                            "实测吞吐量较传统集中式提升 3.2 倍",
                        ],
                        image_object_id="obj-fig-1",
                        image_path=str(img_path),
                        image_caption="图 1：分布式并网评估系统架构",
                        speaker_notes="右侧图 1 展示了分布式采集与并行评估的整体流水线。",
                    ),
                    SlideSpec(
                        layout="two_column",
                        title="集中式与分布式方案对比",
                        left_title="传统集中式",
                        left_bullets=["单点 IO 易拥塞", "跨场站扩展成本高"],
                        right_title="本文分布式",
                        right_bullets=["边缘节点就近预处理", "支持横向弹性扩容"],
                        speaker_notes="对比可见本文方案在扩展性上优势显著。",
                    ),
                    SlideSpec(
                        layout="summary",
                        title="核心结论与启发",
                        takeaway="分布式框架在保证国标精度的同时显著降低了评估时延。",
                        bullets=["架构解耦便于接入新国标条款", "适合作为多场站统一评估底座"],
                        speaker_notes="最后总结两点对我们课题组的启发。",
                    ),
                ],
            )

            report = inspect_deck_static(deck)
            self.assertTrue(report["passed"], msg=report)
            self.assertNotIn("score", report)
            self.assertEqual(report["blocking_issues"], [])
            self.assertEqual(report["advisory_issues"], [])
            self.assertEqual(set(report["clean_dimensions"]), {"layout", "content", "visual"})
            self.assertNotIn("style", report["clean_dimensions"])

            pptx_file = tmp / "out" / "demo.pptx"
            script_file = tmp / "out" / "demo_script.md"
            result = build_pptx_and_script(deck, pptx_path=pptx_file, script_path=script_file)

            self.assertTrue(pptx_file.is_file())
            self.assertTrue(script_file.is_file())
            self.assertEqual(result["slide_count"], 5)

            reopened = Presentation(str(pptx_file))
            self.assertEqual(len(reopened.slides), 5)
            self.assertIn("分布式采集", reopened.slides[2].notes_slide.notes_text_frame.text)
            self.assertIn("第 3 页：分布式评估架构", script_file.read_text(encoding="utf-8"))

    def test_static_check_catches_blocking_and_advisory_with_suggested_fix(self) -> None:
        """验证缺陷样本精确分离 blocking_issues 与 advisory_issues，并附带 dimension 与 suggested_fix。"""
        bad_deck = DeckSpec(
            title="缺陷样本",
            slides=[
                SlideSpec(
                    layout="text_image",
                    title="这是一个非常非常非常非常非常非常非常长到一定会换行的标题文本示例",
                    bullets=[
                        "要点一：这是一条故意写得很长很长很长用来触发单条要点字数上限告警的详细说明文字，超过四十二字",
                        "要点二：包含大量细节参数、公式推导过程和冗余背景描述的文本段落内容，并且继续补充很多不必要的细节说明",
                        "要点三：继续堆砌文字让这一页总字数远远超过学术 PPT 建议的阅读密度上限，模拟典型的把论文整段复制进幻灯片的反面案例",
                        "要点四：第四条要点也写得非常冗长以彻底拉高整页的视觉字数密度",
                        "要点五：第五条要点，超出左文右图 4 条上限",
                    ],
                    image_path="nonexistent/fig99.png",
                )
            ],
        )
        report = inspect_deck_static(bad_deck)
        self.assertFalse(report["passed"])
        self.assertNotIn("score", report)
        codes = {item["code"] for item in report["issues"]}
        self.assertIn("title_too_long", codes)
        self.assertIn("too_many_bullets", codes)
        self.assertIn("bullet_too_long", codes)
        self.assertIn("dense_slide", codes)
        self.assertIn("missing_image", codes)
        self.assertIn("missing_speaker_notes", codes)
        self.assertTrue(all(item.get("suggested_fix") for item in report["issues"]))
        self.assertEqual(report["clean_dimensions"], [])

    def test_rich_layouts_and_custom_pptx_template_preservation(self) -> None:
        """验证新增 3 种专业版式（指标卡/对比表/流程图）与用户自定义 .pptx 母版保留渲染。"""
        with TempDir() as tmp_str:
            tmp = Path(tmp_str)
            # 1. 构造一份带示例页面的 4:3 用户模板（含母版占位符）
            tpl_path = tmp / "lab_template.pptx"
            tpl_prs = Presentation()
            sample_slide = tpl_prs.slides.add_slide(tpl_prs.slide_layouts[0])
            sample_slide.shapes.title.text = "示例旧标题（生成时应被清除）"
            tpl_prs.save(str(tpl_path))

            meta = inspect_pptx_template(tpl_path)
            self.assertIn("layout_map", meta)
            self.assertIn("theme_palette", meta)
            self.assertAlmostEqual(meta["slide_width_in"], 10.0, delta=0.2)

            deck = DeckSpec(
                title="风机故障诊断方法与实验",
                audience="学术组会",
                slides=[
                    SlideSpec(layout="cover", title="风机多模态故障诊断", subtitle="2026 组会汇报"),
                    SlideSpec(
                        layout="method_pipeline",
                        title="三阶段特征对齐框架显著提升小样本鲁棒性",
                        steps=[
                            {"step": "信号切片", "detail": "多尺度时频分解"},
                            {"step": "跨模态对齐", "detail": "对比损失对齐振动与声学"},
                            {"step": "小样本分类", "detail": "原型网络输出诊断结果"},
                        ],
                        takeaway="无需大量标注即可实现跨域故障识别",
                        speaker_notes="这一页介绍整体三阶段流程。",
                    ),
                    SlideSpec(
                        layout="metrics_cards",
                        title="小样本条件下准确率提升 6.4%",
                        metrics=[
                            {"label": "5-shot 准确率", "value": "94.6%", "delta": "+6.4% vs Baseline"},
                            {"label": "F1 分数", "value": "0.938", "delta": "最优"},
                            {"label": "推理耗时", "value": "12 ms", "delta": "满足实时性"},
                        ],
                        speaker_notes="展示三个核心量化指标。",
                    ),
                    SlideSpec(
                        layout="comparison_table",
                        title="在两个公开数据集上均超越现有基线",
                        table_headers=["方法", "Dataset A", "Dataset B"],
                        table_rows=[
                            ["CNN-Baseline", "86.2%", "83.5%"],
                            ["Transformer-MM", "90.1%", "88.4%"],
                            ["本文方法", "94.6%", "93.1%"],
                        ],
                        speaker_notes="表格对比不同模型在两个数据集上的准确率。",
                    ),
                ],
            )
            report = inspect_deck_static(deck)
            self.assertTrue(report["passed"], msg=report)

            out_pptx = tmp / "out_with_tpl.pptx"
            res = build_pptx_and_script(deck, pptx_path=out_pptx, template_path=tpl_path, template_meta=meta)
            self.assertTrue(res["used_template"])
            reopened = Presentation(str(out_pptx))
            self.assertEqual(len(reopened.slides), 4)
            # 确认旧示例页已被清空，且写入了新封面标题
            all_text = "\n".join(
                shape.text_frame.text
                for s in reopened.slides
                for shape in s.shapes
                if shape.has_text_frame
            )
            self.assertNotIn("示例旧标题", all_text)
            self.assertIn("风机多模态故障诊断", all_text)
            self.assertIn("94.6%", all_text)


if __name__ == "__main__":
    unittest.main()

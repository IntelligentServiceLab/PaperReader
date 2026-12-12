"""Step 5 单元测试：离线验证 FastAPI 全部 13 个 PPT 生成与 v3.2 进化接口及 OpenAPI 契约。"""

import json
from pathlib import Path
from typing import Any
import unittest

from fastapi import HTTPException
from fastapi.responses import FileResponse
from PIL import Image
from starlette.requests import Request

from deepagents_lab.agent import AgentStore
from deepagents_lab.web.api import (
    PptApproveRuleRequest,
    PptConsolidateRequest,
    PptFeedbackRequest,
    PptGenerateRequest,
    PptOutcomeRequest,
    PptSetTierRequest,
    create_app,
)
from tests._tmp import TempDir


class _FakeKB:
    """最小论文元数据桩，提供 MinerU 目录路径给 FastAPI 路由。"""

    def __init__(self, paper_id: str, mineru_dir: Path) -> None:
        self._papers = {
            paper_id: {
                "paper_id": paper_id,
                "mineru_dir": str(mineru_dir),
                "pdf_path": "",
            }
        }

    def get_paper(self, paper_id: str) -> dict[str, Any]:
        if paper_id not in self._papers:
            raise KeyError(paper_id)
        return self._papers[paper_id]

    def list_papers(self) -> list[dict[str, Any]]:
        return list(self._papers.values())


def _prepare_mineru_dir(root: Path) -> Path:
    img_dir = root / "images"
    img_dir.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", (640, 360), color=(23, 55, 94)).save(img_dir / "fig1.png")
    content_v2 = [
        [
            {
                "type": "title",
                "bbox": [100, 80, 900, 140],
                "content": {"level": 1, "title_content": [{"type": "text", "content": "测试科研论文"}]},
            },
            {
                "type": "paragraph",
                "bbox": [100, 160, 900, 260],
                "content": {"paragraph_content": [{"type": "text", "content": "核心方法与实验验证摘要。"}]},
            },
            {
                "type": "image",
                "bbox": [120, 300, 880, 720],
                "content": {
                    "image_source": {"path": "images/fig1.png"},
                    "image_caption": [{"type": "text", "content": "图 1：系统框架"}],
                },
            },
        ]
    ]
    (root / "sample_content_list_v2.json").write_text(
        json.dumps(content_v2, ensure_ascii=False), encoding="utf-8"
    )
    return root


def _make_request() -> Request:
    return Request({"type": "http", "method": "POST", "path": "/", "headers": []})


def _endpoint(app: Any, path: str, method: str) -> Any:
    for route in app.routes:
        if getattr(route, "path", None) == path and method.upper() in getattr(route, "methods", set()):
            return route.endpoint
    raise AssertionError(f"未找到路由：{method} {path}")


class PptWebApiTests(unittest.TestCase):
    """覆盖 FastAPI 13 个 PPT 端点的 OpenAPI 注册、端到端调用、下载、归因校验与保活回滚。"""

    def test_full_ppt_rest_lifecycle(self) -> None:
        """端到端跑通生成 -> 下载 -> 反馈提炼 -> 采纳/调级 -> 归因校验 -> 睡眠预览 -> 版本回滚。"""
        with TempDir(prefix="ppt-web-api-") as tmp_dir:
            tmp = Path(tmp_dir)
            mineru_dir = _prepare_mineru_dir(tmp / "mineru")
            kb = _FakeKB("paper-demo", mineru_dir)

            def fake_planner(payload: dict[str, Any]) -> dict[str, Any]:
                visuals = payload["paper_materials"].get("visuals") or []
                obj_id = visuals[0]["object_id"] if visuals else ""
                return {
                    "title": "测试科研论文汇报",
                    "theme": "academic_navy",
                    "audience": "学术组会",
                    "slides": [
                        {"layout": "cover", "title": "测试科研论文汇报", "subtitle": "组会分享"},
                        {
                            "layout": "text_image",
                            "title": "核心系统框架",
                            "bullets": ["模块解耦清晰", "支持多场景路由"],
                            "image_object_id": obj_id,
                            "speaker_notes": "这是第 2 页的逐页演讲备注。",
                        },
                    ],
                }

            with AgentStore(tmp / "agent.sqlite3") as store:
                r_active = store.create_ppt_rule(
                    category="layout", scene_tags=["general"], instruction="标题简洁明了", status="active"
                )
                r_other = store.create_ppt_rule(
                    category="content", scene_tags=["thesis_defense"], instruction="答辩页列导师", status="active"
                )
                app = create_app(
                    kb=kb,  # type: ignore[arg-type]
                    store=store,
                    planner=lambda _: {},
                    reflector=lambda _: {},
                    answerer=lambda _: "",
                    use_vector=False,
                    require_user_byok=False,
                    ppt_planner=fake_planner,
                    ppt_consolidator=lambda _: {"retire_rule_ids": [], "merge_groups": [], "change_summary": "无需整理"},
                    ppt_output_dir=tmp / "ppt_out",
                )

                # 0. 验证全部 13 个 PPT 路径均已注册到 OpenAPI
                paths = app.openapi()["paths"]
                expected_paths = [
                    "/api/papers/{paper_id}/ppt/generate",
                    "/api/papers/{paper_id}/ppt/runs",
                    "/api/ppt/runs/{run_id}/download",
                    "/api/ppt/runs/{run_id}/feedback",
                    "/api/ppt/runs/{run_id}/outcome",
                    "/api/ppt/rules",
                    "/api/ppt/rules/{rule_id}/approve",
                    "/api/ppt/rules/{rule_id}/reject",
                    "/api/ppt/rules/{rule_id}/deprecate",
                    "/api/ppt/rules/{rule_id}/tier",
                    "/api/ppt/rules/consolidate",
                    "/api/ppt/versions",
                    "/api/ppt/versions/{version}/rollback",
                ]
                for p in expected_paths:
                    self.assertIn(p, paths)

                req = _make_request()

                # 1. 生成 PPT
                gen_data = _endpoint(app, "/api/papers/{paper_id}/ppt/generate", "POST")(
                    "paper-demo",
                    PptGenerateRequest(scenes=["group_meeting"], slide_count_hint=5),
                    req,
                )
                run_id = gen_data["run_id"]
                self.assertTrue(gen_data["check_report"]["passed"])
                self.assertIn(r_active["rule_id"], gen_data["injected_rule_ids"])

                # 2. 查询历史运行列表
                runs_data = _endpoint(app, "/api/papers/{paper_id}/ppt/runs", "GET")("paper-demo", limit=20)
                self.assertEqual(len(runs_data["runs"]), 1)

                # 3. 下载 .pptx 与 _script.md
                dl_pptx = _endpoint(app, "/api/ppt/runs/{run_id}/download", "GET")(run_id, kind="pptx")
                self.assertIsInstance(dl_pptx, FileResponse)
                self.assertTrue(Path(dl_pptx.path).is_file())

                dl_script = _endpoint(app, "/api/ppt/runs/{run_id}/download", "GET")(run_id, kind="script")
                self.assertIsInstance(dl_script, FileResponse)
                self.assertIn("第 2 页的逐页演讲备注", Path(dl_script.path).read_text(encoding="utf-8"))

                # 4. 提交自然语言反馈（提炼候选规则 + 负反馈归因助手）
                fb_data = _endpoint(app, "/api/ppt/runs/{run_id}/feedback", "POST")(
                    run_id,
                    PptFeedbackRequest(feedback="每页要点不超过 3 条，保持留白", is_negative=True, use_llm=False),
                    req,
                )
                created_cands = fb_data["proposals"]["created"]
                self.assertEqual(len(created_cands), 1)
                cand_id = created_cands[0]["rule_id"]

                # 5. 显式归因校验：未注入规则应抛 400，已注入规则返回 ok=True
                outcome_fn = _endpoint(app, "/api/ppt/runs/{run_id}/outcome", "POST")
                with self.assertRaises(HTTPException) as ctx:
                    outcome_fn(run_id, PptOutcomeRequest(helpful=False, target_rule_ids=[r_other["rule_id"]]))
                self.assertEqual(ctx.exception.status_code, 400)

                ok_out = outcome_fn(run_id, PptOutcomeRequest(helpful=True, target_rule_ids=[r_active["rule_id"]]))
                self.assertTrue(ok_out["ok"])

                # 6. 采纳候选规则（升为 pinned）、调级、查看规则列表与睡眠预览
                app_data = _endpoint(app, "/api/ppt/rules/{rule_id}/approve", "POST")(
                    cand_id,
                    PptApproveRuleRequest(tier="pinned", note="人工采纳"),
                )
                self.assertEqual(app_data["rule"]["tier"], "pinned")

                tier_data = _endpoint(app, "/api/ppt/rules/{rule_id}/tier", "POST")(
                    cand_id,
                    PptSetTierRequest(tier="contextual", note="测试降级"),
                )
                self.assertEqual(tier_data["rule"]["tier"], "contextual")

                rules_data = _endpoint(app, "/api/ppt/rules", "GET")(status=None, category=None)
                self.assertIn("diagnosis", rules_data)

                cons_data = _endpoint(app, "/api/ppt/rules/consolidate", "POST")(
                    PptConsolidateRequest(apply=False, min_active_rules=4),
                    req,
                )
                self.assertTrue(cons_data["ok"])
                self.assertFalse(cons_data["applied"])

                # 7. 查看版本列表并回滚到 v2（采纳 cand_id 之前）
                vers_data = _endpoint(app, "/api/ppt/versions", "GET")(limit=20)
                self.assertGreaterEqual(len(vers_data["versions"]), 3)

                rb_data = _endpoint(app, "/api/ppt/versions/{version}/rollback", "POST")(2)
                self.assertTrue(rb_data["ok"])
                self.assertEqual(store.get_ppt_rule(cand_id)["status"], "deprecated")
                # 持续活跃的 r_active 保留刚才记录的 user_helpful_count=1
                self.assertEqual(store.get_ppt_rule(r_active["rule_id"])["user_helpful_count"], 1)

                # 8. 自定义 .pptx 模板上传、列表与删除
                import asyncio
                from io import BytesIO
                from fastapi import UploadFile
                from pptx import Presentation

                tpl_buf = BytesIO()
                Presentation().save(tpl_buf)
                tpl_buf.seek(0)
                upload_fn = _endpoint(app, "/api/ppt/templates", "POST")
                up_res = asyncio.run(
                    upload_fn(file=UploadFile(filename="group_tpl.pptx", file=tpl_buf), name="课题组模板")
                )
                self.assertTrue(up_res["ok"])
                tpl_id = up_res["template"]["template_id"]

                list_tpl = _endpoint(app, "/api/ppt/templates", "GET")()
                self.assertEqual(len(list_tpl["templates"]), 1)
                self.assertEqual(list_tpl["templates"][0]["name"], "课题组模板")

                del_tpl = _endpoint(app, "/api/ppt/templates/{template_id}", "DELETE")(tpl_id)
                self.assertTrue(del_tpl["ok"])
                self.assertEqual(_endpoint(app, "/api/ppt/templates", "GET")()["templates"], [])


if __name__ == "__main__":
    unittest.main()

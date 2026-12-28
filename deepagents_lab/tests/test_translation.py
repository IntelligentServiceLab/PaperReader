"""离线验证论文全文翻译模块（SQLite WAL 缓存、占位符保护、术语表、去重调度、脏缓存失效与单块重试）。"""

from __future__ import annotations

import json
from pathlib import Path
import re
import sqlite3
from types import SimpleNamespace
import unittest

from deepagents_lab.agent.store import AgentStore
from deepagents_lab.mineru import MinerUDocument
from deepagents_lab.translation import (
    TranslationCoordinator,
    TranslationStore,
    _extract_table_readable_text,
    _is_abnormal_latex_formula,
    _is_passthrough_metadata,
    _is_untranslated_zh,
    ensure_glossary,
    make_compat_translation_llm,
    protect_placeholders,
    restore_placeholders,
    retry_single_block,
    translate_single_page,
)
from deepagents_lab.web.api import TranslateLangRequest, create_app
from deepagents_lab.zilliz_store import PaperKnowledgeBase
from tests._tmp import TempDir


def _create_translation_sample_paper(root: Path) -> MinerUDocument:
    """构造包含标题、正文（含行内公式与引用）、独立公式、参考文献、插图与表格的两页测试论文。"""
    images_dir = root / "images"
    images_dir.mkdir(parents=True, exist_ok=True)
    (images_dir / "fig1.jpg").write_bytes(b"\xff\xd8\xff\xd9")
    (images_dir / "eq1.jpg").write_bytes(b"\xff\xd8\xff\xd9")
    (images_dir / "tab1.jpg").write_bytes(b"\xff\xd8\xff\xd9")

    pages = [
        [
            {
                "type": "title",
                "bbox": [100, 40, 700, 90],
                "content": {"level": 1, "title_content": [{"type": "text", "content": "1 Introduction"}]},
            },
            {
                "type": "paragraph",
                "bbox": [100, 110, 900, 260],
                "content": {
                    "paragraph_content": [
                        {
                            "type": "text",
                            "content": "We propose a Dual-Stream Fusion Network with loss $L = \\alpha L_{cls}$ as shown in [12, 13].",
                        }
                    ]
                },
            },
            {
                "type": "equation_interline",
                "bbox": [200, 300, 800, 380],
                "content": {
                    "math_content": r"$$E = mc^2$$",
                    "image_source": {"path": "images/eq1.jpg"},
                },
            },
            {
                "type": "image",
                "bbox": [120, 420, 880, 620],
                "content": {
                    "image_source": {"path": "images/fig1.jpg"},
                    "image_caption": [{"type": "text", "content": "Fig. 1 Architecture overview."}],
                    "image_footnote": [],
                },
            },
        ],
        [
            {
                "type": "table",
                "bbox": [120, 100, 880, 320],
                "content": {
                    "image_source": {"path": "images/tab1.jpg"},
                    "table_caption": [{"type": "text", "content": "Table 1 Main results."}],
                    "table_footnote": [],
                    "html": "<table><tr><th>Method</th><th>Acc</th></tr><tr><td>Ours</td><td>92.4%</td></tr></table>",
                },
            },
            {
                "type": "list",
                "bbox": [100, 400, 900, 520],
                "content": {
                    "list_type": "reference_list",
                    "list_items": [
                        {"item_type": "text", "item_content": [{"type": "text", "content": "[12] Vaswani et al., 2017."}]}
                    ],
                },
            },
        ],
    ]
    (root / "sample_content_list_v2.json").write_text(
        json.dumps(pages, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    return MinerUDocument(root)


class TranslationTests(unittest.TestCase):
    """覆盖全文翻译核心模块与 Web 接口的离线单元测试。"""

    def test_placeholder_protection_and_lossless_restoration(self) -> None:
        """验证 $$...$$、$...$、\\(...\\)、\\[...\\] 与文献引用 [12, 13] 占位符无损还原。"""
        src = r"Given $$a^2+b^2=c^2$$ and $x_i$ plus \(y_j\) and \[z_k\], see [12, 13] and [5]."
        protected, mapping = protect_placeholders(src)
        self.assertNotIn("$$a^2+b^2=c^2$$", protected)
        self.assertNotIn("$x_i$", protected)
        self.assertNotIn("[12, 13]", protected)
        self.assertIn("<<MATH_0>>", protected)
        self.assertIn("<<CITE_0>>", protected)

        translated = protected.replace("Given", "给定").replace("and", "和").replace("see", "参见")
        restored = restore_placeholders(translated, mapping)
        self.assertIn("$$a^2+b^2=c^2$$", restored)
        self.assertIn("$x_i$", restored)
        self.assertIn(r"\(y_j\)", restored)
        self.assertIn(r"\[z_k\]", restored)
        self.assertIn("[12, 13]", restored)
        self.assertIn("[5]", restored)

    def test_skip_equation_ref_glossary_dedup_sha256_and_retry(self) -> None:
        """验证跳过 equation/ref_text、术语表持久化、重复页不重调 LLM、SHA-256 脏缓存重建与单块重试。"""
        with TempDir(prefix="translation-mvp-") as tmp:
            paper_dir = Path(tmp) / "paper"
            doc = _create_translation_sample_paper(paper_dir)
            db_path = paper_dir / "translation" / "cache.sqlite3"
            llm_calls: list[str] = []

            def fake_llm(messages: list[dict[str, str]]) -> tuple[str, dict[str, int]]:
                sys_msg = messages[0]["content"]
                user_msg = messages[-1]["content"]
                if "提取" in sys_msg and "blocks" not in user_msg:
                    llm_calls.append("glossary")
                    return (
                        json.dumps({"Dual-Stream Fusion Network": "双流融合网络"}, ensure_ascii=False),
                        {"prompt_tokens": 100, "completion_tokens": 30, "total_tokens": 130, "cached_tokens": 0},
                    )
                payload = json.loads(user_msg)
                if "blocks" in payload:
                    llm_calls.append(f"batch:{len(payload['blocks'])}")
                    out = {}
                    for item in payload["blocks"]:
                        tokens = " ".join(re.findall(r"<<(?:MATH|CITE)_\d+>>", item["text"]))
                        out[item["id"]] = f"译文：中文学术内容翻译结果 {tokens}".strip()
                    return (
                        json.dumps(out, ensure_ascii=False),
                        {"prompt_tokens": 200, "completion_tokens": 80, "total_tokens": 280, "cached_tokens": 50},
                    )
                llm_calls.append(f"retry:{payload['id']}")
                tokens = " ".join(re.findall(r"<<(?:MATH|CITE)_\d+>>", payload["text"]))
                return (
                    json.dumps({"id": payload["id"], "text": f"重译：重新翻译后的中文内容 {tokens}".strip()}, ensure_ascii=False),
                    {"prompt_tokens": 50, "completion_tokens": 20, "total_tokens": 70, "cached_tokens": 0},
                )

            with TranslationStore(db_path) as store:
                store.ensure_initialized(doc, "zh-CN")
                # 1) 验证 equation 与 ref_text 初始即为 skipped
                p1_blocks = store.get_page_blocks("zh-CN", 1)
                p2_blocks = store.get_page_blocks("zh-CN", 2)
                eq_blk = next(b for b in p1_blocks if b["block_type"] == "equation")
                ref_blk = next(b for b in p2_blocks if b["block_type"] == "ref_text")
                self.assertEqual(eq_blk["status"], "skipped")
                self.assertEqual(ref_blk["status"], "skipped")

                # 2) 运行第 1 页翻译（提取术语表 + 翻译第 1 页）
                coord = TranslationCoordinator(store, doc, "zh-CN")
                try:
                    events_1 = list(coord.run_pages_events([1], fake_llm, priority=0, model_name="fake"))
                    self.assertTrue(any(e["type"] == "glossary" for e in events_1))
                    self.assertTrue(any(e["type"] == "page_done" and e["pdf_page"] == 1 for e in events_1))
                    meta = store.get_meta("zh-CN")
                    assert meta is not None
                    self.assertEqual(meta["glossary"], {"Dual-Stream Fusion Network": "双流融合网络"})

                    # 验证公式与引用占位符已无损还原，且 equation 未被送入 LLM
                    p1_after = store.get_page_blocks("zh-CN", 1)
                    para = next(b for b in p1_after if b["block_type"] == "text")
                    self.assertIn("$L = \\alpha L_{cls}$", para["translated_text"])
                    self.assertIn("[12, 13]", para["translated_text"])

                    # 3) 重复请求第 1 页：不再调用 glossary，也不再调用 batch LLM
                    calls_before = len(llm_calls)
                    events_dup = list(coord.run_pages_events([1], fake_llm, priority=0))
                    self.assertEqual(len(llm_calls), calls_before)
                    self.assertEqual(events_dup[-1]["type"], "done")

                    # 4) 单块重试
                    retried, _ = retry_single_block(
                        store, para["block_id"], "zh-CN", fake_llm, glossary=meta["glossary"]
                    )
                    self.assertTrue(retried["translated_text"].startswith("重译："))
                    self.assertIn("$L = \\alpha L_{cls}$", retried["translated_text"])
                finally:
                    coord.close()

                # 5) 修改 *_content_list_v2.json 触发 SHA-256 变化 -> 自动清旧重建
                cl_file = paper_dir / "sample_content_list_v2.json"
                raw_pages = json.loads(cl_file.read_text(encoding="utf-8"))
                raw_pages[0][0]["content"]["title_content"][0]["content"] = "1 Updated Intro"
                cl_file.write_text(json.dumps(raw_pages, ensure_ascii=False), encoding="utf-8")
                doc_updated = MinerUDocument(paper_dir)
                meta_rebuilt = store.ensure_initialized(doc_updated, "zh-CN")
                self.assertEqual(meta_rebuilt["glossary"], {})
                self.assertEqual(store.get_page_status("zh-CN", 1), "idle")

    def test_web_api_translation_routes_smoke(self) -> None:
        """离线验证 web/api.py 注册的翻译查询、取消与单块重试端点逻辑。"""
        with TempDir(prefix="translation-api-") as tmp:
            root = Path(tmp)
            paper_dir = root / "paper"
            _create_translation_sample_paper(paper_dir)
            kb = PaperKnowledgeBase(zilliz_uri=":memory:", meta_db_path=root / "kb.sqlite3")
            kb.ingest_paper("demo_trans", paper_dir)
            store = AgentStore(root / "agent.sqlite3")

            def fake_trans_llm(messages: list[dict[str, str]]) -> tuple[str, dict[str, int]]:
                payload = json.loads(messages[-1]["content"])
                return (
                    json.dumps({"id": payload["id"], "text": f"已重译：{payload['text']}"}, ensure_ascii=False),
                    {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15, "cached_tokens": 0},
                )

            app = create_app(
                kb=kb,
                store=store,
                planner=lambda p: {"route": "chitchat", "resolved_question": p["question"]},
                reflector=lambda _p: {"sufficient": True},
                answerer=lambda _m: "ok",
                require_user_byok=False,
                translation_llm=fake_trans_llm,
            )
            routes = {r.path: r.endpoint for r in app.routes if hasattr(r, "path")}

            snap = routes["/api/papers/{paper_id}/translation"]("demo_trans", lang="zh-CN")
            self.assertEqual(snap["paper_id"], "demo_trans")
            self.assertEqual(snap["total_pages"], 2)
            self.assertEqual(snap["status"], "idle")

            cancel_res = routes["/api/papers/{paper_id}/translation/cancel"](
                "demo_trans", TranslateLangRequest(lang="zh-CN")
            )
            self.assertEqual(cancel_res, {"ok": True, "cancelled": True})

            first_blk_id = snap["pages"][0]["blocks"][0]["block_id"]
            retry_res = routes["/api/papers/{paper_id}/translation/blocks/{block_id}/retry"](
                "demo_trans",
                first_blk_id,
                TranslateLangRequest(lang="zh-CN"),
                SimpleNamespace(headers={}),
            )
            self.assertTrue(retry_res["ok"])
            self.assertTrue(retry_res["block"]["translated_text"].startswith("已重译："))

            for coord in app._state_coords if hasattr(app, "_state_coords") else []:
                coord.close()
            store.close()
            kb.close()

    def test_untranslated_english_triggers_plain_fallback_and_marks_failed_when_still_untranslated(self) -> None:
        """验证批量译文返回未译英文或空串时自动触发单块纯文本兜底；兜底仍失败则标记 failed 而非 done。"""
        with TempDir(prefix="translation-fallback-") as tmp:
            paper_dir = Path(tmp) / "paper"
            doc = _create_translation_sample_paper(paper_dir)
            db_path = paper_dir / "translation" / "cache.sqlite3"
            plain_calls: list[str] = []

            def fallback_success_llm(messages: list[dict[str, str]]) -> tuple[str, dict[str, int]]:
                sys_msg = messages[0]["content"]
                user_msg = messages[-1]["content"]
                if "提取" in sys_msg and "blocks" not in user_msg:
                    return json.dumps({"Dual-Stream": "双流"}, ensure_ascii=False), {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15, "cached_tokens": 0}
                if "仅输出该段的中文译文纯文本" in sys_msg:
                    plain_calls.append(user_msg)
                    tokens = " ".join(re.findall(r"<<(?:MATH|CITE)_\d+>>", user_msg))
                    return f"兜底中文译文：双流融合网络描述 {tokens}".strip(), {"prompt_tokens": 20, "completion_tokens": 10, "total_tokens": 30, "cached_tokens": 0}
                payload = json.loads(user_msg)
                out: dict[str, str] = {}
                for item in payload["blocks"]:
                    if item["kind"] == "text":
                        # 故意原样返回英文，模拟模型漏译
                        out[item["id"]] = item["text"]
                    elif item["kind"] == "title":
                        out[item["id"]] = "1 引言"
                    # image 块故意缺失，验证缺失也会触发兜底
                return json.dumps(out, ensure_ascii=False), {"prompt_tokens": 30, "completion_tokens": 15, "total_tokens": 45, "cached_tokens": 0}

            with TranslationStore(db_path) as store:
                coord = TranslationCoordinator(store, doc, "zh-CN")
                try:
                    events = list(coord.run_pages_events([1], fallback_success_llm, priority=1))
                    self.assertTrue(any(e["type"] == "page_done" and e["pdf_page"] == 1 for e in events))
                    self.assertEqual(len(plain_calls), 2)
                    p1_blocks = store.get_page_blocks("zh-CN", 1)
                    para = next(b for b in p1_blocks if b["block_type"] == "text")
                    img = next(b for b in p1_blocks if b["block_type"] == "image")
                    self.assertEqual(para["status"], "done")
                    self.assertTrue(para["translated_text"].startswith("兜底中文译文"))
                    self.assertIn("$L = \\alpha L_{cls}$", para["translated_text"])
                    self.assertEqual(img["status"], "done")
                    self.assertTrue(img["translated_text"].startswith("兜底中文译文"))
                finally:
                    coord.close()

            # 测试兜底仍返回未译英文时，块标为 failed 且页不标为 done
            db_path_fail = paper_dir / "translation" / "cache_fail.sqlite3"

            def fallback_still_english_llm(messages: list[dict[str, str]]) -> tuple[str, dict[str, int]]:
                sys_msg = messages[0]["content"]
                user_msg = messages[-1]["content"]
                if "提取" in sys_msg and "blocks" not in user_msg:
                    return "{}", {"prompt_tokens": 5, "completion_tokens": 2, "total_tokens": 7, "cached_tokens": 0}
                if "仅输出该段的中文译文纯文本" in sys_msg:
                    return user_msg, {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15, "cached_tokens": 0}
                payload = json.loads(user_msg)
                out = {
                    item["id"]: ("1 引言" if item["kind"] == "title" else item["text"])
                    for item in payload["blocks"]
                }
                return json.dumps(out, ensure_ascii=False), {"prompt_tokens": 20, "completion_tokens": 10, "total_tokens": 30, "cached_tokens": 0}

            with TranslationStore(db_path_fail) as store_fail:
                coord_fail = TranslationCoordinator(store_fail, doc, "zh-CN")
                try:
                    events_fail = list(coord_fail.run_pages_events([1], fallback_still_english_llm, priority=1))
                    self.assertTrue(any(e["type"] == "page_error" and e["pdf_page"] == 1 for e in events_fail))
                    self.assertFalse(any(e["type"] == "page_done" and e["pdf_page"] == 1 for e in events_fail))
                    self.assertEqual(store_fail.get_page_status("zh-CN", 1), "failed")
                    p1_fail = store_fail.get_page_blocks("zh-CN", 1)
                    title_blk = next(b for b in p1_fail if b["block_type"] == "title")
                    para_blk = next(b for b in p1_fail if b["block_type"] == "text")
                    self.assertEqual(title_blk["status"], "done")
                    self.assertEqual(para_blk["status"], "failed")
                    self.assertEqual(para_blk["translated_text"], "")
                finally:
                    coord_fail.close()

    def test_repair_untranslated_blocks_resets_dirty_done_cache(self) -> None:
        """验证 repair_untranslated_blocks 能自愈旧缓存中误标 done 的纯英文长段落。"""
        with TempDir(prefix="translation-repair-") as tmp:
            paper_dir = Path(tmp) / "paper"
            doc = _create_translation_sample_paper(paper_dir)
            db_path = paper_dir / "translation" / "cache.sqlite3"
            with TranslationStore(db_path) as store:
                store.ensure_initialized(doc, "zh-CN")
                p1_blocks = store.get_page_blocks("zh-CN", 1)
                title_blk = next(b for b in p1_blocks if b["block_type"] == "title")
                para_blk = next(b for b in p1_blocks if b["block_type"] == "text")
                img_blk = next(b for b in p1_blocks if b["block_type"] == "image")

                # 模拟旧版缓存把未译英文段落误存成 done
                store.save_page_translations(
                    "zh-CN",
                    1,
                    {
                        title_blk["block_id"]: "1 引言",
                        para_blk["block_id"]: para_blk["source_text"],
                        img_blk["block_id"]: "图 1 系统架构概览。",
                    },
                )
                self.assertEqual(store.get_page_status("zh-CN", 1), "done")

                repaired = store.repair_untranslated_blocks("zh-CN")
                self.assertEqual(repaired, 1)
                self.assertEqual(store.get_page_status("zh-CN", 1), "idle")

                p1_after = store.get_page_blocks("zh-CN", 1)
                self.assertEqual(next(b for b in p1_after if b["block_id"] == title_blk["block_id"])["status"], "done")
                self.assertEqual(next(b for b in p1_after if b["block_id"] == img_blk["block_id"])["status"], "done")
                repaired_para = next(b for b in p1_after if b["block_id"] == para_blk["block_id"])
                self.assertEqual(repaired_para["status"], "pending")
                self.assertEqual(repaired_para["translated_text"], "")

    def test_make_compat_translation_llm_retries_empty_response(self) -> None:
        """验证模型首次返回空内容或空 choices 时自动重试一次并累加 Token 用量。"""
        calls = {"n": 0}

        def fake_create(**_kwargs: object) -> SimpleNamespace:
            calls["n"] += 1
            if calls["n"] == 1:
                return SimpleNamespace(
                    choices=[SimpleNamespace(message=SimpleNamespace(content=""))],
                    usage=SimpleNamespace(prompt_tokens=10, completion_tokens=0, total_tokens=10),
                )
            return SimpleNamespace(
                choices=[SimpleNamespace(message=SimpleNamespace(content='{"b1": "译文"}'))],
                usage=SimpleNamespace(prompt_tokens=12, completion_tokens=6, total_tokens=18),
            )

        fake_client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=fake_create)))
        llm_fn = make_compat_translation_llm(fake_client, "test-model")  # type: ignore[arg-type]
        text, usage = llm_fn([{"role": "user", "content": "hi"}])
        self.assertEqual(calls["n"], 2)
        self.assertEqual(text, '{"b1": "译文"}')
        self.assertEqual(usage["total_tokens"], 28)

        from deepagents_lab.llm_errors import LlmInvalidResponseError

        def always_empty(**_kwargs: object) -> SimpleNamespace:
            return SimpleNamespace(choices=[], usage=None)

        empty_client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=always_empty)))
        empty_fn = make_compat_translation_llm(empty_client, "test-model")  # type: ignore[arg-type]
        with self.assertRaises(LlmInvalidResponseError):
            empty_fn([{"role": "user", "content": "hi"}])

    def test_author_and_metadata_blocks_passthrough_and_heal_failed_cache(self) -> None:
        """验证作者名单/纯 URL/邮箱块自动豁免漏译校验、初始化跳过且能自愈旧缓存中的 failed 状态。"""
        author_line = (
            "Lixiang Xu a,b, Hongxiang Cui a, Shengbing Chen a,*, Yan Chen a, "
            "Enhong Chen c, Bin Luo d,*, Philip S. Yu e"
        )
        url_line = "journal homepage: www.elsevier.com/locate/pr"
        keywords_line = "Multi-view learning, Graph recommendation, Contrastive learning, Collaborative filtering"
        prose_line = "We propose a Dual-Stream Fusion Network for graph recommendation with contrastive learning."

        self.assertTrue(_is_passthrough_metadata(author_line))
        self.assertTrue(_is_passthrough_metadata(url_line))
        self.assertFalse(_is_passthrough_metadata(keywords_line))
        self.assertFalse(_is_passthrough_metadata(prose_line))
        self.assertFalse(_is_untranslated_zh(author_line, author_line, "zh-CN"))
        self.assertTrue(_is_untranslated_zh(prose_line, prose_line, "zh-CN"))

        with TempDir(prefix="translation-author-") as tmp:
            paper_dir = Path(tmp) / "paper"
            paper_dir.mkdir(parents=True, exist_ok=True)
            pages = [
                [
                    {
                        "type": "paragraph",
                        "bbox": [100, 100, 900, 150],
                        "content": {"paragraph_content": [{"type": "text", "content": author_line}]},
                    }
                ]
            ]
            (paper_dir / "sample_content_list_v2.json").write_text(
                json.dumps(pages, ensure_ascii=False), encoding="utf-8"
            )
            doc = MinerUDocument(paper_dir)
            db_path = paper_dir / "translation" / "cache.sqlite3"
            with TranslationStore(db_path) as store:
                store.ensure_initialized(doc, "zh-CN")
                p1 = store.get_page_blocks("zh-CN", 1)
                self.assertEqual(p1[0]["status"], "skipped")
                self.assertEqual(p1[0]["translated_text"], author_line)
                self.assertEqual(store.get_page_status("zh-CN", 1), "done")

                # 模拟旧版缓存曾将该作者块标为 failed -> ensure_initialized 应自动自愈
                store.save_page_translations("zh-CN", 1, {}, failed_ids={p1[0]["block_id"]})
                self.assertEqual(store.get_page_status("zh-CN", 1), "failed")
                store.ensure_initialized(doc, "zh-CN")
                p1_healed = store.get_page_blocks("zh-CN", 1)
                self.assertEqual(p1_healed[0]["status"], "skipped")
                self.assertEqual(p1_healed[0]["translated_text"], author_line)
                self.assertEqual(store.get_page_status("zh-CN", 1), "done")

    def test_fffd_garbled_symbol_prompt_includes_math_reference(self) -> None:
        """验证原文含 PDF 字体乱码 U+FFFD 时，翻译提示词会附带公式只读对照与还原指引。"""
        with TempDir(prefix="translation-fffd-") as tmp:
            paper_dir = Path(tmp) / "paper"
            paper_dir.mkdir(parents=True, exist_ok=True)
            source_with_fffd = (
                "The normalized adjacency matrix is computed as "
                r"$\tilde{\mathbf{A}} = \mathbf{D}^{-\frac{1}{2}} \mathbf{A} \mathbf{D}^{-\frac{1}{2}}$, "
                "where \ufffd denotes the diagonal degree matrix of \ufffd."
            )
            pages = [
                [
                    {
                        "type": "paragraph",
                        "bbox": [100, 100, 900, 200],
                        "content": {"paragraph_content": [{"type": "text", "content": source_with_fffd}]},
                    }
                ]
            ]
            (paper_dir / "sample_content_list_v2.json").write_text(
                json.dumps(pages, ensure_ascii=False), encoding="utf-8"
            )
            doc = MinerUDocument(paper_dir)
            captured_messages: list[list[dict[str, str]]] = []

            def fake_llm(messages: list[dict[str, str]]) -> tuple[str, dict[str, int]]:
                captured_messages.append(messages)
                payload = json.loads(messages[-1]["content"])
                bid = payload["blocks"][0]["id"]
                return (
                    json.dumps(
                        {bid: r"归一化邻接矩阵计算为 <<MATH_0>>，其中 $\mathbf{D}$ 表示 $\mathbf{A}$ 的对角度矩阵。"},
                        ensure_ascii=False,
                    ),
                    {"prompt_tokens": 50, "completion_tokens": 30, "total_tokens": 80, "cached_tokens": 0},
                )

            with TranslationStore(paper_dir / "translation" / "cache.sqlite3") as store:
                store.ensure_initialized(doc, "zh-CN")
                blocks, _ = translate_single_page(store, 1, "zh-CN", fake_llm)
                self.assertEqual(blocks[0]["status"], "done")
                self.assertNotIn("\ufffd", blocks[0]["translated_text"])
                self.assertIn(r"$\mathbf{D}$", blocks[0]["translated_text"])
                # 确认 system prompt 包含 U+FFFD 还原指令，user payload 附带 math_placeholders_readonly
                sys_content = captured_messages[0][0]["content"]
                user_payload = json.loads(captured_messages[0][-1]["content"])
                self.assertIn("math_placeholders_readonly", sys_content)
                self.assertIn("math_placeholders_readonly", user_payload["blocks"][0])
                self.assertIn("<<MATH_0>>", user_payload["blocks"][0]["math_placeholders_readonly"])

    def test_selective_abnormal_formula_repair_keeps_normal_math_masked(self) -> None:
        """验证仅疑似损坏公式会直接暴露给 LLM 修复，正常公式仍走 <<MATH_*>> 零风险占位保护。"""
        normal_formula = r"$\left\{ u, v \right\} \in \mathcal{E}$"
        abnormal_formula = r"$G \ = \(V, I, {\mathcal {E}})_$"
        unbalanced_formula = r"$x_{i + 1$"

        self.assertFalse(_is_abnormal_latex_formula(normal_formula))
        self.assertTrue(_is_abnormal_latex_formula(abnormal_formula))
        self.assertTrue(_is_abnormal_latex_formula(unbalanced_formula))

        src = f"Given {normal_formula} and {abnormal_formula}, we train."
        protected, mapping = protect_placeholders(src, keep_abnormal_math=True)
        self.assertIn("<<MATH_0>>", protected)
        self.assertNotIn("<<MATH_1>>", protected)
        self.assertIn(abnormal_formula, protected)
        self.assertEqual(mapping, {"<<MATH_0>>": normal_formula})

        with TempDir(prefix="translation-abn-math-") as tmp:
            paper_dir = Path(tmp) / "paper"
            paper_dir.mkdir(parents=True, exist_ok=True)
            pages = [
                [
                    {
                        "type": "paragraph",
                        "bbox": [100, 100, 900, 200],
                        "content": {"paragraph_content": [{"type": "text", "content": src}]},
                    }
                ]
            ]
            (paper_dir / "sample_content_list_v2.json").write_text(
                json.dumps(pages, ensure_ascii=False), encoding="utf-8"
            )
            doc = MinerUDocument(paper_dir)
            captured: list[list[dict[str, str]]] = []

            def fake_llm(messages: list[dict[str, str]]) -> tuple[str, dict[str, int]]:
                captured.append(messages)
                payload = json.loads(messages[-1]["content"])
                bid = payload["blocks"][0]["id"]
                return (
                    json.dumps(
                        {bid: r"给定 <<MATH_0>> 与 $G = (V, I, \mathcal{E})$，我们进行训练。"},
                        ensure_ascii=False,
                    ),
                    {"prompt_tokens": 30, "completion_tokens": 20, "total_tokens": 50, "cached_tokens": 0},
                )

            with TranslationStore(paper_dir / "translation" / "cache.sqlite3") as store:
                store.ensure_initialized(doc, "zh-CN")
                blocks, _ = translate_single_page(store, 1, "zh-CN", fake_llm)
                self.assertEqual(blocks[0]["status"], "done")
                self.assertIn(normal_formula, blocks[0]["translated_text"])
                self.assertIn(r"$G = (V, I, \mathcal{E})$", blocks[0]["translated_text"])
                self.assertIn("异常/损坏公式", captured[0][0]["content"])

    def test_algorithm_unlocked_and_code_preserved_verbatim(self) -> None:
        """验证 algorithm 块初始化为 pending 并注入专用 Prompt 参与翻译，code 块保持 skipped 不翻。"""
        with TempDir(prefix="translation-algo-") as tmp:
            paper_dir = Path(tmp) / "paper"
            paper_dir.mkdir(parents=True, exist_ok=True)
            pages = [
                [
                    {
                        "type": "algorithm",
                        "bbox": [60, 80, 940, 520],
                        "content": {
                            "algorithm_caption": [{"type": "text", "content": "Algorithm 1 Overall Procedure"}],
                            "algorithm_content": [
                                {"type": "text", "content": "1. Obtain raw grid data "},
                                {"type": "equation_inline", "content": "\\mathbf{D}"},
                                {"type": "text", "content": "\n\n2. FOR t = 1 TO T DO\nTrain weak learner\nEND FOR"},
                            ],
                            "image_source": {"path": "images/algo1.jpg"},
                        },
                    },
                    {
                        "type": "code",
                        "bbox": [60, 540, 940, 720],
                        "content": {
                            "code_caption": [{"type": "text", "content": "Listing 1 Helper"}],
                            "code_content": "def run_step(x):\n    # normalize input\n    return x / 2",
                        },
                    },
                ]
            ]
            (paper_dir / "sample_content_list_v2.json").write_text(
                json.dumps(pages, ensure_ascii=False), encoding="utf-8"
            )
            doc = MinerUDocument(paper_dir)
            self.assertEqual(doc.blocks[0]["type"], "algorithm")
            self.assertIn("Algorithm 1 Overall Procedure", doc.blocks[0]["text"])
            self.assertIn("1. Obtain raw grid data", doc.blocks[0]["text"])
            self.assertIn("$\\mathbf{D}$", doc.blocks[0]["text"])
            self.assertEqual(doc.blocks[0]["img_path"], "images/algo1.jpg")
            self.assertEqual(doc.blocks[1]["type"], "code")
            self.assertIn("Listing 1 Helper", doc.blocks[1]["text"])
            self.assertIn("def run_step(x):", doc.blocks[1]["text"])

            captured_sys_prompts: list[str] = []

            def fake_algo_llm(messages: list[dict[str, str]]) -> tuple[str, dict[str, int]]:
                captured_sys_prompts.append(messages[0]["content"])
                payload = json.loads(messages[-1]["content"])
                if "blocks" in payload:
                    item = payload["blocks"][0]
                    self.assertEqual(item["kind"], "algorithm")
                    tokens = " ".join(re.findall(r"<<(?:MATH|CITE)_\d+>>", item["text"]))
                    return (
                        json.dumps(
                            {item["id"]: f"算法 1 整体流程\n1. 获取原始电网数据 {tokens}\n2. for t = 1 to T do\n训练弱学习器\nend for"},
                            ensure_ascii=False,
                        ),
                        {"prompt_tokens": 40, "completion_tokens": 30, "total_tokens": 70, "cached_tokens": 0},
                    )
                tokens = " ".join(re.findall(r"<<(?:MATH|CITE)_\d+>>", payload["text"]))
                return (
                    json.dumps(
                        {"id": payload["id"], "text": f"重译算法 1 整体流程\n1. 获取原始电网数据 {tokens}"},
                        ensure_ascii=False,
                    ),
                    {"prompt_tokens": 30, "completion_tokens": 20, "total_tokens": 50, "cached_tokens": 0},
                )

            with TranslationStore(paper_dir / "translation" / "cache.sqlite3") as store:
                store.ensure_initialized(doc, "zh-CN")
                p1_init = store.get_page_blocks("zh-CN", 1)
                self.assertEqual([b["status"] for b in p1_init], ["pending", "skipped"])
                self.assertEqual(p1_init[0]["translated_text"], "")
                self.assertEqual(p1_init[1]["translated_text"], p1_init[1]["source_text"])
                self.assertEqual(store.get_page_status("zh-CN", 1), "idle")

                # code 块调用单块重试仍然原样跳过且零 Token 消耗
                code_retried, code_usage = retry_single_block(
                    store,
                    p1_init[1]["block_id"],
                    "zh-CN",
                    lambda _m: (_ for _ in ()).throw(AssertionError("code 块不应调用 LLM")),
                )
                self.assertEqual(code_retried["translated_text"], p1_init[1]["source_text"])
                self.assertEqual(code_usage["total_tokens"], 0)

                # algorithm 块走整页翻译并验证专用 Prompt 规则注入
                p1_after, _ = translate_single_page(store, 1, "zh-CN", fake_algo_llm)
                self.assertEqual(p1_after[0]["status"], "done")
                self.assertIn("算法 1 整体流程", p1_after[0]["translated_text"])
                self.assertIn(r"$\mathbf{D}$", p1_after[0]["translated_text"])
                self.assertIn('kind == "algorithm"', captured_sys_prompts[0])

                # algorithm 块单块重译也注入专用 Prompt 规则
                retried, usage = retry_single_block(store, p1_init[0]["block_id"], "zh-CN", fake_algo_llm)
                self.assertEqual(retried["status"], "done")
                self.assertIn("重译算法 1 整体流程", retried["translated_text"])
                self.assertGreater(usage["total_tokens"], 0)
                self.assertIn('kind == "algorithm"', captured_sys_prompts[-1])

    def test_legacy_cache_unlocks_skipped_algorithm_block_to_pending(self) -> None:
        """验证旧缓存中空 skipped 或原样 skipped 的 algorithm 块在重读时自动迁移解锁为 pending。"""
        with TempDir(prefix="translation-backfill-") as tmp:
            paper_dir = Path(tmp) / "paper"
            paper_dir.mkdir(parents=True, exist_ok=True)
            pages = [
                [
                    {
                        "type": "algorithm",
                        "bbox": [60, 80, 940, 520],
                        "content": {
                            "algorithm_caption": [],
                            "algorithm_content": [
                                {"type": "text", "content": "1. Obtain raw grid voltage and current data for training."},
                            ],
                        },
                    }
                ]
            ]
            (paper_dir / "sample_content_list_v2.json").write_text(
                json.dumps(pages, ensure_ascii=False), encoding="utf-8"
            )
            doc = MinerUDocument(paper_dir)
            db_path = paper_dir / "translation" / "cache.sqlite3"
            with TranslationStore(db_path) as store:
                store.ensure_initialized(doc, "zh-CN")
                bid = doc.block_id(0)
                # 模拟旧版缓存状态：source_text 有值或为空、status='skipped'、页 status='done'
                with store._conn:  # noqa: SLF001
                    store._conn.execute(  # noqa: SLF001
                        "UPDATE translation_blocks SET source_text = '', translated_text = '', status = 'skipped' WHERE block_id = ?",
                        (bid,),
                    )
                    store._conn.execute(  # noqa: SLF001
                        "UPDATE translation_pages SET status = 'done' WHERE pdf_page = 1"
                    )

                store.ensure_initialized(doc, "zh-CN")
                blocks = store.get_page_blocks("zh-CN", 1)
                self.assertEqual(blocks[0]["status"], "pending")
                self.assertIn("Obtain raw grid voltage and current data", blocks[0]["source_text"])
                self.assertEqual(blocks[0]["translated_text"], "")
                self.assertEqual(store.get_page_status("zh-CN", 1), "idle")

                # 若旧缓存把未译英文 algorithm 块误标为 done，repair_untranslated_blocks 也应重置为 pending
                store.save_page_translations("zh-CN", 1, {bid: blocks[0]["source_text"]})
                self.assertEqual(store.get_page_status("zh-CN", 1), "done")
                repaired = store.repair_untranslated_blocks("zh-CN")
                self.assertEqual(repaired, 1)
                self.assertEqual(store.get_page_status("zh-CN", 1), "idle")
                self.assertEqual(store.get_page_blocks("zh-CN", 1)[0]["status"], "pending")

    def test_extract_table_readable_text_preserves_cell_line_breaks(self) -> None:
        """验证表格 HTML 按单元格粒度提取，单元格内 <br>/<p>/\\n 保留为 <br> 且跨单元格以 | 分隔。"""
        table_html = (
            "<table>"
            "<thead><tr><th>Category</th><th>Methods</th></tr></thead>"
            "<tbody>"
            "<tr>"
            "<td><b>LLM</b> <span>Evolution</span></td>"
            "<td>OPRO<br>LMX<br/>LMEA</td>"
            "</tr>"
            "<tr>"
            "<td><p>Line 1</p><p>Line 2</p></td>"
            "<td>Item A\n  Item B\n</td>"
            "</tr>"
            "</tbody>"
            "</table>"
        )
        extracted = _extract_table_readable_text(table_html)
        self.assertEqual(
            extracted,
            "Category | Methods | LLM Evolution | OPRO<br>LMX<br>LMEA | Line 1<br>Line 2 | Item A<br>Item B",
        )
        self.assertNotIn("\n", extracted)

        # 极端兜底：无 td/th 包裹的纯文本不丢字
        stray_html = "<div>Alpha</div><div>Beta</div>"
        self.assertEqual(_extract_table_readable_text(stray_html), "Alpha | Beta")

    def test_table_translation_prompt_rule_injected_in_batch_fallback_and_retry(self) -> None:
        """验证包含 table 块时批量、纯文本兜底与单块重试 Prompt 均注入 <br> 与 | 保留规则。"""
        with TempDir(prefix="translation-table-prompt-") as tmp:
            paper_dir = Path(tmp) / "paper"
            paper_dir.mkdir(parents=True, exist_ok=True)
            pages = [
                [
                    {
                        "type": "table",
                        "bbox": [100, 100, 900, 350],
                        "content": {
                            "table_caption": [{"type": "text", "content": "Table 2 Baseline comparison."}],
                            "table_footnote": [],
                            "html": "<table><tr><th>Method</th><th>Variants</th></tr><tr><td>LLM</td><td>OPRO<br>LMX</td></tr></table>",
                        },
                    }
                ]
            ]
            (paper_dir / "sample_content_list_v2.json").write_text(
                json.dumps(pages, ensure_ascii=False), encoding="utf-8"
            )
            doc = MinerUDocument(paper_dir)
            sys_prompts: list[str] = []

            def fake_table_llm(messages: list[dict[str, str]]) -> tuple[str, dict[str, int]]:
                sys_msg = messages[0]["content"]
                sys_prompts.append(sys_msg)
                user_msg = messages[-1]["content"]
                if "仅输出该段的中文译文纯文本" in sys_msg:
                    return (
                        "表 2 基线对比。\n方法 | 变体 | 大语言模型 | OPRO<br>LMX",
                        {"prompt_tokens": 20, "completion_tokens": 15, "total_tokens": 35, "cached_tokens": 0},
                    )
                payload = json.loads(user_msg)
                if "blocks" in payload:
                    # 模拟批量返回漏译以触发 _translate_single_block_plain 兜底校验
                    return (
                        json.dumps({payload["blocks"][0]["id"]: payload["blocks"][0]["text"]}, ensure_ascii=False),
                        {"prompt_tokens": 20, "completion_tokens": 15, "total_tokens": 35, "cached_tokens": 0},
                    )
                return (
                    json.dumps(
                        {"id": payload["id"], "text": "表 2 重译对比。\n方法 | 变体 | 大语言模型 | OPRO<br>LMX"},
                        ensure_ascii=False,
                    ),
                    {"prompt_tokens": 20, "completion_tokens": 15, "total_tokens": 35, "cached_tokens": 0},
                )

            with TranslationStore(paper_dir / "translation" / "cache.sqlite3") as store:
                store.ensure_initialized(doc, "zh-CN")
                blocks, _ = translate_single_page(store, 1, "zh-CN", fake_table_llm)
                self.assertEqual(blocks[0]["status"], "done")
                self.assertIn("OPRO<br>LMX", blocks[0]["translated_text"])
                # 批量与兜底两个 Prompt 均应包含表格专用规则
                self.assertEqual(len(sys_prompts), 2)
                for p in sys_prompts:
                    self.assertIn('kind == "table"', p)
                    self.assertIn("<br>", p)

                retried, _ = retry_single_block(store, blocks[0]["block_id"], "zh-CN", fake_table_llm)
                self.assertEqual(retried["status"], "done")
                self.assertIn('kind == "table"', sys_prompts[-1])
                self.assertIn("<br>", sys_prompts[-1])

    def test_source_regions_extracted_from_layout_cross_column_and_cross_page(self) -> None:
        """验证从 MinerU layout.json 逐行 lines 聚类提取同页跨栏与跨页（含隐式跨页）source_regions。"""
        with TempDir(prefix="translation-regions-") as tmp:
            paper_dir = Path(tmp) / "paper"
            paper_dir.mkdir(parents=True, exist_ok=True)
            # 1000x1000 页面简化坐标：p1 块 0 为左栏底→右栏顶，p1 块 1 为左栏底→右栏底→第 2 页左栏顶（隐式跨页）
            pages = [
                [
                    {
                        "type": "paragraph",
                        "bbox": [70, 700, 490, 900],
                        "content": {"paragraph_content": [{"type": "text", "content": "Cross column paragraph."}]},
                    },
                    {
                        "type": "paragraph",
                        "bbox": [70, 920, 490, 960],
                        "content": {"paragraph_content": [{"type": "text", "content": "Cross col and cross page paragraph."}]},
                    },
                ],
                [
                    {
                        "type": "paragraph",
                        "bbox": [70, 300, 490, 420],
                        "content": {"paragraph_content": [{"type": "text", "content": "Independent page 2 paragraph."}]},
                    }
                ],
            ]
            layout = {
                "pdf_info": [
                    {
                        "page_size": [1000, 1000],
                        "page_idx": 0,
                        "para_blocks": [
                            {
                                "type": "text",
                                "bbox": [70, 700, 490, 900],
                                "lines": [
                                    {"bbox": [75, 705, 488, 725]},
                                    {"bbox": [75, 875, 488, 895]},
                                    {"bbox": [510, 120, 920, 140]},
                                    {"bbox": [510, 260, 880, 280]},
                                ],
                            },
                            {
                                "type": "text",
                                "bbox": [70, 920, 490, 960],
                                "lines": [
                                    {"bbox": [75, 922, 488, 940]},
                                    {"bbox": [75, 942, 488, 958]},
                                    {"bbox": [510, 860, 920, 880]},
                                    {"bbox": [510, 910, 920, 930]},
                                    # 隐式跨页至第 2 页左上角（无 page_idx）
                                    {"bbox": [75, 60, 488, 80]},
                                    {"bbox": [75, 85, 340, 105]},
                                ],
                            },
                        ],
                    },
                    {
                        "page_size": [1000, 1000],
                        "page_idx": 1,
                        "para_blocks": [
                            {
                                "type": "text",
                                "bbox": [70, 300, 490, 420],
                                "lines": [
                                    {"bbox": [75, 305, 488, 325]},
                                    {"bbox": [75, 395, 420, 415]},
                                ],
                            }
                        ],
                    },
                ]
            }
            (paper_dir / "sample_content_list_v2.json").write_text(
                json.dumps(pages, ensure_ascii=False), encoding="utf-8"
            )
            (paper_dir / "layout.json").write_text(
                json.dumps(layout, ensure_ascii=False), encoding="utf-8"
            )
            doc = MinerUDocument(paper_dir)
            self.assertEqual(
                doc.blocks[0]["source_regions"],
                [
                    {"pdf_page": 1, "bbox": [75, 705, 488, 895]},
                    {"pdf_page": 1, "bbox": [510, 120, 920, 280]},
                ],
            )
            self.assertEqual(
                doc.blocks[1]["source_regions"],
                [
                    {"pdf_page": 1, "bbox": [75, 922, 488, 958]},
                    {"pdf_page": 1, "bbox": [510, 860, 920, 930]},
                    {"pdf_page": 2, "bbox": [75, 60, 488, 105]},
                ],
            )
            # 单栏普通块保持单框
            self.assertEqual(len(doc.blocks[2]["source_regions"]), 1)

            with TranslationStore(paper_dir / "translation" / "cache.sqlite3") as store:
                store.ensure_initialized(doc, "zh-CN")
                snap = store.get_snapshot("zh-CN")
                p1_blocks = snap["pages"][0]["blocks"]
                self.assertEqual(len(p1_blocks[0]["source_regions"]), 2)
                self.assertEqual(len(p1_blocks[1]["source_regions"]), 3)
                self.assertEqual(p1_blocks[1]["source_regions"][2]["pdf_page"], 2)

    def test_source_regions_implicit_cross_page_mid_page_and_single_column(self) -> None:
        """验证次页顶部被图表挤到中下半页（y0=690/806）及单栏跨页续段的隐式跨页切分。"""
        with TempDir(prefix="translation-regions-mid-") as tmp:
            paper_dir = Path(tmp) / "paper"
            paper_dir.mkdir(parents=True, exist_ok=True)
            pages = [
                [
                    {
                        "type": "paragraph",
                        "bbox": [510, 880, 930, 940],
                        "content": {"paragraph_content": [{"type": "text", "content": "Two-col right bottom to next page mid."}]},
                    },
                    {
                        "type": "paragraph",
                        "bbox": [80, 740, 920, 840],
                        "content": {"paragraph_content": [{"type": "text", "content": "Single-col bottom to next page top."}]},
                    },
                ],
                [],
            ]
            layout = {
                "pdf_info": [
                    {
                        "page_size": [1000, 1000],
                        "page_idx": 0,
                        "para_blocks": [
                            {
                                "type": "text",
                                "bbox": [510, 880, 930, 940],
                                "lines": [
                                    {"bbox": [513, 926, 930, 938]},
                                    # 次页顶部有大图，续行从 y0=690 开始
                                    {"bbox": [61, 690, 484, 702]},
                                ],
                            },
                            {
                                "type": "text",
                                "bbox": [80, 740, 920, 840],
                                "lines": [
                                    {"bbox": [85, 760, 915, 780]},
                                    {"bbox": [85, 810, 915, 830]},
                                    # 单栏续段跨越下一页几乎整页
                                    {"bbox": [85, 160, 915, 180]},
                                    {"bbox": [85, 820, 915, 840]},
                                ],
                            },
                        ],
                    },
                    {"page_size": [1000, 1000], "page_idx": 1, "para_blocks": []},
                ]
            }
            (paper_dir / "sample_content_list_v2.json").write_text(
                json.dumps(pages, ensure_ascii=False), encoding="utf-8"
            )
            (paper_dir / "layout.json").write_text(
                json.dumps(layout, ensure_ascii=False), encoding="utf-8"
            )
            doc = MinerUDocument(paper_dir)
            self.assertEqual(
                doc.blocks[0]["source_regions"],
                [
                    {"pdf_page": 1, "bbox": [513, 926, 930, 938]},
                    {"pdf_page": 2, "bbox": [61, 690, 484, 702]},
                ],
            )
            self.assertEqual(
                doc.blocks[1]["source_regions"],
                [
                    {"pdf_page": 1, "bbox": [85, 760, 915, 830]},
                    {"pdf_page": 2, "bbox": [85, 160, 915, 840]},
                ],
            )

    def test_legacy_sqlite_migrates_source_regions_column_and_backfills(self) -> None:
        """验证无 source_regions_json 列的老库自动执行 ALTER TABLE 并无损回填多框坐标。"""
        with TempDir(prefix="translation-migrate-") as tmp:
            paper_dir = Path(tmp) / "paper"
            paper_dir.mkdir(parents=True, exist_ok=True)
            pages = [
                [
                    {
                        "type": "paragraph",
                        "bbox": [70, 700, 490, 900],
                        "content": {"paragraph_content": [{"type": "text", "content": "Legacy cached cross-column paragraph."}]},
                    }
                ]
            ]
            layout = {
                "pdf_info": [
                    {
                        "page_size": [1000, 1000],
                        "page_idx": 0,
                        "para_blocks": [
                            {
                                "type": "text",
                                "bbox": [70, 700, 490, 900],
                                "lines": [
                                    {"bbox": [75, 705, 488, 895]},
                                    {"bbox": [510, 80, 920, 210]},
                                ],
                            }
                        ],
                    }
                ]
            }
            v2_path = paper_dir / "sample_content_list_v2.json"
            v2_path.write_text(json.dumps(pages, ensure_ascii=False), encoding="utf-8")
            (paper_dir / "layout.json").write_text(json.dumps(layout, ensure_ascii=False), encoding="utf-8")

            import hashlib

            sha = hashlib.sha256(v2_path.read_bytes()).hexdigest()
            db_path = paper_dir / "translation" / "cache.sqlite3"
            db_path.parent.mkdir(parents=True, exist_ok=True)
            legacy_conn = sqlite3.connect(str(db_path))
            legacy_conn.executescript(
                """
                CREATE TABLE translation_meta (
                    target_lang TEXT PRIMARY KEY,
                    content_list_sha256 TEXT NOT NULL,
                    source_lang TEXT NOT NULL DEFAULT '',
                    glossary_json TEXT NOT NULL DEFAULT '{}',
                    model_name TEXT NOT NULL DEFAULT '',
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE translation_pages (
                    target_lang TEXT NOT NULL,
                    pdf_page INTEGER NOT NULL,
                    status TEXT NOT NULL DEFAULT 'idle',
                    error TEXT,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (target_lang, pdf_page)
                );
                CREATE TABLE translation_blocks (
                    target_lang TEXT NOT NULL,
                    block_id TEXT NOT NULL,
                    pdf_page INTEGER NOT NULL,
                    block_index INTEGER NOT NULL,
                    block_type TEXT NOT NULL,
                    text_level INTEGER NOT NULL DEFAULT 0,
                    bbox_json TEXT NOT NULL DEFAULT '[]',
                    source_text TEXT NOT NULL DEFAULT '',
                    translated_text TEXT NOT NULL DEFAULT '',
                    img_path TEXT NOT NULL DEFAULT '',
                    table_html TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'pending',
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (target_lang, block_id)
                );
                """
            )
            legacy_conn.execute(
                "INSERT INTO translation_meta VALUES ('zh-CN', ?, '', '{}', 'old', '2026-01-01')",
                (sha,),
            )
            legacy_conn.execute(
                "INSERT INTO translation_pages VALUES ('zh-CN', 1, 'done', NULL, '2026-01-01')"
            )
            legacy_conn.execute(
                """
                INSERT INTO translation_blocks VALUES (
                    'zh-CN', 'p1-b0', 1, 0, 'text', 0, '[70, 700, 490, 900]',
                    'Legacy cached cross-column paragraph.', '旧缓存跨栏译文。', '', '', 'done', '2026-01-01'
                )
                """
            )
            legacy_conn.commit()
            legacy_conn.close()

            doc = MinerUDocument(paper_dir)
            with TranslationStore(db_path) as store:
                store.ensure_initialized(doc, "zh-CN")
                snap = store.get_snapshot("zh-CN")
                blk = snap["pages"][0]["blocks"][0]
                self.assertEqual(blk["translated_text"], "旧缓存跨栏译文。")
                self.assertEqual(blk["status"], "done")
                self.assertEqual(
                    blk["source_regions"],
                    [
                        {"pdf_page": 1, "bbox": [75, 705, 488, 895]},
                        {"pdf_page": 1, "bbox": [510, 80, 920, 210]},
                    ],
                )

    def test_cross_page_table_merges_multi_page_continuation_regions(self) -> None:
        """验证跨页表格（含 4 页链式续表与页边块）将空壳续表 bbox 合并至起始表且不破坏 block_id。"""
        with TempDir(prefix="translation-table-xpage-") as tmp:
            paper_dir = Path(tmp) / "paper"
            paper_dir.mkdir(parents=True, exist_ok=True)
            pages = [
                [
                    {
                        "type": "table",
                        "bbox": [139, 671, 855, 904],
                        "content": {
                            "table_caption": [{"type": "text", "content": "Table 1 Overview"}],
                            "table_footnote": [],
                            "html": "<table><tr><td>A</td><td>B</td></tr></table>",
                            "image_source": {"path": "images/t1.jpg"},
                        },
                    },
                    {"type": "page_aside_text", "bbox": [6, 54, 35, 904], "content": {}},
                    {"type": "page_number", "bbox": [900, 950, 950, 980], "content": {}},
                ],
                [
                    {
                        "type": "table",
                        "bbox": [139, 80, 857, 891],
                        "content": {"table_caption": [], "table_footnote": [], "html": "", "image_source": {"path": "images/"}},
                    },
                    {"type": "page_header", "bbox": [80, 20, 900, 50], "content": {}},
                ],
                [
                    {
                        "type": "table",
                        "bbox": [139, 80, 855, 181],
                        "content": {"table_caption": [], "table_footnote": [], "html": "", "image_source": {"path": "images/"}},
                    },
                    {
                        "type": "paragraph",
                        "bbox": [139, 240, 855, 320],
                        "content": {"paragraph_content": [{"type": "text", "content": "Body paragraph after table."}]},
                    },
                ],
                [
                    # 被正文隔开的空壳表块绝不应错误并入 Table 1
                    {
                        "type": "table",
                        "bbox": [139, 80, 855, 220],
                        "content": {"table_caption": [], "table_footnote": [], "html": "", "image_source": {"path": "images/"}},
                    }
                ],
            ]
            layout = {
                "pdf_info": [
                    {
                        "page_size": [1000, 1000],
                        "para_blocks": [
                            {
                                "type": "table",
                                "bbox": [139, 671, 855, 904],
                                "blocks": [{"type": "table_body", "bbox": [139, 671, 855, 904], "lines": [{"bbox": [139, 671, 855, 904]}]}],
                            }
                        ],
                    },
                    {
                        "page_size": [1000, 1000],
                        "para_blocks": [
                            {
                                "type": "table",
                                "bbox": [139, 80, 857, 891],
                                "blocks": [{"type": "table_body", "bbox": [139, 80, 857, 891], "lines": [], "lines_deleted": True}],
                            }
                        ],
                    },
                    {
                        "page_size": [1000, 1000],
                        "para_blocks": [
                            {
                                "type": "table",
                                "bbox": [139, 80, 855, 181],
                                "blocks": [{"type": "table_body", "bbox": [139, 80, 855, 181], "lines": [], "lines_deleted": True}],
                            }
                        ],
                    },
                    {
                        "page_size": [1000, 1000],
                        "para_blocks": [
                            {
                                "type": "table",
                                "bbox": [139, 80, 855, 220],
                                "blocks": [{"type": "table_body", "bbox": [139, 80, 855, 220], "lines": [], "lines_deleted": True}],
                            }
                        ],
                    },
                ]
            }
            (paper_dir / "sample_content_list_v2.json").write_text(
                json.dumps(pages, ensure_ascii=False), encoding="utf-8"
            )
            (paper_dir / "layout.json").write_text(json.dumps(layout, ensure_ascii=False), encoding="utf-8")

            doc = MinerUDocument(paper_dir)
            self.assertEqual(len(doc.blocks), 8)  # 不删除空壳块，避免 block_id 漂移
            self.assertEqual(
                doc.blocks[0]["source_regions"],
                [
                    {"pdf_page": 1, "bbox": [139, 671, 855, 904]},
                    {"pdf_page": 2, "bbox": [139, 80, 857, 891]},
                    {"pdf_page": 3, "bbox": [139, 80, 855, 181]},
                ],
            )
            # 缺少 layout.json 时仍可按结构相邻性回退合并
            (paper_dir / "layout.json").unlink()
            doc_no_layout = MinerUDocument(paper_dir)
            self.assertEqual(
                doc_no_layout.blocks[0]["source_regions"],
                [
                    {"pdf_page": 1, "bbox": [139, 671, 855, 904]},
                    {"pdf_page": 2, "bbox": [139, 80, 857, 891]},
                    {"pdf_page": 3, "bbox": [139, 80, 855, 181]},
                ],
            )

    def test_cross_page_table_respects_layout_deleted_flag(self) -> None:
        """验证存在 layout.json 但续页表体未标 lines_deleted=True 时不误合并独立表格。"""
        with TempDir(prefix="translation-table-nodelete-") as tmp:
            paper_dir = Path(tmp) / "paper"
            paper_dir.mkdir(parents=True, exist_ok=True)
            pages = [
                [
                    {
                        "type": "table",
                        "bbox": [100, 700, 900, 900],
                        "content": {"table_caption": [{"type": "text", "content": "Table 1"}], "html": "<table><tr><td>1</td></tr></table>"},
                    }
                ],
                [
                    {
                        "type": "table",
                        "bbox": [100, 80, 900, 260],
                        "content": {"table_caption": [], "table_footnote": [], "html": ""},
                    }
                ],
            ]
            layout = {
                "pdf_info": [
                    {
                        "page_size": [1000, 1000],
                        "para_blocks": [
                            {"type": "table", "bbox": [100, 700, 900, 900], "blocks": [{"type": "table_body", "bbox": [100, 700, 900, 900], "lines": [{"bbox": [100, 700, 900, 900]}]}]}
                        ],
                    },
                    {
                        "page_size": [1000, 1000],
                        "para_blocks": [
                            {"type": "table", "bbox": [100, 80, 900, 260], "blocks": [{"type": "table_body", "bbox": [100, 80, 900, 260], "lines": [{"bbox": [100, 80, 900, 260]}]}]}
                        ],
                    },
                ]
            }
            (paper_dir / "sample_content_list_v2.json").write_text(json.dumps(pages), encoding="utf-8")
            (paper_dir / "layout.json").write_text(json.dumps(layout), encoding="utf-8")
            doc = MinerUDocument(paper_dir)
            self.assertEqual(
                doc.blocks[0]["source_regions"],
                [{"pdf_page": 1, "bbox": [100, 700, 900, 900]}],
            )

    def test_source_regions_algorithm_nested_code_sub_type(self) -> None:
        """验证 MinerU layout.json 中 type=code + sub_type=algorithm 嵌套 code_body 的跨栏/跨页切分。"""
        with TempDir(prefix="translation-algo-layout-") as tmp:
            paper_dir = Path(tmp) / "paper"
            paper_dir.mkdir(parents=True, exist_ok=True)
            pages = [
                [
                    {
                        "type": "algorithm",
                        "bbox": [60, 620, 490, 920],
                        "content": {
                            "algorithm_caption": [{"type": "text", "content": "Algorithm 1 Demo"}],
                            "algorithm_content": [{"type": "text", "content": "1. Init\n2. Loop"}],
                        },
                    }
                ],
                [],
            ]
            layout = {
                "pdf_info": [
                    {
                        "page_size": [1000, 1000],
                        "para_blocks": [
                            {
                                "type": "code",
                                "sub_type": "algorithm",
                                "bbox": [60, 620, 490, 920],
                                "blocks": [
                                    {
                                        "type": "code_body",
                                        "bbox": [60, 620, 490, 920],
                                        "lines": [
                                            {"bbox": [65, 625, 485, 915]},
                                            {"bbox": [510, 80, 920, 260]},
                                        ],
                                    },
                                    {
                                        "type": "code_caption",
                                        "bbox": [65, 595, 300, 615],
                                        "lines": [{"bbox": [65, 595, 300, 615]}],
                                    },
                                ],
                            }
                        ],
                    },
                    {"page_size": [1000, 1000], "para_blocks": []},
                ]
            }
            (paper_dir / "sample_content_list_v2.json").write_text(
                json.dumps(pages, ensure_ascii=False), encoding="utf-8"
            )
            (paper_dir / "layout.json").write_text(json.dumps(layout, ensure_ascii=False), encoding="utf-8")

            doc = MinerUDocument(paper_dir)
            self.assertEqual(doc.blocks[0]["type"], "algorithm")
            self.assertEqual(
                doc.blocks[0]["source_regions"],
                [
                    {"pdf_page": 1, "bbox": [65, 625, 485, 915]},
                    {"pdf_page": 1, "bbox": [510, 80, 920, 260]},
                ],
            )

    def test_make_compat_translation_llm_retries_transient_network_errors(self) -> None:
        """验证 APIConnectionError/503 等瞬时错误按有限次数退避重试，400 客户端错误直接抛出。"""
        from unittest.mock import patch

        class FakeAPIConnectionError(Exception):
            pass

        FakeAPIConnectionError.__name__ = "APIConnectionError"

        class FakeStatusError(Exception):
            def __init__(self, status_code: int) -> None:
                super().__init__(f"HTTP {status_code}")
                self.status_code = status_code

        attempts = {"count": 0}
        sleeps: list[float] = []

        def flaky_create(**_kwargs: Any) -> Any:
            attempts["count"] += 1
            if attempts["count"] == 1:
                raise FakeAPIConnectionError("connection reset")
            if attempts["count"] == 2:
                raise FakeStatusError(503)
            return SimpleNamespace(
                choices=[SimpleNamespace(message=SimpleNamespace(content="已成功翻译"))],
                usage=SimpleNamespace(prompt_tokens=10, completion_tokens=5, total_tokens=15),
            )

        fake_client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=flaky_create)))
        llm = make_compat_translation_llm(fake_client, "demo-model", network_retries=2, backoff_delays=(0.5, 1.5))  # type: ignore[arg-type]
        with patch("deepagents_lab.translation.time.sleep", side_effect=sleeps.append):
            text, usage = llm([{"role": "user", "content": "hi"}])
        self.assertEqual(text, "已成功翻译")
        self.assertEqual(attempts["count"], 3)
        self.assertEqual(sleeps, [0.5, 1.5])
        self.assertEqual(usage["total_tokens"], 15)

        # 400 客户端错误绝不重试
        bad_attempts = {"count": 0}

        def bad_create(**_kwargs: Any) -> Any:
            bad_attempts["count"] += 1
            raise FakeStatusError(400)

        bad_client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=bad_create)))
        bad_llm = make_compat_translation_llm(bad_client, "demo-model", network_retries=2, backoff_delays=(0.5, 1.5))  # type: ignore[arg-type]
        with self.assertRaises(FakeStatusError):
            bad_llm([{"role": "user", "content": "hi"}])
        self.assertEqual(bad_attempts["count"], 1)

    def test_retry_single_block_force_translates_code_block(self) -> None:
        """验证默认 retry 跳过 code 块，显式 force=True 时按需翻译并注入 code 专用提示词。"""
        with TempDir(prefix="translation-force-code-") as tmp:
            paper_dir = Path(tmp) / "paper"
            paper_dir.mkdir(parents=True, exist_ok=True)
            pages = [
                [
                    {
                        "type": "code",
                        "bbox": [189, 101, 805, 238],
                        "content": {
                            "code_caption": [{"type": "text", "content": "Figure 1: Memory examples."}],
                            "code_content": "World Network: Alice works at Google on the AI team.",
                        },
                    }
                ]
            ]
            (paper_dir / "sample_content_list_v2.json").write_text(
                json.dumps(pages, ensure_ascii=False), encoding="utf-8"
            )
            doc = MinerUDocument(paper_dir)
            prompts: list[str] = []

            def fake_code_llm(messages: list[dict[str, str]]) -> tuple[str, dict[str, int]]:
                prompts.append(messages[0]["content"])
                payload = json.loads(messages[-1]["content"])
                return (
                    json.dumps(
                        {"id": payload["id"], "text": "图 1：记忆示例。\n\n世界网络：Alice 在 Google AI 团队工作。"},
                        ensure_ascii=False,
                    ),
                    {"prompt_tokens": 25, "completion_tokens": 20, "total_tokens": 45, "cached_tokens": 0},
                )

            with TranslationStore(paper_dir / "translation" / "cache.sqlite3") as store:
                store.ensure_initialized(doc, "zh-CN")
                bid = doc.block_id(0)
                # 默认 force=False 仍原样跳过
                unchanged, zero_usage = retry_single_block(store, bid, "zh-CN", fake_code_llm)
                self.assertEqual(unchanged["status"], "skipped")
                self.assertEqual(zero_usage["total_tokens"], 0)
                self.assertEqual(prompts, [])

                # 用户主动点击「翻译」传 force=True 后翻译成功并持久化 done
                updated, usage = retry_single_block(store, bid, "zh-CN", fake_code_llm, force=True)
                self.assertEqual(updated["status"], "done")
                self.assertIn("图 1：记忆示例。", updated["translated_text"])
                self.assertGreater(usage["total_tokens"], 0)
                self.assertIn('kind == "code"', prompts[0])

    def test_a31_429_quota_exhausted_no_retry_and_coordinator_early_stop(self) -> None:
        """验证 429 quota_exhausted 在 LLM 层 0 重试且全篇翻译立即早停不撞剩余页，并落盘中文原因。"""
        from unittest.mock import patch
        import httpx
        from openai import RateLimitError

        def _make_quota_err() -> RateLimitError:
            req = httpx.Request("POST", "https://example.invalid/v1/chat/completions")
            resp = httpx.Response(429, request=req)
            return RateLimitError(
                "insufficient_quota: balance exhausted",
                response=resp,
                body={"error": {"code": "insufficient_quota", "message": "余额不足"}},
            )

        with TempDir(prefix="translation-quota-") as tmp:
            paper_dir = Path(tmp) / "paper"
            doc = _create_translation_sample_paper(paper_dir)
            calls = {"n": 0}

            def always_quota(**_kwargs: object):
                calls["n"] += 1
                raise _make_quota_err()

            fake_client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=always_quota)))
            llm_fn = make_compat_translation_llm(fake_client, "demo-model")  # type: ignore[arg-type]
            with TranslationStore(paper_dir / "translation" / "cache.sqlite3") as store:
                coord = TranslationCoordinator(store, doc, "zh-CN", max_workers=2)
                try:
                    with patch("deepagents_lab.translation.time.sleep") as mock_sleep:
                        events = list(coord.run_pages_events([1, 2], llm_fn, priority=1))
                finally:
                    coord.close()
                # ensure_glossary 触发不可重试配额耗尽 -> 仅 1 次请求，0 次 sleep，直接发终态 error
                self.assertEqual(calls["n"], 1)
                mock_sleep.assert_not_called()
                self.assertEqual(events[-1]["type"], "error")
                self.assertEqual(events[-1]["error_code"], "quota_exhausted")
                self.assertIn("余额或配额已用尽", events[-1]["detail"])

                # 若 glossary 已存在，则第 1 页撞 quota_exhausted 后立即早停，不继续撞第 2 页
                store.save_glossary("zh-CN", {"Dual-Stream": "双流"})
                calls["n"] = 0
                coord2 = TranslationCoordinator(store, doc, "zh-CN", max_workers=1)
                try:
                    with patch("deepagents_lab.translation.time.sleep") as mock_sleep2:
                        events2 = list(coord2.run_pages_events([1, 2], llm_fn, priority=1))
                finally:
                    coord2.close()
                self.assertEqual(calls["n"], 1)
                mock_sleep2.assert_not_called()
                self.assertEqual(events2[-1]["type"], "error")
                self.assertEqual(events2[-1]["error_code"], "quota_exhausted")
                page_errors = [e for e in events2 if e["type"] == "page_error"]
                self.assertEqual(len(page_errors), 1)
                self.assertEqual(page_errors[0]["pdf_page"], 1)
                snap = store.get_snapshot("zh-CN")
                self.assertIn("余额或配额已用尽", snap["pages"][0]["error"] or "")

    def test_a31_rate_limit_backoff_retry_after_and_concurrency_recovery(self) -> None:
        """验证 429 限流遵循 Retry-After / >60s 早停 / x-should-retry:false，触发降并发与 SSE 事件并在连续 3 页无 429 后恢复。"""
        from unittest.mock import patch
        import httpx
        from openai import RateLimitError

        def _make_rl_err(headers: dict[str, str] | None = None) -> RateLimitError:
            req = httpx.Request("POST", "https://example.invalid/v1/chat/completions")
            resp = httpx.Response(429, request=req, headers=headers or {})
            return RateLimitError("rate limit exceeded", response=resp, body=None)

        # 1) Retry-After > 60s 直接早停不睡
        over_calls = {"n": 0}
        def over_limit(**_kwargs: object):
            over_calls["n"] += 1
            raise _make_rl_err({"Retry-After": "120"})
        over_client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=over_limit)))
        over_llm = make_compat_translation_llm(over_client, "m")  # type: ignore[arg-type]
        with patch("deepagents_lab.translation.time.sleep") as mock_sleep:
            with self.assertRaises(RateLimitError):
                over_llm([{"role": "user", "content": "hi"}])
        self.assertEqual(over_calls["n"], 1)
        mock_sleep.assert_not_called()

        # 2) x-should-retry: false 禁重试
        nr_calls = {"n": 0}
        def no_retry(**_kwargs: object):
            nr_calls["n"] += 1
            raise _make_rl_err({"x-should-retry": "false"})
        nr_client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=no_retry)))
        nr_llm = make_compat_translation_llm(nr_client, "m")  # type: ignore[arg-type]
        with patch("deepagents_lab.translation.time.sleep") as mock_sleep:
            with self.assertRaises(RateLimitError):
                nr_llm([{"role": "user", "content": "hi"}])
        self.assertEqual(nr_calls["n"], 1)
        mock_sleep.assert_not_called()

        # 3) 带 Retry-After 的 429 触发共享冷却、降并发为 1、发出 rate_limit_wait SSE 事件，并在 3 个干净页后自动恢复并发为 2
        with TempDir(prefix="translation-rl-recover-") as tmp:
            paper_dir = Path(tmp) / "paper"
            doc = _create_translation_sample_paper(paper_dir)
            seq_calls = {"n": 0}
            sleeps: list[float] = []

            def flaky_rl(**kwargs: object):
                seq_calls["n"] += 1
                if seq_calls["n"] == 1:
                    raise _make_rl_err({"Retry-After": "3"})
                user_msg = kwargs["messages"][-1]["content"]  # type: ignore[index]
                payload = json.loads(user_msg)
                out = {
                    item["id"]: f"中文翻译：{item['text']}"
                    for item in payload["blocks"]
                }
                return SimpleNamespace(
                    choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps(out, ensure_ascii=False)))],
                    usage=SimpleNamespace(prompt_tokens=10, completion_tokens=5, total_tokens=15),
                )

            fake_client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=flaky_rl)))
            with TranslationStore(paper_dir / "translation" / "cache.sqlite3") as store:
                store.ensure_initialized(doc, "zh-CN")
                store.save_glossary("zh-CN", {"Dual-Stream": "双流"})
                coord = TranslationCoordinator(store, doc, "zh-CN", max_workers=2)
                try:
                    llm_fn = make_compat_translation_llm(
                        fake_client,  # type: ignore[arg-type]
                        "demo",
                        rate_limiter=coord.rate_limiter,
                        cancel_event=coord.cancel_event,
                    )
                    with patch("deepagents_lab.translation.time.sleep", side_effect=sleeps.append):
                        events = list(coord.run_pages_events([1, 2], llm_fn, priority=1))
                finally:
                    coord.close()
                self.assertTrue(any(e["type"] == "rate_limit_wait" for e in events))
                self.assertEqual(coord.effective_workers, 1)
                self.assertGreaterEqual(sum(sleeps), 3.0)

                # 连续 3 个干净页后自动恢复并发为 2
                coord.rate_limiter.on_page_clean()
                coord.rate_limiter.on_page_clean()
                self.assertEqual(coord.effective_workers, 1)
                coord.rate_limiter.on_page_clean()
                self.assertEqual(coord.effective_workers, 2)

                # 新开全篇任务重置并发度
                coord.rate_limiter.on_rate_limited(1.0)
                self.assertEqual(coord.effective_workers, 1)
                coord.rate_limiter.reset_for_new_full_run()
                self.assertEqual(coord.effective_workers, 2)

    def test_a31_retry_single_block_returns_error_message_and_force_metadata(self) -> None:
        """验证单块重译在跳过/未译出中文时均附带可读 error_message，force=True 可放行元数据块。"""
        author_line = (
            "Lixiang Xu a,b, Hongxiang Cui a, Shengbing Chen a,*, Yan Chen a, "
            "Enhong Chen c, Bin Luo d,*, Philip S. Yu e"
        )
        with TempDir(prefix="translation-retry-msg-") as tmp:
            paper_dir = Path(tmp) / "paper"
            paper_dir.mkdir(parents=True, exist_ok=True)
            pages = [
                [
                    {
                        "type": "paragraph",
                        "bbox": [100, 100, 900, 150],
                        "content": {"paragraph_content": [{"type": "text", "content": author_line}]},
                    },
                    {
                        "type": "paragraph",
                        "bbox": [100, 200, 900, 280],
                        "content": {
                            "paragraph_content": [
                                {"type": "text", "content": "We propose a novel fusion network for time series forecasting."}
                            ]
                        },
                    },
                    {
                        "type": "equation_interline",
                        "bbox": [100, 300, 800, 360],
                        "content": {"math_content": r"$$E = mc^2$$"},
                    },
                ]
            ]
            (paper_dir / "sample_content_list_v2.json").write_text(
                json.dumps(pages, ensure_ascii=False), encoding="utf-8"
            )
            doc = MinerUDocument(paper_dir)
            with TranslationStore(paper_dir / "translation" / "cache.sqlite3") as store:
                store.ensure_initialized(doc, "zh-CN")
                blocks = store.get_page_blocks("zh-CN", 1)
                meta_bid, para_bid, eq_bid = blocks[0]["block_id"], blocks[1]["block_id"], blocks[2]["block_id"]

                # 1) 公式块默认跳过并附带 error_message
                eq_res, _ = retry_single_block(store, eq_bid, "zh-CN", lambda _m: ("", {}))
                self.assertEqual(eq_res["status"], "skipped")
                self.assertTrue(bool(eq_res.get("error_message")))

                # 2) 元数据块 force=False 返回 skipped + 可读 error_message；force=True 放行翻译
                meta_skip, _ = retry_single_block(store, meta_bid, "zh-CN", lambda _m: ("", {}), force=False)
                self.assertEqual(meta_skip["status"], "skipped")
                self.assertIn("再次点击重译", meta_skip.get("error_message") or "")

                meta_forced, _ = retry_single_block(
                    store,
                    meta_bid,
                    "zh-CN",
                    lambda _m: (json.dumps({"id": meta_bid, "text": "徐立祥等（作者）"}, ensure_ascii=False), {}),
                    force=True,
                )
                self.assertEqual(meta_forced["status"], "done")
                self.assertEqual(meta_forced["translated_text"], "徐立祥等（作者）")

                # 3) 正文块模型返回空内容 -> failed + error_message
                empty_res, _ = retry_single_block(store, para_bid, "zh-CN", lambda _m: ("", {}))
                self.assertEqual(empty_res["status"], "failed")
                self.assertIn("有效中文译文", empty_res.get("error_message") or "")


if __name__ == "__main__":
    unittest.main()

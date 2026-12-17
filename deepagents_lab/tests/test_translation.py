"""离线验证论文全文翻译模块（SQLite WAL 缓存、占位符保护、术语表、去重调度、脏缓存失效与单块重试）。"""

from __future__ import annotations

import json
from pathlib import Path
import re
from types import SimpleNamespace
import unittest

from deepagents_lab.agent.store import AgentStore
from deepagents_lab.mineru import MinerUDocument
from deepagents_lab.translation import (
    TranslationCoordinator,
    TranslationStore,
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

        def always_empty(**_kwargs: object) -> SimpleNamespace:
            return SimpleNamespace(choices=[], usage=None)

        empty_client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=always_empty)))
        empty_fn = make_compat_translation_llm(empty_client, "test-model")  # type: ignore[arg-type]
        empty_text, _empty_usage = empty_fn([{"role": "user", "content": "hi"}])
        self.assertEqual(empty_text, "")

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

    def test_algorithm_and_code_blocks_preserved_verbatim_without_llm(self) -> None:
        """验证 MinerU algorithm 与 code 块完整提取原文且原样保留不送 LLM 翻译。"""
        with TempDir(prefix="translation-algo-") as tmp:
            paper_dir = Path(tmp) / "paper"
            paper_dir.mkdir(parents=True, exist_ok=True)
            pages = [
                [
                    {
                        "type": "algorithm",
                        "bbox": [60, 80, 940, 520],
                        "content": {
                            "algorithm_caption": [{"type": "text", "content": "Table 1 Pseudocode of Algorithm"}],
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
            self.assertIn("Table 1 Pseudocode of Algorithm", doc.blocks[0]["text"])
            self.assertIn("1. Obtain raw grid data", doc.blocks[0]["text"])
            self.assertIn("$\\mathbf{D}$", doc.blocks[0]["text"])
            self.assertEqual(doc.blocks[0]["img_path"], "images/algo1.jpg")
            self.assertEqual(doc.blocks[1]["type"], "code")
            self.assertIn("Listing 1 Helper", doc.blocks[1]["text"])
            self.assertIn("def run_step(x):", doc.blocks[1]["text"])

            def fail_if_called(_messages: list[dict[str, str]]) -> tuple[str, dict[str, int]]:
                raise AssertionError("algorithm/code 块不应调用 LLM 翻译")

            with TranslationStore(paper_dir / "translation" / "cache.sqlite3") as store:
                store.ensure_initialized(doc, "zh-CN")
                p1_init = store.get_page_blocks("zh-CN", 1)
                self.assertEqual([b["status"] for b in p1_init], ["skipped", "skipped"])
                self.assertEqual(p1_init[0]["translated_text"], p1_init[0]["source_text"])
                self.assertEqual(p1_init[1]["translated_text"], p1_init[1]["source_text"])
                self.assertEqual(store.get_page_status("zh-CN", 1), "done")

                retried, usage = retry_single_block(store, p1_init[0]["block_id"], "zh-CN", fail_if_called)
                self.assertEqual(retried["translated_text"], p1_init[0]["source_text"])
                self.assertEqual(usage["total_tokens"], 0)

    def test_legacy_cache_backfills_empty_skipped_algorithm_block(self) -> None:
        """验证旧缓存中空 skipped 或 pending 的 algorithm 块在重读时自动补写原文并原样保留。"""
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
                                {"type": "text", "content": "1. Obtain raw grid voltage and current data."},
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
                # 模拟旧版缓存状态：source_text 为空、translated_text 为空、status='skipped'
                with store._conn:  # noqa: SLF001
                    store._conn.execute(  # noqa: SLF001
                        "UPDATE translation_blocks SET source_text = '', translated_text = '', status = 'skipped' WHERE block_id = ?",
                        (bid,),
                    )
                    store._conn.execute(  # noqa: SLF001
                        "UPDATE translation_pages SET status = 'idle' WHERE pdf_page = 1"
                    )

                store.ensure_initialized(doc, "zh-CN")
                blocks = store.get_page_blocks("zh-CN", 1)
                self.assertEqual(blocks[0]["status"], "skipped")
                self.assertIn("Obtain raw grid voltage and current data", blocks[0]["source_text"])
                self.assertEqual(blocks[0]["translated_text"], blocks[0]["source_text"])
                self.assertEqual(store.get_page_status("zh-CN", 1), "done")


if __name__ == "__main__":
    unittest.main()

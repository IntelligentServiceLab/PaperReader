"""A47 全文翻译引擎保真与校验加固专项回归单测。

覆盖 5 大核心模块：
1. 表格 `<sup>`/`<sub>` 保真 + 连续纯数值单元格 `<<NUM_k>>` 占位折叠 + 旧缓存增量自愈；
2. MinerU v2 `page_footnote`（`page_footnote_content`）提取、RAG 分块隔离、翻译与旧缓存回填；
3. 自然语言目标语种提示（`zh-CN -> 简体中文`）+ 术语表去 `(zh-CN)` 确定性清洗与旧缓存自愈；
4. 首页作者+机构+邮箱复合块透传（不误放含链接正文）+ 短句未翻译拦截（不误杀专名缩写）；
5. 统一确定性校验器拦截删除/重复/替换/残缺占位符、丢失上下标、篡改精确指标、错列表格（绝不落 `done`）。
"""

from __future__ import annotations

import json
from pathlib import Path
import re
import unittest

from deepagents_lab.mineru import MinerUDocument
from deepagents_lab.parent_chlid import build_parent_child
from deepagents_lab.translation import (
    TranslationStore,
    _display_target_lang,
    _extract_table_readable_text,
    _is_non_translatable_table_cell,
    _is_passthrough_metadata,
    _is_untranslated_zh,
    _sanitize_glossary,
    ensure_glossary,
    protect_placeholders,
    restore_placeholders,
    retry_single_block,
    translate_single_page,
)
from tests._tmp import TempDir


def _write_v2_doc(root: Path, pages: list[list[dict]]) -> MinerUDocument:
    """将按页分组的 MinerU v2 块列表写入临时目录并返回 `MinerUDocument`。"""
    root.mkdir(parents=True, exist_ok=True)
    (root / "sample_content_list_v2.json").write_text(
        json.dumps(pages, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return MinerUDocument(root)


class A47TranslationFidelityTests(unittest.TestCase):
    """覆盖 A47 全部 7 项缺陷与 5 大加固模块的离线回归测试。"""

    def test_table_sup_sub_and_num_folding_and_legacy_backfill(self) -> None:
        """验证类 Attention 表 2 保留 `<sup>`/`<sub>`、折叠连续数值格为 `<<NUM_k>>` 且旧缓存可自愈。"""
        table_html = (
            "<table>"
            "<thead>"
            "<tr><th rowspan=\"2\">Model</th><th colspan=\"2\">BLEU</th><th colspan=\"2\">Training Cost (FLOPs)</th></tr>"
            "<tr><th>EN-DE</th><th>EN-FR</th><th>EN-DE</th><th>EN-FR</th></tr>"
            "</thead>"
            "<tbody>"
            "<tr><td></td><td>27.3</td><td>38.1</td><td></td><td></td></tr>"
            "<tr><td>Transformer (base model)</td><td>27.3</td><td>38.1</td><td>3.3 &times; 10<sup>18</sup></td><td>10<sup>20</sup></td></tr>"
            "<tr><td>Transformer (big)</td><td>28.4</td><td>41.8</td><td>2.3 &middot; 10<sup>19</sup></td><td>H<sub>2</sub>O</td></tr>"
            "</tbody>"
            "</table>"
        )
        extracted = _extract_table_readable_text(table_html)
        self.assertIn("3.3 × 10<sup>18</sup>", extracted)
        self.assertIn("10<sup>20</sup>", extracted)
        self.assertIn("2.3 · 10<sup>19</sup>", extracted)
        self.assertIn("H<sub>2</sub>O", extracted)
        self.assertNotIn("1020", extracted)

        # 纯数值/科学计数法格被折叠，含英文词格放行送译
        self.assertTrue(_is_non_translatable_table_cell("27.3"))
        self.assertTrue(_is_non_translatable_table_cell("3.3 × 10<sup>18</sup>"))
        self.assertTrue(_is_non_translatable_table_cell("10<sup>20</sup>"))
        self.assertFalse(_is_non_translatable_table_cell("Transformer (base model)"))
        self.assertFalse(_is_non_translatable_table_cell("Training Cost (FLOPs)"))
        self.assertFalse(_is_non_translatable_table_cell("OPRO<br>LMX"))

        protected, mapping = protect_placeholders(extracted, protect_table_numerics=True)
        self.assertIn("<<NUM_0>>", protected)
        self.assertIn("Transformer (base model)", protected)
        self.assertNotIn("10<sup>20</sup>", protected)
        self.assertEqual(restore_placeholders(protected, mapping), extracted)

        # 端到端：正确译完文本格并保留 <<NUM_*>> / H<sub>2</sub>O -> done 且完整还原上标与单元格数
        with TempDir(prefix="a47-table-") as tmp:
            doc = _write_v2_doc(
                Path(tmp) / "paper",
                [
                    [
                        {
                            "type": "table",
                            "bbox": [80, 100, 920, 420],
                            "content": {
                                "table_caption": [{"type": "text", "content": "Table 2 The Transformer achieves better BLEU scores."}],
                                "table_footnote": [],
                                "html": table_html,
                            },
                        }
                    ]
                ],
            )

            def good_table_llm(messages: list[dict[str, str]]) -> tuple[str, dict[str, int]]:
                payload = json.loads(messages[-1]["content"])
                item = payload["blocks"][0]
                self.assertIn("<<NUM_", item["text"])
                translated = (
                    item["text"]
                    .replace("Table 2 The Transformer achieves better BLEU scores.", "表 2 Transformer 取得了更优的 BLEU 分数。")
                    .replace("Transformer (base model)", "Transformer（基础模型）")
                    .replace("Transformer (big)", "Transformer（大模型）")
                    .replace("Training Cost (FLOPs)", "训练成本（FLOPs）")
                    .replace("Model", "模型")
                )
                return json.dumps({item["id"]: translated}, ensure_ascii=False), {"total_tokens": 50}

            with TranslationStore(Path(tmp) / "paper" / "translation" / "cache.sqlite3") as store:
                store.ensure_initialized(doc, "zh-CN")
                blocks, _ = translate_single_page(store, 1, "zh-CN", good_table_llm)
                self.assertEqual(blocks[0]["status"], "done")
                self.assertIn("3.3 × 10<sup>18</sup>", blocks[0]["translated_text"])
                self.assertIn("10<sup>20</sup>", blocks[0]["translated_text"])
                self.assertIn("H<sub>2</sub>O", blocks[0]["translated_text"])

                # 模拟旧缓存丢掉了 <sup>/<sub>：ensure_initialized 应自动重置为 pending 并复位页为 idle
                with store._conn:  # noqa: SLF001
                    bad_src = blocks[0]["source_text"].replace("<sup>", "").replace("</sup>", "").replace("<sub>", "").replace("</sub>", "")
                    bad_dst = blocks[0]["translated_text"].replace("<sup>", "").replace("</sup>", "").replace("<sub>", "").replace("</sub>", "")
                    store._conn.execute(  # noqa: SLF001
                        "UPDATE translation_blocks SET source_text = ?, translated_text = ?, status = 'done' WHERE block_id = ?",
                        (bad_src, bad_dst, blocks[0]["block_id"]),
                    )
                    store._conn.execute(  # noqa: SLF001
                        "UPDATE translation_pages SET status = 'done' WHERE pdf_page = 1"
                    )
                store.ensure_initialized(doc, "zh-CN")
                healed = store.get_page_blocks("zh-CN", 1)[0]
                self.assertEqual(healed["status"], "pending")
                self.assertIn("10<sup>20</sup>", healed["source_text"])
                self.assertEqual(store.get_page_status("zh-CN", 1), "idle")

        # 坏译文：剥离 <sub> 或把 10^20 改坏或增删 ` | ` -> 校验必拦截，绝不标 done
        with TempDir(prefix="a47-table-bad-") as tmp:
            doc = _write_v2_doc(
                Path(tmp) / "paper",
                [
                    [
                        {
                            "type": "table",
                            "bbox": [80, 100, 920, 420],
                            "content": {
                                "table_caption": [],
                                "table_footnote": [],
                                "html": table_html,
                            },
                        }
                    ]
                ],
            )
            bad_cases = [
                lambda txt: txt.replace("H<sub>2</sub>O", "H2O"),  # 删掉 <sub>
                lambda txt: txt.replace("<<NUM_0>>", "1020"),  # 篡改数值占位符
                lambda txt: txt + " | 多出列",  # 多出管道符改变单元格数
            ]
            for idx, corrupt in enumerate(bad_cases):
                def bad_llm(messages: list[dict[str, str]], fn=corrupt) -> tuple[str, dict[str, int]]:
                    sys_msg = messages[0]["content"]
                    if "仅输出该段的中文译文纯文本" in sys_msg:
                        raw = messages[-1]["content"].replace("Model", "模型")
                        return fn(raw), {"total_tokens": 10}
                    payload = json.loads(messages[-1]["content"])
                    item = payload["blocks"][0]
                    raw = item["text"].replace("Model", "模型")
                    return json.dumps({item["id"]: fn(raw)}, ensure_ascii=False), {"total_tokens": 10}

                with TranslationStore(Path(tmp) / f"bad_{idx}.sqlite3") as store:
                    store.ensure_initialized(doc, "zh-CN")
                    blocks, _ = translate_single_page(store, 1, "zh-CN", bad_llm)
                    self.assertEqual(blocks[0]["status"], "failed", f"bad_case {idx} 不应标 done")
                    self.assertEqual(store.get_page_status("zh-CN", 1), "failed")

    def test_page_footnote_extraction_rag_isolation_and_backfill(self) -> None:
        """验证 MinerU v2 `page_footnote_content` 解析、RAG 隔离、正文送译与纯邮箱脚注跳过及旧缓存回填。"""
        with TempDir(prefix="a47-footnote-") as tmp:
            pages = [
                [
                    {
                        "type": "paragraph",
                        "bbox": [80, 100, 920, 220],
                        "content": {"paragraph_content": [{"type": "text", "content": "Main body paragraph for testing retrieval."}]},
                    },
                    {
                        "type": "page_footnote",
                        "bbox": [80, 860, 920, 900],
                        "content": {
                            "page_footnote_content": [
                                {"type": "text", "content": "4 While this is unusual, it helps stabilize the gradients during training."}
                            ]
                        },
                    },
                    {
                        "type": "page_footnote",
                        "bbox": [80, 905, 920, 940],
                        "content": {
                            "page_footnote_content": [
                                {"type": "text", "content": "Correspondence: alice@example.org"}
                            ]
                        },
                    },
                ],
                [
                    {
                        "type": "paragraph",
                        "bbox": [80, 100, 920, 200],
                        "content": {"paragraph_content": [{"type": "text", "content": "Second page paragraph stays untouched."}]},
                    }
                ],
            ]
            doc = _write_v2_doc(Path(tmp) / "paper", pages)
            self.assertEqual(doc.blocks[1]["type"], "page_footnote")
            self.assertIn("stabilize the gradients", doc.blocks[1]["text"])
            self.assertEqual(doc.blocks[2]["type"], "page_footnote")

            # RAG 父子分块零影响：不包含 page_footnote 文本
            parent_store, children = build_parent_child(doc, "a47-demo")
            child_text = " ".join(c.page_content for c in children)
            parent_ids = list({c.metadata.get("parent_id") for c in children if c.metadata.get("parent_id")})
            parent_text = " ".join(
                str((item.value or {}).get("text", ""))
                for item in parent_store.mget([("a47-demo", pid) for pid in parent_ids])
                if item is not None
            )
            all_rag_text = f"{child_text} {parent_text}"
            self.assertIn("Main body paragraph", all_rag_text)
            self.assertNotIn("stabilize the gradients", all_rag_text)

            with TranslationStore(Path(tmp) / "paper" / "translation" / "cache.sqlite3") as store:
                store.ensure_initialized(doc, "zh-CN")
                p1 = store.get_page_blocks("zh-CN", 1)
                fn_body = p1[1]
                fn_mail = p1[2]
                self.assertEqual(fn_body["block_type"], "page_footnote")
                self.assertEqual(fn_body["status"], "pending")
                self.assertEqual(fn_mail["block_type"], "page_footnote")
                self.assertEqual(fn_mail["status"], "skipped")

                def fn_llm(messages: list[dict[str, str]]) -> tuple[str, dict[str, int]]:
                    payload = json.loads(messages[-1]["content"])
                    out = {
                        item["id"]: (
                            "4 虽然这并不常见，但有助于在训练期间稳定梯度。"
                            if item["kind"] == "page_footnote"
                            else "用于测试检索的正文段落。"
                        )
                        for item in payload["blocks"]
                    }
                    return json.dumps(out, ensure_ascii=False), {"total_tokens": 20}

                blocks_after, _ = translate_single_page(store, 1, "zh-CN", fn_llm)
                self.assertEqual(blocks_after[1]["status"], "done")
                self.assertIn("稳定梯度", blocks_after[1]["translated_text"])

                # 模拟旧缓存：第 2 页 done、第 1 页 done 但 page_footnote source_text 为空 -> 仅复位第 1 页，不碰第 2 页
                with store._conn:  # noqa: SLF001
                    store._conn.execute(  # noqa: SLF001
                        "UPDATE translation_blocks SET source_text = '', translated_text = '', status = 'skipped' WHERE block_id = ?",
                        (fn_body["block_id"],),
                    )
                    store._conn.execute("UPDATE translation_pages SET status = 'done'")  # noqa: SLF001
                store.ensure_initialized(doc, "zh-CN")
                self.assertEqual(store.get_page_status("zh-CN", 1), "idle")
                self.assertEqual(store.get_page_status("zh-CN", 2), "done")
                healed_fn = store.get_block("zh-CN", fn_body["block_id"])
                self.assertEqual(healed_fn["status"], "pending")
                self.assertIn("stabilize the gradients", healed_fn["source_text"])

    def test_glossary_natural_lang_prompt_and_sanitize_zh_cn(self) -> None:
        """验证 Prompt 使用自然语言“简体中文”且术语表落盘/旧缓存均清洗 `(zh-CN)` 后缀。"""
        self.assertEqual(_display_target_lang("zh-CN"), "简体中文")
        self.assertEqual(_display_target_lang("en"), "英文")
        self.assertEqual(
            _sanitize_glossary(
                {
                    "Transformer": "Transformer模型(zh-CN)",
                    "Attention": "注意力机制（zh-CN）",
                    "Encoder": "编码器 [zh-CN]",
                    "Decoder": "解码器 zh-CN",
                }
            ),
            {
                "Transformer": "Transformer模型",
                "Attention": "注意力机制",
                "Encoder": "编码器",
                "Decoder": "解码器",
            },
        )

        with TempDir(prefix="a47-glossary-") as tmp:
            doc = _write_v2_doc(
                Path(tmp) / "paper",
                [
                    [
                        {
                            "type": "paragraph",
                            "bbox": [80, 100, 920, 200],
                            "content": {"paragraph_content": [{"type": "text", "content": "Transformer uses self-attention."}]},
                        }
                    ]
                ],
            )
            captured_sys: list[str] = []

            def polluted_glossary_llm(messages: list[dict[str, str]]) -> tuple[str, dict[str, int]]:
                captured_sys.append(messages[0]["content"])
                return (
                    json.dumps(
                        {
                            "Transformer": "Transformer模型(zh-CN)",
                            "Attention": "注意力机制（zh-CN）",
                        },
                        ensure_ascii=False,
                    ),
                    {"total_tokens": 20},
                )

            with TranslationStore(Path(tmp) / "paper" / "translation" / "cache.sqlite3") as store:
                store.ensure_initialized(doc, "zh-CN")
                glossary, _ = ensure_glossary(store, doc, "zh-CN", polluted_glossary_llm)
                self.assertIn("简体中文", captured_sys[0])
                self.assertNotIn("({target_lang})", captured_sys[0])
                self.assertNotIn("zh-CN", json.dumps(glossary, ensure_ascii=False))
                self.assertEqual(glossary["Transformer"], "Transformer模型")
                self.assertEqual(glossary["Attention"], "注意力机制")

                # 模拟历史已污染缓存：ensure_initialized 应自动原地清洗写回 SQLite
                with store._conn:  # noqa: SLF001
                    store._conn.execute(  # noqa: SLF001
                        "UPDATE translation_meta SET glossary_json = ? WHERE target_lang = 'zh-CN'",
                        (json.dumps({"BLEU": "BLEU评分(zh-CN)"}, ensure_ascii=False),),
                    )
                meta = store.ensure_initialized(doc, "zh-CN")
                self.assertEqual(meta["glossary"], {"BLEU": "BLEU评分"})

    def test_author_email_passthrough_and_short_sentence_detection(self) -> None:
        """验证首页 5 类作者+机构+邮箱块透传自愈，不误放含链接正文，短句必拦截且不误杀专名缩写。"""
        author_blocks = [
            "Ashish Vaswani* Google Brain avaswani@google.com",
            "Noam Shazeer* Google Brain nshazeer@google.com",
            "Niki Parmar* Google Research nikip@google.com",
            "Jakob Uszkoreit* Google Research usz@google.com",
            "Aidan N. Gomez* † University of Toronto aidan@cs.toronto.edu",
        ]
        for line in author_blocks:
            self.assertTrue(_is_passthrough_metadata(line), f"应放行作者邮箱块：{line}")

        prose_with_link = "Our code is available at https://github.com/org/repo and we evaluate it."
        self.assertFalse(_is_passthrough_metadata(prose_with_link))

        # 短句未翻译必杀
        for short_sent in [
            "The model fails.",
            "It works well.",
            "We show this.",
            "No data available.",
        ]:
            self.assertTrue(_is_untranslated_zh(short_sent, short_sent, "zh-CN"), f"应拦截短句：{short_sent}")

        # 专名/缩写/编号绝不误杀
        for proper in ["Google Brain", "ResNet-50", "BLEU", "Table 1", "Transformer", "Adam", "OPRO<br>LMX", "GPT-4"]:
            self.assertFalse(_is_untranslated_zh(proper, proper, "zh-CN"), f"不应误杀专名：{proper}")

        # 老缓存中误标 failed 的作者邮箱块自动自愈为 skipped 且首页恢复 done
        with TempDir(prefix="a47-author-") as tmp:
            doc = _write_v2_doc(
                Path(tmp) / "paper",
                [
                    [
                        {
                            "type": "paragraph",
                            "bbox": [80, 120, 460, 170],
                            "content": {"paragraph_content": [{"type": "text", "content": author_blocks[0]}]},
                        }
                    ]
                ],
            )
            with TranslationStore(Path(tmp) / "paper" / "translation" / "cache.sqlite3") as store:
                store.ensure_initialized(doc, "zh-CN")
                blk = store.get_page_blocks("zh-CN", 1)[0]
                self.assertEqual(blk["status"], "skipped")
                self.assertEqual(store.get_page_status("zh-CN", 1), "done")

                store.save_page_translations("zh-CN", 1, {}, failed_ids={blk["block_id"]})
                self.assertEqual(store.get_page_status("zh-CN", 1), "failed")
                store.ensure_initialized(doc, "zh-CN")
                healed = store.get_page_blocks("zh-CN", 1)[0]
                self.assertEqual(healed["status"], "skipped")
                self.assertEqual(store.get_page_status("zh-CN", 1), "done")

    def test_placeholder_corruption_and_short_sentence_blocked_in_page_and_retry(self) -> None:
        """验证删、重、替、残缺占位符与原样英文短句在整页翻译与单块重试中均拒绝标 `done`。"""
        src = "See $x_i$ in [12] for details."
        short_src = "The model fails."
        with TempDir(prefix="a47-validator-") as tmp:
            doc = _write_v2_doc(
                Path(tmp) / "paper",
                [
                    [
                        {
                            "type": "paragraph",
                            "bbox": [80, 100, 920, 180],
                            "content": {"paragraph_content": [{"type": "text", "content": src}]},
                        },
                        {
                            "type": "paragraph",
                            "bbox": [80, 200, 920, 260],
                            "content": {"paragraph_content": [{"type": "text", "content": short_src}]},
                        },
                    ]
                ],
            )
            bad_replies = [
                "详情参见 <<CITE_0>>。",  # 删除 <<MATH_0>>
                "详情参见 <<MATH_0>> <<CITE_0>> <<CITE_0>>。",  # 重复 <<CITE_0>>
                "详情参见 <<MATH_99>> 和 <<CITE_0>>。",  # 替换为不存在编号
                "详情参见 <<MATH_0> 和 <<CITE_0>>。",  # 残缺碎片
            ]
            for idx, bad_text in enumerate(bad_replies):
                def corrupt_llm(messages: list[dict[str, str]], reply=bad_text) -> tuple[str, dict[str, int]]:
                    sys_msg = messages[0]["content"]
                    if "仅输出该段的中文译文纯文本" in sys_msg:
                        # 第二个块原样返回短句，第一个块返回损坏占位符
                        if "The model fails." in messages[-1]["content"]:
                            return short_src, {"total_tokens": 5}
                        return reply, {"total_tokens": 5}
                    payload = json.loads(messages[-1]["content"])
                    if "blocks" in payload:
                        out = {}
                        for item in payload["blocks"]:
                            out[item["id"]] = short_src if "The model fails." in item["text"] else reply
                        return json.dumps(out, ensure_ascii=False), {"total_tokens": 10}
                    return json.dumps({"id": payload["id"], "text": reply}, ensure_ascii=False), {"total_tokens": 5}

                with TranslationStore(Path(tmp) / f"val_{idx}.sqlite3") as store:
                    store.ensure_initialized(doc, "zh-CN")
                    blocks, _ = translate_single_page(store, 1, "zh-CN", corrupt_llm)
                    self.assertEqual(blocks[0]["status"], "failed", f"损坏占位符不应 done: {bad_text}")
                    self.assertEqual(blocks[1]["status"], "failed", "原样英文短句不应 done")
                    self.assertEqual(store.get_page_status("zh-CN", 1), "failed")

                    retry_res, _ = retry_single_block(store, blocks[0]["block_id"], "zh-CN", corrupt_llm)
                    self.assertEqual(retry_res["status"], "failed")
                    self.assertIn("占位符", retry_res.get("error_message") or "")

        # 精确指标防篡改（小数/百分比/科学计数法），普通整数不误杀
        with TempDir(prefix="a47-metrics-") as tmp:
            metric_src = "Our model has 2 layers and achieves 28.4 BLEU (92.4% accuracy) with lr=1.5e-4."
            doc = _write_v2_doc(
                Path(tmp) / "paper",
                [
                    [
                        {
                            "type": "paragraph",
                            "bbox": [80, 100, 920, 180],
                            "content": {"paragraph_content": [{"type": "text", "content": metric_src}]},
                        }
                    ]
                ],
            )
            with TranslationStore(Path(tmp) / "metrics.sqlite3") as store:
                store.ensure_initialized(doc, "zh-CN")
                bid = doc.block_id(0)

                # 普通整数“2”译为“两” -> 通过
                ok_res, _ = retry_single_block(
                    store,
                    bid,
                    "zh-CN",
                    lambda _m: (
                        json.dumps({"id": bid, "text": "我们的模型包含两层，在学习率 1.5e-4 下取得 28.4 BLEU（92.4 % 准确率）。"}, ensure_ascii=False),
                        {"total_tokens": 10},
                    ),
                )
                self.assertEqual(ok_res["status"], "done")

                # 篡改 28.4 -> 29.4 -> 必须拦截为 failed
                bad_metric_llm = lambda messages: (
                    "我们的模型包含两层，取得 29.4 BLEU（92.4% 准确率），学习率 1.5e-4。"
                    if "仅输出该段的中文译文纯文本" in messages[0]["content"]
                    else json.dumps({"id": bid, "text": "我们的模型包含两层，取得 29.4 BLEU（92.4% 准确率），学习率 1.5e-4。"}, ensure_ascii=False),
                    {"total_tokens": 10},
                )
                bad_res, _ = retry_single_block(store, bid, "zh-CN", bad_metric_llm)
                self.assertEqual(bad_res["status"], "failed")
                self.assertIn("28.4", bad_res.get("error_message") or "")

        # 确认 placeholder 正则包含 NUM
        self.assertTrue(bool(re.search(r"NUM", protected_src := protect_placeholders("A | 28.4 | B", protect_table_numerics=True)[0])))
        self.assertIn("<<NUM_0>>", protected_src)


if __name__ == "__main__":
    unittest.main()

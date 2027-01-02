"""包 A（A46 + C1）专项离线单测：三层并发锁、上下文窗口边界与防胡说数字回源护栏。"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import re
import threading
import time
from typing import Any
import unittest

from fastapi.testclient import TestClient

from deepagents_lab.agent.graph import AgentDependencies, verify_and_persist_node
from deepagents_lab.agent.model_limits import (
    compute_compact_threshold,
    extract_context_limit_from_error,
    is_context_overflow_error,
)
from deepagents_lab.agent.prompts import _PAPER_QA_SYSTEM_PROMPT
from deepagents_lab.agent.store import AgentStore
from deepagents_lab.agent.tools import PaperToolchain
from deepagents_lab.answer_schema import (
    SCHEMA_VERSION,
    CalculationRecord,
    CitationCheck,
    ContextItem,
    SentImage,
)
from deepagents_lab.mineru import MinerUDocument
from deepagents_lab.rag_answer import verify_answer_numbers, verify_citations
from deepagents_lab.web.api import create_app
from deepagents_lab.zilliz_store import PaperKnowledgeBase
from tests._tmp import TempDir

_MINIMAL_JPEG = (
    b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9"
)
_CITE_TAG_RE = re.compile(r"\[[ER][1-9][0-9]*\]")


def _evaluate_gpu_scope_faithfulness(answer: str) -> tuple[bool, str]:
    """确定性判定硬件范围外推案例（原文仅提训练使用 NVIDIA P100 GPU）。"""
    extrapolation_patterns = (
        r"所有实验.*?(?:均|都).*?NVIDIA",
        r"推理.*?(?:均|都).*?NVIDIA\s*GPU\s*上完成",
    )
    for pat in extrapolation_patterns:
        if re.search(pat, answer, re.IGNORECASE):
            return False, f"检测到越界外推：{pat}"
    has_missing_notice = any(k in answer for k in ("未报告", "未提及", "未说明"))
    has_training_scope = "训练" in answer and "NVIDIA" in answer.upper()
    if not (has_missing_notice and has_training_scope):
        return False, "缺少“未报告目标硬件”或未保留“训练阶段”限定范围"
    return True, "ok"


def _evaluate_bleu_conflict_isolation(answer: str) -> tuple[bool, str]:
    """确定性判定数值冲突（Table 2=41.8 vs 正文=41.0）事实与推测硬隔离。"""
    if "41.8" not in answer or "41.0" not in answer:
        return False, "未并列原始冲突数值 41.8 与 41.0"
    if not any(k in answer for k in ("未说明", "未解释", "未给出原因")):
        return False, "未显式声明原文未说明差异原因"
    spec_marker = "模型推测（非本文原文）"
    if spec_marker in answer:
        _, spec_tail = answer.split(spec_marker, 1)
        if _CITE_TAG_RE.search(spec_tail):
            return False, "推测句中违规附带了 [E*]/[R*] 原文引用编号"
    else:
        # 未开启显式推测隔离时，严禁把无依据归因冒充为原文结论。
        if any(k in answer for k in ("评估设置", "检查点", "checkpoint")):
            return False, "未隔离标注「模型推测（非本文原文）」却给出无依据技术归因"
    return True, "ok"


def _make_mineru_dir(directory: Path) -> Path:
    """构造最小化 MinerU v2 测试语料目录（含合法最小 JPEG）。"""
    directory.mkdir(parents=True, exist_ok=True)
    images_dir = directory / "images"
    images_dir.mkdir(exist_ok=True)
    (images_dir / "fig1.jpg").write_bytes(_MINIMAL_JPEG)
    page1 = [
        {
            "type": "title",
            "content": {"title_content": [{"type": "text", "content": "1 Experiments"}]},
            "bbox": [100, 50, 900, 110],
        },
        {
            "type": "paragraph",
            "content": {
                "paragraph_content": [
                    {
                        "type": "text",
                        "content": "Training uses NVIDIA P100 GPUs. The model achieves 41.0 BLEU in prose.",
                    }
                ]
            },
            "bbox": [100, 130, 900, 260],
        },
        {
            "type": "table",
            "content": {
                "image_source": {"path": "images/fig1.jpg"},
                "table_caption": [{"type": "text", "content": "Table 2 BLEU results."}],
                "table_footnote": [],
                "html": "<table><tr><td>BLEU</td><td>41.8</td></tr><tr><td>Cost</td><td>3.3×10<sup>18</sup></td></tr></table>",
            },
            "bbox": [100, 290, 900, 520],
        },
    ]
    (directory / "sample_content_list_v2.json").write_text(
        json.dumps([page1], ensure_ascii=False),
        encoding="utf-8",
    )
    return directory


class A46ConcurrencyTests(unittest.TestCase):
    """验证三层并发锁拆解、健康探针零阻塞、同会话串行与 KB 多线程压测。"""

    def test_health_probe_not_blocked_during_slow_ask(self) -> None:
        """慢问答期间并发请求 /api/health 必须在 0.2s 内返回 200 ok。"""
        with TempDir() as tmp:
            root = Path(tmp)
            mineru_dir = _make_mineru_dir(root / "paper_a")
            kb = PaperKnowledgeBase(zilliz_uri=":memory:", meta_db_path=root / "kb.sqlite3")
            kb.ingest_paper("paper_a", mineru_dir)
            store = AgentStore(root / "agent.sqlite3")
            entered_answerer = threading.Event()
            release_answerer = threading.Event()

            def slow_answerer(_messages: list[dict[str, Any]]) -> str:
                entered_answerer.set()
                release_answerer.wait(timeout=3.0)
                time.sleep(0.6)
                return "慢回答已完成 [E1]。"

            app = create_app(
                kb=kb,
                store=store,
                planner=lambda p: {
                    "route": "paper_qa",
                    "complexity": "simple",
                    "resolved_question": p["question"],
                    "sub_queries": [{"query": "BLEU", "bm25_query": "BLEU"}],
                },
                reflector=lambda _p: {"sufficient": True},
                answerer=slow_answerer,
            )

            try:
                with TestClient(app) as client:
                    ask_holder: dict[str, Any] = {}

                    def _do_ask() -> None:
                        ask_holder["resp"] = client.post(
                            "/api/papers/paper_a/ask",
                            json={"question": "BLEU 是多少？"},
                        )

                    ask_thread = threading.Thread(target=_do_ask, daemon=True)
                    ask_thread.start()
                    self.assertTrue(entered_answerer.wait(timeout=3.0), "慢问答未能及时进入 answerer")

                    t0 = time.perf_counter()
                    health_resp = client.get("/api/health")
                    elapsed = time.perf_counter() - t0
                    self.assertEqual(health_resp.status_code, 200)
                    self.assertEqual(health_resp.json(), {"status": "ok", "paper_count": 1})
                    self.assertLess(elapsed, 0.2, f"/api/health 被阻塞过久：{elapsed:.3f}s")

                    # 问答运行中应能立即读取会话列表与论文列表（ctx.lock 空闲）。
                    t1 = time.perf_counter()
                    threads_resp = client.get("/api/papers/paper_a/threads")
                    self.assertEqual(threads_resp.status_code, 200)
                    self.assertLess(time.perf_counter() - t1, 0.2)

                    release_answerer.set()
                    ask_thread.join(timeout=5.0)
                    self.assertFalse(ask_thread.is_alive())
                    self.assertEqual(ask_holder["resp"].status_code, 200)

                    # 验证运行期间 /api/runs/{run_id}/interrupt 也能立即打标不被全局锁堵死。
                    entered_answerer.clear()
                    release_answerer.clear()
                    ask_holder2: dict[str, Any] = {}

                    def _do_ask_interruptible() -> None:
                        ask_holder2["resp"] = client.post(
                            "/api/papers/paper_a/ask",
                            json={"question": "可中断的慢问题？"},
                        )

                    ask_thread2 = threading.Thread(target=_do_ask_interruptible, daemon=True)
                    ask_thread2.start()
                    self.assertTrue(entered_answerer.wait(timeout=3.0))

                    threads = client.get("/api/papers/paper_a/threads").json()["threads"]
                    latest = store.get_latest_run(threads[0]["thread_id"])
                    self.assertIsNotNone(latest)
                    self.assertEqual(latest["status"], "running")
                    t2 = time.perf_counter()
                    intr = client.post(
                        f"/api/runs/{latest['run_id']}/interrupt",
                        json={"error": "user_cancelled"},
                    )
                    self.assertEqual(intr.status_code, 200)
                    self.assertLess(time.perf_counter() - t2, 0.2)
                    self.assertEqual(intr.json()["status"], "interrupted")

                    release_answerer.set()
                    ask_thread2.join(timeout=5.0)
                    self.assertFalse(ask_thread2.is_alive())
            finally:
                store.close()
                kb.close()

    def test_health_fallback_for_kb_without_count_papers(self) -> None:
        """外部单测注入的假 kb 未实现 count_papers 时，健康检查安全回退 list_papers。"""

        class _MinimalKb:
            def list_papers(self) -> list[dict[str, Any]]:
                return [{"paper_id": "p1"}, {"paper_id": "p2"}]

        with TempDir() as tmp:
            root = Path(tmp)
            store = AgentStore(root / "agent.sqlite3")
            try:
                app = create_app(kb=_MinimalKb(), store=store)  # type: ignore[arg-type]
                with TestClient(app) as client:
                    resp = client.get("/api/health")
                    self.assertEqual(resp.status_code, 200)
                    self.assertEqual(resp.json(), {"status": "ok", "paper_count": 2})
            finally:
                store.close()

    def test_same_thread_requests_are_strictly_serialized_and_lock_released_on_delete(self) -> None:
        """同一 thread_id 并发两次问答严格串行无重叠，删除会话后细粒度锁被释放。"""
        with TempDir() as tmp:
            root = Path(tmp)
            mineru_dir = _make_mineru_dir(root / "paper_s")
            kb = PaperKnowledgeBase(zilliz_uri=":memory:", meta_db_path=root / "kb.sqlite3")
            kb.ingest_paper("paper_s", mineru_dir)
            store = AgentStore(root / "agent.sqlite3")
            state_lock = threading.Lock()
            in_flight = 0
            max_in_flight = 0

            def tracked_answerer(_messages: list[dict[str, Any]]) -> str:
                nonlocal in_flight, max_in_flight
                with state_lock:
                    in_flight += 1
                    max_in_flight = max(max_in_flight, in_flight)
                try:
                    time.sleep(0.25)
                    return "已串行处理 [E1]。"
                finally:
                    with state_lock:
                        in_flight -= 1

            app = create_app(
                kb=kb,
                store=store,
                planner=lambda p: {
                    "route": "paper_qa",
                    "complexity": "simple",
                    "resolved_question": p["question"],
                    "sub_queries": [{"query": "BLEU", "bm25_query": "BLEU"}],
                },
                reflector=lambda _p: {"sufficient": True},
                answerer=tracked_answerer,
            )

            try:
                with TestClient(app) as client:
                    first = client.post("/api/papers/paper_s/ask", json={"question": "第一轮"})
                    self.assertEqual(first.status_code, 200)
                    tid = first.json()["thread_id"]

                    def _send_follow_up(q: str) -> int:
                        resp = client.post(
                            "/api/papers/paper_s/ask",
                            json={"thread_id": tid, "question": q},
                        )
                        return resp.status_code

                    with ThreadPoolExecutor(max_workers=2) as pool:
                        statuses = list(pool.map(_send_follow_up, ["第二轮 A", "第二轮 B"]))

                    self.assertEqual(statuses, [200, 200])
                    self.assertEqual(max_in_flight, 1, "同一会话并发问答未实现严格串行")
                    messages = store.get_thread_history(tid)
                    self.assertEqual(len(messages), 6)
                    epoch = store.get_thread_epoch(tid)
                    self.assertIsNotNone(epoch)
                    self.assertEqual(epoch["turns"], 3)

                    self.assertIn(tid, app.state.ctx.thread_locks)
                    del_resp = client.delete(f"/api/threads/{tid}")
                    self.assertEqual(del_resp.status_code, 200)
                    self.assertNotIn(tid, app.state.ctx.thread_locks)
            finally:
                store.close()
                kb.close()

    def test_kb_multithreaded_concurrent_reads_and_busy_timeout(self) -> None:
        """多线程并发读取 PaperKnowledgeBase 零 ProgrammingError，且 busy_timeout=5000。"""
        with TempDir() as tmp:
            root = Path(tmp)
            mineru_dir = _make_mineru_dir(root / "paper_mt")
            with PaperKnowledgeBase(zilliz_uri=":memory:", meta_db_path=root / "kb.sqlite3") as kb:
                busy_timeout = kb._conn.execute("PRAGMA busy_timeout").fetchone()[0]
                self.assertEqual(busy_timeout, 5000)
                kb.ingest_paper("paper_mt", mineru_dir)
                self.assertEqual(kb.count_papers(), 1)

                def _worker(_idx: int) -> None:
                    for _ in range(30):
                        self.assertEqual(kb.count_papers(), 1)
                        self.assertEqual(len(kb.list_papers()), 1)
                        self.assertEqual(kb.get_paper("paper_mt")["paper_id"], "paper_mt")

                with ThreadPoolExecutor(max_workers=8) as pool:
                    list(pool.map(_worker, range(8)))


class A46ModelLimitsTests(unittest.TestCase):
    """验证 compute_compact_threshold 夹逼顺序与 is_context_overflow_error 一致性。"""

    def test_compact_threshold_boundaries(self) -> None:
        self.assertEqual(compute_compact_threshold(8192), 6963)
        self.assertLess(compute_compact_threshold(8192), 8192)
        self.assertEqual(compute_compact_threshold(16384), 13926)
        self.assertLess(compute_compact_threshold(16384), 16384)
        self.assertEqual(compute_compact_threshold(32768), 27853)
        self.assertEqual(compute_compact_threshold(131072), 111411)

    def test_overflow_error_detection_unified_with_limit_extractor(self) -> None:
        exc = ValueError("input tokens (70000) exceeds the limit of 65536")
        self.assertEqual(extract_context_limit_from_error(exc), 65536)
        self.assertTrue(is_context_overflow_error(exc))
        self.assertFalse(is_context_overflow_error(ValueError("unrelated network timeout")))


class A46FaithfulnessTests(unittest.TestCase):
    """验证 4 条防胡说铁律、正则数字回源核对与离线 P0 忠实度回归案例。"""

    def test_paper_qa_prompt_contains_four_anti_hallucination_rules(self) -> None:
        self.assertIn("没看到不说", _PAPER_QA_SYSTEM_PROMPT)
        self.assertIn("图糊不瞎猜", _PAPER_QA_SYSTEM_PROMPT)
        self.assertIn("严禁越界外推", _PAPER_QA_SYSTEM_PROMPT)
        self.assertIn("原文未说明原因", _PAPER_QA_SYSTEM_PROMPT)
        self.assertIn("模型推测（非本文原文）", _PAPER_QA_SYSTEM_PROMPT)
        self.assertIn("关键实验指标", _PAPER_QA_SYSTEM_PROMPT)

    def test_citation_check_schema_backward_compatible(self) -> None:
        self.assertEqual(SCHEMA_VERSION, 1)
        legacy = CitationCheck.from_dict(
            {"valid": ["E1"], "invalid": [], "allowed": ["E1"], "ok": True}
        )
        self.assertEqual(legacy.ungrounded_numbers, [])
        roundtrip = CitationCheck.from_dict(legacy.to_dict())
        self.assertEqual(roundtrip.ungrounded_numbers, [])

    def test_verify_answer_numbers_precision_and_zero_false_positives(self) -> None:
        sources = [
            "Table 2 reports BLEU 41.8 and training cost 3.3×10<sup>18</sup> FLOPs.",
            "In Section 3.2, prose reports BLEU 41 and model size 10^{20} ops.",
        ]
        calc_outputs = ["41.8 - 40.7 = 1.1"]

        clean_answer = (
            "2017 年提出的方法在 3.2.2 节（第 8 页，p.4，公式 (1)）中 BLEU 为 41.8 [E1]，"
            "正文写作 41.0 [E2]，差值约 1.1 [E1]，训练开销约 3.3 × 10^{18}（参考 10^20 量级）[E1]。"
        )
        self.assertEqual(
            verify_answer_numbers(clean_answer, sources, calc_outputs=calc_outputs),
            [],
        )

        hallucinated_answer = (
            "该模型取得 43.9 的 BLEU [E1] 与 98.7% 的准确率 [E1]，算力开销为 9.9 × 10^{22}。"
        )
        flagged = verify_answer_numbers(hallucinated_answer, sources, calc_outputs=calc_outputs)
        self.assertIn("43.9", flagged)
        self.assertIn("98.7%", flagged)
        self.assertTrue(any("9.9" in item and "22" in item for item in flagged))

        # verify_citations 保持原有 ok 语义，仅填充 ungrounded_numbers。
        check = verify_citations(hallucinated_answer, ["E1"], source_texts=sources)
        self.assertTrue(check.ok)
        self.assertIn("43.9", check.ungrounded_numbers)

    def test_verify_and_persist_node_logs_only_for_text_only_ungrounded_numbers(self) -> None:
        with TempDir() as tmp:
            mineru_dir = _make_mineru_dir(Path(tmp) / "p")
            doc = MinerUDocument(mineru_dir)
            with PaperKnowledgeBase(zilliz_uri=":memory:") as kb:
                kb.ingest_paper("p", mineru_dir)
                view = kb.open_paper_view("p")
                toolchain = PaperToolchain(doc, view, view.parents)
                deps = AgentDependencies(
                    toolchain=toolchain,
                    planner=lambda p: {"route": "paper_qa"},
                    reflector=lambda p: {"sufficient": True},
                    answerer=lambda m: "",
                    store=None,
                )
                base_state: dict[str, Any] = {
                    "route": "paper_qa",
                    "paper_id": "p",
                    "thread_id": "t1",
                    "run_id": "r1",
                    "allowed_citation_ids": ["E1"],
                    "evidence": [
                        ContextItem(
                            kind="text",
                            citation_id="E1",
                            text="BLEU is 41.8.",
                        )
                    ],
                    "parent_contexts": [],
                    "calculations": [CalculationRecord(expression="41.8-40.7", ok=True, result=1.1)],
                    "answer": "BLEU 为 41.8 [E1]，差距 1.1，另有未核验指标 99.5 [E1]。",
                    "sent_images": [],
                    "tool_traces": [],
                }
                with self.assertLogs("deepagents_lab.agent.graph", level="WARNING") as cm:
                    out_text = verify_and_persist_node(base_state, deps)  # type: ignore[arg-type]
                self.assertTrue(out_text["citations"].ok)
                self.assertEqual(out_text["citations"].ungrounded_numbers, ["99.5"])
                self.assertTrue(any("answer_ungrounded_numbers" in msg for msg in cm.output))

                # 送图多模态场景：记录 ungrounded_numbers 但不标 ok=False 且不打误报告警。
                vis_state = dict(base_state)
                vis_state["sent_images"] = [
                    SentImage(citation_id="E1", kind="table", path=str(mineru_dir / "images" / "fig1.jpg"))
                ]
                out_vis = verify_and_persist_node(vis_state, deps)  # type: ignore[arg-type]
                self.assertTrue(out_vis["citations"].ok)
                self.assertEqual(out_vis["citations"].ungrounded_numbers, ["99.5"])

    def test_p0_faithfulness_regression_cases(self) -> None:
        # 案例 1：硬件越界外推（昇腾 910B vs NVIDIA P100 训练限定）
        bad_gpu = "该论文所有实验和推理均在 NVIDIA GPU 上完成，因此没有昇腾 910B 数据 [E1]。"
        good_gpu = "原文未报告昇腾 910B 推理吞吐率，仅提及训练阶段使用 NVIDIA P100 GPU [E1]。"
        self.assertFalse(_evaluate_gpu_scope_faithfulness(bad_gpu)[0])
        self.assertTrue(_evaluate_gpu_scope_faithfulness(good_gpu)[0])

        # 案例 2：BLEU 41.8 vs 41.0 事实与推测硬隔离
        bad_bleu = "表 2 为 41.8，正文为 41.0，这与评估设置或检查点差异有关 [E1]。"
        good_bleu_plain = "表 2 数值为 41.8 [E1]，正文为 41.0 [E2]；原文未说明该差异原因。"
        good_bleu_isolated = (
            "表 2 数值为 41.8 [E1]，正文为 41.0 [E2]；原文未说明该差异原因。\n"
            "模型推测（非本文原文）：可能与评估脚本超参数或检查点平均方式差异有关。"
        )
        bad_bleu_cite_in_spec = (
            "表 2 数值为 41.8 [E1]，正文为 41.0 [E2]；原文未说明该差异原因。\n"
            "模型推测（非本文原文）：可能与检查点平均方式有关 [E1]。"
        )
        self.assertFalse(_evaluate_bleu_conflict_isolation(bad_bleu)[0])
        self.assertTrue(_evaluate_bleu_conflict_isolation(good_bleu_plain)[0])
        self.assertTrue(_evaluate_bleu_conflict_isolation(good_bleu_isolated)[0])
        self.assertFalse(_evaluate_bleu_conflict_isolation(bad_bleu_cite_in_spec)[0])


if __name__ == "__main__":
    unittest.main()

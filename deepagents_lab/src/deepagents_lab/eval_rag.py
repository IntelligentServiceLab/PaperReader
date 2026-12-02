"""【离线评测脚本】基于 Golden Eval Dataset 对多模态 RAG 链路进行离线/在线消融评测。"""

import argparse
import json
import sys
from collections import defaultdict
from pathlib import Path

from .answer_context import build_answer_context
from .answer_schema import ContextItem
from .mineru import MinerUDocument
from .object_enrich import _resolve_vlm_config, load_enrichment_cache
from .parent_chlid import build_parent_child
from .rag_answer import AnswerCaller, answer_question, build_multimodal_messages, make_vlm_answerer
from .visual_search import VisualIndex


def _collect_meta_pages(meta: dict) -> set[int]:
    """从 LangChain Document 元数据字典中提取全部来源 PDF 页码。

    参数：
        meta：Document.metadata 字典，可能含 `pdf_pages` 与 `sources` 列表。
    """
    pages = {int(p) for p in (meta.get("pdf_pages") or [])}
    for src in meta.get("sources") or []:
        if src.get("pdf_page") is not None:
            pages.add(int(src["pdf_page"]))
    return pages


def _collect_item_pages(item: ContextItem) -> set[int]:
    """从单条证据或关联对象中提取全部来源 PDF 页码（从 1 开始）。

    参数：
        item：`ContextItem` 证据条目或父块关联对象。
    """
    pages = set(item.pages)
    for src in item.sources:
        pages.add(src.pdf_page)
    return pages


def _collect_item_block_ids(item: ContextItem) -> set[str]:
    """从单条证据或关联对象中提取全部 source_block_id。

    参数：
        item：`ContextItem` 证据条目或父块关联对象。
    """
    ids: set[str] = set()
    if item.source_block_id:
        ids.add(item.source_block_id)
    for src in item.sources:
        ids.add(src.source_block_id)
    return ids


def _has_valid_image(item: ContextItem) -> bool:
    """判断证据或关联对象是否附带了存在的本地官方裁图文件。

    参数：
        item：`ContextItem` 证据条目或父块关联对象。
    """
    if item.image is None or not item.image.path:
        return False
    return Path(item.image.path).is_file()


def evaluate_single_question(
    question_spec: dict,
    index: VisualIndex,
    *,
    k: int = 12,
    top_k: int = 6,
    max_parents: int = 2,
    max_images: int = 4,
    caller: AnswerCaller | None = None,
) -> dict:
    """对单道评测题执行检索、上下文构造与可选多模态回答，返回逐题指标与明细。

    参数：
        question_spec：单题定义字典，包含 id、category、query、answerable、expected_pages 等字段。
        index：已构建或已加载的 VisualIndex 实例。
        k：各检索通道候选上限，默认 12。
        top_k：build_answer_context 截断的全局证据数上限，默认 6。
        max_parents：最多展开的不重复正文父块数，默认 2。
        max_images：单轮允许附带的最大官方裁图数，默认 4。
        caller：可选回答模型调用函数；为 None 时仅评测检索与送图，不调用回答模型。
    """
    query = question_spec["query"]
    expected_pages = {int(p) for p in (question_spec.get("expected_pages") or [])}
    expected_kinds = set(question_spec.get("expected_object_kinds") or [])
    expected_block_ids = set(question_spec.get("expected_block_ids") or [])

    hits = index.search(query, k=k)
    context = build_answer_context(
        hits,
        index.parents,
        expand_parent=True,
        visual_index=index,
        image_kinds=("figure", "table", "formula"),
        top_k=top_k,
        max_parents=max_parents,
        max_images=max_images,
    )

    evidence = context.evidence
    parent_contexts = context.parent_contexts

    # 1) 统计页码命中（Hit@K）与倒数排名（MRR）：
    # MRR 按 evidence 排名计算首个命中预期页的倒数排名；Hit@K 综合 evidence 与展开父块覆盖页码。
    first_hit_rank: int | None = None
    hit_pages: set[int] = set()
    for rank, item in enumerate(evidence, start=1):
        pages = _collect_item_pages(item)
        hit_pages.update(pages)
        if first_hit_rank is None and expected_pages and (pages & expected_pages):
            first_hit_rank = rank

    # 将展开父块自身元数据页码及顺藤摸瓜带出的对象页码也计入上下文覆盖页码。
    parent_store = index.parents
    for parent in parent_contexts:
        if parent_store is not None:
            docs = parent_store.mget([parent.parent_id])
            if docs and docs[0] is not None:
                hit_pages.update(_collect_meta_pages(docs[0].metadata))
        for obj in parent.related_objects:
            hit_pages.update(_collect_item_pages(obj))

    page_hit = bool(expected_pages & hit_pages) if expected_pages else False
    reciprocal_rank = (1.0 / first_hit_rank) if first_hit_rank is not None else 0.0

    # 2) 统计对象命中（Object Hit@K）：区分直接命中 evidence 与父块 related_objects 顺藤摸瓜命中。
    is_object_question = bool(expected_kinds)
    direct_object_hit = False
    related_object_hit = False
    if is_object_question:
        def _matches_target(item: ContextItem) -> bool:
            """校验对象项是否匹配预期类型、目标块 ID（或页码）且附带有效裁图。

            参数：
                item：待校验的 `ContextItem` 证据或父块关联对象。
            """
            if item.kind not in expected_kinds:
                return False
            if not _has_valid_image(item):
                return False
            if expected_block_ids:
                return bool(_collect_item_block_ids(item) & expected_block_ids)
            return bool(_collect_item_pages(item) & expected_pages) if expected_pages else True

        direct_object_hit = any(_matches_target(item) for item in evidence)
        if not direct_object_hit:
            related_object_hit = any(
                _matches_target(obj)
                for parent in parent_contexts
                for obj in parent.related_objects
            )

    # 3) 通过 build_multimodal_messages 准确统计去重后实际可发送的官方裁图数。
    _, _, sent_images = build_multimodal_messages(query, context)

    record: dict = {
        "id": question_spec["id"],
        "paper_id": index.paper_id,
        "category": question_spec.get("category", "unknown"),
        "query": query,
        "answerable": bool(question_spec.get("answerable", True)),
        "expected_pages": sorted(expected_pages),
        "expected_object_kinds": sorted(expected_kinds),
        "expected_block_ids": sorted(expected_block_ids),
        "hit_pages": sorted(hit_pages),
        "page_hit": page_hit,
        "first_hit_rank": first_hit_rank,
        "reciprocal_rank": reciprocal_rank,
        "is_object_question": is_object_question,
        "direct_object_hit": direct_object_hit,
        "related_object_hit": related_object_hit,
        "object_hit": direct_object_hit or related_object_hit,
        "sent_image_count": len(sent_images),
        "evidence_summary": [
            {
                "citation_id": item.citation_id,
                "kind": item.kind,
                "pdf_pages": item.pages,
                "source_block_ids": sorted(_collect_item_block_ids(item)),
                "ranks": dict(item.ranks),
            }
            for item in evidence
        ],
    }

    if caller is not None:
        ans = answer_question(query, context, caller)
        record["answer"] = ans.answer
        record["citations"] = ans.citations.to_dict()
        record["used_model"] = ans.used_model

    return record


def summarize_results(records: list[dict]) -> dict:
    """汇总全部评测题目的检索指标、按类别分项统计及可选引用合法率。

    参数：
        records：evaluate_single_question() 返回的逐题结果列表。
    """
    answerable_records = [r for r in records if r["answerable"]]
    unanswerable_records = [r for r in records if not r["answerable"]]
    object_records = [r for r in answerable_records if r["is_object_question"]]
    answered_records = [r for r in records if "citations" in r]

    def _safe_avg(values: list[float]) -> float | None:
        """计算非空浮点列表的均值并保留 4 位小数；空列表返回 None。

        参数：
            values：待求平均值的数值列表。
        """
        return round(sum(values) / len(values), 4) if values else None

    def _group_metrics(items: list[dict]) -> dict:
        """计算给定子集题目的核心汇总指标。

        参数：
            items：同一类别或同一论文的逐题结果列表。
        """
        ans_items = [x for x in items if x["answerable"]]
        obj_items = [x for x in ans_items if x["is_object_question"]]
        cited_items = [x for x in items if "citations" in x]
        return {
            "count": len(items),
            "answerable_count": len(ans_items),
            "hit_at_k": _safe_avg([1.0 if x["page_hit"] else 0.0 for x in ans_items]),
            "mrr": _safe_avg([x["reciprocal_rank"] for x in ans_items]),
            "object_hit_at_k": _safe_avg([1.0 if x["object_hit"] else 0.0 for x in obj_items]),
            "direct_object_hit_count": sum(1 for x in obj_items if x["direct_object_hit"]),
            "related_object_hit_count": sum(1 for x in obj_items if x["related_object_hit"]),
            "avg_sent_images": _safe_avg([float(x["sent_image_count"]) for x in items]),
            "citation_ok_rate": _safe_avg([1.0 if x["citations"]["ok"] else 0.0 for x in cited_items]),
        }

    grouped_cat: dict[str, list[dict]] = defaultdict(list)
    grouped_paper: dict[str, list[dict]] = defaultdict(list)
    for r in records:
        grouped_cat[r["category"]].append(r)
        grouped_paper[r.get("paper_id", "unknown")].append(r)

    return {
        "total_questions": len(records),
        "answerable_count": len(answerable_records),
        "unanswerable_count": len(unanswerable_records),
        "object_question_count": len(object_records),
        "hit_at_k": _safe_avg([1.0 if r["page_hit"] else 0.0 for r in answerable_records]),
        "mrr": _safe_avg([r["reciprocal_rank"] for r in answerable_records]),
        "object_hit_at_k": _safe_avg([1.0 if r["object_hit"] else 0.0 for r in object_records]),
        "direct_object_hit_count": sum(1 for r in object_records if r["direct_object_hit"]),
        "related_object_hit_count": sum(1 for r in object_records if r["related_object_hit"]),
        "avg_sent_images": _safe_avg([float(r["sent_image_count"]) for r in records]),
        "citation_ok_rate": _safe_avg(
            [1.0 if r["citations"]["ok"] else 0.0 for r in answered_records]
        ),
        "by_category": {cat: _group_metrics(items) for cat, items in grouped_cat.items()},
        "by_paper": {pid: _group_metrics(items) for pid, items in grouped_paper.items()},
    }


def _mode_label(use_vector: bool, has_enrichment: bool) -> str:
    """根据是否启用向量与 VLM 语义增强生成标准消融模式名称。

    参数：
        use_vector：是否启用百炼向量混合检索。
        has_enrichment：是否加载了对象语义增强缓存。
    """
    if use_vector and has_enrichment:
        return "hybrid+enrichment"
    if use_vector:
        return "hybrid"
    if has_enrichment:
        return "bm25+enrichment"
    return "bm25"


def run_evaluation(
    dataset_path: Path,
    mineru_dir: Path,
    *,
    paper_id: str | None = None,
    index_dir: Path | None = None,
    use_vector: bool = False,
    enrichment_path: Path | None = None,
    env_file: Path = Path(".env"),
    k: int = 12,
    top_k: int = 6,
    max_parents: int = 2,
    max_images: int = 4,
    with_answer: bool = False,
    caller: AnswerCaller | None = None,
) -> dict:
    """加载单篇论文评测集与 MinerU 文档并执行完整评测流程。

    参数：
        dataset_path：Golden Eval Dataset JSON 文件路径。
        mineru_dir：已解包的 MinerU 结果目录。
        paper_id：可选论文标识，默认使用 mineru_dir 目录名。
        index_dir：可选本地索引持久化目录；存在对应索引文件时直接加载复用。
        use_vector：是否启用百炼向量混合检索，默认 False（纯离线 BM25）。
        enrichment_path：可选对象语义增强缓存 JSON 路径。
        env_file：.env 配置文件路径，仅在启用向量或回答模型时读取。
        k：各检索通道候选上限，默认 12。
        top_k：最终入选证据上限，默认 6。
        max_parents：最多展开的不重复父块数，默认 2。
        max_images：单轮最多发送裁图数，默认 4。
        with_answer：是否调用多模态回答模型并校验引用，默认 False。
        caller：可选外部注入的回答函数（主要用于离线单测替换真实 API）。
    """
    dataset = json.loads(dataset_path.read_text(encoding="utf-8-sig"))
    questions = dataset["questions"]
    document = MinerUDocument(mineru_dir)
    resolved_paper_id = paper_id or dataset.get("paper_id") or document.directory.name

    can_load = (
        index_dir is not None
        and (index_dir / "index_meta.json").is_file()
        and (not use_vector or (index_dir / "vectors.json").is_file())
    )
    enriched = (
        load_enrichment_cache(enrichment_path)
        if (not can_load and enrichment_path is not None)
        else None
    )

    records: list[dict] = []

    def _eval_with_index(idx: VisualIndex, active_caller: AnswerCaller | None) -> None:
        """使用构建好的索引逐题评测并收集明细。

        参数：
            idx：待评测的 VisualIndex 实例。
            active_caller：实际传入 evaluate_single_question 的回答调用器或 None。
        """
        for q in questions:
            records.append(
                evaluate_single_question(
                    q,
                    idx,
                    k=k,
                    top_k=top_k,
                    max_parents=max_parents,
                    max_images=max_images,
                    caller=active_caller,
                )
            )

    if use_vector:
        from dotenv import dotenv_values
        from openai import OpenAI
        from .vector_search import BailianEmbeddings

        config = dotenv_values(env_file, encoding="utf-8-sig", interpolate=False)
        emb_key, emb_url = config.get("DASHSCOPE_API_KEY"), config.get("DASHSCOPE_BASE_URL")
        if not emb_key or not emb_url:
            raise ValueError("向量检索需要 DASHSCOPE_API_KEY 和 DASHSCOPE_BASE_URL。")
        with OpenAI(api_key=emb_key, base_url=emb_url, timeout=60.0, max_retries=0) as emb_client:
            embeddings = BailianEmbeddings(emb_client)
            if can_load:
                index = VisualIndex.load(index_dir, document, embeddings)
            else:
                parents, children = build_parent_child(document, resolved_paper_id)
                index = VisualIndex(
                    resolved_paper_id,
                    document,
                    embeddings,
                    text_children=children,
                    parents=parents,
                    enriched_summaries=enriched,
                )
                if index_dir is not None:
                    index.save(index_dir)
            if with_answer and caller is None:
                vlm_key, vlm_url, vlm_model = _resolve_vlm_config(env_file)
                with OpenAI(api_key=vlm_key, base_url=vlm_url, timeout=120.0, max_retries=0) as vlm_client:
                    _eval_with_index(index, make_vlm_answerer(vlm_client, vlm_model))
            else:
                _eval_with_index(index, caller if with_answer else None)
    else:
        if can_load:
            index = VisualIndex.load(index_dir, document)
        else:
            parents, children = build_parent_child(document, resolved_paper_id)
            index = VisualIndex(
                resolved_paper_id,
                document,
                text_children=children,
                parents=parents,
                enriched_summaries=enriched,
            )
            if index_dir is not None:
                index.save(index_dir)
        if with_answer and caller is None:
            from openai import OpenAI

            vlm_key, vlm_url, vlm_model = _resolve_vlm_config(env_file)
            with OpenAI(api_key=vlm_key, base_url=vlm_url, timeout=120.0, max_retries=0) as vlm_client:
                _eval_with_index(index, make_vlm_answerer(vlm_client, vlm_model))
        else:
            _eval_with_index(index, caller if with_answer else None)

    summary = summarize_results(records)
    return {
        "dataset_name": dataset.get("dataset_name", dataset_path.stem),
        "mode": _mode_label(use_vector, enrichment_path is not None),
        "params": {"k": k, "top_k": top_k, "max_parents": max_parents, "max_images": max_images},
        "summary": summary,
        "results": records,
    }


def run_suite_evaluation(
    suite_path: Path,
    *,
    base_dir: Path | None = None,
    index_root: Path | None = None,
    use_vector: bool = False,
    env_file: Path = Path(".env"),
    k: int = 12,
    top_k: int = 6,
    max_parents: int = 2,
    max_images: int = 4,
    with_answer: bool = False,
    caller: AnswerCaller | None = None,
) -> dict:
    """运行多篇论文组成的评测套件，并将所有逐题结果汇总为统一报告。

    参数：
        suite_path：多论文套件 JSON 路径，包含 suite_name 与 papers 列表。
        base_dir：解析套件中相对路径的基准目录；默认使用当前工作目录。
        index_root：可选的索引根目录；传入时按 <index_root>/<paper_id> 持久化复用各篇索引。
        use_vector：是否启用百炼向量混合检索，默认 False。
        env_file：.env 配置文件路径。
        k：各检索通道候选上限，默认 12。
        top_k：最终入选证据上限，默认 6。
        max_parents：最多展开的不重复父块数，默认 2。
        max_images：单轮最多发送裁图数，默认 4。
        with_answer：是否调用多模态回答模型并校验引用，默认 False。
        caller：可选外部注入的回答函数（用于离线单测）。
    """
    suite = json.loads(suite_path.read_text(encoding="utf-8-sig"))
    root = (base_dir or Path.cwd()).resolve()
    all_records: list[dict] = []
    any_enrichment = False

    for entry in suite["papers"]:
        ds_path = (root / entry["dataset"]).resolve()
        mineru_dir = (root / entry["mineru_dir"]).resolve()
        paper_id = entry.get("paper_id") or mineru_dir.name
        enrich_path = (root / entry["enrichment"]).resolve() if entry.get("enrichment") else None
        if enrich_path is not None:
            any_enrichment = True
        idx_dir = (index_root / paper_id) if index_root is not None else None

        sub_report = run_evaluation(
            ds_path,
            mineru_dir,
            paper_id=paper_id,
            index_dir=idx_dir,
            use_vector=use_vector,
            enrichment_path=enrich_path,
            env_file=env_file,
            k=k,
            top_k=top_k,
            max_parents=max_parents,
            max_images=max_images,
            with_answer=with_answer,
            caller=caller,
        )
        all_records.extend(sub_report["results"])

    return {
        "dataset_name": suite.get("suite_name", suite_path.stem),
        "mode": _mode_label(use_vector, any_enrichment),
        "params": {"k": k, "top_k": top_k, "max_parents": max_parents, "max_images": max_images},
        "summary": summarize_results(all_records),
        "results": all_records,
    }


def _format_pct(val: float | None) -> str:
    """将 0~1 比例格式化为百分比字符串；None 时显示 N/A。

    参数：
        val：0~1 之间的浮点数或 None。
    """
    return f"{val * 100:5.1f}%" if val is not None else "  N/A "


def print_report_table(report: dict) -> None:
    """向标准输出打印清晰的评测指标汇总表（总览、按类别及按论文分项）。

    参数：
        report：run_evaluation() 或 run_suite_evaluation() 返回的完整报告字典。
    """
    s = report["summary"]
    top_k = report["params"]["top_k"]
    mrr_total = f"{s['mrr']:.4f}" if s["mrr"] is not None else "N/A"
    avg_img_total = f"{s['avg_sent_images']:.2f}" if s["avg_sent_images"] is not None else "N/A"
    print(f"\n=== RAG 评测报告 ({report['dataset_name']} | 模式: {report['mode']}) ===")
    print(
        f"总题数: {s['total_questions']} | 可回答: {s['answerable_count']} "
        f"| 对象题: {s['object_question_count']} | 负样本: {s['unanswerable_count']}"
    )
    print(
        f"Hit@{top_k}: {_format_pct(s['hit_at_k'])} | "
        f"MRR: {mrr_total} | "
        f"Object Hit@{top_k}: {_format_pct(s['object_hit_at_k'])} "
        f"(直接 {s['direct_object_hit_count']} / 顺藤摸瓜 {s['related_object_hit_count']}) | "
        f"Avg Sent Images: {avg_img_total}"
    )
    if s["citation_ok_rate"] is not None:
        print(f"Citation OK Rate: {_format_pct(s['citation_ok_rate'])}")

    print("\n分类别明细:")
    print(f"{'Category':22s} | {'N':>3s} | {'Hit@K':>6s} | {'MRR':>6s} | {'ObjHit':>6s} | {'AvgImg':>6s}")
    print("-" * 64)
    for cat, stats in s["by_category"].items():
        mrr_str = f"{stats['mrr']:.4f}" if stats["mrr"] is not None else "  N/A "
        img_str = f"{stats['avg_sent_images']:6.2f}" if stats["avg_sent_images"] is not None else "  N/A "
        print(
            f"{cat:22s} | {stats['count']:3d} | {_format_pct(stats['hit_at_k'])} | "
            f"{mrr_str} | {_format_pct(stats['object_hit_at_k'])} | {img_str}"
        )

    if len(s.get("by_paper", {})) > 1:
        print("\n分论文明细:")
        print(f"{'Paper ID':32s} | {'N':>3s} | {'Hit@K':>6s} | {'MRR':>6s} | {'ObjHit':>6s} | {'AvgImg':>6s}")
        print("-" * 74)
        for pid, stats in s["by_paper"].items():
            mrr_str = f"{stats['mrr']:.4f}" if stats["mrr"] is not None else "  N/A "
            img_str = f"{stats['avg_sent_images']:6.2f}" if stats["avg_sent_images"] is not None else "  N/A "
            print(
                f"{pid[:32]:32s} | {stats['count']:3d} | {_format_pct(stats['hit_at_k'])} | "
                f"{mrr_str} | {_format_pct(stats['object_hit_at_k'])} | {img_str}"
            )


def main() -> None:
    """命令行入口：支持单篇评测（--dataset + --mineru）或多篇套件评测（--suite）。"""
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--dataset", type=Path, help="单篇 Golden Eval Dataset JSON 路径")
    mode.add_argument("--suite", type=Path, help="多篇论文评测套件 JSON 路径")
    parser.add_argument("--mineru", type=Path, help="已解包的 MinerU 结果目录（与 --dataset 配合使用）")
    parser.add_argument("--paper-id", help="论文标识，默认使用结果目录名")
    parser.add_argument("--index-dir", type=Path, help="本地索引持久化目录（套件模式下作为索引根目录）")
    parser.add_argument("--vector", action="store_true", help="启用百炼向量混合检索，可能计费")
    parser.add_argument("--enrichment", type=Path, help="可选对象语义增强缓存 JSON（单篇模式）")
    parser.add_argument("--env-file", type=Path, default=Path(".env"), help="模型配置文件路径，不输出内容")
    parser.add_argument("--k", type=int, default=12, help="各召回通道候选上限（默认 12）")
    parser.add_argument("--top-k", type=int, default=6, help="入选证据上限（默认 6）")
    parser.add_argument("--max-parents", type=int, default=2, help="最多展开父块数（默认 2）")
    parser.add_argument("--max-images", type=int, default=4, help="单轮最多附带裁图数（默认 4）")
    parser.add_argument("--with-answer", action="store_true", help="同时调用回答模型评估引用合法率，可能计费")
    parser.add_argument("--output", type=Path, help="可选的逐题明细 JSON 报告输出路径")
    args = parser.parse_args()

    if args.k < 1 or args.top_k < 1 or args.max_parents < 0 or args.max_images < 0:
        parser.error("--k 和 --top-k 必须为正整数，--max-parents 和 --max-images 不能为负。")
    if args.dataset is not None and args.mineru is None:
        parser.error("使用 --dataset 时必须同时指定 --mineru。")

    if args.vector or args.with_answer:
        print("提示：已启用在线向量或回答模型，将向 .env 配置接口发送请求并可能计费。", file=sys.stderr)

    if args.suite is not None:
        report = run_suite_evaluation(
            args.suite,
            index_root=args.index_dir,
            use_vector=args.vector,
            env_file=args.env_file,
            k=args.k,
            top_k=args.top_k,
            max_parents=args.max_parents,
            max_images=args.max_images,
            with_answer=args.with_answer,
        )
    else:
        report = run_evaluation(
            args.dataset,
            args.mineru,
            paper_id=args.paper_id,
            index_dir=args.index_dir,
            use_vector=args.vector,
            enrichment_path=args.enrichment,
            env_file=args.env_file,
            k=args.k,
            top_k=args.top_k,
            max_parents=args.max_parents,
            max_images=args.max_images,
            with_answer=args.with_answer,
        )

    print_report_table(report)
    if args.output is not None:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"\n逐题明细报告已保存至：{args.output}")


if __name__ == "__main__":
    main()

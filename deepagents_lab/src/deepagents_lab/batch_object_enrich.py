"""批量为评测套件中的全部论文生成并断点续跑 VLM 对象语义增强缓存。"""

import argparse
import json
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from openai import APIError, OpenAI

from .mineru import MinerUDocument
from .object_enrich import _resolve_vlm_config, enrich_objects, make_vlm_summarizer


def _enrich_one_paper(
    paper_id: str,
    mineru_dir: Path,
    cache_path: Path,
    *,
    api_key: str,
    base_url: str,
    model: str,
    window: int = 2,
) -> tuple[str, str]:
    """为单篇论文生成或断点续跑对象语义增强缓存。

    参数：
        paper_id：当前论文标识，用于日志展示。
        mineru_dir：已解包的 MinerU 结果目录。
        cache_path：该论文对应的增强缓存 JSON 输出路径；已存在时跳过已完成对象。
        api_key：从 .env 读取的模型接口密钥，不写入日志。
        base_url：从 .env 读取的模型接口地址。
        model：从 .env 读取的视觉模型 ID。
        window：对象前后各附带的相邻正文块数，默认 2。
    """
    try:
        document = MinerUDocument(mineru_dir)
        with OpenAI(api_key=api_key, base_url=base_url, timeout=90.0, max_retries=0) as client:
            summaries = enrich_objects(
                document,
                cache_path,
                make_vlm_summarizer(client, model),
                window=window,
            )
        return paper_id, f"OK ({len(summaries)} objects -> {cache_path})"
    except (APIError, RuntimeError, ValueError, OSError) as exc:
        return paper_id, f"ERR ({type(exc).__name__}: {exc})"


def main() -> None:
    """命令行入口：按套件 JSON 批量执行对象语义增强，支持断点续跑与并发控制。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--suite",
        type=Path,
        default=Path("evals/corpus_suite_enriched.json"),
        help="包含 papers 与 enrichment 路径的套件 JSON（默认 evals/corpus_suite_enriched.json）",
    )
    parser.add_argument("--env-file", type=Path, default=Path(".env"), help="模型配置文件路径，不输出内容")
    parser.add_argument("--window", type=int, default=2, help="前后各附带的相邻正文块数（默认 2）")
    parser.add_argument("--workers", type=int, default=3, help="并发处理的论文线程数（默认 3）")
    parser.add_argument("--confirm-enrich", action="store_true", help="确认调用 .env 配置的视觉模型并可能计费")
    args = parser.parse_args()

    if not args.confirm_enrich:
        parser.error("批量 VLM 语义增强会产生模型调用费用，请显式传入 --confirm-enrich 确认。")

    try:
        api_key, base_url, model = _resolve_vlm_config(args.env_file)
    except ValueError as error:
        parser.error(str(error))

    suite = json.loads(args.suite.read_text(encoding="utf-8-sig"))
    root = Path.cwd().resolve()
    tasks: list[tuple[str, Path, Path]] = []
    for entry in suite["papers"]:
        paper_id = entry["paper_id"]
        mineru_dir = (root / entry["mineru_dir"]).resolve()
        enrich_rel = entry.get("enrichment")
        if not enrich_rel:
            continue
        cache_path = (root / enrich_rel).resolve()
        tasks.append((paper_id, mineru_dir, cache_path))

    print(f"准备为 {len(tasks)} 篇论文执行/续跑 VLM 语义增强（并发 {max(1, args.workers)}，已完成对象自动跳过）...", flush=True)
    failures: list[tuple[str, str]] = []
    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        futs = [
            pool.submit(
                _enrich_one_paper,
                pid,
                mdir,
                cpath,
                api_key=api_key,
                base_url=base_url,
                model=model,
                window=args.window,
            )
            for pid, mdir, cpath in tasks
        ]
        for fut in as_completed(futs):
            pid, msg = fut.result()
            print(f"[DONE] {pid}: {msg}", flush=True)
            if msg.startswith("ERR"):
                failures.append((pid, msg))

    if failures:
        print("\n以下论文存在未完成对象，可直接重跑本命令断点续传：", file=sys.stderr)
        for pid, msg in failures:
            print(f"  - {pid}: {msg}", file=sys.stderr)
        raise SystemExit(1)
    print("\n全部论文 VLM 对象语义增强缓存已就绪！", flush=True)


if __name__ == "__main__":
    main()

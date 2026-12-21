"""多论文 Zilliz 知识库的命令行入口与 .env 配置加载。"""

from __future__ import annotations

import argparse
from contextlib import ExitStack
import json
from pathlib import Path
import sys
from typing import Any

from langchain_core.embeddings import Embeddings

from .common import DEFAULT_COLLECTION_NAME, DEFAULT_META_DB_NAME
from .knowledge_base import PaperKnowledgeBase


def _match_mineru_dir(index_name: str, corpus_dirs: list[Path]) -> Path | None:
    """在批量迁移时按精确名或编号/年份前缀将索引目录匹配到对应的 MinerU 解包目录。

    参数：
        index_name：单个索引子目录的名称（如 `02_2025_parallel_fusion_cnn_pq`）。
        corpus_dirs：语料根目录下所有候选 MinerU 子目录列表。
    """
    lower_name = index_name.lower()
    for candidate in corpus_dirs:
        if candidate.name.lower() == lower_name:
            return candidate
    parts = lower_name.split("_")
    # 优先尝试 "编号_年份_" 两段前缀（如 09_2025_ / 09_2026_），再退化到单段编号前缀（如 02_ / s01_）。
    prefixes: list[str] = []
    if len(parts) >= 2 and parts[1].isdigit():
        prefixes.append(f"{parts[0]}_{parts[1]}_")
    if parts[0]:
        prefixes.append(f"{parts[0]}_")
    for pref in prefixes:
        matches = [
            candidate
            for candidate in corpus_dirs
            if candidate.name.lower().startswith(pref)
        ]
        if len(matches) == 1:
            return matches[0]
    return None


def load_zilliz_config_from_env(env_file: Path) -> tuple[str | None, str | None]:
    """从项目 .env 文件静默读取 ZILLIZ_URI 与 ZILLIZ_TOKEN（不输出任何密钥内容）。

    参数：
        env_file：项目 `.env` 文件路径。
    """
    if not env_file.is_file():
        return None, None
    from dotenv import dotenv_values

    config = dotenv_values(env_file, encoding="utf-8-sig", interpolate=False)
    uri = config.get("ZILLIZ_URI") or config.get("MILVUS_URI")
    token = config.get("ZILLIZ_TOKEN") or config.get("MILVUS_TOKEN")
    return (uri.strip() if uri else None), (token.strip() if token else None)


def _open_kb_from_args(args: argparse.Namespace) -> PaperKnowledgeBase:
    """根据 CLI 参数或 .env 中的 ZILLIZ_URI / ZILLIZ_TOKEN 构造 PaperKnowledgeBase 实例。

    参数：
        args：argparse 解析后的命令行参数对象。
    """
    env_uri, env_token = load_zilliz_config_from_env(args.env_file)
    zilliz_uri = args.zilliz_uri or env_uri
    zilliz_token = args.zilliz_token or env_token
    if not zilliz_uri:
        raise ValueError(
            "必须通过 --zilliz-uri 或 .env 中的 ZILLIZ_URI 指定 Zilliz Cloud / Milvus 地址。"
        )
    return PaperKnowledgeBase(
        zilliz_uri=zilliz_uri,
        zilliz_token=zilliz_token,
        collection_name=args.collection,
        meta_db_path=args.meta_db,
    )


def _create_embeddings_from_env(
    env_file: Path,
    stack: ExitStack,
) -> Embeddings:
    """从项目 .env 配置构造百炼向量实现并交由 ExitStack 托管客户端生命周期。

    参数：
        env_file：项目 `.env` 文件路径，不输出配置内容。
        stack：外层 ExitStack 上下文管理器。
    """
    from dotenv import dotenv_values
    from openai import OpenAI
    from ..vector_search import BailianEmbeddings

    config = dotenv_values(env_file, encoding="utf-8-sig", interpolate=False)
    api_key = config.get("DASHSCOPE_API_KEY")
    base_url = config.get("DASHSCOPE_BASE_URL")
    if not api_key or not base_url:
        raise ValueError("启用 --vector 需要 .env 中配置 DASHSCOPE_API_KEY 和 DASHSCOPE_BASE_URL。")
    client = stack.enter_context(
        OpenAI(api_key=api_key, base_url=base_url, timeout=60.0, max_retries=0)
    )
    return BailianEmbeddings(client)


def _add_kb_connection_args(subparser: argparse.ArgumentParser) -> None:
    """为子命令注册统一的 Zilliz 连接参数（--zilliz-uri / --zilliz-token / --collection / --meta-db）。

    参数：
        subparser：待添加公共参数的子命令解析器。
    """
    subparser.add_argument(
        "--zilliz-uri",
        help="Zilliz Cloud Endpoint URL 或 Milvus URI（省略时自动读取 .env 中的 ZILLIZ_URI）",
    )
    subparser.add_argument(
        "--zilliz-token",
        help="Zilliz Cloud API Token（省略时自动读取 .env 中的 ZILLIZ_TOKEN）",
    )
    subparser.add_argument(
        "--collection",
        default=DEFAULT_COLLECTION_NAME,
        help=f"Zilliz 集合名称（默认 {DEFAULT_COLLECTION_NAME}）",
    )
    subparser.add_argument(
        "--meta-db",
        type=Path,
        default=Path(DEFAULT_META_DB_NAME),
        help=f"本地 SQLite 元数据路径（默认 {DEFAULT_META_DB_NAME}）",
    )
    subparser.add_argument("--env-file", type=Path, default=Path(".env"), help=".env 配置文件路径")


def _build_cli_parser() -> argparse.ArgumentParser:
    """构建多论文 Zilliz 知识库 CLI 参数解析器。"""
    parser = argparse.ArgumentParser(
        prog="python -m deepagents_lab.zilliz_store",
        description="多论文 Zilliz Cloud + SQLite 知识库管理 CLI（支持入库、零费用迁移、列表、删除与跨论文检索）。",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    # 1) ingest
    ingest_p = subparsers.add_parser("ingest", help="将单篇 MinerU 目录入库到 Zilliz 知识库")
    _add_kb_connection_args(ingest_p)
    ingest_p.add_argument("--mineru", type=Path, required=True, help="已解包的 MinerU 结果目录")
    ingest_p.add_argument("--paper-id", help="论文标识，默认使用 MinerU 目录名")
    ingest_p.add_argument("--enrichment", type=Path, help="可选对象语义增强缓存 JSON")
    ingest_p.add_argument("--vector", action="store_true", help="启用百炼向量计算并写入 Zilliz，可能计费")
    ingest_p.add_argument("--json", action="store_true", help="输出 JSON 格式结果")

    # 2) import-index
    import_p = subparsers.add_parser(
        "import-index",
        help="零 Embedding 费用迁移：将已有 index_meta.json + vectors.json 导入 Zilliz 知识库（支持单篇或批量）",
    )
    _add_kb_connection_args(import_p)
    import_p.add_argument("--index-dir", type=Path, help="单篇迁移：已有索引目录")
    import_p.add_argument("--mineru", type=Path, help="单篇迁移：对应 MinerU 目录")
    import_p.add_argument("--paper-id", help="单篇迁移：论文标识，默认使用索引目录名")
    import_p.add_argument("--indexes-root", type=Path, help="批量迁移：包含多篇索引子目录的根目录")
    import_p.add_argument("--corpus-root", type=Path, help="批量迁移：包含多篇 MinerU 子目录的根目录")
    import_p.add_argument("--json", action="store_true", help="输出 JSON 格式结果")

    # 3) list
    list_p = subparsers.add_parser("list", help="列出知识库中已入库的全部论文")
    _add_kb_connection_args(list_p)
    list_p.add_argument("--json", action="store_true", help="输出 JSON 格式结果")

    # 4) delete
    del_p = subparsers.add_parser("delete", help="从 Zilliz 与本地 SQLite 彻底删除指定论文")
    _add_kb_connection_args(del_p)
    del_p.add_argument("paper_id", help="待删除的论文标识")
    del_p.add_argument("--json", action="store_true", help="输出 JSON 格式结果")

    # 5) search
    search_p = subparsers.add_parser("search", help="执行单篇限定或全库跨论文混合检索")
    _add_kb_connection_args(search_p)
    search_p.add_argument("query", help="自然语言检索问题")
    search_p.add_argument(
        "--paper-id",
        action="append",
        dest="paper_ids",
        help="可选限定论文 ID（可重复指定）；省略时执行全库跨论文检索",
    )
    search_p.add_argument(
        "--kind",
        action="append",
        dest="kinds",
        choices=("text", "figure", "table", "formula"),
        help="可选限定子块类型（可重复指定）",
    )
    search_p.add_argument("--vector", action="store_true", help="启用百炼向量混合检索，可能计费")
    search_p.add_argument("--k", type=int, default=10, help="各召回通道上限（默认 10）")
    search_p.add_argument("--json", action="store_true", help="输出 JSON 格式结果")

    return parser


def main(argv: list[str] | None = None) -> None:
    """多论文 Zilliz 知识库命令行管理入口。

    参数：
        argv：可选命令行参数列表；省略时默认解析 `sys.argv[1:]`。
    """
    parser = _build_cli_parser()
    args = parser.parse_args(argv)

    try:
        with ExitStack() as stack:
            kb = stack.enter_context(_open_kb_from_args(args))

            if args.command == "list":
                papers = kb.list_papers()
                if args.json:
                    print(json.dumps(papers, ensure_ascii=False, indent=2))
                    return
                if not papers:
                    print("知识库暂无已入库论文。")
                    return
                for item in papers:
                    vec_desc = f"dim={item['vector_dim']}" if item["has_vectors"] else "无向量"
                    print(
                        f"{item['paper_id']} | chunks={item['chunk_count']} | "
                        f"parents={item['parent_count']} | objects={item['object_count']} | "
                        f"{vec_desc} | mineru={item['mineru_dir']}"
                    )
                return

            if args.command == "delete":
                deleted = kb.delete_paper(args.paper_id)
                payload = {"paper_id": args.paper_id, "deleted": deleted}
                if args.json:
                    print(json.dumps(payload, ensure_ascii=False, indent=2))
                    return
                print(
                    f"已删除论文 {args.paper_id}。"
                    if deleted
                    else f"知识库中不存在论文 {args.paper_id}。"
                )
                return

            if args.command == "ingest":
                enriched = None
                if args.enrichment is not None:
                    from ..object_enrich import load_enrichment_cache

                    enriched = load_enrichment_cache(args.enrichment)
                embeddings = None
                if args.vector:
                    print("将向配置的百炼接口发送子块文本以生成向量，可能计费。", file=sys.stderr)
                    embeddings = _create_embeddings_from_env(args.env_file, stack)
                paper_id = args.paper_id or args.mineru.resolve().name
                info = kb.ingest_paper(
                    paper_id,
                    args.mineru,
                    embeddings=embeddings,
                    enriched_summaries=enriched,
                )
                if args.json:
                    print(json.dumps(info, ensure_ascii=False, indent=2))
                    return
                print(
                    f"已入库 {info['paper_id']}（chunks={info['chunk_count']}, "
                    f"parents={info['parent_count']}, objects={info['object_count']}, "
                    f"has_vectors={info['has_vectors']}, dim={info['vector_dim']}）。"
                )
                return

            if args.command == "import-index":
                single_mode = args.index_dir is not None or args.mineru is not None
                batch_mode = args.indexes_root is not None or args.corpus_root is not None
                if single_mode == batch_mode:
                    parser.error(
                        "请二选一：单篇迁移（--index-dir 与 --mineru）或批量迁移（--indexes-root 与 --corpus-root）。"
                    )
                if single_mode:
                    if args.index_dir is None or args.mineru is None:
                        parser.error("单篇迁移需要同时提供 --index-dir 与 --mineru。")
                    paper_id = args.paper_id or args.index_dir.resolve().name
                    info = kb.import_from_index_dir(paper_id, args.mineru, args.index_dir)
                    if args.json:
                        print(json.dumps(info, ensure_ascii=False, indent=2))
                        return
                    print(
                        f"零费用迁移完成：{info['paper_id']}（chunks={info['chunk_count']}, "
                        f"has_vectors={info['has_vectors']}, dim={info['vector_dim']}）。"
                    )
                    return

                if args.indexes_root is None or args.corpus_root is None:
                    parser.error("批量迁移需要同时提供 --indexes-root 与 --corpus-root。")
                indexes_root = args.indexes_root.resolve()
                corpus_root = args.corpus_root.resolve()
                corpus_dirs = sorted(p for p in corpus_root.iterdir() if p.is_dir())
                imported: list[dict[str, Any]] = []
                skipped: list[dict[str, str]] = []
                for idx_dir in sorted(p for p in indexes_root.iterdir() if p.is_dir()):
                    if not (idx_dir / "index_meta.json").is_file():
                        continue
                    matched_mineru = _match_mineru_dir(idx_dir.name, corpus_dirs)
                    if matched_mineru is None:
                        skipped.append({"index_dir": idx_dir.name, "reason": "未在 corpus-root 找到匹配的 MinerU 目录"})
                        continue
                    info = kb.import_from_index_dir(idx_dir.name, matched_mineru, idx_dir)
                    imported.append(info)
                summary = {"imported": imported, "skipped": skipped}
                if args.json:
                    print(json.dumps(summary, ensure_ascii=False, indent=2))
                    return
                print(f"批量零费用迁移完成：成功 {len(imported)} 篇，跳过 {len(skipped)} 篇。")
                for item in imported:
                    print(
                        f"  + {item['paper_id']} (chunks={item['chunk_count']}, "
                        f"has_vectors={item['has_vectors']}, dim={item['vector_dim']})"
                    )
                for miss in skipped:
                    print(f"  - 跳过 {miss['index_dir']}：{miss['reason']}")
                return

            if args.command == "search":
                if not args.query.strip() or args.k < 1:
                    parser.error("查询不能为空，且 --k 必须为正整数。")
                embeddings = None
                if args.vector:
                    print("将向配置的百炼接口发送本次查询文本，可能计费。", file=sys.stderr)
                    embeddings = _create_embeddings_from_env(args.env_file, stack)
                hits = kb.search_corpus(
                    args.query,
                    embeddings=embeddings,
                    paper_ids=args.paper_ids,
                    kinds=args.kinds,
                    k=args.k,
                )
                results = [
                    {
                        "rank": rank,
                        "paper_id": doc.metadata.get("paper_id"),
                        "child_id": doc.metadata.get("child_id"),
                        "kind": doc.metadata.get("kind", "text"),
                        "pdf_pages": doc.metadata.get("pdf_pages", []),
                        "rrf_score": round(score, 6),
                        "ranks": ranks,
                        "preview": doc.page_content[:200],
                    }
                    for rank, (doc, score, ranks) in enumerate(hits, start=1)
                ]
                if args.json:
                    print(json.dumps(results, ensure_ascii=False, indent=2))
                    return
                if not results:
                    print("未命中相关内容。")
                    return
                for item in results:
                    pages = ",".join(str(p) for p in item["pdf_pages"])
                    print(
                        f"{item['rank']}. [{item['paper_id']}] {item['child_id']} "
                        f"({item['kind']}, p.{pages}, rrf={item['rrf_score']}, ranks={item['ranks']})"
                    )
                    print(f"   {item['preview'].replace(chr(10), ' ')}")
                return
    except (FileNotFoundError, KeyError, RuntimeError, ValueError) as exc:
        raise SystemExit(f"知识库操作失败：{type(exc).__name__}: {exc}") from None

"""显式调用百炼验证论文检索；不由默认 unittest 发现。"""

import argparse
import json
from pathlib import Path

from dotenv import dotenv_values
from langchain_core.documents import Document
from openai import APIError, OpenAI

from deepagents_lab.bm25_search import BM25Search
from deepagents_lab.parent_chlid import build_parent_child
from deepagents_lab.vector_search import BailianEmbeddings, build_vector_store
from deepagents_lab.hybrid_search import fuse_rrf

# ROOT 锚定项目根目录，不依赖运行脚本时所在的目录。
ROOT = Path(__file__).resolve().parents[1]


def print_hits(label: str, hits: list[tuple[Document, float]]) -> None:
    """输出页码、章节和摘录，供人工对照真实召回结果。

    参数：
        label：检索方式的显示名称。
        hits：按排名排列的子块与分数。
    """
    print(f"\n{label}（{len(hits)} 条）")
    # child 是当前命中的子块；score 只在本路内参考，不直接跨路比较。
    for child, score in hits:
        # meta 是子块元数据；excerpt 是不超过 160 字符的单行摘录。
        meta = child.metadata
        # excerpt 是便于人工验收的单行摘录，不改变索引里的正文。
        excerpt = " ".join(child.page_content.split())[:320]
        print(f"  {score:.3f} | PDF {meta['pdf_pages']} | {meta['section']} | {meta['child_id']}")
        print(f"    {excerpt}")

def print_fused_hits(
    bm25_hits: list[tuple[Document, float]],
    vector_hits: list[tuple[Document, float]],
) -> None:
    """打印融合排名和原文位置，不展开父块。

    参数：
        bm25_hits：按 BM25 名次排列的子块和原始分数。
        vector_hits：按向量检索名次排列的子块和原始分数。
    """
    # fused 是去重后按融合分排序的结果。
    fused = fuse_rrf(bm25_hits, vector_hits)
    print(f"\nRRF（{len(fused)} 条）")
    # child 是原始子块，score 是融合分，ranks 保存各路名次。
    for child, score, ranks in fused:
        # meta 保留子块的原始页码、章节和 ID。
        meta = child.metadata
        print(
            f"  {score:.6f} | BM25={ranks.get('bm25', '—')} "
            f"向量={ranks.get('vector', '—')} | PDF {meta['pdf_pages']} "
            f"| {meta['section']} | {meta['child_id']}"
        )


def replay_fusion() -> None:
    """从本地缓存取真实证据，回放两路名次，不读取 .env。"""
    # sample 是本地解析缓存；result 是读出的 DocMind 响应。
    sample = ROOT / "output/pdf/2022-docmind.json"
    result = json.loads(sample.read_text(encoding="utf-8-sig"))
    # children 是从缓存构建出的子块列表；这里不回查父块。
    _, children = build_parent_child(result, "2022_power_construction")
    # evidence_id 是上次双路验收中共同排第一的真实子块 ID。
    evidence_id = "2022_power_construction:parent:5:child:0"
    # child 是待匹配的子块；evidence 是匹配到的原文证据。
    evidence = next(
        (child for child in children if child.metadata["child_id"] == evidence_id),
        None,
    )
    if evidence is None:
        raise SystemExit(f"回放失败：当前缓存未构建出证据子块 {evidence_id}")

    # placeholders 是模拟命中；label 用于区分共享和独有的条目。
    placeholders = {
        label: Document(
            page_content=f"回放占位：{label}",
            metadata={
                "child_id": f"replay:{label}",
                "pdf_pages": [],
                "section": "回放占位",
            },
        )
        for label in ("摘要", "引言", "BM25-A", "BM25-B", "向量-A", "向量-B")
    }
    # bm25_hits 和 vector_hits 按回放名次排列；0.0 不参与融合。
    bm25_hits = [
        (evidence, 0.0),
        (placeholders["摘要"], 0.0),
        (placeholders["引言"], 0.0),
        (placeholders["BM25-A"], 0.0),
        (placeholders["BM25-B"], 0.0),
    ]
    vector_hits = [
        (evidence, 0.0),
        (placeholders["向量-A"], 0.0),
        (placeholders["引言"], 0.0),
        (placeholders["摘要"], 0.0),
        (placeholders["向量-B"], 0.0),
    ]
    print("离线回放：首条为真实子块，其余为排名占位")
    print_fused_hits(bm25_hits, vector_hits)


def main() -> None:
    """按命令行选项回放离线排名，或运行真实双路检索。"""
    # parser 解析命令行；mode 要求两种模式恰好选一个。
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--live", action="store_true", help="发送子块和查询到百炼，可能计费")
    mode.add_argument("--replay", action="store_true", help="离线回放融合排名")
    # args 保存命令行选择的模式；回放不进入读取 .env 的真实请求路径。
    args = parser.parse_args()
    if args.replay:
        replay_fusion()
        return

    # env_path 是项目本地配置；config 不插值，也不修改进程环境。
    env_path = ROOT / ".env"
    config = dotenv_values(env_path, encoding="utf-8-sig", interpolate=False)
    # api_key 用于鉴权，base_url 是已配置地域的百炼兼容接口地址。
    api_key = config.get("DASHSCOPE_API_KEY")
    base_url = config.get("DASHSCOPE_BASE_URL")
    if not api_key or not base_url:
        parser.error("项目根目录 .env 需配置 DASHSCOPE_API_KEY 和 DASHSCOPE_BASE_URL。")

    # sample 是已下载的 JSON，无需再次把 PDF 提交给 DocMind。
    sample = ROOT / "output/pdf/2022-docmind.json"
    if not sample.is_file():
        parser.error(f"缺少本地样本：{sample}")
    # result 是解析响应；parents 是父块存储，children 是两路共用的子块。
    result = json.loads(sample.read_text(encoding="utf-8-sig"))
    parents, children = build_parent_child(result, "2022_power_construction")
    if not children:
        parser.error("样本没有可索引的子块。")

    # query 是用来对照召回的中文问题；bm25_hits 在本地计算，不调用 API。
    query = "应用平台架构由哪些部分组成？"
    bm25_hits = BM25Search(children).search(query, k=5)
    print(f"将向配置的百炼接口发送 {len(children)} 条子块正文和 1 条查询，可能计费。", flush=True)
    try:
        # client 关闭自动重试；store 只在本进程保存，父块和元数据不外发。
        with OpenAI(api_key=api_key, base_url=base_url, timeout=60.0, max_retries=0) as client:
            store = build_vector_store(children, BailianEmbeddings(client))
            # vector_hits 是同一批子块的向量召回结果。
            vector_hits = store.similarity_search_with_score(query, k=5)
    except APIError as error:
        # error 的完整消息可能包含请求信息；只显示异常类型。
        raise SystemExit(f"百炼调用失败：{type(error).__name__}") from None

    # child 是命中的子块，parent 是它回查到的章节上下文，不打印整段父块。
    if not vector_hits:
        raise RuntimeError("样本已建立向量索引，但查询没有返回子块。")
    for child, _ in vector_hits:
        parent, = parents.mget([child.metadata["parent_id"]])
        if child.id != child.metadata["child_id"] or parent is None:
            raise RuntimeError("向量命中的子块 ID 或父块关联不正确。")
    print(f"查询：{query}")
    print_hits("BM25", bm25_hits)
    print_hits("向量", vector_hits)
    print_fused_hits(bm25_hits, vector_hits)


if __name__ == "__main__":
    main()

"""按子块 ID 融合 BM25 和向量检索排名。"""

from langchain_core.documents import Document
from langchain_core.stores import InMemoryStore
from langchain_core.vectorstores import VectorStore

from .bm25_search import BM25Search

def search_hybrid(
    query: str,
    bm25: BM25Search,
    vector_store: VectorStore,
    *,
    k: int = 5,
    bm25_query: str | None = None,
) -> list[tuple[Document, float, dict[str, int]]]:
    """用语义查询与可选 BM25 关键词查询召回两路子块，返回 RRF 排名，不回查父块。

    参数：
        query：用户的自然语言语义查询，传给向量检索（及未指定 `bm25_query` 时的 BM25 检索）。
        bm25：已用论文子块构建好的 BM25 索引。
        vector_store：用同一批子块构建好的向量索引。
        k：每路最多召回的子块数，默认 5；不截断融合结果。
        bm25_query：可选的 BM25 专用关键词查询（例如英文论文下的英文专业术语），为空时回退使用 `query`。
    """
    # bm25_hits 和 vector_hits 分别保留各路的原始排名。
    effective_bm25_query = (bm25_query or "").strip() or query
    bm25_hits = bm25.search(effective_bm25_query, k=k)
    vector_hits = vector_store.similarity_search_with_score(query, k=k)
    return fuse_rrf(bm25_hits, vector_hits)


def fuse_rrf(
    bm25_hits: list[tuple[Document, float]],
    vector_hits: list[tuple[Document, float]],
) -> list[tuple[Document, float, dict[str, int]]]:
    """返回按 RRF 分数排序的原始子块、融合分数和各路名次。

    参数：
        bm25_hits：BM25 已按排名返回的子块和分数列表，允许为空。
        vector_hits：向量检索已按排名返回的子块和分数列表，允许为空。
            两路使用同一批子块，按 metadata 中的 child_id 对齐。
    """
    # documents 保存每个 ID 对应的原始子块，不改写正文和来源元数据。
    documents: dict[str, Document] = {}
    # ranks_by_id 保存各子块在每一路的名次，例如 {"bm25": 1, "vector": 1}。
    ranks_by_id: dict[str, dict[str, int]] = {}

    #暴力两两配对
    # channel 是通道名；hits 是该通道已排好的命中列表。
    for channel, hits in (("bm25", bm25_hits), ("vector", vector_hits)):
        # rank 从 1 开始；child 是命中的子块，原始分数不参与融合。
        for rank, (child, _) in enumerate(hits, start=1):
            # child_id 是两路索引共用的子块标识。
            child_id = child.metadata["child_id"]
            documents.setdefault(child_id, child)
            # 如果同一路意外重复返回一个子块，只保留它首次出现的名次。
            ranks_by_id.setdefault(child_id, {}).setdefault(channel, rank)

    # fused 收集融合结果；ranks 是当前子块的各路名次，score 是融合分数。
    fused = []
    for child_id, ranks in ranks_by_id.items():
        #倒数排名融合
        score = sum(1 / (60 + rank) for rank in ranks.values())
        fused.append((documents[child_id], score, ranks))

    # item 是一条融合结果；同分时按 child_id 排序，保证结果可复现。
    fused.sort(key=lambda item: (-item[1], item[0].metadata["child_id"]))
    return fused


def fetch_parent_contexts(
    parents: InMemoryStore,
    selected_children: list[Document],
) -> list[tuple[str, Document]]:
    """按子块首次命中的顺序批量回查父块，不改动子块正文或来源。

    参数：
        parents：与子块同一次构建生成的父块存储，以 parent_id 为键。
        selected_children：调用方按融合排名选出的待补读子块；为空时不读取。

    返回：
        去重后的 (parent_id, 父块) 列表。父块缺失时抛出 KeyError。
    """
    # parent_ids 是按首次命中顺序去重后的父块 ID；child 是待补读子块。
    parent_ids = list(dict.fromkeys(
        child.metadata["parent_id"] for child in selected_children
    ))
    if not parent_ids:
        return []

    # contexts 收集带 ID 的父块；parent_id 是存储键，parent 是对应的原始父块。
    contexts: list[tuple[str, Document]] = []
    for parent_id, parent in zip(parent_ids, parents.mget(parent_ids)):
        if parent is None:
            raise KeyError(f"找不到父块：{parent_id}")
        contexts.append((parent_id, parent))
    return contexts
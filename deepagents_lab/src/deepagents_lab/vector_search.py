"""百炼向量适配器与离线内存向量库。

说明：
- `BailianEmbeddings` 为 Zilliz 产品主路径与离线向量化共用的核心适配器；
- `build_vector_store`（基于 `InMemoryVectorStore`）仅用于离线单元测试与本地对照，不用于线上产品路径。
"""

from langchain_core.documents import Document
from langchain_core.embeddings import Embeddings
from langchain_core.vectorstores import InMemoryVectorStore
from openai import OpenAI


# EMBEDDING_MODEL 是百炼兼容接口使用的文本向量模型 ID。
EMBEDDING_MODEL = "text-embedding-v4"
# EMBEDDING_DIMENSIONS 是每个向量的维数，建索引和查询必须一致。
EMBEDDING_DIMENSIONS = 1024
# EMBEDDING_BATCH_SIZE 是一次请求最多发送的文本条数。
EMBEDDING_BATCH_SIZE = 10


class BailianEmbeddings(Embeddings):
    """把百炼的 OpenAI 兼容向量接口适配为 LangChain Embeddings。"""

    def __init__(self, client: OpenAI) -> None:
        """保存外部创建的客户端。

        参数：
            client：已配置百炼 API Key 和对应地域地址的 OpenAI 客户端。
                客户端的生命周期由调用方管理。
        """
        self._client = client

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        """分批向量化正文，返回顺序与输入一致的向量列表。

        参数：
            texts：待向量化的正文字符串列表，不含来源元数据。
                空列表不会触发 API 请求。
        """
        # vectors 按输入顺序累计所有批次的向量。
        vectors: list[list[float]] = []

        # start 是当前批次在 texts 中从 0 开始的起点。
        for start in range(0, len(texts), EMBEDDING_BATCH_SIZE):
            # batch 是这次请求发送的正文切片，最后一批可以不足 10 条。
            batch = texts[start:start + EMBEDDING_BATCH_SIZE]
            # response 是百炼返回的本批次向量响应。
            response = self._client.embeddings.create(
                model=EMBEDDING_MODEL,
                input=batch,
                dimensions=EMBEDDING_DIMENSIONS,
                encoding_format="float",
            )

            # item 是一条向量结果；item.index 是它在本批输入中的位置。
            # items 按该位置排序，避免把向量错误地绑定到其他子块。
            items = sorted(response.data, key=lambda item: item.index)
            if [item.index for item in items] != list(range(len(batch))):
                raise RuntimeError(f"向量响应缺项或索引重复：批次起点 {start}")
            if any(len(item.embedding) != EMBEDDING_DIMENSIONS for item in items):
                raise RuntimeError(f"向量维数不正确：批次起点 {start}")

            vectors.extend(item.embedding for item in items)

        return vectors

    def embed_query(self, text: str) -> list[float]:
        """用与正文相同的模型和维数向量化一条查询。

        参数：
            text：用户本轮的查询文本。
        """
        return self.embed_documents([text])[0]

# 用于本地进行测试的
def build_vector_store(
    children: list[Document], embeddings: Embeddings
) -> InMemoryVectorStore:
    """为已经切好的子块建立内存向量索引，不重新分块。

    参数：
        children：父子块流程产出的 Document 列表，每条都须有唯一 child_id。
        embeddings：向量化实现；可以用百炼适配器，也可以用离线替身测试。
    """
    # child 是一条原始子块；child_ids 用同一顺序收集索引键。
    child_ids = [child.metadata["child_id"] for child in children]
    if len(child_ids) != len(set(child_ids)):
        raise ValueError("child_id 重复，不能建立向量索引。")

    # store 保存在本进程内。写入 ID 使用现有 child_id，不另行编号。相当于轻量级向量数据库
    store = InMemoryVectorStore(embedding=embeddings)
    if children:
        store.add_documents(children, ids=child_ids)
    return store

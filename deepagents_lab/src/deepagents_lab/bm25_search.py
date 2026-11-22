"""对已构建的论文子块做离线英文关键词检索。"""

import re

from langchain_core.documents import Document
from rank_bm25 import BM25Okapi
import jieba

def _tokenize(text: str) -> list[str]:
    """对正文和查询使用同一套中英文分词规则。

    参数：
        text：待分词的子块正文或用户查询；不会修改原始文本。
    """
    # parts 是按原顺序提取的连续英文数字片段和中文片段，跳过标点与空白。
    parts = re.findall(r"[a-z0-9]+|[\u4e00-\u9fff]+", text.casefold())
    # tokens 是 BM25 使用的词元列表，保留重复词供词频计算。
    tokens: list[str] = []
    # part 是一个连续片段：英文数字沿用原规则，中文交给 jieba 分词。
    for part in parts:
        if part.isascii():
            tokens.append(part)
        else:
            tokens.extend(jieba.lcut(part))

    return tokens


class BM25Search:
    """为一批子块建立内存索引，不索引或自动展开父块。"""

    def __init__(self, children: list[Document]) -> None:
        self._children = list(children)
        # 对每条子块正文分词，构建 BM25 语料库；同时缓存每条的词集合用于快速过滤零命中。
        corpus = [_tokenize(child.page_content) for child in self._children]
        self._terms = [set(tokens) for tokens in corpus]
        self._index = BM25Okapi(corpus) if any(corpus) else None

    def search(self, query: str, k: int = 3) -> list[tuple[Document, float]]:
        """返回至多 k 条命中；没有匹配词时返回空列表。"""
        # 查询词去重并保持原序，避免重复词放大得分。
        terms = list(dict.fromkeys(_tokenize(query)))
        if self._index is None or not terms or k <= 0:
            return []

        scores = self._index.get_scores(terms)
        query_terms = set(terms)
        # 只保留至少命中 1 个查询词的子块（避免 BM25 对完全不相关文档返回 0 分占位）。
        matched = [
            i for i, tokens in enumerate(self._terms)
            if not query_terms.isdisjoint(tokens)
        ]
        # 按 BM25 分数从高到低排序，截取前 k 条。
        matched.sort(key=lambda i: -scores[i])

        return [(self._children[i], float(scores[i])) for i in matched[:k]]
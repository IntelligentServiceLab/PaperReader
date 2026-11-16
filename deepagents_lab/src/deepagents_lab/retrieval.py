import json
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path


@dataclass
class RetrievalRequest:
    query: str
    exact_terms: list[str] = field(default_factory=list)
    preferred_pages: list[int] = field(default_factory=list)
    top_k: int = 5
    keywords: list[str] = field(default_factory=list)

    def __post_init__(self):
        if not isinstance(self.query, str) or not self.query.strip():
            raise ValueError("query 必须是非空字符串")

        if (
            not isinstance(self.exact_terms, list)
            or any(
                not isinstance(term, str) or not term.strip()
                for term in self.exact_terms
            )
        ):
            raise ValueError("exact_terms 必须是非空字符串组成的列表")

        if (
            not isinstance(self.preferred_pages, list)
            or any(
                type(page) is not int or page < 1
                for page in self.preferred_pages
            )
        ):
            raise ValueError("preferred_pages 必须是正整数列表")

        if type(self.top_k) is not int or not 1 <= self.top_k <= 10:
            raise ValueError("top_k 必须是 1 到 10 的整数")

        if (
            not isinstance(self.keywords, list)
            or any(
                not isinstance(word, str) or not word.strip()
                for word in self.keywords
            )
        ):
            raise ValueError("keywords 必须是非空字符串组成的列表")

        self.query = self.query.strip()
        
        self.exact_terms = list(dict.fromkeys(
            term.strip() for term in self.exact_terms
        ))

        self.preferred_pages = list(dict.fromkeys(
            self.preferred_pages
        ))

        self.keywords = list(dict.fromkeys(
            word.strip() for word in self.keywords
        ))

@dataclass
class IndexedEvidence:
    evidence: dict
    search_text: str


@dataclass
class PaperIndex:
    paper_id: str
    entries: list[IndexedEvidence]


SUBSCRIPT_DIGITS = str.maketrans(
    "₀₁₂₃₄₅₆₇₈₉",
    "0123456789",
)


def normalize_search_text(text: str) -> str:
    """生成检索副本，不作为原文或公式转录使用。"""
    text = unicodedata.normalize("NFC", text)
    text = text.translate(SUBSCRIPT_DIGITS)

    # 合并连续空白，避免换行、制表符影响普通短语匹配。
    return " ".join(text.split())


def load_paper_index(
    import_dir: Path,
    paper_id: str,
) -> PaperIndex:
    """从导入证据建立内存索引，不写回文件。"""
    evidence_path = import_dir / "evidence.json"
    spans = json.loads(
        evidence_path.read_text(encoding="utf-8")
    )

    if not isinstance(spans, list):
        raise ValueError("evidence.json 必须是列表")

    entries = []
    seen_ids = set()

    for span in spans:
        if span["paper_id"] != paper_id:
            raise ValueError("证据不属于当前论文")

        if span["id"] in seen_ids:
            raise ValueError(f"证据 ID 重复：{span['id']}")

        raw_text = span["text_layer"]["content"]

        if not isinstance(raw_text, str):
            raise ValueError("证据文本必须是字符串")

        entries.append(
            IndexedEvidence(
                evidence=span,
                search_text=normalize_search_text(raw_text),
            )
        )
        seen_ids.add(span["id"])

    return PaperIndex(
        paper_id=paper_id,
        entries=entries,
    )
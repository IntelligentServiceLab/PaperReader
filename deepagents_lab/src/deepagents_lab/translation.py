"""基于 MinerU 结构化块的论文全文翻译引擎（SQLite WAL 缓存、占位符保护、术语表与 P0/P1 优先级调度）。"""

from __future__ import annotations

from collections.abc import Callable
from concurrent.futures import Future, ThreadPoolExecutor
from datetime import datetime, timezone
import hashlib
import heapq
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import sqlite3
import threading
from typing import Any

from openai import OpenAI

from .llm_compat import create_chat_completion_compat
from .mineru import MinerUDocument

# ---------------------------------------------------------------------------
# 类型与常量
# ---------------------------------------------------------------------------

TranslationLLM = Callable[[list[dict[str, str]]], tuple[str, dict[str, Any]]]

_BATCH_CHAR_LIMIT = 1800
_MAX_WORKERS = 2

_MATH_PATTERNS = re.compile(
    r"(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|(?<!\\)\$(?:\\.|[^$\n])+?\$)"
)
_CITE_PATTERN = re.compile(r"\[\s*\d+(?:\s*[-–—,，]\s*\d+)*\s*\]")
_PLACEHOLDER_PATTERN = re.compile(r"<<(?:MATH|CITE)_\d+>>")
_ASCII_LETTER_RE = re.compile(r"[A-Za-z]")
_CJK_CHAR_RE = re.compile(r"[\u4e00-\u9fff]")
_JSON_FENCE_RE = re.compile(r"```(?:json)?\s*([\[{][\s\S]*?[\]}])\s*```")
_HTML_TAG_RE = re.compile(r"<[^>]+>")
_URL_RE = re.compile(r"(?:https?://|www\.)\S+", re.IGNORECASE)
_EMAIL_RE = re.compile(r"\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b")
_DOI_RE = re.compile(r"\b10\.\d{4,9}/\S+\b", re.IGNORECASE)
_AFFIL_MARKER_RE = re.compile(
    r"(?:(?<=\s)|(?<=,))(?:[a-z](?:\s*,\s*[a-z])*(?:\s*,\s*\*)?|\d+(?:\s*,\s*\d+)*(?:\s*,\s*\*)?|[*†‡§¶#]+)(?=[\s,;]|$)"
)
_AUTHOR_CONNECTORS = {
    "and", "et", "al", "al.", "de", "del", "della", "van", "von", "der", "da", "di", "la", "le",
}
_PROSE_STOPWORDS = {
    "the", "of", "in", "to", "for", "with", "on", "by", "as", "is", "are", "was", "were",
    "we", "our", "this", "that", "these", "those", "be", "from", "at", "an", "can", "will",
    "propose", "method", "model", "paper", "results", "table", "figure", "section",
    "abstract", "introduction", "keywords", "learning", "network", "graph", "using", "based",
}
_NAME_TOKEN_RE = re.compile(r"^[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ.'’\-]*$")
_METADATA_LABELS_RE = re.compile(
    r"\b(?:e-?mail(?:\s+address(?:es)?)?|doi|url|orcid|arxiv|issn|isbn|journal\s+homepage|homepage|correspondence|corresponding\s+author|github|code)\b",
    re.IGNORECASE,
)
_FFFD_REPAIR_INSTRUCTION = (
    "若原文出现 PDF 字体缺失导致的乱码字符 `\ufffd`（），请结合同段上下文与 "
    "`math_placeholders_readonly` 中的公式符号推断并还原为正确的数学符号（如 `$\\mathbf{D}$`、`$\\mathbf{A}$`），"
    "切勿在译文中保留 `\ufffd`（）；若确实无法推断，请用通顺中文自然衔接。"
)
_ABNORMAL_MATH_REPAIR_INSTRUCTION = (
    "原文中未被替换为 `<<MATH_*>>` 而直接保留的 LaTeX 公式属于检测出的异常/损坏公式"
    "（可能含嵌套 `\\(`/`\\)`、悬空下标 `_`/`^`、括号不配对或乱码），"
    "请先将其修正为语法合法的 LaTeX 公式（保留 `$...$` 或 `$$...$$` 定界符）再输出到译文中；"
    "所有 `<<MATH_*>>` 与 `<<CITE_*>>` 占位符仍须原样保留。"
)
_NESTED_MATH_DELIMITER_RE = re.compile(r"(?:^|[^\\])(?:\\\(|\\\)|\\\[|\\\]|\$)")
_DANGLING_SCRIPT_RE = re.compile(r"(?:^|[^\\])[_^]+(?=\s*(?:$|[)}\]]))")
_ENV_TAG_RE = re.compile(r"(?:^|[^\\])\\(begin|end)\{([a-zA-Z*]+)\}")

_TRANSLATE_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS translation_meta (
    target_lang TEXT PRIMARY KEY,
    content_list_sha256 TEXT NOT NULL,
    source_lang TEXT NOT NULL DEFAULT '',
    glossary_json TEXT NOT NULL DEFAULT '{}',
    model_name TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS translation_pages (
    target_lang TEXT NOT NULL,
    pdf_page INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'idle',
    error TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (target_lang, pdf_page)
);

CREATE TABLE IF NOT EXISTS translation_blocks (
    target_lang TEXT NOT NULL,
    block_id TEXT NOT NULL,
    pdf_page INTEGER NOT NULL,
    block_index INTEGER NOT NULL,
    block_type TEXT NOT NULL,
    text_level INTEGER NOT NULL DEFAULT 0,
    bbox_json TEXT NOT NULL DEFAULT '[]',
    source_text TEXT NOT NULL DEFAULT '',
    translated_text TEXT NOT NULL DEFAULT '',
    img_path TEXT NOT NULL DEFAULT '',
    table_html TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (target_lang, block_id)
);

CREATE INDEX IF NOT EXISTS idx_trans_blocks_page
    ON translation_blocks (target_lang, pdf_page, block_index);
"""


def _utc_now() -> str:
    """生成 ISO-8601 UTC 时间戳字符串。"""
    return datetime.now(timezone.utc).isoformat()


def _compute_content_list_sha256(directory: Path) -> str:
    """计算 MinerU 目录中唯一 `*_content_list_v2.json` 文件的 SHA-256 摘要。

    参数：
        directory：已解包的 MinerU 结果根目录。
    """
    listings = list(directory.resolve().glob("*_content_list_v2.json"))
    if len(listings) != 1:
        raise ValueError("结果目录应包含唯一的 *_content_list_v2.json。")
    return hashlib.sha256(listings[0].read_bytes()).hexdigest()


def _parse_json_payload(raw_text: str) -> Any:
    """从模型返回文本中稳健解析 JSON 对象或数组，兼容 Markdown 代码块包裹。

    参数：
        raw_text：模型返回的原始文本字符串。
    """
    text = (raw_text or "").strip()
    if not text:
        raise ValueError("模型返回了空 JSON。")
    fenced = _JSON_FENCE_RE.search(text)
    if fenced:
        text = fenced.group(1).strip()
    else:
        obj_start = text.find("{")
        arr_start = text.find("[")
        candidates = [idx for idx in (obj_start, arr_start) if idx != -1]
        if candidates:
            start = min(candidates)
            end_char = "}" if text[start] == "{" else "]"
            end = text.rfind(end_char)
            if end > start:
                text = text[start : end + 1]
    return json.loads(text)


# ---------------------------------------------------------------------------
# 公式与引用占位符保护 + 表格 HTML 文本提取
# ---------------------------------------------------------------------------


def _is_abnormal_latex_formula(raw_formula: str) -> bool:
    """判断单个提取出的 LaTeX 公式片段是否存在明显语法异常或 OCR 损坏。

    参数：
        raw_formula：包含外层 `$...$`、`$$...$$`、`\\(...\\)` 或 `\\[...\\]` 的公式字符串。
    """
    s = (raw_formula or "").strip()
    if not s:
        return True
    if "\ufffd" in s:
        return True

    if s.startswith("$$") and s.endswith("$$") and len(s) >= 4:
        expr = s[2:-2]
    elif s.startswith("\\[") and s.endswith("\\]") and len(s) >= 4:
        expr = s[2:-2]
    elif s.startswith("\\(") and s.endswith("\\)") and len(s) >= 4:
        expr = s[2:-2]
    elif s.startswith("$") and s.endswith("$") and len(s) >= 2:
        expr = s[1:-1]
    else:
        return True

    expr = expr.strip()
    if not expr:
        return True
    if _NESTED_MATH_DELIMITER_RE.search(expr):
        return True
    if _DANGLING_SCRIPT_RE.search(expr):
        return True

    # 检查未转义的花括号 `{` / `}` 是否配对
    brace_depth = 0
    i = 0
    while i < len(expr):
        ch = expr[i]
        if ch == "\\":
            i += 2
            continue
        if ch == "{":
            brace_depth += 1
        elif ch == "}":
            brace_depth -= 1
            if brace_depth < 0:
                return True
        i += 1
    if brace_depth != 0:
        return True

    # 检查 \begin{env} / \end{env} 是否配对
    env_stack: list[str] = []
    for match in _ENV_TAG_RE.finditer(expr):
        kind, name = match.group(1), match.group(2)
        if kind == "begin":
            env_stack.append(name)
        elif env_stack and env_stack[-1] == name:
            env_stack.pop()
        else:
            return True
    return bool(env_stack)


def protect_placeholders(
    text: str,
    *,
    keep_abnormal_math: bool = False,
) -> tuple[str, dict[str, str]]:
    """将文本中的 LaTeX 公式与文献引用标记替换为不可译占位符以防翻译破坏。

    参数：
        text：待保护的原始文本。
        keep_abnormal_math：为 True 时，仅将合法公式替换为 `<<MATH_*>>`，
            疑似损坏的异常公式直接保留原文交由 LLM 顺带修正。

    返回：
        二元组 `(protected_text, placeholder_map)`，其中 `placeholder_map` 用于无损还原。
    """
    if not text:
        return "", {}
    mapping: dict[str, str] = {}
    math_idx = 0
    cite_idx = 0

    def _replace_math(match: re.Match[str]) -> str:
        nonlocal math_idx
        raw_formula = match.group(0)
        if keep_abnormal_math and _is_abnormal_latex_formula(raw_formula):
            return raw_formula
        token = f"<<MATH_{math_idx}>>"
        math_idx += 1
        mapping[token] = raw_formula
        return token

    def _replace_cite(match: re.Match[str]) -> str:
        nonlocal cite_idx
        token = f"<<CITE_{cite_idx}>>"
        cite_idx += 1
        mapping[token] = match.group(0)
        return token

    protected = _MATH_PATTERNS.sub(_replace_math, text)
    protected = _CITE_PATTERN.sub(_replace_cite, protected)
    return protected, mapping


def restore_placeholders(text: str, placeholder_map: dict[str, str]) -> str:
    """按占位符映射将翻译结果中的 `<<MATH_*>>` 与 `<<CITE_*>>` 无损还原为原文。

    参数：
        text：模型翻译后的文本。
        placeholder_map：`protect_placeholders()` 返回的占位符映射字典。
    """
    if not text or not placeholder_map:
        return text or ""
    restored = text
    for token, original in placeholder_map.items():
        restored = restored.replace(token, original)
    return restored


def _strip_math_and_cites(text: str) -> str:
    """剥离数学公式、占位符与文献引用标记，仅保留用于语种检测的散文文本。"""
    cleaned = _PLACEHOLDER_PATTERN.sub(" ", text or "")
    cleaned = _MATH_PATTERNS.sub(" ", cleaned)
    cleaned = _CITE_PATTERN.sub(" ", cleaned)
    return cleaned


def _is_passthrough_metadata(source_text: str) -> bool:
    """判断文本块是否为无需译成中文的元数据行（作者名单、纯邮箱/URL/DOI）。

    参数：
        source_text：MinerU 提取的原始块文本。
    """
    raw = (source_text or "").strip()
    if not raw or _CJK_CHAR_RE.search(raw):
        return False

    cleaned = _HTML_TAG_RE.sub(" ", _strip_math_and_cites(raw))
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if not cleaned:
        return False

    # 1) 纯 URL / 邮箱 / DOI 元数据行（剥离这些标记与常见标签后剩余英文字母极少）
    if _URL_RE.search(cleaned) or _EMAIL_RE.search(cleaned) or _DOI_RE.search(cleaned):
        rest = _URL_RE.sub(" ", cleaned)
        rest = _EMAIL_RE.sub(" ", rest)
        rest = _DOI_RE.sub(" ", rest)
        rest = _METADATA_LABELS_RE.sub(" ", rest)
        if len(_ASCII_LETTER_RE.findall(rest)) < 15:
            return True

    # 2) 学术论文作者名单行（如 `Lixiang Xu a,b, Hongxiang Cui a, ..., Philip S. Yu e`）
    no_affil = _AFFIL_MARKER_RE.sub(" ", cleaned)
    no_affil = re.sub(r"[*†‡§¶#]+", " ", no_affil)
    normalized = re.sub(r"\s*(?:\band\b|&)\s*", ", ", no_affil)
    segments = [seg.strip(" .") for seg in re.split(r"[,;\n]+", normalized) if seg.strip(" .")]
    if len(segments) >= 2:
        multi_word_names = 0
        for seg in segments:
            words = seg.split()
            if not (1 <= len(words) <= 5):
                return False
            has_proper_name = False
            for w in words:
                low = w.lower()
                if low in _PROSE_STOPWORDS:
                    return False
                if _NAME_TOKEN_RE.match(w):
                    if len(w.rstrip(".")) >= 2:
                        has_proper_name = True
                elif low in _AUTHOR_CONNECTORS:
                    continue
                else:
                    return False
            if not has_proper_name:
                return False
            if len(words) >= 2:
                multi_word_names += 1
        if multi_word_names >= 2:
            return True

    return False


def _is_untranslated_zh(source_text: str, translated_text: str, target_lang: str) -> bool:
    """检测目标语种为中文时，实质性英文段落是否被模型未翻译或原样抄回。

    参数：
        source_text：原始文本。
        translated_text：模型返回的译文文本。
        target_lang：目标翻译语种（如 `"zh-CN"`）。
    """
    if not (translated_text or "").strip():
        return True
    if not (target_lang or "").strip().lower().startswith("zh"):
        return False
    if _is_passthrough_metadata(source_text):
        return False

    src_clean = _strip_math_and_cites(source_text)
    src_ascii = len(_ASCII_LETTER_RE.findall(src_clean))
    src_cjk = len(_CJK_CHAR_RE.findall(src_clean))
    src_nonspace = len(re.sub(r"\s+", "", src_clean))
    src_cjk_ratio = (src_cjk / src_nonspace) if src_nonspace > 0 else 0.0

    if src_ascii >= 25 and src_cjk_ratio < 0.10:
        dst_clean = _strip_math_and_cites(translated_text)
        dst_cjk = len(_CJK_CHAR_RE.findall(dst_clean))
        dst_nonspace = len(re.sub(r"\s+", "", dst_clean))
        dst_cjk_ratio = (dst_cjk / dst_nonspace) if dst_nonspace > 0 else 0.0
        same_as_source = re.sub(r"\s+", "", translated_text) == re.sub(r"\s+", "", source_text)
        if dst_cjk < 4 or dst_cjk_ratio < 0.12 or same_as_source:
            return True

    return False


class _TableTextExtractor(HTMLParser):
    """从 MinerU 表格 HTML 中提取可读单元格文本片段，用于参与翻译。"""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.segments: list[str] = []

    def handle_data(self, data: str) -> None:
        """收集非空文本节点。参数：data 为 HTML 标签内的文本内容。"""
        cleaned = data.strip()
        if cleaned:
            self.segments.append(cleaned)


def _extract_table_readable_text(table_html: str) -> str:
    """提取表格 HTML 中的可读文本（以换行分隔），纯标签或空白时返回空串。

    参数：
        table_html：MinerU 表格块的 HTML 字符串。
    """
    if not table_html or not table_html.strip():
        return ""
    parser = _TableTextExtractor()
    parser.feed(table_html)
    parser.close()
    return " | ".join(parser.segments)


# ---------------------------------------------------------------------------
# 单篇独立 SQLite 缓存存储
# ---------------------------------------------------------------------------


class TranslationStore:
    """管理单篇论文 `<mineru_dir>/translation/cache.sqlite3` 的 WAL 持久化与脏缓存校验。"""

    def __init__(self, db_path: Path) -> None:
        """打开或初始化单篇论文翻译 SQLite 缓存库，开启 WAL 与 busy_timeout。

        参数：
            db_path：目标 SQLite 数据库文件路径（通常为 `<mineru_dir>/translation/cache.sqlite3`）。
        """
        self.db_path = Path(db_path).resolve()
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA journal_mode=WAL;")
        self._conn.execute("PRAGMA busy_timeout=5000;")
        self._conn.executescript(_TRANSLATE_SCHEMA_SQL)
        self._conn.commit()

    def close(self) -> None:
        """关闭底层 SQLite 数据库连接。"""
        with self._lock:
            self._conn.close()

    def __enter__(self) -> "TranslationStore":
        """进入上下文管理器并返回当前存储实例。"""
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        """退出上下文管理器时关闭数据库连接。"""
        self.close()

    def ensure_initialized(self, document: MinerUDocument, target_lang: str) -> dict[str, Any]:
        """校验 `content_list_sha256` 并初始化指定语种的页表与块表；指纹变化时自动清旧重建。

        参数：
            document：当前论文的 `MinerUDocument` 实例。
            target_lang：目标翻译语种（如 `"zh-CN"`）。

        返回：
            当前语种的 `translation_meta` 字典（含解析后的 `glossary`）。
        """
        lang = (target_lang or "zh-CN").strip() or "zh-CN"
        sha256 = _compute_content_list_sha256(document.directory)
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM translation_meta WHERE target_lang = ?",
                (lang,),
            ).fetchone()
            if row is not None and row["content_list_sha256"] == sha256:
                self._backfill_structured_blocks(lang, document)
                self.repair_untranslated_blocks(lang)
                return {
                    "target_lang": row["target_lang"],
                    "content_list_sha256": row["content_list_sha256"],
                    "source_lang": row["source_lang"],
                    "glossary": json.loads(row["glossary_json"] or "{}"),
                    "model_name": row["model_name"],
                    "updated_at": row["updated_at"],
                }

            now = _utc_now()
            pages_seen: dict[int, bool] = {}
            block_rows: list[tuple[Any, ...]] = []

            for idx, block in enumerate(document.blocks):
                block_id = document.block_id(idx)
                pdf_page = int(block.get("page_idx", 0)) + 1
                btype = str(block.get("type") or "text")
                text_level = int(block.get("text_level") or 0)
                bbox_json = json.dumps(block.get("bbox") or [], ensure_ascii=False)
                img_path = str(block.get("img_path") or "")
                table_html = ""
                source_text = ""
                translated_text = ""
                status = "skipped"

                if btype == "text":
                    if text_level > 0:
                        btype = "title"
                    source_text = (block.get("text") or "").strip()
                    if not source_text:
                        status = "skipped"
                    elif btype == "text" and _is_passthrough_metadata(source_text):
                        translated_text = source_text
                        status = "skipped"
                    else:
                        status = "pending"
                elif btype in ("equation", "ref_text", "algorithm", "code"):
                    source_text = (block.get("text") or "").strip()
                    translated_text = source_text
                    status = "skipped"
                elif btype == "image":
                    cap = "\n".join(block.get("image_caption") or []).strip()
                    foot = "\n".join(block.get("image_footnote") or []).strip()
                    source_text = "\n".join(p for p in (cap, foot) if p)
                    status = "pending" if source_text else "skipped"
                elif btype == "table":
                    cap = "\n".join(block.get("table_caption") or []).strip()
                    foot = "\n".join(block.get("table_footnote") or []).strip()
                    table_html = str(block.get("table_body") or "")
                    body_text = _extract_table_readable_text(table_html)
                    source_text = "\n".join(p for p in (cap, body_text, foot) if p)
                    status = "pending" if source_text else "skipped"
                else:
                    source_text = (block.get("text") or "").strip()
                    translated_text = source_text
                    status = "skipped"

                if pdf_page not in pages_seen:
                    pages_seen[pdf_page] = False
                if status == "pending":
                    pages_seen[pdf_page] = True

                block_rows.append(
                    (
                        lang,
                        block_id,
                        pdf_page,
                        idx,
                        btype,
                        text_level,
                        bbox_json,
                        source_text,
                        translated_text,
                        img_path,
                        table_html,
                        status,
                        now,
                    )
                )

            page_rows = [
                (lang, page, "idle" if has_pending else "done", None, now)
                for page, has_pending in sorted(pages_seen.items())
            ]

            with self._conn:
                self._conn.execute("DELETE FROM translation_blocks WHERE target_lang = ?", (lang,))
                self._conn.execute("DELETE FROM translation_pages WHERE target_lang = ?", (lang,))
                self._conn.execute("DELETE FROM translation_meta WHERE target_lang = ?", (lang,))
                self._conn.execute(
                    """
                    INSERT INTO translation_meta (
                        target_lang, content_list_sha256, source_lang, glossary_json, model_name, updated_at
                    ) VALUES (?, ?, '', '{}', '', ?)
                    """,
                    (lang, sha256, now),
                )
                self._conn.executemany(
                    """
                    INSERT INTO translation_pages (target_lang, pdf_page, status, error, updated_at)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    page_rows,
                )
                self._conn.executemany(
                    """
                    INSERT INTO translation_blocks (
                        target_lang, block_id, pdf_page, block_index, block_type,
                        text_level, bbox_json, source_text, translated_text,
                        img_path, table_html, status, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    block_rows,
                )

            return {
                "target_lang": lang,
                "content_list_sha256": sha256,
                "source_lang": "",
                "glossary": {},
                "model_name": "",
                "updated_at": now,
            }

    def get_meta(self, target_lang: str) -> dict[str, Any] | None:
        """读取指定目标语种的元信息与术语表。参数：target_lang 为目标语种代码。"""
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM translation_meta WHERE target_lang = ?", (target_lang,)
            ).fetchone()
            if row is None:
                return None
            return {
                "target_lang": row["target_lang"],
                "content_list_sha256": row["content_list_sha256"],
                "source_lang": row["source_lang"],
                "glossary": json.loads(row["glossary_json"] or "{}"),
                "model_name": row["model_name"],
                "updated_at": row["updated_at"],
            }

    def save_glossary(
        self,
        target_lang: str,
        glossary: dict[str, str],
        *,
        source_lang: str = "",
        model_name: str = "",
    ) -> None:
        """保存或更新目标语种的术语表与模型信息。

        参数：
            target_lang：目标语种代码。
            glossary：原文术语到译文的映射字典。
            source_lang：可选识别出的源语种。
            model_name：可选模型名称。
        """
        now = _utc_now()
        with self._lock, self._conn:
            self._conn.execute(
                """
                UPDATE translation_meta
                SET glossary_json = ?,
                    source_lang = CASE WHEN ? != '' THEN ? ELSE source_lang END,
                    model_name = CASE WHEN ? != '' THEN ? ELSE model_name END,
                    updated_at = ?
                WHERE target_lang = ?
                """,
                (
                    json.dumps(glossary, ensure_ascii=False),
                    source_lang,
                    source_lang,
                    model_name,
                    model_name,
                    now,
                    target_lang,
                ),
            )

    def get_page_status(self, target_lang: str, pdf_page: int) -> str | None:
        """读取指定页的翻译状态。参数：target_lang 为目标语种，pdf_page 为 1-based 页码。"""
        with self._lock:
            row = self._conn.execute(
                "SELECT status FROM translation_pages WHERE target_lang = ? AND pdf_page = ?",
                (target_lang, pdf_page),
            ).fetchone()
            return str(row["status"]) if row is not None else None

    def set_page_status(
        self,
        target_lang: str,
        pdf_page: int,
        status: str,
        *,
        error: str | None = None,
    ) -> None:
        """更新指定页的翻译状态与可选错误信息。

        参数：
            target_lang：目标语种代码。
            pdf_page：1-based PDF 页码。
            status：新状态（`idle`/`queued`/`translating`/`done`/`failed`）。
            error：可选错误信息，正常时为 None。
        """
        now = _utc_now()
        with self._lock, self._conn:
            self._conn.execute(
                """
                UPDATE translation_pages
                SET status = ?, error = ?, updated_at = ?
                WHERE target_lang = ? AND pdf_page = ?
                """,
                (status, error, now, target_lang, pdf_page),
            )

    def list_pending_pages(self, target_lang: str) -> list[int]:
        """按页码升序返回尚未完成的页码列表。参数：target_lang 为目标语种代码。"""
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT pdf_page FROM translation_pages
                WHERE target_lang = ? AND status != 'done'
                ORDER BY pdf_page ASC
                """,
                (target_lang,),
            ).fetchall()
            return [int(r["pdf_page"]) for r in rows]

    def get_page_blocks(self, target_lang: str, pdf_page: int) -> list[dict[str, Any]]:
        """按阅读顺序返回指定页的全部块字典。参数：target_lang 为语种，pdf_page 为页码。"""
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT * FROM translation_blocks
                WHERE target_lang = ? AND pdf_page = ?
                ORDER BY block_index ASC
                """,
                (target_lang, pdf_page),
            ).fetchall()
            return [self._row_to_block(r) for r in rows]

    def get_block(self, target_lang: str, block_id: str) -> dict[str, Any]:
        """按 `block_id` 读取单个块记录，不存在时抛出 `KeyError`。"""
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM translation_blocks WHERE target_lang = ? AND block_id = ?",
                (target_lang, block_id),
            ).fetchone()
            if row is None:
                raise KeyError(f"未找到块：{block_id}")
            return self._row_to_block(row)

    def get_previous_page_tail(self, target_lang: str, pdf_page: int) -> str:
        """获取上一页最后一个非空正文/标题块的原文，作为跨页翻译只读上下文。

        参数：
            target_lang：目标语种代码。
            pdf_page：当前待翻译的 1-based 页码。
        """
        if pdf_page <= 1:
            return ""
        with self._lock:
            row = self._conn.execute(
                """
                SELECT source_text FROM translation_blocks
                WHERE target_lang = ? AND pdf_page = ?
                  AND block_type IN ('text', 'title')
                  AND trim(source_text) != ''
                ORDER BY block_index DESC
                LIMIT 1
                """,
                (target_lang, pdf_page - 1),
            ).fetchone()
            return str(row["source_text"])[:500] if row is not None else ""

    def save_page_translations(
        self,
        target_lang: str,
        pdf_page: int,
        translated_by_id: dict[str, str],
        *,
        failed_ids: set[str] | list[str] | None = None,
    ) -> list[dict[str, Any]]:
        """在同一 SQLite 事务中提交单页已译块与失败块，仅全部成功时将页标为 `done`。

        参数：
            target_lang：目标语种代码。
            pdf_page：1-based PDF 页码。
            translated_by_id：`{block_id: translated_text}` 成功映射字典。
            failed_ids：可选未能成功翻译为目标语种的块 ID 集合。

        返回：
            更新后的本页全部块列表。
        """
        now = _utc_now()
        failed_set = set(failed_ids or ())
        with self._lock, self._conn:
            for bid, text in translated_by_id.items():
                self._conn.execute(
                    """
                    UPDATE translation_blocks
                    SET translated_text = ?, status = 'done', updated_at = ?
                    WHERE target_lang = ? AND block_id = ? AND pdf_page = ?
                    """,
                    (text, now, target_lang, bid, pdf_page),
                )
            for bid in failed_set:
                self._conn.execute(
                    """
                    UPDATE translation_blocks
                    SET translated_text = '', status = 'failed', updated_at = ?
                    WHERE target_lang = ? AND block_id = ? AND pdf_page = ?
                    """,
                    (now, target_lang, bid, pdf_page),
                )
            page_status = "failed" if failed_set else "done"
            page_error = "部分段落未能成功翻译为中文，请重试" if failed_set else None
            self._conn.execute(
                """
                UPDATE translation_pages
                SET status = ?, error = ?, updated_at = ?
                WHERE target_lang = ? AND pdf_page = ?
                """,
                (page_status, page_error, now, target_lang, pdf_page),
            )
        return self.get_page_blocks(target_lang, pdf_page)

    def _backfill_structured_blocks(self, target_lang: str, document: MinerUDocument) -> int:
        """为旧缓存中缺失原文或被标为待译的 `algorithm`/`code` 块补写原文并设为原样保留（`skipped`）。

        参数：
            target_lang：目标翻译语种（如 `"zh-CN"`）。
            document：当前论文的 `MinerUDocument` 实例。

        返回：
            本次补写或规范化的块数量。
        """
        lang = (target_lang or "zh-CN").strip() or "zh-CN"
        candidates: list[tuple[str, int, str, str]] = []
        for idx, block in enumerate(document.blocks):
            btype = str(block.get("type") or "")
            if btype not in ("algorithm", "code"):
                continue
            source_text = (block.get("text") or "").strip()
            if not source_text:
                continue
            img_path = str(block.get("img_path") or "")
            candidates.append((document.block_id(idx), int(block.get("page_idx", 0)) + 1, source_text, img_path))

        if not candidates:
            return 0

        with self._lock:
            existing_rows = self._conn.execute(
                """
                SELECT block_id, source_text, translated_text, status
                FROM translation_blocks
                WHERE target_lang = ?
                  AND block_type IN ('algorithm', 'code')
                """,
                (lang,),
            ).fetchall()
            existing_map = {str(r["block_id"]): r for r in existing_rows}
            to_update = [
                (bid, page, src, img_path)
                for bid, page, src, img_path in candidates
                if bid in existing_map
                and (
                    str(existing_map[bid]["source_text"] or "").strip() != src
                    or str(existing_map[bid]["translated_text"] or "").strip() != src
                    or str(existing_map[bid]["status"] or "") != "skipped"
                )
            ]
            if not to_update:
                return 0

            now = _utc_now()
            affected_pages = sorted({page for _, page, _, _ in to_update})
            with self._conn:
                self._conn.executemany(
                    """
                    UPDATE translation_blocks
                    SET source_text = ?,
                        translated_text = ?,
                        img_path = CASE WHEN trim(img_path) = '' THEN ? ELSE img_path END,
                        status = 'skipped',
                        updated_at = ?
                    WHERE target_lang = ? AND block_id = ?
                    """,
                    [(src, src, img_path, now, lang, bid) for bid, _, src, img_path in to_update],
                )
                for page in affected_pages:
                    rem = self._conn.execute(
                        """
                        SELECT COUNT(1) AS cnt
                        FROM translation_blocks
                        WHERE target_lang = ? AND pdf_page = ? AND status IN ('pending', 'failed')
                        """,
                        (lang, page),
                    ).fetchone()
                    if rem is not None and int(rem["cnt"]) == 0:
                        self._conn.execute(
                            """
                            UPDATE translation_pages
                            SET status = 'done', error = NULL, updated_at = ?
                            WHERE target_lang = ? AND pdf_page = ?
                            """,
                            (now, lang, page),
                        )
            return len(to_update)

    def repair_untranslated_blocks(self, target_lang: str) -> int:
        """扫描已标为 `done` 但实际未译出中文的块并复位，同时自愈误判失败的作者/元数据块。

        参数：
            target_lang：目标翻译语种（如 `"zh-CN"`）。

        返回：
            本次被重置或自愈修复的块数量。
        """
        lang = (target_lang or "zh-CN").strip() or "zh-CN"
        if not lang.lower().startswith("zh"):
            return 0
        with self._lock:
            now = _utc_now()
            healed_count = 0

            # 1) 自愈旧缓存中因作者名单/纯 URL/邮箱等元数据被误标为 failed/pending 的正文块
            meta_rows = self._conn.execute(
                """
                SELECT block_id, pdf_page, source_text
                FROM translation_blocks
                WHERE target_lang = ?
                  AND status IN ('failed', 'pending')
                  AND block_type = 'text'
                """,
                (lang,),
            ).fetchall()
            meta_blocks = [
                (str(row["block_id"]), int(row["pdf_page"]), str(row["source_text"] or ""))
                for row in meta_rows
                if _is_passthrough_metadata(str(row["source_text"] or ""))
            ]
            if meta_blocks:
                meta_pages = sorted({page for _, page, _ in meta_blocks})
                with self._conn:
                    self._conn.executemany(
                        """
                        UPDATE translation_blocks
                        SET translated_text = ?, status = 'skipped', updated_at = ?
                        WHERE target_lang = ? AND block_id = ?
                        """,
                        [(src, now, lang, bid) for bid, _, src in meta_blocks],
                    )
                    for page in meta_pages:
                        rem = self._conn.execute(
                            """
                            SELECT COUNT(1) AS cnt
                            FROM translation_blocks
                            WHERE target_lang = ? AND pdf_page = ? AND status IN ('pending', 'failed')
                            """,
                            (lang, page),
                        ).fetchone()
                        if rem is not None and int(rem["cnt"]) == 0:
                            self._conn.execute(
                                """
                                UPDATE translation_pages
                                SET status = 'done', error = NULL, updated_at = ?
                                WHERE target_lang = ? AND pdf_page = ?
                                """,
                                (now, lang, page),
                            )
                healed_count += len(meta_blocks)

            # 2) 重置已标 done 但实际未译出中文的实质英文块
            rows = self._conn.execute(
                """
                SELECT block_id, pdf_page, source_text, translated_text
                FROM translation_blocks
                WHERE target_lang = ?
                  AND status = 'done'
                  AND block_type IN ('title', 'text', 'image', 'table')
                """,
                (lang,),
            ).fetchall()
            bad_blocks = [
                (str(row["block_id"]), int(row["pdf_page"]))
                for row in rows
                if _is_untranslated_zh(
                    str(row["source_text"] or ""),
                    str(row["translated_text"] or ""),
                    lang,
                )
            ]
            if not bad_blocks:
                return healed_count
            bad_pages = sorted({page for _, page in bad_blocks})
            with self._conn:
                self._conn.executemany(
                    """
                    UPDATE translation_blocks
                    SET translated_text = '', status = 'pending', updated_at = ?
                    WHERE target_lang = ? AND block_id = ?
                    """,
                    [(now, lang, bid) for bid, _ in bad_blocks],
                )
                self._conn.executemany(
                    """
                    UPDATE translation_pages
                    SET status = 'idle', error = NULL, updated_at = ?
                    WHERE target_lang = ? AND pdf_page = ?
                    """,
                    [(now, lang, page) for page in bad_pages],
                )
            return healed_count + len(bad_blocks)

    def save_single_block_translation(
        self,
        target_lang: str,
        block_id: str,
        translated_text: str,
        *,
        status: str = "done",
    ) -> dict[str, Any]:
        """更新单个块的译文与状态并返回最新块字典。

        参数：
            target_lang：目标语种代码。
            block_id：目标块 ID。
            translated_text：新译文字符串。
            status：更新后的块状态，默认 `done`。
        """
        now = _utc_now()
        with self._lock, self._conn:
            self._conn.execute(
                """
                UPDATE translation_blocks
                SET translated_text = ?, status = ?, updated_at = ?
                WHERE target_lang = ? AND block_id = ?
                """,
                (translated_text, status, now, target_lang, block_id),
            )
        return self.get_block(target_lang, block_id)

    def get_snapshot(
        self,
        target_lang: str,
        *,
        running: bool = False,
        img_url_builder: Callable[[str], str | None] | None = None,
    ) -> dict[str, Any]:
        """生成供前端消费的整篇翻译进度、术语表与分页块结构化快照。

        参数：
            target_lang：目标语种代码。
            running：当前是否有后台翻译任务正在运行。
            img_url_builder：可选回调，将相对 `img_path` 转为可访问 URL。
        """
        with self._lock:
            meta = self.get_meta(target_lang) or {
                "glossary": {},
                "target_lang": target_lang,
            }
            page_rows = self._conn.execute(
                "SELECT * FROM translation_pages WHERE target_lang = ? ORDER BY pdf_page ASC",
                (target_lang,),
            ).fetchall()
            block_rows = self._conn.execute(
                """
                SELECT * FROM translation_blocks
                WHERE target_lang = ?
                ORDER BY pdf_page ASC, block_index ASC
                """,
                (target_lang,),
            ).fetchall()

        blocks_by_page: dict[int, list[dict[str, Any]]] = {}
        for brow in block_rows:
            item = self._row_to_block(brow)
            raw_img = item.pop("img_path", "")
            item["img_url"] = img_url_builder(raw_img) if (raw_img and img_url_builder) else None
            blocks_by_page.setdefault(item["pdf_page"], []).append(item)

        pages_out: list[dict[str, Any]] = []
        done_count = 0
        has_failed = False
        for prow in page_rows:
            pnum = int(prow["pdf_page"])
            pstatus = str(prow["status"])
            if pstatus == "done":
                done_count += 1
            elif pstatus == "failed":
                has_failed = True
            pages_out.append({
                "pdf_page": pnum,
                "status": pstatus,
                "error": prow["error"],
                "blocks": blocks_by_page.get(pnum, []),
            })

        total_pages = len(pages_out)
        if running:
            overall_status = "running"
        elif total_pages > 0 and done_count == total_pages:
            overall_status = "completed"
        elif done_count > 0:
            overall_status = "partial"
        elif has_failed:
            overall_status = "failed"
        else:
            overall_status = "idle"

        return {
            "target_lang": target_lang,
            "status": overall_status,
            "total_pages": total_pages,
            "translated_pages": done_count,
            "glossary": meta.get("glossary", {}),
            "pages": pages_out,
        }

    @staticmethod
    def _row_to_block(row: sqlite3.Row) -> dict[str, Any]:
        """将 `translation_blocks` 表行转换为前端/API 兼容字典。"""
        return {
            "block_id": row["block_id"],
            "block_index": int(row["block_index"]),
            "pdf_page": int(row["pdf_page"]),
            "block_type": row["block_type"],
            "text_level": int(row["text_level"]),
            "bbox": json.loads(row["bbox_json"] or "[]"),
            "source_text": row["source_text"],
            "translated_text": row["translated_text"],
            "img_path": row["img_path"],
            "table_html": row["table_html"],
            "status": row["status"],
        }


# ---------------------------------------------------------------------------
# LLM 调用器与核心翻译逻辑
# ---------------------------------------------------------------------------


def _extract_usage_dict(response: Any) -> dict[str, int]:
    """从 OpenAI 响应对象提取基础 Token 用量字典。"""
    usage = getattr(response, "usage", None)
    if usage is None:
        return {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0, "cached_tokens": 0}
    details = getattr(usage, "prompt_tokens_details", None)
    if isinstance(details, dict):
        cached = int(details.get("cached_tokens") or 0)
    elif details is not None:
        cached = int(getattr(details, "cached_tokens", 0) or 0)
    else:
        cached = int(getattr(usage, "cache_read_input_tokens", 0) or 0)
    return {
        "prompt_tokens": int(getattr(usage, "prompt_tokens", 0) or 0),
        "completion_tokens": int(getattr(usage, "completion_tokens", 0) or 0),
        "total_tokens": int(getattr(usage, "total_tokens", 0) or 0),
        "cached_tokens": cached,
    }


def make_compat_translation_llm(
    client: OpenAI,
    model: str,
    *,
    empty_retries: int = 1,
) -> TranslationLLM:
    """构造基于 `create_chat_completion_compat` 的翻译专用 LLM 调用器（关闭 thinking）。

    参数：
        client：OpenAI 兼容客户端实例。
        model：目标模型 ID。
        empty_retries：模型返回空文本或空 choices 时的自动重试次数，默认 1。
    """
    temperature_supported = {"value": True}
    thinking_supported = {"value": True}
    max_attempts = 1 + max(0, int(empty_retries))

    def call(messages: list[dict[str, str]]) -> tuple[str, dict[str, Any]]:
        """发起单次翻译或术语表提取请求并返回 `(text, usage)`。参数：messages 为消息列表。"""
        usage_acc = {
            "prompt_tokens": 0,
            "completion_tokens": 0,
            "total_tokens": 0,
            "cached_tokens": 0,
        }
        content = ""
        for _attempt in range(max_attempts):
            response = create_chat_completion_compat(
                client,
                {"model": model, "messages": messages},
                temperature=0.1,
                enable_thinking=False,
                temperature_supported=temperature_supported,
                thinking_supported=thinking_supported,
            )
            _merge_usage(usage_acc, _extract_usage_dict(response))
            choices = getattr(response, "choices", None) or []
            if choices:
                msg = getattr(choices[0], "message", None)
                content = (getattr(msg, "content", None) or "").strip()
            else:
                content = ""
            if content:
                return content, usage_acc
        return content, usage_acc

    return call


def _merge_usage(acc: dict[str, int], inc: dict[str, Any]) -> None:
    """将单次调用用量累加到累计用量子字典中。"""
    for k in ("prompt_tokens", "completion_tokens", "total_tokens", "cached_tokens"):
        acc[k] = int(acc.get(k, 0)) + int(inc.get(k, 0) or 0)


def _extract_glossary_sample(document: MinerUDocument) -> str:
    """从 MinerU 文档前两页提取标题、摘要与导言样本用于术语表抽取。"""
    parts: list[str] = []
    chars = 0
    for block in document.blocks:
        if block.get("type") != "text":
            continue
        if int(block.get("page_idx") or 0) > 1 and chars >= 800:
            break
        text = (block.get("text") or "").strip()
        if not text:
            continue
        parts.append(text)
        chars += len(text)
        if chars >= 2200:
            break
    return "\n\n".join(parts)


def ensure_glossary(
    store: TranslationStore,
    document: MinerUDocument,
    target_lang: str,
    llm_caller: TranslationLLM,
    *,
    model_name: str = "",
) -> tuple[dict[str, str], dict[str, int]]:
    """确保目标语种的论文术语表已提取并持久化；已存在时直接复用不调 LLM。

    参数：
        store：当前论文的 `TranslationStore` 实例。
        document：当前论文的 `MinerUDocument` 实例。
        target_lang：目标翻译语种。
        llm_caller：翻译模型回调。
        model_name：可选模型名称记录。
    """
    meta = store.get_meta(target_lang)
    if meta and meta.get("glossary"):
        return dict(meta["glossary"]), {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0, "cached_tokens": 0}

    sample = _extract_glossary_sample(document)
    if not sample:
        return {}, {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0, "cached_tokens": 0}

    messages = [
        {
            "role": "system",
            "content": (
                f"你是专业学术论文术语翻译助手。请根据论文标题与摘要，提取 10~25 个核心专业术语、"
                f"模型/方法名称与缩写，输出严格 JSON 对象 `{{\"原文术语\": \"目标语种({target_lang})标准译文\"}}`。"
                "不要输出多余解释。"
            ),
        },
        {"role": "user", "content": sample},
    ]
    raw, usage = llm_caller(messages)
    glossary: dict[str, str] = {}
    try:
        parsed = _parse_json_payload(raw)
        if isinstance(parsed, dict):
            glossary = {
                str(k).strip(): str(v).strip()
                for k, v in parsed.items()
                if str(k).strip() and str(v).strip()
            }
    except Exception:
        glossary = {}

    if glossary:
        store.save_glossary(target_lang, glossary, model_name=model_name)
    return glossary, usage


def _chunk_blocks(blocks: list[dict[str, Any]], char_limit: int = _BATCH_CHAR_LIMIT) -> list[list[dict[str, Any]]]:
    """按字符数上限将同页待翻译块切分为多批，每批约 1200~2000 字符。"""
    batches: list[list[dict[str, Any]]] = []
    current: list[dict[str, Any]] = []
    current_chars = 0
    for blk in blocks:
        text_len = len(blk.get("source_text") or "")
        if current and (current_chars + text_len > char_limit):
            batches.append(current)
            current = [blk]
            current_chars = text_len
        else:
            current.append(blk)
            current_chars += text_len
    if current:
        batches.append(current)
    return batches


def _parse_batch_translations(raw_text: str, expected_ids: list[str]) -> dict[str, str]:
    """解析模型返回的批量翻译 JSON，兼容 `{id: text}`、`{"id": ..., "text": ...}` 和 `[{id, text}]`。"""
    parsed = _parse_json_payload(raw_text)
    result: dict[str, str] = {}
    if isinstance(parsed, dict):
        if "id" in parsed and parsed["id"] in expected_ids:
            val = parsed.get("text") or parsed.get("translated_text") or ""
            if isinstance(val, str):
                result[str(parsed["id"])] = val.strip()
        for eid in expected_ids:
            if eid in parsed and isinstance(parsed[eid], str):
                result[eid] = parsed[eid].strip()
    elif isinstance(parsed, list):
        for item in parsed:
            if isinstance(item, dict) and item.get("id") in expected_ids:
                val = item.get("text") or item.get("translated_text") or ""
                if isinstance(val, str):
                    result[str(item["id"])] = val.strip()
    return result


def _translate_single_block_plain(
    block_type: str,
    protected_text: str,
    target_lang: str,
    llm_caller: TranslationLLM,
    glossary: dict[str, str] | None = None,
    math_placeholders: dict[str, str] | None = None,
    has_abnormal_math: bool = False,
) -> tuple[str, dict[str, Any]]:
    """当批量 JSON 翻译缺失或未译成目标中文时，对单个块执行纯文本兜底翻译。

    参数：
        block_type：结构化块类型（如 `text`、`title`、`image`、`table`）。
        protected_text：已完成公式/引用占位符替换的源文本。
        target_lang：目标翻译语种。
        llm_caller：翻译模型回调。
        glossary：可选术语表映射。
        math_placeholders：可选仅在存在 `\\ufffd` 乱码时附带的公式占位符只读对照表。
        has_abnormal_math：是否包含直接保留原文待 LLM 修复的异常公式。
    """
    glossary_json = json.dumps(glossary or {}, ensure_ascii=False)
    extra_rules = ""
    rule_idx = 5
    if "\ufffd" in protected_text:
        extra_rules += f"\n{rule_idx}. {_FFFD_REPAIR_INSTRUCTION}"
        rule_idx += 1
        if math_placeholders:
            math_json = json.dumps(math_placeholders, ensure_ascii=False)
            extra_rules += f"\n{rule_idx}. `math_placeholders_readonly`（仅用于推断乱码符号，输出时仍必须保留 `<<MATH_*>>` 占位符）：{math_json}"
            rule_idx += 1
    if has_abnormal_math:
        extra_rules += f"\n{rule_idx}. {_ABNORMAL_MATH_REPAIR_INSTRUCTION}"
    messages = [
        {
            "role": "system",
            "content": (
                f"你是严谨的科研论文翻译助手。请将用户给出的单段学术文本（类型：{block_type}）完整、准确地翻译为 {target_lang}。\n"
                "严格遵守以下规则：\n"
                "1. 仅输出该段的中文译文纯文本，不要输出 JSON、引号或多余解释；\n"
                "2. 必须将所有英文正文翻译为自然流畅的中文，绝不能原样抄回英文原文；\n"
                "3. 原样保留所有 `<<MATH_*>>` 与 `<<CITE_*>>` 占位符，绝不修改、拆分或删除；\n"
                f"4. 术语参考：{glossary_json}{extra_rules}"
            ),
        },
        {"role": "user", "content": protected_text},
    ]
    raw_reply, usage = llm_caller(messages)
    return (raw_reply or "").strip(), usage


def translate_single_page(
    store: TranslationStore,
    pdf_page: int,
    target_lang: str,
    llm_caller: TranslationLLM,
    *,
    glossary: dict[str, str] | None = None,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """批量翻译指定页全部待译块，保护公式/引用占位符、校验未译英文并兜底后落盘。

    参数：
        store：当前论文 `TranslationStore` 实例。
        pdf_page：1-based PDF 页码。
        target_lang：目标翻译语种。
        llm_caller：翻译模型回调。
        glossary：可选术语表字典。

    返回：
        二元组 `(updated_page_blocks, usage_dict)`。
    """
    usage_total = {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0, "cached_tokens": 0}
    all_blocks = store.get_page_blocks(target_lang, pdf_page)
    pending_blocks = [
        b for b in all_blocks if b["status"] in ("pending", "failed") and (b.get("source_text") or "").strip()
    ]
    if not pending_blocks:
        store.set_page_status(target_lang, pdf_page, "done")
        return store.get_page_blocks(target_lang, pdf_page), usage_total

    prev_tail = store.get_previous_page_tail(target_lang, pdf_page)
    translated_map: dict[str, str] = {}
    failed_ids: set[str] = set()

    for batch in _chunk_blocks(pending_blocks):
        placeholders_by_id: dict[str, dict[str, str]] = {}
        math_refs_by_id: dict[str, dict[str, str]] = {}
        abnormal_by_id: dict[str, bool] = {}
        protected_by_id: dict[str, str] = {}
        payload_items: list[dict[str, Any]] = []
        batch_ids: list[str] = []
        has_fffd = False
        has_abnormal_math = False
        for blk in batch:
            bid = blk["block_id"]
            batch_ids.append(bid)
            protected, pmap = protect_placeholders(blk["source_text"], keep_abnormal_math=True)
            placeholders_by_id[bid] = pmap
            protected_by_id[bid] = protected
            blk_abnormal = any(
                _is_abnormal_latex_formula(m.group(0)) for m in _MATH_PATTERNS.finditer(blk["source_text"])
            )
            abnormal_by_id[bid] = blk_abnormal
            if blk_abnormal:
                has_abnormal_math = True
            item_payload: dict[str, Any] = {"id": bid, "kind": blk["block_type"], "text": protected}
            if "\ufffd" in blk["source_text"]:
                has_fffd = True
                math_refs = {k: v for k, v in pmap.items() if k.startswith("<<MATH_")}
                if math_refs:
                    math_refs_by_id[bid] = math_refs
                    item_payload["math_placeholders_readonly"] = math_refs
            payload_items.append(item_payload)

        user_payload = {
            "target_lang": target_lang,
            "glossary": glossary or {},
            "previous_page_context_readonly": prev_tail,
            "blocks": payload_items,
        }
        extra_batch_rules = ""
        next_rule = 5
        if has_fffd:
            extra_batch_rules += f"\n{next_rule}. {_FFFD_REPAIR_INSTRUCTION}"
            next_rule += 1
        if has_abnormal_math:
            extra_batch_rules += f"\n{next_rule}. {_ABNORMAL_MATH_REPAIR_INSTRUCTION}"
        messages = [
            {
                "role": "system",
                "content": (
                    f"你是严谨的科研论文翻译助手，请将 `blocks` 中每条文本准确翻译为 {target_lang}。\n"
                    "严格遵守以下规则：\n"
                    "1. 原样保留所有 `<<MATH_*>>` 与 `<<CITE_*>>` 占位符，绝不修改、拆分或删除；\n"
                    "2. 严格遵循 `glossary` 术语表中的译名保持全篇一致；\n"
                    "3. `previous_page_context_readonly` 仅供跨页衔接参考，切勿重复翻译或输出；\n"
                    f"4. 仅输出一个严格 JSON 对象 `{{\"<block_id>\": \"<译文>\", ...}}`，键名与输入 `id` 一一对应，不要输出多余说明。{extra_batch_rules}"
                ),
            },
            {"role": "user", "content": json.dumps(user_payload, ensure_ascii=False)},
        ]
        raw_reply, call_usage = llm_caller(messages)
        _merge_usage(usage_total, call_usage)
        try:
            parsed_batch = _parse_batch_translations(raw_reply, batch_ids)
        except (ValueError, json.JSONDecodeError):
            parsed_batch = {}

        for blk in batch:
            bid = blk["block_id"]
            candidate = parsed_batch.get(bid, "")
            restored = restore_placeholders(candidate, placeholders_by_id[bid]) if candidate else ""
            if not candidate or _is_untranslated_zh(blk["source_text"], restored, target_lang):
                try:
                    plain_reply, plain_usage = _translate_single_block_plain(
                        blk["block_type"],
                        protected_by_id[bid],
                        target_lang,
                        llm_caller,
                        glossary=glossary,
                        math_placeholders=math_refs_by_id.get(bid),
                        has_abnormal_math=abnormal_by_id.get(bid, False),
                    )
                    _merge_usage(usage_total, plain_usage)
                    plain_restored = restore_placeholders(plain_reply, placeholders_by_id[bid])
                except Exception:
                    plain_restored = ""
                if not plain_restored or _is_untranslated_zh(
                    blk["source_text"], plain_restored, target_lang
                ):
                    failed_ids.add(bid)
                else:
                    translated_map[bid] = plain_restored
            else:
                translated_map[bid] = restored

    updated_blocks = store.save_page_translations(
        target_lang, pdf_page, translated_map, failed_ids=failed_ids
    )
    return updated_blocks, usage_total


def retry_single_block(
    store: TranslationStore,
    block_id: str,
    target_lang: str,
    llm_caller: TranslationLLM,
    *,
    glossary: dict[str, str] | None = None,
) -> tuple[dict[str, Any], dict[str, int]]:
    """重新翻译单个块并写回 SQLite 缓存，未译出中文时自动走纯文本兜底。

    参数：
        store：当前论文 `TranslationStore` 实例。
        block_id：待重试的块 ID。
        target_lang：目标翻译语种。
        llm_caller：翻译模型回调。
        glossary：可选术语表字典。
    """
    blk = store.get_block(target_lang, block_id)
    source = (blk.get("source_text") or "").strip()
    if not source or blk["block_type"] in ("equation", "ref_text", "algorithm", "code"):
        return blk, {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0, "cached_tokens": 0}
    if blk["block_type"] == "text" and _is_passthrough_metadata(source):
        updated = store.save_single_block_translation(target_lang, block_id, source, status="skipped")
        return updated, {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0, "cached_tokens": 0}

    usage_total = {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0, "cached_tokens": 0}
    protected, pmap = protect_placeholders(source, keep_abnormal_math=True)
    has_fffd = "\ufffd" in source
    has_abnormal_math = any(_is_abnormal_latex_formula(m.group(0)) for m in _MATH_PATTERNS.finditer(source))
    math_refs = {k: v for k, v in pmap.items() if k.startswith("<<MATH_")} if has_fffd else {}
    extra_retry_rules = ""
    if has_fffd:
        extra_retry_rules += f"\n{_FFFD_REPAIR_INSTRUCTION}"
    if has_abnormal_math:
        extra_retry_rules += f"\n{_ABNORMAL_MATH_REPAIR_INSTRUCTION}"
    retry_payload: dict[str, Any] = {
        "id": block_id,
        "kind": blk["block_type"],
        "glossary": glossary or {},
        "text": protected,
    }
    if math_refs:
        retry_payload["math_placeholders_readonly"] = math_refs
    messages = [
        {
            "role": "system",
            "content": (
                f"你是严谨的科研论文翻译助手，请将给定文本准确翻译为 {target_lang}。\n"
                "原样保留所有 `<<MATH_*>>` 与 `<<CITE_*>>` 占位符，遵循给定术语表，"
                f"仅输出 JSON `{{\"id\": \"...\", \"text\": \"...\"}}`。{extra_retry_rules}"
            ),
        },
        {
            "role": "user",
            "content": json.dumps(retry_payload, ensure_ascii=False),
        },
    ]
    raw_reply, call_usage = llm_caller(messages)
    _merge_usage(usage_total, call_usage)
    try:
        parsed = _parse_batch_translations(raw_reply, [block_id])
    except (ValueError, json.JSONDecodeError):
        parsed = {}

    candidate = parsed.get(block_id, "")
    restored = restore_placeholders(candidate, pmap) if candidate else ""
    if not candidate or _is_untranslated_zh(source, restored, target_lang):
        plain_reply, plain_usage = _translate_single_block_plain(
            blk["block_type"],
            protected,
            target_lang,
            llm_caller,
            glossary=glossary,
            math_placeholders=math_refs or None,
            has_abnormal_math=has_abnormal_math,
        )
        _merge_usage(usage_total, plain_usage)
        restored = restore_placeholders(plain_reply, pmap)

    if not restored or _is_untranslated_zh(source, restored, target_lang):
        updated = store.save_single_block_translation(
            target_lang, block_id, "", status="failed"
        )
        return updated, usage_total

    updated = store.save_single_block_translation(target_lang, block_id, restored, status="done")
    return updated, usage_total


# ---------------------------------------------------------------------------
# P0 / P1 优先级调度器 + 去重锁
# ---------------------------------------------------------------------------


class TranslationCoordinator:
    """按 `(paper_id, target_lang)` 维护 P0/P1 优先级队列、在途页去重与可取消并发翻译调度器。"""

    def __init__(
        self,
        store: TranslationStore,
        document: MinerUDocument,
        target_lang: str,
        *,
        max_workers: int = _MAX_WORKERS,
    ) -> None:
        """初始化单篇论文单语种的翻译调度器。

        参数：
            store：当前论文的 `TranslationStore` 实例。
            document：当前论文 `MinerUDocument` 实例。
            target_lang：目标翻译语种。
            max_workers：并发翻译工作线程数上限，默认 2。
        """
        self.store = store
        self.document = document
        self.target_lang = target_lang
        self.max_workers = max(1, int(max_workers))
        self._lock = threading.Lock()
        self._in_flight: dict[int, Future[tuple[list[dict[str, Any]], dict[str, int]]]] = {}
        self._cancel_event = threading.Event()
        self._executor = ThreadPoolExecutor(max_workers=self.max_workers)
        self._pending_heap: list[tuple[int, int, int]] = []
        self._seq = 0
        self._active_runs = 0

    @property
    def is_running(self) -> bool:
        """返回当前是否有在途或排队的翻译任务。"""
        with self._lock:
            return self._active_runs > 0 or bool(self._in_flight)

    def cancel(self) -> None:
        """取消后台队列中尚未开始的翻译任务，已完成的页保留在 SQLite。"""
        with self._lock:
            self._cancel_event.set()
            self._pending_heap.clear()

    def close(self) -> None:
        """关闭调度器线程池。"""
        self.cancel()
        self._executor.shutdown(wait=False)

    def run_pages_events(
        self,
        pages: list[int],
        llm_caller: TranslationLLM,
        *,
        priority: int = 0,
        model_name: str = "",
        img_url_builder: Callable[[str], str | None] | None = None,
    ):
        """以指定优先级（P0=0 按需插队，P1=1 后台全篇）执行分页翻译并逐事件产出 SSE 字典。

        参数：
            pages：待翻译的 1-based PDF 页码列表。
            llm_caller：本次请求使用的翻译 LLM 回调。
            priority：调度优先级（0 为最高 P0，1 为 P1）。
            model_name：可选模型名称记录。
            img_url_builder：可选图片 URL 构造函数。
        """
        self.store.ensure_initialized(self.document, self.target_lang)
        self.store.repair_untranslated_blocks(self.target_lang)
        if priority == 1:
            self._cancel_event.clear()

        with self._lock:
            self._active_runs += 1
        try:
            glossary, _ = ensure_glossary(
                self.store,
                self.document,
                self.target_lang,
                llm_caller,
                model_name=model_name,
            )
            yield {"type": "glossary", "glossary": glossary}

            target_pages: list[int] = []
            seen_req: set[int] = set()
            for p in pages:
                pnum = int(p)
                if pnum < 1 or pnum in seen_req:
                    continue
                seen_req.add(pnum)
                if self.store.get_page_status(self.target_lang, pnum) == "done":
                    continue
                target_pages.append(pnum)
                with self._lock:
                    self._seq += 1
                    heapq.heappush(self._pending_heap, (priority, self._seq, pnum))

            snapshot_init = self.store.get_snapshot(self.target_lang, running=True)
            total_pages = snapshot_init["total_pages"]

            # 对当前请求的目标页按优先级逐批调度（支持 P0 在 P1 执行间隙优先被取出）。
            remaining = set(target_pages)
            while remaining:
                if priority > 0 and self._cancel_event.is_set():
                    break

                # 若当前有 P0 页待做，优先处理 remaining 里的页；若本批有在途页直接复用 future。
                batch_futures: list[tuple[int, Future[tuple[list[dict[str, Any]], dict[str, int]]]]] = []
                with self._lock:
                    # 优先挑选队列里高优先级且在 remaining 中的页，最多凑满 max_workers。
                    picked: list[int] = []
                    requeue: list[tuple[int, int, int]] = []
                    while self._pending_heap and len(picked) < self.max_workers:
                        prio, seq_id, pnum = heapq.heappop(self._pending_heap)
                        if pnum in remaining and pnum not in picked:
                            picked.append(pnum)
                        elif pnum not in remaining:
                            requeue.append((prio, seq_id, pnum))
                    for item in requeue:
                        heapq.heappush(self._pending_heap, item)

                    if not picked:
                        picked = sorted(remaining)[: self.max_workers]

                    for pnum in picked:
                        if pnum in self._in_flight:
                            fut = self._in_flight[pnum]
                        else:
                            if self.store.get_page_status(self.target_lang, pnum) == "done":
                                remaining.discard(pnum)
                                continue
                            self.store.set_page_status(self.target_lang, pnum, "translating")
                            fut = self._executor.submit(
                                translate_single_page,
                                self.store,
                                pnum,
                                self.target_lang,
                                llm_caller,
                                glossary=glossary,
                            )
                            self._in_flight[pnum] = fut
                        batch_futures.append((pnum, fut))

                if not batch_futures:
                    break

                for pnum, fut in batch_futures:
                    remaining.discard(pnum)
                    yield {"type": "page_start", "pdf_page": pnum}
                    try:
                        blocks, page_usage = fut.result()
                        for blk in blocks:
                            blk_out = dict(blk)
                            raw_img = blk_out.pop("img_path", "")
                            blk_out["img_url"] = (
                                img_url_builder(raw_img) if (raw_img and img_url_builder) else None
                            )
                            yield {"type": "block_done", "pdf_page": pnum, "block": blk_out}

                        snap = self.store.get_snapshot(self.target_lang, running=bool(remaining))
                        page_status = self.store.get_page_status(self.target_lang, pnum)
                        if page_status == "failed":
                            yield {
                                "type": "page_error",
                                "pdf_page": pnum,
                                "detail": "部分段落未能成功翻译为中文，请重试",
                            }
                        else:
                            yield {
                                "type": "page_done",
                                "pdf_page": pnum,
                                "translated_pages": snap["translated_pages"],
                                "total_pages": total_pages,
                                "status": snap["status"],
                                "usage": page_usage,
                            }
                    except Exception as exc:
                        self.store.set_page_status(
                            self.target_lang, pnum, "failed", error=type(exc).__name__
                        )
                        yield {
                            "type": "page_error",
                            "pdf_page": pnum,
                            "detail": f"{type(exc).__name__}: {exc}",
                        }
                    finally:
                        with self._lock:
                            self._in_flight.pop(pnum, None)

            final_snap = self.store.get_snapshot(self.target_lang, running=False)
            yield {
                "type": "done",
                "translated_pages": final_snap["translated_pages"],
                "total_pages": final_snap["total_pages"],
                "status": final_snap["status"],
            }
        finally:
            with self._lock:
                self._active_runs = max(0, self._active_runs - 1)

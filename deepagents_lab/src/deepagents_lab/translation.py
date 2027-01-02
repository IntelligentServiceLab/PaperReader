"""基于 MinerU 结构化块的论文全文翻译引擎（SQLite WAL 缓存、占位符保护、术语表与 P0/P1 优先级调度）。"""

from __future__ import annotations

from collections import Counter
from collections.abc import Callable
from concurrent.futures import Future, ThreadPoolExecutor
from datetime import datetime, timezone
import hashlib
import heapq
from html.parser import HTMLParser
import json
from pathlib import Path
import queue
import random
import re
import sqlite3
import threading
import time
from typing import Any

from openai import OpenAI

from .llm_compat import create_chat_completion_compat
from .llm_errors import NormalizedLlmError, classify_llm_error, extract_first_choice_content, log_llm_error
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
_PLACEHOLDER_PATTERN = re.compile(r"<<(?:MATH|CITE|NUM)_\d+>>")
_BROKEN_PLACEHOLDER_RE = re.compile(
    r"(?:<{1,2}\s*(?:MATH|CITE|NUM)(?:_\d*)?\s*>?|(?:MATH|CITE|NUM)_\d+\s*>{1,2})"
)
_SCRIPT_TAG_RE = re.compile(r"<(sup|sub)>\s*([\s\S]*?)\s*</\1>", re.IGNORECASE)
_EMPTY_SCRIPT_TAG_RE = re.compile(r"<(sup|sub)>\s*</\1>", re.IGNORECASE)
_SCRIPT_OUTER_OPEN_RE = re.compile(r"<(sup|sub)(?:\s[^>]*)?>", re.IGNORECASE)
_SCRIPT_OUTER_CLOSE_RE = re.compile(r"</(sup|sub)\s*>", re.IGNORECASE)
_LANG_CODE_SUFFIX_PAREN_RE = re.compile(
    r"\s*[\(\[（【]\s*(?:zh(?:-[A-Za-z]+)?|en(?:-[A-Za-z]+)?|ja|ko)\s*[\)\]）】]\s*",
    re.IGNORECASE,
)
_LANG_CODE_TRAILING_RE = re.compile(
    r"\s+(?:zh-[A-Za-z]+|en-[A-Za-z]+)$",
    re.IGNORECASE,
)
_TARGET_LANG_LABELS: dict[str, str] = {
    "zh-cn": "简体中文",
    "zh": "简体中文",
    "zh-hans": "简体中文",
    "zh-tw": "繁体中文",
    "zh-hk": "繁体中文",
    "zh-hant": "繁体中文",
    "en": "英文",
    "en-us": "英文",
    "en-gb": "英文",
    "ja": "日文",
    "ko": "韩文",
}
_AFFIL_CONNECTORS = {
    "of", "for", "at", "and", "&", "in", "de", "del", "della", "van", "von", "der",
    "da", "di", "la", "le", "dept", "dept.", "inc", "inc.", "co", "co.", "ltd", "ltd.",
    "univ", "univ.", "labs", "lab",
}
_CONTACT_PROSE_WORDS = {
    "the", "a", "an", "we", "our", "this", "that", "these", "those",
    "is", "are", "was", "were", "be", "been", "being",
    "have", "has", "had", "do", "does", "did",
    "can", "could", "may", "might", "will", "would", "shall", "should", "must",
    "propose", "proposes", "show", "shows", "shown", "present", "presents",
    "evaluate", "evaluates", "evaluated", "achieve", "achieves", "achieved",
    "result", "results", "available", "release", "released", "download", "downloaded",
    "find", "found", "use", "uses", "used", "using", "train", "trained", "test", "tested",
    "report", "reported", "introduce", "introduces", "paper", "method", "model",
    "code", "dataset", "see", "visit", "please", "note", "contact",
    "here", "there", "where", "which", "who", "whom", "whose", "when", "while",
    "if", "because", "although", "however", "therefore", "thus", "also", "only",
    "both", "all", "each", "every", "more", "most", "some", "such", "than", "then",
    "as", "so", "but", "or", "not", "no", "work", "performed", "equal", "contribution",
}
_CONTACT_TOKEN_RE = re.compile(r"^(?:[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ0-9.'’\-]*|\d+|&)$")
_SHORT_SENTENCE_FUNCTION_WORDS = {
    "the", "a", "an", "this", "that", "these", "those", "it", "we", "our", "they",
    "is", "are", "was", "were", "be", "has", "have", "had", "can", "will", "would",
    "should", "not", "no", "in", "on", "of", "to", "for", "with", "by", "from",
    "as", "at", "and", "or", "but", "if", "when", "while", "where", "here", "there",
    "shows", "show", "fails", "fail", "works", "work", "uses", "use", "see", "note",
}
_NUMERIC_ATOM_RE = re.compile(
    r"^[~≈<>≤≥±]?\s*[+-]?(?:\d+(?:,\d{3})*(?:\.\d+)?|\.\d+)"
    r"(?:\s*\^\s*\{?[+-]?\d+\}?)?"
    r"(?:(?:\s*[×x·⋅*]\s*10(?:\s*\^\s*\{?[+-]?\d+\}?|\s*[+-]?\d+)?)|(?:[eE][+-]?\d+))?"
    r"(?:\s*%|\s*±\s*[+-]?\d+(?:\.\d+)?%?|\s*\([+-]?\d+(?:\.\d+)?%?\))?"
    r"(?:\s*[*†‡]+)?$"
)
_SYMBOL_ONLY_CELL_RE = re.compile(r"^(?:[-—–−✓✗×*†‡/.,·⋅…±()\[\]]+|n/?a)$", re.IGNORECASE)
_PLACEHOLDER_ONLY_CELL_RE = re.compile(
    r"^(?:<<(?:MATH|CITE)_\d+>>|\s|[,;/()\[\]+—–−\-*†‡])+$"
)
_EXACT_METRIC_RE = re.compile(
    r"(?<![A-Za-z0-9_.])"
    r"(?:\d{1,3}(?:,\d{3})*\.\d+(?:\.\d+)*|\d+\.\d+(?:\.\d+)*|\.\d+|\d+(?:,\d{3})*%|\d+(?:\.\d+)?[eE][+-]?\d+)"
    r"(?:\s*%)?"
    r"(?![A-Za-z0-9_])"
)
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
_TABLE_TRANSLATION_INSTRUCTION = (
    "对于 `kind == \"table\"` 的表格文本：各单元格以 `\" | \"` 分隔，"
    "**必须严格保持 `\" | \"` 的数量与顺序不变**；同一单元格内部以 `<br>` 标记分隔的多条条目"
    "（如方法名列表、编号列表），**必须原样保留所有 `<br>` 标记，严禁删除或将多行合并粘连成一行**；"
    "**必须原样保留所有 `<sup>...</sup>`、`<sub>...</sub>` 上下标标签以及所有 `<<NUM_*>>` 占位符**，"
    "严禁拆散、剥离上标标签或改动数值占位符；专有名词、方法缩写与引用编号保持清晰独立。"
)
_PLACEHOLDER_SEMANTICS_RULE = (
    "占位符说明：`<<MATH_n>>` 代表数学公式、`<<CITE_n>>` 代表文献引用、`<<NUM_n>>` 代表已锁定的表格数值片段；"
    "必须按正确中文语序 **1:1 原样保留**，严禁删除、重复、拆散或改写编号。"
)
_ALGORITHM_TRANSLATION_INSTRUCTION = (
    "对于 `kind == \"algorithm\"` 的算法伪代码块：必须翻译算法标题与每一步的自然语言描述为简洁准确的科研中文；"
    "**严格保留原有的逐行换行、缩进层级、步骤编号（如 `1:`、`2:`、`1.`）、控制流关键字"
    "（如 `Require:`、`Ensure:`、`Input:`、`Output:`、`for ... do`、`if ... then`、`else`、`while`、`end for`、`end if`、`return` 可保留英文或规范对照）"
    "以及所有 `<<MATH_*>>` 与 `<<CITE_*>>` 占位符原样不动**。"
)
_CODE_FORCE_TRANSLATION_INSTRUCTION = (
    "对于用户主动要求翻译的 `kind == \"code\"` 块：若内容实际为自然语言示例、图注或提示词，"
    "请保留原有换行、引号与冒号标签结构并完整准确地翻译为目标语种；若包含真实代码语法，"
    "请保留关键字、变量/类名与缩进结构，仅翻译注释、文档说明及人类可读文案，"
    "并原样保留所有 `<<MATH_*>>`/`<<CITE_*>>` 占位符。"
)
_RETRYABLE_HTTP_STATUS_CODES = {429, 500, 502, 503, 504}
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
    source_regions_json TEXT NOT NULL DEFAULT '[]',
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


def _display_target_lang(target_lang: str) -> str:
    """将语种代码映射为自然语言名称，避免模型把 `(zh-CN)` 等代码抄入译文或术语表。"""
    raw = (target_lang or "zh-CN").strip()
    if not raw:
        return "简体中文"
    return _TARGET_LANG_LABELS.get(raw.lower(), raw)


def _sanitize_glossary(
    glossary: dict[str, str] | None,
    target_lang: str = "zh-CN",  # noqa: ARG001
) -> dict[str, str]:
    """确定性清洗术语表译名中残留的 `(zh-CN)` / `[zh-CN]` 等语言代码后缀。"""
    if not glossary or not isinstance(glossary, dict):
        return {}
    cleaned: dict[str, str] = {}
    for raw_k, raw_v in glossary.items():
        k = str(raw_k or "").strip()
        v = str(raw_v or "").strip()
        if not k or not v:
            continue
        v = _LANG_CODE_SUFFIX_PAREN_RE.sub("", v)
        v = _LANG_CODE_TRAILING_RE.sub("", v)
        v = re.sub(r"\s{2,}", " ", v).strip()
        if v:
            cleaned[k] = v
    return cleaned


def _split_pipe_cells(line: str) -> list[str]:
    """公式感知的表格竖线切分：跳过 `$...$`、`$$...$$`、`\\(...\\)`、`\\[...\\]` 内的 `|`。"""
    if not line or "|" not in line:
        return [line] if line is not None else []
    cells: list[str] = []
    start = 0
    i = 0
    n = len(line)
    in_math: str | None = None
    while i < n:
        ch = line[i]
        if ch == "\\" and i + 1 < n:
            nxt = line[i + 1]
            if in_math is None:
                if nxt == "(":
                    in_math = "\\)"
                    i += 2
                    continue
                if nxt == "[":
                    in_math = "\\]"
                    i += 2
                    continue
            elif in_math == "\\)" and nxt == ")":
                in_math = None
                i += 2
                continue
            elif in_math == "\\]" and nxt == "]":
                in_math = None
                i += 2
                continue
            i += 2
            continue
        if ch == "$":
            if i + 1 < n and line[i + 1] == "$":
                if in_math == "$$":
                    in_math = None
                elif in_math is None:
                    in_math = "$$"
                i += 2
                continue
            if in_math == "$":
                in_math = None
            elif in_math is None:
                in_math = "$"
            i += 1
            continue
        if ch == "|" and in_math is None:
            cells.append(line[start:i].strip())
            start = i + 1
        i += 1
    cells.append(line[start:].strip())
    return cells


def _extract_script_tags(text: str) -> list[str]:
    """提取并标准化文本中所有 `<sup>...</sup>` 与 `<sub>...</sub>` 标签序列。"""
    if not text:
        return []
    out: list[str] = []
    for match in _SCRIPT_TAG_RE.finditer(text):
        tag = match.group(1).lower()
        inner = re.sub(r"\s+", "", match.group(2))
        if inner:
            out.append(f"<{tag}>{inner}</{tag}>")
    return out


def _is_non_translatable_table_cell(cell: str) -> bool:
    """保守判定单个表格单元格是否为无需翻译的纯数值、科学计数法、符号或纯占位符格。

    凡包含任意英文单词（如 `Model`、`Variants`、`LLM`、`OPRO<br>LMX`、`Transformer (base)`）
    的单元格一律返回 False，确保放行送译。
    """
    raw = (cell or "").strip()
    if not raw:
        return False
    # 允许内部以 <br> 分隔多行数值，逐行判定
    parts = [p.strip() for p in re.split(r"<br\s*/?>", raw, flags=re.IGNORECASE)]
    parts = [p for p in parts if p]
    if not parts:
        return False

    for part in parts:
        # 将纯数字/符号上标转换为 ^{...} / _{...} 便于科学计数法正则精确校验；含字母的标签直接判 False
        def _convert_script(m: re.Match[str]) -> str:
            tag = m.group(1).lower()
            inner = re.sub(r"\s+", "", m.group(2))
            if not re.fullmatch(r"[+-]?(?:\d+(?:\.\d+)?|\.\d+)?[*†‡]?", inner):
                return f"__BAD_SCRIPT_{inner}__"
            op = "^" if tag == "sup" else "_"
            return f"{op}{{{inner}}}"

        candidate = _SCRIPT_TAG_RE.sub(_convert_script, part)
        if "__BAD_SCRIPT_" in candidate:
            return False
        # 仍有残留 HTML 标签（非 <br>/<sup>/<sub>）时保守放行送译
        if _HTML_TAG_RE.search(candidate):
            return False

        # 纯占位符/符号格
        if _PLACEHOLDER_ONLY_CELL_RE.match(candidate) and _PLACEHOLDER_PATTERN.search(candidate):
            continue
        if _SYMBOL_ONLY_CELL_RE.match(candidate):
            continue

        # 括号包裹的纯数值（如 `(28.4)`、`(-1.2%)`）
        unwrapped = candidate
        if unwrapped.startswith("(") and unwrapped.endswith(")"):
            unwrapped = unwrapped[1:-1].strip()
        if _NUMERIC_ATOM_RE.match(unwrapped):
            continue

        # 允许以 ` / ` 或 ` - ` / ` – ` 连接的纯数值区间（如 `10 - 20`、`1.2 / 3.4`）
        sub_nums = [s.strip() for s in re.split(r"\s*(?:/|–|—|\s-\s)\s*", unwrapped) if s.strip()]
        if len(sub_nums) >= 2 and all(
            _NUMERIC_ATOM_RE.match(s) or _SYMBOL_ONLY_CELL_RE.match(s) for s in sub_nums
        ):
            continue

        return False

    return True


def _fold_table_numeric_cells(text: str, mapping: dict[str, str]) -> str:
    """将表格体行中连续 1 个或多个纯数值/指数/符号单元格折叠为单个 `<<NUM_k>>` 占位符。"""
    if not text or "|" not in text:
        return text
    num_idx = 0
    lines = text.split("\n")
    out_lines: list[str] = []
    for line in lines:
        cells = _split_pipe_cells(line)
        if len(cells) < 2:
            out_lines.append(line)
            continue
        new_parts: list[str] = []
        run: list[str] = []

        def _flush_run() -> None:
            nonlocal num_idx
            if not run:
                return
            token = f"<<NUM_{num_idx}>>"
            num_idx += 1
            mapping[token] = " | ".join(run)
            new_parts.append(token)
            run.clear()

        for cell in cells:
            if _is_non_translatable_table_cell(cell):
                run.append(cell)
            else:
                _flush_run()
                new_parts.append(cell)
        _flush_run()
        out_lines.append(" | ".join(new_parts))
    return "\n".join(out_lines)


def _normalize_metric_str(raw: str) -> str:
    """标准化小数/百分比/科学计数法字符串，消除千分位逗号与 `%` 前空白。"""
    return re.sub(r"\s+", "", raw.replace(",", "")).lower()


def _extract_exact_metrics(protected_source: str) -> list[str]:
    """提取源文本中非占位符区域的精确科学指标（小数、百分比、科学计数法），跳过普通小整数。"""
    stripped = _PLACEHOLDER_PATTERN.sub(" ", protected_source or "")
    stripped = _SCRIPT_TAG_RE.sub(" ", stripped)
    seen: list[str] = []
    for match in _EXACT_METRIC_RE.finditer(stripped):
        val = match.group(0).strip()
        norm = _normalize_metric_str(val)
        if norm and norm not in seen:
            seen.append(norm)
    return seen


def _metric_present_in_text(metric_norm: str, normalized_target: str) -> bool:
    """判断标准化指标是否仍存在于标准化译文中（兼容 `.5` 与 `0.5` 等价写法）。"""
    if metric_norm in normalized_target:
        return True
    if metric_norm.startswith(".") and f"0{metric_norm}" in normalized_target:
        return True
    if metric_norm.startswith("0.") and metric_norm[1:] in normalized_target:
        return True
    return False


def _validate_translation_candidate(
    *,
    source_text: str,
    protected_source: str,
    candidate_raw: str,
    restored_text: str,
    target_lang: str,
    block_type: str,
) -> tuple[bool, str]:
    """统一确定性译文校验器（4 道零延迟闸门），拦截任何损坏占位符、失真表格或未译短句。

    返回：
        `(is_valid, reason)`，校验通过时 `reason` 为空字符串。
    """
    raw = (candidate_raw or "").strip()
    restored = (restored_text or "").strip()
    if not raw or not restored:
        return False, "模型返回了空译文"

    # 闸门 2a：占位符多重集 1:1 严格一致
    expected_ph = Counter(_PLACEHOLDER_PATTERN.findall(protected_source))
    actual_ph = Counter(_PLACEHOLDER_PATTERN.findall(raw))
    if actual_ph != expected_ph:
        missing = expected_ph - actual_ph
        extra = actual_ph - expected_ph
        parts: list[str] = []
        if missing:
            miss_str = ", ".join(sorted(missing.elements()))
            parts.append(f"缺失 {miss_str}")
        if extra:
            extra_str = ", ".join(sorted(extra.elements()))
            parts.append(f"多余/重复/篡改 {extra_str}")
        return False, f"公式/引用/数值占位符不一致（{'；'.join(parts)}）"

    # 闸门 2b：残缺或未还原占位符碎片
    raw_without_valid = _PLACEHOLDER_PATTERN.sub(" ", raw)
    if _BROKEN_PLACEHOLDER_RE.search(raw_without_valid) or _BROKEN_PLACEHOLDER_RE.search(restored):
        return False, "译文存在残缺或未还原的占位符碎片"

    # 闸门 3a：<sup>/<sub> 标签守恒
    expected_scripts = Counter(_extract_script_tags(source_text))
    actual_scripts = Counter(_extract_script_tags(restored))
    if actual_scripts != expected_scripts:
        return False, "上下标标签（<sup>/<sub>）丢失或被篡改"

    # 闸门 3b：表格体总单元格数对齐（公式感知切分）
    if block_type == "table":
        src_body_lines = [
            _split_pipe_cells(ln) for ln in (source_text or "").split("\n")
        ]
        src_table_lines = [cells for cells in src_body_lines if len(cells) >= 2]
        if src_table_lines:
            src_total = sum(len(cells) for cells in src_table_lines)
            dst_body_lines = [
                _split_pipe_cells(ln) for ln in restored.split("\n")
            ]
            dst_table_lines = [cells for cells in dst_body_lines if len(cells) >= 2]
            dst_total = sum(len(cells) for cells in dst_table_lines)
            if dst_total != src_total:
                return (
                    False,
                    f"表格单元格数量不一致（原文 {src_total} 格，译文 {dst_total} 格）",
                )

    # 闸门 3c：精确科学数值指标（小数/百分比/科学计数法）守恒，刻意豁免普通整数
    exact_metrics = _extract_exact_metrics(protected_source)
    if exact_metrics:
        norm_dst = _normalize_metric_str(restored)
        missing_metrics = [m for m in exact_metrics if not _metric_present_in_text(m, norm_dst)]
        if missing_metrics:
            return False, f"精确数值指标缺失或被篡改：{', '.join(missing_metrics[:5])}"

    # 闸门 4：中文未翻译检测（含短句拦截）
    if _is_untranslated_zh(source_text, restored, target_lang):
        return False, "译文未翻译为中文（仍为英文原文或短句）"

    return True, ""


def protect_placeholders(
    text: str,
    *,
    keep_abnormal_math: bool = False,
    protect_table_numerics: bool = False,
) -> tuple[str, dict[str, str]]:
    """将文本中的 LaTeX 公式与文献引用标记替换为不可译占位符以防翻译破坏。

    参数：
        text：待保护的原始文本。
        keep_abnormal_math：为 True 时，仅将合法公式替换为 `<<MATH_*>>`，
            疑似损坏的异常公式直接保留原文交由 LLM 顺带修正。
        protect_table_numerics：为 True 时，额外将表格体行中连续的纯数值/科学计数法/符号单元格
            折叠为单个 `<<NUM_*>>` 占位符，物理级防止 LLM 篡改数值与指数。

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
    if protect_table_numerics:
        protected = _fold_table_numeric_cells(protected, mapping)
    return protected, mapping


def restore_placeholders(text: str, placeholder_map: dict[str, str]) -> str:
    """按占位符映射将翻译结果中的 `<<NUM_*>>`、`<<MATH_*>>` 与 `<<CITE_*>>` 无损还原为原文。

    参数：
        text：模型翻译后的文本。
        placeholder_map：`protect_placeholders()` 返回的占位符映射字典。
    """
    if not text or not placeholder_map:
        return text or ""
    restored = text
    # 先展开外层折叠的 <<NUM_*>>（内部可能包含 <<MATH_*>> / <<CITE_*>>），再还原公式与引用
    for token, original in placeholder_map.items():
        if token.startswith("<<NUM_"):
            restored = restored.replace(token, original)
    for token, original in placeholder_map.items():
        if not token.startswith("<<NUM_"):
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
    has_contact = bool(_URL_RE.search(cleaned) or _EMAIL_RE.search(cleaned) or _DOI_RE.search(cleaned))
    if has_contact:
        rest = _URL_RE.sub(" ", cleaned)
        rest = _EMAIL_RE.sub(" ", rest)
        rest = _DOI_RE.sub(" ", rest)
        rest = _METADATA_LABELS_RE.sub(" ", rest)
        rest_letters = len(_ASCII_LETTER_RE.findall(rest))
        if rest_letters < 15:
            return True

        # 1b) 首页「人名 + 机构 + 邮箱/URL/DOI」复合块（严格排除含正文句式或动词的文本）
        rest_no_marks = re.sub(r"[*†‡§¶#]+", " ", rest)
        rest_no_marks = re.sub(r"[,;:()\[\]{}]+", " ", rest_no_marks)
        tokens = [tok.strip() for tok in rest_no_marks.split() if tok.strip()]
        if rest_letters <= 80 and 1 <= len(tokens) <= 14:
            all_meta_tokens = True
            has_proper = False
            for tok in tokens:
                low = tok.lower()
                if low in _CONTACT_PROSE_WORDS:
                    all_meta_tokens = False
                    break
                if low in _AFFIL_CONNECTORS:
                    continue
                if _CONTACT_TOKEN_RE.match(tok):
                    if len(tok.rstrip(".")) >= 2 and not tok.isdigit() and tok != "&":
                        has_proper = True
                else:
                    all_meta_tokens = False
                    break
            if all_meta_tokens and has_proper:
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

    src_clean = _HTML_TAG_RE.sub(" ", _strip_math_and_cites(source_text))
    src_ascii = len(_ASCII_LETTER_RE.findall(src_clean))
    src_cjk = len(_CJK_CHAR_RE.findall(src_clean))
    src_nonspace = len(re.sub(r"\s+", "", src_clean))
    src_cjk_ratio = (src_cjk / src_nonspace) if src_nonspace > 0 else 0.0

    dst_clean = _HTML_TAG_RE.sub(" ", _strip_math_and_cites(translated_text))
    dst_cjk = len(_CJK_CHAR_RE.findall(dst_clean))
    dst_nonspace = len(re.sub(r"\s+", "", dst_clean))
    dst_cjk_ratio = (dst_cjk / dst_nonspace) if dst_nonspace > 0 else 0.0

    if src_ascii >= 25 and src_cjk_ratio < 0.10:
        same_as_source = re.sub(r"\s+", "", translated_text) == re.sub(r"\s+", "", source_text)
        if dst_cjk < 4 or dst_cjk_ratio < 0.12 or same_as_source:
            return True

    # 短句拦截（8 <= src_ascii < 25）：仅在译文无中文且近似原样抄回时判定，避免误杀专名/缩写
    if 8 <= src_ascii < 25 and src_cjk_ratio < 0.10 and dst_cjk == 0:
        src_norm = re.sub(r"[^a-z0-9]+", "", src_clean.lower())
        dst_norm = re.sub(r"[^a-z0-9]+", "", dst_clean.lower())
        if src_norm and src_norm == dst_norm:
            words = re.findall(r"[A-Za-z]{2,}", src_clean)
            if len(words) >= 2:
                has_fn_word = any(w.lower() in _SHORT_SENTENCE_FUNCTION_WORDS for w in words)
                ends_sentence = src_clean.strip().endswith((".", "?", "!"))
                has_lower_word = any(w.islower() for w in words)
                if has_fn_word or (ends_sentence and has_lower_word):
                    return True

    return False


def _normalize_script_markup(line: str) -> str:
    """规范化 `<sup>`/`<sub>` 标签内部多余空白并剔除空标签。"""
    s = _SCRIPT_OUTER_OPEN_RE.sub(lambda m: f"<{m.group(1).lower()}>", line)
    s = _SCRIPT_OUTER_CLOSE_RE.sub(lambda m: f"</{m.group(1).lower()}>", s)
    s = _SCRIPT_TAG_RE.sub(
        lambda m: f"<{m.group(1).lower()}>{m.group(2).strip()}</{m.group(1).lower()}>",
        s,
    )
    prev = None
    while prev != s:
        prev = s
        s = _EMPTY_SCRIPT_TAG_RE.sub("", s)
    return s


def _normalize_cell_lines(raw_text: str) -> str:
    """规范化单个表格单元格内的多行文本，以 `<br>` 保留显式换行边界并保留 `<sup>`/`<sub>`。

    参数：
        raw_text：单元格内部拼接后的原始文本（含 `\\n` 换行标记）。
    """
    lines = [
        _normalize_script_markup(re.sub(r"[ \t\r\f\v]+", " ", line).strip())
        for line in (raw_text or "").replace("\r\n", "\n").replace("\r", "\n").split("\n")
    ]
    non_empty = [line for line in lines if line]
    return "<br>".join(non_empty)


class _TableTextExtractor(HTMLParser):
    """从 MinerU 表格 HTML 中按单元格 `td`/`th` 提取文本，保留 `<br>` 换行边界与 `<sup>`/`<sub>` 上下标。"""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.cells: list[str] = []
        self.segments: list[str] = []
        self._cell_depth = 0
        self._script_stack: list[str] = []
        self._cell_parts: list[str] = []
        self._outside_parts: list[str] = []

    def _close_open_scripts(self) -> None:
        """闭合单元格内尚未配对的 `<sup>`/`<sub>` 标签，防止畸形 HTML 破坏结构。"""
        while self._script_stack:
            tag = self._script_stack.pop()
            self._cell_parts.append(f"</{tag}>")

    def _flush_outside(self) -> None:
        """将单元格外部的非空兜底文本按行刷入 `segments`，防止极端 HTML 丢字。"""
        if not self._outside_parts:
            return
        raw = "".join(self._outside_parts)
        self._outside_parts = []
        for line in raw.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
            cleaned = _normalize_script_markup(re.sub(r"[ \t\r\f\v]+", " ", line).strip())
            if cleaned:
                self.segments.append(cleaned)

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        """追踪单元格边界、`<br>` 换行标签及 `<sup>`/`<sub>` 上下标标签。"""
        low = tag.lower()
        if low in ("td", "th"):
            if self._cell_depth == 0:
                self._flush_outside()
                self._cell_parts = []
                self._script_stack = []
            self._cell_depth += 1
        elif low == "br":
            if self._cell_depth > 0:
                self._cell_parts.append("\n")
            else:
                self._flush_outside()
        elif low in ("sup", "sub") and self._cell_depth > 0:
            self._cell_parts.append(f"<{low}>")
            self._script_stack.append(low)

    def handle_endtag(self, tag: str) -> None:
        """闭合单元格、`<sup>`/`<sub>` 或块级子标签时保留语义结构。"""
        low = tag.lower()
        if low in ("sup", "sub") and self._cell_depth > 0:
            if low in self._script_stack:
                while self._script_stack:
                    open_tag = self._script_stack.pop()
                    self._cell_parts.append(f"</{open_tag}>")
                    if open_tag == low:
                        break
        elif low in ("td", "th") and self._cell_depth > 0:
            self._cell_depth -= 1
            if self._cell_depth == 0:
                self._close_open_scripts()
                cell_text = _normalize_cell_lines("".join(self._cell_parts))
                self._cell_parts = []
                if cell_text:
                    self.cells.append(cell_text)
                    self.segments.append(cell_text)
        elif low in ("p", "div", "li"):
            if self._cell_depth > 0:
                self._cell_parts.append("\n")
            else:
                self._flush_outside()
        elif low == "caption" and self._cell_depth == 0:
            self._flush_outside()

    def handle_data(self, data: str) -> None:
        """收集单元格内部或外部的文本数据。参数：data 为 HTML 标签内的文本内容。"""
        if self._cell_depth > 0:
            self._cell_parts.append(data)
        else:
            self._outside_parts.append(data)

    def close(self) -> None:
        """结束解析时冲刷任何未闭合的单元格或兜底文本。"""
        super().close()
        if self._cell_parts:
            self._close_open_scripts()
            cell_text = _normalize_cell_lines("".join(self._cell_parts))
            self._cell_parts = []
            if cell_text:
                self.cells.append(cell_text)
                self.segments.append(cell_text)
        self._flush_outside()


def _extract_table_readable_text(table_html: str) -> str:
    """提取表格 HTML 中的可读文本（单元格间以 ` | ` 分隔，单元格内换行保留为 `<br>`）。

    参数：
        table_html：MinerU 表格块的 HTML 字符串。
    """
    if not table_html or not table_html.strip():
        return ""
    parser = _TableTextExtractor()
    parser.feed(table_html)
    parser.close()
    return " | ".join(parser.segments)


def _normalize_source_regions(
    raw_regions: Any,
    *,
    fallback_page: int,
    fallback_bbox: Any,
) -> list[dict[str, Any]]:
    """规整块的 1 对多 `source_regions` 列表；缺失时按主锚点 `(fallback_page, fallback_bbox)` 兜底。

    参数：
        raw_regions：来自 MinerU 或 SQLite 的原始区域列表。
        fallback_page：主锚点 1-based 页码。
        fallback_bbox：主锚点四元坐标框。
    """
    regions: list[dict[str, Any]] = []
    if isinstance(raw_regions, list):
        for item in raw_regions:
            if not isinstance(item, dict):
                continue
            try:
                page = int(item.get("pdf_page"))
            except (TypeError, ValueError):
                continue
            bbox = item.get("bbox")
            if (
                page >= 1
                and isinstance(bbox, (list, tuple))
                and len(bbox) == 4
            ):
                try:
                    coords = [float(v) for v in bbox]
                except (TypeError, ValueError):
                    continue
                if coords[2] > coords[0] and coords[3] > coords[1]:
                    regions.append({"pdf_page": page, "bbox": [round(v) for v in coords]})
    if regions:
        return regions
    if isinstance(fallback_bbox, (list, tuple)) and len(fallback_bbox) == 4 and fallback_page >= 1:
        try:
            coords = [float(v) for v in fallback_bbox]
        except (TypeError, ValueError):
            return []
        if coords[2] > coords[0] and coords[3] > coords[1]:
            return [{"pdf_page": int(fallback_page), "bbox": [round(v) for v in coords]}]
    return []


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
        self._migrate_schema()
        self._conn.commit()

    def _migrate_schema(self) -> None:
        """检查老库表结构并平滑补齐新增列（如 `source_regions_json`），避免零停机升级报错。"""
        cols = {
            str(row["name"])
            for row in self._conn.execute("PRAGMA table_info(translation_blocks)").fetchall()
        }
        if "source_regions_json" not in cols:
            self._conn.execute(
                "ALTER TABLE translation_blocks ADD COLUMN source_regions_json TEXT NOT NULL DEFAULT '[]'"
            )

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
                self._backfill_source_regions(lang, document)
                self._backfill_structured_blocks(lang, document)
                self._backfill_footnotes(lang, document)
                self._backfill_table_scripts(lang, document)
                cleaned_glossary = self._sanitize_cached_glossary(lang)
                self.repair_untranslated_blocks(lang)
                return {
                    "target_lang": row["target_lang"],
                    "content_list_sha256": row["content_list_sha256"],
                    "source_lang": row["source_lang"],
                    "glossary": cleaned_glossary,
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
                source_regions = _normalize_source_regions(
                    block.get("source_regions"),
                    fallback_page=pdf_page,
                    fallback_bbox=block.get("bbox"),
                )
                source_regions_json = json.dumps(source_regions, ensure_ascii=False)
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
                elif btype == "algorithm":
                    source_text = (block.get("text") or "").strip()
                    status = "pending" if source_text else "skipped"
                elif btype in ("equation", "ref_text", "code"):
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
                elif btype == "page_footnote":
                    source_text = (block.get("text") or "").strip()
                    if not source_text:
                        status = "skipped"
                    elif _is_passthrough_metadata(source_text):
                        translated_text = source_text
                        status = "skipped"
                    else:
                        status = "pending"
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
                        source_regions_json,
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
                        text_level, bbox_json, source_regions_json, source_text, translated_text,
                        img_path, table_html, status, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
        """读取指定目标语种的元信息与术语表（自动清洗历史污染的语言代码后缀）。"""
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM translation_meta WHERE target_lang = ?", (target_lang,)
            ).fetchone()
            if row is None:
                return None
            raw_glossary = json.loads(row["glossary_json"] or "{}")
            cleaned_glossary = _sanitize_glossary(raw_glossary, target_lang)
            if cleaned_glossary != raw_glossary:
                now = _utc_now()
                with self._conn:
                    self._conn.execute(
                        "UPDATE translation_meta SET glossary_json = ?, updated_at = ? WHERE target_lang = ?",
                        (json.dumps(cleaned_glossary, ensure_ascii=False), now, target_lang),
                    )
            return {
                "target_lang": row["target_lang"],
                "content_list_sha256": row["content_list_sha256"],
                "source_lang": row["source_lang"],
                "glossary": cleaned_glossary,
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

    def _backfill_source_regions(self, target_lang: str, document: MinerUDocument) -> int:
        """在不重译的前提下，为旧缓存块补写从 `layout.json` 等提取的 1 对多 `source_regions_json`。

        参数：
            target_lang：目标翻译语种（如 `"zh-CN"`）。
            document：当前论文的 `MinerUDocument` 实例。
        """
        candidates: list[tuple[str, str]] = []
        for idx, block in enumerate(document.blocks):
            regions = _normalize_source_regions(
                block.get("source_regions"),
                fallback_page=int(block.get("page_idx", 0)) + 1,
                fallback_bbox=block.get("bbox"),
            )
            if len(regions) > 1:
                candidates.append((document.block_id(idx), json.dumps(regions, ensure_ascii=False)))
        if not candidates:
            return 0

        with self._lock:
            existing_rows = self._conn.execute(
                "SELECT block_id, source_regions_json FROM translation_blocks WHERE target_lang = ?",
                (target_lang,),
            ).fetchall()
            existing_map = {str(r["block_id"]): str(r["source_regions_json"] or "[]") for r in existing_rows}
            updates: list[tuple[str, str, str, str]] = []
            now = _utc_now()
            for bid, regions_json in candidates:
                if bid not in existing_map:
                    continue
                try:
                    cur = json.loads(existing_map[bid])
                except ValueError:
                    cur = []
                if not isinstance(cur, list) or len(cur) < len(json.loads(regions_json)):
                    updates.append((regions_json, now, target_lang, bid))
            if not updates:
                return 0
            with self._conn:
                self._conn.executemany(
                    """
                    UPDATE translation_blocks
                    SET source_regions_json = ?, updated_at = ?
                    WHERE target_lang = ? AND block_id = ?
                    """,
                    updates,
                )
            return len(updates)

    def _backfill_structured_blocks(self, target_lang: str, document: MinerUDocument) -> int:
        """迁移旧缓存结构化块：保持 `code` 原样 `skipped`，自动解锁未译 `algorithm` 为 `pending`。

        参数：
            target_lang：目标翻译语种（如 `"zh-CN"`）。
            document：当前论文的 `MinerUDocument` 实例。

        返回：
            本次补写或解锁迁移的块数量。
        """
        lang = (target_lang or "zh-CN").strip() or "zh-CN"
        code_candidates: list[tuple[str, int, str, str]] = []
        algo_candidates: list[tuple[str, int, str, str]] = []
        for idx, block in enumerate(document.blocks):
            btype = str(block.get("type") or "")
            if btype not in ("algorithm", "code"):
                continue
            source_text = (block.get("text") or "").strip()
            if not source_text:
                continue
            img_path = str(block.get("img_path") or "")
            entry = (document.block_id(idx), int(block.get("page_idx", 0)) + 1, source_text, img_path)
            if btype == "code":
                code_candidates.append(entry)
            else:
                algo_candidates.append(entry)

        if not code_candidates and not algo_candidates:
            return 0

        with self._lock:
            existing_rows = self._conn.execute(
                """
                SELECT block_id, block_type, source_text, translated_text, status
                FROM translation_blocks
                WHERE target_lang = ?
                  AND block_type IN ('algorithm', 'code')
                """,
                (lang,),
            ).fetchall()
            existing_map = {str(r["block_id"]): r for r in existing_rows}

            code_updates = [
                (bid, page, src, img_path)
                for bid, page, src, img_path in code_candidates
                if bid in existing_map
                and (
                    str(existing_map[bid]["source_text"] or "").strip() != src
                    or str(existing_map[bid]["translated_text"] or "").strip() != src
                    or str(existing_map[bid]["status"] or "") != "skipped"
                )
            ]

            algo_updates: list[tuple[str, int, str, str]] = []
            for bid, page, src, img_path in algo_candidates:
                row = existing_map.get(bid)
                if row is None:
                    continue
                cur_src = str(row["source_text"] or "").strip()
                cur_dst = str(row["translated_text"] or "").strip()
                cur_status = str(row["status"] or "")
                same_verbatim = bool(cur_dst) and re.sub(r"\s+", "", cur_dst) == re.sub(r"\s+", "", src)
                needs_unlock = (
                    cur_src != src
                    or cur_status == "skipped"
                    or (same_verbatim and _is_untranslated_zh(src, cur_dst, lang))
                )
                if needs_unlock:
                    algo_updates.append((bid, page, src, img_path))

            if not code_updates and not algo_updates:
                return 0

            now = _utc_now()
            with self._conn:
                if code_updates:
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
                        [(src, src, img_path, now, lang, bid) for bid, _, src, img_path in code_updates],
                    )
                    for page in sorted({page for _, page, _, _ in code_updates}):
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

                if algo_updates:
                    self._conn.executemany(
                        """
                        UPDATE translation_blocks
                        SET source_text = ?,
                            translated_text = '',
                            img_path = CASE WHEN trim(img_path) = '' THEN ? ELSE img_path END,
                            status = 'pending',
                            updated_at = ?
                        WHERE target_lang = ? AND block_id = ?
                        """,
                        [(src, img_path, now, lang, bid) for bid, _, src, img_path in algo_updates],
                    )
                    for page in sorted({page for _, page, _, _ in algo_updates}):
                        self._conn.execute(
                            """
                            UPDATE translation_pages
                            SET status = 'idle', error = NULL, updated_at = ?
                            WHERE target_lang = ? AND pdf_page = ? AND status = 'done'
                            """,
                            (now, lang, page),
                        )

            return len(code_updates) + len(algo_updates)

    def _sanitize_cached_glossary(self, target_lang: str) -> dict[str, str]:
        """检测并原地清洗历史缓存 `glossary_json` 中污染的 `(zh-CN)` 后缀。"""
        with self._lock:
            row = self._conn.execute(
                "SELECT glossary_json FROM translation_meta WHERE target_lang = ?",
                (target_lang,),
            ).fetchone()
            if row is None:
                return {}
            try:
                raw_glossary = json.loads(row["glossary_json"] or "{}")
            except ValueError:
                raw_glossary = {}
            cleaned = _sanitize_glossary(raw_glossary, target_lang)
            if cleaned != raw_glossary:
                now = _utc_now()
                with self._conn:
                    self._conn.execute(
                        "UPDATE translation_meta SET glossary_json = ?, updated_at = ? WHERE target_lang = ?",
                        (json.dumps(cleaned, ensure_ascii=False), now, target_lang),
                    )
            return cleaned

    def _backfill_footnotes(self, target_lang: str, document: MinerUDocument) -> int:
        """增量回填旧缓存中缺失正文的 `page_footnote` 记录，仅重置对应页为 `idle`。"""
        lang = (target_lang or "zh-CN").strip() or "zh-CN"
        candidates: list[tuple[str, int, str]] = []
        for idx, block in enumerate(document.blocks):
            if str(block.get("type") or "") != "page_footnote":
                continue
            text = (block.get("text") or "").strip()
            if not text:
                continue
            candidates.append((document.block_id(idx), int(block.get("page_idx", 0)) + 1, text))
        if not candidates:
            return 0

        with self._lock:
            rows = self._conn.execute(
                """
                SELECT block_id, source_text
                FROM translation_blocks
                WHERE target_lang = ? AND block_type = 'page_footnote'
                """,
                (lang,),
            ).fetchall()
            existing = {str(r["block_id"]): str(r["source_text"] or "").strip() for r in rows}
            updates_pending: list[tuple[str, int, str]] = []
            updates_skipped: list[tuple[str, int, str]] = []
            for bid, page, src in candidates:
                if bid not in existing or existing[bid]:
                    continue
                if _is_passthrough_metadata(src):
                    updates_skipped.append((bid, page, src))
                else:
                    updates_pending.append((bid, page, src))
            if not updates_pending and not updates_skipped:
                return 0
            now = _utc_now()
            with self._conn:
                if updates_skipped:
                    self._conn.executemany(
                        """
                        UPDATE translation_blocks
                        SET source_text = ?, translated_text = ?, status = 'skipped', updated_at = ?
                        WHERE target_lang = ? AND block_id = ?
                        """,
                        [(src, src, now, lang, bid) for bid, _, src in updates_skipped],
                    )
                if updates_pending:
                    self._conn.executemany(
                        """
                        UPDATE translation_blocks
                        SET source_text = ?, translated_text = '', status = 'pending', updated_at = ?
                        WHERE target_lang = ? AND block_id = ?
                        """,
                        [(src, now, lang, bid) for bid, _, src in updates_pending],
                    )
                    for page in sorted({page for _, page, _ in updates_pending}):
                        self._conn.execute(
                            """
                            UPDATE translation_pages
                            SET status = 'idle', error = NULL, updated_at = ?
                            WHERE target_lang = ? AND pdf_page = ? AND status = 'done'
                            """,
                            (now, lang, page),
                        )
            return len(updates_pending) + len(updates_skipped)

    def _backfill_table_scripts(self, target_lang: str, document: MinerUDocument) -> int:
        """增量自愈旧缓存中丢失 `<sup>`/`<sub>` 标签的表格块，仅将受影响页复位为 `idle`。"""
        lang = (target_lang or "zh-CN").strip() or "zh-CN"
        table_src_by_id: dict[str, tuple[int, str, str]] = {}
        for idx, block in enumerate(document.blocks):
            if str(block.get("type") or "") != "table":
                continue
            html = str(block.get("table_body") or "")
            if not re.search(r"<(?:sup|sub)[\s>]", html, re.IGNORECASE):
                continue
            cap = "\n".join(block.get("table_caption") or []).strip()
            foot = "\n".join(block.get("table_footnote") or []).strip()
            body_text = _extract_table_readable_text(html)
            full_src = "\n".join(p for p in (cap, body_text, foot) if p)
            table_src_by_id[document.block_id(idx)] = (int(block.get("page_idx", 0)) + 1, html, full_src)
        if not table_src_by_id:
            return 0

        with self._lock:
            rows = self._conn.execute(
                """
                SELECT block_id, pdf_page, source_text, translated_text, table_html, status
                FROM translation_blocks
                WHERE target_lang = ? AND block_type = 'table'
                """,
                (lang,),
            ).fetchall()
            re_pending_pages: set[int] = set()
            re_pending_updates: list[tuple[str, str, str, str, str]] = []
            src_only_updates: list[tuple[str, str, str, str, str]] = []
            now = _utc_now()
            for row in rows:
                bid = str(row["block_id"])
                if bid not in table_src_by_id:
                    continue
                page, html, full_src = table_src_by_id[bid]
                cur_src = str(row["source_text"] or "")
                cur_dst = str(row["translated_text"] or "")
                cur_status = str(row["status"] or "")
                src_has_script = bool(re.search(r"<(?:sup|sub)>", cur_src, re.IGNORECASE))
                if src_has_script:
                    continue
                dst_has_script = bool(re.search(r"<(?:sup|sub)>", cur_dst, re.IGNORECASE))
                if cur_status == "done" and not dst_has_script:
                    re_pending_updates.append((full_src, html, now, lang, bid))
                    re_pending_pages.add(page)
                else:
                    src_only_updates.append((full_src, html, now, lang, bid))
            if not re_pending_updates and not src_only_updates:
                return 0
            with self._conn:
                if src_only_updates:
                    self._conn.executemany(
                        """
                        UPDATE translation_blocks
                        SET source_text = ?, table_html = ?, updated_at = ?
                        WHERE target_lang = ? AND block_id = ?
                        """,
                        src_only_updates,
                    )
                if re_pending_updates:
                    self._conn.executemany(
                        """
                        UPDATE translation_blocks
                        SET source_text = ?, table_html = ?, translated_text = '', status = 'pending', updated_at = ?
                        WHERE target_lang = ? AND block_id = ?
                        """,
                        re_pending_updates,
                    )
                    for page in sorted(re_pending_pages):
                        self._conn.execute(
                            """
                            UPDATE translation_pages
                            SET status = 'idle', error = NULL, updated_at = ?
                            WHERE target_lang = ? AND pdf_page = ? AND status = 'done'
                            """,
                            (now, lang, page),
                        )
            return len(re_pending_updates) + len(src_only_updates)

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

            # 1) 自愈旧缓存中因作者名单/纯 URL/邮箱等元数据被误标为 failed/pending 的正文/脚注块
            meta_rows = self._conn.execute(
                """
                SELECT block_id, pdf_page, source_text
                FROM translation_blocks
                WHERE target_lang = ?
                  AND status IN ('failed', 'pending')
                  AND block_type IN ('text', 'page_footnote')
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
                  AND block_type IN ('title', 'text', 'image', 'table', 'algorithm', 'page_footnote')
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
        pdf_page = int(row["pdf_page"])
        bbox = json.loads(row["bbox_json"] or "[]")
        raw_regions_str = row["source_regions_json"] if "source_regions_json" in row.keys() else "[]"
        try:
            parsed_regions = json.loads(raw_regions_str or "[]")
        except ValueError:
            parsed_regions = []
        source_regions = _normalize_source_regions(
            parsed_regions,
            fallback_page=pdf_page,
            fallback_bbox=bbox,
        )
        return {
            "block_id": row["block_id"],
            "block_index": int(row["block_index"]),
            "pdf_page": pdf_page,
            "block_type": row["block_type"],
            "text_level": int(row["text_level"]),
            "bbox": bbox,
            "source_regions": source_regions,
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


def _sleep_interruptible(
    seconds: float,
    cancel_event: threading.Event | None = None,
    *,
    slice_sec: float = 0.2,
) -> bool:
    """按小时间片执行可中断等待；返回 False 表示等待途中收到取消信号。"""
    remaining = max(0.0, float(seconds))
    if remaining <= 0:
        return not (cancel_event is not None and cancel_event.is_set())
    if cancel_event is None:
        time.sleep(remaining)
        return True
    while remaining > 0:
        if cancel_event.is_set():
            return False
        step = min(slice_sec, remaining)
        time.sleep(step)
        remaining -= step
    return not cancel_event.is_set()


class TranslationRateLimiter:
    """单篇论文翻译任务级共享限流状态控制器。

    维护跨工作线程共享的 `cooldown_until`、自适应并发数 `effective_workers`
    与页间节流间隔，遇 429 立即冷却降并发，连续 3 页无 429 或新开全篇任务时自动恢复。
    """

    def __init__(self, max_workers: int = _MAX_WORKERS) -> None:
        self.max_workers = max(1, int(max_workers))
        self._lock = threading.Lock()
        self.cooldown_until: float = 0.0
        self.effective_workers: int = self.max_workers
        self.inter_page_delay_sec: float = 0.0
        self.clean_pages_streak: int = 0
        self._rate_limit_epoch: int = 0
        self._backoff_listeners: list[Callable[[float, int, NormalizedLlmError], None]] = []

    def reset_for_new_full_run(self) -> None:
        """新发起全篇翻译（P1）时重置自适应并发数与页间节流，避免永久锁死在单并发。"""
        with self._lock:
            self.effective_workers = self.max_workers
            self.inter_page_delay_sec = 0.0
            self.clean_pages_streak = 0

    def add_backoff_listener(
        self,
        listener: Callable[[float, int, NormalizedLlmError], None],
    ) -> None:
        """注册退避事件监听器，供调度器把退避等待实时推送到 SSE 流。"""
        with self._lock:
            self._backoff_listeners.append(listener)

    def remove_backoff_listener(
        self,
        listener: Callable[[float, int, NormalizedLlmError], None],
    ) -> None:
        """注销退避事件监听器。"""
        with self._lock:
            self._backoff_listeners = [cb for cb in self._backoff_listeners if cb is not listener]

    def get_rate_limit_epoch(self) -> int:
        """返回累计触发 429 退避的次数，用于判定单页执行期是否出现限流。"""
        with self._lock:
            return self._rate_limit_epoch

    def on_rate_limited(
        self,
        wait_sec: float,
        attempt: int = 1,
        err: NormalizedLlmError | None = None,
    ) -> None:
        """记录 429 限流事件：延长共享冷却、立即降为单并发并启用 1.0–1.5s 页间节流。"""
        listeners: list[Callable[[float, int, NormalizedLlmError], None]] = []
        with self._lock:
            now_mono = time.monotonic()
            self.cooldown_until = max(self.cooldown_until, now_mono + max(0.0, float(wait_sec)))
            self.effective_workers = 1
            self.inter_page_delay_sec = random.uniform(1.0, 1.5)
            self.clean_pages_streak = 0
            self._rate_limit_epoch += 1
            listeners = list(self._backoff_listeners)
        if err is not None:
            for listener in listeners:
                try:
                    listener(wait_sec, attempt, err)
                except Exception:
                    pass

    def on_page_clean(self) -> None:
        """单页零 429 完成时推进健康计数；连续 3 页无 429 自动恢复 1 路并发。"""
        with self._lock:
            if self.effective_workers >= self.max_workers and self.inter_page_delay_sec <= 0.0:
                return
            self.clean_pages_streak += 1
            if self.clean_pages_streak >= 3:
                self.clean_pages_streak = 0
                self.effective_workers = min(self.max_workers, self.effective_workers + 1)
                if self.effective_workers >= self.max_workers:
                    self.inter_page_delay_sec = 0.0

    def remaining_cooldown(self) -> float:
        """返回当前剩余的共享冷却秒数。"""
        with self._lock:
            return max(0.0, self.cooldown_until - time.monotonic())

    def wait_cooldown(self, cancel_event: threading.Event | None = None) -> bool:
        """等待共享冷却窗口结束（按 0.2s 切片，支持取消秒级退出）。"""
        rem = self.remaining_cooldown()
        if rem <= 0:
            return not (cancel_event is not None and cancel_event.is_set())
        return _sleep_interruptible(rem, cancel_event)


def _is_retryable_llm_error(exc: Exception) -> bool:
    """判断翻译 LLM 调用异常是否属于可安全重试的瞬时网络/限流/服务端错误。"""
    return classify_llm_error(exc).retryable


def make_compat_translation_llm(
    client: OpenAI,
    model: str,
    *,
    empty_retries: int = 1,
    network_retries: int = 2,
    backoff_delays: tuple[float, ...] = (1.0, 2.5),
    rate_limit_retries: int = 4,
    rate_limit_delays: tuple[float, ...] = (2.0, 5.0, 10.0, 20.0),
    max_retry_after_sec: float = 60.0,
    rate_limiter: TranslationRateLimiter | None = None,
    on_backoff: Callable[[float, int, NormalizedLlmError], None] | None = None,
    cancel_event: threading.Event | None = None,
) -> TranslationLLM:
    """构造基于 `create_chat_completion_compat` 的翻译专用 LLM 调用器（关闭 thinking）。

    集成统一响应校验、不可重试错误 0 重试早停、429 差异化长退避（尊重 `Retry-After` 与 `>60s` 早停）
    以及任务级共享冷却窗口。

    参数：
        client：OpenAI 兼容客户端实例。
        model：目标模型 ID。
        empty_retries：模型返回合法空 content 时的自动重试次数，默认 1。
        network_retries：5xx/超时/断连等瞬态错误的退避重试次数，默认 2。
        backoff_delays：瞬态错误每次重试前的等待秒数序列，默认 `(1.0, 2.5)`。
        rate_limit_retries：429 限流（非配额耗尽）的最大重试次数，默认 4。
        rate_limit_delays：无 `Retry-After` 响应头时的指数退避基准秒数序列。
        max_retry_after_sec：上游 `Retry-After` 超过该阈值时立即早停抛出，默认 `60.0`。
        rate_limiter：可选任务级共享限流状态控制器。
        on_backoff：可选 429 退避通知回调 `(wait_sec, attempt, normalized_err)`。
        cancel_event：可选取消事件，退避或冷却等待期间可秒级响应中止。
    """
    temperature_supported = {"value": True}
    thinking_supported = {"value": True}
    max_empty_attempts = 1 + max(0, int(empty_retries))
    max_network_retries = max(0, int(network_retries))
    max_rl_retries = max(0, int(rate_limit_retries))

    def call(messages: list[dict[str, str]]) -> tuple[str, dict[str, Any]]:
        """发起单次翻译或术语表提取请求并返回 `(text, usage)`。参数：messages 为消息列表。"""
        usage_acc = {
            "prompt_tokens": 0,
            "completion_tokens": 0,
            "total_tokens": 0,
            "cached_tokens": 0,
        }
        content = ""
        network_used = 0
        rate_limit_used = 0
        empty_attempts = 0
        while empty_attempts < max_empty_attempts:
            if rate_limiter is not None:
                if not rate_limiter.wait_cooldown(cancel_event):
                    raise InterruptedError("翻译任务已取消")
            try:
                response = create_chat_completion_compat(
                    client,
                    {"model": model, "messages": messages},
                    temperature=0.1,
                    enable_thinking=False,
                    temperature_supported=temperature_supported,
                    thinking_supported=thinking_supported,
                )
            except Exception as exc:
                err = classify_llm_error(exc)
                if not err.retryable:
                    raise

                if err.code == "rate_limited":
                    if (
                        err.retry_after_sec is not None
                        and err.retry_after_sec > max_retry_after_sec
                    ):
                        raise
                    if rate_limit_used >= max_rl_retries:
                        raise
                    if err.retry_after_sec is not None:
                        delay = float(err.retry_after_sec)
                    elif rate_limit_delays:
                        base = float(
                            rate_limit_delays[min(rate_limit_used, len(rate_limit_delays) - 1)]
                        )
                        delay = base * random.uniform(0.8, 1.2)
                    else:
                        delay = 0.0
                    rate_limit_used += 1
                    if rate_limiter is not None:
                        rate_limiter.on_rate_limited(delay, rate_limit_used, err)
                    if on_backoff is not None:
                        try:
                            on_backoff(delay, rate_limit_used, err)
                        except Exception:
                            pass
                    if delay > 0 and not _sleep_interruptible(delay, cancel_event):
                        raise
                    continue

                if network_used < max_network_retries:
                    delay = (
                        float(backoff_delays[min(network_used, len(backoff_delays) - 1)])
                        if backoff_delays
                        else 0.0
                    )
                    network_used += 1
                    if delay > 0 and not _sleep_interruptible(delay, cancel_event):
                        raise
                    continue
                raise

            empty_attempts += 1
            _merge_usage(usage_acc, _extract_usage_dict(response))
            content = extract_first_choice_content(response)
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
        return _sanitize_glossary(dict(meta["glossary"]), target_lang), {
            "prompt_tokens": 0,
            "completion_tokens": 0,
            "total_tokens": 0,
            "cached_tokens": 0,
        }

    sample = _extract_glossary_sample(document)
    if not sample:
        return {}, {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0, "cached_tokens": 0}

    lang_label = _display_target_lang(target_lang)
    messages = [
        {
            "role": "system",
            "content": (
                f"你是专业学术论文术语翻译助手。请根据论文标题与摘要，提取 10~25 个核心专业术语、"
                f"模型/方法名称与缩写，输出严格 JSON 对象 `{{\"原文术语\": \"{lang_label}标准译文\"}}`。"
                f"译文只写自然{lang_label}术语本身，严禁在译文末尾或括号中附加语言代码（如 (zh-CN)、[zh-CN]）。"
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
            glossary = _sanitize_glossary(
                {
                    str(k).strip(): str(v).strip()
                    for k, v in parsed.items()
                    if str(k).strip() and str(v).strip()
                },
                target_lang,
            )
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
    validation_hint: str = "",
) -> tuple[str, dict[str, Any]]:
    """当批量 JSON 翻译缺失或未通过校验时，对单个块执行纯文本兜底翻译。

    参数：
        block_type：结构化块类型（如 `text`、`title`、`image`、`table`、`page_footnote`）。
        protected_text：已完成公式/引用/数值占位符替换的源文本。
        target_lang：目标翻译语种。
        llm_caller：翻译模型回调。
        glossary：可选术语表映射。
        math_placeholders：可选仅在存在 `\\ufffd` 乱码时附带的公式占位符只读对照表。
        has_abnormal_math：是否包含直接保留原文待 LLM 修复的异常公式。
        validation_hint：可选上一次未通过确定性校验的具体原因，用于定向修正。
    """
    lang_label = _display_target_lang(target_lang)
    glossary_json = json.dumps(_sanitize_glossary(glossary, target_lang), ensure_ascii=False)
    extra_rules = ""
    rule_idx = 5
    if "\ufffd" in protected_text:
        extra_rules += f"\n{rule_idx}. {_FFFD_REPAIR_INSTRUCTION}"
        rule_idx += 1
        if math_placeholders:
            math_json = json.dumps(math_placeholders, ensure_ascii=False)
            extra_rules += f"\n{rule_idx}. `math_placeholders_readonly`（仅用于推断乱码符号，输出时仍必须保留 `<<MATH_*>>` 占位符）：{math_json}"
            rule_idx += 1
    if block_type == "table":
        extra_rules += f"\n{rule_idx}. {_TABLE_TRANSLATION_INSTRUCTION}"
        rule_idx += 1
    elif block_type == "algorithm":
        extra_rules += f"\n{rule_idx}. {_ALGORITHM_TRANSLATION_INSTRUCTION}"
        rule_idx += 1
    if has_abnormal_math:
        extra_rules += f"\n{rule_idx}. {_ABNORMAL_MATH_REPAIR_INSTRUCTION}"
        rule_idx += 1
    if validation_hint:
        extra_rules += f"\n{rule_idx}. 上一次输出未通过校验（{validation_hint}），请务必修正该问题后再输出最终译文。"
    messages = [
        {
            "role": "system",
            "content": (
                f"你是严谨的科研论文翻译助手。请将用户给出的单段学术文本（类型：{block_type}）完整、准确地翻译为{lang_label}。\n"
                "严格遵守以下规则：\n"
                "1. 仅输出该段的中文译文纯文本，不要输出 JSON、引号或多余解释；\n"
                f"2. 必须将所有英文正文翻译为自然流畅的{lang_label}，绝不能原样抄回英文原文；\n"
                f"3. {_PLACEHOLDER_SEMANTICS_RULE}\n"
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

    lang_label = _display_target_lang(target_lang)
    clean_glossary = _sanitize_glossary(glossary, target_lang)

    for batch in _chunk_blocks(pending_blocks):
        placeholders_by_id: dict[str, dict[str, str]] = {}
        math_refs_by_id: dict[str, dict[str, str]] = {}
        abnormal_by_id: dict[str, bool] = {}
        protected_by_id: dict[str, str] = {}
        payload_items: list[dict[str, Any]] = []
        batch_ids: list[str] = []
        has_fffd = False
        has_abnormal_math = False
        has_table = False
        has_algorithm = False
        for blk in batch:
            bid = blk["block_id"]
            batch_ids.append(bid)
            if blk["block_type"] == "table":
                has_table = True
            elif blk["block_type"] == "algorithm":
                has_algorithm = True
            protected, pmap = protect_placeholders(
                blk["source_text"],
                keep_abnormal_math=True,
                protect_table_numerics=(blk["block_type"] == "table"),
            )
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
            "target_lang": lang_label,
            "glossary": clean_glossary,
            "previous_page_context_readonly": prev_tail,
            "blocks": payload_items,
        }
        extra_batch_rules = ""
        next_rule = 5
        if has_table:
            extra_batch_rules += f"\n{next_rule}. {_TABLE_TRANSLATION_INSTRUCTION}"
            next_rule += 1
        if has_algorithm:
            extra_batch_rules += f"\n{next_rule}. {_ALGORITHM_TRANSLATION_INSTRUCTION}"
            next_rule += 1
        if has_fffd:
            extra_batch_rules += f"\n{next_rule}. {_FFFD_REPAIR_INSTRUCTION}"
            next_rule += 1
        if has_abnormal_math:
            extra_batch_rules += f"\n{next_rule}. {_ABNORMAL_MATH_REPAIR_INSTRUCTION}"
        messages = [
            {
                "role": "system",
                "content": (
                    f"你是严谨的科研论文翻译助手，请将 `blocks` 中每条文本准确翻译为{lang_label}。\n"
                    "严格遵守以下规则：\n"
                    f"1. {_PLACEHOLDER_SEMANTICS_RULE}\n"
                    "2. 严格遵循 `glossary` 术语表中的译名保持全篇一致，切勿在译文中添加 `(zh-CN)` 等语言代码；\n"
                    "3. `previous_page_context_readonly` 仅供跨页衔接与术语一致参考，切勿重复翻译、合并吞并到本页段落，或将本页独立块合并输出；\n"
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
            is_valid, fail_reason = _validate_translation_candidate(
                source_text=blk["source_text"],
                protected_source=protected_by_id[bid],
                candidate_raw=candidate,
                restored_text=restored,
                target_lang=target_lang,
                block_type=blk["block_type"],
            )
            if not is_valid:
                try:
                    plain_reply, plain_usage = _translate_single_block_plain(
                        blk["block_type"],
                        protected_by_id[bid],
                        target_lang,
                        llm_caller,
                        glossary=clean_glossary,
                        math_placeholders=math_refs_by_id.get(bid),
                        has_abnormal_math=abnormal_by_id.get(bid, False),
                        validation_hint=fail_reason,
                    )
                    _merge_usage(usage_total, plain_usage)
                    plain_restored = restore_placeholders(plain_reply, placeholders_by_id[bid])
                except Exception as exc:
                    if not classify_llm_error(exc).retryable:
                        raise
                    plain_reply = ""
                    plain_restored = ""
                plain_ok, _plain_reason = _validate_translation_candidate(
                    source_text=blk["source_text"],
                    protected_source=protected_by_id[bid],
                    candidate_raw=plain_reply,
                    restored_text=plain_restored,
                    target_lang=target_lang,
                    block_type=blk["block_type"],
                )
                if not plain_ok:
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
    force: bool = False,
) -> tuple[dict[str, Any], dict[str, int]]:
    """重新翻译单个块并写回 SQLite 缓存，未译出中文时自动走纯文本兜底。

    参数：
        store：当前论文 `TranslationStore` 实例。
        block_id：待重试的块 ID。
        target_lang：目标翻译语种。
        llm_caller：翻译模型回调。
        glossary：可选术语表字典。
        force：为 `True` 时允许用户按需强制翻译默认跳过的 `code` 块；默认 `False` 保持零 Token 原样跳过。
    """
    blk = store.get_block(target_lang, block_id)
    source = (blk.get("source_text") or "").strip()
    if not source:
        return (
            {**blk, "error_message": "该块内容为空，无需翻译"},
            {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0, "cached_tokens": 0},
        )
    if blk["block_type"] in ("equation", "ref_text", "code") and not (
        force and blk["block_type"] == "code"
    ):
        reason_msg = (
            "代码块默认保持原文，请点击强制重译后再试"
            if blk["block_type"] == "code"
            else "公式或参考文献块默认保持原文，不进行翻译"
        )
        return (
            {**blk, "error_message": reason_msg},
            {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0, "cached_tokens": 0},
        )
    if blk["block_type"] in ("text", "page_footnote") and _is_passthrough_metadata(source) and not force:
        updated = store.save_single_block_translation(target_lang, block_id, source, status="skipped")
        updated["error_message"] = (
            "该块被识别为作者/机构/元信息，默认保持原文；再次点击重译可强制翻译"
        )
        return updated, {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0, "cached_tokens": 0}

    lang_label = _display_target_lang(target_lang)
    clean_glossary = _sanitize_glossary(glossary, target_lang)
    usage_total = {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0, "cached_tokens": 0}
    protected, pmap = protect_placeholders(
        source,
        keep_abnormal_math=True,
        protect_table_numerics=(blk["block_type"] == "table"),
    )
    has_fffd = "\ufffd" in source
    has_abnormal_math = any(_is_abnormal_latex_formula(m.group(0)) for m in _MATH_PATTERNS.finditer(source))
    math_refs = {k: v for k, v in pmap.items() if k.startswith("<<MATH_")} if has_fffd else {}
    extra_retry_rules = ""
    if blk["block_type"] == "table":
        extra_retry_rules += f"\n{_TABLE_TRANSLATION_INSTRUCTION}"
    elif blk["block_type"] == "algorithm":
        extra_retry_rules += f"\n{_ALGORITHM_TRANSLATION_INSTRUCTION}"
    elif blk["block_type"] == "code":
        extra_retry_rules += f"\n{_CODE_FORCE_TRANSLATION_INSTRUCTION}"
    if has_fffd:
        extra_retry_rules += f"\n{_FFFD_REPAIR_INSTRUCTION}"
    if has_abnormal_math:
        extra_retry_rules += f"\n{_ABNORMAL_MATH_REPAIR_INSTRUCTION}"
    retry_payload: dict[str, Any] = {
        "id": block_id,
        "kind": blk["block_type"],
        "glossary": clean_glossary,
        "text": protected,
    }
    if math_refs:
        retry_payload["math_placeholders_readonly"] = math_refs
    messages = [
        {
            "role": "system",
            "content": (
                f"你是严谨的科研论文翻译助手，请将给定文本准确翻译为{lang_label}。\n"
                f"{_PLACEHOLDER_SEMANTICS_RULE}遵循给定术语表（切勿在译文中添加 `(zh-CN)` 等语言代码），"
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
    is_valid, fail_reason = _validate_translation_candidate(
        source_text=source,
        protected_source=protected,
        candidate_raw=candidate,
        restored_text=restored,
        target_lang=target_lang,
        block_type=blk["block_type"],
    )
    if not is_valid:
        plain_reply, plain_usage = _translate_single_block_plain(
            blk["block_type"],
            protected,
            target_lang,
            llm_caller,
            glossary=clean_glossary,
            math_placeholders=math_refs or None,
            has_abnormal_math=has_abnormal_math,
            validation_hint=fail_reason,
        )
        _merge_usage(usage_total, plain_usage)
        restored = restore_placeholders(plain_reply, pmap)
        is_valid, fail_reason = _validate_translation_candidate(
            source_text=source,
            protected_source=protected,
            candidate_raw=plain_reply,
            restored_text=restored,
            target_lang=target_lang,
            block_type=blk["block_type"],
        )

    if not is_valid:
        updated = store.save_single_block_translation(
            target_lang, block_id, "", status="failed"
        )
        updated["error_message"] = f"模型未返回有效中文译文（{fail_reason}），请重试或更换模型"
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
        self.rate_limiter = TranslationRateLimiter(max_workers=self.max_workers)
        self._lock = threading.Lock()
        self._in_flight: dict[int, Future[tuple[list[dict[str, Any]], dict[str, int]]]] = {}
        self._cancel_event = threading.Event()
        self._executor = ThreadPoolExecutor(max_workers=self.max_workers)
        self._pending_heap: list[tuple[int, int, int]] = []
        self._seq = 0
        self._active_runs = 0

    @property
    def cancel_event(self) -> threading.Event:
        """返回调度器取消事件，供翻译调用器在退避/冷却等待中响应秒级中止。"""
        return self._cancel_event

    @property
    def effective_workers(self) -> int:
        """返回当前自适应并发度上限（遇 429 降为 1，恢复后回到 max_workers）。"""
        return self.rate_limiter.effective_workers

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
        on_rate_limit: Callable[[dict[str, Any]], None] | None = None,
    ):
        """以指定优先级（P0=0 按需插队，P1=1 后台全篇）执行分页翻译并逐事件产出 SSE 字典。

        参数：
            pages：待翻译的 1-based PDF 页码列表。
            llm_caller：本次请求使用的翻译 LLM 回调。
            priority：调度优先级（0 为最高 P0，1 为 P1）。
            model_name：可选模型名称记录。
            img_url_builder：可选图片 URL 构造函数。
            on_rate_limit：可选 429 退避等待实时推送回调（用于向 SSE 队列即时写入事件）。
        """
        self.store.ensure_initialized(self.document, self.target_lang)
        self.store.repair_untranslated_blocks(self.target_lang)
        if priority == 1:
            self._cancel_event.clear()
            self.rate_limiter.reset_for_new_full_run()

        backoff_events_q: queue.Queue[dict[str, Any]] = queue.Queue()

        def _on_backoff(wait_sec: float, attempt: int, _err: NormalizedLlmError) -> None:
            evt = {
                "type": "rate_limit_wait",
                "wait_sec": round(float(wait_sec), 1),
                "attempt": int(attempt),
                "detail": (
                    f"触发接口限流，正在退避重试中（约 {max(1, int(round(wait_sec)))} 秒后继续）…"
                    if wait_sec >= 0.5
                    else "触发接口限流，正在准备重试…"
                ),
            }
            if on_rate_limit is not None:
                try:
                    on_rate_limit(evt)
                except Exception:
                    pass
            else:
                backoff_events_q.put(evt)

        def _drain_backoff_events():
            while True:
                try:
                    yield backoff_events_q.get_nowait()
                except queue.Empty:
                    break

        self.rate_limiter.add_backoff_listener(_on_backoff)
        with self._lock:
            self._active_runs += 1
        try:
            try:
                glossary, _ = ensure_glossary(
                    self.store,
                    self.document,
                    self.target_lang,
                    llm_caller,
                    model_name=model_name,
                )
            except Exception as exc:
                yield from _drain_backoff_events()
                err = log_llm_error(exc, stage="translation_glossary", model=model_name or None)
                yield {
                    "type": "error",
                    "detail": err.format_user_detail(),
                    "message": err.user_message,
                    "raw_detail": err.raw_detail,
                    "error_code": err.code,
                }
                return

            yield from _drain_backoff_events()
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
            first_batch = True
            while remaining:
                if priority > 0 and self._cancel_event.is_set():
                    break

                if not first_batch and self.rate_limiter.inter_page_delay_sec > 0:
                    if not _sleep_interruptible(
                        self.rate_limiter.inter_page_delay_sec,
                        self._cancel_event if priority > 0 else None,
                    ):
                        break
                first_batch = False

                epoch_before_batch = self.rate_limiter.get_rate_limit_epoch()
                current_workers = max(1, self.rate_limiter.effective_workers)

                # 若当前有 P0 页待做，优先处理 remaining 里的页；若本批有在途页直接复用 future。
                batch_futures: list[tuple[int, Future[tuple[list[dict[str, Any]], dict[str, int]]]]] = []
                with self._lock:
                    # 优先挑选队列里高优先级且在 remaining 中的页，最多凑满 current_workers。
                    picked: list[int] = []
                    requeue: list[tuple[int, int, int]] = []
                    while self._pending_heap and len(picked) < current_workers:
                        prio, seq_id, pnum = heapq.heappop(self._pending_heap)
                        if pnum in remaining and pnum not in picked:
                            picked.append(pnum)
                        elif pnum not in remaining:
                            requeue.append((prio, seq_id, pnum))
                    for item in requeue:
                        heapq.heappush(self._pending_heap, item)

                    if not picked:
                        picked = sorted(remaining)[:current_workers]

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

                batch_saw_fatal = False
                for pnum, fut in batch_futures:
                    remaining.discard(pnum)
                    yield from _drain_backoff_events()
                    yield {"type": "page_start", "pdf_page": pnum}
                    try:
                        blocks, page_usage = fut.result()
                        yield from _drain_backoff_events()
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
                        if self.rate_limiter.get_rate_limit_epoch() == epoch_before_batch:
                            self.rate_limiter.on_page_clean()
                    except Exception as exc:
                        yield from _drain_backoff_events()
                        err = log_llm_error(exc, stage="translation", model=model_name or None)
                        self.store.set_page_status(
                            self.target_lang, pnum, "failed", error=err.format_user_detail()
                        )
                        yield {
                            "type": "page_error",
                            "pdf_page": pnum,
                            "detail": err.format_user_detail(),
                            "message": err.user_message,
                            "raw_detail": err.raw_detail,
                            "error_code": err.code,
                        }
                        if not err.retryable:
                            batch_saw_fatal = True
                            with self._lock:
                                self._pending_heap.clear()
                            remaining.clear()
                            yield {
                                "type": "error",
                                "detail": err.format_user_detail(),
                                "message": err.user_message,
                                "raw_detail": err.raw_detail,
                                "error_code": err.code,
                            }
                            break
                    finally:
                        with self._lock:
                            self._in_flight.pop(pnum, None)

                if batch_saw_fatal:
                    return

            yield from _drain_backoff_events()
            final_snap = self.store.get_snapshot(self.target_lang, running=False)
            yield {
                "type": "done",
                "translated_pages": final_snap["translated_pages"],
                "total_pages": final_snap["total_pages"],
                "status": final_snap["status"],
            }
        finally:
            self.rate_limiter.remove_backoff_listener(_on_backoff)
            with self._lock:
                self._active_runs = max(0, self._active_runs - 1)


def quick_translate_text(
    text: str,
    llm_caller: TranslationLLM,
    *,
    target_lang: str = "zh-CN",
    context_hint: str = "",
) -> dict[str, Any]:
    """无状态轻量学术划词快译（不写 SQLite 缓存、不建对话/标签，返回译文与 Token 用量）。

    参数：
        text：用户划选的原文文本（1–4000 字符）。
        llm_caller：调用上游 OpenAI 兼容模型的回调，返回 `(content, usage)`。
        target_lang：目标翻译语种（默认 `"zh-CN"`）。
        context_hint：可选论文标题或语境提示，提升术语一致性。

    返回：
        包含 `translated_text` 与 `usage` 的字典。
    """
    cleaned_text = (text or "").strip()
    if not cleaned_text:
        raise ValueError("待翻译文本不能为空。")
    lang = (target_lang or "zh-CN").strip() or "zh-CN"
    lang_label = _display_target_lang(lang)
    hint = (context_hint or "").strip()[:300]

    sys_prompt = (
        f"你是严谨的学术论文翻译助手，请将用户给出的文本精准直译为{lang_label}。\n"
        "要求：\n"
        "1. 保留关键英文专业术语/缩写（必要时用括号标注）、数学符号与 LaTeX 公式原样不动；\n"
        "2. 语言自然凝练、忠实原文逻辑，不增删事实，切勿附加 `(zh-CN)` 等语言代码；\n"
        "3. 直接输出译文正文，不要输出任何开场白、解释或多余引号。"
    )
    user_content = f"论文语境：{hint}\n\n待翻译文本：\n{cleaned_text}" if hint else cleaned_text

    t0 = time.perf_counter()
    raw_reply, call_usage = llm_caller(
        [
            {"role": "system", "content": sys_prompt},
            {"role": "user", "content": user_content},
        ]
    )
    duration_ms = max(0, int((time.perf_counter() - t0) * 1000))
    translated = (raw_reply or "").strip()
    prompt_tokens = int((call_usage or {}).get("prompt_tokens") or 0)
    completion_tokens = int((call_usage or {}).get("completion_tokens") or 0)
    cached_tokens = int((call_usage or {}).get("cached_tokens") or 0)
    total_tokens = int((call_usage or {}).get("total_tokens") or (prompt_tokens + completion_tokens))
    return {
        "translated_text": translated,
        "usage": {
            "prompt_tokens": prompt_tokens,
            "completion_tokens": completion_tokens,
            "total_tokens": total_tokens,
            "cached_tokens": cached_tokens,
            "duration_ms": duration_ms,
            "llm_calls": 1,
        },
    }

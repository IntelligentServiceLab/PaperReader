"""基于 LangGraph StateGraph 的可控多模态科研阅读状态机编排。"""

from collections.abc import Callable
from contextvars import ContextVar
from dataclasses import replace
import json
from pathlib import Path
import re
import time
from typing import Any, TypeVar

from langgraph.graph import END, START, StateGraph
from openai import (
    APIConnectionError,
    APIStatusError,
    APITimeoutError,
    InternalServerError,
    OpenAI,
    RateLimitError,
)

from ..answer_schema import (
    AnswerContext,
    AvailableObject,
    CalculationRecord,
    CitationCheck,
    ContextItem,
    ImageRef,
    ParentContext,
    SentImage,
    SubQuery,
)
from ..llm_compat import create_chat_completion_compat
from ..object_enrich import _encode_image_data_url, _resolve_vlm_config
from ..rag_answer import AnswerCaller, make_vlm_answerer, verify_citations
from .spatial import build_citation_targets
from .state import AgentState, RunBudget, SelectionAnchor, ToolTrace
from .store import AgentStore
from .tools import PaperToolchain

PlannerCaller = Callable[[dict[str, Any]], dict[str, Any]]
ReflectorCaller = Callable[[dict[str, Any]], dict[str, Any]]
_T = TypeVar("_T")

_USAGE_ACCUMULATOR: ContextVar[dict[str, Any] | None] = ContextVar(
    "_USAGE_ACCUMULATOR", default=None
)
_STATUS_EMITTER: ContextVar[Callable[[dict[str, Any]], None] | None] = ContextVar(
    "_STATUS_EMITTER", default=None
)
_TOKEN_EMITTER: ContextVar[Callable[[str], None] | None] = ContextVar(
    "_TOKEN_EMITTER", default=None
)
_THINKING_MODE: ContextVar[bool | None] = ContextVar(
    "_THINKING_MODE", default=None
)
_LLM_STAGE: ContextVar[str] = ContextVar(
    "_LLM_STAGE", default="unknown"
)


def _emit_status(stage: str, message: str) -> None:
    """向当前上下文流式监听器推送节点阶段状态事件。

    参数：
        stage：当前状态机节点名。
        message：面向用户的简短中文进度描述。
    """
    cb = _STATUS_EMITTER.get()
    if cb is not None:
        cb({"type": "status", "stage": stage, "message": message})


_TRANSIENT_TRANSPORT_MODULES = {"httpx", "httpx2", "httpcore", "httpcore2"}
_TRANSIENT_TRANSPORT_NAMES = {
    "TimeoutException",
    "ConnectTimeout",
    "ReadTimeout",
    "WriteTimeout",
    "PoolTimeout",
    "NetworkError",
    "ConnectError",
    "ReadError",
    "WriteError",
    "RemoteProtocolError",
    "ProtocolError",
    "ProxyError",
}


def _is_transient_llm_error(exc: Exception) -> bool:
    """判断异常是否为可重试的瞬态网络/限流/服务端错误，绝不重试 400/401/403/404 等客户端错误。

    参数：
        exc：捕获到的异常实例。
    """
    if isinstance(exc, (APIConnectionError, APITimeoutError, RateLimitError, InternalServerError)):
        return True
    if isinstance(exc, APIStatusError):
        status = getattr(exc, "status_code", None)
        return status is not None and (status == 429 or 500 <= int(status) < 600)
    # openai 3.x 底层使用 httpx2/httpcore2；部分传输异常未被 SDK 映射为 APIConnectionError，
    # 需按异常类的模块与名称兜底识别，避免长评测因一次抖动整体中断。
    for base in type(exc).__mro__:
        module = str(getattr(base, "__module__", "")).split(".")[0]
        if module in _TRANSIENT_TRANSPORT_MODULES and base.__name__ in _TRANSIENT_TRANSPORT_NAMES:
            return True
    return False


def _call_with_retry(
    fn: Callable[[], _T],
    *,
    max_retries: int = 2,
    base_delay: float = 0.8,
) -> _T:
    """对瞬态外部模型调用错误执行指数退避重试，客户端错误立即抛出。

    参数：
        fn：无参可调用对象，封装单次外部模型或回调执行。
        max_retries：最大重试次数（不含首次尝试），默认 2 次。
        base_delay：首次重试前的基准退避秒数，后续按 `base_delay * (2 ** attempt)` 指数递增。

    返回：
        `fn()` 成功执行后的返回值。
    """
    attempt = 0
    while True:
        try:
            return fn()
        except Exception as exc:
            if attempt >= max_retries or not _is_transient_llm_error(exc):
                raise
            time.sleep(base_delay * (2**attempt))
            attempt += 1


def _record_openai_usage(response: Any) -> None:
    """从 OpenAI 兼容响应对象提取真实 Token 用量与缓存命中数并累加到当前轮次上下文。

    参数：
        response：OpenAI `chat.completions.create` 返回的响应对象。
    """
    acc = _USAGE_ACCUMULATOR.get()
    if acc is None:
        return
    usage = getattr(response, "usage", None)
    if usage is None:
        return
    p_tok = int(getattr(usage, "prompt_tokens", 0) or 0)
    c_tok = int(getattr(usage, "completion_tokens", 0) or 0)
    t_tok = int(getattr(usage, "total_tokens", 0) or 0)
    acc["prompt_tokens"] += p_tok
    acc["completion_tokens"] += c_tok
    acc["total_tokens"] += t_tok

    details = getattr(usage, "prompt_tokens_details", None)
    if isinstance(details, dict):
        cached = int(details.get("cached_tokens") or 0)
    elif details is not None:
        cached = int(getattr(details, "cached_tokens", 0) or 0)
    else:
        cached = int(getattr(usage, "cache_read_input_tokens", 0) or 0)
    acc["cached_tokens"] += cached

    stage = _LLM_STAGE.get()
    call_hit_rate = round((cached / p_tok) * 100, 1) if p_tok > 0 else 0.0
    acc.setdefault("calls", []).append({
        "stage": stage,
        "prompt_tokens": p_tok,
        "completion_tokens": c_tok,
        "total_tokens": t_tok,
        "cached_tokens": cached,
        "cache_hit_rate": call_hit_rate,
    })
    if stage == "answerer":
        # 仅记录回答器单次上下文长度（不累加多轮/多节点开销），供纪元压缩水位线判断。
        acc["answer_prompt_tokens"] = p_tok


def _invoke_guarded_caller(fn: Callable[..., _T], *args: Any, **kwargs: Any) -> _T:
    """在重试保护与调用次数统计边界内执行模型回调，避免内部已重试回调被重复重试。

    参数：
        fn：目标模型回调（planner、reflector 或 answerer）。
        args：传递给 `fn` 的位置参数。
        kwargs：传递给 `fn` 的关键字参数。
    """
    acc = _USAGE_ACCUMULATOR.get()
    if acc is not None:
        acc["llm_calls"] += 1
    if getattr(fn, "_has_retry", False):
        return fn(*args, **kwargs)
    return _call_with_retry(lambda: fn(*args, **kwargs))


def _snapshot_usage() -> dict[str, Any]:
    """生成当前轮次的耗时（duration_ms）、调用次数、Token 用量与缓存命中率快照字典。"""
    acc = _USAGE_ACCUMULATOR.get()
    if acc is None:
        return {
            "duration_ms": 0,
            "llm_calls": 0,
            "prompt_tokens": 0,
            "completion_tokens": 0,
            "total_tokens": 0,
            "cached_tokens": 0,
            "cache_hit_rate": 0.0,
            "answer_prompt_tokens": 0,
            "answer_cache_hit_rate": 0.0,
            "calls": [],
        }
    started_at = acc.get("_started_at")
    duration_ms = (
        int(round((time.perf_counter() - started_at) * 1000))
        if isinstance(started_at, float)
        else 0
    )
    prompt_tokens = int(acc.get("prompt_tokens", 0))
    cached_tokens = int(acc.get("cached_tokens", 0))
    hit_rate = round((cached_tokens / prompt_tokens) * 100, 1) if prompt_tokens > 0 else 0.0
    calls = [dict(c) for c in (acc.get("calls") or [])]
    answer_calls = [c for c in calls if c.get("stage") == "answerer"]
    answer_prompt_tokens = int(acc.get("answer_prompt_tokens") or 0)
    ans_sum_prompt = sum(int(c.get("prompt_tokens") or 0) for c in answer_calls)
    ans_sum_cached = sum(int(c.get("cached_tokens") or 0) for c in answer_calls)
    answer_hit_rate = (
        round((ans_sum_cached / ans_sum_prompt) * 100, 1) if ans_sum_prompt > 0 else 0.0
    )
    return {
        "duration_ms": max(0, duration_ms),
        "llm_calls": int(acc.get("llm_calls", 0)),
        "prompt_tokens": prompt_tokens,
        "completion_tokens": int(acc.get("completion_tokens", 0)),
        "total_tokens": int(acc.get("total_tokens", 0)),
        "cached_tokens": cached_tokens,
        "cache_hit_rate": hit_rate,
        "answer_prompt_tokens": answer_prompt_tokens,
        "answer_cache_hit_rate": answer_hit_rate,
        "calls": calls,
    }

_VALID_ROUTES = {"chitchat", "clarify", "paper_qa"}
_DEFAULT_CLARIFY_MESSAGE = (
    "您的问题中存在指代不够明确的地方，请补充说明具体指向论文中的哪一节、哪张图/表或哪段内容。"
)
_EMPTY_EVIDENCE_MESSAGE = "未在当前论文中检索到与该问题相关的证据片段，无法直接作答。"

_EPOCH_MAX_TURNS = 5
_EPOCH_MAX_IMAGES = 4
_EPOCH_MAX_PROMPT_TOKENS = 18_000

_COMPACT_SYSTEM_PROMPT = (
    "【当前任务：会话工作记忆压缩】\n"
    "请将以下多轮论文问答记录浓缩为一份 300~500 字的结构化工作记忆摘要，供后续追问无缝衔接。\n"
    "请严格按以下 4 点输出（纯中文 Markdown 列表，简洁高密度，不复读）：\n"
    "1. 核心结论：已回答的关键问题与主要结论；\n"
    "2. 关键符号/公式：已明确的变量、公式编号与物理含义（保持 LaTeX 格式）；\n"
    "3. 已查看图表线索：列出已核查过的图/表/公式编号及 object_id 与一句话要点（便于后续按需重查）；\n"
    "4. 待续上下文：当前正在讨论的章节或尚未展开的追问线索。"
)

_SHARED_SYSTEM_PROMPT = (
    "你是科研论文阅读工作台的多模态智能助手，正在协助用户深度阅读与分析当前打开的学术论文。"
    "所有针对论文内容、图表、公式、方法或结论的规划、核查与作答，均必须基于当前论文的真实结构与证据，"
    "严禁捏造未提供的事实、数值或引用编号。"
)

_PLANNER_SYSTEM_PROMPT = (
    "【当前任务：意图路由与查询规划】\n"
    "用户当前已经在工作台中打开了一篇论文（见载荷中的 paper_id），"
    "所有针对论文内容、图表（如“表1”“图2”）、公式、方法或结论的提问，默认都是针对**当前已打开的这篇论文**。\n"
    "请根据用户问题、近期对话历史和可选的文档选区锚点，严格输出一个 JSON 对象，不要输出多余解释。\n"
    "JSON 字段规范：\n"
    "- route: 字符串，仅允许 \"chitchat\"（闲聊/与当前论文无关的通用背景知识，无需查论文）、"
    "\"clarify\"（仅当指代极度模糊、且无选区也无历史可推断，例如仅输入“这个怎么算？”而没有任何图/表/对象指向时使用；"
    "只要提到了具体的图/表/公式/章节编号或论文内容，例如“看下表1中的内容”，必须路由为 \"paper_qa\"，绝不要反问用户是哪篇论文）、"
    "\"paper_qa\"（需要检索或核查当前论文内容）。\n"
    "- complexity: 字符串，仅允许 \"simple\" 或 \"complex\"。"
    "\"simple\" 用于概念解释、术语定义、框选单个公式/图/表的直接讲解（如“实时数据库是啥？”、“讲解一下这个公式”、“这张图讲了什么？”）；"
    "\"complex\" 仅用于多表/多方法对比、多公式联合推导、数值计算或提升幅度分析、跨章节综述或需要多步核查的问题。\n"
    "- resolved_question: 字符串，结合历史对话和选区锚点补全指代后的完整独立问题。\n"
    "- sub_queries: 对象数组（单意图仅 1 条，复合问题最多 2 条，禁止输出近义重复查询；"
    "对于“XX 是指什么”类概念解释题，只生成 1 条聚焦该术语的查询，不要过度拆分成字段清单、设备型号等无关维度）。"
    "请先根据系统前缀中的【目录结构】与【导言与前文概览】判断论文主体语种（切勿因中文论文附带英文 Abstract 而误判为英文论文），"
    "每项格式为 {\"query\": \"<语义检索句>\", \"bm25_query\": \"<与论文主体同语种的高密度关键词/专有名词/缩写/图表编号>\"}："
    "若论文为英文而用户用中文提问，bm25_query 必须填写英文核心学术术语与原文关键词；若涉及图表/公式，保留 Table 1 / Fig. 2 等英文编号及必要中文词以兼顾图表 VLM 摘要；"
    "注意选区仅用于消解指代和提供关注线索，不要把检索范围锁死在选区页。\n"
    "- need_visual_ids: 字符串数组（可空），仅当选区明确框中了图/表/公式且问题直接指向其视觉细节时，"
    "列入对应的 object_id 以便按需看图。\n"
    "- need_parent_ids: 字符串数组（可空），仅允许填入形如 paper:parent:N 的父块 ID，切勿填入块 ID（如 p6-b114），未知时留空 []。\n"
    "- calculations: 字符串数组（可空），需要用确定性计算器复算的纯算术表达式。\n"
    "- clarify_message: 字符串（仅 route 为 clarify 时填写），给用户的简短澄清问题。"
)

_REFLECTOR_SYSTEM_PROMPT = (
    "【当前任务：证据充分性反思（Corrective Agentic RAG）】\n"
    "请检查当前已检索到的正文证据、展开父块、尚未查看裁图的候选对象 uninspected_visual_objects、已查看裁图和计算结果，"
    "判断是否足以准确回答 resolved_question。严格输出一个 JSON 对象：\n"
    "- sufficient: 布尔值，现有证据是否已足够回答。若用户仅针对选区中的单个图/表/公式提问，且该对象已在 inspected_image_ids 中、"
    "正文也已命中其参数/符号说明，必须直接判定 sufficient: true，严禁顺手加载同页其他无关公式或图表。\n"
    "- reason: 字符串，简短说明充分或不足的原因。\n"
    "- need_visual_ids: 字符串数组，仅当问题明确指向某目标对象且尚未查看（在 uninspected_visual_objects 中）时填入其 object_id；"
    "严禁把同页无关对象拉进来凑数，也禁止再发同义 search_paper 重复搜索。\n"
    "- sub_queries: 对象数组（最多 2 条），仅当目标内容完全未命中时才换新词补充检索；"
    "每项格式为 {\"query\": \"<语义检索句>\", \"bm25_query\": \"<与论文主体同语种的高密度关键词/专有名词/缩写/图表编号>\"}，"
    "请依据系统前缀中的目录与导言正文判断论文主体语种，英文论文务必在 bm25_query 中填入英文核心术语与 Table/Fig 编号。\n"
    "- need_parent_ids: 字符串数组，仅允许形如 paper:parent:N 的父块 ID。\n"
    "- calculations: 字符串数组，需要确定性复算的纯算术表达式（如提升比例、差值、均值）。\n"
    "补充约束：若载荷中 new_items_added 为 0，说明上一轮没有带来任何新证据，必须直接判定 "
    "sufficient: true；严禁重复请求 already_read_parent_ids 中的父块或 inspected_image_ids 中的对象。"
)

_CHITCHAT_SYSTEM_PROMPT = (
    "你是严谨友好的科研阅读助手。当前问题属于通用背景知识或日常对话，请直接清晰简洁地回答。"
)

_PAPER_QA_SYSTEM_PROMPT = (
    "【当前任务：科研论文多模态问答】\n"
    "你是专业、直白、高信息密度的科研同行助手，像面对面给同行讲论文一样回答问题，绝不写冗长八股文或免责声明。"
    "请结合提供的论文证据片段、补充上下文、已批准查看的官方裁图和确定性计算结果回答用户问题。\n"
    "要求：\n"
    "1. 说人话、控篇幅、结论先行：第一句话直接用通俗清晰的语言正面定性回答问题，不要先铺垫免责声明或套话。"
    "简单概念/定义/图示快问题（如“XX 是啥？”）控制在 120~250 字（1 句大白话定性 + 2~3 条去重核心要点），"
    "绝不拆成多级标题长报告；仅在复杂对比/推导题时适度展开；\n"
    "2. 严禁同义复读：同一条原文信息在全文只说一次，禁止在“概述/来源/内容/作用”等段落间换着花样重复同一句话；\n"
    "3. 论文依据严格绑定引用：所有来自本文的事实、方法、数值、图表内容必须忠实于证据并标注对应引用编号（如 [E1]、[R1]），"
    "只能使用本轮提供的编号，严禁编造编号或捏造原文数据；\n"
    "4. 必要时简短补充背景：当论文对某个概念只点到为止、不补充就不好理解时，可加一句「背景补充（非本文原文）」讲透，但绝不冒充原文；"
    "若论文已讲清楚则无需强行加背景补充；\n"
    "5. 图表与计算核对：对于已附带官方裁图的图、表、公式，请直接依据裁图仔细核对内容与数值，不凭空补全看不清的细节；"
    "若提供了确定性计算结果，直接采用该结果并说明依据，不要自行心算覆盖；\n"
    "6. 只对用户明确问到的缺口说明边界：只有当用户明确问到的具体信息在论文中确实缺失时，才用一句话客观说明未提及；"
    "用户没有问到的细枝末节（如字段清单、表结构、刷新周期、设备型号等），严禁主动补充免责声明；\n"
    "7. 公式与符号规范：所有数学变量、上下标与公式必须使用标准 LaTeX 格式（行内用 $...$，如 $T_J$、$f_N$；独立公式用 $$...$$），"
    "禁止输出 T_J 或 f_N·(ΔP/P_N) 等纯文本替代形式。"
)

_JSON_FENCE_RE = re.compile(r"```(?:json)?\s*(\{.*?\})\s*```", re.DOTALL)


class GraphState(AgentState, total=False):
    """在公开 AgentState 基础上扩展状态机内部流转字段的强类型状态字典。"""

    complexity: str
    need_visual_ids: list[str]
    need_parent_ids: list[str]
    pending_calculations: list[str]
    executed_queries: list[str]
    new_items_added: int
    calculations: list[CalculationRecord]
    available_objects: list[AvailableObject]
    clarify_message: str
    sent_images: list[SentImage]
    allowed_citation_ids: list[str]
    normalized_context: AnswerContext
    epoch_state: dict[str, Any]
    epoch_citation_targets: dict[str, dict[str, Any]]


def _normalize_query_key(query: str) -> str:
    """将检索查询规范化为去空白小写键，用于跨步重复搜索去重。

    参数：
        query：待规范化的自然语言查询字符串。
    """
    return re.sub(r"\s+", "", query).casefold()


def _filter_parent_ids(values: Any) -> list[str]:
    """仅保留合法的父块 ID（含 `:parent:`），过滤误填的块 ID（如 `p6-b114`）。

    参数：
        values：模型规划输出的候选父块 ID 列表。
    """
    return [pid for pid in _clean_str_list(values) if ":parent:" in pid]


def _parse_json_object(raw_text: str) -> dict[str, Any]:
    """从模型输出文本中稳健解析 JSON 对象，兼容 Markdown 代码块包裹。

    参数：
        raw_text：模型返回的原始文本字符串。

    返回：
        解析得到的 JSON 字典对象；解析失败或非字典时抛出 ValueError。
    """
    text = (raw_text or "").strip()
    if not text:
        raise ValueError("模型返回了空 JSON 文本。")
    fenced = _JSON_FENCE_RE.search(text)
    if fenced:
        text = fenced.group(1).strip()
    else:
        start = text.find("{")
        end = text.rfind("}")
        if start != -1 and end != -1 and end > start:
            text = text[start : end + 1]
    parsed = json.loads(text)
    if not isinstance(parsed, dict):
        raise ValueError("模型返回的 JSON 根节点必须是对象。")
    return parsed


def _clean_str_list(values: Any, *, max_items: int | None = None) -> list[str]:
    """将任意输入规范化为去重后的非空字符串列表。

    参数：
        values：待规范化的列表或可迭代对象。
        max_items：可选最大保留条数；为 None 时不截断。
    """
    if not isinstance(values, (list, tuple)):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for item in values:
        if not isinstance(item, str):
            continue
        cleaned = item.strip()
        if not cleaned or cleaned in seen:
            continue
        seen.add(cleaned)
        out.append(cleaned)
        if max_items is not None and len(out) >= max_items:
            break
    return out


def _clean_sub_queries(values: Any, *, max_items: int | None = None) -> list[SubQuery]:
    """将规划/反思输出的 sub_queries 规范化为去重后的 `SubQuery` 列表。

    同时兼容新格式对象字典、旧格式纯字符串（自动补空 BM25 查询）与已构造的 `SubQuery`。

    参数：
        values：待规范化的列表或可迭代对象。
        max_items：可选最大保留条数；为 None 时不截断。
    """
    if not isinstance(values, (list, tuple)):
        return []
    out: list[SubQuery] = []
    seen: set[str] = set()
    for item in values:
        if isinstance(item, str):
            query = item.strip()
            bm25_query = ""
        elif isinstance(item, SubQuery):
            query = item.query.strip()
            bm25_query = item.bm25_query.strip()
        elif isinstance(item, dict):
            query = str(item.get("query") or "").strip()
            bm25_query = str(item.get("bm25_query") or "").strip()
        else:
            continue
        if not query:
            continue
        candidate = SubQuery(query=query, bm25_query=bm25_query)
        if candidate.dedup_key in seen:
            continue
        seen.add(candidate.dedup_key)
        out.append(candidate)
        if max_items is not None and len(out) >= max_items:
            break
    return out


def _sub_query_dedup_key(item: SubQuery) -> str:
    """返回结构化子查询的跨步去重键。

    参数：
        item：包含 `query` 与可选 `bm25_query` 的子查询对象。
    """
    return item.dedup_key


def _compact_history(history: list[dict[str, Any]], *, max_messages: int = 8) -> list[dict[str, str]]:
    """裁剪近期会话历史为轻量角色+正文摘要列表，控制提示词长度。

    参数：
        history：会话历史消息列表。
        max_messages：最多保留的最近消息条数，默认 8 条。
    """
    trimmed = history[-max_messages:] if max_messages > 0 else []
    result: list[dict[str, str]] = []
    for msg in trimmed:
        role = msg.get("role")
        content = (msg.get("content") or "").strip()
        if role in ("user", "assistant") and content:
            result.append({"role": role, "content": content[:800]})
    return result


def _evidence_dedup_key(item: ContextItem) -> str:
    """返回单条证据的稳定去重键，统一委托给 `ContextItem.uid`。

    参数：
        item：证据条目，按对象 ID、子块 ID 或来源块 ID 依次降级。
    """
    return item.uid


def _merge_evidence(
    existing: list[ContextItem],
    incoming: list[ContextItem],
) -> list[ContextItem]:
    """按稳定身份键合并去重检索证据列表，保持首次出现顺序。

    参数：
        existing：已有证据列表。
        incoming：本轮新检索到的证据列表。
    """
    merged = [replace(item) for item in existing]
    seen = {item.uid for item in merged}
    for item in incoming:
        if item.uid in seen:
            continue
        seen.add(item.uid)
        merged.append(replace(item))
    return merged


def _merge_parent_contexts(
    existing: list[ParentContext],
    incoming: list[ParentContext],
) -> list[ParentContext]:
    """按 parent_id 合并去重父块上下文，并合并其下的 related_objects。

    参数：
        existing：已有父块上下文列表。
        incoming：本轮新获取的父块上下文列表。
    """
    merged = [replace(item, related_objects=list(item.related_objects)) for item in existing]
    by_id = {item.parent_id: item for item in merged}

    for item in incoming:
        target = by_id.get(item.parent_id)
        if target is None:
            copy_item = replace(item, related_objects=list(item.related_objects))
            merged.append(copy_item)
            by_id[item.parent_id] = copy_item
            continue
        if not target.text and item.text:
            target.text = item.text
        if not target.pdf_pages and item.pdf_pages:
            target.pdf_pages = list(item.pdf_pages)
        seen_rel = {obj.uid for obj in target.related_objects}
        for obj in item.related_objects:
            if obj.uid in seen_rel:
                continue
            seen_rel.add(obj.uid)
            target.related_objects.append(obj)

    return merged


def _merge_available_objects(
    existing: list[AvailableObject],
    incoming: list[AvailableObject],
) -> list[AvailableObject]:
    """按 object_id 合并去重可供按需读图的对象元数据列表。

    参数：
        existing：已有候选对象列表。
        incoming：本轮新发现的候选对象列表。
    """
    merged = [replace(item) for item in existing]
    seen = {item.object_id for item in merged}
    for item in incoming:
        if item.object_id in seen:
            continue
        seen.add(item.object_id)
        merged.append(replace(item))
    return merged


def _merge_inspected_images(
    existing: list[ContextItem],
    incoming: list[ContextItem],
) -> list[ContextItem]:
    """按对象 ID 合并去重已通过 inspect_visual 批准查看的对象记录。

    参数：
        existing：此前已批准查看的对象记录列表。
        incoming：本轮 inspect_visual 返回的对象记录列表。
    """
    merged = [replace(item) for item in existing]
    seen = {item.uid for item in merged}
    for item in incoming:
        if item.uid in seen:
            continue
        seen.add(item.uid)
        merged.append(replace(item))
    return merged


def _new_epoch_state(epoch_index: int = 1, summary: str = "") -> dict[str, Any]:
    """构造一个干净的 Append-Only 会话上下文纪元状态字典。

    参数：
        epoch_index：当前纪元序号（从 1 开始递增）。
        summary：可选的前序纪元结构化工作记忆摘要；非空时自动作为新纪元开场上下文。
    """
    cleaned_summary = (summary or "").strip()
    seed_messages: list[dict[str, Any]] = []
    if cleaned_summary:
        seed_messages = [
            {
                "role": "user",
                "text": f"=== 前序对话工作记忆摘要（第 {max(1, epoch_index - 1)} 纪元）===\n{cleaned_summary}",
                "images": [],
            },
            {
                "role": "assistant",
                "text": "已了解前序讨论的核心结论、符号定义与已查图表线索，请继续提问。",
                "images": [],
            },
        ]
    return {
        "epoch_index": int(epoch_index),
        "turns": 0,
        "image_count": 0,
        "last_prompt_tokens": 0,
        "next_e_index": 1,
        "next_r_index": 1,
        "summary": cleaned_summary,
        "seen_evidence": {},
        "seen_related": {},
        "seen_image_ids": [],
        "citation_targets": {},
        "messages": seed_messages,
    }


def _should_compact_epoch(
    epoch_state: dict[str, Any],
    *,
    incoming_new_images: int = 0,
    max_turns: int = _EPOCH_MAX_TURNS,
    max_images: int = _EPOCH_MAX_IMAGES,
    max_prompt_tokens: int = _EPOCH_MAX_PROMPT_TOKENS,
) -> bool:
    """判断当前会话纪元是否达到自动压缩水位线（轮数、累计图片数或上轮输入 Token 上限）。

    参数：
        epoch_state：当前纪元状态字典。
        incoming_new_images：本轮即将新增发送的官方裁图数量。
        max_turns：单纪元最大连续追问轮数，默认 `_EPOCH_MAX_TURNS`。
        max_images：单纪元累计最大裁图数，默认 `_EPOCH_MAX_IMAGES`。
        max_prompt_tokens：单纪元上一轮最大 `prompt_tokens` 水位线，默认 `_EPOCH_MAX_PROMPT_TOKENS`。
    """
    turns = int(epoch_state.get("turns") or 0)
    if turns <= 0:
        return False
    if turns >= max_turns:
        return True
    if int(epoch_state.get("last_prompt_tokens") or 0) >= max_prompt_tokens:
        return True
    existing_images = int(epoch_state.get("image_count") or 0)
    if existing_images > 0 and (existing_images + incoming_new_images) > max_images:
        return True
    return False


def _fallback_epoch_summary(epoch_state: dict[str, Any]) -> str:
    """当摘要模型调用失败时，基于当前纪元对话记录生成确定性兜底摘要。

    参数：
        epoch_state：待压缩的旧纪元状态字典。
    """
    lines: list[str] = []
    for msg in (epoch_state.get("messages") or [])[-6:]:
        role = "用户" if msg.get("role") == "user" else "助手"
        text = (msg.get("text") or "").strip()
        if not text:
            continue
        if role == "用户":
            marker = "用户问题："
            idx = text.rfind(marker)
            snippet = text[idx:].strip()[:240] if idx != -1 else text[-240:]
        else:
            snippet = text[:320]
        lines.append(f"- {role}：{snippet}")
    seen_imgs = list(epoch_state.get("seen_image_ids") or [])
    if seen_imgs:
        lines.append(f"- 已查看图表对象：{', '.join(seen_imgs)}")
    return "\n".join(lines) or "前序对话已归档。"


def compact_thread_epoch(
    epoch_state: dict[str, Any],
    *,
    answerer: AnswerCaller,
    paper_static_prefix: str = "",
) -> dict[str, Any]:
    """将旧纪元的多轮对话与多图状态压缩为结构化工作记忆摘要，并开启新的 Append-Only 纪元。

    参数：
        epoch_state：待压缩的旧纪元状态字典。
        answerer：用于生成结构化摘要的回答模型回调（自动关闭思考模式与流式输出）。
        paper_static_prefix：当前论文的共享静态前缀，复用 KV 缓存。

    返回：
        已初始化工作记忆摘要的新纪元状态字典（旧 base64 图片全部释放）。
    """
    next_epoch_idx = int(epoch_state.get("epoch_index") or 1) + 1
    prior_messages = list(epoch_state.get("messages") or [])
    if not prior_messages:
        return _new_epoch_state(epoch_index=next_epoch_idx, summary="")

    transcript_lines: list[str] = []
    for msg in prior_messages:
        role = msg.get("role")
        text = (msg.get("text") or "").strip()
        if not text:
            continue
        if role == "user":
            marker = "用户问题："
            idx = text.rfind(marker)
            q_part = text[idx:].strip()[:400] if idx != -1 else text[-400:]
            img_labels = [img.get("label", "") for img in (msg.get("images") or []) if img.get("label")]
            extra = f"（附带裁图：{'; '.join(img_labels)}）" if img_labels else ""
            transcript_lines.append(f"用户：{q_part}{extra}")
        else:
            transcript_lines.append(f"助手：{text[:800]}")

    seen_imgs = list(epoch_state.get("seen_image_ids") or [])
    if seen_imgs:
        transcript_lines.append(f"本纪元已核查的对象 object_id：{', '.join(seen_imgs)}")

    shared_system = _build_shared_system_prompt(paper_static_prefix)
    compact_user = f"{_COMPACT_SYSTEM_PROMPT}\n\n=== 待压缩的历史对话 ===\n" + "\n".join(transcript_lines)
    compact_messages: list[dict[str, Any]] = [
        {"role": "system", "content": shared_system},
        {"role": "user", "content": [{"type": "text", "text": compact_user}]},
    ]

    # 压缩阶段关闭思考模式且不向前端推送流式正文 token。
    t_stage = _LLM_STAGE.set("compact")
    t_think = _THINKING_MODE.set(False)
    t_tok = _TOKEN_EMITTER.set(None)
    try:
        summary_text = _invoke_guarded_caller(answerer, compact_messages).strip()
    except Exception:
        summary_text = ""
    finally:
        _TOKEN_EMITTER.reset(t_tok)
        _THINKING_MODE.reset(t_think)
        _LLM_STAGE.reset(t_stage)

    if not summary_text:
        summary_text = _fallback_epoch_summary(epoch_state)
    return _new_epoch_state(epoch_index=next_epoch_idx, summary=summary_text)


def _materialize_epoch_messages(epoch_messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """将持久化的纪元消息列表（仅含本地裁图路径）还原为 OpenAI 兼容多模态消息列表。

    参数：
        epoch_messages：纪元状态中保存的 `messages` 列表。
    """
    out: list[dict[str, Any]] = []
    for msg in epoch_messages:
        role = msg.get("role")
        text = str(msg.get("text") or "")
        if role == "assistant":
            out.append({"role": "assistant", "content": text})
            continue
        if role == "user":
            parts: list[dict[str, Any]] = [{"type": "text", "text": text}]
            for img in msg.get("images") or []:
                raw_path = img.get("path")
                if not raw_path:
                    continue
                path = Path(raw_path)
                if path.is_file():
                    parts.append({"type": "text", "text": str(img.get("label") or "")})
                    parts.append(
                        {"type": "image_url", "image_url": {"url": _encode_image_data_url(path)}}
                    )
            out.append({"role": "user", "content": parts})
    return out


def _build_incremental_context(
    evidence: list[ContextItem],
    parent_contexts: list[ParentContext],
    inspected_images: list[ContextItem],
    epoch_state: dict[str, Any],
) -> tuple[AnswerContext, list[str], dict[str, Any]]:
    """基于当前纪元状态执行跨轮增量去重与单调引用编号，避免重复灌入已有正文与裁图。

    参数：
        evidence：本轮累计去重后的检索证据列表。
        parent_contexts：本轮累计去重后的父块上下文列表。
        inspected_images：本轮通过 `inspect_visual` 批准查看的对象记录列表。
        epoch_state：当前会话活跃的纪元状态字典（该字典会落盘为 JSON，故保持纯字典）。

    返回：
        三元组 `(delta_context, reused_citation_ids, updated_meta)`，其中 `delta_context`
        仅包含本轮新增或首次看图的条目，`updated_meta` 包含更新后的映射、计数与全纪元 `citation_targets`。
    """
    seen_evidence: dict[str, str] = dict(epoch_state.get("seen_evidence") or {})
    seen_related: dict[str, str] = dict(epoch_state.get("seen_related") or {})
    seen_image_ids: set[str] = set(epoch_state.get("seen_image_ids") or [])
    next_e = int(epoch_state.get("next_e_index") or 1)
    next_r = int(epoch_state.get("next_r_index") or 1)

    approved_by_id: dict[str, ContextItem] = {}
    for rec in inspected_images:
        if rec.object_id:
            approved_by_id[rec.object_id] = rec

    reused_ids: list[str] = []
    seen_reused: set[str] = set()
    delta_evidence: list[ContextItem] = []
    present_object_ids: set[str] = set()
    evidence_object_ids: set[str] = set()

    for raw in evidence:
        item = replace(raw, image=None)
        key = item.uid
        oid = item.object_id or item.child_id
        is_visual = item.is_visual and bool(oid)
        if is_visual and oid:
            present_object_ids.add(oid)
            evidence_object_ids.add(oid)

        if key in seen_evidence:
            existing_cid = seen_evidence[key]
            # 若该视觉对象上轮仅以文本出现、本轮首次批准看图，则以原编号补充发送官方裁图。
            approved = approved_by_id.get(oid) if (is_visual and oid) else None
            if approved and approved.image_path and oid not in seen_image_ids:
                delta_evidence.append(
                    replace(item, citation_id=existing_cid, image=ImageRef(path=approved.image_path))
                )
            else:
                if existing_cid not in seen_reused:
                    seen_reused.add(existing_cid)
                    reused_ids.append(existing_cid)
            continue

        cid = f"E{next_e}"
        next_e += 1
        seen_evidence[key] = cid
        item = replace(item, citation_id=cid)
        if is_visual and oid:
            approved = approved_by_id.get(oid)
            if approved and approved.image_path and oid not in seen_image_ids:
                item = replace(item, image=ImageRef(path=approved.image_path))
        delta_evidence.append(item)

    delta_parents: list[ParentContext] = []
    for raw_parent in parent_contexts:
        rel_out: list[ContextItem] = []
        for raw_obj in raw_parent.related_objects:
            obj = replace(raw_obj, image=None)
            oid = obj.object_id or obj.child_id
            if oid and oid in evidence_object_ids:
                continue
            obj_key = obj.uid
            if obj_key in seen_evidence:
                existing_cid = seen_evidence[obj_key]
                if existing_cid not in seen_reused:
                    seen_reused.add(existing_cid)
                    reused_ids.append(existing_cid)
                continue
            if oid and oid in seen_related:
                existing_rcid = seen_related[oid]
                approved = approved_by_id.get(oid)
                if approved and approved.image_path and oid not in seen_image_ids:
                    rel_out.append(
                        replace(
                            obj,
                            citation_id=existing_rcid,
                            image=ImageRef(path=approved.image_path),
                        )
                    )
                elif existing_rcid not in seen_reused:
                    seen_reused.add(existing_rcid)
                    reused_ids.append(existing_rcid)
                continue

            rcid = f"R{next_r}"
            next_r += 1
            obj = replace(obj, citation_id=rcid)
            if oid:
                seen_related[oid] = rcid
                present_object_ids.add(oid)
                approved = approved_by_id.get(oid)
                if approved and approved.image_path and oid not in seen_image_ids:
                    obj = replace(obj, image=ImageRef(path=approved.image_path))
            rel_out.append(obj)
        delta_parents.append(replace(raw_parent, related_objects=rel_out))

    for rec in inspected_images:
        oid = rec.object_id
        if not oid or oid in present_object_ids:
            continue
        present_object_ids.add(oid)
        key = f"obj:{oid}"
        if key in seen_evidence:
            existing_cid = seen_evidence[key]
            if oid not in seen_image_ids and rec.image_path:
                delta_evidence.append(
                    replace(
                        rec,
                        child_id=oid,
                        citation_id=existing_cid,
                        image=ImageRef(path=rec.image_path),
                    )
                )
            elif existing_cid not in seen_reused:
                seen_reused.add(existing_cid)
                reused_ids.append(existing_cid)
            continue

        cid = f"E{next_e}"
        next_e += 1
        seen_evidence[key] = cid
        image = ImageRef(path=rec.image_path) if rec.image_path and oid not in seen_image_ids else None
        delta_evidence.append(replace(rec, child_id=oid, citation_id=cid, image=image))

    delta_context = AnswerContext(evidence=delta_evidence, parent_contexts=delta_parents)
    delta_targets = build_citation_targets(delta_context)
    merged_targets = dict(epoch_state.get("citation_targets") or {})
    merged_targets.update(delta_targets)

    updated_meta = {
        "next_e_index": next_e,
        "next_r_index": next_r,
        "seen_evidence": seen_evidence,
        "seen_related": seen_related,
        "seen_image_ids": seen_image_ids,
        "citation_targets": merged_targets,
        "allowed_ids": list(merged_targets.keys()),
    }
    return delta_context, reused_ids, updated_meta


def _build_normalized_context(
    evidence: list[ContextItem],
    parent_contexts: list[ParentContext],
    inspected_images: list[ContextItem],
) -> AnswerContext:
    """统一重排 E1.. / R1.. 引用编号，并严格按 inspect_visual 批准清单挂载裁图。

    未通过 `inspect_visual` 批准的对象不会附带 `image`；通过 `inspect_visual`
    直接查看但不在检索结果中的对象会自动补充到 `evidence` 末尾以便引用和回指高亮。

    参数：
        evidence：累计去重后的检索证据列表。
        parent_contexts：累计去重后的父块上下文列表。
        inspected_images：通过 `inspect_visual` 已批准查看的对象记录列表。

    返回：
        重新编号后的 `AnswerContext`。
    """
    approved_by_id: dict[str, ContextItem] = {}
    for rec in inspected_images:
        if rec.object_id:
            approved_by_id[rec.object_id] = rec

    present_object_ids: set[str] = set()
    normalized_evidence: list[ContextItem] = []

    for raw in evidence:
        item = replace(raw, image=None)
        oid = item.object_id or item.child_id
        if item.is_visual and oid:
            present_object_ids.add(oid)
            approved = approved_by_id.get(oid)
            if approved and approved.image_path:
                item = replace(item, image=ImageRef(path=approved.image_path))
        normalized_evidence.append(item)

    evidence_object_ids = set(present_object_ids)
    normalized_parents: list[ParentContext] = []
    for raw_parent in parent_contexts:
        rel_out: list[ContextItem] = []
        for raw_obj in raw_parent.related_objects:
            obj = replace(raw_obj, image=None)
            oid = obj.object_id or obj.child_id
            if oid and oid in evidence_object_ids:
                # 已作为直接证据获得 E* 编号的对象不再重复编为 R*，避免模型同时引用 [E1][R1]。
                continue
            if oid:
                present_object_ids.add(oid)
                approved = approved_by_id.get(oid)
                if approved and approved.image_path:
                    obj = replace(obj, image=ImageRef(path=approved.image_path))
            rel_out.append(obj)
        normalized_parents.append(replace(raw_parent, related_objects=rel_out))

    # 若有直接通过 inspect_visual 查看的对象（如选区框中的图表）未出现在检索证据中，
    # 补充进 normalized_evidence，使其获得合法的 E* 编号与 0–1000 引用回指高亮框。
    for rec in inspected_images:
        oid = rec.object_id
        if not oid or oid in present_object_ids:
            continue
        present_object_ids.add(oid)
        image = ImageRef(path=rec.image_path) if rec.image_path else None
        normalized_evidence.append(replace(rec, child_id=oid, image=image))

    normalized_evidence = [
        replace(item, citation_id=f"E{index}")
        for index, item in enumerate(normalized_evidence, start=1)
    ]

    return AnswerContext(evidence=normalized_evidence, parent_contexts=normalized_parents)


def _build_paper_static_prefix(document: Any, paper_id: str) -> str:
    """从 MinerU 文档提取确定性的论文固定前缀（标题目录 + 摘要 + 导言概览），用于最大化模型前缀缓存命中。

    参数：
        document：当前论文的 `MinerUDocument` 实例。
        paper_id：当前论文标识。
    """
    blocks = getattr(document, "blocks", None)
    if not isinstance(blocks, list) or not blocks:
        return ""

    toc_lines: list[str] = []
    abstract_parts: list[str] = []
    abstract_chars = 0
    in_abstract = False
    early_paras: list[str] = []
    early_chars = 0

    for block in blocks:
        if not isinstance(block, dict) or block.get("type") != "text":
            continue
        text = (block.get("text") or "").strip()
        if not text:
            continue
        level = int(block.get("text_level") or 0)
        page = int(block.get("page_idx") or 0) + 1

        if level > 0:
            if len(toc_lines) < 40:
                indent = "  " * max(0, level - 1)
                toc_lines.append(f"{indent}- {text} (p.{page})")
            lowered = text.lower()
            if "摘要" in text or "abstract" in lowered:
                in_abstract = True
            elif in_abstract:
                in_abstract = False
            continue

        lowered = text.lower()
        if in_abstract or lowered.startswith("abstract") or text.startswith("摘要"):
            if abstract_chars < 2000:
                abstract_parts.append(text)
                abstract_chars += len(text)
            if in_abstract and ("关键词" in text or "keywords" in lowered or "key words" in lowered):
                in_abstract = False
        elif page <= 3 and early_chars < 2000 and len(early_paras) < 8:
            early_paras.append(text)
            early_chars += len(text)

    sections: list[str] = [f"=== 当前阅读论文固定背景（{paper_id}） ==="]
    if toc_lines:
        sections.append("目录结构：\n" + "\n".join(toc_lines))
    if abstract_parts:
        sections.append("论文摘要：\n" + "\n\n".join(abstract_parts))
    # 始终补充导言/前几页正文概览（去重摘要），确保共享前缀稳定超过模型商的 1024-token 缓存激活阈值。
    seen_abs = set(abstract_parts)
    unique_early = [p for p in early_paras if p not in seen_abs]
    if unique_early:
        sections.append("导言与前文概览：\n" + "\n\n".join(unique_early))
    return "\n\n".join(sections) if (toc_lines or abstract_parts or unique_early) else ""


def _build_shared_system_prompt(paper_static_prefix: str = "") -> str:
    """构造 planner、reflector 与 answerer 共享的确定性系统前缀，确保跨节点复用 KV 缓存。

    参数：
        paper_static_prefix：当前论文的固定目录、摘要与导言前缀。
    """
    if paper_static_prefix:
        return f"{_SHARED_SYSTEM_PROMPT}\n\n{paper_static_prefix}"
    return _SHARED_SYSTEM_PROMPT


_PARENT_PLACEHOLDER_RE = re.compile(r"\[…已见\s*\[E\d+\]\s*原文…\]")


def _dedup_parent_text(
    parent_text: str,
    matched_children: list[tuple[str, str]],
) -> str | None:
    """从父块正文中剔除已在 [E*] 证据里完整展示过的子块文本，避免同一原文重复灌入模型。

    参数：
        parent_text：父块完整正文字符串。
        matched_children：属于该父块（或包含在其中）的 `(citation_id, text)` 列表。

    返回：
        去重后仍包含实质性新增上下文的文本；若父块正文已完全被 [E*] 覆盖，则返回 None。
    """
    raw = (parent_text or "").strip()
    if not raw:
        return None
    if not matched_children:
        return raw

    deduped = raw
    replaced_any = False
    # 按文本长度降序替换，防止短片段误抢先替换长片段内部的子串。
    for cid, child_text in sorted(matched_children, key=lambda pair: len(pair[1]), reverse=True):
        snippet = (child_text or "").strip()
        if len(snippet) < 20:
            continue
        if snippet in deduped:
            deduped = deduped.replace(snippet, f"[…已见 [{cid}] 原文…]", 1)
            replaced_any = True

    if not replaced_any:
        return raw

    deduped = re.sub(r"\n{3,}", "\n\n", deduped).strip()
    residual = _PARENT_PLACEHOLDER_RE.sub("", deduped)
    residual = re.sub(r"\s+", "", residual)
    if len(residual) < 15:
        return None
    return deduped


def _build_paper_qa_messages(
    *,
    question: str,
    resolved_question: str,
    history: list[dict[str, Any]],
    origin_anchor: dict[str, Any] | None,
    normalized_context: AnswerContext,
    calculations: list[CalculationRecord],
    paper_static_prefix: str = "",
    complexity: str = "complex",
    reused_citation_ids: list[str] | None = None,
    include_history: bool = True,
    prior_epoch_messages: list[dict[str, Any]] | None = None,
) -> tuple[list[dict[str, Any]], list[str], list[SentImage]]:
    """将多轮上下文、标准化证据、批准裁图和确定性计算结果拼装为前缀缓存友好的多模态消息。

    参数：
        question：用户本轮原始提问。
        resolved_question：经指代消解后的独立问题。
        history：近期会话历史消息列表（仅在无 Append-Only 纪元前序消息时拼入文本摘要）。
        origin_anchor：可选的文档选区锚点字典（该字典直接发给模型，故保持 JSON 形态）。
        normalized_context：`_build_normalized_context()` 或 `_build_incremental_context()` 产出的证据包。
        calculations：`safe_calculate` 产出的确定性计算记录列表。
        paper_static_prefix：当前论文的固定目录与摘要前缀，用于提升前缀缓存命中率。
        complexity：问题复杂度（`"simple"` 或 `"complex"`），用于控制作答篇幅与详略策略。
        reused_citation_ids：本轮命中但已在上文纪元消息中展示过的引用编号列表。
        include_history：是否将 `history` 文本摘要拼入当前 `user` 消息，默认 True。
        prior_epoch_messages：可选的当前纪元前序 Append-Only 消息列表（按顺序置于 `system` 与本轮 `user` 之间）。

    返回：
        三元组 `(messages, allowed_citation_ids, sent_images)`。
    """
    allowed_ids: list[str] = []
    sent_images: list[SentImage] = []
    seen_image_paths: set[str] = set()
    image_parts: list[tuple[str, Path]] = []

    def _register_image(
        cid: str,
        kind: str,
        pdf_pages: list[int],
        image: ImageRef | None,
        object_id: str | None = None,
    ) -> bool:
        """校验已批准裁图文件存在后登记为待发送图片，按绝对路径去重。

        参数：
            cid：该对象对应的引用编号（如 E1 或 R1）。
            kind：对象类型（figure、table 或 formula）。
            pdf_pages：1-based PDF 页码列表。
            image：包含本地裁图路径的引用或 None。
            object_id：可选对象 ID，写入审计清单便于追溯。
        """
        if image is None or not image.path:
            return False
        path = Path(image.path)
        resolved = str(path.resolve())
        if not path.is_file() or resolved in seen_image_paths:
            return False
        seen_image_paths.add(resolved)
        page_label = ",".join(str(p) for p in pdf_pages) if pdf_pages else "?"
        label = f"以下官方裁图对应 [{cid}]（{kind}，PDF 第 {page_label} 页）："
        image_parts.append((label, path))
        sent_images.append(
            SentImage(
                citation_id=cid,
                kind=kind,
                pdf_pages=list(pdf_pages),
                path=resolved,
                object_id=object_id,
                label=label,
            )
        )
        return True

    text_sections: list[str] = []

    if include_history:
        compact_hist = _compact_history(history, max_messages=6)
        if compact_hist:
            hist_lines = [
                f"- {'用户' if item['role'] == 'user' else '助手'}：{item['content']}"
                for item in compact_hist
            ]
            text_sections.append("=== 近期对话上下文 ===\n" + "\n".join(hist_lines))

    if origin_anchor:
        anchor_lines: list[str] = []
        region = origin_anchor.get("region") or {}
        if region.get("pdf_page"):
            anchor_lines.append(f"选区位置：PDF 第 {region['pdf_page']} 页，bbox={region.get('bbox')}")
        if origin_anchor.get("selected_text"):
            anchor_lines.append(f"划选原文：{origin_anchor['selected_text']}")
        matched_objs = origin_anchor.get("matched_objects") or []
        if matched_objs:
            obj_desc = ", ".join(
                f"{obj.get('object_id')}({obj.get('kind')})" for obj in matched_objs
            )
            anchor_lines.append(f"选区命中的对象：{obj_desc}")
        if anchor_lines:
            text_sections.append("=== 用户文档选区线索 ===\n" + "\n".join(anchor_lines))

    if reused_citation_ids:
        reused_str = "、".join(f"[{cid}]" for cid in reused_citation_ids)
        text_sections.append(
            f"=== 上文已复用证据 ===\n本轮检索同时命中了上文已有证据：{reused_str}（正文与已看裁图均见前序消息，可直接引用）。"
        )

    evidence_lines: list[str] = []
    text_evidence_by_parent: dict[str, list[tuple[str, str]]] = {}
    all_text_evidence: list[tuple[str, str]] = []
    for item in normalized_context.evidence:
        if item.citation_id is None:
            raise ValueError(f"证据 {item.uid} 缺少引用编号，无法组装回答消息。")
        cid = item.citation_id
        allowed_ids.append(cid)
        pages = item.pages
        page_str = ",".join(str(p) for p in pages)
        if item.kind == "text":
            section = item.section or "正文"
            item_text = item.text or ""
            all_text_evidence.append((cid, item_text))
            if item.parent_id:
                text_evidence_by_parent.setdefault(item.parent_id, []).append((cid, item_text))
            evidence_lines.append(
                f"[{cid}]（正文，章节：{section}，PDF 第 {page_str} 页）\n{item_text}"
            )
            continue

        oid = item.object_id or item.child_id
        has_img = _register_image(cid, item.kind, pages, item.image, object_id=oid)
        header = f"[{cid}]（{item.kind}，PDF 第 {page_str} 页）"
        details: list[str] = []
        if item.caption_text:
            details.append(f"题注：{item.caption_text}")
        if has_img:
            details.append("已附带官方裁图，请直接查看下方对应图片。")
        else:
            fallback = item.latex or item.html or ""
            if fallback:
                details.append(f"（未附带裁图，解析文本参考）\n{fallback[:2500]}")
        evidence_lines.append(header + ("\n" + "\n".join(details) if details else ""))

    if evidence_lines:
        text_sections.append("=== 检索与查看命中的证据 ===\n" + "\n\n".join(evidence_lines))

    related_counter = 0
    parent_lines: list[str] = []
    for parent in normalized_context.parent_contexts:
        pid = parent.parent_id
        matched_children = text_evidence_by_parent.get(pid, []) if pid else []
        if not matched_children:
            matched_children = all_text_evidence
        deduped_parent_text = _dedup_parent_text(parent.text, matched_children)

        related_lines: list[str] = []
        for obj in parent.related_objects:
            related_counter += 1
            rcid = obj.citation_id or f"R{related_counter}"
            allowed_ids.append(rcid)
            pages = obj.pages
            page_str = ",".join(str(p) for p in pages)
            oid = obj.object_id or obj.child_id
            has_img = _register_image(rcid, obj.kind, pages, obj.image, object_id=oid)
            desc = f"[{rcid}]（同父块关联 {obj.kind}，PDF 第 {page_str} 页）"
            if obj.caption_text:
                desc += f" 题注：{obj.caption_text}"
            if has_img:
                desc += "（已附带官方裁图）"
            elif obj.latex or obj.html:
                raw = (obj.latex or obj.html or "")[:1500]
                desc += f"\n（未附带裁图，解析文本参考）{raw}"
            related_lines.append(desc)

        if deduped_parent_text is None and not related_lines:
            continue

        block_lines: list[str] = []
        if deduped_parent_text is not None:
            block_lines.append(f"父块 {pid} 补充上下文：\n{deduped_parent_text}")
        elif related_lines:
            block_lines.append(f"父块 {pid} 关联对象（正文已见上述证据）：")
        block_lines.extend(related_lines)
        parent_lines.append("\n".join(block_lines))

    if parent_lines:
        text_sections.append("=== 补充正文上下文与关联对象 ===\n" + "\n\n".join(parent_lines))

    ok_calcs = [item for item in calculations if item.ok and item.result is not None]
    if ok_calcs:
        calc_lines = [f"- {item.expression} = {item.result:g}" for item in ok_calcs]
        text_sections.append("=== 确定性计算器复算结果 ===\n" + "\n".join(calc_lines))

    if complexity == "simple":
        text_sections.append(
            "【作答模式：简明直答（120~250字）】第一句直接用大白话正面定性回答；"
            "随后用 2~3 条去重核心要点讲清楚，同一事实只说一次；"
            "禁止拆成多级标题长报告，禁止对未问及的细节写免责声明。"
        )
    else:
        text_sections.append(
            "【作答模式：深度解析】结构清晰、分点有据，同一条事实全文只说一次；"
            "涉及对比、数值或公式时给出完整依据与复算结果；禁止对未问及的细节写免责声明。"
        )

    text_sections.append(f"用户问题：{question}")
    if resolved_question and resolved_question.strip() != question.strip():
        text_sections.append(f"指代消解后的问题：{resolved_question}")

    user_text = f"{_PAPER_QA_SYSTEM_PROMPT}\n\n" + "\n\n".join(text_sections)
    user_content: list[dict[str, Any]] = [{"type": "text", "text": user_text}]
    for label, path in image_parts:
        user_content.append({"type": "text", "text": label})
        user_content.append({"type": "image_url", "image_url": {"url": _encode_image_data_url(path)}})

    shared_system = _build_shared_system_prompt(paper_static_prefix)

    messages: list[dict[str, Any]] = [{"role": "system", "content": shared_system}]
    if prior_epoch_messages:
        messages.extend(_materialize_epoch_messages(prior_epoch_messages))
    messages.append({"role": "user", "content": user_content})
    return messages, allowed_ids, sent_images


def _split_prefix_payload(payload: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    """从 planner/reflector 输入载荷中分离共享静态前缀与动态业务载荷。

    参数：
        payload：节点传入的原始载荷字典。

    返回：
        二元组 `(paper_static_prefix, clean_payload)`。
    """
    clean_payload = dict(payload)
    prefix = str(clean_payload.pop("paper_static_prefix", "") or "")
    return prefix, clean_payload


def _create_json_completion(
    client: OpenAI,
    *,
    model: str,
    messages: list[dict[str, Any]],
    thinking_supported: dict[str, bool],
    temperature_supported: dict[str, bool] | None = None,
) -> Any:
    """调用结构化决策模型并默认关闭思考模式；若上游不支持 enable_thinking 或 temperature 则自动降级。

    参数：
        client：OpenAI 兼容客户端实例。
        model：目标模型 ID。
        messages：待发送的消息列表。
        thinking_supported：可变标记字典，记录当前服务端是否支持 `enable_thinking`。
        temperature_supported：可变标记字典，记录当前服务端是否支持 `temperature=0.0`。
    """
    return create_chat_completion_compat(
        client,
        {
            "model": model,
            "messages": messages,
        },
        temperature=0.0,
        enable_thinking=False,
        temperature_supported=temperature_supported,
        thinking_supported=thinking_supported,
    )


def make_vlm_planner(client: OpenAI, model: str) -> PlannerCaller:
    """构造基于 OpenAI 兼容接口的默认意图路由与查询规划器。

    参数：
        client：已配置密钥与地址的 OpenAI 客户端，由调用方管理生命周期。
        model：从 `.env` 读取的模型 ID。
    """
    thinking_supported = {"value": True}
    temperature_supported = {"value": True}

    def call(payload: dict[str, Any]) -> dict[str, Any]:
        """调用对话模型生成结构化路由与子查询计划。

        参数：
            payload：包含 `question`、`history` 和可选 `origin_anchor` 的上下文字典。
        """
        paper_prefix, clean_payload = _split_prefix_payload(payload)
        shared_system = _build_shared_system_prompt(paper_prefix)
        user_prompt = f"{_PLANNER_SYSTEM_PROMPT}\n\n输入载荷：\n{json.dumps(clean_payload, ensure_ascii=False)}"
        response = _call_with_retry(
            lambda: _create_json_completion(
                client,
                model=model,
                messages=[
                    {"role": "system", "content": shared_system},
                    {"role": "user", "content": user_prompt},
                ],
                thinking_supported=thinking_supported,
                temperature_supported=temperature_supported,
            )
        )
        _record_openai_usage(response)
        content = (response.choices[0].message.content or "").strip()
        try:
            return _parse_json_object(content)
        except (ValueError, json.JSONDecodeError):
            # 兜底：若模型未严格返回 JSON，则退化为单查询 paper_qa，保证链路不断裂。
            question = str(payload.get("question") or "").strip()
            return {
                "route": "paper_qa",
                "resolved_question": question,
                "sub_queries": [SubQuery(query=question)] if question else [],
                "need_visual_ids": [],
                "need_parent_ids": [],
                "calculations": [],
            }

    setattr(call, "_has_retry", True)
    return call


def make_vlm_reflector(client: OpenAI, model: str) -> ReflectorCaller:
    """构造基于 OpenAI 兼容接口的默认证据充分性反思器。

    参数：
        client：已配置密钥与地址的 OpenAI 客户端，由调用方管理生命周期。
        model：从 `.env` 读取的模型 ID。
    """
    thinking_supported = {"value": True}
    temperature_supported = {"value": True}

    def call(payload: dict[str, Any]) -> dict[str, Any]:
        """调用对话模型评估当前证据是否充分，不足时规划下一轮补充动作。

        参数：
            payload：包含已检索证据摘要、可看对象清单、已看裁图与剩余预算的字典。
        """
        paper_prefix, clean_payload = _split_prefix_payload(payload)
        shared_system = _build_shared_system_prompt(paper_prefix)
        user_prompt = f"{_REFLECTOR_SYSTEM_PROMPT}\n\n输入载荷：\n{json.dumps(clean_payload, ensure_ascii=False)}"
        response = _call_with_retry(
            lambda: _create_json_completion(
                client,
                model=model,
                messages=[
                    {"role": "system", "content": shared_system},
                    {"role": "user", "content": user_prompt},
                ],
                thinking_supported=thinking_supported,
                temperature_supported=temperature_supported,
            )
        )
        _record_openai_usage(response)
        content = (response.choices[0].message.content or "").strip()
        try:
            return _parse_json_object(content)
        except (ValueError, json.JSONDecodeError):
            # 兜底：反思解析失败时停止扩展，直接基于已有证据收口回答。
            return {"sufficient": True, "reason": "reflector_parse_fallback"}

    setattr(call, "_has_retry", True)
    return call


def create_callers_from_config(
    api_key: str,
    base_url: str,
    model: str,
    *,
    timeout: float = 120.0,
) -> tuple[OpenAI, PlannerCaller, ReflectorCaller, AnswerCaller]:
    """根据显式传入的模型配置构造独立的 OpenAI 客户端及 planner、reflector、answerer。

    参数：
        api_key：OpenAI 兼容接口密钥，严禁打印或落盘。
        base_url：OpenAI 兼容接口地址。
        model：目标对话/视觉模型 ID。
        timeout：OpenAI 客户端单次请求超时时间（秒），默认 120.0。

    返回：
        四元组 `(client, planner, reflector, answerer)`，调用方负责关闭 `client`。
    """
    cleaned_key = (api_key or "").strip()
    cleaned_url = (base_url or "").strip()
    cleaned_model = (model or "").strip()
    if not cleaned_key or not cleaned_url or not cleaned_model:
        raise ValueError("api_key、base_url 与 model 均不能为空。")

    client = OpenAI(api_key=cleaned_key, base_url=cleaned_url, timeout=timeout, max_retries=0)
    raw_answerer = make_vlm_answerer(
        client,
        cleaned_model,
        on_usage=_record_openai_usage,
        on_token_getter=lambda: _TOKEN_EMITTER.get(),
        thinking_getter=lambda: _THINKING_MODE.get(),
    )

    def guarded_answerer(messages: list[dict[str, Any]]) -> str:
        """在重试保护边界内执行默认多模态回答器。

        参数：
            messages：多模态消息列表。
        """
        return _call_with_retry(lambda: raw_answerer(messages))

    setattr(guarded_answerer, "_has_retry", True)
    return (
        client,
        make_vlm_planner(client, cleaned_model),
        make_vlm_reflector(client, cleaned_model),
        guarded_answerer,
    )


def create_default_callers_from_env(
    env_file: Path = Path(".env"),
    *,
    timeout: float = 120.0,
) -> tuple[OpenAI, PlannerCaller, ReflectorCaller, AnswerCaller]:
    """仅从 `.env` 读取模型配置并构造默认的 planner、reflector 与 answerer。

    参数：
        env_file：项目 `.env` 配置文件路径，不打印或暴露配置值。
        timeout：OpenAI 客户端单次请求超时时间（秒），默认 120.0。

    返回：
        四元组 `(client, planner, reflector, answerer)`，调用方需负责关闭 `client`。
    """
    api_key, base_url, model = _resolve_vlm_config(env_file)
    return create_callers_from_config(api_key, base_url, model, timeout=timeout)


def build_paper_agent_graph(
    toolchain: PaperToolchain,
    *,
    planner: PlannerCaller,
    reflector: ReflectorCaller,
    answerer: AnswerCaller,
    store: AgentStore | None = None,
) -> Any:
    """使用 LangGraph StateGraph 编译 5 节点可控科研阅读状态机。

    节点流转：
    `plan_and_route` -> (`chitchat`/`clarify` -> `synthesize_answer` | `paper_qa` -> `execute_tools`)
    `execute_tools` -> `reflect_and_decide` -> (`execute_tools` | `synthesize_answer`)
    `synthesize_answer` -> `verify_and_persist` -> `END`

    参数：
        toolchain：绑定单篇论文的受控工具集实例 `PaperToolchain`。
        planner：路由、选区指代消解与复合问题拆解回调。
        reflector：证据充分性反思与补查决策回调。
        answerer：多模态/纯文本回答生成回调。
        store：可选 SQLite 持久化存储；提供时在 `verify_and_persist` 自动落盘消息与运行状态。

    返回：
        已编译的 LangGraph 可执行图对象。
    """

    prefix_cache: dict[str, str] = {}

    def _get_paper_prefix(state: GraphState) -> str:
        """按 paper_id 惰性构造并缓存当前论文的确定性固定前缀。

        参数：
            state：当前 LangGraph 状态字典。
        """
        pid = str(state.get("paper_id") or getattr(toolchain.visual_index, "paper_id", ""))
        if pid not in prefix_cache:
            prefix_cache[pid] = _build_paper_static_prefix(toolchain.document, pid)
        return prefix_cache[pid]

    def plan_and_route(state: GraphState) -> dict[str, Any]:
        """节点 1：执行意图路由、选区/历史指代消解与复合问题拆解。

        参数：
            state：当前 LangGraph 状态字典。
        """
        _emit_status("plan_and_route", "正在理解问题并规划检索路径…")
        question = (state.get("question") or "").strip()
        history = _compact_history(state.get("history") or [], max_messages=8)
        origin_anchor = state.get("origin_anchor")
        t_stage = _LLM_STAGE.set("planner")
        try:
            decision = _invoke_guarded_caller(
                planner,
                {
                    "paper_id": state.get("paper_id", ""),
                    "question": question,
                    "history": history,
                    "origin_anchor": origin_anchor,
                    "paper_static_prefix": _get_paper_prefix(state),
                },
            ) or {}
        finally:
            _LLM_STAGE.reset(t_stage)

        raw_route = str(decision.get("route") or "paper_qa").strip().lower()
        route = raw_route if raw_route in _VALID_ROUTES else "paper_qa"
        raw_complexity = str(decision.get("complexity") or "complex").strip().lower()
        complexity = raw_complexity if raw_complexity in ("simple", "complex") else "complex"
        resolved_question = str(decision.get("resolved_question") or "").strip() or question
        sub_queries = _clean_sub_queries(decision.get("sub_queries"), max_items=2)
        need_visual_ids = _clean_str_list(decision.get("need_visual_ids"))
        need_parent_ids = _filter_parent_ids(decision.get("need_parent_ids"))
        calculations = _clean_str_list(decision.get("calculations"))
        clarify_message = str(decision.get("clarify_message") or "").strip()

        if route == "paper_qa":
            if not sub_queries and not need_visual_ids and not need_parent_ids and not calculations:
                sub_queries = [SubQuery(query=resolved_question)]
        else:
            sub_queries = []
            need_visual_ids = []
            need_parent_ids = []
            calculations = []

        result = {
            "route": route,
            "complexity": complexity,
            "resolved_question": resolved_question,
            "sub_queries": sub_queries,
            "need_visual_ids": need_visual_ids,
            "need_parent_ids": need_parent_ids,
            "pending_calculations": calculations,
            "executed_queries": [],
            "clarify_message": clarify_message,
        }
        # 复杂问题按策略抬高步数与工具额度；对应字段为 0 时保持原行为。
        if complexity == "complex":
            current_budget = toolchain.budget
            target_steps = max(current_budget.max_steps, current_budget.complex_steps)
            target_tools = max(current_budget.max_tool_calls, current_budget.complex_tool_calls)
            if (
                target_steps != current_budget.max_steps
                or target_tools != current_budget.max_tool_calls
            ):
                updated_budget = replace(
                    current_budget,
                    max_steps=target_steps,
                    max_tool_calls=target_tools,
                )
                toolchain.budget = updated_budget
                result["budget"] = updated_budget.to_dict()
        return result

    def execute_tools(state: GraphState) -> dict[str, Any]:
        """节点 2：按优先级受控执行按需读图、确定性计算、父块展开与去重检索。

        参数：
            state：当前 LangGraph 状态字典。
        """
        _emit_status("execute_tools", "正在检索论文证据并按需核查图表…")
        evidence = list(state.get("evidence") or [])
        parent_contexts = list(state.get("parent_contexts") or [])
        available_objects = list(state.get("available_objects") or [])
        inspected_images = list(state.get("inspected_images") or [])
        calculations = list(state.get("calculations") or [])
        executed_queries = list(state.get("executed_queries") or [])
        seen_query_keys = {_normalize_query_key(q) for q in executed_queries}
        before_evidence = len(evidence)
        before_parents = len(parent_contexts)
        before_images = len(inspected_images)
        before_calculations = len(calculations)

        # 优先执行高价值动作（按需看图、确定性复算、父块展开），防止冗余搜索抢光工具额度。
        # 已看过的对象与已展开的父块直接过滤，避免反思器重复请求空耗预算。
        inspected_object_ids = {
            rec.object_id for rec in inspected_images if rec.object_id
        }
        visual_ids = [
            object_id
            for object_id in _clean_str_list(state.get("need_visual_ids"))
            if object_id not in inspected_object_ids
        ]
        if visual_ids and toolchain.remaining_tool_calls > 0:
            vis_res = toolchain.inspect_visual(visual_ids)
            if vis_res.ok:
                inspected_images = _merge_inspected_images(inspected_images, vis_res.inspected)

        for expr in _clean_str_list(state.get("pending_calculations")):
            if toolchain.remaining_tool_calls <= 0:
                break
            calculations.append(toolchain.safe_calculate(expr))

        read_parent_ids = {parent.parent_id for parent in parent_contexts}
        parent_ids = [
            parent_id
            for parent_id in _filter_parent_ids(state.get("need_parent_ids"))
            if parent_id not in read_parent_ids
        ]
        if parent_ids and toolchain.remaining_tool_calls > 0:
            parent_res = toolchain.read_parent_context(parent_ids)
            if parent_res.ok:
                incoming_parents = [
                    replace(p, related_objects=[]) for p in parent_res.parents
                ]
                parent_contexts = _merge_parent_contexts(parent_contexts, incoming_parents)

        # 每步最多执行 2 条不重复查询，避免同义/重复检索空耗预算。
        searches_this_step = 0
        for item in _clean_sub_queries(state.get("sub_queries"), max_items=2):
            if toolchain.remaining_tool_calls <= 0 or searches_this_step >= 2:
                break
            qkey = _sub_query_dedup_key(item)
            if qkey in seen_query_keys:
                continue
            seen_query_keys.add(qkey)
            executed_queries.append(qkey)
            searches_this_step += 1
            res = toolchain.search_paper(item.query, bm25_query=item.bm25_query or None)
            if res.ok:
                evidence = _merge_evidence(evidence, res.context.evidence)
                parent_contexts = _merge_parent_contexts(parent_contexts, res.context.parent_contexts)
                available_objects = _merge_available_objects(
                    available_objects, res.available_objects
                )

        new_items_added = max(
            0,
            (len(evidence) - before_evidence)
            + (len(parent_contexts) - before_parents)
            + (len(inspected_images) - before_images)
            + (len(calculations) - before_calculations),
        )

        return {
            "evidence": evidence,
            "parent_contexts": parent_contexts,
            "available_objects": available_objects,
            "inspected_images": inspected_images,
            "calculations": calculations,
            "executed_queries": executed_queries,
            "tool_traces": list(toolchain.traces),
            "step_count": int(state.get("step_count") or 0) + 1,
            "new_items_added": new_items_added,
            "sub_queries": [],
            "need_visual_ids": [],
            "need_parent_ids": [],
            "pending_calculations": [],
        }

    def reflect_and_decide(state: GraphState) -> dict[str, Any]:
        """节点 3：先执行硬预算熔断，再由反思器判断证据充分性或规划补查动作。

        参数：
            state：当前 LangGraph 状态字典。
        """
        _emit_status("reflect_and_decide", "正在评估证据充分性…")
        budget = RunBudget.from_dict(state.get("budget") or toolchain.budget.to_dict())
        step_count = int(state.get("step_count") or 0)

        # 硬预算护栏优先：步数或工具调用额度耗尽时强制收口，绝不死循环。
        if step_count >= budget.max_steps or toolchain.remaining_tool_calls <= 0:
            return {
                "stop_reason": "budget_reached",
                "sub_queries": [],
                "need_visual_ids": [],
                "need_parent_ids": [],
                "pending_calculations": [],
            }

        # 上一轮没有带来任何新证据/父块/裁图/计算时直接收口，避免反思器重复请求空耗预算。
        new_items_added = int(state.get("new_items_added") or 0)
        has_any_context = bool(
            (state.get("evidence") or [])
            or (state.get("parent_contexts") or [])
            or (state.get("inspected_images") or [])
            or (state.get("calculations") or [])
        )
        if new_items_added == 0 and has_any_context:
            _emit_status("reflect_and_decide", "本轮无新增证据，直接生成回答…")
            return {
                "stop_reason": "no_new_evidence",
                "sub_queries": [],
                "need_visual_ids": [],
                "need_parent_ids": [],
                "pending_calculations": [],
            }

        # 简单概念/图示快问且首轮已取到有效证据时，跳过二次反思 LLM 往返，直接生成回答。
        evidence_list = state.get("evidence") or []
        inspected_list = state.get("inspected_images") or []
        calc_list = state.get("calculations") or []
        has_ok_calc = any(
            item.ok and item.result is not None for item in calc_list
        )
        if (
            state.get("complexity", "complex") == "simple"
            and step_count == 1
            and (bool(evidence_list) or bool(inspected_list) or has_ok_calc)
            and not (state.get("pending_calculations") or [])
        ):
            _emit_status("reflect_and_decide", "证据已充分，直接生成回答…")
            return {
                "stop_reason": "sufficient",
                "sub_queries": [],
                "need_visual_ids": [],
                "need_parent_ids": [],
                "pending_calculations": [],
            }

        evidence_summary = [
            {
                "child_id": item.child_id,
                "kind": item.kind,
                "pdf_pages": item.pages,
                "section": item.section or "",
                "text_preview": (item.text or item.caption_text or "")[:400],
            }
            for item in (state.get("evidence") or [])
        ]
        parent_summary = [
            {
                "parent_id": p.parent_id,
                "pdf_pages": p.pdf_pages,
                "text_preview": (p.text or "")[:400],
                "related_object_ids": [obj.object_id or obj.child_id for obj in p.related_objects],
            }
            for p in (state.get("parent_contexts") or [])
        ]
        inspected_ids = [
            rec.object_id for rec in (state.get("inspected_images") or []) if rec.object_id
        ]
        inspected_set = set(inspected_ids)
        uninspected_visual_objects = [
            obj.to_dict()
            for obj in (state.get("available_objects") or [])
            if obj.object_id not in inspected_set
        ]

        t_stage = _LLM_STAGE.set("reflector")
        try:
            decision = _invoke_guarded_caller(
                reflector,
                {
                    "question": state.get("question", ""),
                    "resolved_question": state.get("resolved_question", ""),
                    "origin_anchor": state.get("origin_anchor"),
                    "step_count": step_count,
                    "budget": budget.to_dict(),
                    "remaining_tool_calls": toolchain.remaining_tool_calls,
                    "remaining_images": toolchain.remaining_images,
                    "executed_queries": list(state.get("executed_queries") or []),
                    "evidence": evidence_summary,
                    "parent_contexts": parent_summary,
                    "uninspected_visual_objects": uninspected_visual_objects,
                    "inspected_image_ids": inspected_ids,
                    "already_read_parent_ids": [
                        parent.parent_id for parent in (state.get("parent_contexts") or [])
                    ],
                    "new_items_added": int(state.get("new_items_added") or 0),
                    "calculations": [item.to_dict() for item in (state.get("calculations") or [])],
                    "paper_static_prefix": _get_paper_prefix(state),
                },
            ) or {}
        finally:
            _LLM_STAGE.reset(t_stage)

        if decision.get("sufficient", True):
            return {
                "stop_reason": "sufficient",
                "sub_queries": [],
                "need_visual_ids": [],
                "need_parent_ids": [],
                "pending_calculations": [],
            }

        seen_query_keys = set(state.get("executed_queries") or [])
        next_queries = [
            item for item in _clean_sub_queries(decision.get("sub_queries"), max_items=2)
            if _sub_query_dedup_key(item) not in seen_query_keys
        ]
        next_visuals = _clean_str_list(decision.get("need_visual_ids"))
        next_parents = _filter_parent_ids(decision.get("need_parent_ids"))
        next_calcs = _clean_str_list(decision.get("calculations"))

        if not next_queries and not next_visuals and not next_parents and not next_calcs:
            return {
                "stop_reason": "no_further_actions",
                "sub_queries": [],
                "need_visual_ids": [],
                "need_parent_ids": [],
                "pending_calculations": [],
            }

        return {
            "stop_reason": "",
            "sub_queries": next_queries,
            "need_visual_ids": next_visuals,
            "need_parent_ids": next_parents,
            "pending_calculations": next_calcs,
        }

    def synthesize_answer(state: GraphState) -> dict[str, Any]:
        """节点 4：按路由执行闲聊直出、澄清直出或论文多模态融合生成。

        参数：
            state：当前 LangGraph 状态字典。
        """
        _emit_status("synthesize_answer", "正在生成回答…")
        route = state.get("route", "paper_qa")
        question = (state.get("question") or "").strip()
        token_cb = _TOKEN_EMITTER.get()

        if route == "clarify":
            clarify_text = (state.get("clarify_message") or "").strip() or _DEFAULT_CLARIFY_MESSAGE
            if token_cb is not None:
                token_cb(clarify_text)
            return {
                "answer": clarify_text,
                "sent_images": [],
                "allowed_citation_ids": [],
                "normalized_context": AnswerContext(),
                "stop_reason": "clarify",
            }

        if route == "chitchat":
            messages: list[dict[str, Any]] = [{"role": "system", "content": _CHITCHAT_SYSTEM_PROMPT}]
            for item in _compact_history(state.get("history") or [], max_messages=6):
                messages.append({"role": item["role"], "content": item["content"]})
            messages.append({"role": "user", "content": question})
            emitted = {"any": False}
            t_stage = _LLM_STAGE.set("chitchat")
            t_think = _THINKING_MODE.set(False)
            try:
                if token_cb is not None:
                    def _track(piece: str) -> None:
                        emitted["any"] = True
                        token_cb(piece)
                    t_tok = _TOKEN_EMITTER.set(_track)
                    try:
                        answer_text = _invoke_guarded_caller(answerer, messages).strip()
                    finally:
                        _TOKEN_EMITTER.reset(t_tok)
                    if not emitted["any"] and answer_text:
                        token_cb(answer_text)
                else:
                    answer_text = _invoke_guarded_caller(answerer, messages).strip()
            finally:
                _THINKING_MODE.reset(t_think)
                _LLM_STAGE.reset(t_stage)
            return {
                "answer": answer_text,
                "sent_images": [],
                "allowed_citation_ids": [],
                "normalized_context": AnswerContext(),
                "stop_reason": "chitchat",
            }

        evidence = list(state.get("evidence") or [])
        parent_contexts = list(state.get("parent_contexts") or [])
        inspected_images = list(state.get("inspected_images") or [])
        calculations = list(state.get("calculations") or [])
        has_ok_calc = any(item.ok and item.result is not None for item in calculations)

        if not evidence and not parent_contexts and not inspected_images and not has_ok_calc:
            if token_cb is not None:
                token_cb(_EMPTY_EVIDENCE_MESSAGE)
            return {
                "answer": _EMPTY_EVIDENCE_MESSAGE,
                "sent_images": [],
                "allowed_citation_ids": [],
                "normalized_context": AnswerContext(),
                "stop_reason": state.get("stop_reason") or "no_evidence",
            }

        paper_prefix = _get_paper_prefix(state)
        thread_id = state.get("thread_id") or ""
        epoch_state = _new_epoch_state(1)
        if store is not None and thread_id:
            try:
                loaded_epoch = store.get_thread_epoch(thread_id)
                if loaded_epoch is not None:
                    epoch_state = loaded_epoch
            except KeyError:
                pass

        prior_seen_img_ids = set(epoch_state.get("seen_image_ids") or [])
        incoming_new_images = sum(
            1
            for rec in inspected_images
            if rec.object_id
            and rec.object_id not in prior_seen_img_ids
            and rec.image_path
        )
        if _should_compact_epoch(epoch_state, incoming_new_images=incoming_new_images):
            _emit_status("synthesize_answer", "正在压缩前序上下文并开启新纪元…")
            epoch_state = compact_thread_epoch(
                epoch_state,
                answerer=answerer,
                paper_static_prefix=paper_prefix,
            )

        delta_context, reused_ids, updated_meta = _build_incremental_context(
            evidence, parent_contexts, inspected_images, epoch_state
        )
        prior_epoch_messages = list(epoch_state.get("messages") or [])
        messages, _, raw_sent_images = _build_paper_qa_messages(
            question=question,
            resolved_question=state.get("resolved_question") or question,
            history=state.get("history") or [],
            origin_anchor=state.get("origin_anchor"),
            normalized_context=delta_context,
            calculations=calculations,
            paper_static_prefix=paper_prefix,
            complexity=state.get("complexity", "complex"),
            reused_citation_ids=reused_ids,
            include_history=not bool(prior_epoch_messages),
            prior_epoch_messages=prior_epoch_messages,
        )
        allowed_ids = list(updated_meta["allowed_ids"])
        emitted = {"any": False}
        want_thinking = state.get("complexity", "complex") == "complex"
        t_stage = _LLM_STAGE.set("answerer")
        t_think = _THINKING_MODE.set(want_thinking)
        try:
            if token_cb is not None:
                def _track_qa(piece: str) -> None:
                    emitted["any"] = True
                    token_cb(piece)
                t_tok = _TOKEN_EMITTER.set(_track_qa)
                try:
                    answer_text = _invoke_guarded_caller(answerer, messages).strip()
                finally:
                    _TOKEN_EMITTER.reset(t_tok)
                if not emitted["any"] and answer_text:
                    token_cb(answer_text)
            else:
                answer_text = _invoke_guarded_caller(answerer, messages).strip()
        finally:
            _THINKING_MODE.reset(t_think)
            _LLM_STAGE.reset(t_stage)

        user_text = str(messages[-1]["content"][0]["text"])
        user_images = [
            {"label": img.label, "path": img.path}
            for img in raw_sent_images
            if img.path
        ]
        next_seen_images = sorted(
            set(updated_meta["seen_image_ids"])
            | {img.object_id for img in raw_sent_images if img.object_id}
        )
        next_epoch_messages = list(prior_epoch_messages)
        next_epoch_messages.append({"role": "user", "text": user_text, "images": user_images})
        next_epoch_messages.append({"role": "assistant", "text": answer_text, "images": []})
        next_epoch_state = {
            "epoch_index": int(epoch_state.get("epoch_index") or 1),
            "turns": int(epoch_state.get("turns") or 0) + 1,
            "image_count": int(epoch_state.get("image_count") or 0) + len(user_images),
            "last_prompt_tokens": int(epoch_state.get("last_prompt_tokens") or 0),
            "next_e_index": updated_meta["next_e_index"],
            "next_r_index": updated_meta["next_r_index"],
            "summary": str(epoch_state.get("summary") or ""),
            "seen_evidence": updated_meta["seen_evidence"],
            "seen_related": updated_meta["seen_related"],
            "seen_image_ids": next_seen_images,
            "citation_targets": updated_meta["citation_targets"],
            "messages": next_epoch_messages,
        }
        return {
            "answer": answer_text,
            "sent_images": list(raw_sent_images),
            "allowed_citation_ids": allowed_ids,
            "normalized_context": delta_context,
            "epoch_state": next_epoch_state,
            "epoch_citation_targets": updated_meta["citation_targets"],
            "stop_reason": state.get("stop_reason") or "sufficient",
        }

    def verify_and_persist(state: GraphState) -> dict[str, Any]:
        """节点 5：对论文问答结果执行引用硬校验、生成 0–1000 回指坐标并写入 SQLite。

        参数：
            state：当前 LangGraph 状态字典。
        """
        route = state.get("route", "paper_qa")
        answer = state.get("answer") or ""
        sent_images: list[SentImage] = list(state.get("sent_images") or [])
        tool_traces: list[ToolTrace] = list(state.get("tool_traces") or toolchain.traces)

        if route == "paper_qa":
            allowed_ids = list(state.get("allowed_citation_ids") or [])
            citations = verify_citations(answer, allowed_ids)
            epoch_targets = state.get("epoch_citation_targets") or {}
            if epoch_targets:
                citation_targets = {
                    cid: epoch_targets[cid]
                    for cid in citations.valid
                    if cid in epoch_targets
                }
            else:
                normalized_context = state.get("normalized_context") or AnswerContext()
                citation_targets = build_citation_targets(
                    normalized_context, citation_ids=citations.valid
                )
        else:
            citations = CitationCheck()
            citation_targets = {}

        thread_id = state.get("thread_id") or ""
        run_id = state.get("run_id") or ""
        usage_snapshot = _snapshot_usage()
        if store is not None and thread_id and run_id:
            store.append_message(
                thread_id,
                "assistant",
                answer,
                run_id=run_id,
                citation_targets=citation_targets,
            )
            store.finish_run(
                run_id,
                status="completed",
                resolved_question=state.get("resolved_question") or state.get("question", ""),
                # 落盘边界统一转为纯字典，SQLite 侧只处理 JSON 可序列化数据。
                trace=[item.to_dict() for item in tool_traces],
                sent_images=[img.to_dict(include_label=False) for img in sent_images],
                usage=usage_snapshot,
            )
            if route == "paper_qa" and state.get("epoch_state"):
                ep = dict(state["epoch_state"])
                ep["last_prompt_tokens"] = int(usage_snapshot.get("answer_prompt_tokens") or 0)
                store.save_thread_epoch(thread_id, ep)

        return {
            "citations": citations,
            "citation_targets": citation_targets,
            "tool_traces": tool_traces,
        }

    def _route_after_plan(state: GraphState) -> str:
        """规划节点后的条件边路由：paper_qa 进入工具执行，其余直出生成。

        参数：
            state：当前 LangGraph 状态字典。
        """
        return "execute_tools" if state.get("route") == "paper_qa" else "synthesize_answer"

    def _route_after_reflect(state: GraphState) -> str:
        """反思节点后的条件边路由：已有停止原因则生成回答，否则回到工具执行。

        参数：
            state：当前 LangGraph 状态字典。
        """
        return "synthesize_answer" if state.get("stop_reason") else "execute_tools"

    builder = StateGraph(GraphState)
    builder.add_node("plan_and_route", plan_and_route)
    builder.add_node("execute_tools", execute_tools)
    builder.add_node("reflect_and_decide", reflect_and_decide)
    builder.add_node("synthesize_answer", synthesize_answer)
    builder.add_node("verify_and_persist", verify_and_persist)

    builder.add_edge(START, "plan_and_route")
    builder.add_conditional_edges(
        "plan_and_route",
        _route_after_plan,
        {
            "execute_tools": "execute_tools",
            "synthesize_answer": "synthesize_answer",
        },
    )
    builder.add_edge("execute_tools", "reflect_and_decide")
    builder.add_conditional_edges(
        "reflect_and_decide",
        _route_after_reflect,
        {
            "execute_tools": "execute_tools",
            "synthesize_answer": "synthesize_answer",
        },
    )
    builder.add_edge("synthesize_answer", "verify_and_persist")
    builder.add_edge("verify_and_persist", END)

    return builder.compile()


def run_paper_agent(
    *,
    paper_id: str,
    thread_id: str,
    question: str,
    toolchain: PaperToolchain,
    planner: PlannerCaller,
    reflector: ReflectorCaller,
    answerer: AnswerCaller,
    store: AgentStore | None = None,
    origin_anchor: SelectionAnchor | dict[str, Any] | None = None,
    history: list[dict[str, Any]] | None = None,
    budget: RunBudget | None = None,
    run_id: str | None = None,
) -> dict[str, Any]:
    """执行单轮科研阅读 Agent 状态机，并在异常时将 SQLite 运行状态可靠标为 failed。

    参数：
        paper_id：当前论文标识。
        thread_id：目标会话 ID。
        question：用户本轮自然语言提问，不得为空。
        toolchain：绑定同篇论文的 `PaperToolchain` 实例。
        planner：意图路由与查询规划回调。
        reflector：证据充分性反思回调。
        answerer：回答生成回调。
        store：可选 SQLite 持久化存储；提供时自动登记 `start_run`、写入 user/assistant 消息并收口状态。
        origin_anchor：可选选区锚点（`SelectionAnchor` 或字典），用于消解指代。
        history：可选近期会话历史；省略且提供 `store` 时自动从数据库加载。
        budget：可选单轮预算配置；省略时默认复用 `toolchain.budget`。
        run_id：可选自定义运行 ID；省略时自动生成。

    返回：
        包含 `run_id`、`thread_id`、`route`、`resolved_question`、`answer`、`citations`、
        `citation_targets`、`sent_images`、`tool_traces`、`step_count`、`stop_reason` 的完整结果字典。
    """
    cleaned_question = (question or "").strip()
    if not cleaned_question:
        raise ValueError("问题不能为空。")

    anchor_dict = (
        origin_anchor.to_dict()
        if isinstance(origin_anchor, SelectionAnchor)
        else (dict(origin_anchor) if isinstance(origin_anchor, dict) else None)
    )
    effective_budget = budget if budget is not None else toolchain.budget

    prior_history = list(history) if history is not None else (
        store.get_thread_history(thread_id) if store is not None else []
    )

    active_run_id = run_id or ""
    if store is not None:
        run_record = store.start_run(thread_id, cleaned_question, run_id=run_id)
        active_run_id = run_record["run_id"]
        store.append_message(thread_id, "user", cleaned_question, run_id=active_run_id)

    graph = build_paper_agent_graph(
        toolchain,
        planner=planner,
        reflector=reflector,
        answerer=answerer,
        store=store,
    )

    initial_state: GraphState = {
        "paper_id": paper_id,
        "thread_id": thread_id,
        "run_id": active_run_id,
        "question": cleaned_question,
        "resolved_question": cleaned_question,
        "origin_anchor": anchor_dict,
        "history": prior_history,
        "route": "paper_qa",
        "complexity": "complex",
        "sub_queries": [],
        "need_visual_ids": [],
        "need_parent_ids": [],
        "pending_calculations": [],
        "evidence": [],
        "parent_contexts": [],
        "available_objects": [],
        "inspected_images": [],
        "calculations": [],
        "tool_traces": [],
        "step_count": 0,
        "budget": effective_budget.to_dict(),
        "answer": "",
        "citations": CitationCheck(),
        "citation_targets": {},
        "sent_images": [],
        "allowed_citation_ids": [],
        "stop_reason": "",
    }

    usage_acc: dict[str, Any] = {
        "_started_at": time.perf_counter(),
        "llm_calls": 0,
        "prompt_tokens": 0,
        "completion_tokens": 0,
        "total_tokens": 0,
        "cached_tokens": 0,
        "answer_prompt_tokens": 0,
        "calls": [],
    }
    usage_token = _USAGE_ACCUMULATOR.set(usage_acc)
    try:
        try:
            final_state = graph.invoke(initial_state)
        except Exception as exc:
            usage_snapshot = _snapshot_usage()
            if store is not None and active_run_id:
                try:
                    current = store.get_run(active_run_id)
                    if current["status"] == "running":
                        store.finish_run(
                            active_run_id,
                            status="failed",
                            trace=[t.to_dict() for t in toolchain.traces],
                            usage=usage_snapshot,
                            error=f"{type(exc).__name__}: {exc}",
                        )
                except Exception:
                    pass
            raise
        usage_snapshot = _snapshot_usage()
    finally:
        _USAGE_ACCUMULATOR.reset(usage_token)

    # 对外结果字典是 CLI 与 HTTP 的序列化边界，统一在此处把 dataclass 投影为纯字典。
    citations_result: CitationCheck = final_state.get("citations") or CitationCheck()
    sent_images_result: list[SentImage] = final_state.get("sent_images") or []
    tool_traces_result: list[ToolTrace] = final_state.get("tool_traces") or []

    return {
        "paper_id": paper_id,
        "thread_id": thread_id,
        "run_id": active_run_id,
        "route": final_state.get("route", "paper_qa"),
        "complexity": final_state.get("complexity", "complex"),
        "question": cleaned_question,
        "resolved_question": final_state.get("resolved_question", cleaned_question),
        "answer": final_state.get("answer", ""),
        "citations": citations_result.to_dict(),
        "citation_targets": final_state.get("citation_targets", {}),
        "sent_images": [img.to_dict(include_label=False) for img in sent_images_result],
        "tool_traces": [item.to_dict() for item in tool_traces_result],
        "step_count": final_state.get("step_count", 0),
        "stop_reason": final_state.get("stop_reason", ""),
        "budget": dict(final_state.get("budget") or effective_budget.to_dict()),
        "usage": usage_snapshot,
    }

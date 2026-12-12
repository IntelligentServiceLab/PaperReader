"""PPT 跨任务自进化引擎（v3.2 Phase 0：版本化配置 + 显式场景 + 全局 Token 总预算 + 按源拆分保守归因）。"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
import json
import math
import re
from typing import Any, Literal

from openai import OpenAI

from ..llm_compat import create_chat_completion_compat
from .graph import _parse_json_object
from .ppt_builder import STATIC_CHECK_DIMENSIONS
from .store import AgentStore

ExtractorCaller = Callable[[dict[str, Any]], dict[str, Any]]
ReconcilerCaller = Callable[[dict[str, Any]], dict[str, Any]]
ConsolidatorCaller = Callable[[dict[str, Any]], dict[str, Any]]
FeedbackAttributorCaller = Callable[[dict[str, Any]], dict[str, Any]]
BenchmarkRunner = Callable[[dict[str, Any], str], dict[str, Any]]


@dataclass(frozen=True)
class EvolutionConfig:
    """v3.2 集中配置：收口全部控容与归因阈值，杜绝魔法数字散落。"""

    config_version: str = "v3.2"
    max_rule_tokens: int = 1200
    token_warn_ratio: float = 0.8
    soft_rule_limit: int = 15
    max_pinned: int = 6
    trial_floor: int = 5
    merge_discount: float = 0.8


CATEGORY_ORDER: tuple[Literal["layout", "content", "style", "visual"], ...] = (
    "layout",
    "content",
    "style",
    "visual",
)
_VALID_CATEGORIES = set(CATEGORY_ORDER)
_VALID_SOURCES = ("static_check", "vlm_critique", "user_feedback", "manual")
_VALID_RECONCILE_ACTIONS = ("ADD", "UPDATE", "DELETE", "NOOP")

# 严格收紧的 5 个标准场景枚举，未命中一律回落 "general"，不造新 slug
STANDARD_SCENE_TAGS: tuple[str, ...] = (
    "general",
    "group_meeting",
    "thesis_defense",
    "conference_talk",
    "course_presentation",
)

_SCENE_TAG_ALIASES: dict[str, str] = {
    "general": "general",
    "通用": "general",
    "所有": "general",
    "全部": "general",
    "默认": "general",
    "所有场景": "general",
    "group_meeting": "group_meeting",
    "学术组会": "group_meeting",
    "组会": "group_meeting",
    "课题组会": "group_meeting",
    "组会汇报": "group_meeting",
    "周会": "group_meeting",
    "thesis_defense": "thesis_defense",
    "论文答辩": "thesis_defense",
    "答辩": "thesis_defense",
    "毕业答辩": "thesis_defense",
    "开题答辩": "thesis_defense",
    "中期答辩": "thesis_defense",
    "conference_talk": "conference_talk",
    "会议报告": "conference_talk",
    "学术会议": "conference_talk",
    "会议汇报": "conference_talk",
    "口头报告": "conference_talk",
    "course_presentation": "course_presentation",
    "课程展示": "course_presentation",
    "课程汇报": "course_presentation",
    "课堂展示": "course_presentation",
    "课堂汇报": "course_presentation",
    "课程报告": "course_presentation",
}

_EXPLICIT_SCENE_KEYWORDS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("group_meeting", ("学术组会", "课题组会", "组会汇报", "组会", "周会", "group_meeting")),
    ("thesis_defense", ("论文答辩", "毕业答辩", "开题答辩", "中期答辩", "答辩", "thesis_defense")),
    ("conference_talk", ("学术会议", "会议报告", "会议汇报", "口头报告", "conference_talk")),
    ("course_presentation", ("课程汇报", "课程展示", "课堂展示", "课堂汇报", "课程报告", "course_presentation")),
)

_ISSUE_CODE_TO_DIM: dict[str, str] = {
    "empty_deck": "layout",
    "missing_title": "layout",
    "title_too_long": "layout",
    "too_many_bullets": "layout",
    "empty_content": "content",
    "bullet_too_long": "content",
    "dense_slide": "content",
    "missing_speaker_notes": "content",
    "missing_image": "visual",
}

# 静态内核（人工维护，绝不随自进化自动改写，保证基础协议永不漂移）
PPT_CORE_SKILL_PROMPT = (
    "【静态内核：科研论文 PPT 生成协议】\n"
    "你正在为科研论文阅读工作台规划一份 16:9 学术汇报 PPT。\n"
    "1. 可用受控版式（仅限以下 5 种）：\n"
    "   - cover：封面页（title, subtitle）\n"
    "   - agenda：目录页（title, bullets 最多 6 条）\n"
    "   - text_image：左文右图（title, bullets 最多 4 条, image_object_id, image_caption）\n"
    "   - two_column：双栏对比（title, left_title, left_bullets, right_title, right_bullets）\n"
    "   - summary：结论/总结页（title, takeaway, bullets 最多 5 条）\n"
    "2. 可选配色主题：academic_navy（深蓝学术）、minimal_slate（极简灰绿）、warm_sand（暖色人文）。\n"
    "3. 事实约束：所有数据、指标、公式与图片 image_object_id 必须严格来自提供的论文素材，严禁编造。\n"
    "4. 每页必须提供口语化、自然流畅的逐页演讲备注（speaker_notes）。"
)

_EXTRACTOR_SYSTEM_PROMPT = (
    "【阶段 1：原子规则提炼（Extract）】\n"
    "你会收到本次 PPT 生成的汇报场景（scenes / audience）、质检报告（check_report）与用户反馈（user_feedback）。\n"
    "请仅负责提炼 0~3 条**跨任务可复用**的原子级改进规则（剥离具体论文标题、指标名等特例），不要考虑去重。\n"
    "严格输出 JSON：\n"
    "{\n"
    "  \"candidates\": [\n"
    "    {\n"
    "      \"category\": \"layout\" | \"content\" | \"style\" | \"visual\",\n"
    "      \"scene_tags\": [\"general\" | \"group_meeting\" | \"thesis_defense\" | \"conference_talk\" | \"course_presentation\"],\n"
    "      \"condition\": \"适用条件说明（如：左文右图版式 / 所有内容页）\",\n"
    "      \"instruction\": \"一条具体、可验证的执行约束（15~60字）\",\n"
    "      \"source\": \"user_feedback\" | \"static_check\" | \"vlm_critique\",\n"
    "      \"reason\": \"简短说明提炼依据\"\n"
    "    }\n"
    "  ]\n"
    "}\n"
    "scene_tags 铁律：默认一律填 [\"general\"]，仅当规则**明确绑定**特定汇报场景（如答辩必须列导师信息）时才填具体场景枚举。"
)

_RECONCILER_SYSTEM_PROMPT = (
    "【阶段 3：规则语义裁决（Reconcile — ADD / UPDATE / DELETE / NOOP）】\n"
    "你会收到一条新提炼的候选规则（candidate），以及从规则库召回的语义最相近的已有规则列表（related_rules）。\n"
    "请仔细比较语义、数值阈值、否定极性与 scene_tags/condition，输出唯一裁决 JSON：\n"
    "{\n"
    "  \"action\": \"ADD\" | \"UPDATE\" | \"DELETE\" | \"NOOP\",\n"
    "  \"target_rule_id\": \"UPDATE / DELETE / NOOP 时必须填命中的已有 rule_id，ADD 时留空\",\n"
    "  \"merged_instruction\": \"仅 UPDATE 时可填融合/收紧后的最终规则表述，否则留空\",\n"
    "  \"reason\": \"简短解释裁决原因\"\n"
    "}\n"
    "裁决铁律：\n"
    "- 语义完全等价、场景兼容且阈值/极性一致 -> NOOP（强化已有规则，不重复建）；\n"
    "- 同主题但收紧了数值（如 ≤4条 改为 ≤3条）或更换了偏好（如深蓝改暖色）-> UPDATE（指向被替换的旧规则）；\n"
    "- 明确废除某条旧规则且无新替代规则 -> DELETE；\n"
    "- 适用场景（scene_tags / condition）不同或完全是新维度要求 -> ADD。"
)

_CONSOLIDATOR_SYSTEM_PROMPT = (
    "【睡眠整理：规则库压缩控容（Consolidate - Phase 1 只读预览）】\n"
    "你会收到离线诊断报告（包含全部 active 规则、分布统计、contextual 低效规则 low_performers、\n"
    "Graduate to Code 下沉建议与 pinned 审查建议）。\n"
    "请严格输出 JSON 格式的压缩控容提案：\n"
    "{\n"
    "  \"retire_rule_ids\": [\"建议淘汰的 contextual 低效 rule_id，严禁包含 pinned，严禁与 merge_groups 源规则重叠\"],\n"
    "  \"demote_rule_ids\": [\"建议从 pinned 降级为 contextual 的 rule_id\"],\n"
    "  \"merge_groups\": [\n"
    "    {\n"
    "      \"source_rule_ids\": [\"被合并的 2 条及以上同场景规则 ID（禁止将 general 与专属场景混并）\"],\n"
    "      \"category\": \"layout\" | \"content\" | \"style\" | \"visual\",\n"
    "      \"condition\": \"合并后的适用条件\",\n"
    "      \"instruction\": \"精简后的上位规则表述\"\n"
    "    }\n"
    "  ],\n"
    "  \"change_summary\": \"一句话说明本次睡眠整理的变更\"\n"
    "}"
)

_FEEDBACK_ATTRIBUTOR_SYSTEM_PROMPT = (
    "【轻量负反馈归因助手（只读建议，绝不自动记分）】\n"
    "你会收到用户的负面反馈（user_feedback）与本次生成实际注入的规则列表（injected_rules）。\n"
    "请从中找出最可能引发该问题的 1~3 条规则，输出 JSON：\n"
    "{\n"
    "  \"suspected_rules\": [\n"
    "    {\"rule_id\": \"必须来自 injected_rules\", \"reason\": \"简短说明为什么这条规则可能导致了该反馈\"}\n"
    "  ]\n"
    "}\n"
    "若没有任何一条已注入规则与用户反馈相关，返回 {\"suspected_rules\": []}。"
)

_STATIC_ISSUE_RULE_TEMPLATES: dict[str, tuple[Literal["layout", "content", "style", "visual"], str, str]] = {
    "too_many_bullets": (
        "layout",
        "内容页与双栏页",
        "严格控制单页/单栏要点不超过 3~4 条，宁可拆分成两页也不要在一页塞满要点。",
    ),
    "bullet_too_long": (
        "content",
        "所有要点列表",
        "单条要点控制在 30 字以内，只保留核心动词与量化结论，细节移入逐页讲稿（speaker_notes）。",
    ),
    "dense_slide": (
        "content",
        "所有正文内容页",
        "单页正文总字数控制在 140 字以内，保持充足留白，避免把论文段落直接粘贴到页面上。",
    ),
    "title_too_long": (
        "layout",
        "所有内容页标题",
        "单页标题控制在 22 字以内，用一句凝练的结论式短语概括本页核心观点。",
    ),
    "missing_image": (
        "visual",
        "text_image 左文右图版式",
        "仅当论文素材中存在真实可用的图表 object_id 时才选用 text_image 版式，否则改用 two_column 或 summary。",
    ),
}

_GENERIC_CONDITIONS = {"", "所有", "通用", "全部", "所有场景", "所有页面", "所有内容页", "默认"}
_NEGATION_PATTERN = re.compile(r"(不要|不能|不可|禁止|严禁|避免|切勿|勿|不得|非|不)")
_NUMBER_PATTERN = re.compile(r"\d+(?:\.\d+)?")
_IDENT_PATTERN = re.compile(r"[a-zA-Z][a-zA-Z0-9_-]{2,}")


# ----------------------------------------------------------------------
# 0. 严格 5 场景枚举、Token 估算与基础工具
# ----------------------------------------------------------------------


def normalize_scene_tag(raw: str | None) -> str:
    """将任意场景描述严格映射到 5 个标准场景枚举，未命中一律回落 `"general"`，不造新 slug。"""
    text = (raw or "").strip()
    if not text:
        return "general"
    key = re.sub(r"\s+", "_", text).casefold()
    if key in _SCENE_TAG_ALIASES:
        return _SCENE_TAG_ALIASES[key]
    compact = re.sub(r"\s+", "", text).casefold()
    if compact in _SCENE_TAG_ALIASES:
        return _SCENE_TAG_ALIASES[compact]
    for std_tag, keywords in _EXPLICIT_SCENE_KEYWORDS:
        if any(kw in compact for kw in keywords):
            return std_tag
    return "general"


def normalize_scene_tags(raw_tags: Any, *, default_general: bool = True) -> list[str]:
    """将规则或查询的场景标签列表归一化为标准枚举列表；若含 `"general"` 则收敛为 `["general"]`。"""
    if isinstance(raw_tags, str):
        items = [raw_tags]
    elif isinstance(raw_tags, (list, tuple, set)):
        items = list(raw_tags)
    else:
        items = []

    normalized: list[str] = []
    for item in items:
        if not isinstance(item, str) or not item.strip():
            continue
        tag = normalize_scene_tag(item)
        if tag not in normalized:
            normalized.append(tag)

    if not normalized:
        return ["general"] if default_general else []
    if "general" in normalized:
        return ["general"]
    return normalized


def resolve_query_scenes(
    *,
    scenes: list[str] | None = None,
    audience: str = "",
) -> list[str]:
    """解析本次生成的显式多选场景列表；`scenes` 为空时才用 `audience` 兜底映射。"""
    if scenes:
        mapped: list[str] = []
        for item in scenes:
            if not isinstance(item, str) or not item.strip():
                continue
            tag = normalize_scene_tag(item)
            if tag not in mapped:
                mapped.append(tag)
        if mapped:
            return mapped
    return [normalize_scene_tag(audience)]


def estimate_rule_tokens(rule: dict[str, Any]) -> int:
    """确定性估算单条规则渲染后占用的 Token 数（中文按 1.0，ASCII 按 0.35，附加列表前缀开销）。"""
    cond = str(rule.get("condition") or "").strip()
    inst = str(rule.get("instruction") or "").strip()
    line = f"- （适用：{cond}）{inst}" if cond else f"- {inst}"
    cjk = sum(1 for ch in line if ord(ch) >= 128)
    ascii_chars = len(line) - cjk
    return max(1, int(math.ceil(cjk * 1.0 + ascii_chars * 0.35))) + 4


def _infer_explicit_scene_tags(text: str) -> list[str]:
    """仅当文本明确提及特定汇报场景关键词时才返回专属场景标签，否则默认返回 `["general"]`。"""
    compact = re.sub(r"\s+", "", text or "").casefold()
    matched: list[str] = []
    for std_tag, keywords in _EXPLICIT_SCENE_KEYWORDS:
        if any(kw in compact for kw in keywords):
            matched.append(std_tag)
    return matched if matched else ["general"]


def _normalize_text(text: str) -> str:
    cleaned = re.sub(r"[\s，。、；：！？,.!?;:（）()【】\[\]\"'“”‘’\-]+", "", text or "")
    return cleaned.casefold()


def _char_bigrams(text: str) -> set[str]:
    norm = _normalize_text(text)
    if len(norm) <= 1:
        return {norm} if norm else set()
    return {norm[i : i + 2] for i in range(len(norm) - 1)}


def _text_similarity(a: str, b: str) -> float:
    na, nb = _normalize_text(a), _normalize_text(b)
    if not na or not nb:
        return 0.0
    if na == nb:
        return 1.0
    sa, sb = _char_bigrams(na), _char_bigrams(nb)
    union = sa | sb
    return len(sa & sb) / len(union) if union else 0.0


def _extract_semantic_guards(text: str) -> tuple[tuple[str, ...], tuple[str, ...], tuple[str, ...]]:
    """提取数字、英文标识符与否定词锚点，防止字符相似度误杀改参数/极性反转规则。"""
    raw = text or ""
    numbers = tuple(_NUMBER_PATTERN.findall(raw))
    idents = tuple(m.casefold() for m in _IDENT_PATTERN.findall(raw))
    negations = tuple(_NEGATION_PATTERN.findall(raw))
    return numbers, idents, negations


def _conditions_compatible(cond_a: str, cond_b: str) -> bool:
    na, nb = _normalize_text(cond_a), _normalize_text(cond_b)
    if na == nb:
        return True
    if na in _GENERIC_CONDITIONS or nb in _GENERIC_CONDITIONS:
        return True
    return na in nb or nb in na


def _scene_tags_compatible(tags_a: list[str], tags_b: list[str]) -> bool:
    sa = set(normalize_scene_tags(tags_a))
    sb = set(normalize_scene_tags(tags_b))
    if "general" in sa and "general" in sb:
        return True
    if "general" in sa or "general" in sb:
        return False
    return bool(sa & sb)


def _cosine_similarity(vec_a: list[float], vec_b: list[float]) -> float:
    if not vec_a or not vec_b or len(vec_a) != len(vec_b):
        return 0.0
    dot = sum(a * b for a, b in zip(vec_a, vec_b))
    norm_a = math.sqrt(sum(a * a for a in vec_a))
    norm_b = math.sqrt(sum(b * b for b in vec_b))
    if norm_a == 0.0 or norm_b == 0.0:
        return 0.0
    return dot / (norm_a * norm_b)


def _rule_embed_text(rule: dict[str, Any]) -> str:
    tags = ",".join(normalize_scene_tags(rule.get("scene_tags")))
    return f"[{rule.get('category', '')}][{tags}]({rule.get('condition', '')}) {rule.get('instruction', '')}".strip()


def _embed_text(embedder: Any, text: str) -> list[float]:
    if hasattr(embedder, "embed_query"):
        return [float(x) for x in embedder.embed_query(text)]
    if callable(embedder):
        return [float(x) for x in embedder(text)]
    raise TypeError("embedder 必须提供 embed_query(str) 方法或本身为可调用对象。")


# ----------------------------------------------------------------------
# 1. 线上编译：纯只读、零打分、显式多选场景、全局 Token 总预算、裁切/渲染解耦
# ----------------------------------------------------------------------


def compile_ppt_rules_prompt(
    store: AgentStore,
    *,
    scenes: list[str] | None = None,
    audience: str = "",
    config: EvolutionConfig | None = None,
) -> dict[str, Any]:
    """纯只读、零打分的确定性全量编译（v3.2）。

    特性：
    - 优先接收显式多选场景列表 `scenes`，匹配“任一场景命中或含 general”；仅 `scenes` 为空时用 `audience` 兜底；
    - 常态（`matched_tokens <= config.max_rule_tokens`）100% 全量加载；
    - `active >= soft_rule_limit`、`pinned > max_pinned` 或 `matched_tokens > max_rule_tokens * token_warn_ratio`
      返回 `consolidation_recommended = True`；
    - 仅超全局 `max_rule_tokens` 时按 `keep_priority = (pinned, injected_count < trial_floor, updated_at)`
      截断至装满预算，并返回 `truncated_rule_ids` 与 `consolidation_required = True`；
    - 裁切顺序与渲染顺序解耦：最终选中规则一律按 `(tier, CATEGORY_ORDER, created_at ASC, rule_id ASC)` 渲染，
      保障 Prompt Prefix Cache 稳定。
    """
    cfg = config or EvolutionConfig()
    active_scenes = resolve_query_scenes(scenes=scenes, audience=audience)
    active_scene_set = set(active_scenes)

    all_active = store.list_ppt_rules(status="active")
    all_pinned_count = sum(1 for r in all_active if r.get("tier") == "pinned")

    matched = [
        r for r in all_active
        if (
            "general" in normalize_scene_tags(r.get("scene_tags"))
            or bool(set(normalize_scene_tags(r.get("scene_tags"))) & active_scene_set)
        )
    ]

    rule_tokens = {r["rule_id"]: estimate_rule_tokens(r) for r in matched}
    matched_tokens = sum(rule_tokens.values())

    consolidation_recommended = (
        (len(all_active) >= cfg.soft_rule_limit)
        or (all_pinned_count > cfg.max_pinned)
        or (matched_tokens > cfg.max_rule_tokens * cfg.token_warn_ratio)
    )

    truncated_rule_ids: list[str] = []
    consolidation_required = False
    used_tokens = matched_tokens

    if matched_tokens > cfg.max_rule_tokens:
        consolidation_required = True
        ranked = sorted(
            matched,
            key=lambda r: (
                1 if r.get("tier") == "pinned" else 0,
                1 if int(r.get("injected_count") or 0) < cfg.trial_floor else 0,
                str(r.get("updated_at") or ""),
                str(r.get("rule_id") or ""),
            ),
            reverse=True,
        )
        selected: list[dict[str, Any]] = []
        used_tokens = 0
        for idx, rule in enumerate(ranked):
            tok = rule_tokens[rule["rule_id"]]
            if used_tokens + tok <= cfg.max_rule_tokens:
                selected.append(rule)
                used_tokens += tok
            else:
                # 严格按优先级截断，防止低优先级短规则越过被截断的高优先级规则
                truncated_rule_ids = [r["rule_id"] for r in ranked[idx:]]
                break
    else:
        selected = list(matched)

    # 渲染顺序与裁切顺序解耦：始终按 (tier, 固定 category, created_at ASC, rule_id ASC) 拼接保 Prefix Cache
    cat_rank = {cat: idx for idx, cat in enumerate(CATEGORY_ORDER)}
    ordered = sorted(
        selected,
        key=lambda r: (
            0 if r.get("tier") == "pinned" else 1,
            cat_rank.get(str(r.get("category") or "content"), 99),
            str(r.get("created_at") or ""),
            str(r.get("rule_id") or ""),
        ),
    )

    latest_ver = store.get_latest_ppt_rule_version()
    cat_labels = {
        "layout": "版式与篇幅",
        "content": "内容密度与表达",
        "style": "风格与配色",
        "visual": "图表与视觉",
    }
    scenes_label = ",".join(active_scenes)

    if not ordered:
        prompt_block = (
            f"【已采纳的进化规则（v{latest_ver['version']} | 场景：{scenes_label}）】\n"
            "暂无额外自定义进化规则，严格遵循上述静态内核即可。"
        )
    else:
        lines = [
            f"【已采纳的进化规则（v{latest_ver['version']} | 场景：{scenes_label} | 共 {len(ordered)} 条，请严格遵守）】"
        ]
        for tier_key, tier_title in (("pinned", "核心硬偏好（Pinned）"), ("contextual", "常规与场景规则（Contextual）")):
            tier_rules = [r for r in ordered if r.get("tier") == tier_key]
            if not tier_rules:
                continue
            lines.append(f"## {tier_title}")
            for cat in CATEGORY_ORDER:
                cat_rules = [r for r in tier_rules if r.get("category") == cat]
                if not cat_rules:
                    continue
                lines.append(f"### {cat_labels[cat]}")
                for r in cat_rules:
                    cond_part = f"（适用：{r['condition']}）" if r.get("condition") else ""
                    lines.append(f"- {cond_part}{r['instruction']}")
        prompt_block = "\n".join(lines)

    return {
        "config_version": cfg.config_version,
        "version": int(latest_ver["version"]),
        "scenes": active_scenes,
        "rule_ids": [r["rule_id"] for r in ordered],
        "rules": ordered,
        "total_tokens": used_tokens,
        "matched_tokens": matched_tokens,
        "max_rule_tokens": cfg.max_rule_tokens,
        "truncated_rule_ids": truncated_rule_ids,
        "consolidation_recommended": consolidation_recommended,
        "consolidation_required": consolidation_required,
        "prompt_block": prompt_block,
        "full_system_prompt": f"{PPT_CORE_SKILL_PROMPT}\n\n{prompt_block}",
    }


def start_ppt_generation(
    store: AgentStore,
    *,
    paper_id: str,
    title: str = "",
    scenes: list[str] | None = None,
    audience: str = "学术组会",
    config: EvolutionConfig | None = None,
    run_id: str | None = None,
) -> dict[str, Any]:
    """PPT 生成统一启动接线：纯只读编译 → 建 `ppt_runs`（记录 scenes_json）→ 原子落盘 `ppt_run_injections`。"""
    compiled = compile_ppt_rules_prompt(store, scenes=scenes, audience=audience, config=config)
    run = store.create_ppt_run(
        paper_id,
        title=title,
        audience=audience,
        scenes=compiled["scenes"],
        rule_version=compiled["version"],
        run_id=run_id,
    )
    injections = store.record_ppt_run_injections(run["run_id"], compiled["rules"])
    return {
        "run": run,
        "compiled": compiled,
        "injections": injections,
        "injected_rule_ids": [inj["rule_id"] for inj in injections],
    }


# ----------------------------------------------------------------------
# 2. 按证据源物理拆分的保守幂等归因（绝不混入、绝不改 updated_at）
# ----------------------------------------------------------------------


def record_static_check_outcome(
    store: AgentStore,
    *,
    run_id: str,
    check_report: dict[str, Any],
) -> dict[str, Any]:
    """保守静态质检归因：仅零缺陷维度（layout/content/visual）已注入规则记 `static_clean` (+1)，style 永不加分，报错不记有害。"""
    injections = store.list_ppt_run_injections(run_id)
    issues = list(check_report.get("issues") or [])
    is_empty_deck = any(str(item.get("code") or "") == "empty_deck" for item in issues)

    if is_empty_deck:
        clean_dims: set[str] = set()
    else:
        failed_dims = {
            str(item.get("dimension") or _ISSUE_CODE_TO_DIM.get(str(item.get("code") or ""), ""))
            for item in issues
        }
        clean_dims = {dim for dim in STATIC_CHECK_DIMENSIONS if dim not in failed_dims}

    recorded_events: list[dict[str, Any]] = []
    skipped_duplicate_ids: list[str] = []

    for inj in injections:
        cat = inj["category"]
        if cat not in clean_dims:
            continue
        evt = store.record_ppt_rule_outcome_event(
            run_id=run_id,
            rule_id=inj["rule_id"],
            event_type="static_clean",
            delta=1,
            reason=f"静态质检维度 {cat} 零缺陷",
        )
        if evt["recorded"]:
            recorded_events.append(evt)
        else:
            skipped_duplicate_ids.append(inj["rule_id"])

    return {
        "run_id": run_id,
        "clean_dimensions": sorted(clean_dims),
        "recorded_events": recorded_events,
        "skipped_duplicate_ids": skipped_duplicate_ids,
    }


def record_user_rule_outcome(
    store: AgentStore,
    *,
    run_id: str,
    helpful: bool,
    target_rule_ids: list[str] | None = None,
    reason: str = "",
) -> dict[str, Any]:
    """保守用户归因：无论 helpful=True/False，显式传入的 target_rule_ids 必须属于该 run 的 ppt_run_injections；user_harmful 仅针对显式指定规则。"""
    injections = store.list_ppt_run_injections(run_id)
    injected_order_ids = [inj["rule_id"] for inj in injections]
    injected_set = set(injected_order_ids)

    explicit_ids: list[str] | None = None
    if target_rule_ids is not None:
        explicit_ids = list(dict.fromkeys(str(rid).strip() for rid in target_rule_ids if str(rid).strip()))
        invalid = [rid for rid in explicit_ids if rid not in injected_set]
        if invalid:
            raise ValueError(
                f"规则 {invalid} 未在 run {run_id} 的实际注入列表 ppt_run_injections 中，拒绝归因。"
            )

    if not helpful:
        if not explicit_ids:
            return {
                "run_id": run_id,
                "helpful": False,
                "recorded_events": [],
                "skipped_duplicate_ids": [],
                "skipped_reason": "保守策略：user_harmful 必须显式指定 target_rule_ids，拒绝无指向连坐。",
            }
        targets = explicit_ids
        event_type: Literal["user_helpful", "user_harmful"] = "user_harmful"
    else:
        targets = explicit_ids if explicit_ids is not None else injected_order_ids
        event_type = "user_helpful"

    recorded_events: list[dict[str, Any]] = []
    skipped_duplicate_ids: list[str] = []
    for rid in targets:
        evt = store.record_ppt_rule_outcome_event(
            run_id=run_id,
            rule_id=rid,
            event_type=event_type,
            delta=1,
            reason=reason or ("用户正面反馈" if helpful else "用户显式指出规则不当"),
        )
        if evt["recorded"]:
            recorded_events.append(evt)
        else:
            skipped_duplicate_ids.append(rid)

    return {
        "run_id": run_id,
        "helpful": helpful,
        "recorded_events": recorded_events,
        "skipped_duplicate_ids": skipped_duplicate_ids,
    }


# ----------------------------------------------------------------------
# 3. 候选规则提炼管线（Extract → Retrieve → Reconcile）
# ----------------------------------------------------------------------


def _heuristic_extract(
    *,
    check_report: dict[str, Any],
    user_feedback: str,
    max_candidates: int = 3,
) -> list[dict[str, Any]]:
    """无提取模型时的确定性兜底提炼：默认填 scene_tags=['general']，仅当反馈明确绑定场景时才打具体标签。"""
    candidates: list[dict[str, Any]] = []
    seen_codes: set[str] = set()

    fb = (user_feedback or "").strip()
    if fb:
        cat: Literal["layout", "content", "style", "visual"] = "content"
        if any(k in fb for k in ("配色", "颜色", "风格", "主题", "深蓝", "极简", "暖色", "navy", "slate", "sand")):
            cat = "style"
        elif any(k in fb for k in ("版式", "双栏", "排版", "溢出", "标题", "要点")):
            cat = "layout"
        elif any(k in fb for k in ("图", "表", "公式", "截图")):
            cat = "visual"
        scene_tags = _infer_explicit_scene_tags(fb)
        candidates.append({
            "category": cat,
            "scene_tags": scene_tags,
            "condition": "" if scene_tags == ["general"] else "特定汇报场景",
            "instruction": fb,
            "source": "user_feedback",
            "reason": "直接来自用户对本次生成结果的反馈。",
        })

    for issue in check_report.get("issues") or []:
        code = str(issue.get("code") or "")
        if code in seen_codes or code not in _STATIC_ISSUE_RULE_TEMPLATES:
            continue
        seen_codes.add(code)
        cat_t, cond_t, inst_t = _STATIC_ISSUE_RULE_TEMPLATES[code]
        candidates.append({
            "category": cat_t,
            "scene_tags": ["general"],
            "condition": cond_t,
            "instruction": inst_t,
            "source": "static_check",
            "reason": f"本次静态质检捕获缺陷 `{code}`：{issue.get('message', '')}",
        })
        if len(candidates) >= max_candidates:
            break

    return candidates[:max_candidates]


def extract_candidate_rules(
    *,
    audience: str = "",
    scenes: list[str] | None = None,
    check_report: dict[str, Any],
    user_feedback: str = "",
    extractor: ExtractorCaller | None = None,
    max_candidates: int = 3,
) -> list[dict[str, Any]]:
    """阶段 1（Extract）：提炼 0~3 条原子候选规则，默认 `scene_tags = ["general"]`。"""
    resolved_scenes = resolve_query_scenes(scenes=scenes, audience=audience)
    if extractor is not None:
        raw = extractor({
            "audience": audience,
            "scenes": resolved_scenes,
            "check_report": check_report,
            "user_feedback": (user_feedback or "").strip(),
        }) or {}
        items = raw.get("candidates") if isinstance(raw, dict) else []
        raw_list = items if isinstance(items, list) else []
    else:
        raw_list = _heuristic_extract(
            check_report=check_report,
            user_feedback=user_feedback,
            max_candidates=max_candidates,
        )

    cleaned: list[dict[str, Any]] = []
    for item in raw_list[: max(1, int(max_candidates))]:
        if not isinstance(item, dict):
            continue
        inst = str(item.get("instruction") or "").strip()
        if not inst:
            continue
        cat = str(item.get("category") or "content").strip().lower()
        if cat not in _VALID_CATEGORIES:
            cat = "content"
        src = str(item.get("source") or ("user_feedback" if user_feedback else "static_check")).strip().lower()
        if src not in _VALID_SOURCES:
            src = "user_feedback" if user_feedback else "static_check"
        raw_tags = item.get("scene_tags")
        scene_tags = normalize_scene_tags(raw_tags, default_general=True)
        cleaned.append({
            "category": cat,
            "scene_tags": scene_tags,
            "condition": str(item.get("condition") or "").strip(),
            "instruction": inst,
            "source": src,
            "reason": str(item.get("reason") or "").strip(),
        })
    return cleaned


def retrieve_related_rules(
    store: AgentStore,
    candidate: dict[str, Any],
    existing_rules: list[dict[str, Any]],
    *,
    embedder: Any | None = None,
    top_k: int = 8,
) -> list[dict[str, Any]]:
    """阶段 2（Retrieve）：为单条候选规则召回库中最相关的 Top-K 条已有规则。"""
    if len(existing_rules) <= top_k:
        return list(existing_rules)

    if embedder is not None:
        cand_vec = _embed_text(embedder, _rule_embed_text(candidate))
        scored: list[tuple[float, dict[str, Any]]] = []
        for rule in existing_rules:
            vec = rule.get("embedding") or []
            if not vec:
                vec = _embed_text(embedder, _rule_embed_text(rule))
                store.set_ppt_rule_embedding(rule["rule_id"], vec)
                rule["embedding"] = vec
            sim = _cosine_similarity(cand_vec, vec)
            scored.append((sim, rule))
        scored.sort(key=lambda pair: pair[0], reverse=True)
        return [r for _, r in scored[:top_k]]

    cand_cat = candidate.get("category", "")
    cand_inst = str(candidate.get("instruction") or "")
    scored_lex = sorted(
        existing_rules,
        key=lambda r: (
            1 if r.get("category") == cand_cat else 0,
            _text_similarity(str(r.get("instruction") or ""), cand_inst),
        ),
        reverse=True,
    )
    return scored_lex[:top_k]


def _deterministic_reconcile(
    candidate: dict[str, Any],
    related_rules: list[dict[str, Any]],
) -> dict[str, Any]:
    """无裁决模型时的严谨确定性裁决（绝不静默误杀改数字/否定词/不同场景规则）。"""
    cand_cat = candidate["category"]
    cand_tags = normalize_scene_tags(candidate.get("scene_tags"))
    cand_cond = candidate.get("condition", "")
    cand_inst = candidate["instruction"]
    cand_guards = _extract_semantic_guards(cand_inst)

    best_conflict: tuple[float, dict[str, Any]] | None = None

    for rule in related_rules:
        if rule.get("category") != cand_cat:
            continue
        if not _scene_tags_compatible(rule.get("scene_tags") or ["general"], cand_tags):
            continue
        if not _conditions_compatible(str(rule.get("condition") or ""), cand_cond):
            continue

        old_inst = str(rule.get("instruction") or "")
        sim = _text_similarity(old_inst, cand_inst)
        old_guards = _extract_semantic_guards(old_inst)
        guards_identical = cand_guards == old_guards

        if sim >= 0.92 and guards_identical:
            return {
                "action": "NOOP",
                "target_rule_id": rule["rule_id"],
                "merged_instruction": "",
                "reason": "与已有规则场景一致、字面等价且数值/极性一致，强化证据次数。",
            }

        if sim >= 0.50 and not guards_identical and rule.get("status") == "active":
            if best_conflict is None or sim > best_conflict[0]:
                best_conflict = (sim, rule)

    if best_conflict is not None:
        _, conflict_rule = best_conflict
        return {
            "action": "UPDATE",
            "target_rule_id": conflict_rule["rule_id"],
            "merged_instruction": cand_inst,
            "reason": f"与已生效规则 {conflict_rule['rule_id']} 主题相近但数值或极性不同，作为替换候选交由人工确认。",
        }

    return {
        "action": "ADD",
        "target_rule_id": "",
        "merged_instruction": "",
        "reason": "新维度或新场景规则，进入候选队列等待人工采纳。",
    }


def reconcile_candidate_rule(
    candidate: dict[str, Any],
    related_rules: list[dict[str, Any]],
    *,
    reconciler: ReconcilerCaller | None = None,
) -> dict[str, Any]:
    """阶段 3（Reconcile）：执行 ADD / UPDATE / DELETE / NOOP 裁决。"""
    if not related_rules:
        return {
            "action": "ADD",
            "target_rule_id": "",
            "merged_instruction": "",
            "reason": "规则库为空，直接进入候选队列。",
        }

    if reconciler is None:
        return _deterministic_reconcile(candidate, related_rules)

    payload = {
        "candidate": candidate,
        "related_rules": [
            {
                "rule_id": r["rule_id"],
                "status": r["status"],
                "tier": r["tier"],
                "category": r["category"],
                "scene_tags": r["scene_tags"],
                "condition": r["condition"],
                "instruction": r["instruction"],
                "evidence_count": r["evidence_count"],
            }
            for r in related_rules
        ],
    }
    raw = reconciler(payload) or {}
    action = str(raw.get("action") or "ADD").strip().upper()
    if action not in _VALID_RECONCILE_ACTIONS:
        action = "ADD"
    target_id = str(raw.get("target_rule_id") or "").strip()
    valid_ids = {r["rule_id"] for r in related_rules}
    if action in ("UPDATE", "DELETE", "NOOP") and target_id not in valid_ids:
        action = "ADD"
        target_id = ""

    if action == "ADD":
        det = _deterministic_reconcile(candidate, related_rules)
        if det["action"] == "NOOP":
            return det

    return {
        "action": action,
        "target_rule_id": target_id,
        "merged_instruction": str(raw.get("merged_instruction") or "").strip(),
        "reason": str(raw.get("reason") or "").strip(),
    }


def propose_rules_from_run(
    store: AgentStore,
    *,
    run_id: str,
    user_feedback: str = "",
    extractor: ExtractorCaller | None = None,
    reconciler: ReconcilerCaller | None = None,
    embedder: Any | None = None,
    top_k: int = 8,
    max_candidates: int = 3,
) -> dict[str, Any]:
    """运行 Extract → Retrieve → Reconcile 三阶段管线，新规则与替换均进入 `candidate` 等待半自动审核。"""
    run = store.get_ppt_run(run_id)
    cleaned_feedback = (user_feedback or "").strip()
    if cleaned_feedback:
        run = store.update_ppt_run(run_id, user_feedback=cleaned_feedback)
    effective_feedback = cleaned_feedback or str(run.get("user_feedback") or "").strip()
    check_report = dict(run.get("check_report") or {})
    audience = str(run.get("audience") or "")
    run_scenes = list(run.get("scenes") or ["general"])

    candidates = extract_candidate_rules(
        audience=audience,
        scenes=run_scenes,
        check_report=check_report,
        user_feedback=effective_feedback,
        extractor=extractor,
        max_candidates=max_candidates,
    )

    existing_rules = store.list_ppt_rules(status="active") + store.list_ppt_rules(status="candidate")
    existing_by_id = {r["rule_id"]: r for r in existing_rules}

    added: list[dict[str, Any]] = []
    updated_candidates: list[dict[str, Any]] = []
    reinforced: list[dict[str, Any]] = []
    delete_suggestions: list[dict[str, Any]] = []

    for cand in candidates:
        related = retrieve_related_rules(
            store,
            cand,
            existing_rules,
            embedder=embedder,
            top_k=top_k,
        )
        decision = reconcile_candidate_rule(cand, related, reconciler=reconciler)
        action = decision["action"]
        target_id = decision["target_rule_id"]

        if action == "NOOP" and target_id in existing_by_id:
            bumped = store.bump_ppt_rule_evidence(target_id)
            existing_by_id[target_id] = bumped
            for idx, r in enumerate(existing_rules):
                if r["rule_id"] == target_id:
                    existing_rules[idx] = bumped
                    break
            reinforced.append(bumped)

        elif action == "DELETE" and target_id in existing_by_id:
            delete_suggestions.append({
                "rule_id": target_id,
                "rule": existing_by_id[target_id],
                "reason": decision["reason"] or "与最新用户反馈矛盾，建议停用。",
            })

        elif action == "UPDATE" and target_id in existing_by_id:
            final_inst = decision["merged_instruction"] or cand["instruction"]
            target_rule = existing_by_id[target_id]
            new_rule = store.create_ppt_rule(
                category=cand["category"],
                condition=cand["condition"],
                tier=target_rule["tier"],
                scene_tags=cand["scene_tags"],
                instruction=final_inst,
                source=cand["source"],
                status="candidate",
                source_run_id=run_id,
                supersedes_rule_id=target_id,
            )
            existing_rules.append(new_rule)
            existing_by_id[new_rule["rule_id"]] = new_rule
            updated_candidates.append(new_rule)

        else:
            new_rule = store.create_ppt_rule(
                category=cand["category"],
                condition=cand["condition"],
                tier="contextual",
                scene_tags=cand["scene_tags"],
                instruction=cand["instruction"],
                source=cand["source"],
                status="candidate",
                source_run_id=run_id,
            )
            existing_rules.append(new_rule)
            existing_by_id[new_rule["rule_id"]] = new_rule
            added.append(new_rule)

    return {
        "run_id": run_id,
        "created": added,
        "superseded_candidates": updated_candidates,
        "reinforced": reinforced,
        "delete_suggestions": delete_suggestions,
    }


# ----------------------------------------------------------------------
# 4. Phase 1：全局基准曲线、离散阈值诊断、轻量归因助手与只读整理预览
# ----------------------------------------------------------------------


def benchmark_decks(
    store: AgentStore,
    cases: list[dict[str, Any]],
    *,
    runner: BenchmarkRunner,
    config: EvolutionConfig | None = None,
) -> dict[str, Any]:
    """全局对比基准（Phase 1）：仅跑「全量规则 vs 零规则」全局缺陷曲线（绝不做单条规则消融）。

    参数：
        store：SQLite 存储实例。
        cases：样本列表，每项可包含 `paper_id`、`scenes`、`audience`、`title` 等字段。
        runner：执行回调函数 `(case, system_prompt) -> check_report_or_result`，
            返回 `check_report` 字典或包含 `check_report` 键的结果字典。
        config：可选 `EvolutionConfig` 集中配置。
    """
    cfg = config or EvolutionConfig()

    def _extract_report(res: dict[str, Any]) -> dict[str, Any]:
        if isinstance(res.get("check_report"), dict):
            return res["check_report"]
        return res

    def _summarize_group(reports: list[dict[str, Any]]) -> dict[str, Any]:
        total = len(reports)
        passed_cnt = sum(1 for r in reports if bool(r.get("passed")))
        blocking_cnt = sum(len(r.get("blocking_issues") or []) for r in reports)
        advisory_cnt = sum(len(r.get("advisory_issues") or []) for r in reports)
        by_dim: dict[str, int] = {}
        for r in reports:
            for iss in r.get("blocking_issues") or []:
                dim = str(iss.get("dimension") or _ISSUE_CODE_TO_DIM.get(str(iss.get("code") or ""), "other"))
                by_dim[dim] = by_dim.get(dim, 0) + 1
        return {
            "total_cases": total,
            "passed_count": passed_cnt,
            "pass_rate": round(passed_cnt / total, 4) if total > 0 else 0.0,
            "total_blocking_issues": blocking_cnt,
            "total_advisory_issues": advisory_cnt,
            "blocking_by_dimension": by_dim,
        }

    zero_reports: list[dict[str, Any]] = []
    full_reports: list[dict[str, Any]] = []
    case_comparisons: list[dict[str, Any]] = []

    for idx, case in enumerate(cases):
        scenes = case.get("scenes")
        audience = str(case.get("audience") or "")
        compiled = compile_ppt_rules_prompt(store, scenes=scenes, audience=audience, config=cfg)

        zero_res = _extract_report(runner(case, PPT_CORE_SKILL_PROMPT))
        full_res = _extract_report(runner(case, compiled["full_system_prompt"]))
        zero_reports.append(zero_res)
        full_reports.append(full_res)

        z_block = len(zero_res.get("blocking_issues") or [])
        f_block = len(full_res.get("blocking_issues") or [])
        z_adv = len(zero_res.get("advisory_issues") or [])
        f_adv = len(full_res.get("advisory_issues") or [])

        case_comparisons.append({
            "case_index": idx,
            "paper_id": case.get("paper_id", ""),
            "scenes": compiled["scenes"],
            "injected_rule_count": len(compiled["rule_ids"]),
            "zero_rules": {
                "passed": bool(zero_res.get("passed")),
                "blocking_count": z_block,
                "advisory_count": z_adv,
            },
            "full_rules": {
                "passed": bool(full_res.get("passed")),
                "blocking_count": f_block,
                "advisory_count": f_adv,
            },
            "blocking_reduction": z_block - f_block,
            "advisory_reduction": z_adv - f_adv,
        })

    zero_summary = _summarize_group(zero_reports)
    full_summary = _summarize_group(full_reports)
    return {
        "config_version": cfg.config_version,
        "rule_version": store.get_latest_ppt_rule_version()["version"],
        "zero_rules": zero_summary,
        "full_rules": full_summary,
        "global_delta": {
            "pass_rate_delta": round(full_summary["pass_rate"] - zero_summary["pass_rate"], 4),
            "blocking_reduction": zero_summary["total_blocking_issues"] - full_summary["total_blocking_issues"],
            "advisory_reduction": zero_summary["total_advisory_issues"] - full_summary["total_advisory_issues"],
        },
        "cases": case_comparisons,
    }


def diagnose_ppt_rules_for_sleep(
    store: AgentStore,
    *,
    config: EvolutionConfig | None = None,
) -> dict[str, Any]:
    """Phase 1 离线离散阈值诊断与分布报告（彻底去掉伪概率 p_hat，纯整型离散条件）。

    规则：
    - `low_performers`（仅针对 `contextual`）：`injected_count >= trial_floor` 且 `user_harmful_count >= 2`
      且 `user_harmful_count > user_helpful_count`；
    - `pinned_review_suggestions`（仅针对 `pinned`）：超容（`total_pinned > max_pinned`）或高负面时，
      仅建议 `["demote", "compress"]`，绝不进 `low_performers` 或建议 `retire`；
    - `graduate_to_code_candidates`（Graduate to Code）：高注入（`>= max(trial_floor, 8)`）、
      `user_harmful_count == 0`、且在静态可检维度（`layout`/`content`/`visual`）上静态通过率极低（`< 0.25`），
      提示“靠 Prompt 约束低效，建议下沉硬代码或静态质检”。
    """
    cfg = config or EvolutionConfig()
    active_rules = store.list_ppt_rules(status="active")
    pinned_rules = [r for r in active_rules if r["tier"] == "pinned"]
    contextual_rules = [r for r in active_rules if r["tier"] == "contextual"]

    by_category: dict[str, int] = {cat: 0 for cat in CATEGORY_ORDER}
    by_scene: dict[str, int] = {}
    total_tokens_all = 0
    for r in active_rules:
        cat = r["category"]
        by_category[cat] = by_category.get(cat, 0) + 1
        for tag in normalize_scene_tags(r.get("scene_tags")):
            by_scene[tag] = by_scene.get(tag, 0) + 1
        total_tokens_all += estimate_rule_tokens(r)

    low_performers: list[dict[str, Any]] = []
    pinned_review_suggestions: list[dict[str, Any]] = []
    graduate_to_code_candidates: list[dict[str, Any]] = []

    graduate_min_inj = max(cfg.trial_floor, 8)

    for rule in active_rules:
        inj = int(rule.get("injected_count") or 0)
        static_clean = int(rule.get("static_clean_count") or 0)
        u_help = int(rule.get("user_helpful_count") or 0)
        u_harm = int(rule.get("user_harmful_count") or 0)

        is_poor = (inj >= cfg.trial_floor) and (u_harm >= 2) and (u_harm > u_help)

        if rule["tier"] == "contextual":
            if is_poor:
                low_performers.append({
                    "rule_id": rule["rule_id"],
                    "category": rule["category"],
                    "scene_tags": rule["scene_tags"],
                    "instruction": rule["instruction"],
                    "injected_count": inj,
                    "static_clean_count": static_clean,
                    "user_helpful_count": u_help,
                    "user_harmful_count": u_harm,
                    "recommended_action": "retire",
                })
        else:
            reasons: list[str] = []
            if is_poor:
                reasons.append(f"用户显式负面较多（harmful={u_harm}, helpful={u_help}, injected={inj}）")
            if len(pinned_rules) > cfg.max_pinned:
                reasons.append(f"当前 pinned 规则共 {len(pinned_rules)} 条（建议 ≤ {cfg.max_pinned} 条）")
            if reasons:
                pinned_review_suggestions.append({
                    "rule_id": rule["rule_id"],
                    "category": rule["category"],
                    "scene_tags": rule["scene_tags"],
                    "instruction": rule["instruction"],
                    "injected_count": inj,
                    "static_clean_count": static_clean,
                    "user_helpful_count": u_help,
                    "user_harmful_count": u_harm,
                    "recommended_actions": ["demote", "compress"],
                    "reason": "；".join(reasons),
                })

        # Graduate to Code 提示：高注入 + 0 有害 + 可客观检验维度静态零缺陷率极低（< 25%）
        if (
            rule["category"] in STATIC_CHECK_DIMENSIONS
            and inj >= graduate_min_inj
            and u_harm == 0
            and (static_clean / inj) < 0.25
        ):
            graduate_to_code_candidates.append({
                "rule_id": rule["rule_id"],
                "tier": rule["tier"],
                "category": rule["category"],
                "instruction": rule["instruction"],
                "injected_count": inj,
                "static_clean_count": static_clean,
                "static_clean_rate": round(static_clean / inj, 4),
                "user_harmful_count": u_harm,
                "recommended_action": "graduate_to_code",
                "reason": (
                    f"已注入 {inj} 次且用户 0 差评，但静态零缺陷率仅 {static_clean}/{inj} "
                    f"（{static_clean / inj:.0%}），说明纯 Prompt 约束易失效，建议下沉为代码硬约束或自动修复。"
                ),
            })

    consolidation_recommended = (
        (len(active_rules) >= cfg.soft_rule_limit)
        or (len(pinned_rules) > cfg.max_pinned)
        or (total_tokens_all > cfg.max_rule_tokens * cfg.token_warn_ratio)
    )

    return {
        "config_version": cfg.config_version,
        "distribution": {
            "total_active": len(active_rules),
            "total_pinned": len(pinned_rules),
            "total_contextual": len(contextual_rules),
            "total_tokens_estimate": total_tokens_all,
            "by_category": by_category,
            "by_scene": by_scene,
        },
        "consolidation_recommended": consolidation_recommended,
        "low_performers": low_performers,
        "pinned_review_suggestions": pinned_review_suggestions,
        "graduate_to_code_candidates": graduate_to_code_candidates,
    }


def assist_negative_feedback_attribution(
    store: AgentStore,
    *,
    run_id: str,
    user_feedback: str,
    attributor: FeedbackAttributorCaller | None = None,
    max_suggestions: int = 3,
) -> dict[str, Any]:
    """轻量负反馈归因助手（只读建议，绝不自动写入 user_harmful_count）：定位最可能引发负面反馈的已注入规则。"""
    fb = (user_feedback or "").strip()
    injections = store.list_ppt_run_injections(run_id)
    if not fb or not injections:
        return {
            "run_id": run_id,
            "user_feedback": fb,
            "suspected_rules": [],
        }

    injected_details: list[dict[str, Any]] = []
    by_id: dict[str, dict[str, Any]] = {}
    for inj in injections:
        try:
            rule = store.get_ppt_rule(inj["rule_id"])
        except KeyError:
            continue
        item = {
            "rule_id": rule["rule_id"],
            "tier": inj["tier"],
            "category": inj["category"],
            "condition": rule["condition"],
            "instruction": rule["instruction"],
        }
        injected_details.append(item)
        by_id[rule["rule_id"]] = item

    suspected: list[dict[str, Any]] = []
    if attributor is not None:
        raw = attributor({
            "run_id": run_id,
            "user_feedback": fb,
            "injected_rules": injected_details,
        }) or {}
        for entry in (raw.get("suspected_rules") or [])[: max(1, int(max_suggestions))]:
            if not isinstance(entry, dict):
                continue
            rid = str(entry.get("rule_id") or "").strip()
            if rid not in by_id:
                continue
            suspected.append({
                **by_id[rid],
                "reason": str(entry.get("reason") or "").strip() or "归因助手判定与负面反馈高度相关。",
            })
    else:
        # 确定性兜底：按反馈关键词推算倾向分类 + 词面重合度排序，返回疑似候选
        preferred_cat: str | None = None
        if any(k in fb for k in ("配色", "颜色", "风格", "主题", "深蓝", "极简", "暖色")):
            preferred_cat = "style"
        elif any(k in fb for k in ("版式", "双栏", "排版", "溢出", "标题", "要点", "条")):
            preferred_cat = "layout"
        elif any(k in fb for k in ("图", "表", "公式", "截图")):
            preferred_cat = "visual"
        elif any(k in fb for k in ("字", "啰嗦", "精简", "内容", "摘要", "讲稿")):
            preferred_cat = "content"

        scored: list[tuple[tuple[int, float], dict[str, Any]]] = []
        for item in injected_details:
            cat_hit = 1 if (preferred_cat and item["category"] == preferred_cat) else 0
            sim = _text_similarity(fb, item["instruction"])
            if cat_hit > 0 or sim >= 0.12:
                scored.append(((cat_hit, sim), item))
        scored.sort(key=lambda pair: pair[0], reverse=True)
        for (cat_hit, sim), item in scored[: max(1, int(max_suggestions))]:
            reason_parts = []
            if cat_hit:
                reason_parts.append(f"命中反馈涉及维度 {item['category']}")
            if sim >= 0.12:
                reason_parts.append(f"表述重合度 {sim:.2f}")
            suspected.append({
                **item,
                "reason": "；".join(reason_parts),
            })

    return {
        "run_id": run_id,
        "user_feedback": fb,
        "suspected_rules": suspected,
    }


def _preview_and_validate_consolidation(
    active_by_id: dict[str, dict[str, Any]],
    raw: dict[str, Any],
    *,
    cfg: EvolutionConfig,
) -> dict[str, Any]:
    """Phase 1 只读校验与统计折算预览：不落库，返回合法提案与 `validation_errors`。"""
    validation_errors: list[str] = []

    raw_retire = [str(rid).strip() for rid in (raw.get("retire_rule_ids") or []) if str(rid).strip()]
    raw_demote = [str(rid).strip() for rid in (raw.get("demote_rule_ids") or []) if str(rid).strip()]
    raw_merges = [item for item in (raw.get("merge_groups") or []) if isinstance(item, dict)]

    valid_retire: list[str] = []
    valid_demote: list[str] = []
    for rid in dict.fromkeys(raw_demote):
        if rid not in active_by_id:
            validation_errors.append(f"demote 目标规则不存在或非 active：{rid}")
            continue
        if active_by_id[rid]["tier"] != "pinned":
            validation_errors.append(f"demote 目标规则本身已是 contextual：{rid}")
            continue
        valid_demote.append(rid)

    for rid in dict.fromkeys(raw_retire):
        if rid not in active_by_id:
            validation_errors.append(f"retire 目标规则不存在或非 active：{rid}")
            continue
        if active_by_id[rid]["tier"] == "pinned":
            validation_errors.append(f"禁止自动 retire pinned 规则 {rid}，已转为 demote 建议。")
            if rid not in valid_demote:
                valid_demote.append(rid)
            continue
        valid_retire.append(rid)

    retire_set = set(valid_retire)
    used_merge_sources: set[str] = set()
    prepared_merges: list[dict[str, Any]] = []

    for idx, group in enumerate(raw_merges, start=1):
        src_ids = list(dict.fromkeys(str(sid).strip() for sid in (group.get("source_rule_ids") or []) if str(sid).strip()))
        inst = str(group.get("instruction") or "").strip()
        if len(src_ids) < 2 or not inst:
            validation_errors.append(f"merge_groups[{idx}] 至少需要 2 条源规则且 instruction 非空。")
            continue
        missing = [sid for sid in src_ids if sid not in active_by_id]
        if missing:
            validation_errors.append(f"merge_groups[{idx}] 包含不存在或非 active 的源规则：{missing}")
            continue

        overlap_retire = [sid for sid in src_ids if sid in retire_set]
        if overlap_retire:
            validation_errors.append(
                f"merge_groups[{idx}] 源规则与 retire_rule_ids 冲突（必须严格互斥）：{overlap_retire}"
            )
            continue

        overlap_merge = [sid for sid in src_ids if sid in used_merge_sources]
        if overlap_merge:
            validation_errors.append(
                f"merge_groups[{idx}] 源规则被多个合并组重复引用：{overlap_merge}"
            )
            continue

        sources = [active_by_id[sid] for sid in src_ids]
        src_tag_sets = [normalize_scene_tags(r.get("scene_tags")) for r in sources]
        has_general = any(tags == ["general"] for tags in src_tag_sets)
        has_specific = any(tags != ["general"] for tags in src_tag_sets)
        if has_general and has_specific:
            validation_errors.append(
                f"merge_groups[{idx}] 禁止把专属场景规则与 general 规则混并：{src_ids}"
            )
            continue

        merged_tags = ["general"] if has_general else list(dict.fromkeys(t for tags in src_tag_sets for t in tags))
        merged_tier: Literal["pinned", "contextual"] = (
            "pinned" if any(r["tier"] == "pinned" for r in sources) else "contextual"
        )
        merged_source: Literal["user_feedback", "manual"] = (
            "user_feedback" if any(r["source"] == "user_feedback" for r in sources) else "manual"
        )

        # 纯整型统计折算预览：round(mean * cfg.merge_discount)
        n = float(len(sources))
        discount = cfg.merge_discount
        cat = str(group.get("category") or sources[0]["category"]).strip().lower()
        if cat not in _VALID_CATEGORIES:
            cat = sources[0]["category"]

        used_merge_sources.update(src_ids)
        prepared_merges.append({
            "source_rule_ids": src_ids,
            "merged_from": src_ids,
            "category": cat,
            "tier": merged_tier,
            "scene_tags": merged_tags,
            "condition": str(group.get("condition") or "").strip(),
            "instruction": inst,
            "source": merged_source,
            "evidence_count": max(1, int(round((sum(int(r.get("evidence_count") or 1) for r in sources) / n) * discount))),
            "injected_count": max(0, int(round((sum(int(r.get("injected_count") or 0) for r in sources) / n) * discount))),
            "static_clean_count": max(0, int(round((sum(int(r.get("static_clean_count") or 0) for r in sources) / n) * discount))),
            "user_helpful_count": max(0, int(round((sum(int(r.get("user_helpful_count") or 0) for r in sources) / n) * discount))),
            "user_harmful_count": max(0, int(round((sum(int(r.get("user_harmful_count") or 0) for r in sources) / n) * discount))),
        })

    retired_or_merged = retire_set | used_merge_sources
    valid_demote = [rid for rid in valid_demote if rid not in retired_or_merged]

    return {
        "retire_rule_ids": valid_retire,
        "demote_rule_ids": valid_demote,
        "merge_groups": prepared_merges,
        "validation_errors": validation_errors,
    }


def consolidate_ppt_rules(
    store: AgentStore,
    *,
    consolidator: ConsolidatorCaller,
    apply: bool = False,
    min_active_rules: int = 4,
    config: EvolutionConfig | None = None,
) -> dict[str, Any]:
    """睡眠期压缩控容（Phase 2 完整版）：

    - `apply=False`：只读预览，剔除违反 4 重硬护栏的非法项并在 `validation_errors` 显式报告；
    - `apply=True`：存在任何 `validation_errors` 时严格抛出 `ValueError` 阻断落库；通过校验后原子执行淘汰、降级、合并与版本快照。
    """
    cfg = config or EvolutionConfig()
    active_rules = store.list_ppt_rules(status="active")
    diagnosis = diagnose_ppt_rules_for_sleep(store, config=cfg)

    if len(active_rules) < min_active_rules:
        return {
            "needed": False,
            "applied": False,
            "preview_only": not apply,
            "reason": f"当前生效规则仅 {len(active_rules)} 条（阈值 {min_active_rules} 条），无需整理。",
            "diagnosis": diagnosis,
            "retire_rule_ids": [],
            "demote_rule_ids": [],
            "merge_groups": [],
            "validation_errors": [],
            "change_summary": "",
        }

    active_by_id = {r["rule_id"]: r for r in active_rules}
    raw = consolidator({
        "diagnosis": diagnosis,
        "active_rules": [
            {
                "rule_id": r["rule_id"],
                "tier": r["tier"],
                "category": r["category"],
                "scene_tags": r["scene_tags"],
                "condition": r["condition"],
                "instruction": r["instruction"],
                "evidence_count": r["evidence_count"],
                "injected_count": r["injected_count"],
                "static_clean_count": r["static_clean_count"],
                "user_helpful_count": r["user_helpful_count"],
                "user_harmful_count": r["user_harmful_count"],
            }
            for r in active_rules
        ],
    }) or {}

    validated = _preview_and_validate_consolidation(active_by_id, raw, cfg=cfg)
    if apply and validated["validation_errors"]:
        raise ValueError("睡眠整理提案校验失败，拒绝落库：" + " | ".join(validated["validation_errors"]))

    change_summary = str(raw.get("change_summary") or "规则库睡眠整理与压缩控容").strip()
    has_changes = bool(
        validated["retire_rule_ids"]
        or validated["demote_rule_ids"]
        or validated["merge_groups"]
    )

    if not apply or not has_changes:
        return {
            "needed": has_changes,
            "applied": False,
            "preview_only": not apply,
            "diagnosis": diagnosis,
            "retire_rule_ids": validated["retire_rule_ids"],
            "demote_rule_ids": validated["demote_rule_ids"],
            "merge_groups": validated["merge_groups"],
            "validation_errors": validated["validation_errors"],
            "change_summary": change_summary,
        }

    applied = store.apply_ppt_rule_consolidation(
        retire_rule_ids=validated["retire_rule_ids"],
        merge_groups=validated["merge_groups"],
        demote_rule_ids=validated["demote_rule_ids"],
        change_summary=change_summary,
    )
    return {
        "needed": True,
        "applied": True,
        "preview_only": False,
        "diagnosis": diagnosis,
        "retire_rule_ids": applied["retired_rule_ids"],
        "demote_rule_ids": applied["demoted_rule_ids"],
        "merged_source_rule_ids": applied["merged_source_rule_ids"],
        "created_rules": applied["created_rules"],
        "validation_errors": [],
        "change_summary": change_summary,
        "version": applied["version"],
    }


# ----------------------------------------------------------------------
# 5. OpenAI 兼容模型工厂（供 Step 4/5 生产环境直连）
# ----------------------------------------------------------------------


def _make_json_caller(
    client: OpenAI,
    *,
    model: str,
    system_prompt: str,
    temperature: float = 0.2,
) -> Callable[[dict[str, Any]], dict[str, Any]]:
    def _call(payload: dict[str, Any]) -> dict[str, Any]:
        messages = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": json.dumps(payload, ensure_ascii=False, indent=2)},
        ]
        response = create_chat_completion_compat(
            client,
            {
                "model": model,
                "messages": messages,
                "response_format": {"type": "json_object"},
            },
            temperature=temperature,
        )
        raw_text = (response.choices[0].message.content or "").strip()
        return _parse_json_object(raw_text)

    return _call


def make_openai_ppt_extractor(client: OpenAI, *, model: str) -> ExtractorCaller:
    """构造阶段 1（Extract）OpenAI 兼容回调。"""
    return _make_json_caller(client, model=model, system_prompt=_EXTRACTOR_SYSTEM_PROMPT)


def make_openai_ppt_reconciler(client: OpenAI, *, model: str) -> ReconcilerCaller:
    """构造阶段 3（Reconcile）OpenAI 兼容回调。"""
    return _make_json_caller(client, model=model, system_prompt=_RECONCILER_SYSTEM_PROMPT, temperature=0.1)


def make_openai_ppt_consolidator(client: OpenAI, *, model: str) -> ConsolidatorCaller:
    """构造睡眠整理只读预览（Consolidate）OpenAI 兼容回调。"""
    return _make_json_caller(client, model=model, system_prompt=_CONSOLIDATOR_SYSTEM_PROMPT, temperature=0.1)


def make_openai_feedback_attributor(client: OpenAI, *, model: str) -> FeedbackAttributorCaller:
    """构造轻量负反馈归因助手 OpenAI 兼容回调。"""
    return _make_json_caller(client, model=model, system_prompt=_FEEDBACK_ATTRIBUTOR_SYSTEM_PROMPT, temperature=0.1)

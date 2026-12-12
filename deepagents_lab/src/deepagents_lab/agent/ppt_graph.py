"""基于 LangGraph StateGraph 的科研论文自迭代 PPT 生成子图（对接 v3.2 自进化底座）。"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import replace
import json
from pathlib import Path
from typing import Any, TypedDict

from langgraph.graph import END, START, StateGraph
from openai import OpenAI

from ..llm_compat import create_chat_completion_compat
from ..mineru import MinerUDocument
from ..object_extract import iter_objects
from .graph import _parse_json_object
from .ppt_builder import DeckSpec, SlideSpec, build_pptx_and_script, inspect_deck_static
from .ppt_evolution import (
    EvolutionConfig,
    ExtractorCaller,
    ReconcilerCaller,
    propose_rules_from_run,
    record_static_check_outcome,
    start_ppt_generation,
)
from .store import AgentStore

SlidePlannerCaller = Callable[[dict[str, Any]], dict[str, Any]]
SlideRefinerCaller = Callable[[dict[str, Any]], dict[str, Any]]
StatusCallback = Callable[[str, str], None]

_PPT_PLANNER_USER_GUIDE = (
    "请根据上述系统协议与已采纳的进化规则，结合下方论文结构、实验表格数据与真实图表素材，规划一份视觉丰富、逻辑严密的学术汇报 PPT。\n"
    "排版与叙事要求（内化 ppt-master 规范）：\n"
    "1. 标题一律用「结论式短句」（Assertion Title），直接点明该页核心结论，避免仅写“实验结果”等空泛名词；\n"
    "2. 要点支持 `**关键词**：短句说明` 粗体引导格式，单页正文精炼不超载，展开口语细节放进 `speaker_notes`；\n"
    "3. 优先按内容性质混搭以下 8 种版式（不要全篇只用列表）：\n"
    "   - `cover`：封面页（主标题 + subtitle 作者/年份/来源）；\n"
    "   - `agenda`：目录/概览页（4~6 个要点卡片）；\n"
    "   - `method_pipeline`：方法架构/流程图（`steps`: [{\"step\": \"步骤名\", \"detail\": \"核心机制\"}]，3~5 步）；\n"
    "   - `text_image`：左文右图（结合论文真实插图，`image_object_id` 必须严格取自 `visuals`）；\n"
    "   - `two_column`：双栏对比（`left_title`/`left_bullets` vs `right_title`/`right_bullets`）；\n"
    "   - `metrics_cards`：核心指标卡（`metrics`: [{\"label\": \"指标\", \"value\": \"94.2%\", \"delta\": \"+3.1%\"}]，2~4 张）；\n"
    "   - `comparison_table`：原生对比/消融表（`table_headers` + `table_rows`，最多 8 行）；\n"
    "   - `summary`：总结与展望（`takeaway` 一句话核心结论 + `bullets`）；\n"
    "   除封面与总结外，其余内容页也可选填 `takeaway` 作为页底核心结论条。\n"
    "严格输出一个 JSON 对象：\n"
    "{\n"
    "  \"title\": \"PPT 主标题\",\n"
    "  \"theme\": \"academic_navy\" | \"minimal_slate\" | \"warm_sand\",\n"
    "  \"audience\": \"汇报场景\",\n"
    "  \"slides\": [\n"
    "    {\n"
    "      \"layout\": \"cover\" | \"agenda\" | \"method_pipeline\" | \"text_image\" | \"two_column\" | \"metrics_cards\" | \"comparison_table\" | \"summary\",\n"
    "      \"title\": \"本页简短结论式标题\",\n"
    "      \"subtitle\": \"仅 cover 页填写\",\n"
    "      \"bullets\": [\"**核心词**：精炼说明\"],\n"
    "      \"left_title\": \"仅 two_column 填写\", \"left_bullets\": [],\n"
    "      \"right_title\": \"仅 two_column 填写\", \"right_bullets\": [],\n"
    "      \"metrics\": [{\"label\": \"\", \"value\": \"\", \"delta\": \"\"}],\n"
    "      \"table_headers\": [], \"table_rows\": [],\n"
    "      \"steps\": [{\"step\": \"\", \"detail\": \"\"}],\n"
    "      \"image_object_id\": \"仅 text_image 填写，必须严格取自下方 visuals 列表的 object_id\",\n"
    "      \"image_caption\": \"图注\",\n"
    "      \"takeaway\": \"一句话核心结论（summary 必填，内容页可选）\",\n"
    "      \"speaker_notes\": \"2~3 句口语化逐页讲稿\"\n"
    "    }\n"
    "  ]\n"
    "}"
)

_PPT_REFINER_USER_GUIDE = (
    "【当前任务：PPT 质检局部返工（Refine）】\n"
    "上一版 PPT 未通过静态版面质检。请重点修复 `check_report.blocking_issues`（以及可顺手优化的 `advisory_issues`），\n"
    "保持未报错页面的内容稳定，严格输出修正后的完整 DeckSpec JSON 对象（字段结构与规划输出一致）。\n"
    "- 若某页 `too_many_bullets` 或 `dense_slide`：精简要点/卡片/表格行数或拆分成两页，将细节移入 `speaker_notes`；\n"
    "- 若某页 `missing_image`：改为 `visuals` 列表中真实存在的 `image_object_id`，或改用 `two_column`/`method_pipeline`/`comparison_table` 版式。"
)


class PptGraphState(TypedDict, total=False):
    """LangGraph PPT 自迭代子图强类型状态。"""

    paper_id: str
    title: str
    audience: str
    scenes: list[str]
    template_id: str | None
    slide_count_hint: int
    output_dir: str
    max_refines: int
    refine_count: int
    run_id: str
    compiled: dict[str, Any]
    materials: dict[str, Any]
    visual_map: dict[str, dict[str, Any]]
    deck: dict[str, Any]
    build_result: dict[str, Any]
    check_report: dict[str, Any]
    static_attribution: dict[str, Any]
    rule_proposals: dict[str, Any]
    auto_propose_rules: bool
    status: str


def extract_paper_materials_for_ppt(
    document: MinerUDocument,
    *,
    max_sections: int = 16,
    max_section_chars: int = 900,
    max_visuals: int = 16,
) -> tuple[dict[str, Any], dict[str, dict[str, Any]]]:
    """从 `MinerUDocument` 提取论文标题、章节正文摘要与带真实本地路径的官方图表/公式清单。

    返回：
        二元组 `(materials_for_llm, visual_map_by_object_id)`。
    """
    sections: list[dict[str, str]] = []
    current_heading = "导言与概览"
    current_buf: list[str] = []
    paper_title = ""

    def _flush() -> None:
        text = "\n".join(p for p in current_buf if p).strip()
        if text and len(sections) < max_sections:
            sections.append({
                "heading": current_heading,
                "excerpt": text[:max_section_chars],
            })

    for block in document.blocks:
        if block.get("type") != "text":
            continue
        text = str(block.get("text") or "").strip()
        if not text:
            continue
        level = int(block.get("text_level") or 0)
        if level > 0:
            if not paper_title and level == 1:
                paper_title = text
            _flush()
            current_heading = text
            current_buf = []
        else:
            current_buf.append(text)
    _flush()

    if not paper_title:
        paper_title = document.directory.name or "论文汇报"

    visuals_for_llm: list[dict[str, Any]] = []
    visual_map: dict[str, dict[str, Any]] = {}
    for obj in iter_objects(document):
        if len(visuals_for_llm) >= max_visuals:
            break
        rel_img = obj.get("image_path")
        if not rel_img:
            continue
        abs_img = (document.directory / rel_img).resolve()
        if not abs_img.is_file():
            continue
        oid = str(obj["source_block_id"])
        caption = str(obj.get("caption_text") or obj.get("latex") or "").strip()
        item = {
            "object_id": oid,
            "kind": str(obj.get("kind") or "figure"),
            "pdf_page": int(obj.get("pdf_page") or 1),
            "caption": caption[:200],
            "image_path": str(abs_img),
        }
        visual_map[oid] = item
        visuals_for_llm.append({
            "object_id": oid,
            "kind": item["kind"],
            "pdf_page": item["pdf_page"],
            "caption": item["caption"],
        })

    materials = {
        "paper_title": paper_title,
        "outline": [s["heading"] for s in sections],
        "sections": sections,
        "visuals": visuals_for_llm,
    }
    return materials, visual_map


def _bind_visual_paths(deck: DeckSpec, visual_map: dict[str, dict[str, Any]]) -> DeckSpec:
    """将 LLM 输出的 `image_object_id` 安全绑定到 MinerU 真实本地裁图路径，防止幻觉路径。"""
    bound_slides: list[SlideSpec] = []
    for slide in deck.slides:
        if slide.layout == "text_image":
            meta = visual_map.get(slide.image_object_id)
            if meta is not None:
                bound_slides.append(
                    replace(
                        slide,
                        image_path=meta["image_path"],
                        image_caption=slide.image_caption or meta.get("caption", ""),
                    )
                )
            else:
                # 若 LLM 编造了不存在的 object_id，清空 image_path 让静态质检精确捕获 missing_image
                valid_path = slide.image_path if (slide.image_path and Path(slide.image_path).is_file()) else ""
                bound_slides.append(replace(slide, image_path=valid_path))
        else:
            bound_slides.append(slide)
    return replace(deck, slides=bound_slides)


def build_ppt_agent_graph(
    document: MinerUDocument,
    store: AgentStore,
    *,
    planner: SlidePlannerCaller,
    refiner: SlideRefinerCaller | None = None,
    extractor: ExtractorCaller | None = None,
    reconciler: ReconcilerCaller | None = None,
    embedder: Any | None = None,
    config: EvolutionConfig | None = None,
    on_status: StatusCallback | None = None,
) -> Any:
    """构造 5 节点 LangGraph PPT 自迭代子图。

    节点拓扑：
    `prepare_and_start` → `plan_slides` → `build_and_check`
        ├─ (未通过且未达返工上限) → `refine_slides` → `build_and_check`
        └─ (通过或达上限) → `persist_and_evolve` → END
    """
    cfg = config or EvolutionConfig()
    effective_refiner = refiner if refiner is not None else planner

    def _emit(stage: str, msg: str) -> None:
        if on_status is not None:
            on_status(stage, msg)

    def prepare_and_start(state: PptGraphState) -> dict[str, Any]:
        """节点 1：提取 MinerU 论文素材 + 调用 v3.2 `start_ppt_generation()` 编译规则并落盘注入表。"""
        _emit("prepare_and_start", "正在提取论文结构与高清图表并编译进化规则…")
        materials, visual_map = extract_paper_materials_for_ppt(document)
        title = (state.get("title") or "").strip() or materials["paper_title"]
        audience = (state.get("audience") or "").strip() or "学术组会"
        scenes = state.get("scenes") or None

        started = start_ppt_generation(
            store,
            paper_id=state["paper_id"],
            title=title,
            scenes=scenes,
            audience=audience,
            config=cfg,
            run_id=state.get("run_id") or None,
        )
        tpl_id = (state.get("template_id") or "").strip() or None
        if tpl_id:
            store.update_ppt_run(started["run"]["run_id"], template_id=tpl_id)
        return {
            "title": title,
            "audience": audience,
            "scenes": started["compiled"]["scenes"],
            "template_id": tpl_id,
            "run_id": started["run"]["run_id"],
            "compiled": started["compiled"],
            "materials": materials,
            "visual_map": visual_map,
            "refine_count": 0,
            "status": "running",
        }

    def plan_slides(state: PptGraphState) -> dict[str, Any]:
        """节点 2：依据静态内核 + v3.2 生效规则规划受控版式 DeckSpec 并绑定真实原图路径。"""
        _emit("plan_slides", "正在规划 PPT 结构、受控版式与逐页讲稿…")
        compiled = state["compiled"]
        raw_deck = planner({
            "system_prompt": compiled["full_system_prompt"],
            "user_guide": _PPT_PLANNER_USER_GUIDE,
            "paper_materials": state["materials"],
            "title": state["title"],
            "audience": state["audience"],
            "scenes": state["scenes"],
            "slide_count_hint": int(state.get("slide_count_hint") or 7),
        })
        deck = _bind_visual_paths(DeckSpec.from_dict(raw_deck), state["visual_map"])
        return {"deck": deck.to_dict()}

    def build_and_check(state: PptGraphState) -> dict[str, Any]:
        """节点 3：使用 python-pptx 渲染 `.pptx` + 讲稿，并执行无打分二元静态质检。"""
        attempt = int(state.get("refine_count") or 0) + 1
        _emit("build_and_check", f"正在生成幻灯片并执行第 {attempt} 轮版面质检…")
        deck = DeckSpec.from_dict(state["deck"])
        report = inspect_deck_static(deck)

        out_dir = Path(state["output_dir"])
        run_id = state["run_id"]
        pptx_path = out_dir / f"{run_id}.pptx"
        script_path = out_dir / f"{run_id}_script.md"
        tpl_path: str | None = None
        tpl_meta: dict[str, Any] | None = None
        tpl_id = (state.get("template_id") or "").strip()
        if tpl_id:
            try:
                tpl_meta = store.get_ppt_template(tpl_id)
                tpl_path = tpl_meta.get("file_path")
            except KeyError:
                tpl_meta = None
                tpl_path = None
        build_res = build_pptx_and_script(
            deck,
            pptx_path=pptx_path,
            script_path=script_path,
            template_path=tpl_path,
            template_meta=tpl_meta,
        )
        return {
            "build_result": build_res,
            "check_report": report,
        }

    def refine_slides(state: PptGraphState) -> dict[str, Any]:
        """节点 4：根据静态质检定位的 blocking_issues / advisory_issues 执行局部返工。"""
        next_round = int(state.get("refine_count") or 0) + 1
        _emit("refine_slides", f"发现版面阻塞项，正在执行第 {next_round} 轮自动返工…")
        compiled = state["compiled"]
        raw_patched = effective_refiner({
            "system_prompt": compiled["full_system_prompt"],
            "user_guide": _PPT_REFINER_USER_GUIDE,
            "current_deck": state["deck"],
            "check_report": state["check_report"],
            "visuals": state["materials"].get("visuals") or [],
        })
        deck = _bind_visual_paths(DeckSpec.from_dict(raw_patched), state["visual_map"])
        return {
            "deck": deck.to_dict(),
            "refine_count": next_round,
        }

    def persist_and_evolve(state: PptGraphState) -> dict[str, Any]:
        """节点 5：落盘产物与诊断报告、执行 v3.2 保守幂等静态归因，并按需提炼半自动候选规则。"""
        _emit("persist_and_evolve", "正在保存产物、记录保守归因并提炼候选进化规则…")
        run_id = state["run_id"]
        build_res = state["build_result"]
        report = state["check_report"]

        store.update_ppt_run(
            run_id,
            status="completed",
            title=state["title"],
            pptx_path=build_res["pptx_path"],
            script_path=build_res["script_path"],
            outline=state["deck"],
            check_report=report,
        )

        # v3.2 保守静态归因：仅零缺陷客观维度记 static_clean (+1)，style 不加分，报错不记有害
        static_attr = record_static_check_outcome(store, run_id=run_id, check_report=report)

        proposals: dict[str, Any] = {
            "run_id": run_id,
            "created": [],
            "superseded_candidates": [],
            "reinforced": [],
            "delete_suggestions": [],
        }
        if state.get("auto_propose_rules", True) and report.get("issues"):
            proposals = propose_rules_from_run(
                store,
                run_id=run_id,
                extractor=extractor,
                reconciler=reconciler,
                embedder=embedder,
            )

        return {
            "static_attribution": static_attr,
            "rule_proposals": proposals,
            "status": "completed",
        }

    def _route_after_check(state: PptGraphState) -> str:
        report = state.get("check_report") or {}
        refine_count = int(state.get("refine_count") or 0)
        max_refines = int(state.get("max_refines") or 0)
        if not report.get("passed") and refine_count < max_refines:
            return "refine_slides"
        return "persist_and_evolve"

    builder = StateGraph(PptGraphState)
    builder.add_node("prepare_and_start", prepare_and_start)
    builder.add_node("plan_slides", plan_slides)
    builder.add_node("build_and_check", build_and_check)
    builder.add_node("refine_slides", refine_slides)
    builder.add_node("persist_and_evolve", persist_and_evolve)

    builder.add_edge(START, "prepare_and_start")
    builder.add_edge("prepare_and_start", "plan_slides")
    builder.add_edge("plan_slides", "build_and_check")
    builder.add_conditional_edges(
        "build_and_check",
        _route_after_check,
        {
            "refine_slides": "refine_slides",
            "persist_and_evolve": "persist_and_evolve",
        },
    )
    builder.add_edge("refine_slides", "build_and_check")
    builder.add_edge("persist_and_evolve", END)

    return builder.compile()


def run_ppt_agent(
    *,
    paper_id: str,
    document: MinerUDocument,
    store: AgentStore,
    planner: SlidePlannerCaller,
    output_dir: str | Path,
    refiner: SlideRefinerCaller | None = None,
    extractor: ExtractorCaller | None = None,
    reconciler: ReconcilerCaller | None = None,
    embedder: Any | None = None,
    title: str = "",
    audience: str = "学术组会",
    scenes: list[str] | None = None,
    template_id: str | None = None,
    slide_count_hint: int = 7,
    max_refines: int = 2,
    auto_propose_rules: bool = True,
    config: EvolutionConfig | None = None,
    run_id: str | None = None,
    on_status: StatusCallback | None = None,
) -> dict[str, Any]:
    """执行一次完整的科研论文 PPT 自迭代生成任务，异常时可靠将 `ppt_runs.status` 标为 `failed`。"""
    graph = build_ppt_agent_graph(
        document,
        store,
        planner=planner,
        refiner=refiner,
        extractor=extractor,
        reconciler=reconciler,
        embedder=embedder,
        config=config,
        on_status=on_status,
    )
    initial_state: PptGraphState = {
        "paper_id": paper_id.strip(),
        "title": title.strip(),
        "audience": audience.strip() or "学术组会",
        "scenes": list(scenes) if scenes else [],
        "template_id": (template_id or "").strip() or None,
        "slide_count_hint": max(3, min(int(slide_count_hint), 20)),
        "output_dir": str(Path(output_dir)),
        "max_refines": max(0, min(int(max_refines), 5)),
        "refine_count": 0,
        "auto_propose_rules": bool(auto_propose_rules),
    }
    if run_id:
        initial_state["run_id"] = run_id.strip()

    try:
        final_state = graph.invoke(initial_state)
    except Exception as exc:
        # 若 prepare_and_start 已登记 run_id，确保数据库状态可靠收口为 failed
        failed_run_id = initial_state.get("run_id")
        if not failed_run_id:
            recent = store.list_ppt_runs(paper_id=paper_id.strip(), limit=1)
            if recent and recent[0]["status"] == "running":
                failed_run_id = recent[0]["run_id"]
        if failed_run_id:
            try:
                store.update_ppt_run(
                    failed_run_id,
                    status="failed",
                    error=f"{type(exc).__name__}: {exc}",
                )
            except Exception:
                pass
        raise

    return {
        "run_id": final_state["run_id"],
        "paper_id": final_state["paper_id"],
        "title": final_state["title"],
        "audience": final_state["audience"],
        "scenes": final_state["scenes"],
        "rule_version": final_state["compiled"]["version"],
        "injected_rule_ids": final_state["compiled"]["rule_ids"],
        "consolidation_recommended": final_state["compiled"]["consolidation_recommended"],
        "consolidation_required": final_state["compiled"]["consolidation_required"],
        "pptx_path": final_state["build_result"]["pptx_path"],
        "script_path": final_state["build_result"]["script_path"],
        "slide_count": final_state["build_result"]["slide_count"],
        "refine_count": final_state["refine_count"],
        "check_report": final_state["check_report"],
        "static_attribution": final_state["static_attribution"],
        "rule_proposals": final_state["rule_proposals"],
        "deck": final_state["deck"],
    }


def make_openai_ppt_planner(client: OpenAI, *, model: str, temperature: float = 0.3) -> SlidePlannerCaller:
    """构造基于 OpenAI 兼容接口的 PPT 规划器回调。"""

    def _call(payload: dict[str, Any]) -> dict[str, Any]:
        sys_prompt = str(payload.get("system_prompt") or "")
        user_guide = str(payload.get("user_guide") or _PPT_PLANNER_USER_GUIDE)
        user_body = {k: v for k, v in payload.items() if k not in ("system_prompt", "user_guide")}
        messages = [
            {"role": "system", "content": sys_prompt},
            {"role": "user", "content": f"{user_guide}\n\n{json.dumps(user_body, ensure_ascii=False, indent=2)}"},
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


def make_openai_ppt_refiner(client: OpenAI, *, model: str, temperature: float = 0.2) -> SlideRefinerCaller:
    """构造基于 OpenAI 兼容接口的 PPT 局部返工回调。"""

    def _call(payload: dict[str, Any]) -> dict[str, Any]:
        sys_prompt = str(payload.get("system_prompt") or "")
        user_guide = str(payload.get("user_guide") or _PPT_REFINER_USER_GUIDE)
        user_body = {k: v for k, v in payload.items() if k not in ("system_prompt", "user_guide")}
        messages = [
            {"role": "system", "content": sys_prompt},
            {"role": "user", "content": f"{user_guide}\n\n{json.dumps(user_body, ensure_ascii=False, indent=2)}"},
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

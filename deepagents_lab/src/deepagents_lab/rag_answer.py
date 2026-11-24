"""【调试入口 / 公共引用校验】单轮无记忆多模态 RAG 问答脚本。

说明：产品主路径的多轮、标签与可控 Agent 编排已迁移至 `agent/` + `zilliz_store.py`；
本模块的 CLI 仅保留作早期单轮调试脚本，其中的 `verify_citations` 由 `agent/graph.py` 复用。
"""

import argparse
import json
import re
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

from openai import APIError, APIStatusError, OpenAI

from .answer_context import build_answer_context
from .mineru import MinerUDocument
from .object_enrich import _encode_image_data_url, _resolve_vlm_config, load_enrichment_cache
from .parent_chlid import build_parent_child
from .visual_search import VisualIndex

_SYSTEM_PROMPT = (
    "你是严谨的科研论文问答助手。请严格依据提供的论文证据片段、展开父块正文和官方裁图回答用户问题。\n"
    "要求：\n"
    "1. 关键事实、方法、数值或图表结论后必须使用对应的引用编号标注出处，例如 [E1]、[R1]；\n"
    "2. 只能使用本轮提供的引用编号，严禁编造不存在的编号；\n"
    "3. 对于图、表、公式，请直接依据附带的官方裁图仔细核对内容与数值，不要凭空补全看不清的细节；\n"
    "4. 如果提供的材料不足以回答问题的某一部分，请明确说明缺失的信息，不要猜测。"
)

_CITATION_PATTERN = re.compile(r"\[([ER][1-9][0-9]*)\]")

# AnswerCaller 接收完整 messages 列表并返回模型生成的纯文本回答。
AnswerCaller = Callable[[list[dict]], str]


def verify_citations(answer: str, allowed_ids: list[str]) -> dict:
    """提取回答中的引用标记并核对是否全部落在允许集合内。

    参数：
        answer：模型生成的原始回答文本。
        allowed_ids：本轮证据包中允许引用的合法编号列表（如 E1、R1）。
    """
    allowed_set = set(allowed_ids)
    seen: set[str] = set()
    valid: list[str] = []
    invalid: list[str] = []
    for match in _CITATION_PATTERN.finditer(answer):
        cid = match.group(1)
        if cid in seen:
            continue
        seen.add(cid)
        if cid in allowed_set:
            valid.append(cid)
        else:
            invalid.append(cid)
    return {
        "valid": valid,
        "invalid": invalid,
        "allowed": list(allowed_ids),
        "ok": not invalid,
    }


def build_multimodal_messages(
    question: str,
    context: dict,
) -> tuple[list[dict], list[str], list[dict]]:
    """把检索证据包组装成 OpenAI 兼容的多模态消息，并收集引用集合与送图清单。

    参数：
        question：用户的原始自然语言问题。
        context：build_answer_context() 返回的字典，包含 evidence 与 parent_contexts。

    返回：
        三元组 (messages, allowed_citation_ids, sent_images)。
        对象有可用裁图时直接附带裁图，不重复塞入冗长 HTML；缺裁图时回退原始文本。
    """
    # allowed_ids 记录本轮所有合法引用编号（直接命中为 E1..En，父块关联对象为 R1..Rm）。
    allowed_ids: list[str] = []
    # sent_images 记录实际编码发给模型的裁图清单，供调用方审计与展示。
    sent_images: list[dict] = []
    seen_image_paths: set[str] = set()
    text_sections: list[str] = [f"用户问题：{question}"]
    # image_parts 暂存 (图前说明文字, 本地裁图路径)，最后按顺序拼到多模态 user_content 末尾。
    image_parts: list[tuple[str, Path]] = []

    def _register_image(cid: str, kind: str, pdf_pages: list[int], image_info: dict | None) -> bool:
        """校验本地裁图存在后登记到待发送清单，按路径去重。

        参数：
            cid：该对象对应的引用编号（如 E1 或 R1）。
            kind：对象类型（figure、table 或 formula）。
            pdf_pages：来源 PDF 页码列表，从 1 开始。
            image_info：证据项中的 image 字段字典或 None。
        """
        if not image_info or not image_info.get("path"):
            return False
        path = Path(image_info["path"])
        resolved = str(path.resolve())
        if not path.is_file() or resolved in seen_image_paths:
            return False
        seen_image_paths.add(resolved)
        page_label = ",".join(str(p) for p in pdf_pages) if pdf_pages else "?"
        label = f"以下官方裁图对应 [{cid}]（{kind}，PDF 第 {page_label} 页）："
        image_parts.append((label, path))
        sent_images.append({
            "citation_id": cid,
            "kind": kind,
            "pdf_pages": list(pdf_pages),
            "path": resolved,
        })
        return True

    # 1) 整理直接检索命中的证据（evidence）：正文直接给原文，对象优先走裁图、缺图才兜底原文。
    evidence_lines: list[str] = []
    for item in context.get("evidence", []):
        cid = item["citation_id"]
        allowed_ids.append(cid)
        kind = item["kind"]
        pages = item.get("pdf_pages") or []
        page_str = ",".join(str(p) for p in pages)
        if kind == "text":
            section = item.get("section") or "正文"
            evidence_lines.append(f"[{cid}]（正文，章节：{section}，PDF 第 {page_str} 页）\n{item.get('text', '')}")
            continue

        has_img = _register_image(cid, kind, pages, item.get("image"))
        header = f"[{cid}]（{kind}，PDF 第 {page_str} 页）"
        details: list[str] = []
        if item.get("caption_text"):
            details.append(f"题注：{item['caption_text']}")
        if has_img:
            # 图、表、公式已有裁图时不再塞冗长 HTML，直接让多模态模型看原图。
            details.append("已附带官方裁图，请直接查看下方对应图片。")
        else:
            # 仅当 MinerU 偶发缺裁图时，回退原始 LaTeX 或表格 HTML，避免丢失信息。
            fallback = item.get("latex") or item.get("html") or ""
            if fallback:
                details.append(f"（无可用裁图，原始解析内容）\n{fallback[:2500]}")
        evidence_lines.append(header + ("\n" + "\n".join(details) if details else ""))

    if evidence_lines:
        text_sections.append("=== 检索命中的证据 ===\n" + "\n\n".join(evidence_lines))

    # 2) 整理展开的正文父块及顺藤摸瓜带出的同父块关联对象（编号 R1、R2...）。
    related_counter = 0
    parent_lines: list[str] = []
    for parent in context.get("parent_contexts", []):
        block_lines = [f"父块 {parent['parent_id']} 正文：\n{parent.get('text', '')}"]
        for obj in parent.get("related_objects", []):
            related_counter += 1
            rcid = f"R{related_counter}"
            allowed_ids.append(rcid)
            kind = obj.get("kind", "object")
            pages = obj.get("pdf_pages") or []
            page_str = ",".join(str(p) for p in pages)
            has_img = _register_image(rcid, kind, pages, obj.get("image"))
            desc = f"[{rcid}]（同父块关联 {kind}，PDF 第 {page_str} 页）"
            if obj.get("caption_text"):
                desc += f" 题注：{obj['caption_text']}"
            if has_img:
                desc += "（已附带官方裁图）"
            elif obj.get("latex") or obj.get("html"):
                raw = (obj.get("latex") or obj.get("html") or "")[:1500]
                desc += f"\n（无可用裁图，原始内容）{raw}"
            block_lines.append(desc)
        parent_lines.append("\n".join(block_lines))

    if parent_lines:
        text_sections.append("=== 展开的正文父块与关联对象 ===\n" + "\n\n".join(parent_lines))

    # 3) 组装 OpenAI 兼容多模态消息：先放汇总文本，再按“文字标签 + base64 图片”成对附在后面。
    user_content: list[dict] = [{"type": "text", "text": "\n\n".join(text_sections)}]
    for label, path in image_parts:
        user_content.append({"type": "text", "text": label})
        user_content.append({"type": "image_url", "image_url": {"url": _encode_image_data_url(path)}})

    messages = [
        {"role": "system", "content": _SYSTEM_PROMPT},
        {"role": "user", "content": user_content},
    ]
    return messages, allowed_ids, sent_images


def make_vlm_answerer(
    client: OpenAI,
    model: str,
    *,
    on_usage: Callable[[Any], None] | None = None,
    on_token_getter: Callable[[], Callable[[str], None] | None] | None = None,
    thinking_getter: Callable[[], bool | None] | None = None,
) -> AnswerCaller:
    """构造调用 OpenAI 兼容多模态聊天接口的回答器，支持按需流式输出 token 与按需思考模式。

    参数：
        client：已配置密钥与地址的 OpenAI 客户端，由调用方管理生命周期。
        model：支持图文输入的回答模型 ID。
        on_usage：可选用量统计回调，接收 OpenAI 响应对象以累加 token 消耗。
        on_token_getter：可选获取当前上下文流式 token 回调的函数。
        thinking_getter：可选返回本轮是否开启思考模式（`True`/`False`/`None`）的回调。
    """
    thinking_supported = {"value": True}

    def _create_completion(kwargs: dict[str, Any], enable_thinking: bool | None) -> Any:
        """发起聊天补全请求；若上游接口不支持 enable_thinking 参数则自动降级重试。

        参数：
            kwargs：传给 `client.chat.completions.create` 的基础参数字典。
            enable_thinking：期望的思考模式开关，None 表示不传递该参数。
        """
        if enable_thinking is not None and thinking_supported["value"]:
            try:
                return client.chat.completions.create(
                    **kwargs,
                    extra_body={"enable_thinking": enable_thinking},
                )
            except APIStatusError as exc:
                if getattr(exc, "status_code", None) in (400, 422):
                    thinking_supported["value"] = False
                else:
                    raise
        return client.chat.completions.create(**kwargs)

    def call(messages: list[dict]) -> str:
        """发送多模态消息并返回完整回答文本；非正常截断时抛错。

        参数：
            messages：build_multimodal_messages() 构造的消息列表。
        """
        on_token = on_token_getter() if on_token_getter is not None else None
        enable_thinking = thinking_getter() if thinking_getter is not None else None
        if on_token is not None:
            stream = _create_completion(
                {
                    "model": model,
                    "messages": messages,
                    "temperature": 0.1,
                    "stream": True,
                    "stream_options": {"include_usage": True},
                },
                enable_thinking,
            )
            parts: list[str] = []
            finish_reason: str | None = None
            for chunk in stream:
                if on_usage is not None and getattr(chunk, "usage", None) is not None:
                    on_usage(chunk)
                choices = getattr(chunk, "choices", None) or []
                if not choices:
                    continue
                delta = getattr(choices[0], "delta", None)
                piece = getattr(delta, "content", None) if delta is not None else None
                if piece:
                    parts.append(piece)
                    on_token(piece)
                if getattr(choices[0], "finish_reason", None):
                    finish_reason = choices[0].finish_reason
            if finish_reason not in (None, "stop"):
                raise RuntimeError(f"模型回答未正常结束：{finish_reason}")
            text = "".join(parts).strip()
            if not text:
                raise RuntimeError("模型返回了空回答。")
            return text

        response = _create_completion(
            {
                "model": model,
                "messages": messages,
                "temperature": 0.1,
            },
            enable_thinking,
        )
        if on_usage is not None:
            on_usage(response)
        choice = response.choices[0]
        if choice.finish_reason != "stop":
            raise RuntimeError(f"模型回答未正常结束：{choice.finish_reason}")
        text = (choice.message.content or "").strip()
        if not text:
            raise RuntimeError("模型返回了空回答。")
        return text

    return call


def answer_question(
    question: str,
    context: dict,
    caller: AnswerCaller,
) -> dict:
    """结合检索证据包调用多模态回答器，并对输出引用做合法性校验。

    参数：
        question：用户的自然语言问题，不得为空白。
        context：build_answer_context() 返回的证据与父块上下文。
        caller：接收 messages 列表并返回回答文本的调用函数（便于离线替换）。
    """
    if not question.strip():
        raise ValueError("问题不能为空。")
    if not context.get("evidence") and not context.get("parent_contexts"):
        return {
            "question": question,
            "answer": "未在当前论文中检索到与该问题相关的证据片段，无法直接作答。",
            "used_model": False,
            "citations": {"valid": [], "invalid": [], "allowed": [], "ok": True},
            "sent_images": [],
            "evidence": [],
            "parent_contexts": [],
        }

    messages, allowed_ids, sent_images = build_multimodal_messages(question, context)
    answer_text = caller(messages).strip()
    citations = verify_citations(answer_text, allowed_ids)
    return {
        "question": question,
        "answer": answer_text,
        "used_model": True,
        "citations": citations,
        "sent_images": sent_images,
        "evidence": context.get("evidence", []),
        "parent_contexts": context.get("parent_contexts", []),
    }


def main() -> None:
    """命令行端到端入口：检索论文（支持落盘索引与向量）并生成带引用的多模态回答。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("query", help="自然语言论文问题")
    parser.add_argument("--mineru", type=Path, required=True, help="已解包的 MinerU 结果目录")
    parser.add_argument("--paper-id", help="论文标识，默认使用结果目录名")
    parser.add_argument("--enrichment", type=Path, help="可选的对象语义增强缓存 JSON")
    parser.add_argument("--index-dir", type=Path, help="可选的本地索引持久化目录；存在时直接加载")
    parser.add_argument("--vector", action="store_true", help="启用百炼向量混合检索，可能计费")
    parser.add_argument("--env-file", type=Path, default=Path(".env"), help="模型配置文件路径，不输出配置内容")
    parser.add_argument("--k", type=int, default=12, help="各召回通道的候选上限（默认 12）")
    parser.add_argument("--top-k", type=int, default=6, help="入选证据上限（默认 6）")
    parser.add_argument("--max-parents", type=int, default=2, help="最多展开的不重复父块数（默认 2）")
    parser.add_argument("--max-images", type=int, default=4, help="单轮最多发送的裁图数量（默认 4）")
    parser.add_argument("--json", action="store_true", help="输出完整结构化 JSON 结果")
    args = parser.parse_args()

    if not args.query.strip() or args.k < 1 or args.top_k < 1:
        parser.error("问题不得为空，--k 和 --top-k 必须为正整数。")

    try:
        vlm_key, vlm_url, vlm_model = _resolve_vlm_config(args.env_file)
    except ValueError as error:
        parser.error(str(error))

    document = MinerUDocument(args.mineru)
    paper_id = args.paper_id or document.directory.name
    can_load = (
        args.index_dir is not None
        and (args.index_dir / "index_meta.json").is_file()
        and (not args.vector or (args.index_dir / "vectors.json").is_file())
    )
    enriched = load_enrichment_cache(args.enrichment) if (not can_load and args.enrichment is not None) else None

    if args.vector:
        from dotenv import dotenv_values
        from .vector_search import BailianEmbeddings

        config = dotenv_values(args.env_file, encoding="utf-8-sig", interpolate=False)
        emb_key, emb_url = config.get("DASHSCOPE_API_KEY"), config.get("DASHSCOPE_BASE_URL")
        if not emb_key or not emb_url:
            parser.error("向量检索需要 DASHSCOPE_API_KEY 和 DASHSCOPE_BASE_URL。")
        try:
            with OpenAI(api_key=emb_key, base_url=emb_url, timeout=60.0, max_retries=0) as emb_client:
                embeddings = BailianEmbeddings(emb_client)
                if can_load:
                    index = VisualIndex.load(args.index_dir, document, embeddings)
                    parents = index.parents
                else:
                    parents, children = build_parent_child(document, paper_id)
                    index = VisualIndex(paper_id, document, embeddings, text_children=children,
                                        parents=parents, enriched_summaries=enriched)
                    if args.index_dir is not None:
                        index.save(args.index_dir)
                hits = index.search(args.query, k=args.k)
        except APIError as error:
            raise SystemExit(f"百炼向量调用失败：{type(error).__name__}") from None
    else:
        if can_load:
            index = VisualIndex.load(args.index_dir, document)
            parents = index.parents
        else:
            parents, children = build_parent_child(document, paper_id)
            index = VisualIndex(paper_id, document, text_children=children,
                                parents=parents, enriched_summaries=enriched)
            if args.index_dir is not None:
                index.save(args.index_dir)
        hits = index.search(args.query, k=args.k)

    # 图、表、公式统一附带官方裁图送给多模态回答模型，由 max_images 控制单轮上限。
    context = build_answer_context(
        hits,
        parents,
        expand_parent=True,
        visual_index=index,
        image_kinds=("figure", "table", "formula"),
        top_k=args.top_k,
        max_parents=args.max_parents,
        max_images=args.max_images,
    )
    print(f"将把检索文本和最多 {args.max_images} 张官方裁图发给 .env 中配置的回答模型，可能计费。", file=sys.stderr)
    try:
        with OpenAI(api_key=vlm_key, base_url=vlm_url, timeout=120.0, max_retries=0) as vlm_client:
            result = answer_question(args.query, context, make_vlm_answerer(vlm_client, vlm_model))
    except (APIError, RuntimeError, ValueError) as error:
        raise SystemExit(f"回答生成失败：{type(error).__name__}") from None

    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return

    print(result["answer"])
    print("\n--- 引用核验 ---")
    c = result["citations"]
    print(f"合法引用：{c['valid'] or '无'} | 非法引用：{c['invalid'] or '无'} | 校验通过：{c['ok']}")
    if result["sent_images"]:
        print("已发送裁图：")
        for img in result["sent_images"]:
            print(f"  - [{img['citation_id']}] {img['kind']} (p.{','.join(map(str, img['pdf_pages']))}): {img['path']}")


if __name__ == "__main__":
    main()

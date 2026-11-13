import json
from pathlib import Path

from context_builder import build_context
from conversation_thread import start_thread, append_message
from region_annotation import Region, create_region_annotation
from run_store import save_run

from answer_question import answer_question

from formula_verifier import transcribe_formula
from citation_checker import check_citations
# 1. 创建区域：坐标只是测试值，不代表式（5）的实际位置。
# 此脚本位于 <项目根目录>/src/deepagents_lab/，向上两层回到项目根目录。
project_root = Path(__file__).resolve().parents[2]

import_dir = project_root / "imports" / "yang2022"

manifest = json.loads(
    (import_dir / "manifest.json").read_text(encoding="utf-8")
)

paper_id = manifest["paper_id"]

image_path = (
    project_root
    / "imports"
    / "yang2022"
    / "pages"
    / "images"
    / "page-5.png"
)

annotation = create_region_annotation(
    paper_id=paper_id,
    pdf_page=5,
    region=Region(x0=10, y0=10, x1=100, y1=100),
    selected_text="σ = P3 − P2",
    image_path=image_path,
    question="式（5）是什么意思？",
)

# 2. 创建会话，start_thread 会自动加入第一条用户消息。
thread = start_thread(
    thread_id="test-thread-001",
    paper_id=annotation.paper_id,
    pdf_page=annotation.pdf_page,
    question=annotation.question,
    selected_text=annotation.selected_text,
)


from search_evidence import search_evidence

current_question = thread.question
keywords = ["最大偏差", "有功功率"]

formula_result = transcribe_formula(
    annotation.image_path,
    formula_number="5",
)

while True:

    print("\n本轮问题：", current_question)

    results = search_evidence(
        import_dir=import_dir,
        keywords=keywords,
        top_k=3,
    )

    for result in results:
        print(
            "候选页：", result["evidence"]["pdf_page"],
            "命中词：", result["matched_keywords"],
        )

    # 1. 根据当前完整会话，重新构造本轮上下文。
    context = build_context(
        thread=thread,
        annotation=annotation,
        evidence=[result["evidence"] for result in results],
        confirmed_conclusions=[],
        max_recent_messages=6,
    )

    # 当前先复用式（5）的视觉转录。
    context["formula_checks"] = [
        {
            "pdf_page": annotation.pdf_page,
            "formula_number": "5",
            "selected_text": annotation.selected_text,
            "visual_transcription": formula_result["transcription"],
            "method": formula_result["method"],
            "model": formula_result["model"],
            "status": formula_result["status"],
        }
    ]

    # 2. 生成回答并检查引用。
    answer = answer_question(context)
    citation_check = check_citations(
        answer,
        context["evidence"],
    )

    print("\n模型回答：\n", answer)
    print("\n引用检查：", citation_check)

    # 3. 每次回答都进入历史，同时保留检查结果。
    # 未知 ID 不写进正式的 evidence_ids。
    append_message(
        thread,
        role="assistant",
        content=answer,
        evidence_ids=[
            evidence_id
            for evidence_id in citation_check["cited_ids"]
            if evidence_id not in citation_check["unknown_ids"]
        ],
    )

    # 保存本轮快照供回查，不需要再读回来才能继续会话。
    save_run(
        output_dir=project_root / "runs",
        context=context,
        answer=answer,
        citation_check=citation_check,
    )

    if citation_check["unknown_ids"]:
        print("注意：本轮存在未知引用，回答需要复核。")

    # 4. 获取下一问；退出指令不写入会话。
    question = input("\n追问（输入 /quit 退出）：").strip()

    while not question:
        question = input("问题不能为空，请重新输入：").strip()

    if question in {"/quit","quit","q","退出"}:
        break

    keyword_text = input(
        "本轮检索关键词（多个词用中文逗号或英文逗号分隔）："
    ).strip()

    while not keyword_text.replace("，", ",").strip(", "):
        keyword_text = input("请至少输入一个关键词：").strip()

    keywords = [
        word.strip()
        for word in keyword_text.replace("，", ",").split(",")
        if word.strip()
    ]

    current_question = question

    append_message(
        thread,
        role="user",
        content=question,
    )
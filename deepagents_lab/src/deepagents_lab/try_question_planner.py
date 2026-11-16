import json
from dataclasses import asdict
from pathlib import Path

from deepagents_lab.context_builder import build_context
from deepagents_lab.conversation_thread import start_thread
from deepagents_lab.paper_access import read_paper_pages
from deepagents_lab.question_planner import plan_question
from deepagents_lab.region_annotation import Region, RegionAnnotation
from deepagents_lab.qa_runner import run_qa
from deepagents_lab.citation_checker import check_citations
from deepagents_lab.run_store import save_run
from deepagents_lab.model_usage import format_token_usage, summarize_usage
from uuid import uuid4
import argparse

def main():
    # 当前脚本位于 src/deepagents_lab/ 下。
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--plan-only",
        action="store_true",
        help="只生成并检查计划",
    )
    args = parser.parse_args()
    project_root = Path(__file__).resolve().parents[2]
    import_dir = project_root / "imports" / "yang2022"

    manifest = json.loads(
        (import_dir / "manifest.json").read_text(encoding="utf-8")
    )
    paper_id = manifest["paper_id"]

    page_number = int(input("选区位于 PDF 第几页：").strip())
    selected_text = input("模拟选中的文字：").strip()
    question = input("用户问题：").strip()

    # 已知选区位置，先读取这一页的真实证据。
    page_result = read_paper_pages(
        import_dir=import_dir,
        paper_id=paper_id,
        pdf_pages=[page_number],
    )

    page_evidence = page_result["evidence"][0]
    image_path = (
        import_dir
        / page_evidence["page_region"]["image_path"]
    )

    # 当前仅模拟阅读器的选择事件。
    # 坐标仍是测试值，不能用于真实高亮或裁剪。
    annotation = RegionAnnotation(
        paper_id=paper_id,
        pdf_page=page_number,
        region=Region(10, 10, 100, 100),
        selected_text=selected_text,
        image_path=image_path,
        question=question,
    )

    thread = start_thread(
        thread_id="planner-demo",
        paper_id=paper_id,
        question=question,
        origin=annotation,
    )

    context = build_context(
        thread=thread,
        evidence=page_result["evidence"],
        confirmed_conclusions=[],
        current_region=annotation,
    )

    # 一并提供读取记录，明确当前只读了文本，没有发送图片。
    context["page_reads"] = page_result["reads"]

    print("\n本轮实际提供的证据：")
    for span in context["evidence"]:
        print(
            f"证据 ID：{span['id']}，"
            f"PDF 页码：{span['pdf_page']}"
        )

    print("\n读取记录：")
    print(
        json.dumps(
            context["page_reads"],
            ensure_ascii=False,
            indent=2,
        )
    )

    print("\n正在生成任务计划……")
    # 为本轮生成关联标识；它不是预算额度。
    budget_ref = uuid4().hex
    usage_records = []

    planning = plan_question(
        context,
        budget_ref=budget_ref,
        usage_records=usage_records,
    )

    plan = planning.question_plan

    context["query_plans"] = [
        asdict(item)
        for item in planning.query_plans
    ]
    # asdict将@dataclass转化为普通的dict
    context["initial_assessments"] = [
        asdict(item)
        for item in planning.initial_assessments
    ]

    print("\n任务计划：")
    print(
        json.dumps(
            asdict(plan),
            ensure_ascii=False,
            indent=2,
        )
    )

    print("\n取证计划：")
    print(json.dumps(
        context["query_plans"],
        ensure_ascii=False,
        indent=2,
    ))

    print("\n初始充分性判断：")
    print(json.dumps(
        context["initial_assessments"],
        ensure_ascii=False,
        indent=2,
    ))

    if args.plan_only:
        print("\n" + format_token_usage(summarize_usage(usage_records)))
        print("\n计划检查结束，未执行后续问答。")
        return

    print("\n开始执行问答……")

    result = run_qa(
        context=context,
        plan=plan,
        import_dir=import_dir,
        usage_records=usage_records,
    )

    answer = result["answer"]
    final_context = result["context"]
    print("\n" + format_token_usage(final_context["model_usage"]["summary"]))

    citation_check = check_citations(
        answer,
        final_context["evidence"],
    )

    output_path = save_run(
        output_dir=project_root / "runs",
        context=final_context,
        answer=answer,
        citation_check=citation_check,
    )

    print("\n实际工具调用：")
    for record in final_context["tool_trace"]:
        print(record["name"], record["arguments"])

    print("\n回答：")
    print(answer)

    print("\n引用 ID 检查：", citation_check)
    print("运行记录：", output_path)


if __name__ == "__main__":
    main()

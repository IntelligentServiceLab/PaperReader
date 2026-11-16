import json
from pathlib import Path

import deepagents_lab.figure_reader
from .formula_verifier import transcribe_formula
from .paper_access import read_paper_pages
from .figure_reader import read_figure

PAGE_PARAMETER = {
    "type": "integer",
    "minimum": 1,
    "description": "当前论文的 PDF 内页码，从 1 开始",
}


QA_TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "read_paper_page",
            "description": (
                "读取当前论文指定页的原始文本和证据定位。"
                "适合位置已知时读取正文、定义和上下文。"
                "不会读取页面图像，不代表公式或图表已核对。"
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "pdf_page": PAGE_PARAMETER,
                },
                "required": ["pdf_page"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "read_formula",
            "description": (
                "实际读取当前论文指定页的原页图像，"
                "转录指定编号的公式。"
                "保留看不清的部分，不判断数学推导是否正确。"
                "需要有公式编号线索，不要凭空猜测编号。"
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "pdf_page": PAGE_PARAMETER,
                    "formula_number": {
                        "type": "string",
                        "description": "公式编号，例如 5",
                    },
                },
                "required": ["pdf_page", "formula_number"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "read_figure",
            "description": (
                "实际读取当前论文指定页的指定图，"
                "检查图题、符号、曲线和相对位置。"
                "适合图形内容影响变量定义或解释时使用。"
                "提供具体需要查清的问题。"
                "不能把图中的一种情形推广为一般规律。"
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "pdf_page": PAGE_PARAMETER,
                    "figure_number": {
                        "type": "string",
                        "description": "图号，例如 6",
                    },
                    "question": {
                        "type": "string",
                        "description": "需要从这张图中查清的具体问题",
                    },
                },
                "required": [
                    "pdf_page",
                    "figure_number",
                    "question",
                ],
                "additionalProperties": False,
            },
        },
    },
]


def execute_qa_tool(
    name: str,
    arguments: str,
    import_dir: Path,
    paper_id: str,
    *,
    usage_records: list[dict] | None = None,
) -> dict:
    """执行模型请求的工具；论文目录由程序控制。"""
    expected_fields = {
        "read_paper_page": {"pdf_page"},
        "read_formula": {"pdf_page", "formula_number"},
        "read_figure": {
            "pdf_page",
            "figure_number",
            "question",
        },
    }

    if name not in expected_fields:
        raise ValueError(f"不支持的工具：{name}")

    try:
        args = json.loads(arguments)
    except json.JSONDecodeError as exc:
        raise ValueError("工具参数不是合法 JSON") from exc

    if (
        not isinstance(args, dict)
        or set(args) != expected_fields[name]
    ):
        raise ValueError(f"{name} 的参数字段不正确")

    page_number = args["pdf_page"]

    if type(page_number) is not int or page_number < 1:
        raise ValueError("pdf_page 必须是正整数")

    # 其余参数均应为非空字符串。
    for field in expected_fields[name] - {"pdf_page"}:
        value = args[field]

        if not isinstance(value, str) or not value.strip():
            raise ValueError(f"{field} 必须是非空字符串")

        args[field] = value.strip()

    page_result = read_paper_pages(
        import_dir=import_dir,
        paper_id=paper_id,
        pdf_pages=[page_number],
    )

    if name == "read_paper_page":
        return page_result

    span = page_result["evidence"][0]
    image_path = import_dir / span["page_region"]["image_path"]

    # 两类视觉记录都关联实际页面证据。
    source = {
        "paper_id": paper_id,
        "pdf_page": page_number,
        "evidence_id": span["id"],
    }

    if name == "read_formula":
        reading = transcribe_formula(
            image_path=image_path,
            formula_number=args["formula_number"],
            usage_records=usage_records,
        )

        return {
            **page_result,
            "formula_checks": [
                {**reading, **source}
            ],
        }

    reading = read_figure(
        image_path=image_path,
        figure_number=args["figure_number"],
        question=args["question"],
        usage_records=usage_records,
    )

    return {
        **page_result,
        "figure_checks": [
            {**reading, **source}
        ],
    }

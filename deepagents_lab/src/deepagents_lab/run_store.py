import json
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4


def save_run(
    output_dir: Path,
    context: dict,
    answer: str,
    citation_check: dict,
) -> Path:
    """保存一次问答运行，不将其自动标为用户确认。"""
    output_dir.mkdir(parents=True, exist_ok=True)

    run_id = uuid4().hex
    record = {
        "schema_version": "qa_run_v1",
        "run_id": run_id,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "status": "draft",
        "context": context,
        "answer": answer,
        "citation_check": citation_check,
    }

    output_path = output_dir / f"{run_id}.json"

    # x 模式：只创建新文件，已存在时拒绝覆盖。
    with output_path.open("x", encoding="utf-8") as file:
        json.dump(record, file, ensure_ascii=False, indent=2)

    return output_path
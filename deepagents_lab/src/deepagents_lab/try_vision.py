from pathlib import Path

from .image_input import load_page_image
from .llm_client import create_client
from .model_usage import format_token_usage, summarize_usage


project_root = Path(__file__).resolve().parents[2]
image_path = (
    project_root
    / "imports/yang2022/pages/images/page-5.png"
)


from .formula_verifier import transcribe_formula

usage_records = []
result = transcribe_formula(
    image_path, formula_number="5", usage_records=usage_records,
)
print(result["transcription"])
print(format_token_usage(summarize_usage(usage_records)))

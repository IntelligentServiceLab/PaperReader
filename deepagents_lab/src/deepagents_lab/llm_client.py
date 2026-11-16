import os
from pathlib import Path

from dotenv import load_dotenv
from openai import OpenAI


def create_client() -> tuple[OpenAI, str]:
    """加载项目配置，返回客户端和模型名称。"""
    project_root = Path(__file__).resolve().parents[2]

    # 明确指定项目的 .env，避免从其他目录误加载配置。
    # 默认不覆盖终端中已有的环境变量。
    load_dotenv(project_root / ".env")

    api_key = os.getenv("OPENAI_API_KEY")
    base_url = os.getenv("OPENAI_BASE_URL")
    model = os.getenv("MODEL_ID")

    if not api_key or not base_url or not model:
        raise ValueError(
            "缺少 OPENAI_API_KEY、OPENAI_BASE_URL 或 MODEL_ID"
        )

    client = OpenAI(
        api_key=api_key,
        base_url=base_url,
        timeout=60.0,
        max_retries=1,
    )

    return client, model

if __name__ == "__main__":
    from .model_usage import (
        format_token_usage, recorded_completion, summarize_usage,
    )

    client, model = create_client()
    usage_records = []

    response = recorded_completion(
        client,
        stage="client_demo",
        usage_records=usage_records,
        model=model,
        messages=[
            {
                "role": "user",
                "content": "请用一句话说明什么是论文证据定位。",
            }
        ],
        max_tokens=2000,
    )

    print(response.choices[0].message.content)
    print(format_token_usage(summarize_usage(usage_records)))


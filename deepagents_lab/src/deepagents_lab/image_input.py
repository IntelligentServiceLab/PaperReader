import base64
from pathlib import Path


def load_page_image(image_path: Path) -> dict:
    """读取导入器生成的 PNG，准备模型请求所需的图像数据。"""
    image_bytes = image_path.read_bytes()

    # 检查 PNG 文件签名，避免误把其他文件当图片发送。
    # 这只是格式初检，不代表图片内容清晰或公式正确。
    if not image_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError(f"不是有效的 PNG 文件头：{image_path}")

    encoded = base64.b64encode(image_bytes).decode("ascii")

    return {
        "media_type": "image/png",
        "base64_data": encoded,
    }
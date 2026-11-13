from dataclasses import dataclass
from pathlib import Path

"""用户鼠标框选中内容"""
@dataclass
class Region:
    x0: float
    y0: float
    x1: float
    y1: float
    coordinate_system: str = "image_pixel_top_left"


@dataclass
class RegionAnnotation:
    paper_id: str
    pdf_page: int
    region: Region
    selected_text: str
    image_path: Path
    question: str

def create_region_annotation(
    paper_id: str,
    pdf_page: int,
    region: Region,
    selected_text: str,
    image_path: Path,
    question: str,
) -> RegionAnnotation:
    if pdf_page < 1:
        raise ValueError("pdf_page 必须从 1 开始")

    if region.x0 >= region.x1:
        raise ValueError("区域的 x0 必须小于 x1")

    if region.y0 >= region.y1:
        raise ValueError("区域的 y0 必须小于 y1")

    if not image_path.is_file():
        raise FileNotFoundError(
            f"找不到原页图像：{image_path}"
        )

    return RegionAnnotation(
        paper_id=paper_id,
        pdf_page=pdf_page,
        region=region,
        selected_text=selected_text,
        image_path=image_path,
        question=question,
    )
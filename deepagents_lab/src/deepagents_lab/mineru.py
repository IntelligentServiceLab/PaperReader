"""导入官方 MinerU 结果 ZIP，提供内容块、来源与官方裁图。"""

import argparse
import json
import shutil
import tempfile
from collections import defaultdict
from pathlib import Path, PurePosixPath
from zipfile import BadZipFile, ZipFile


def _local_path(root: Path, relative: str) -> Path:
    """解析结果目录内的相对路径，拒绝跨目录或 Windows 盘符路径。

    参数：
        root：已解析为绝对路径的结果根目录。
        relative：ZIP 成员名或 JSON 中的相对资源路径。
    """
    path = PurePosixPath(relative)
    if not path.parts or path.is_absolute() or ".." in path.parts or "\\" in relative or ":" in relative:
        raise ValueError("MinerU 结果包含不安全的路径。")
    result = (root / path).resolve()
    if not result.is_relative_to(root):
        raise ValueError("MinerU 结果路径越出了目录。")
    return result


class MinerUDocument:
    """读取同一个 MinerU 结果目录中的内容块和布局。"""

    def __init__(self, directory: Path) -> None:
        """加载官方扁平内容列表和布局，保留原始阅读顺序。

        参数：
            directory：已解包的官方 ZIP 根目录，包含内容列表、布局和图片。
        """
        self.directory = directory.resolve()
        listings = list(self.directory.glob("*_content_list.json"))
        if len(listings) != 1:
            raise ValueError("结果目录应包含唯一的 *_content_list.json。")
        self.blocks = json.loads(listings[0].read_text(encoding="utf-8-sig"))
        if not isinstance(self.blocks, list) or any(
            not isinstance(b, dict) or type(b.get("page_idx")) is not int or b["page_idx"] < 0
            or not isinstance(b.get("type"), str) for b in self.blocks
        ):
            raise ValueError("MinerU 内容列表不是预期的扁平结构。")
        layout = json.loads((self.directory / "layout.json").read_text(encoding="utf-8-sig"))
        self._equations = defaultdict(list)
        for page in layout["pdf_info"]:
            width, height = page["page_size"]
            if width <= 0 or height <= 0:
                continue
            for block in page["para_blocks"]:
                if block["type"] != "interline_equation":
                    continue
                spans = [span for line in block.get("lines", []) for span in line.get("spans", [])]
                paths = {self.asset(span["image_path"]) for span in spans if span.get("image_path")}
                paths.discard(None)
                if len(paths) != 1:
                    continue
                x0, y0, x1, y1 = block["bbox"]
                box = (x0 * 1000 / width, y0 * 1000 / height, x1 * 1000 / width, y1 * 1000 / height)
                self._equations[page["page_idx"]].append((box, paths.pop()))

    def block_id(self, index: int) -> str:
        """给当前结果中的块分配可回查的 ID。

        参数：
            index：块在扁平内容列表中的下标，从 0 开始。
        """
        return f"p{self.blocks[index]['page_idx'] + 1}-b{index}"

    def source(self, index: int) -> dict:
        """返回原始块来源，坐标使用 MinerU 左上原点、0–1000 归一化空间。

        参数：
            index：块在扁平内容列表中的下标，从 0 开始。
        """
        block = self.blocks[index]
        return {"pdf_page": block["page_idx"] + 1, "source_block_id": self.block_id(index),
                "bbox": block.get("bbox")}

    def asset(self, relative: str | None) -> Path | None:
        """返回本地裁图的绝对路径；不存在时返回 None。

        参数：
            relative：ZIP 内 `images/` 下的路径，或 layout 中省略该前缀的文件名。
        """
        if not relative:
            return None
        if "/" not in relative:
            relative = "images/" + relative
        path = _local_path(self.directory, relative)
        return path if path.is_relative_to(self.directory / "images") and path.is_file() else None

    def equation_image(self, index: int) -> Path | None:
        """用同页的公式框对应 layout 裁图，匹配不唯一就留空。

        参数：
            index：内容列表中的公式块下标，从 0 开始。
        """
        block = self.blocks[index]
        bbox = block.get("bbox")
        if not bbox or block["type"] != "equation":
            return None
        # layout 的页面单位换算后，允许 content_list 归一化整数量化误差。
        matches = [path for box, path in self._equations.get(block["page_idx"], [])
                   if max(abs(a - b) for a, b in zip(box, bbox, strict=True)) <= 1.1]
        return matches[0] if len(matches) == 1 else None


def unpack_result(zip_path: Path, output: Path) -> MinerUDocument:
    """校验并解包 ZIP 到新目录，不修改原始 ZIP 或任何已有目录。

    参数：
        zip_path：从 MinerU 下载的原始结果 ZIP。
        output：尚不存在的输出目录，其父目录必须存在。
    """
    output = output.resolve()
    if output.exists():
        raise FileExistsError(f"结果目录已存在：{output}")
    with tempfile.TemporaryDirectory(prefix="mineru-", dir=output.parent) as temp:
        stage = Path(temp).resolve() / "result"
        stage.mkdir()
        with ZipFile(zip_path) as archive:
            for member in archive.infolist():
                target = _local_path(stage, member.filename)
                if member.is_dir():
                    target.mkdir(parents=True, exist_ok=True)
                else:
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with archive.open(member) as source, target.open("xb") as sink:
                        shutil.copyfileobj(source, sink)
        MinerUDocument(stage)
        stage.rename(output)
        # 发布后重新定位资源路径，不保留临时解包路径。
        return MinerUDocument(output)


def main() -> None:
    """离线校验并解包官方结果 ZIP。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("zip", type=Path, help="MinerU 结果 ZIP")
    parser.add_argument("output", type=Path, help="新的结果目录")
    args = parser.parse_args()
    try:
        doc = unpack_result(args.zip, args.output)
    except (OSError, ValueError, KeyError, BadZipFile) as error:
        parser.exit(1, f"解包失败：{error}\n")
    print(f"已导入 {len(doc.blocks)} 个内容块：{doc.directory}")


if __name__ == "__main__":
    main()

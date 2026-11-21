import argparse
import json
import re
from collections import Counter
from http.client import HTTPException
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, build_opener

# 第一版只支持当前样本的 DocMind 图片来源和 PNG 格式。
OSS_HOST = "docmind-api-cn-hangzhou.oss-cn-hangzhou.aliyuncs.com"
PNG_HEADER = b"\x89PNG\r\n\x1a\n"
MAX_BYTES = 20 * 1024 * 1024  # 单张下载的字节上限。


class NoRedirect(HTTPRedirectHandler):
    """拒绝重定向，不把签名请求转发给其他地址。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def figure_png_url(markdown: str) -> str | None:
    """从图块的 markdownContent 提取 PNG 地址；不支持的引用返回 None。"""
    match = re.fullmatch(r"\s*!\[[^\]]*\]\((https?://[^\s)]+)\)\s*", markdown)
    if not match:
        return None
    try:
        url = urlsplit(match[1])
    except ValueError:
        return None
    if url.netloc != OSS_HOST or not url.path.lower().endswith(".png") or url.fragment:
        return None
    # 只改协议，不改签名查询串；HTTPS 请求失败时不退回明文 HTTP。
    return url._replace(scheme="https").geturl()


def write_atomic(path: Path, data: bytes) -> None:
    """将 data 写入同目录临时文件，写完后替换目标 path。"""
    with NamedTemporaryFile(dir=path.parent, suffix=".part", delete=False) as file:
        part = Path(file.name)
        try:
            file.write(data)
            file.close()  # Windows 上要先关闭句柄，再替换目标文件。
            part.replace(path)
        finally:
            part.unlink(missing_ok=True)


def save_figure_assets(figures: list[dict], asset_dir: Path) -> dict:
    """保存 figures 中的 DocMind 原图，并在论文专用目录 asset_dir 写出清单。"""
    image_dir = asset_dir / "images"
    image_dir.mkdir(parents=True, exist_ok=True)
    opener = build_opener(NoRedirect())
    manifest = {}  # 键是 DocMind uniqueId，不是论文里的图号。

    for block in figures:
        block_id = block["uniqueId"]
        entry = {"pdf_page": block["pageNum"] + 1, "image_path": None}
        manifest[block_id] = entry

        # 限制 ID 格式，避免把缓存里的任意字符串拼进文件路径。
        if not re.fullmatch(r"[0-9a-f]{32}", block_id):
            entry["status"] = "invalid_block_id"
            continue

        relative_path = f"images/{block_id}.png"
        destination = asset_dir / relative_path
        if destination.is_file():
            with destination.open("rb") as file:
                if file.read(len(PNG_HEADER)) == PNG_HEADER:
                    entry.update(status="reused", image_path=relative_path)
                    continue

        url = figure_png_url(block.get("markdownContent") or "")
        if not url:
            entry["status"] = "unsupported_ref"
            continue

        try:
            with opener.open(url, timeout=20) as response:
                data = response.read(MAX_BYTES + 1)  # 多读一字节，用来判断是否超限。
        except HTTPError as error:
            entry["status"] = f"http_{error.code}"  # 不记录异常里的签名地址。
            error.close()
            continue
        except (OSError, HTTPException):
            entry["status"] = "download_failed"
            continue

        # 这是格式初筛，不是完整的 PNG 解码校验。
        if len(data) > MAX_BYTES or not data.startswith(PNG_HEADER):
            entry["status"] = "invalid_image"
            continue

        write_atomic(destination, data)
        entry.update(status="saved", image_path=relative_path)

    write_atomic(
        asset_dir / "manifest.json",
        json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8"),
    )
    return manifest


def main() -> int:
    """默认只离线统计图块；传入 --live 才下载原图。"""
    parser = argparse.ArgumentParser()
    parser.add_argument("cache", type=Path, help="DocMind 布局 JSON")
    parser.add_argument("asset_dir", type=Path, help="当前论文专用的资产目录")
    parser.add_argument("--live", action="store_true", help="实际请求并保存图片")
    args = parser.parse_args()

    layouts = json.loads(args.cache.read_text(encoding="utf-8-sig"))["Data"]["layouts"]
    figures = [block for block in layouts if block.get("type") == "figure"]
    print(f"figure_blocks={len(figures)}")
    if not args.live:
        return 0

    manifest = save_figure_assets(figures, args.asset_dir)
    counts = Counter(entry["status"] for entry in manifest.values())
    print(dict(counts))
    return int(any(status not in {"saved", "reused"} for status in counts))


if __name__ == "__main__":
    raise SystemExit(main())
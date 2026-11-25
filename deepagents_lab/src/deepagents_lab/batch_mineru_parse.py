"""批量调用 MinerU 官方 v4 API 解析目录中的 PDF 并离线解包，支持断点续传。"""

import argparse
import json
import os
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from dotenv import dotenv_values

from .mineru import unpack_result
from .run_mineru_parse import download, submit


def _slugify_stem(stem: str) -> str:
    """将 PDF 文件名主干转换为跨平台安全的短目录名。

    参数：
        stem：PDF 文件不含扩展名的文件名。
    """
    cleaned = re.sub(r"[^0-9A-Za-z\u4e00-\u9fff]+", "_", stem).strip("_")
    return cleaned[:64] or "paper"


def _load_state(state_path: Path) -> dict[str, str]:
    """读取已提交的 batch_id 状态表，避免中断后重复上传计费。

    参数：
        state_path：batch_state.json 文件路径。
    """
    if state_path.is_file():
        return json.loads(state_path.read_text(encoding="utf-8-sig"))
    return {}


def _save_state(state_path: Path, state: dict[str, str]) -> None:
    """将 batch_id 状态表原子持久化到磁盘。

    参数：
        state_path：目标 JSON 文件路径。
        state：文件名到 batch_id 的映射字典。
    """
    state_path.parent.mkdir(parents=True, exist_ok=True)
    state_path.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")


def main() -> None:
    """批量提交、轮询下载并解包指定目录中的全部 PDF 文件。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pdf-dir", type=Path, default=Path("static"), help="待解析 PDF 目录（默认 static）")
    parser.add_argument("--out-dir", type=Path, default=Path("output/corpus"), help="解包结果根目录（默认 output/corpus）")
    parser.add_argument("--zip-dir", type=Path, default=Path("output/corpus_zips"), help="原始 ZIP 缓存目录（默认 output/corpus_zips）")
    parser.add_argument("--env-file", type=Path, default=Path(".env"), help="读取 MINERU_API_TOKEN 的配置文件（默认 .env）")
    parser.add_argument("--skip", action="append", default=[], help="按前缀跳过的 PDF 文件名（可重复指定）")
    parser.add_argument("--workers", type=int, default=4, help="并发轮询下载线程数（默认 4）")
    parser.add_argument("--timeout", type=int, default=600, help="单份 PDF 轮询超时秒数（默认 600）")
    parser.add_argument("--confirm-upload", action="store_true", help="确认将未解析 PDF 上传至 MinerU 官方 API（消耗额度）")
    args = parser.parse_args()

    if not args.confirm_upload:
        parser.error("批量上传会消耗 MinerU API 额度，请显式传入 --confirm-upload 确认。")
    if not args.pdf_dir.is_dir():
        parser.error(f"PDF 目录不存在：{args.pdf_dir}")

    token = os.getenv("MINERU_API_TOKEN")
    if not token and args.env_file.is_file():
        cfg = dotenv_values(args.env_file, encoding="utf-8-sig", interpolate=False)
        token = cfg.get("MINERU_API_TOKEN")
    if not token:
        parser.error("未在环境变量或 .env 中找到 MINERU_API_TOKEN。")

    args.out_dir.mkdir(parents=True, exist_ok=True)
    args.zip_dir.mkdir(parents=True, exist_ok=True)
    state_path = args.zip_dir / "batch_state.json"
    state = _load_state(state_path)

    pdfs = sorted(args.pdf_dir.glob("*.pdf"))
    pending: list[tuple[str, str, Path, Path]] = []

    for pdf_path in pdfs:
        if any(pdf_path.name.startswith(prefix) for prefix in args.skip):
            print(f"[SKIP-ARG] {pdf_path.name}", flush=True)
            continue
        slug = _slugify_stem(pdf_path.stem)
        target_dir = args.out_dir / slug
        zip_path = args.zip_dir / f"{slug}.zip"

        if target_dir.is_dir() and list(target_dir.glob("*_content_list_v2.json")):
            print(f"[SKIP-DONE] {slug}", flush=True)
            continue
        if zip_path.is_file():
            doc = unpack_result(zip_path, target_dir)
            print(f"[UNPACK-OK] {slug} ({len(doc.blocks)} blocks)", flush=True)
            continue

        batch_id = state.get(pdf_path.name)
        if not batch_id:
            print(f"[SUBMIT] {pdf_path.name}", flush=True)
            batch_id = submit(pdf_path, token)
            state[pdf_path.name] = batch_id
            _save_state(state_path, state)
            time.sleep(0.5)
        else:
            print(f"[RESUME] {pdf_path.name} -> {batch_id}", flush=True)
        pending.append((slug, batch_id, zip_path, target_dir))

    if not pending:
        print("全部目标 PDF 均已解包完成。", flush=True)
        return

    def _finish_one(item: tuple[str, str, Path, Path]) -> tuple[str, str]:
        """下载单个批次 ZIP 并离线校验解包。

        参数：
            item：(slug, batch_id, zip_path, target_dir) 四元组。
        """
        slug, batch_id, zip_path, target_dir = item
        try:
            download(batch_id, token, zip_path, timeout=args.timeout)
            doc = unpack_result(zip_path, target_dir)
            return slug, f"OK ({len(doc.blocks)} blocks)"
        except Exception as exc:
            return slug, f"ERR ({type(exc).__name__}: {exc})"

    print(f"\n开始轮询下载 {len(pending)} 份 MinerU 结果...", flush=True)
    failures: list[tuple[str, str]] = []
    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        for fut in as_completed([pool.submit(_finish_one, it) for it in pending]):
            slug, msg = fut.result()
            print(f"[DONE] {slug}: {msg}", flush=True)
            if msg.startswith("ERR"):
                failures.append((slug, msg))

    if failures:
        print("\n以下文件未能完成，可直接重跑本命令续传：", file=sys.stderr)
        for slug, msg in failures:
            print(f"  - {slug}: {msg}", file=sys.stderr)
        raise SystemExit(1)


if __name__ == "__main__":
    main()

"""使用 MinerU 官方 v4 API 解析本地 PDF，保存原始 ZIP。"""

import argparse
import getpass
import json
import os
import shutil
import sys
import tempfile
import time
from pathlib import Path
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen
from zipfile import ZipFile

import httpx

BASE = "https://mineru.net/api/v4"


def _request_json(path: str, token: str, body: dict | None = None) -> dict:
    """调用 MinerU API，仅在官方 API 请求中发送 Token。

    参数：
        path：相对于 v4 API 根的端点路径。
        token：MinerU API Token；不写入结果或诊断信息。
        body：JSON 请求体；省略表示 GET。
    """
    headers = {}
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = Request(BASE + path, headers=headers, data=data)
    # urllib 不会将 unredirected header 转发到重定向目标。
    request.add_unredirected_header("Authorization", f"Bearer {token}")
    with urlopen(request, timeout=40) as response:
        result = json.load(response)
    if result.get("code") != 0:
        raise ValueError(f"MinerU API 错误（code={result.get('code')}）。")
    return result["data"]


def _https_url(url: str) -> str:
    """校验存储 URL 的协议；url 是 API 返回的上传或下载地址。"""
    if urlsplit(url).scheme != "https":
        raise ValueError("MinerU 存储地址未使用 HTTPS。")
    return url


def submit(pdf: Path, token: str) -> str:
    """提交一份 PDF，成功申请批次后先显示 ID 再上传。

    参数：
        pdf：允许上传至 MinerU 的本地 PDF 文件。
        token：MinerU API Token，仅用于申请批次。
    """
    # 第 1 步：向 MinerU 申请上传批次和预签名 PUT 地址（使用 VLM 解析模式）。
    batch = _request_json("/file-urls/batch", token, {"model_version": "vlm", "files": [{"name": pdf.name}]})
    batch_id = batch["batch_id"]
    # 立即打印 batch_id，后续即便上传/轮询中断，也能用 --batch-id 续查避免重复计费。
    print(f"MinerU 批次：{batch_id}", file=sys.stderr, flush=True)
    # 第 2 步：直接向预签名对象存储 URL 上传 PDF 字节流（不携带 MinerU API Token）。
    # 使用 httpx.put 发送原始字节，避免标准库 urllib 附加不兼容的流式头导致 OSS 403。
    response = httpx.put(_https_url(batch["file_urls"][0]), content=pdf.read_bytes(), timeout=90.0)
    response.raise_for_status()
    return batch_id


def download(batch_id: str, token: str, output: Path, timeout: int = 300) -> None:
    """轮询已提交批次并保存 ZIP；不重提任务、不覆盖文件。

    参数：
        batch_id：同账号下已提交的单文件批次 ID。
        token：用于查询批次状态的 MinerU API Token。
        output：尚不存在的目标 ZIP 路径，其父目录必须存在。
        timeout：轮询时长（秒）；超时后可用同一 ID 继续查询。
    """
    deadline = time.monotonic() + timeout
    while True:
        data = _request_json(f"/extract-results/batch/{batch_id}", token)
        results = data.get("extract_result") or []
        if len(results) > 1:
            raise ValueError("此命令只支持单文件批次。")
        if results:
            result = results[0]
            if result["state"] == "failed":
                raise ValueError("MinerU 解析失败，请到官方控制台查看该批次。")
            if result["state"] == "done":
                # 先下载到同目录的临时文件并做 ZIP 完整性校验，全部通过后再原子 rename 发布。
                with tempfile.TemporaryDirectory(
                    prefix="mineru-download-", dir=output.parent, ignore_cleanup_errors=True
                ) as temp:
                    stage = Path(temp) / "result.zip"
                    with urlopen(_https_url(result["full_zip_url"]), timeout=90) as response, stage.open("wb") as sink:
                        # 进行流式复制
                        shutil.copyfileobj(response, sink)
                    with ZipFile(stage) as archive:
                        if not archive.namelist() or archive.testzip() is not None:
                            raise ValueError("下载的 ZIP 不完整。")
                    if output.exists():
                        raise FileExistsError("目标 ZIP 已存在。")
                    stage.rename(output)
                return
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError(f"仍未完成，请用 --batch-id {batch_id} 继续查询，不要重复上传。")
        time.sleep(min(5, remaining))


def main() -> None:
    """明确确认外发后上传 PDF，或下载指定的已有批次。"""
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--pdf", type=Path, help="待上传的本地 PDF")
    source.add_argument("--batch-id", help="已有单文件批次 ID，不再上传")
    parser.add_argument("--output", type=Path, required=True, help="新 ZIP 文件")
    parser.add_argument("--confirm-upload", action="store_true", help="确认把整份 PDF 发送给 MinerU，消耗服务额度")
    parser.add_argument("--timeout", type=int, default=300, help="轮询时长，单位为秒")
    args = parser.parse_args()
    if args.pdf and (not args.confirm_upload or not args.pdf.is_file() or args.pdf.suffix.lower() != ".pdf"):
        parser.error("上传需要可读的 PDF 和 --confirm-upload。")
    if args.batch_id and not all(c.isascii() and (c.isalnum() or c in "-_") for c in args.batch_id):
        parser.error("批次 ID 格式无效。")
    if args.timeout <= 0 or args.output.suffix.lower() != ".zip" or args.output.exists() or not args.output.parent.is_dir():
        parser.error("请指定不存在的 ZIP、已有输出父目录和正数轮询时长。")
    token = os.getenv("MINERU_API_TOKEN")
    if not token and sys.stdin.isatty():
        token = getpass.getpass("MinerU API Token: ")
    if not token:
        parser.error("请在本地设置 MINERU_API_TOKEN，不要把 Token 写到命令参数或聊天里。")
    try:
        batch_id = args.batch_id or submit(args.pdf, token)
        download(batch_id, token, args.output, args.timeout)
    except TimeoutError as error:
        parser.exit(1, f"{error}\n")
    except (URLError, httpx.HTTPError, OSError, ValueError, KeyError, TypeError, IndexError) as error:
        # 避免异常展开预签名 URL、请求正文或密钥。
        parser.exit(1, f"MinerU 请求或保存失败：{type(error).__name__}。若已有批次 ID，请先查询该批次。\n")
    print(f"已保存 MinerU 结果：{args.output.resolve()}")


if __name__ == "__main__":
    main()

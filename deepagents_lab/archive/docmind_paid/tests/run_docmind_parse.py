"""真实 DocMind 验收：将本地 PDF 解析为现有父子块流程可读取的 JSON。"""

import argparse
import json
from pathlib import Path
from time import monotonic, sleep

from alibabacloud_docmind_api20220711 import models
from alibabacloud_docmind_api20220711.client import Client
from alibabacloud_tea_openapi.utils_models import Config
from darabonba.runtime import RuntimeOptions
from dotenv import dotenv_values


# ROOT 用脚本位置定位项目根目录，避免从当前终端目录误读另一份配置。
ROOT = Path(__file__).resolve().parents[1]


def poll_and_collect(client: Client, job_id: str) -> dict:
    """等待解析成功，按块下载完整结果，不改写各块的 Markdown 和来源。

    参数：
        client：已配置 DocMind 签名凭证和地域的 SDK 客户端。
        job_id：异步提交返回的任务 ID，用于续查而不重新上传。
    """
    # deadline 是本地轮询截止时间（秒）；超时不会取消远端任务。
    deadline = monotonic() + 300
    # status_request 在轮询期间始终引用同一个任务。
    status_request = models.QueryDocParserStatusRequest(id=job_id)
    while monotonic() < deadline:
        # status_data 包含任务状态和已处理的布局块数。
        status_data = client.query_doc_parser_status(status_request).body.data
        if status_data is None:
            raise RuntimeError("状态接口没有返回任务数据。")
        # state 统一状态大小写，只在成功后开始收集完整结果。
        state = (status_data.status or "").casefold()
        if state == "success":
            break
        if state not in {"init", "processing"}:
            raise RuntimeError(f"DocMind 任务未成功：状态={state!r}，任务={job_id}")
        sleep(5)
    else:
        raise TimeoutError(f"等待超时。可在原命令追加 --job-id {job_id} 续查。")

    # expected 是成功状态下的布局块总数，不是 PDF 页数。
    expected = status_data.number_of_successful_parsing
    if not expected or expected < 1:
        raise RuntimeError("任务成功，但没有报告可下载的布局块。")

    # layouts 累积原始块。每批起点是已取到的块数，从 0 开始。
    layouts = []
    while len(layouts) < expected:
        # result_request 单次最多请求 50 块，末批按剩余块数查询。
        result_request = models.GetDocParserResultRequest(
            id=job_id,
            layout_num=len(layouts),
            layout_step_size=min(50, expected - len(layouts)),
        )
        # payload 是本批结果数据；有些响应以字符串承载 JSON。
        payload = client.get_doc_parser_result(result_request).body.data
        if isinstance(payload, str):
            payload = json.loads(payload)
        # batch 只取顶层 layouts，表格内嵌块不当成单独的分页项。
        batch = payload.get("layouts") if isinstance(payload, dict) else None
        if not isinstance(batch, list) or not batch:
            raise RuntimeError(f"结果分页中断：只取到 {len(layouts)}/{expected} 个布局块。")
        layouts.extend(batch)

    # block 是一个原始布局块；block_ids 用于检查是否重复取回同一批。
    block_ids = {block["uniqueId"] for block in layouts}
    if len(layouts) != expected or len(block_ids) != expected:
        raise RuntimeError("布局块数量不符或来源 ID 重复，不保存成功结果。")
    if not any(block.get("type") == "text" and (block.get("markdownContent") or "").strip()
               for block in layouts):
        raise RuntimeError("没有可供父子块使用的 Markdown 正文。")

    # 外层沿用现有构建器契约；内层原样保留 pageNum、index 和 uniqueId。
    return {
        "Status": "Success",
        "Completed": True,
        "Data": {"Id": job_id, "layouts": layouts},
    }


def main() -> None:
    """显式开启真实验收后，提交一个本地 PDF 或续查旧任务。"""
    # parser 定义 CLI；args 保存本次运行的输入、输出和可选的任务 ID。
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdf", type=Path, help="本地 PDF 路径；续查时不会读取")
    parser.add_argument("output", type=Path, help="新建的 .json 输出路径")
    parser.add_argument("--live", action="store_true", help="允许访问真实 DocMind，可能计费")
    parser.add_argument("--job-id", help="续查已有任务，不重新上传 PDF")
    args = parser.parse_args()
    if not args.live:
        parser.error("不会访问云端：请显式指定 --live。")
    if args.output.exists() or args.output.suffix.lower() != ".json":
        parser.error("输出须为尚不存在的 .json 文件，已有缓存不会被覆盖。")
    if not args.job_id and (not args.pdf.is_file() or args.pdf.suffix.lower() != ".pdf"):
        parser.error(f"未找到要上传的 PDF：{args.pdf}")
    args.output.parent.mkdir(parents=True, exist_ok=True)

    # env 只从项目 .env 读取，不插值、不修改进程环境，也不输出配置值。
    env = dotenv_values(ROOT / ".env", encoding="utf-8-sig", interpolate=False)
    # access_key_id、access_key_secret 是 DocMind OpenAPI 签名凭证，不是百炼 API Key。
    access_key_id = env.get("ALIBABA_CLOUD_ACCESS_KEY_ID")
    access_key_secret = env.get("ALIBABA_CLOUD_ACCESS_KEY_SECRET")
    if not access_key_id or not access_key_secret:
        parser.error("项目根目录 .env 需要 ALIBABA_CLOUD_ACCESS_KEY_ID 和 ALIBABA_CLOUD_ACCESS_KEY_SECRET。")

    # client 固定使用本次验收的杭州地域；连接和读取超时单位都是毫秒。
    client = Client(Config(
        access_key_id=access_key_id,
        access_key_secret=access_key_secret,
        type="access_key",
        region_id="cn-hangzhou",
        endpoint="docmind-api.cn-hangzhou.aliyuncs.com",
        connect_timeout=10_000,
        read_timeout=30_000,
    ))
    # job_id 有值时仅续查；无值才读取本地 PDF 并提交。
    job_id = args.job_id
    if not job_id:
        print(f"即将上传整篇 PDF 至阿里云 DocMind：{args.pdf.name}，可能计费。", flush=True)
        with args.pdf.open("rb") as pdf_stream:
            # pdf_stream 是原 PDF 的二进制流；request 关闭可选的大模型和公式增强。
            request = models.SubmitDocParserJobAdvanceRequest(
                file_name=args.pdf.name,
                file_url_object=pdf_stream,
                llm_enhancement=False,
                formula_enhancement=False,
            )
            # submitted 是异步提交返回的订单数据；提交不自动重试。
            submitted = client.submit_doc_parser_job_advance(
                request, RuntimeOptions(autoretry=False, connect_timeout=10_000, read_timeout=30_000),
            ).body.data
        job_id = submitted.id if submitted is not None else None
        if not job_id:
            raise RuntimeError("提交未返回任务 ID；请先到控制台确认，不要直接重跑提交。")
        print(f"任务已提交：{job_id}", flush=True)

    # result 只在收齐布局块后生成；output_file 以独占创建方式打开，防止覆盖。
    result = poll_and_collect(client, job_id)
    with args.output.open("x", encoding="utf-8") as output_file:
        json.dump(result, output_file, ensure_ascii=False, indent=2)
    print(f"已保存 {len(result['Data']['layouts'])} 个布局块：{args.output.resolve()}")


if __name__ == "__main__":
    main()

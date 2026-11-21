"""真实 DocMind 验收：本地 PDF → 带来源信息的解析 JSON。"""

import argparse
import json
from pathlib import Path
from time import monotonic, sleep

from alibabacloud_docmind_api20220711 import models
from alibabacloud_docmind_api20220711.client import Client
from alibabacloud_tea_openapi.utils_models import Config
from darabonba.runtime import RuntimeOptions
from dotenv import dotenv_values


# ROOT 用脚本位置定位项目根目录，读取配置时不依赖终端所在目录。
ROOT = Path(__file__).resolve().parents[2]


def poll_and_collect(client: Client, job_id: str, *, visual_layout: bool = False) -> dict:
    """等待解析成功，收齐布局块后返回现有父子块构建器接受的结构。

    参数：
        client：已配置 DocMind 地域和凭证的 SDK 客户端。
        job_id：提交接口返回的任务 ID；查询此 ID 不会重新上传 PDF。
        visual_layout：是否要求返回布局顶点及页图尺寸；默认保持原缓存格式。
    """
    # deadline 是本地轮询截止时间，最多等 300 秒；超时不取消远端任务。
    deadline = monotonic() + 300
    while monotonic() < deadline:
        # status_request 指定要查的任务；status_data 包含状态和已解析块数。
        status_request = models.QueryDocParserStatusRequest(id=job_id)
        status_data = client.query_doc_parser_status(status_request).body.data
        if status_data is None:
            raise RuntimeError("状态接口没有返回任务数据。")
        # state 统一状态大小写；只有 success 才开始取完整结果。
        state = (status_data.status or "").casefold()
        if state == "success":
            break
        if state not in {"init", "processing"}:
            raise RuntimeError(f"任务未成功：状态={state}，任务={job_id}")
        sleep(5)
    else:
        raise TimeoutError(f"等待超时，可用 --job-id {job_id} 继续查询。")

    # expected 是成功状态下的布局块总数，不是 PDF 页数。
    expected = status_data.number_of_successful_parsing
    if not expected or expected < 1:
        raise RuntimeError("服务没有报告可下载的布局块。")

    # layouts 按接口返回顺序累计原始块；len(layouts) 就是下一批的起点。
    layouts = []
    while len(layouts) < expected:
        # result_request 每次最多取 50 个布局块，起点从 0 开始。
        result_request = models.GetDocParserResultRequest(
            id=job_id, layout_num=len(layouts), layout_step_size=50
        )
        # payload 是当前批次的数据；兼容 JSON 字符串与字典两种表示。
        payload = client.get_doc_parser_result(result_request).body.data
        if isinstance(payload, str):
            payload = json.loads(payload)
        # batch 是本次取回的布局块；未收齐就遇到空批次时，不写成功缓存。
        batch = payload.get("layouts") if isinstance(payload, dict) else None
        if not batch:
            raise RuntimeError(f"只取到 {len(layouts)}/{expected} 个布局块。")
        layouts.extend(batch)

    if len(layouts) != expected or len({block["uniqueId"] for block in layouts}) != expected:
        raise RuntimeError("布局块数量不符或存在重复 ID，不保存结果。")

    # data 保持现有缓存结构，布局块的 pos 和原文都不改写。
    data = {"Id": job_id, "layouts": layouts}
    if visual_layout:
        # output 是 SDK 的输出项，page 是其中的页图信息。只留尺寸和编号。
        page_images = [
            {"page_id": page.page_id_cur_doc, "width": page.image_width, "height": page.image_height}
            for output in (status_data.output_format_result or [])
            if output.output_type == "pageImage"
            for page in (output.pages or [])
        ]
        if not page_images or not any(block.get("pos") for block in layouts):
            raise RuntimeError("任务缺少页图尺寸或布局坐标，不保存视觉布局缓存。")
        data["page_images"] = page_images

    return {"Status": "Success", "Completed": True, "Data": data}


def main() -> None:
    """显式确认后上传一份 PDF，或续查已有任务，并将结果保存到本地。"""
    # parser 定义命令行参数；args 保存 PDF 路径、输出路径和可选任务 ID。
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdf", type=Path, help="要上传的本地 PDF")
    parser.add_argument("output", type=Path, help="解析 JSON 输出路径")
    parser.add_argument("--live", action="store_true", help="允许访问真实 DocMind")
    parser.add_argument("--job-id", help="继续查询已有任务，不重新上传")
    parser.add_argument("--visual-layout", action="store_true", help="保存布局坐标和页图尺寸")
    args = parser.parse_args()
    if not args.live:
        parser.error("不会访问云端：请显式指定 --live。")
    if args.output.exists() or args.output.suffix.lower() != ".json":
        parser.error("请提供尚不存在的 .json 路径；已有缓存不覆盖。")
    if not args.job_id and (args.pdf.suffix.lower() != ".pdf" or not args.pdf.is_file()):
        parser.error("请提供存在的本地 PDF 文件。")

    # env 是本地配置；AK/SK 只传给 SDK，不打印，也不写入结果文件。
    env = dotenv_values(ROOT / ".env", encoding="utf-8-sig", interpolate=False)
    # access_key_id 和 access_key_secret 是 DocMind OpenAPI 的签名凭证。
    access_key_id = env.get("ALIBABA_CLOUD_ACCESS_KEY_ID")
    access_key_secret = env.get("ALIBABA_CLOUD_ACCESS_KEY_SECRET")
    if not access_key_id or not access_key_secret:
        parser.error("请在 .env 配置 ALIBABA_CLOUD_ACCESS_KEY_ID / SECRET。")

    # client 用于同一区域的上传、状态查询和结果查询。
    client = Client(Config(
        access_key_id=access_key_id, access_key_secret=access_key_secret,
        region_id="cn-hangzhou", endpoint="docmind-api.cn-hangzhou.aliyuncs.com",
    ))
    # job_id 有值就续查；没有值才走一次真实上传。
    job_id = args.job_id
    if not job_id:
        print(f"即将上传 {args.pdf.name} 至阿里云 DocMind，可能计费。", flush=True)
        with args.pdf.open("rb") as pdf_stream:
            # pdf_stream 是原 PDF 的二进制流；request 默认关闭可选增强。
            request = models.SubmitDocParserJobAdvanceRequest(
                file_name=args.pdf.name, file_url_object=pdf_stream,
                llm_enhancement=False,
                output_format=["visualLayoutInfo"] if args.visual_layout else None,
            )
            # submitted 是提交响应中的任务数据，此时解析不一定完成。
            submitted = client.submit_doc_parser_job_advance(request, RuntimeOptions()).body.data
            job_id = submitted.id if submitted is not None else None
        if not job_id:
            raise RuntimeError("提交接口未返回任务 ID。")
        print(f"任务已提交：{job_id}", flush=True)

    # result 仅在完整取回后生成；mode='x' 防止覆盖已有验收样本。
    result = poll_and_collect(client, job_id, visual_layout=args.visual_layout)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("x", encoding="utf-8") as output_file:
        # output_file 是本次验收的本地 JSON 文件，不含鉴权配置。
        json.dump(result, output_file, ensure_ascii=False, indent=2)
    print(f"已保存 {len(result['Data']['layouts'])} 个布局块：{args.output}")


if __name__ == "__main__":
    main()
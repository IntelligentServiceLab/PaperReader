# 论文 PDF 解析与检索

当前 PDF 解析只用 **MinerU 官方 v4 API**，不使用 DocMind 回退，也不在本地部署解析模型。解析结果 ZIP 保持原样；本地程序解包后按官方阅读顺序做正文父子分块、对象语义增强和统一检索。以下命令在本项目目录运行。

## 1. 获取原始结果 ZIP

如果已经有 `mineru-sample.zip`，直接跳到第 2 步。上传会把完整 PDF 发送给 MinerU 并消耗账户解析额度；仅上传你有权发送的论文。设置本地 `MINERU_API_TOKEN`，或在交互式终端按提示输入，不要把它写进命令、聊天或代码。

```powershell
uv run python -m deepagents_lab.run_mineru_parse --pdf paper.pdf --output paper-mineru.zip --confirm-upload
```

程序在上传前打印批次 ID。如果等待超时，按原 ID 续查，不要重复上传：

```powershell
uv run python -m deepagents_lab.run_mineru_parse --batch-id YOUR_BATCH_ID --output paper-mineru.zip
```

远端接口：[MinerU 官方 API 文档](https://mineru.net/apiManage/docs)。

## 2. 离线导入和回查

`output/` 必须先存在，解包目标目录必须是新的。本步骤不会调用 API。

```powershell
uv run python -m deepagents_lab.mineru mineru-sample.zip output/survey
uv run python -m deepagents_lab.visual_search 'cross-modal interactions' --mineru output/survey --attach figure --attach formula
```

- 正文和章节来自 `*_content_list.json`。来源包含 1 基 PDF 页码、内容块 ID 和 MinerU 原生 `bbox`（页面左上原点，0–1000 归一化坐标）。
- 图和表直接引用 API 返回的裁图；表格保留原 HTML。不做题注/编号规则配对，靠对象语义增强与正文父块关联共同召回。
- 公式保留 LaTeX，在同页同坐标的 `layout.json` 记录可唯一对应时附官方裁图。没有对应项时仍保留公式文本和来源。
- 默认只走本地 BM25。`--vector` 显式启用既有百炼向量与 RRF，会发送索引文字和查询，可能计费；不上传图片。附件仅返回本地路径，不触发视觉模型。

## 3. 回归与历史方案

```powershell
uv run python -m unittest discover -s tests -p 'test_*.py' -v
```

回归使用本地样本、合成数据和 API 替身；工作区没有 `mineru-sample.zip` 时跳过真实样本测试。旧代码与费用边界统一归档到 [DocMind 旧版付费方案](archive/docmind_paid/README.md)，不会被主链路加载。旧缓存不转换、不覆盖；想用新链路处理旧论文，需要用原 PDF 生成 MinerU ZIP。

# A19 实施方案（修订定稿 v3.4 · 在读书架自选预热 + 显式状态机 + 安全热更新版）：主入库秒进 READY + 后台静默增强 + Thinking 模型超时治理

> **修订说明（v3.4 最终定稿，已与刚落地的 B1 双层书架 100% 衔接，并合入全链路源码红队审校结论）**：
> 本版完整保留两阶段锁外索引（`prepare_ingest/commit_ingest`）、缓存-索引一致性判定、老 `FAILED` 论文 `mineru_dir` 回收与额度审计、损坏缓存隔离、4xx 致命熔断、Java 连通性顶层参数降级，并在衔接 B1 `user_paper_rel.reading_status`（`READING / LIBRARY / COMPLETED`，在读书架上限 9 篇）的基础上，重点完成 7 项生产级打磨：
> 1. **主入库物理剥离视觉增强，秒进 `READY`**：Spring Boot 提交主入库传 `run_enrich=false`，主链路只跑「Layer 1 MinerU 解析 → Layer 2 正文/题注/表格/公式混合索引」（**已 100% 支撑单篇阅读问答与未来多论文知识库**），视觉增强在物理上彻底失去把论文标成 `FAILED` 的可能；
> 2. **显式 `enrich_status` 状态机 + `pending_enrich_count` 零空转 + 重启自愈**：新增 `paper_doc.enrich_status`（`PENDING / RUNNING / PARTIAL / DONE`，**线上历史已 `READY` 老论文迁移默认置 `DONE`**），不再用 `enrich_warning` 兼职表示状态；Python 主入库顺手返回 `pending_enrich_count`（纯文论文或缓存已全齐返回 `0`，Java 直接置 `DONE` 零重复 Embedding）；Spring Boot 启动执行 1 条 SQL 将断电残留的 `RUNNING` 自愈回 `PENDING` 并清空 `enrich_job_id`；
> 3. **把「在读书架自动预热 vs 仅打开阅读时按需增强」交给用户自选**：在 `user_ai_config` 新增 `auto_enrich_on_shelf`（默认 `1` 开启），在「AI 配置」弹窗提供一行克制开关：
>    - **开启（默认，在读书架自动预热）**：新上传落入 `READING` 首次 `READY`、单篇手动移入 `READING`（`updateReadingStatus`）、打开工作台（`getPaperToc`，含 `COMPLETED` 复习）以及阅读器内换视觉模型保存，均静默单篇触发；*B1 批量移入整理（`applyReadingStatusBatch`）与溢出冷库 `LIBRARY` 绝不触发*；
>    - **关闭（仅打开阅读时按需增强）**：上传完成与整理书架 0 VLM 消耗，仅在用户点开论文进入工作台（`getPaperToc`）或阅读器内换模型保存时静默补跑眼前这一篇；
> 4. **事务提交后再投递 + 定向列回写**：`@Transactional` 内的投递统一通过 `TransactionSynchronizationManager.afterCommit` 执行，避免后台线程在事务提交前读到旧状态 `PROCESSING` 丢任务；后台线程回写 `paper_doc` 全程使用 `LambdaUpdateWrapper` 仅更新 `enrich_*` 列；
> 5. **Zilliz 安全热更新（先 `upsert` 覆盖、绝不先清库）+ 统一单飞**：热更新路径先按同 `child_id` 原地 `upsert` 覆盖向量，成功后再清孤立差集点，杜绝中途网络异常导致 `READY` 论文向量被清空；Python 进程内统一按 `paper_id` 登记 `active_paper_jobs` 防 `ingest` 与 `enrich` 互撞；
> 6. **确定纯文本黑名单 + 运行时视觉能力自学习**：不再用脆弱的白名单误杀 `claude-sonnet-4`、`gpt-4.1`、`glm-4.5v` 等新多模态模型；确定纯文本模型直接跳过，其余模型若首次遇到 Python 返回 `abort_reason_code="vision_unsupported"`，Java 将 `(userId, modelFingerprint)` 记入 `nonVisionModels` 缓存（换模型时随冷却缓存一起清除），后续 0 次撞墙；
> 7. **零阅读区噪音 UI**：继续去掉阅读器常驻告警横幅与手动「补跑」按钮；前端仅在 `AiSettingsModal` 补充 Thinking 模型温和提示与 `auto_enrich_on_shelf` 开关，并在阅读器内保存配置时透传 `active_paper_id` 立刻补跑当前篇。

---

## 核心不变量（实现时必须守住）

1. **主链路绝对可达**：主入库（`run_enrich=false`）仅依赖 MinerU 解析与首版混合索引落盘；视觉增强在任何情况下都不可能让论文变成 `FAILED`。
2. **显式状态机与启动自愈**：`paper_doc.enrich_status` 为唯一增强状态真相源（`PENDING / RUNNING / PARTIAL / DONE`），`enrich_warning` 仅存人类可读诊断文本；Spring Boot 启动时必须重置所有 `RUNNING` 僵尸记录为 `PENDING` 并清空 `enrich_job_id`。
3. **缓存与索引一致 + 热更新零清空**：
   - 后台增强仅在 `newly_enriched == 0` **且增强仍未完成（`skipped > 0` 或 `aborted`）** 时跳过重刷；若 `total == 0` 且主入库已记 `DONE` 则根本不会触发；若缓存已完整（`skipped == 0` 且未熔断且存在待入索引对象），必须重刷索引后再置 `DONE` 并清空 `enrich_warning`；
   - Zilliz 热更新必须**先 `upsert` 原地覆盖**，绝不在写入成功前整篇删除旧向量。
4. **事务边界与后台非阻塞（适配 2C2G）**：
   - Python 端 `kb.ingest_paper` 拆分为锁外 `prepare_ingest`（分块 + Embedding）与短持 `ctx.lock` 的 `commit_ingest`（Zilliz 安全写入 + SQLite 落盘 + 清缓存）；
   - Java 端由单线程后台守护执行器（`concurrency = 1`）串行调度后台增强，事务内一律 `afterCommit` 投递，回写仅用定向列 `LambdaUpdateWrapper`；轮询响应 `InterruptedException` 保证优雅停机，并显式捕获 `BizException`（含 404）。
5. **跨容器路径与额度审计红线**：
   - Java 端对 `mineru_dir` **只做字符串透传与 `StringUtils.hasText` 判空**，禁止调用 `Files.isDirectory(Paths.get(mineruDir))`（防 Docker 跨容器挂载视图差异）；
   - 仅当显式复用已有 `mineru_dir`（不会再次调用 MinerU）时免额度校验，且不重置历史 `usedPlatformMineru=true` 与 `createdBy` 审计字段。
6. **单飞与自学习防撞墙**：Python 进程内 `ctx.active_paper_jobs` 按 `paper_id` 统一防 `ingest` 与 `enrich` 并发互撞；Java 端通过 `queuedPapers` 去重、`failureCooldowns`（10 分钟冷却）与 `nonVisionModels`（运行时视觉拒收记忆）避免重复撞墙。

---

## Architecture & Data Flow（v3.4 无感渐进增强）

```mermaid
flowchart TD
    A["主入库 POST /api/papers/ingest (run_enrich=false)"] --> B["Stage 1: MinerU 解析 (Critical Path)<br/>显式 mineru_dir 直接复用 · 失败 → FAILED + 中文原因"]
    B --> C["Stage 2: 首版混合索引 (prepare_ingest 锁外 → commit_ingest 短持锁)<br/>顺手统计 pending_enrich_count (<1ms)；有现成缓存则顺手加载"]
    C --> D["论文秒进 parse_status = READY<br/>(立即解锁目录、翻译、全文问答，阅读区零常驻横幅)"]
    D --> E{"pending_enrich_count == 0 ?"}
    E -->|是（纯文论文或缓存已全齐）| D0["直接置 enrich_status = DONE (0 多余请求)"]
    E -->|否| E1["置 enrich_status = PENDING · 事务 afterCommit 后判定触发"]
    E1 -->|auto_enrich_on_shelf=true 且当前在 READING| G["投递 BackgroundEnrichService (单线程守护队列)"]
    E1 -->|关闭预热 或 处于 LIBRARY/COMPLETED| F["保持 enrich_status = PENDING<br/>零冷库/未读 VLM 消耗"]
    U["用户打开论文进工作台(getPaperToc，含 COMPLETED 复习)<br/>或(开启预热时)单篇手动移入 READING(updateReadingStatus)"] -->|READY 且 enrich_status in (PENDING, PARTIAL) → afterCommit 单篇触发| G
    U2["用户在「AI 配置」更换模型/Key 保存<br/>(阅读器内附带 active_paper_id)"] -->|清理该用户失败冷却 + nonVisionModels 缓存<br/>仅若传入 active_paper_id 且待补齐 → 立即单篇触发| G
    G --> H{"纯文本黑名单 / nonVisionModels / 10m 冷却命中?"}
    H -->|命中| H0["静默跳过 · 保持 PENDING/PARTIAL · 0 无效请求"]
    H -->|放行| H1["定向列置 enrich_status=RUNNING, enrich_job_id<br/>POST /api/papers/{id}/enrich (0 MinerU 扣费 · 断点续跑)<br/>enable_thinking=False · max_tokens=512 · timeout=45s · workers=3"]
    H1 --> I{"单对象结果与熔断矩阵"}
    I -->|401/403/402 / 视觉拒收(vision_unsupported) / 其他 4xx / 连续 3 次超时| J["熔断跳过剩余对象 · 保留已落盘缓存"]
    I -->|全部成功| K["缓存完整 (skipped=0, aborted=false)"]
    J --> L{"newly_enriched == 0 且 (skipped>0 或 aborted)?"}
    L -->|是| M["跳过重刷索引 · 返回 warning + abort_reason_code"]
    L -->|否| N["锁外 prepare_ingest → 短持锁 commit_ingest<br/>(Zilliz 先 upsert 原地覆盖，绝不先清旧向量)"]
    K --> N
    N --> O["Java 后台轮询收口（定向列更新，全程保持 READY）：<br/>全齐 → enrich_status=DONE, enrich_warning=NULL, enrich_job_id=NULL<br/>有缺口 → enrich_status=PARTIAL, 更新 warning, 记冷却/nonVisionModels"]
    M --> O
```

### 错误分类与熔断决策矩阵

| 错误类别 | 识别特征（OpenAI SDK / HTTP 状态码） | 处理动作 | 对论文最终状态的影响 |
|---|---|---|---|
| **鉴权/配额致命错误** | 401、403、402 | **立即熔断**，停止后续对象请求（`abort_reason_code = "auth_error"`） | 保留已有缓存 → 按规则决定是否重刷 → 保持 **`READY`**、`enrich_status = PARTIAL` + 写 `enrich_warning` + 记 10m 冷却 |
| **纯文本模型拒图** | `is_vision_unsupported_error`（400/422 含 `image_url`/`multimodal`/`vision` 等） | **立即熔断**（`abort_reason_code = "vision_unsupported"`），不降级重试 | 同上；Java 收到后记入 `nonVisionModels` 缓存，换模型前 0 次再撞墙 |
| **其他请求级 4xx 致命错误** | 除 408、413、429 外的所有 4xx（含模型不存在、参数非法等） | 先经 `create_chat_completion_compat` 受控降级；降级后仍 4xx 则**立即熔断** | 同上 |
| **单对象超时 / 限流 / 5xx** | `APITimeoutError`、408、413、429、`APIConnectionError`、5xx | 单对象跳过，连续失败 ≥ 3 次后熔断（单次成功重置计数） | 同上；保留 `PARTIAL` 待下次自动续跑 |
| **单对象输出异常** | `finish_reason != "stop"` 或空文本 | `finish_reason == "length"` 且 `content` 非空直接采用；真为空则跳过并计入连续失败 | 同上 |
| **增强阶段未知异常 / 缓存损坏** | 缓存 JSON 损坏、客户端初始化失败、未预期异常 | 隔离损坏缓存为 `enrichment_cache.corrupt-<ts>.json`，记录 `enrich_warning` | 绝不影响 `READY` |
| **MinerU / 磁盘 / 索引落盘主链路故障** | 主入库 Stage 1 或 Stage 2 失败 | 主流程终止，标记 `failed` 并写入脱敏中文原因 | **`FAILED`**（真正不可用的情况） |

---

## Proposed Changes

### 1. Python AI 引擎（`deepagents_lab`）

#### [MODIFY] [llm_compat.py](file:///c:/Users/14426/Documents/ChatGPT/my-agent/deepagents_lab/src/deepagents_lab/llm_compat.py)
- 抽取公共函数 `is_vision_unsupported_error(exc: Exception) -> bool`，供 `llm_runtime.py` 与 `object_enrich.py` 复用（`llm_runtime.py` 保留私有别名防破坏引用）。
- `create_chat_completion_compat` 新增可选标记 `max_tokens_supported: dict[str, bool] | None`：
  - 401/403 直接抛出；400/422 若为视觉拒收错误立即抛出；
  - 根据错误文本逐项关闭 `temperature` / `max_tokens` / `extra_body.enable_thinking` 并重试，每轮至少关闭 1 项，最多重试 3 次，避免死循环。

#### [MODIFY] [object_enrich.py](file:///c:/Users/14426/Documents/ChatGPT/my-agent/deepagents_lab/src/deepagents_lab/object_enrich.py)
1. **升级 `make_vlm_summarizer`（Thinking 模型治本）**：
   - 增加 `thinking_supported = {"value": True}` 与 `max_tokens_supported = {"value": True}`；
   - `base_kwargs` 增加 `"max_tokens": 512`，调用 `create_chat_completion_compat(..., temperature=0.0, enable_thinking=False, ...)`；
   - `finish_reason == "length"` 且 `choice.message.content` 非空时直接采用。
2. **增强 `enrich_objects` 的 `best_effort` 模式（保持默认返回 `dict[str, str]` 向后兼容）**：
   - 新增可选参数 `best_effort: bool = False`、`max_consecutive_failures: int = 3`、`outcome_out: dict[str, Any] | None = None`；
   - `best_effort=True` 时使用 `threading.Event`（`trip_breaker`）+ 锁保护计数实现熔断与单对象跳过：
     - 致命错误（401/403/402、视觉拒收 `vision_unsupported`、降级后仍 4xx）立即熔断；
     - 瞬态错误（408/413/429/5xx/超时/连接错/空响应）跳过单对象、连续 3 次熔断（单次成功清零）；
     - 推进 `on_progress`（含跳过对象，防进度假死），成功对象原子写入 `enrichment_cache.json`；
     - `outcome_out` 回填 `total`、`cached`、`newly_enriched`、`skipped`、`aborted`、`warning`、`abort_reason_code`；
     - 仅当 `skipped == 0 and not aborted` 时 `warning = None`，否则生成客观中性中文 `warning`（不含密钥/URL/原始异常）。
3. **新增轻量辅助函数**：
   - `quarantine_corrupt_cache(cache_path: Path) -> Path | None`：缓存 JSON 格式损坏时重命名为 `enrichment_cache.corrupt-<timestamp>.json`；
   - `count_pending_enrich_objects(document: MinerUDocument, cached_summaries: dict[str, str] | None) -> int`：在内存中遍历 `iter_objects(document)` 统计尚未命中有效缓存的对象数（耗时 <1ms，零网络开销），供主入库回填 `pending_enrich_count`。

#### [MODIFY] [store.py](file:///c:/Users/14426/Documents/ChatGPT/my-agent/deepagents_lab/src/deepagents_lab/agent/store.py)
- `ingest_jobs` 建表 SQL 增补：
  - `warning TEXT`
  - `abort_reason_code TEXT`
  - `pending_enrich_count INTEGER`
- `_migrate_schema()` 通过 `PRAGMA table_info(ingest_jobs)` 零停机执行 `ALTER TABLE ingest_jobs ADD COLUMN ...`；
- `_row_to_ingest_job`、`create_ingest_job` 与 `update_ingest_job` 同步支持上述字段。

#### [MODIFY] [knowledge_base.py](file:///c:/Users/14426/Documents/ChatGPT/my-agent/deepagents_lab/src/deepagents_lab/zilliz_store/knowledge_base.py)
- 拆分两阶段 API（保留 `ingest_paper` 串联二者兼容旧调用方）：
  - `prepare_ingest(paper_id, mineru_dir, *, embeddings=None, enriched_summaries=None) -> PreparedPaperIngest`：纯计算与 Embedding 网络调用，**不访问 `self._conn` 与 `self._client`**，在 `ctx.lock` 外执行；
  - `commit_ingest(prepared: PreparedPaperIngest, *, preserve_on_upsert_error: bool = False) -> dict[str, Any]`：在 `ctx.lock` 内执行：
    - **安全热更新写入顺序（`preserve_on_upsert_error=True`，后台增强与重复入库默认启用）**：先读出 SQLite 中旧的 `child_id` 集合 → **先调用 `_upsert_points` 按同主键 `point_id_for_child(child_id)` 原地覆盖写入 Zilliz**（若此处网络超时抛错，旧向量 100% 完好无损！）→ 若新旧 `child_id` 存在差集孤立点，再仅按孤立主键 ID 删除 → 最后单事务更新 SQLite；
    - 无向量写入或全新论文仍走原有清理与写入逻辑。

#### [MODIFY] [context.py](file:///c:/Users/14426/Documents/ChatGPT/my-agent/deepagents_lab/src/deepagents_lab/web/context.py)
- `AppContext` 新增 `active_paper_jobs: dict[str, str] = field(default_factory=dict)`，按 `paper_id` 统一登记正在运行的 `ingest` / `enrich` 任务，防止主入库与后台增强并发互撞。

#### [MODIFY] [papers.py](file:///c:/Users/14426/Documents/ChatGPT/my-agent/deepagents_lab/src/deepagents_lab/web/routers/papers.py)
1. **`_default_enrich_paper`**：
   - `OpenAI(..., timeout=45.0, max_retries=0)`，`max_workers=3`，`best_effort=True`，读取前遇损坏缓存自动调用 `quarantine_corrupt_cache`；
   - 兼容 `ctx.enrich_paper` 旧签名（返回 `dict`）与新签名（返回 `(dict, outcome)`）。
2. **`_run_ingest_job`**：
   - 新增 `skip_reindex_if_no_new_enrich: bool = False`；
   - `run_enrich=False`（主入库默认路径）：跳过 Stage 2 视觉增强（若 `enrichment_cache.json` 已存在则安全读取复用，损坏则隔离忽略），调用 `count_pending_enrich_objects(doc, enriched_summaries)` 算出 `pending_enrich_count`，执行锁外 `prepare_ingest` + 短持锁 `commit_ingest`，收口 `completed` 并落库 `pending_enrich_count`；
   - `run_enrich=True`（后台静默增强或显式请求）：Stage 2 包裹在独立 `try/except` 软降级块内，绝不导致任务 `failed`；
   - **严格跳过重刷判定**：
     ```python
     should_skip_reindex = (
         skip_reindex_if_no_new_enrich
         and outcome["newly_enriched"] == 0
         and (outcome["skipped"] > 0 or outcome["aborted"])
     )
     ```
     满足则跳过重刷并写入 `warning`、`abort_reason_code`、`pending_enrich_count=outcome["skipped"]` 收口 `completed`；否则执行锁外 `prepare_ingest` + 短持锁 `commit_ingest(preserve_on_upsert_error=True)` 热更新索引，落库 `warning`、`abort_reason_code` 与最新 `pending_enrich_count`；
   - 主链路真失败时，经 `_format_ingest_error(exc)` 写入脱敏中文原因；`finally` 内在 `ctx.lock` 下按 `job_id` 精准清理 `ctx.active_paper_jobs`。
3. **主入库 `POST /api/papers/ingest` 与新增后台增强 `POST /api/papers/{paper_id}/enrich`（status `202`）共用 `active_paper_jobs` 单飞**：
   - `POST /api/papers/{paper_id}/enrich`：校验 `user_llm`（`ctx.enrich_paper is None` 时 `require_user_llm`），**不要求也不校验 MinerU Token**；在 `ctx.lock` 内校验 `paper` 与 `mineru_dir` 存在，检查 `ctx.active_paper_jobs.get(paper_id)` 若仍 `queued/running` 则幂等返回该 `job_id`；否则创建新 `job_id` 登记并启动后台线程执行 `_run_ingest_job(..., mineru_dir=resolved_mineru, run_enrich=True, use_vec=True, user_llm=user_llm, skip_reindex_if_no_new_enrich=True)`。

---

### 2. Spring Boot 业务网关（`paper_reader-backed`）

#### [MODIFY] [PaperSchemaInitializer.java](file:///c:/Users/14426/Documents/ChatGPT/my-agent/paper_reader-backed/src/main/java/com/workbench/config/PaperSchemaInitializer.java)、[PaperDoc.java](file:///c:/Users/14426/Documents/ChatGPT/my-agent/paper_reader-backed/src/main/java/com/workbench/entity/PaperDoc.java) & [UserAiConfig.java](file:///c:/Users/14426/Documents/ChatGPT/my-agent/paper_reader-backed/src/main/java/com/workbench/entity/UserAiConfig.java)
- `paper_doc` 自动迁移增补：
  - `enrich_status VARCHAR(16) NOT NULL DEFAULT 'PENDING' COMMENT '视觉增强状态: PENDING/RUNNING/PARTIAL/DONE'`
  - `enrich_warning VARCHAR(500) DEFAULT NULL`
  - `enrich_job_id VARCHAR(64) DEFAULT NULL`
  - **一次性幂等回填**（仅在本次启动真正新增 `enrich_status` 列时执行）：
    `UPDATE paper_doc SET enrich_status = 'DONE' WHERE parse_status = 'READY'`（线上历史已 `READY` 老论文默认置 `DONE`，不重复打扰老论文）；
  - **每次启动幂等僵尸自愈**（防上次停机/重启残留锁死）：
    `UPDATE paper_doc SET enrich_status = 'PENDING', enrich_job_id = NULL WHERE parse_status = 'READY' AND enrich_status = 'RUNNING'`；
- `user_ai_config` 自动迁移增补：
  - `auto_enrich_on_shelf TINYINT(1) NOT NULL DEFAULT 1 COMMENT '在读书架自动预热图表增强开关(1开启/0仅打开阅读时按需增强)'`；
- `PaperDoc`、`UserAiConfig`、`AiConfigResp`、`UpdateAiConfigRequest`、`DecryptedLlmConfig` 同步新增对应字段（`UpdateAiConfigRequest` 额外支持可选 `activePaperId`）。

#### [MODIFY] [UserAiConfigService.java](file:///c:/Users/14426/Documents/ChatGPT/my-agent/paper_reader-backed/src/main/java/com/workbench/service/UserAiConfigService.java)
1. **确定纯文本黑名单（替代脆白名单）**：
   - 新增 `public boolean isKnownTextOnlyModel(String modelName)`：仅拦截确定纯文本模型（如 `deepseek-chat`、`deepseek-reasoner`、`deepseek-r1`、`deepseek-v3`、`qwen-turbo`、`qwen-long`、`qwq`、`gpt-3.5`、`text-embedding`）；不拦截 `claude-*`、`gpt-4.1`、`gpt-5`、`o4-mini`、`glm-4.5v`、`kimi-k2.5` 等新型多模态模型；
   - 保留/扩充模型列表排序用的 `MULTIMODAL_KEYWORDS`（补齐 `gpt-5`、`gpt-4.1`、`claude-3`、`claude-sonnet-4`、`claude-opus-4`）。
2. **优化 `testConfig` 连通性探测**：
   - 请求体加入顶层 `"max_tokens": 16` 与顶层 `"enable_thinking": false`（**禁止套 `extra_body`**）；
   - **仅针对 400/422 快速返回**做有限逐级降级（先去掉 `enable_thinking` 重试，仍 400/422 再去掉 `max_tokens` 以最小请求体重试）；**401/403 与超时异常绝不重试**，直接返回脱敏中文引导；
   - `PROBE_TIMEOUT_SECONDS` 调整至 `20` 秒；超时时明确提示“若配置了 Thinking/推理型模型，建议更换常规视觉模型”。
3. **保存配置联动（零批跑 + 可选补跑当前阅读篇）**：
   - `updateConfig(Long userId, UpdateAiConfigRequest request)` 持久化 `autoEnrichOnShelf`（未传保持原值，新建默认 `true`）；
   - 当 `llmCredentialChanged == true` 时，通过注入可选 `BackgroundEnrichService` 在**事务提交后（`afterCommit`）**调用 `clearUserModelCaches(userId)`（清理失败冷却 + `nonVisionModels` 缓存）；
   - 若请求携带 `activePaperId`（仅阅读器内保存配置时传入）且新配置具备可用 LLM 凭证，事务提交后仅对**这一篇 `activePaperId`** 尝试单篇静默补跑（内部校验归属权 + `READY` + `enrich_status in (PENDING, PARTIAL)`），**绝不批量扫描历史冷库**。

#### [MODIFY] [PythonJobStatusResponse.java](file:///c:/Users/14426/Documents/ChatGPT/my-agent/paper_reader-backed/src/main/java/com/workbench/dto/PythonJobStatusResponse.java) & [PythonAiClient.java](file:///c:/Users/14426/Documents/ChatGPT/my-agent/paper_reader-backed/src/main/java/com/workbench/client/PythonAiClient.java)
- `PythonJobStatusResponse` 新增 `warning`、`abortReasonCode`（`@JsonProperty("abort_reason_code")`）、`pendingEnrichCount`（`@JsonProperty("pending_enrich_count")`）；
- `PythonAiClient`：
  - `ingestPaper` 请求体显式支持 `mineruDir` 与 `runEnrich`（主入库默认传 `run_enrich: false`！保留原有 3 参数重载兼容旧测试）；
  - 新增 `retryEnrichPaper(String paperId, DecryptedLlmConfig llmConfig)` 调用 `POST /api/papers/{paperId}/enrich`（`includeMineruToken = false`）。

#### [NEW] [BackgroundEnrichService.java](file:///c:/Users/14426/Documents/ChatGPT/my-agent/paper_reader-backed/src/main/java/com/workbench/service/BackgroundEnrichService.java)
- **轻量单线程守护执行器（适配 2C2G，零前端依赖，单篇触发 + 冷却 + 运行时能力自学习）**：
  - 内部持有：
    - 单线程 `ExecutorService`（daemon 线程，`@PreDestroy` 调用 `shutdownNow()` 优雅退出）；
    - `ConcurrentHashMap<String, Boolean> queuedPapers`：按 `paperId` 防止同论文重复入队；
    - `ConcurrentHashMap<String, Instant> failureCooldowns`（key 为 `userId + ":" + paperId + ":" + modelFingerprint`）：单篇同模型熔断后 **10 分钟冷却**；
    - `Set<String> nonVisionModels`（key 为 `userId + ":" + modelFingerprint`）：运行时一旦收到 Python `abort_reason_code == "vision_unsupported"` 即登记，直到用户换模型前 0 次再撞墙；
  - **`clearUserModelCaches(Long userId)`**：清理 `userId + ":"` 前缀的 `failureCooldowns` 与 `nonVisionModels`；
  - **`scheduleAfterCommitOrNow(Runnable task)`**：若当前存在活跃 Spring 事务（`TransactionSynchronizationManager.isActualTransactionActive()`），注册 `afterCommit` 回调；否则直接执行；
  - **`enqueuePaperEnrich(Long userId, String paperId, DecryptedLlmConfig llmConfig)`**：
    - 若 `llmConfig` 无效、命中 `userAiConfigService.isKnownTextOnlyModel(model)`、命中 `nonVisionModels` 或在 10 分钟冷却期内，直接静默返回（保持当前 `PENDING/PARTIAL` 状态，不发请求）；
    - 按 `queuedPapers.putIfAbsent(paperId, true)` 去重入队，后台单线程串行执行：
      1. 查询 `paper_doc`，确认存在、`parse_status == "READY"` 且 `enrich_status` 为 `PENDING` 或 `PARTIAL`；
      2. 使用 `LambdaUpdateWrapper` 定向列更新 `enrich_status = "RUNNING"`、`updated_at = now`；
      3. 调用 `pythonAiClient.retryEnrichPaper(paperId, llmConfig)` 拿到 `job_id`，定向列写入 `enrich_job_id`；
      4. 按 3 秒间隔温和轮询 `pythonAiClient.getJobStatus(jobId)`（上限 10 分钟兜底；`Thread.sleep(3000)` 捕获 `InterruptedException` 立即退出并复原状态；外层显式捕获 `BizException`（含 404）与 `RuntimeException`）：
         - `completed` 且 `warning` 为空（`pendingEnrichCount == 0`）：定向列写 `enrich_status = "DONE"`、`enrich_warning = null`、`enrich_job_id = null`；
         - `completed` 且 `warning` 非空：定向列写 `enrich_status = "PARTIAL"`、`enrich_warning = truncate(warning, 500)`、`enrich_job_id = null`；若 `abortReasonCode == "vision_unsupported"` 则写入 `nonVisionModels`，否则写入 10 分钟 `failureCooldowns`；
         - `failed` / `404` / `null` / 异常 / 超时：定向列写 `enrich_status = "PARTIAL"`（原为 `PENDING` 则回退 `PENDING`）、`enrich_job_id = null`、记录 10 分钟冷却，**绝不修改 `parse_status = "READY"`**；
      5. `finally` 释放 `queuedPapers.remove(paperId)`。

#### [MODIFY] [PaperService.java](file:///c:/Users/14426/Documents/ChatGPT/my-agent/paper_reader-backed/src/main/java/com/workbench/service/PaperService.java)
1. **主入库传 `run_enrich = false`**：`uploadPdf` 与 `enablePaperAi` 调 `pythonAiClient.ingestPaper` 时统一传 `runEnrich = false`，进入 `PROCESSING` 时将 `enrichStatus = "PENDING"`、`enrichWarning = null`、`enrichJobId = null`。
2. **`getPaperStatus` 首次 `completed` 按 `pending_enrich_count` + `READING` + `auto_enrich_on_shelf` 决策**：
   - `jobStatus == "completed"` 时：落库 `parseStatus="READY"`、`mineruDir=job.mineruDir`、`errorMessage=null`、`enrichJobId=null`；
   - 若 `job.getPendingEnrichCount() != null && job.getPendingEnrichCount() == 0`：直接落库 `enrichStatus = "DONE"`、`enrichWarning = null`（纯文论文或缓存已全齐，0 后续开销）；
   - 否则落库 `enrichStatus = "PENDING"`，查询当前用户 `user_paper_rel` 与解密配置：仅当该篇处于 **`READING`** 且用户开启了 **`autoEnrichOnShelf`（默认 `true`）** 时，通过 `scheduleAfterCommitOrNow` 在事务提交后投递 `backgroundEnrichService.enqueuePaperEnrich(userId, paperId, llmConfig)`；
   - `jobStatus == "failed"` 时：落库 `parseStatus="FAILED"`、`errorMessage`，**若 `job.mineruDir` 非空则原样持久化回 `paper_doc.mineru_dir`**（禁止本地文件校验）。
3. **`getPaperToc` & `updateReadingStatus` 单篇懒触发（`applyReadingStatusBatch` 刻意不触发）**：
   - `getPaperToc(userId, paperId)`（打开论文进入工作台，**同时覆盖 `READING` 与 `COMPLETED` 复习**）：当论文 `READY` 且 `enrich_status` 为 `PENDING` 或 `PARTIAL` 时，不受 `auto_enrich_on_shelf` 限制（用户已经点开要读了），通过 `scheduleAfterCommitOrNow` 投递单篇增强；
   - `updateReadingStatus(userId, paperId, "READING")`（单篇手动移入在读书架）：当论文 `READY` 且 `enrich_status` 为 `PENDING` 或 `PARTIAL` 且用户开启了 `auto_enrich_on_shelf` 时，通过 `scheduleAfterCommitOrNow` 投递单篇预热；
   - `applyReadingStatusBatch(..., "READING")`（B1 批量整理移入）：**刻意不触发后台增强**，避免一次整理多篇引发扣费突刺，等用户真正点开时由 `getPaperToc` 接管。
4. **`enablePaperAi` 老 `FAILED` 论文零成本恢复与额度审计**：
   - 优先使用 `doc.getMineruDir()`（仅用 `StringUtils.hasText` 判空，严禁 `Files.isDirectory`）；若为空且原状态 `FAILED` 且 `doc.getIngestJobId()` 非空，尝试从 `pythonAiClient.getJobStatus(doc.getIngestJobId())` 回收 `mineruDir` 并持久化；
   - 仅当显式复用 `resolvedMineru` 或用户配置个人 MinerU Token 时免免费额度校验，且**不重置**历史 `usedPlatformMineru=true` 与 `createdBy` 审计字段。

---

### 3. React 前端（`paper_reader-front`）

#### [MODIFY] [AiSettingsModal.tsx](file:///c:/Users/14426/Documents/ChatGPT/my-agent/paper_reader-front/src/components/AiSettingsModal.tsx)、[WorkbenchOverlays.tsx](file:///c:/Users/14426/Documents/ChatGPT/my-agent/paper_reader-front/src/pages/workbench/WorkbenchOverlays.tsx)、[aiConfig.ts](file:///c:/Users/14426/Documents/ChatGPT/my-agent/paper_reader-front/src/api/aiConfig.ts) & [workbench.ts](file:///c:/Users/14426/Documents/ChatGPT/my-agent/paper_reader-front/src/types/workbench.ts)
- **`AiSettingsModal.tsx` 两处克制改动**：
  1. 新增 `isThinkingModel(modelName)`（匹配 `thinking`、`reasoner`、`-r1`、`qwq`、`qvq`），在模型输入框下方展示温和的琥珀色提示（兼容浅色/护眼/夜间三套主题，提醒思考模型响应偏慢，日常科研阅读推荐 `qwen3-vl-plus`、`Qwen/Qwen3-VL-32B-Instruct`、`gpt-4o`；不将 `qvq` 误说成不支持图片；不禁止保存）；
  2. 新增一行轻量开关「**在读书架自动预热图表增强**」（对应 `auto_enrich_on_shelf`，默认开启；小字说明：关闭后仅在打开论文阅读时按需增强，更省 API 费用）；
  3. 接收可选 prop `activePaperId?: string | null`（仅 `WorkbenchOverlays.tsx` 传入当前正在读的 `activePaperId`，书架/导航入口不传），保存配置时随请求体附带 `active_paper_id`。
- **明确不做**：不在 `RightChatPanel.tsx` 或书架页增加常驻 `enrich_warning` 横幅与手动「补跑图表增强」按钮；不改动 `usePaperIngestPolling` 的 `READY` 停表逻辑。

---

## Verification Plan

### Automated Tests

1. **Python 单元测试**
   - 新建 `deepagents_lab/tests/test_object_enrich.py`：覆盖 `enable_thinking=False` + `max_tokens=512`、参数逐项降级、`finish_reason="length"`、`best_effort=True` 下 401/403/402/视觉拒收(`vision_unsupported`)/其他 4xx 立即熔断、单对象瞬态跳过与连续 3 次熔断、`quarantine_corrupt_cache` 隔离损坏缓存、`count_pending_enrich_objects` 统计；
   - `deepagents_lab/tests/test_agent_store.py`：覆盖 `ingest_jobs` 新增 `warning` / `abort_reason_code` / `pending_enrich_count` 零停机 `PRAGMA` 迁移与更新；
   - `deepagents_lab/tests/test_web_api.py`：覆盖主入库 `run_enrich=False` 秒进 `completed` 并返回 `pending_enrich_count`、补跑 `POST /api/papers/{id}/enrich` 与 `ingest` 共享 `active_paper_jobs` 单飞幂等、`newly_enriched==0 && skipped>0` 跳过重刷、`newly_enriched==0 && skipped==0` 必重刷、`prepare_ingest` 锁外执行 + `commit_ingest` 先 `upsert` 失败保留旧向量、`ctx.enrich_paper` 旧签名向后兼容；
   - 运行：`deepagents_lab\.venv\Scripts\python.exe -m unittest tests.test_object_enrich tests.test_agent_store tests.test_web_api -v`。

2. **Spring Boot 单测**
   - `UserAiConfigServiceTest`：顶层 `enable_thinking: false` + `max_tokens: 16`（无 `extra_body`）、400/422 逐级降级、401/403 与超时不重试、`isKnownTextOnlyModel` 不误杀 `claude-sonnet-4` / `gpt-4.1` / `glm-4.5v`、保存 `autoEnrichOnShelf`、换模型仅调用 `clearUserModelCaches` + 可选单篇 `activePaperId` 触发（绝不批量扫库）；
   - `PaperUploadAndStatusTest`：主入库传 `run_enrich=false`、`pending_enrich_count==0` 直接置 `DONE`、首次 `completed` 按 `READING + auto_enrich_on_shelf` 决策且通过 `afterCommit` 投递、`getPaperToc` 对 `READING` 与 `COMPLETED` 均触发懒增强、`updateReadingStatus(READING)` 尊重 `auto_enrich_on_shelf`、`applyReadingStatusBatch` 不触发增强、失败原样持久化 `mineru_dir`、老 `FAILED` 回收 `mineru_dir` 免额度且保留 `usedPlatformMineru/createdBy`；
   - 新增 `BackgroundEnrichServiceTest`：定向列更新 `RUNNING → DONE/PARTIAL`、纯文本黑名单 0 请求、`vision_unsupported` 记入 `nonVisionModels` 后 0 次再撞墙、Python 404（`BizException`）/失败不改 `parse_status=READY`、10 分钟同模型冷却、`clearUserModelCaches` 清理两类缓存后立刻可重新触发；
   - 运行：`mvn -f paper_reader-backed\pom.xml test`。

3. **前端构建与 Lint**
   - `npm --prefix paper_reader-front run build`（退出码 0）
   - `npm --prefix paper_reader-front run lint`（0 errors，无新增 warnings）

### Manual Verification
1. **纯文本模型 / Thinking 模型上传实测**：配 `deepseek-chat` 或 `Qwen3-Omni-30B-A3B-Thinking` 上传新论文 → MinerU 完成后**秒进 `READY`**，阅读、目录、翻译、全文问答全部立即可用，页面**无任何常驻报错横幅**；数据库 `paper_doc.enrich_status = 'PENDING'`。
2. **阅读器内换模型即时自愈实测**：停留在工作台打开「AI 配置」切回 `qwen3-vl-plus` 点保存 → 后台立即静默补跑**眼前这一篇**，热更新索引并置 `enrich_status = 'DONE'`（冷库其他论文 0 触发）。
3. **「在读书架自动预热」开关实测**：关闭开关后上传新论文或手动移入在读书架，确认后台 0 VLM 请求；点开该论文进入工作台后自动静默补齐。
4. **老 `FAILED` 论文恢复实测**：对历史 `FAILED` 论文点击重试 → 回收旧 `mineru_dir` 跳过 MinerU 秒进 `READY`，再静默后台补齐增强。

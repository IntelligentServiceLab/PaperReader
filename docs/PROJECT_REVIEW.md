# my-agent 项目评审报告

> 面向整个仓库（Python AI/RAG 引擎 + Spring Boot 业务网关 + React 阅读器 + Docker 部署）的架构、代码、安全与成熟度评审。
> 本文只做诊断与建议，不包含任何密钥、口令或令牌的明文。

| 项目 | 内容 |
| :--- | :--- |
| 评审对象 | `my-agent` 全仓库 |
| 评审日期 | 2026-11-26 |
| 评审方式 | 逐模块静态阅读 + 本地构建/测试实测 |
| 覆盖范围 | `deepagents_lab/`、`paper_reader-backed/`、`paper_reader-front/`、`deploy/`、`docs/`、根目录脚本 |
| 未覆盖 | 未连接真实 Zilliz / MinerU / 大模型做线上回归；未执行 Java 测试（本机无 JDK/Maven） |

---

## 1. 结论摘要

这不是一个“练手 demo”，而是一个**功能闭环完整、可以单机上线**的产品：解析入库、混合检索、多模态 Agent 问答、可回指引用、选区钉标签、多论文知识库、账号体系与小组协同都已落地，并配有 Docker Compose 单机编排与部署文档。

工程规范度明显高于一般个人项目：全链路统一坐标协议、证据与论述分离、引用硬校验、四维预算护栏、单元测试覆盖存储与编排、Java 侧的双令牌轮换与 SSRF 防护都做得比较扎实。

**主要短板集中在三处，且都不是功能问题：**

1. **密钥治理**：`application.yml` 写入了真实可用的数据库口令与邮箱授权码，并带默认 JWT/加密密钥，CORS 默认放开为 `*`。
2. **单进程串行 + 会话态留在 Python SQLite**：所有问答被一把全局锁串行化；“Spring Boot 是唯一业务真相源”的架构承诺并未落地。
3. **检索规模化的天花板**：BM25 在每次查询时全量拉取 chunks 并在进程内重建索引，适合十几篇论文，不适合上千篇。

综合成熟度 **7.3 / 10（生产就绪度）**，作为求职作品集可给 **9 / 10**。

---

## 2. 项目全貌

### 2.1 分层与体量

| 层 | 目录 | 规模 | 关键职责 |
| :--- | :--- | :--- | :--- |
| AI / RAG 引擎 | `deepagents_lab/src/deepagents_lab` | 26 个 `.py`，约 9 400 行 | MinerU 解析、父子块、混合检索、Agent 状态机、Zilliz 知识库、FastAPI |
| 业务网关 | `paper_reader-backed/src/main/java` | 112 个 `.java`，约 7 360 行 | JWT/双令牌、论文存储与去重、标注 ACL、小组、用量账单、SSE 代理 |
| 阅读器 | `paper_reader-front/src` | 43 个 `.ts/.tsx`，约 14 000 行 | PDF.js 三栏工作台、框选、高亮、引用跳页、小组页 |
| 部署 | `deploy/` | compose + nginx + DEPLOY.md | 仅暴露 80 端口，其余服务走 Docker 内网 |
| 独立练习 | `s07_task_persistence/` | 2 个文件（TODO 未实现） | 与主线无关 |

### 2.2 运行入口

- Python：`python -m deepagents_lab.web.api`（`deepagents_lab/src/deepagents_lab/web/api.py:1080`），根目录 `start_python.bat`、`deepagents_lab/run_server.bat` 是本地快捷方式；Docker 内监听 `0.0.0.0:8000`。
- Java：`com.workbench.WorkbenchApplication`，Spring Boot 2.7.18 / JDK 8 / MySQL 5.7，默认 8080。
- 前端：Vite 8 + React 19 + `pdfjs-dist` 6，`vite.config.ts` 中 `/api` 代理到 `127.0.0.1:8080`。
- 生产：`deploy/docker-compose.yml`，四服务 `mysql / ai-engine / backend / frontend`，只有 `frontend` 映射宿主机端口。

### 2.3 主数据流

```text
上传 PDF（Spring，SHA-256 全站去重）
  └─> POST /internal/ai/papers/{id}/ingest（异步 job）
        └─> MinerU v4 解析 → content_list_v2.json + 官方裁图
              └─> 父子块构建 → VLM 图表语义增强 → Zilliz 入库 + SQLite 元数据
问答（前端框选 0–1000 坐标）
  └─> Spring：鉴权 + ACL 校验 + BYOK 头透传 + SSE 转发
        └─> Python：resolve_selection → LangGraph 5 节点 → 引用校验 → 落盘
              └─> 前端：token 流式渲染 + [E1]/[R1] 点击跳页高亮 bbox
```

---

## 3. 关键设计剖析

### 3.1 统一坐标协议（产品差异化的地基）

- **实现**：`agent/state.py:14` 的 `validate_bbox` 强制 `norm_1000_top_left`；`Region` / `CitationHighlight` 反序列化时同样校验；`agent/spatial.py:51` 的 `resolve_selection` 用重叠比例把选区映射到正文块、图、表、公式；`spatial.py:209` 的 `build_citation_targets` 生成前端可直接消费的 `highlights`。
- **价值**：框选、检索命中、引用回指、文档标签共用同一坐标系，与 PDF 缩放/渲染分辨率无关，前端 `PdfWorkspace.tsx:192` 的 `bboxToStyle` 直接按百分比定位即可。
- **边界**：未处理 PDF 页面 `/Rotate` 旋转与非等比缩放的坐标变换，属潜在偏差点（见 6.3）。

### 3.2 父子块与“顺藤摸瓜”

- **实现**：`parent_chlid.py:18` 以章节为边界构建父块，子块切成后立刻校验 `"".join(child_texts) == parent.page_content`（`parent_chlid.py:100`），不成立即抛错；`answer_context.py:14` 先按 RRF 取证据，再按 `max_parents` 展开父块，并把同父块下未命中的图/表/公式作为 `related_objects` 带出，受 `max_images` 限额。
- **价值**：引用页码/来源块 ID 不会漂移；“正文提到图 3”能把图 3 的裁图一并送给模型，解决“文字命中但图表看不见”的常见断裂。

### 3.3 渐进式读图与硬预算

- **实现**：`tools.py:208` 的 `PaperToolchain` 持有 `RunBudget(max_steps / max_images / max_parents / max_tool_calls)`；`search_paper` 显式传 `image_kinds=()` 与 `max_images=0`（`tools.py:346`），保证检索阶段零图；`inspect_visual`（`tools.py:404`）对已读对象复用缓存、不重复扣图额度，并返回 `skipped_budget / missing_ids` 供编排器感知。
- **价值**：把“成本与延迟”写进代码而不是文档；一种额度耗尽只禁用该项能力，其他工具仍可继续。

### 3.4 五节点可控状态机

- **实现**：`graph.py:1475` 编译 `plan_and_route → execute_tools → reflect_and_decide → synthesize_answer → verify_and_persist`；条件边在 `graph.py:2008` / `2016`。
- **细节**：反思节点先做硬熔断（步数或工具额度耗尽即收口，`graph.py:1651`）；`complexity=simple` 且首轮已有有效证据时跳过第二次反思 LLM 往返（`graph.py:1667`）；反思器只拿到证据摘要与 400 字预览，不灌全文。
- **价值**：路由、反思、生成各自职责单一；补充查询有上限，不会无限循环。

### 3.5 Append-only 纪元的上下文工程

- **实现**：`_new_epoch_state`（`graph.py:497`）、`compact_thread_epoch`（`graph.py:590`）、`_build_incremental_context`（`graph.py:683`）。
- **机制**：跨轮只发送“新增证据”；已发送过的条目不重复灌入，只回传其引用编号（`reused_ids`）；引用编号单调递增（`E*` 证据、`R*` 关联对象）；图/表首次被批准看图时以原编号补充裁图；到轮数/图片数/prompt token 水位就压缩成“工作记忆摘要”，并释放 base64 图片。
- **价值**：这是本仓库最具“工程含量”的部分——多数 RAG 项目止步于“把历史拼进 context”，这里做到了可压缩、可去重、编号稳定的多轮记忆。

### 3.6 Java 侧的安全与可靠性细节

- **双令牌**：`RefreshTokenService:92` 用不透明随机令牌（只存 SHA-256 哈希），每次刷新轮换；`RefreshTokenService:107` 检测到已作废令牌被重放时，吊销整个 `familyId` 并写审计日志。
- **密钥托管**：`AiKeyCryptoService` 用 AES-256-GCM（12 字节 IV + 128 bit tag）加密用户 API Key 与 MinerU Token，落库同时存掩码。
- **SSRF 防护**：`UserAiConfigService:408` 起，仅允许 `https://` 公网域名或本地 `http://localhost/127.0.0.1`，拒绝内网段、保留地址与云元数据，并对域名做解析后再判一次。
- **CRUD 与权限**：`user_annotation_acl` + `user_paper_rel` 做多用户隔离；`GroupService` 每个入口都 `requireMembership`，组长操作单独 `requireLeader`；论文按 SHA-256 全站去重，用户之间只共享解析产物、各自私有阅读空间。
- **文件服务**：`PaperService:671` 对裁图 `path` 做 `/`、`\\`、`:`、`..` 过滤，PDF 用流式输出并带 `Content-Disposition` 清洗。

---

## 4. 实测验证记录

### 4.1 前端构建（通过）

命令：`cd paper_reader-front; npm run build`

- `tsc -b && vite build` 成功，耗时 6.3s。
- 产物：`dist/assets/index-*.js` **1 358.54 kB**（gzip 396.78 kB），`pdf.worker.min-*.mjs` **1 271.91 kB**，CSS 98.65 kB。
- Vite 提示存在 >500 kB 的 chunk，未做 code-split。
- 说明：构建会重写 `dist/`（该目录已在 `.gitignore` 中）。

### 4.2 Python 测试（受本机环境阻断，非代码缺陷）

命令：`cd deepagents_lab; .\.venv\Scripts\python.exe -m unittest discover -s tests -p "test_*.py"`

- 结果：**63 个用例，16 errors + 1 failure**。
- 错误信息集中在 `sqlite3.OperationalError: no such table: main.chunks / main.annotations / threads`，失败用例为 `test_cleanup_redundant_mineru_files_keeps_json_and_images`（zip 未删除）。

**根因定位（已逐项复现）：**

| 实验 | 结果 |
| :--- | :--- |
| `sqlite3.connect(tmp.db)` → `CREATE TABLE` → 查询 `sqlite_master` | 返回 `[]`，`.db` 文件 0 字节 |
| 同样操作改用 `journal_mode=MEMORY / OFF / PERSIST / TRUNCATE` | 建表成功（8 192 字节） |
| 同样操作保持默认或 `WAL` | 失败；目录里残留 512 字节 `-journal` |
| `open()` 写文本 | 正常 |
| `os.remove` / `Path.unlink` | 调用成功但文件仍存在 |
| PowerShell `Remove-Item` 删除同一文件 | 正常删除 |

结论：本机这个 uv 管理的 CPython 3.12 在本会话环境中**文件删除被静默拦截**。SQLite 的默认回滚模式与 WAL 提交都依赖删除 journal 文件，因此落盘全部失败；测试里的 `unlink` 同样无效，导致清理用例失败。

这是**执行环境问题，不是项目 bug**。在用户自己的终端（非本会话托管进程）执行同一命令应全绿。建议的验证方式：

```powershell
cd deepagents_lab
.\.venv\Scripts\python.exe -m unittest discover -s tests -p "test_*.py" -v
```

如仍出现同类报错，可临时在 `AgentStore` 初始化时改用 `PRAGMA journal_mode = TRUNCATE` 验证，但这只是诊断手段，不建议写死进代码。

### 4.3 Java 测试（未执行）

本机无 `java` / `mvn`，`paper_reader-backed/target/paper-workbench-server-1.0.0-SNAPSHOT.jar`（38 MB，2026-11-25 构建）表明此前编译通过。源码中 `src/test/java` 下共 **15 个测试类**，覆盖认证、ACL 隔离、上传与状态、SSE 代理、小组服务、密钥加解密等。

---

## 5. 问题清单

### 5.1 P0 · 安全（建议立即处理）

| ID | 位置 | 问题 | 影响 |
| :--- | :--- | :--- | :--- |
| P0-1 | `paper_reader-backed/src/main/resources/application.yml` | DB 口令、QQ 邮箱授权码等写成默认值；`jwt.secret`、`ai.key-encryption-secret` 带可用默认值；`cors.allowed-origin-patterns` 默认 `*` | 密钥随仓库分发；默认密钥下 JWT 可被伪造、用户 API Key 可被解密；CORS 反射任意 Origin |
| P0-2 | `deepagents_lab/src/deepagents_lab/web/api.py` | 无任何内网鉴权（README/roadmap 声称的 `X-Internal-Token` 未实现） | 目前仅靠“compose 不映射端口”兜底；一旦误暴露 8000，全库数据与 BYOK 头一起暴露 |
| P0-3 | `web/api.py:717` 的 `ingest_paper_async` | `mineru_dir` / `pdf_path` 直接取自请求体，仅校验存在性，未限定在 `ingest_output_dir` | 可让服务解析并入库任意本地目录；配合 P0-2 形成任意文件读取链路 |

**处理建议**

1. 立即轮换数据库口令与邮箱授权码（视为已泄露）。
2. `application.yml` 的敏感项一律改为无默认值，缺失即启动失败；部署模板只保留 `${VAR}` 占位。
3. CORS 收窄到前端实际域名，禁止 `*` 与 `allowCredentials(true)` 同时出现。
4. 为 Python 服务加统一中间件：校验 `X-Internal-Token`（从环境变量读取），并在 Spring 侧固定注入；`ingest` 对路径做 realpath + 前缀白名单校验。

### 5.2 P1 · 架构与容量

| ID | 位置 | 问题 | 影响 |
| :--- | :--- | :--- | :--- |
| P1-1 | `web/api.py:936` | `_execute_ask` 全程持全局 `threading.RLock`，包含两次 LLM 调用 | 单进程并发度 = 1；SSE 超时 600s，多用户直接排队 |
| P1-2 | `web/api.py` + `agent/store.py` | threads / messages / runs / thread_epochs 全在 Python 容器内 SQLite；MySQL 只有 ACL 与账单 | “Spring 是唯一业务真相源”未落地；Python 多副本会话不一致、容器重建/迁移易丢会话 |
| P1-3 | `zilliz_store.py:1122` `search_corpus`，`zilliz_store.py:1016` `_load_chunks` | 每次查询把目标范围 chunks 全量读入内存并重建 BM25 | 十几篇无感，上千篇退化为 O(N) 全表扫描 + 每次重建索引 |
| P1-4 | `web/api.py:742` `state["jobs"]` | 异步任务存内存字典，重启即失；无并发上限 | 重启后进度丢失；批量上传可能打爆解析队列 |
| P1-5 | `web/api.py:1022` SSE | 裸线程 + 无界 `queue.Queue`，客户端断开后无取消 | 用户关页后仍继续调用模型，产生无意义费用 |

**处理建议**

1. 锁粒度改为“每 thread / 每 paper”级别，或者干脆无锁 + 每请求独立 service；配线程池与信号量限制并发 LLM 调用。
2. 把会话、消息、运行、纪元状态迁移到 MySQL（或 Redis + MySQL），Python 只保留无状态计算与解析产物。
3. 检索改为 Milvus 2.5+ 全文检索 / 稀疏向量召回，保留现有 RRF 融合；先做一次 A/B 对比再切换。
4. job 状态落库（`ingest_job` 表）或至少落 Redis，并在 Spring 侧做每用户并发限制。
5. SSE 生成器捕获断开（`request.is_disconnected` / generator close）后置取消标志，worker 检查标志提前退出。

### 5.3 P2 · 工程债

| ID | 位置 | 问题 |
| :--- | :--- | :--- |
| P2-1 | `rag_answer.py` 与 `agent/graph.py` | 两套消息拼装/引用校验仍在并行，`graph.py` 直接 import `verify_citations`，分层承诺与代码不一致 |
| P2-2 | `sql/schema.sql` + `config/PaperSchemaInitializer.java` | 无 Flyway/Liquibase，靠启动时 `CREATE TABLE IF NOT EXISTS` 与手写 `ALTER` 迁移，不可审计、难回滚 |
| P2-3 | `AGENTS.md`、`paper_reader-front/README.md` | 文档漂移：`AGENTS.md` 指向已删除的 `docs/architecture.md`、`chat/pipeline.py`；前端 README 是根 README 的旧拷贝；文档声称内网 token 但代码未实现 |
| P2-4 | 仓库根 | 38 MB `target/*.jar`、`dist/`、`*.sqlite3`、`.tmp/*.db` 探针文件、`.codegraph/codegraph.db` 6 MB 留在工作区（多数已被 gitignore，但仍占空间、易误传） |
| P2-5 | `PdfWorkspace.tsx`（56 KB）、`WorkbenchPage.tsx`（48 KB）、`LeftSidebar.tsx`（41 KB） | 单文件组件过大，状态与渲染耦合，后续改动风险高 |
| P2-6 | 前端打包 | 单 chunk 1.36 MB，未按路由/面板 code-split；PDF 页虽用 IntersectionObserver 懒渲染，但首屏仍加载全量逻辑 |
| P2-7 | `application.yml` + `pom.xml` | JDK 8 + MySQL 5.7 + Spring Boot 2.7（已停止开源维护），与“企业级”叙事存在张力；同时前端选用 `pdfjs-dist 6` / `typescript ~7`，两头都是升级风险 |

---

## 6. 具体风险点补注

### 6.1 密钥与默认配置（P0-1 展开）

`application.yml` 的问题不只是“写死了密码”，而是**默认值可用且看起来是真实凭据**：数据库口令、SMTP 用户名与授权码都有具体值，JWT 与 AI 加密密钥也有固定默认串。任何拿到仓库副本的人都能直接解密用户 API Key（如果对方使用了默认密钥）或签发 JWT。

`.gitignore` 覆盖了 `.env`、`target/`、`dist/`、`*.sqlite3`，但**没有覆盖 `application.yml`**，因此该文件是随仓库提交的。这一条应当在任何公开演示之前处理。

### 6.2 “真相源”与部署形态（P1-2 展开）

MySQL 侧表（`paper_reader-backed/sql/schema.sql`）：`sys_user`、`sys_refresh_token`、`sys_auth_audit_log`、`paper_doc`、`user_paper_rel`、`user_annotation_acl`、`ai_usage_ledger`、`user_pdf_highlight`、`user_ai_config`、`research_group`、`group_member`、`group_paper`、`sys_password_reset_code`。

**没有 threads / messages / runs 表**。会话本体在 Python 容器的 `agent_workbench.sqlite3`。这意味着：

- `docker compose up` 重建 ai-engine 容器时，若 volume 未挂好，会话全丢；
- 水平扩容 ai-engine 副本时，各自持有不同会话；
- 备份必须额外备份 ai-meta 卷，恢复顺序也有依赖。

这不是“能不能跑”的问题，而是“能不能作为产品长期运营”的问题。

### 6.3 坐标与 PDF 旋转（待验证）

`PdfWorkspace.tsx:192` 直接用百分比定位 bbox，依赖“页面渲染矩形与 PDF 页面坐标一一对应”。若遇到带 `/Rotate 90/270` 的扫描件，或前端做了非等比缩放，bbox 会偏。MinerU 输出的是页面坐标，前端 PDF.js 的 viewport 已含旋转，两者需要显式换算。建议在 `PdfWorkspace` 渲染页时读取 `page.rotate` 并做一次坐标变换，或在入库时统一把 bbox 归一化到“渲染后视角”。

---

## 7. 成熟度评分

| 维度 | 分数 | 依据 |
| :--- | :--- | :--- |
| 架构设计 | 8.5 | 三层职责清晰；坐标/证据/预算三个协议贯穿全链路 |
| 代码规范 | 8.5 | 中文 docstring 逐参数说明、类型标注齐全、原子写盘、错误分类明确 |
| 安全 | 6.0 | 认证/加密/SSRF 做得好，但密钥治理与 Python 无鉴权是硬伤 |
| 可扩展性 | 6.0 | 全局锁 + SQLite 会话 + 全量 BM25，卡在单机单进程 |
| 可观测性 | 7.0 | usage/token/工具轨迹/运行状态齐全；缺结构化日志与指标面板 |
| 测试 | 7.5 | 63 个离线用例覆盖面广；缺检索质量断言与前端测试 |
| 部署 | 8.5 | 单端口、健康检查、卷分离、备份/HTTPS/ARM 全部有文档 |
| 文档 | 6.5 | 主线 README 与 DEPLOY 质量高；子项目文档与代码漂移 |

**综合：7.3 / 10（生产就绪度）；作品集视角 9 / 10。**

---

## 8. 改进路线（按优先级）

### 第一步（半天）：安全收口

- 轮换数据库口令与邮箱授权码。
- `application.yml` 敏感项改为纯占位 + 启动校验；CORS 收紧。
- Python 加内网 token 中间件；`ingest` 路径白名单。

**验收**：仓库内全文检索不到任何真实凭据；未带 token 的 `/api/*` 请求返回 401；`ingest` 传 `../../etc` 之类路径被 400 拒绝。

### 第二步（3–5 天）：状态归位与并发

- messages / runs / epochs / jobs 迁到 MySQL（Python 侧只留派生缓存）。
- 去掉全局锁，改每会话粒度；LLM 调用加并发信号量。
- SSE 断开可取消。

**验收**：两个浏览器同时提问互不阻塞；重建 ai-engine 容器后点标签仍能恢复会话；批量 5 篇上传时 job 状态仍可查。

### 第三步（约一周）：检索规模化

- Milvus 全文检索/稀疏向量替代进程内 BM25 重建，保留 RRF。
- 用现有 `evals/` 语料做切换前后 Hit@K / MRR 对比。

**验收**：千篇级语料下 P95 检索延迟可控（目标 <300 ms），指标不低于当前基线。

### 第四步：评测闭环

- 把 `evals/` 里的 6 份报告固化为 CI 断言（Hit@K、MRR、Object Hit、Avg Sent Images、引用合法率、负样本拒答率）。

**验收**：PR 合并前自动跑评测，指标回退即失败。

### 第五步：前端与文档

- 按路由与面板 code-split，主 chunk 压到 500 kB 以内。
- 统一文档：删除/重写 `AGENTS.md` 中失效路径；前端 README 换成真实说明；补上 Python 内网鉴权说明。
- 清理工作区大文件（jar、dist、sqlite、探针文件）。

---

## 9. 附录

### 9.1 关键文件索引

```text
deepagents_lab/
├─ src/deepagents_lab/
│  ├─ mineru.py                 # 官方 ZIP 解包、v2 内容块规范化
│  ├─ parent_chlid.py           # 章节父块 + 可还原子块
│  ├─ object_extract.py         # 图/表/公式枚举
│  ├─ object_enrich.py          # VLM 语义增强（断点续跑、原子落盘）
│  ├─ bm25_search.py / vector_search.py / hybrid_search.py  # RRF 融合
│  ├─ answer_context.py         # 证据选择 + 父块展开 + 顺藤摸瓜
│  ├─ zilliz_store.py           # 知识库 + 单篇视图 + 跨论文检索
│  ├─ agent/state.py            # 坐标/引用/预算强类型
│  ├─ agent/spatial.py          # 选区解析 + 引用高亮包
│  ├─ agent/tools.py            # 受控工具集 + AST 计算器
│  ├─ agent/graph.py            # 5 节点状态机 + 纪元上下文
│  ├─ agent/store.py            # SQLite 会话/标签/运行
│  └─ web/api.py                # FastAPI 产品接口 + SSE
paper_reader-backed/
├─ src/main/java/com/workbench/
│  ├─ config/                   # Security/JWT/CORS/Schema 初始化
│  ├─ controller/               # auth / paper / annotation / chat / group
│  ├─ service/                  # Auth / Paper / ChatProxy / Group / AI 配置
│  └─ client/PythonAiClient.java# SSE 与二进制代理、BYOK 头
└─ sql/schema.sql               # MySQL 5.7 建表
paper_reader-front/
├─ src/components/PdfWorkspace.tsx      # PDF 渲染 + 框选 + 高亮
├─ src/components/RightChatPanel.tsx    # 对话流式渲染
└─ src/api/stream.ts                    # SSE 帧解析
deploy/
├─ docker-compose.yml / DEPLOY.md
└─ nginx/default.conf           # API 反代 + SSE 关缓冲
```

### 9.2 复现命令

```powershell
# 前端构建
cd paper_reader-front; npm run build

# Python 离线回归（应在正常终端环境全绿）
cd deepagents_lab; .\.venv\Scripts\python.exe -m unittest discover -s tests -p "test_*.py" -v

# 本地启动 Python 服务
cd deepagents_lab; .\.venv\Scripts\python.exe -m deepagents_lab.web.api --host 127.0.0.1 --port 8000

# 单机编排
cd deploy; docker compose up -d --build
```

### 9.3 评审局限

- 未在真实 Zilliz / MinerU / 模型服务上跑端到端问答，检索质量结论仅来自 `evals/` 既有报告与代码路径分析。
- Java 测试未执行，结论基于源码阅读与既有构建产物。
- 本机 Python 环境存在文件删除被拦截的问题，导致存储类测试未能得到“全绿”实证。

# 代码审查报告（Open Code Review · 委托模式）

- **审查日期**：2026-12-28
- **审查对象**：`my-agent` 仓库当前工作区未提交变更（Python AI 引擎 / Spring Boot 网关 / React 前端）
- **审查基线**：分支 `master`，HEAD `27fb0c3`（`feat(reader,translation): 自由文字框可扩展样式升级、对照字号独立缩放、右侧收起把手与翻译退避重试 (A20, A21, A25, A26)`）
- **审查模式**：`workspace` 模式（覆盖已暂存、未暂存与未跟踪文件）
- **审查工具**：Alibaba Open Code Review（`ocr` CLI v1.15.3），**委托模式（delegation mode）**
  - OCR CLI 负责：文件选择与过滤、规则匹配与分组、排除项判定
  - 宿主模型负责：逐文件 diff 分析、上下文核对、问题定位、分级与结论输出
  - 未使用 OCR 原生审查 Agent、独立 LLM 供应商配置，也不运行其定位/反思模块
- **报告性质**：本次仅做静态审查与主审复核，**未修改任何业务代码、未提交任何变更**

---

## 1. 执行摘要

### 1.1 审查规模

| 指标 | 数值 |
|---|---:|
| 工作区总变更文件数 | 69 |
| 可审查文件数（reviewable） | 58 |
| 已审查文件数（reviewed） | 58 |
| 跳过文件数（skipped） | 0 |
| 覆盖率（coverage_rate） | **100%** |
| 可审查变更规模 | +3607 / -420 行 |
| 被规则排除文件数 | 11（+842 / -574 行，测试与 Markdown 文档） |
| 发现总数 | 26 |
| Critical | 0 |
| High | 1 |
| Medium | 10 |
| Low | 15 |

### 1.2 发现分布

| 模块 | 审查文件 | High | Medium | Low | 合计 |
|---|---:|---:|---:|---:|---:|
| Python AI/RAG 引擎（`deepagents_lab`） | 13 | 0 | 2 | 4 | 6 |
| Spring Boot 网关（`paper_reader-backed`） | 19 | 1 | 4 | 4 | 9 |
| React 前端（`paper_reader-front`，含 `index.css`） | 25 | 0 | 4 | 7 | 11 |
| 通用（`.gitignore`） | 1 | 0 | 0 | 0 | 0 |
| **合计** | **58** | **1** | **10** | **15** | **26** |

> 说明：前端 Medium 4 = 批次 A 3 项 + 批次 B 1 项；Low 7 = 批次 A 1 项 + 批次 B 6 项。

### 1.3 最高优先级问题

本次审查只有 1 项 High 级问题，但影响直接涉及用户模型配置与上下文判断：

- **H-01（gateway）**：`/ai-config/test` 连通性测试成功后，会把**当前输入框里尚未保存的测试参数**探测出的上下文窗口，直接写回**已保存**的 `user_ai_config` 记录（`UserAiConfigService.java:377-395`）。用户在弹窗里试一下新模型再取消，旧配置的 `context_window_tokens` 已被改成新模型的值，导致后端压缩水位线与前端仪表盘长期按错误窗口计算。

其次是 10 项 Medium 级问题，集中在：
- 上下文窗口解析与压缩阈值（Python 8k/16k 模型阈值越界、恢复接口恒回落 128k 默认、`/models` 探测 URL 未归一化、事务内做外部 HTTP 探测）；
- 翻译用量记账（`page_done` 无幂等、Reactor 事件循环线程内同步写 JDBC）；
- 前端交互与异步竞态（AI 设置静默丢弃非法窗口值、译文宽度锁未释放、框选异步裁剪无过期请求校验、窄面板页脚溢出）。

### 1.4 建议修复顺序

1. **立即修复（正确性/数据正确性）**：H-01、M-01、M-03、M-04、M-05、M-07、M-08、M-09。
2. **尽快修复（性能/可靠性）**：M-06、M-10、M-02。
3. **随迭代处理（低危可维护性与体验）**：15 项 Low，其中 L-07（事件循环阻塞）、L-08（新增核心逻辑缺测）建议与相关 Medium 同批处理。

---

## 2. 审查方法与过程

### 2.1 工作流

严格按 `open-code-review-delegate` Skill 的 Workflow 执行：

1. **Preview**：`ocr delegate preview --format json`
   - 产出 mode=`workspace`、69 个变更文件、58 个可审查文件、11 个排除文件，以及每个文件的 added/modified 状态和增删行数。
2. **Rule**：`ocr delegate rule --format json <58 paths>`
   - OCR 按文件类型返回 4 个规则分组：
     - 默认组（`.gitignore`、`index.css`）：正确性 / 安全 / 性能 / 可维护性 / 测试覆盖；
     - Python 组（`**/*.{py,pyi,ipynb}`，13 个文件）：边界条件、异常与资源管理、并发异步、安全敏感代码、死代码等；
     - Java 组（`**/*.java`，19 个文件）：逻辑与 NPE、循环内数据库查询 / N+1、线程安全、死代码、拼写等；
     - JS/TS 组（`**/*.{ts,js,tsx,jsx,...}`，24 个文件 + `index.css` 属默认组）：React Hooks、异步规范、XSS/注入、硬编码、类型安全与死代码等。
3. **取 diff**：
   - 已跟踪文件：`git --no-pager diff --no-ext-diff --no-textconv --no-color HEAD -- "<path>"`
   - 未跟踪新文件（`added`）：直接读取工作区完整文件
   - 需要时读取完整文件、调用方、前后端契约以确认是否构成真实缺陷
4. **分批并行审查**：按技术栈拆为 4 个只读批次（Python 13 / Java 19 / 前端 A 12 / 前端 B 14），随后由主审对 High、Medium 及关键 Low 源码逐一复读验证（`UserAiConfigService`、`TranslationProxyService`、`ChatProxyService`、`model_limits.py`、`qa.py`、`graph.py`、`AiSettingsModal.tsx`、`WorkbenchCenterPane.tsx`、`PdfPageView.tsx`、`usePdfScale.ts`、`imageUpload.ts`、`usePaperConversation.ts` 等）。
5. **汇总与分级**：统一映射为 `path / start_line / end_line / category / severity / content` 字段，按严重级输出；行为变更单独成节，不计入缺陷。

### 2.2 范围与限制

- 行号均为**新文件（工作区当前版本）**中的行号，非旧版本行号。
- 本次是**只读静态审查**，未运行完整单元测试、构建或端到端浏览器验证；所有“触发场景”来自源码路径分析，未做运行时复现。
- 被 OCR 规则排除的测试与文档文件不在本次结论范围内（见第 5 节），因此**新增测试是否覆盖上述缺陷不改变本次发现**，反而 L-08 已指出多处新增逻辑缺少对应单测。
- 审查基准是审查时刻的工作区快照；后续继续编辑同一批文件可能需要重新审查。

---

## 3. 发现详述

### 3.0 总览表

| ID | 严重级 | 类别 | 位置 | 标题 |
|---|---|---|---|---|
| H-01 | High | bug | `paper_reader-backed/.../UserAiConfigService.java:377-395` | 测试连接把未保存测试参数的窗口写回已保存配置 |
| M-01 | Medium | bug | `deepagents_lab/.../agent/model_limits.py:166-174` | 压缩软水位下限超过 8k/16k 模型窗口 |
| M-02 | Medium | bug | `deepagents_lab/.../web/routers/qa.py:284-294, 358-368` | 恢复标签/会话的 `context_status` 恒为默认 128k |
| M-03 | Medium | bug | `.../service/UserAiConfigService.java:561-577` | `/models` 探测 URL 未剥离 `/chat/completions` |
| M-04 | Medium | performance | `.../service/UserAiConfigService.java:245-251` | `@Transactional` 内同步执行外部 HTTP/DNS 探测 |
| M-05 | Medium | bug | `.../service/TranslationProxyService.java:321-356` | 翻译 `page_done` 记账无幂等去重 |
| M-06 | Medium | performance | `.../service/TranslationProxyService.java:303-305` | Reactor 事件循环线程同步执行阻塞 JDBC |
| M-07 | Medium | bug | `paper_reader-front/src/components/AiSettingsModal.tsx:322-330` | 非空非法上下文窗口值被静默丢弃 |
| M-08 | Medium | bug | `.../workbench/WorkbenchCenterPane.tsx:384-398` | 译文宽度锁 cleanup 未清理内联宽度，且路径提前 return 永久锁死 |
| M-09 | Medium | bug | `.../pdf-workspace/PdfPageView.tsx:421-441` | 框选异步裁剪无过期请求/论文校验 |
| M-10 | Medium | bug | `paper_reader-front/src/components/RightChatPanel.tsx:1474-1562` | 页脚 `ContextMeterPill` 在窄面板横向溢出 |
| L-01 | Low | bug | `deepagents_lab/.../agent/model_limits.py:235-244` | `detected_context_window` 永久覆盖显式窗口配置 |
| L-02 | Low | bug | `deepagents_lab/.../agent/llm_runtime.py:251-258` | `output_tok_per_s` 含思考 token 但不含思考耗时 |
| L-03 | Low | bug | `deepagents_lab/.../agent/graph.py:223-237` | 选区补齐视觉对象早于检索兜底，可能跳过文本检索 |
| L-04 | Low | maintainability | `deepagents_lab/.../agent/graph.py:199-203` | `elif has_region_crops ...` 永不可达死分支 |
| L-05 | Low | bug | `.../service/UserAiConfigService.java:232-254` | 仅轮换 Key 时可能覆盖用户手动设置的窗口 |
| L-06 | Low | bug | `.../service/TranslationProxyService.java:343-344` | 记账硬编码 `durationMs=0`、`llmCalls=1` 扭曲汇总 |
| L-07 | Low | performance | `.../service/ChatProxyService.java:196-198` | 失败用量落账在事件循环线程阻塞 JDBC |
| L-08 | Low | test | `paper_reader-backed/src/test/.../UserAiConfigServiceTest.java` 等 | 新增核心逻辑缺少单测 |
| L-09 | Low | maintainability | `.../hooks/usePaperConversation.ts:190-194` | 选区回调中无可达效果的死分支 |
| L-10 | Low | performance | `.../pdf-workspace/PdfPageView.tsx:420-441` | 裁剪在 busy/密钥门禁之前无条件执行 |
| L-11 | Low | performance | `.../pdf-workspace/usePdfScale.ts:434-443` | 缩放防抖 effect 未感知布局过渡开始 |
| L-12 | Low | bug | `.../pdf-workspace/usePdfScale.ts:291-320` | `layoutTransitionUntilRef` 在 reduced-motion 分支前设置 |
| L-13 | Low | performance | `paper_reader-front/src/utils/imageUpload.ts:27-33, 99` | 固定 JPEG 时仍重复执行 `toDataURL` 编码 |
| L-14 | Low | maintainability | `.../pdf-workspace/types.ts:59-60, 137-138` | `PdfWorkspaceProps` 上死字段且语义重叠 |
| L-15 | Low | other | `.../library/LibrarySidebar.tsx:479-488` | 桌面收起侧栏内按钮仍可键盘聚焦 / ARIA 冲突 |

---

### 3.1 High

#### H-01 `testConfig` 用未保存测试参数探测，并把结果写回已保存配置

- **文件**：`paper_reader-backed/src/main/java/com/workbench/service/UserAiConfigService.java:377-395`
- **类别 / 严重级**：bug / **High**
- **对应规则**：逻辑错误检测、外部输入与一致性边界
- **证据**：

```java
// testConfig 中：
String rawBaseUrl = request != null && StringUtils.hasText(request.getBaseUrl())
        ? request.getBaseUrl() : (existing != null ? existing.getBaseUrl() : null);
String modelName = request != null && StringUtils.hasText(request.getModelName())
        ? request.getModelName().trim() : (existing != null ? existing.getModelName() : null);
String apiKey = request != null && StringUtils.hasText(request.getApiKey())
        ? request.getApiKey().trim() : ...;

// 连通性测试成功后（377-395 行）：
ModelContextWindowResolver.ResolvedWindow detected =
        (existing != null && "user".equals(existing.getContextWindowSource())
                && ModelContextWindowResolver.normalize(existing.getContextWindowTokens()) != null)
                ? new ModelContextWindowResolver.ResolvedWindow(
                        existing.getContextWindowTokens(), "user")
                : resolveContextWindowAuto(normalizedBaseUrl, modelName, apiKey);
if (existing != null) {
    userAiConfigMapper.update(null,
            Wrappers.<UserAiConfig>lambdaUpdate()
                    .eq(UserAiConfig::getId, existing.getId())
                    .set(UserAiConfig::getLastVerifiedAt, now)
                    .set(UserAiConfig::getContextWindowTokens, detected.getTokens())
                    .set(UserAiConfig::getContextWindowSource, detected.getSource())
                    .set(UserAiConfig::getUpdatedAt, now));
}
```

- **触发条件与复现路径**：
  1. 用户已保存配置 A：`baseUrl` 指向 OpenAI 兼容网关，`model_name = gpt-4o`，窗口 = 128000。
  2. 用户在 `AiSettingsModal` 中把模型名改成 `gpt-4.1`（或改 Base URL/API Key），点击“测试连接”但**不点击保存**，随后关闭/取消弹窗。
  3. 前端 `handleTest` 会把输入框里尚未保存的 `base_url/model_name/api_key` 直接发给 `POST /api/v1/ai-config/test`（见 `AiSettingsModal.handleTest`）。
  4. 后端测试成功后执行 386-394 行，把 `gpt-4.1` 探测出的约 `1047576` 写入已保存记录；但 `model_name` 仍为 `gpt-4o`。
  5. 下一次真正提问时，`PythonAiClient` 通过 `X-User-LLM-Context-Window: 1047576` 把错误窗口传给 Python；压缩阈值按 1M × 85% 计算，而实际 `gpt-4o` 只有 128k。直到上游报 `context_length_exceeded` 才走异常自愈压缩，其间前端圆环仪表盘与压缩水位均失真。
- **附带缺陷**：379-382 行当旧记录来源已经是 `"user"` 时，即便测试的是新模型也**不重新探测**，而是沿用旧的手动窗口再写回，造成状态与测试结果不一致。
- **影响**：
  - 上下文窗口与 `compact_threshold_tokens` 显示/计算长期错误；
  - 压缩时机过晚可能引发上游 `context_length_exceeded` 失败并额外消耗一次自愈重试调用；
  - 用户“测试连接”这一只读语义的按钮实际产生了持久化副作用，违反最小惊讶原则。
- **修复建议**：
  1. **测试接口纯只读**：`testConfig` 只返回探测结果 `TestAiConfigResp.contextWindowTokens/source`，不执行 `userAiConfigMapper.update`；是否修改 `last_verified_at` 也建议移到保存成功时或在测试成功后由显式保存触发。
  2. **保存才是唯一写入口**：`PUT /api/v1/ai-config`（`updateConfig`）按已提交参数持久化 `context_window_tokens/source`。前端测试结果只做本地展示，不刷新数据库值。
  3. 同时修正 `"user"` 来源判断：若测试参数与已保存参数不同，应重新探测并只在保存时决定是否覆盖；若想保留用户手动覆盖，需要比较“请求参数是否等于已保存参数”。
  4. 回归测试覆盖：测试接口不改变数据库；不同模型参数的测试不污染已保存配置。

---

### 3.2 Medium

#### M-01 `compute_compact_threshold` 返回大于窗口的阈值

- **文件**：`deepagents_lab/src/deepagents_lab/agent/model_limits.py:166-174`
- **类别 / 严重级**：bug / Medium
- **证据**：

```python
MIN_COMPACT_THRESHOLD_TOKENS = 16_384
COMPACT_WATERMARK_RATIO = 0.85
MIN_REASONABLE_CONTEXT_WINDOW = 8_192

def compute_compact_threshold(context_window_tokens: int, *, ratio: float = COMPACT_WATERMARK_RATIO) -> int:
    window = normalize_context_window(context_window_tokens) or DEFAULT_CONTEXT_WINDOW_TOKENS
    raw = int(round(window * ratio))
    return max(MIN_COMPACT_THRESHOLD_TOKENS, min(window, raw))
```

- **数值推演**：
  | 窗口 `window` | `raw = round(0.85 × window)` | 当前返回值 | 期望（不超过窗口） |
  |---:|---:|---:|---:|
  | 8,192（`moonshot-v1-8k`） | 6,963 | **16,384（200% 窗口）** | ≤ 8,192 的 85% 水位 |
  | 16,384（`gpt-3.5-turbo`） | 13,927 | **16,384（100% 窗口）** | ≈ 13,927 |
  | 32,768 | 27,853 | 27,853（85%） | 27,853 |
  | 131,072 | 111,411 | 111,411（85%） | 111,411 |
- **影响**：
  - `_should_compact_epoch` 判断 `last_prompt_tokens >= max_prompt_tokens`，对 8k 模型阈值 16,384 永远不可能在正常请求内达到（除非已经溢出）；16k 模型等于 100% 窗口，几乎同样失效。
  - 按 Token 的自动压缩退化为只能依赖 `context_length_exceeded` 异常自愈。
  - `build_context_status` 返回的 `compact_threshold_tokens` 大于 `context_window_tokens`，前端圆环/水位显示不合理。
- **修复建议**：下限不得突破窗口，例如：

```python
return min(window, max(MIN_COMPACT_THRESHOLD_TOKENS, raw))
# 或者对极小窗口使用 min(MIN_COMPACT_THRESHOLD_TOKENS, int(round(window * ratio))) 作为下限
```

  并补充覆盖 8192、16384、32768、131072、2000000 的往返测试，断言 `threshold <= window`。

---

#### M-02 恢复标签/会话接口返回的 `context_status` 恒为默认 128k，遮蔽前端正确配置

- **文件**：`deepagents_lab/src/deepagents_lab/web/routers/qa.py:284-294`（`open_annotation`）、`qa.py:358-368`（`open_thread`）
- **类别 / 严重级**：bug / Medium
- **证据链**：
  1. `qa.py` 恢复接口读取 `extract_user_llm_context_window(request)` 与 `X-User-LLM-Model` 请求头：
     ```python
     eff_window, eff_source = resolve_effective_context_window(
         explicit_tokens=req_window,
         explicit_source=req_source,
         model_name=(request.headers.get("X-User-LLM-Model") or "").strip() or None,
     )
     opened["context_status"] = build_context_status(store_inst.get_thread_epoch(...), ...)
     ```
  2. 网关侧 `paper_reader-backed/.../client/PythonAiClient.java`：
     - `openAnnotation(String annotationId)`（约 158 行）与 `openThread(String threadId)`（约 185 行）**没有**类似 `streamAsk`/`compactThread` 的 `.headers(headers -> applyByokHeaders(headers, llmConfig, false))`；
     - `AnnotationService.openAnnotation/openThread` 只调用 `pythonAiClient.openAnnotation(annotationId)` / `openThread(threadId)`，不加载 `UserAiConfigService`、不传解密后的 LLM 配置。
  3. 结果是三个上下文窗口头恒缺失，`resolve_effective_context_window(None, None, None)` 恒返回 `(131072, "default")`。
  4. 前端 `usePaperConversation` 在打开标签/会话时执行 `setContextStatus(data.context_status)`，而此前（旧接口不返回 `context_status` 时）前端依赖 `aiConfig.context_window_tokens` 兜底；新接口返回非空 `context_status` 后覆盖了正确值。
- **影响**：配置 200k/1M 模型窗口的用户在刷新/重新打开标签或会话后，仪表盘回退为“128k 默认”，压缩水位提示与实际不符；与 H-01 叠加会让窗口状态更难排查。
- **修复建议**（二选一，推荐前者）：
  1. 网关在 `openAnnotation`/`openThread` 中解析当前用户配置并通过 `applyByokHeaders` 透传 `X-User-LLM-Context-Window/Source/Model`（或在 `AnnotationService` 注入 `UserAiConfigService` 后传入 `DecryptedLlmConfig`）。
  2. Python 侧在无显式头时不返回会遮蔽前端配置的伪默认 `context_status`（例如返回 `None` 或仅返回 epoch 统计，由前端结合 `aiConfig` 合成窗口字段）。
- **验证点**：用户配置 1M 窗口后，重开标签接口响应中的 `context_window_tokens` 应为 1047576 且 `source` 应为 `api/registry/user` 之一，而非 131072/default。

---

#### M-03 `resolveContextWindowAuto` 拼接 `/models` 前未剥离 `/chat/completions`

- **文件**：`paper_reader-backed/src/main/java/com/workbench/service/UserAiConfigService.java:561-577`（对照 `listModels` 480-484 行、`testConfig` 344-347 行）
- **类别 / 严重级**：bug / Medium
- **证据**：
  - `listModels`（480-484 行）已有正常化：
    ```java
    String normalizedBaseUrl = validateAndNormalizeBaseUrl(rawBaseUrl);
    if (normalizedBaseUrl.endsWith("/chat/completions")) {
        normalizedBaseUrl = normalizedBaseUrl.substring(0, normalizedBaseUrl.length() - "/chat/completions".length());
    }
    String modelsUrl = normalizedBaseUrl + "/models";
    ```
  - `testConfig`（345-347 行）也兼容以 `/chat/completions` 结尾的 Base URL。
  - 但新增的 `resolveContextWindowAuto`（567-568 行）直接：
    ```java
    String normalizedBaseUrl = validateAndNormalizeBaseUrl(baseUrl);
    ProbeOutcome outcome = probeWebClient.get()
            .uri(normalizedBaseUrl + "/models")
    ```
- **触发场景**：用户习惯把兼容端点 Base URL 配成 `https://host/v1/chat/completions`（`testConfig` 明确允许）。保存或测试时的窗口探测请求会打到 `https://host/v1/chat/completions/models`，上游返回 404/405；异常在 586-588 行仅被 `log.debug` 吞掉，随后回落到内置目录或 128k 默认值。该 provider 的 `/models` 中真实自定义模型上下文元数据永远不会生效。
- **修复建议**：抽取共享的 `normalizeModelsEndpointBase(normalizedBaseUrl)`（或复用 `listModels` 的剥离逻辑），让 `listModels` 与 `resolveContextWindowAuto` 使用同一 URL 规则；为 `/chat/completions` 结尾输入补单测。

---

#### M-04 `@Transactional` 事务内同步执行外部 HTTP 探测

- **文件**：`paper_reader-backed/src/main/java/com/workbench/service/UserAiConfigService.java:245-251`（方法 `@Transactional(rollbackFor = Exception.class)` 在第 170 行）
- **类别 / 严重级**：performance / Medium
- **证据**：
  - `updateConfig` 事务内第 245-251 行调用 `resolveContextWindowAuto(...)`；
  - `resolveContextWindowAuto` 内部会：
    - `validateAndNormalizeBaseUrl(baseUrl)`（含 `InetAddress.getAllByName` DNS 解析等）、
    - `probeWebClient.get().uri(.../models)...block(Duration.ofSeconds(5))`（最长 5 秒外部网络 IO）。
  - 而整个 `updateConfig` 有 `@Transactional`，因此事务开启到提交期间数据库连接被占用，最多额外叠加 DNS + HTTP 超时。
- **触发场景**：每次首次保存、切换模型/Base URL、轮换 API Key 保存时都会触发一次探测；上游 `/models` 慢、不可达、或被网络策略丢包时，每个保存请求拖住一条 Hikari 连接约 5 秒以上。多个用户并发保存时连接池可能迅速耗尽，导致其它正常接口排队/超时。
- **修复建议**：
  1. 把外部探测移出数据库事务边界：先校验并探测得到 `ResolvedWindow`，再进入短事务完成数据库写入；可通过 `TransactionTemplate` 或将探测逻辑放到调用方（Controller 层）在调用 `updateConfig` 之前完成。
  2. 或保持 `updateConfig` 同步写入后就提交，提交后再异步刷新窗口（需明确最终一致性语义与失败降级）。
  3. 探测连接复用、合理超时、失败缓存/退避，避免每次保存都打外部接口。

---

#### M-05 翻译 `page_done` 记账无幂等去重，可能重复计费与错误归属

- **文件**：`paper_reader-backed/src/main/java/com/workbench/service/TranslationProxyService.java:321-356`（另见 `buildShortRunId` 约 397-401 行）
- **类别 / 严重级**：bug / Medium
- **证据**：
  ```java
  if ("page_done".equals(eventType)) {
      recordPageDoneUsage(userId, paperId, lang, processed);
  }
  ```
  `recordPageDoneUsage` 对每条 `page_done` 都构造 `new AiUsageLedger()`：
  - `runId = buildShortRunId("tr", paperId + ":p" + pdfPage)`（内部追加随机 UUID）；
  - 直接 `aiUsageLedgerMapper.insert(ledger)`，没有任何唯一键查询/幂等去重。
- **Python 侧背景**（子任务核对 `translation.py` `TranslationCoordinator.run_pages_events`）：同一 `(paper_id, lang, page)` 已在 `_in_flight` 中时（例如全篇后台翻译进行中用户再次触发该页按需翻译、同一论文被多标签页/多小组成员同时订阅），同一个 future 的 `page_usage` 会向每个订阅流重复 yield 同一份 `page_done`；每条 SSE 流在 Java 侧都会各自插入一条 `paper_translate` 账单。
- **影响**：
  - 同一批翻译 Token 被重复计入 `total_tokens`、`by_route`；
  - 计费归属错误：第二个订阅用户会被记录为自己消费了实际由第一个用户 API Key 发起的调用；
  - 全篇翻译与按需翻译并行时账单数虚高。
- **修复建议**：
  1. 由上游 Python 为每个页翻译事件生成稳定的 `usage_event_id`（或至少 `paper_id+lang+page+generation/run_id+首次开始时间`）并在 `page_done` 中透传；Java 以该 key 建数据库唯一索引，`INSERT IGNORE`/`ON DUPLICATE KEY` 或先查后插在事务内完成。
  2. 或者只允许“发起者/持有者”流记账：即在协调器层明确事件归属，不向每个订阅流重复发出可计费事件。
  3. 记账字段改用真实上游 usage（样本页、多页合并等详见 L-06）。

---

#### M-06 Reactor 事件循环线程中同步执行阻塞 JDBC（翻译代理）

- **文件**：`paper_reader-backed/src/main/java/com/workbench/service/TranslationProxyService.java:303-305`（及 `onUpstreamSseEvent` 约 284-312 行、`upstreamFlux.subscribe` 约 258-262 行）
- **类别 / 严重级**：performance / Medium
- **证据**：
  - `forwardTranslationSse` 中对 `upstreamFlux.subscribe(sse -> onUpstreamSseEvent(userId, paperId, lang, sse, emitter, completed, subscriptionRef), ...)` 订阅；
  - `pythonWebClient` 使用 `ReactorClientHttpConnector`（`WebClientConfig.java` 约 21、31 行，Reactor Netty），`subscribe` 回调运行在 Reactor Netty 事件循环线程；
  - `onUpstreamSseEvent` 在 `"page_done".equals(eventType)` 时同步调用 `recordPageDoneUsage` → `objectMapper.readTree` + MyBatis `select/insert`（`aiUsageLedgerMapper.insert`）。
- **触发场景**：全篇翻译每个 `page_done` 都触发一次同步 JDBC；数据库慢查询、连接池等待（与 M-04 连接池压力叠加）时，阻塞发生在共享 Reactor Netty IO 线程上，会拖慢同一事件循环上的其它 SSE 连接（不只是当前翻译流）。
- **修复建议**：
  1. 将记账逻辑放到 `Schedulers.boundedElastic()` 或独立有界业务线程池：`Mono.fromRunnable(...).subscribeOn(Schedulers.boundedElastic()).subscribe()`，并通过队列/批量写入降低数据库往返。
  2. 或者将记账事件发布到进程内有界队列/消息队列由消费者批量落库，确保背压与有界内存。
  3. 同样问题也存在于 `ChatProxyService.processSsePayload`（见 L-07），可统一提供 `UsageLedgerRecorder` 异步门面。

---

#### M-07 AI 设置弹窗对非法/越界上下文窗口值静默丢弃

- **文件**：`paper_reader-front/src/components/AiSettingsModal.tsx:322-330`
- **类别 / 严重级**：bug / Medium
- **证据**：
  ```ts
  const trimmedCtx = contextWindowInput.trim();
  if (trimmedCtx) {
    const parsedCtx = Number(trimmedCtx);
    if (Number.isFinite(parsedCtx) && parsedCtx >= 8192 && parsedCtx <= 2000000) {
      payload.context_window_tokens = Math.round(parsedCtx);
    }
  } else if (config?.context_window_source === 'user') {
    payload.clear_context_window = true;
  }
  ```
- **触发场景**：用户输入 `4096`、`4000000`、`1e` 等非空非法值时，条件不成立，`buildPayload` 不写入 `context_window_tokens` 也不写入 `clear_context_window`，`handleSave()` 照常发送请求并提示保存成功。后端 `UserAiConfigService` 本来会对越界值抛出 `BizException.badRequest("上下文窗口上限需在 8192 ~ 2000000 tokens 之间")`，但请求根本不含该字段，因此旧值（甚至旧的 `context_window_source === 'user'` 手动值）保持不变。
- **影响**：用户以为改好了上限，实际仍是旧窗口；仪表盘、压缩阈值和后端配置不一致，且没有任何错误提示。
- **修复建议**：
  1. 在 `buildPayload`/提交前校验：`trimmedCtx` 非空但 `!Number.isFinite(parsedCtx) || parsedCtx < 8192 || parsedCtx > 2000000` 时直接 `setError(...)` 并中止保存（与后端一致的范围提示、同时说明整数/可空语义）。
  2. 若输入非法时想恢复自动探测，必须显式走 `clear_context_window` 或提示用户清空输入，不要静默忽略。
  3. 补充前端表单校验测试（越界、非数字、负值、小数取整、清空）。

---

#### M-08 译文宽度锁 cleanup 未清除内联宽高，且部分路径提前 return 导致永久锁死

- **文件**：`paper_reader-front/src/pages/workbench/WorkbenchCenterPane.tsx:319-324`、`384-398`
- **类别 / 严重级**：bug / Medium
- **证据**：
  - 设置宽度锁时写入内联样式：
    ```ts
    if (lockW > 0) {
      innerEl.style.width = `${Math.round(lockW)}px`;
      innerEl.style.minWidth = `${Math.round(lockW)}px`;
    }
    ```
  - effect cleanup（约 384-398 行）只做了：
    ```ts
    return () => {
      settled = true;
      slotEl?.removeEventListener('transitionend', onTransitionEnd);
      if (transLockTimerRef.current !== null) { window.clearTimeout(...); }
      if (transUnlockRafRef.current !== null) { window.cancelAnimationFrame(...); }
      if (centerEl) {
        delete centerEl.dataset.layoutAnimating;
      }
    };
    ```
    **没有**清 `innerEl.style.width` / `innerEl.style.minWidth`。
  - 同时在 effect 开头：
    ```ts
    if (prevKey === undefined || layoutTransitionKey === undefined || prevKey === layoutTransitionKey) {
      if (expectedTransWidth && expectedTransWidth > 0 && translationViewMode !== 'off') {
        lastTransWidthRef.current = expectedTransWidth;
      }
      return;
    }
    ```
- **触发场景**：布局动画（侧栏折叠或视图切换，约 260ms/290ms 兜底）尚未结束时，用户拖动中英分栏分隔条（`startResizeSplit` 只改 `splitLeftPct`，不设置 `isResizingLayout`）或窗口尺寸变化导致 `expectedTransWidth` 变化但 `layoutTransitionKey` 未变。依赖数组 `[layoutTransitionKey, translationViewMode, expectedTransWidth, isResizingLayout, centerSplitAreaRef]` 变化触发：旧 cleanup 先执行，清掉了 `transLockTimerRef/transUnlockRafRef` 和 `data-layout-animating`，但没有恢复宽度；新 effect 因 `prevKey === layoutTransitionKey` 直接 `return`，不再安排释放。`innerEl.style.width/minWidth` 永久停留在旧像素宽度。
- **影响**：译文区域被锁定在旧的像素宽度，随后布局继续变化，出现错位/溢出/裁切，直到下一次布局切换触发完整动画路径。
- **修复建议**：
  1. cleanup 中无条件恢复 `innerEl.style.width = ''` 与 `innerEl.style.minWidth = ''`（或在 `clearLockNow()` 中统一处理并调用它）。
  2. 在 `prevKey === layoutTransitionKey` 且在过渡窗口内 `expectedTransWidth` 变化的路径上，也应调用 `clearLockNow()` 或重新计算宽度锁，而不是直接 return。
  3. 可把锁的生命周期改由一个小的 `useLayoutEffect`/工具函数统一管理：每次开始设置前先释放旧锁，effect cleanup 与 unmount 都释放。

---

#### M-09 框选异步裁剪无过期请求/论文切换校验，存在竞态与跨论文污染

- **文件**：`paper_reader-front/src/components/pdf-workspace/PdfPageView.tsx:421-441`
- **类别 / 严重级**：bug / Medium
- **证据**：
  ```tsx
  const onUp = (upEv: MouseEvent) => {
    ...
    if (x1 - x0 < 5 || y1 - y0 < 5) return;
    const bbox: [number, number, number, number] = [x0, y0, x1, y1];
    void (async () => {
      try {
        const { crop } = await cropPdfRegionWithGates(
          pdfDoc, pageNum, bbox, visualBBoxes, textBBoxes
        );
        onRegionSelected({
          pdf_page: pageNum,
          bbox,
          crop_focus: crop ?? undefined,
        });
      } catch {
        onRegionSelected({ pdf_page: pageNum, bbox });
      }
    })();
  };
  ```
  回调是异步的（`cropPdfRegionWithGates` 需要 pdf.js 渲染页面 + 裁剪 + Canvas `toDataURL`），但没有请求序号、取消标记、组件挂载状态或当前论文 ID 校验。
- **触发场景**：
  1. **同一页连续快速框选两次**：较大选区渲染 + PNG 编码更慢，后完成但更早发起的旧请求会用旧 `bbox/crop_focus` 覆盖较新的 `pendingRegion`。
  2. **框选后立即切换论文**：`App.tsx` 复用同一 `WorkbenchPage` 实例，`usePaperLifecycle` 对切换论文会调用 `resetPaperNotes` 等重置；但旧闭包捕获的 `onRegionSelected` 作用域 / setter 仍然有效，旧论文的 async crop 完成后仍会写入新论文的 `pendingRegion`（旧页 `pdf_page`/`bbox`/裁图），甚至触发 `requireLlmKey` 与聚焦输入框；用户随后提问会把错误论文的局部裁图发给模型。
- **修复建议**：
  1. 引入递增的 `regionRequestSeqRef`（或 `AbortController`），在 `onUp` 发起裁剪前自增并捕获 `seq`；异步返回后只有 `seq === seqRef.current` 且组件仍挂载才调用 `onRegionSelected`。
  2. 绑定当前论文标识（如 `paperId` ref）并在返回时校验未变化；在论文切换/组件卸载时递增序号使旧任务失效。
  3. 同页新框选开始时可取消前一个渲染任务或直接丢弃旧结果；`cropPdfRegionWithGates` 若可取消，传入 `AbortSignal` 释放 pdf.js 渲染任务。
  4. 更彻底的做法是将裁剪结果写入受控状态时附带 `paperId + pageNum + bbox` 校验，在提交处做一致性检查。

---

#### M-10 对话输入区页脚在窄面板/双侧栏场景横向溢出

- **文件**：`paper_reader-front/src/components/RightChatPanel.tsx:1474-1562`（新插入 `ContextMeterPill` 约 1525-1534 行；外层输入框容器 `overflow-hidden` 约 1298 行；右栏最小宽度由 `startResizeRight` 控制）
- **类别 / 严重级**：bug / Medium
- **证据**：
  - 页脚容器为 `px-2.5 pb-2 pt-1 flex items-center justify-between gap-2`，没有 `flex-wrap`；右侧列 `shrink-0`，同时容纳 `ContextMeterPill` 与发送/停止按钮；左侧列包含图片按钮、字号 `A- / 100% / A+` 等 `shrink-0` 控件，最小宽度约 130px。
  - 曾出现过回答且 `output_tok_per_s > 0` 时，右列会显示 `xxx tok/s · ...`，约 220-230px。
  - 右侧面板允许拖拽到最小 340px：外层 `p-3`（24px）和页脚 `px-2.5`（20px）扣掉后可用宽度约 296px，而内容所需宽度约 350-366px，必然溢出；外层容器带 `overflow-hidden`，发送/停止按钮会被裁切或挤出可见区域。
  - 1040-1100px 视口下双侧栏同时展开，`computeEffectiveSidebarWidths` 压缩右栏宽度时也会触发。
- **修复建议**：
  1. 页脚允许换行（`flex-wrap`）或在窄容器下隐藏/折叠次要指标（如 `tok/s`、字号控件移入更多菜单），保证发送/停止按钮始终可见。
  2. `ContextMeterPill` 加 `min-w-0` + 数字/文本 `truncate`，父级右列 `shrink` 允许按空间缩减；或使用容器查询（`@container`）根据右栏宽度切换紧凑版本。
  3. 增加窄宽度（340px、双侧栏 1040px 视口）的组件/视觉回归测试。

---

### 3.3 Low

> Low 项按“确有价值、可落地”的标准保留；纯风格偏好已过滤。

#### L-01 `detected_context_window` 永久覆盖显式窗口配置

- **位置**：`deepagents_lab/src/deepagents_lab/agent/model_limits.py:235-244`（并见 `graph.py:708-711`、`runner.py:470-471` 保留该值）
- **类别**：bug / Low
- **说明**：`build_context_status` 无条件优先使用 `epoch_state["detected_context_window"]` 并强制 `source="error"`；`graph.py` 也用该值覆盖本轮显式传入的 `context_window_tokens/context_window_source`，`runner.py` 手动压缩时还刻意保留它。该检测值没有记录检测时的模型/显式窗口，用户后续在 AI 配置中切换到更大窗口模型后，同一线程仍永久沿用旧探测值（如历史 32k 溢出后换到 200k 模型仍按 32k 的 85% 压缩，仪表盘显示旧 error 来源）。
- **建议**：记录 `detected_context_window` 对应的模型名/显式窗口指纹，在模型或配置变化时失效；或允许显式 `user/api/registry` 来源覆盖过期检测值。

#### L-02 `output_tok_per_s` 分子含思考 token，分母不含思考耗时

- **位置**：`deepagents_lab/src/deepagents_lab/agent/llm_runtime.py:251-258`（对照 `rag_answer.py:249-282`）
- **类别**：bug / Low
- **说明**：`output_tok_per_s` 的分子 `answer_completion_tokens` 来自 `usage.completion_tokens`（复杂模式 `thinking=True` 时包含推理/思考阶段 token），而 `answer_gen_ms` 由 `rag_answer.py` 从首个 `delta.content` 出现时开始计时；思考阶段被排除在分母外，分子却包含思考 token，导致复杂模式/推理模型 UI 显示的速度被显著高估。
- **建议**：按从流开始到结束的总耗时计算，或从 completion_tokens 中扣除 reasoning/thinking tokens，或统一只统计正文内容估算速率。

#### L-03 `plan_and_route_node` 选区补齐早于检索兜底，可能跳过文本检索

- **位置**：`deepagents_lab/src/deepagents_lab/agent/graph.py:223-237`
- **类别**：bug / Low
- **说明**：确定性补齐选图对象（222-235 行）位于默认检索兜底判断之前。规划器返回 `route="paper_qa"`、`sub_queries=[]`、`need_visual_ids=[]` 且无 parent/calculation 时，若 `origin_anchor` 命中图表对象，补齐逻辑先令 `need_visual_ids=[best_obj_id]` 非空，紧随其后的 `if not sub_queries and not need_visual_ids and not need_parent_ids and not calculations:` 不再生成 `sub_queries=[SubQuery(query=resolved_question)]`。结果 `execute_tools` 只执行 `inspect_visual`，完全跳过论文文本检索，模型只能看到选区对象而拿不到正文/题注上下文证据。
- **建议**：把 `sub_queries` 的兜底判断移到补齐块之前，或根据补齐前的 `need_visual_ids`/`sub_queries` 状态决定是否补默认查询，保证“选区定位”和“文本检索”正交不互相抑制。

#### L-04 `elif has_region_crops ...` 永不可达

- **位置**：`deepagents_lab/src/deepagents_lab/agent/graph.py:199-203`
- **类别**：maintainability / Low
- **说明**：第 199 行 `if not user_images and route == "visual_direct": route = "paper_qa"` 已覆盖第 201 行 `elif has_region_crops and not user_images and route == "visual_direct"` 的全部条件，后者永远不可达；真正处理“带 region_crops 的 visual_direct”是第 210 行 `elif has_region_crops and route == "visual_direct"`。残留死分支会误导后续维护。
- **建议**：删除 201-203 行死分支，保留 210 行的有图有选区路径。

#### L-05 仅轮换 Key 或直接调 API 时可能覆盖用户手动设置的窗口

- **位置**：`paper_reader-backed/src/main/java/com/workbench/service/UserAiConfigService.java:232-254`
- **类别**：bug / Low
- **说明**：`llmCredentialChanged` 在用户仅提交新 `apiKey`（193-198 行，Base URL/模型未变）或仅修改 Base URL 时都会被置为 true；第 241-243 行 `else if (Boolean.TRUE.equals(clear) || llmCredentialChanged || nextContextWindow == null)` 没有判断 `existing.getContextWindowSource()` 是否为 `user`。当请求未携带 `context_window_tokens`（例如直接调 `PUT /api/v1/ai-config` 只轮换 Key，或脚本/自动化更新）时，原本最高优先级的手动覆盖窗口会被自动探测/registry/default 静默覆盖，违反 `ModelContextWindowResolver` 声明的 `user -> api -> registry -> default` 优先级。前端弹窗在 `source=user` 时会回传字段，所以主要通过直连 API 触发。
- **建议**：仅在显式要求清除或模型/Base URL 变化时重算；仅 Key 轮换且 `source=user` 时保留现有窗口值（或至少仅在探测成功时更新并明确记录来源）。

#### L-06 记账硬编码 `durationMs=0`、`llmCalls=1` 扭曲用量汇总

- **位置**：`paper_reader-backed/src/main/java/com/workbench/service/TranslationProxyService.java:343-344`（`recordRetryBlockUsage` 的 382-383 行同理）
- **类别**：bug / Low
- **说明**：翻译页记账把 `durationMs` 写死 0、`llmCalls` 写死 1。`UsageService.getUserUsageSummary` 的 `selectUsageAggregateByUserId` 对用户全部账单求 `AVG(duration_ms)`，新增的每页一条（duration=0）会把总体 `avg_duration_ms` 拉低成无意义混合统计；Python 侧 `translate_single_page` 一页可能发生多次 LLM 调用（批量调用 + 逐块纯文本兜底），`llm_calls` 与 `avg_duration_ms` 失真。
- **建议**：上游 usage 返回真实的调用次数与耗时（或页级累计）；总览/按路由统计时把不同 route 的指标分开展示，避免混合平均。

#### L-07 失败用量落账在事件循环线程同步阻塞 JDBC

- **位置**：`paper_reader-backed/src/main/java/com/workbench/service/ChatProxyService.java:196-198`（`persistFailedUsage` 216-242 行）
- **类别**：performance / Low
- **说明**：新增 `error` SSE 事件携带 `usage` 时，`processSsePayload` 同步调用 `persistFailedUsage`（`selectOne` + `insert`），而 `processSsePayload` 运行在 `pythonAiClient.streamAsk(...).subscribe(...)`（Reactor Netty 事件循环回调，约 79-80、459 行）中。与原有 `persistDoneArtifacts` 同类，阻塞 JDBC 会占用共享 IO 线程；错误风暴时可能拖慢其它流式问答连接。
- **建议**：与 M-06 统一异步/批量落库方案，将用量记账从 SSE 解析热路径解耦到 `Schedulers.boundedElastic()`/独立线程池/队列。

#### L-08 新增核心逻辑缺少单测

- **位置**：`paper_reader-backed/src/test/java/com/workbench/service/UserAiConfigServiceTest.java`（修改 +24/-9）、`ChatProxyServiceSseTest.java`（新增 +168）等；`deepagents_lab` 与 `paper_reader-front` 测试同样缺少对应新增逻辑覆盖
- **类别**：test / Low
- **说明**：
  - `UserAiConfigServiceTest` 本次只覆盖 `testConfig` 的 registry/api 探测，未覆盖 `updateConfig` 窗口优先级（显式 `user` 覆盖、`clear_context_window`、换模型自动探测、轮换 Key 保留/重置）、`/chat/completions` Base URL 探测 URL 归一化、`testConfig` 不写回等边界；
  - `UsageService` 新增 `by_route`/`total_sent_images`、`TranslationProxyService` 新增 `page_done`/`retry_block` 记账、`AnnotationService.recordCompactUsage`、`ModelContextWindowResolver` 均无对应单测；
  - Python `model_limits` 阈值边界（M-01）、`qa` 恢复接口 context_status（M-02）无针对性测试。
- **建议**：按 H-01/M-01/M-02/M-03/M-05/M-07 的回归场景补测试，并把测试与代码放在同一 PR 中，防止本轮发现的问题回潮。

#### L-09 选区回调中无可达效果的死分支

- **位置**：`paper_reader-front/src/pages/workbench/hooks/usePaperConversation.ts:190-194`
- **类别**：maintainability / Low
- **说明**：`handleRegionSelected` 中：
  ```ts
  if (!activeThreadId && !activeAnnotationId) {
    setActiveAnnotationId(null);
    setActiveThreadId(null);
  }
  ```
  条件成立时两值本来就是 `null`，两个 setter 不会造成任何状态变化。该分支不可达且与上方注释“已有会话时仅挂载临时选区并保留上下文，不清空会话 ID”形成误导（看起来像本应在某条件下清理会话 ID，却永远无效果）。
- **建议**：直接删除该无效分支，保留纯 `setPendingRegion(region)` 即可。

#### L-10 框选裁剪在 `busy`/密钥门禁之前无条件执行

- **位置**：`paper_reader-front/src/components/pdf-workspace/PdfPageView.tsx:420-441`
- **类别**：performance / Low
- **说明**：`onRegionSelected` 中的 `handleRegionSelected` 会先检查 `busy`（当前正在生成回答时提示等待）与 `requireLlmKey`，但 `onUp` 里在调用它之前已无条件 `await cropPdfRegionWithGates(...)`，执行 pdf.js `page.render` + 最长 1200px 画布的 `toDataURL('image/png')`（同步较重）。当会话正流式生成或未配置 LLM Key 时，用户框选图表区域仍会在主线程做昂贵裁剪后才被拒绝，SSE 渲染期间额外抢占主线程导致卡顿。
- **建议**：在发起 crop 前先做可交互/密钥/`busy` 预检（通过 props 传入 `disabled`/`busy`/`hasLlmKey`，或在父组件传入 `canSelect`），条件不满足时直接忽略框选或只触发提示而不裁剪。

#### L-11 缩放防抖 effect 未感知布局过渡开始

- **位置**：`paper_reader-front/src/components/pdf-workspace/usePdfScale.ts:434-443`
- **类别**：performance / Low
- **说明**：防抖 effect 通过 `layoutTransitionUntilRef.current - Date.now()` 计算延迟，但依赖数组只有 `[scale, renderScale, isResizingLayout]`。布局过渡开始（`layoutTransitionKey` 变化并写入新的 `layoutTransitionUntilRef`）不会触发该 effect 重新清理并安排定时器。若用户先用 Ctrl+滚轮缩放（已排定 200ms 后 `setRenderScale`），随后 200ms 内切换侧栏或译文分栏，旧定时器仍会在过渡动画进行中触发 `setRenderScale` 重绘整页 Canvas，与注释“连续缩放与拖拽/布局过渡期间暂停 Canvas 光栅化，动画落稳后再替换”相悖，造成动画期卡顿。
- **建议**：在布局过渡开始时取消并重置防抖定时器（依赖中加入 `layoutTransitionKey` 或动画起始计数/`layoutTransitionUntil` 版本号），确保过渡窗口内不触发 `setRenderScale`。

#### L-12 `layoutTransitionUntilRef` 在 reduced-motion / 零宽分支之前无条件设置

- **位置**：`paper_reader-front/src/components/pdf-workspace/usePdfScale.ts:291-320`
- **类别**：bug / Low
- **说明**：`layoutTransitionUntilRef.current = Date.now() + SIDEBAR_ANIM_DURATION_MS + 80` 在判断 `prefers-reduced-motion` 与 `container.clientWidth < 10` 之前执行；而这两个分支不会走 GPU transform 动画，而是立即 `onAutoFitScaleRef.current?.(targetScale)` 同步修改 scale。随后 scale 变化的防抖 effect 读到 `remainingMs ≈ 340ms`，把 Canvas 重光栅化推迟到约 380ms（而非固定 200ms），导致开启减少动态效果的用户或从纯译文切回 PDF 时，页面以旧 `renderScale` 位图被 CSS 拉伸显示约 380ms 的模糊画面。
- **建议**：仅在实际执行 GPU transform 动画的路径设置 `layoutTransitionUntilRef`，或在 `prefersReduced || clientWidth < 10` 直接调用 `onAutoFitScaleRef` 前清零（`layoutTransitionUntilRef.current = 0`）。

#### L-13 固定 JPEG 导出时 `canvasToDataUrl` 仍重复编码两次

- **位置**：`paper_reader-front/src/utils/imageUpload.ts:27-33, 99`
- **类别**：performance / Low
- **说明**：
  ```ts
  function canvasToDataUrl(canvas: HTMLCanvasElement, preferredMime: string, quality: number): string {
    const webp = canvas.toDataURL(preferredMime, quality);
    if (preferredMime === 'image/webp' && webp.startsWith('data:image/webp;base64,')) {
      return webp;
    }
    return canvas.toDataURL('image/jpeg', quality);
  }
  ```
  本次调用固定传 `'image/jpeg'`（第 99 行）。函数先执行一次 `canvas.toDataURL('image/jpeg', quality)` 存到 `webp`，`preferredMime === 'image/webp'` 恒为 false，又执行一次相同的 `canvas.toDataURL('image/jpeg', quality)`。同一张最大 1280px 的 canvas 被完整 JPEG 编码两次；首次结果超 2MB 时以 0.68 质量重试（第 103 行），再重复编码两次，单张最多 4 次同步编码，增加上传前主线程 CPU 阻塞。
- **建议**：当 `preferredMime !== 'image/webp'` 时直接单次 `canvas.toDataURL(preferredMime, quality)` 返回；仅在需要 WebP 能力探测时做第二遍尝试（或先检测 `canvas.toDataURL('image/webp').startsWith(...)`）。

#### L-14 `PdfWorkspaceProps` 上存在未被读取的 `visualBBoxes` / `textBBoxes` 死字段

- **位置**：`paper_reader-front/src/components/pdf-workspace/types.ts:59-60, 137-138`
- **类别**：maintainability / Low
- **说明**：`visualBBoxes?: BBox[]` / `textBBoxes?: BBox[]` 同时被加入 `PdfWorkspaceProps`（59-60 行）与 `PageBoxProps`（137-138 行），但 `PdfWorkspace` 组件只从 props 解构 `visualBBoxesByPage`（`PdfWorkspace.tsx` 第 67 行）并按页传给 `PdfPageView`。`PdfWorkspaceProps` 上的这两个字段从未被读取，调用方按该接口传入会被静默忽略，且与子组件同义字段造成契约歧义。
- **建议**：从 `PdfWorkspaceProps` 移除 `visualBBoxes` / `textBBoxes`（只保留按页 Map 的 `visualBBoxesByPage` / `textBBoxesByPage`），清理无用类型定义。

#### L-15 桌面收起侧栏内控件仍可键盘聚焦且违反 `aria-hidden` 语义

- **位置**：`paper_reader-front/src/components/library/LibrarySidebar.tsx:479-488`
- **类别**：other（可访问性）/ Low
- **说明**：桌面端新增的粘性推挤侧栏收起时通过 `lg:w-0 lg:opacity-0 pointer-events-none` 与 `aria-hidden={!open}` 仅做视觉隐藏（约 481-485 行）；aside 内的收藏夹按钮、标签按钮、拖放项等仍保留在 DOM 且可被键盘 Tab 聚焦。`width:0` 与 `pointer-events-none` 不阻止键盘焦点，`aria-hidden` 祖先包含可聚焦后代也违反 ARIA 规范（浏览器会告警），键盘/读屏用户会进入不可见控件。
- **建议**：收起时增加 `inert`（现代浏览器支持）或 `visibility: hidden`/条件卸载桌面内容，或至少在折叠时通过 `tabIndex={-1}`/禁用状态移除 tabbable 元素，与 `aria-hidden` 状态保持一致。

---

## 4. 行为变更（非缺陷，需知晓）

本次改动包含若干有意设计的行为变化，虽不按严重级计为缺陷，但会影响既有调用方与用户工作流，单独列出：

### 4.1 Python AI 引擎

- **上下文压缩策略变化**（`context_manager.py`）：删除 `_EPOCH_MAX_TURNS=5` 的按轮次强制压缩；`_EPOCH_MAX_IMAGES` 从 4 提高到 12；改为仅按 Token 水位（默认 128k × 85% = 111,411）与累计图片数触发压缩（修改前 5 轮即强制新纪元）。
- **`region_crops` 独立裁图契约**（`context_manager.py`、`graph.py`、`store.py`、`web/context.py`、`web/schemas.py`）：新增 `force_image_ids` 强制重发已见对象裁图；Focus/Context 裁图作为独立图片块追加在当前 user 消息末尾，仅含 `region_crops`/图片时跳过空证据早退提示；数据库 `messages` 表新增 `region_crops_json` 并带旧库 ALTER 迁移；`region_crops` 与 `user_images` 共用 `user_uploads/{thread_id}` 目录，删除标签时一并清理。
- **路由与 Agent 护栏**（`graph.py`、`runner.py`）：新增有 `origin_anchor`/`region_crops` 时禁止 `clarify`、有 `region_crops` 时禁止 `visual_direct` 丢失引用；有选区锚点时自动补视觉对象；上下文超限时自动压缩并重试一次；`run_paper_agent` 返回值新增 `context_status`、`region_crops`，新增参数 `region_crops/force_reattach_visuals/context_window_tokens/context_window_source/error_usage_out`；`ask_in_thread` 支持本轮临时 `override_region/override_selected_text`（不改写原标签，返回本轮生效 `origin_anchor`），并可按新选区重看已见视觉对象；`compact_thread` 现在返回 `usage`（累计压缩模型调用）与 `context_status`，持久化保留 `detected_context_window`。
- **模型错误重试收敛**（`llm_compat.py`）：对未明确点名的 400/422 不再依次关闭 `max_tokens`/`temperature`，仅保守剥离一次 `extra_body` 后抛出；模型不存在类 400 直接抛出。
- **流式计时与用量**（`rag_answer.py`、`llm_runtime.py`）：回答器支持流式 TTFT/生成耗时回调；usage 快照新增 `answer_ttft_ms/answer_gen_ms/output_tok_per_s`，`chitchat` 阶段也记录 completion tokens；新增 `make_usage_accumulator` 供运行与手动压缩共用。
- **图片 MIME 识别**（`object_enrich.py`）：`_encode_image_data_url` 改为基于文件头魔数识别 MIME（新增 `detect_image_mime`），不再扩展名猜测且默认 image/jpeg；非 PNG/JPEG/WebP 或损坏文件将抛 `ValueError` 而非静默回退。
- **请求范围与恢复接口**（`web/routers/qa.py`、`web/context.py`、`web/security.py`）：问答/压缩入口统一读取上下文窗口头；恢复标签/会话响应新增 `context_status`；`region_crops` 接入全部 ask 分支与流式入口（非法 MIME 返回 400）；SSE `error` 事件新增 `usage` 字段供网关记账失败轮次 Token；新增 `extract_user_llm_context_window` 解析可选 `X-User-LLM-Context-Window`（8192–2000000）与 `X-User-LLM-Context-Source` 白名单请求头。

### 4.2 Java 网关

- **AI 配置与上下文窗口**（`UserAiConfigService.java`、`PaperSchemaInitializer.java`、`AiConfigResp.java`、`TestAiConfigResp.java`、`UpdateAiConfigRequest.java`、`UserAiConfig.java`）：`user_ai_config` 新建表及启动迁移新增 `context_window_tokens INT`、`context_window_source VARCHAR(16)`；`PUT /api/v1/ai-config` 保存时新增自动 `GET {baseUrl}/models` 探测上下文窗口（阻塞最长 5 秒）并持久化；`POST /api/v1/ai-config/test` 响应新增 `context_window_tokens/source`，且当已有配置记录时还会把探测结果写回数据库（即使测试参数与已保存参数不同，见 H-01）；`PythonAiClient.applyByokHeaders` 对 Python 的 BYOK 调用新增 `X-User-LLM-Context-Window`、`-Context-Source` 请求头。
- **AI 问答请求/响应扩展**（`AskRequest.java`、`ChatProxyService.java`、`CropUrlRewriter.java`、`PythonAiClient.java`）：请求体新增 `region_crops`（focus/context，与 `images` 正交、不占 3 张配额）并做单图校验（`validateSingleUserImage`）；`done` 事件及历史消息响应中的 `region_crops.*.url` 统一改写为 `/api/v1/papers/...`；`done` 落账的 `sent_image_count` 由仅统计 `sent_images` 变为 `sent_images + user_images + region_crops`（`countAllAttachedImages`）；新增对 `error` SSE 事件携带的 `usage` 落一条 `status=failed, route=paper_qa` 的账单。
- **用量账本与统计**（`AiUsageLedgerMapper.java`、`UsageService.java`、`UsageAggregateRow.java`、`UsageSummaryResp.java`、`UsageRouteRow.java`）：用量汇总新增 `total_sent_images` 与 `by_route` 按路由分组；总览聚合（`total_calls/avg_duration_ms` 等）从此混合问答、翻译、压缩、失败账单（翻译行 `duration=0` 会拉低平均耗时，见 L-06）。
- **翻译与压缩记账**（`TranslationProxyService.java`、`AnnotationService.java`）：翻译 SSE 的每个 `page_done` 事件及 `retryBlock` 响应新增写入 `ai_usage_ledger`（`route=paper_translate`, `stop_reason=page_done/retry_block`, `thread_id=lang`）；手动压缩会话成功后新增 `ai_usage_ledger` 记录（`route=thread_compact`, `stop_reason=compacted`）。
- **其他**：`AskRequest` 允许仅 `region_crops` 提问；`UserAiConfigService` 构造函数/测试可见性调整（`TranslationProxyService` 新增两组测试构造函数以兼容原测试）。

### 4.3 React 前端

- **AI 设置弹窗**（`AiSettingsModal.tsx`）：新增“上下文窗口上限（可选）”输入与当前来源（手动设置/接口探测/内置目录/默认）展示；保存时合法值写入 `context_window_tokens`，清空且原为手动来源时发送 `clear_context_window=true`；测试连接成功时本地回填后端探测到的窗口与来源。
- **对话面板**（`RightChatPanel.tsx`、`ChatSelectionPopover.tsx`、`chatQuote.ts`、`ContextMeterPill.tsx`、`storage.ts`、`types/workbench.ts`）：
  - 新增助手回复气泡内同气泡划词（仅 `[data-assistant-markdown] .markdown-body`）弹出“追问/复制”浮层；追问以 Markdown 引用块拼接问题发送，留空时用默认问题“请进一步详细解释上述内容”；空输入但存在 `pendingQuote` 也允许发送；删除 `?` 即清除引用；切换论文/会话/标签时自动清空引用与浮层。
  - 已有会话（`activeThreadId`/`activeAnnotation`）下再框选区域，原行为是清空会话另起新标签；新行为改为保留当前会话作为“追问选区”，头部显示“追问选区”并新增“改建新标签”按钮（`onConvertRegionToNewAnnotation`）；`isPinned`/`sessionLabel` 判定随之调整。
  - 用户消息新增 `region_badge`（页码+bbox）与 `region_crops` 缩略图展示；“局部裁图”可在输入区预览或仅移除裁图保留坐标（`onClearPendingRegionCrop`）。
  - 新增 AI 问答字号 A-/100%/A+ 缩放，写入 localStorage 并用 CSS 变量 `--chat-font-scale` 驱动字号。
  - 页脚新增 `ContextMeterPill`，展示上下文占用/窗口上限/已压缩/圆环/tok/s；TraceInspector 增加 `output_tok_per_s` 胶囊及 TTFT/生成耗时提示。
- **会话与工作区**（`usePaperConversation.ts`、`WorkbenchCenterPane.tsx`、`WorkbenchPage.tsx`、`constants.ts`、`types.ts`）：
  - 框选/询问选区在已有会话中不再清空会话 ID 而是随 `thread_id`/`annotation_id` 附带临时 `region`（后端 `override_region`）；生成中框选由静默返回改为 `bannerError` 提示；新增 `handleClearPendingRegionCrop`、`handleConvertRegionToNewAnnotation`；发送时可携带 `region_crops.focus`，收到 `done` 后回填后端持久化的 `user_images`/`region_crops` 鉴权 URL；新增 `contextStatus` 状态在打开标签/会话、压缩上下文、done 时更新，在新建/重置/翻译/改标签时清空。
  - 译文内层宽度锁从仅覆盖视图模式切换扩展为 `${leftCollapsed}-${rightCollapsed}-${viewMode}` 的全布局切换，并在中心区根节点设置 `data-layout-animating`，用 `transitionend(width)` + 1 帧 rAF + 290ms 超时兜底释放（缺陷见 M-08）；新增 `visualBBoxesByPage`（公式 + image/figure/table/algorithm 块）传给 `PdfWorkspace` 供局部裁图门禁使用。
- **用量弹窗**（`UsageModal.tsx`、`api/papers.ts`）：总览新增“总计账记录 / LLM 调用”（`total_llm_calls`）、平均耗时卡新增 `total_sent_images` 图片数，以及按路由 `by_route` 的分场景用量明细；`api/papers.ts` 优先解析后端新字段 `total_prompt_tokens/total_completion_tokens/total_cached_tokens`（保留旧字段回退）。
- **PDF 与侧栏/布局**（`PdfWorkspace.tsx`、`PdfPageView.tsx`、`usePdfScale.ts`、`LibrarySidebar.tsx`、`LibraryPage.tsx`、`PaperCard.tsx`、`index.css`、`pdfRegionCrop.ts`、`imageUpload.ts`）：
  - 移除平移/框选/自由文字框三个悬浮引导 Pill（退出模式仅依赖顶部工具栏与 P/Esc 等快捷键）；向 `PdfPageView` 传入 `visualBBoxesByPage/textBBoxesByPage` 支持局部裁图门禁判定。
  - 框选由同步直接提交改为异步高清裁剪（`cropPdfRegionWithGates`：文本命中 ≥15% 跳过、已知图表覆盖 ≥65% 交后端复用整图、其余按 5% 外扩、最长边 ≤1200px、PNG→WebP→JPEG 压到 2MB 内），失败回退仅提交 bbox（缺陷见 M-09/L-10）。
  - 侧栏/分栏过渡时长由 360ms 统一改为 260ms（`--dur-panel` 同步）；PDF 侧由强制同步 reflow 改为下一帧 rAF 挂目标 transform，并监听 `transitionend`（保留 350ms 兜底定时器）驱动缩放提交；Canvas 重光栅化延迟改为感知布局过渡窗口。
  - 桌面（≥1024px）侧栏改为默认展开的 `lg:sticky` 流内推挤布局（展开占 256px 随滚动吸顶，收起宽度过渡到 0），窄屏仍为带遮罩抽屉；主内容区改由 `@container` 容器查询决定卡片列数（1/2/3 列，2 列最大宽 864px）；搜索框改为窄屏占满；桌面按 Esc 现在也会收起侧栏。
  - 触屏设备（`@media(hover:none)`）上 `PaperCard` 的选择框、添加合集、添加标签控件改为常显。
  - `imageUpload`：上传图片统一先铺白底再导出 JPEG（质量 0.88，超 2MB 自动降为 0.68），不再保留 WebP 偏好；缺省文件名后缀改为 `.jpg`（已有原文件名仍保留原扩展名，但内容已是 JPEG）。
- **文档与配置**：`UserGuideModal.tsx` 更新功能说明文案；`.gitignore` 新增忽略 `docs/tech/`；`api/aiConfig.ts` 归一化并返回上下文窗口字段。

---

## 5. 文件覆盖清单

### 5.1 已审查文件（58 个，覆盖率 100%）

#### Python AI/RAG 引擎（13）

| 文件 | 状态 | 增/删 | 结果 | 备注 |
|---|---|---:|---|---|
| `deepagents_lab/src/deepagents_lab/agent/context_manager.py` | modified | +65/-19 | reviewed | 压缩触发改为纯 Token 水位（行为变更） |
| `deepagents_lab/src/deepagents_lab/agent/graph.py` | modified | +210/-42 | reviewed | L-03、L-04 |
| `deepagents_lab/src/deepagents_lab/agent/llm_runtime.py` | modified | +47/-3 | reviewed | L-02 |
| `deepagents_lab/src/deepagents_lab/agent/runner.py` | modified | +110/-9 | reviewed | 临时选区/压缩 usage |
| `deepagents_lab/src/deepagents_lab/agent/store.py` | modified | +31/-2 | reviewed | `region_crops_json` 迁移 |
| `deepagents_lab/src/deepagents_lab/llm_compat.py` | modified | +4/-7 | reviewed | 400/422 重试收敛 |
| `deepagents_lab/src/deepagents_lab/object_enrich.py` | modified | +23/-5 | reviewed | MIME 魔数识别 |
| `deepagents_lab/src/deepagents_lab/rag_answer.py` | modified | +11/-0 | reviewed | 流式计时 |
| `deepagents_lab/src/deepagents_lab/web/context.py` | modified | +184/-60 | reviewed | region_crops 校验/富化 |
| `deepagents_lab/src/deepagents_lab/web/routers/qa.py` | modified | +152/-20 | reviewed | M-02 |
| `deepagents_lab/src/deepagents_lab/web/schemas.py` | modified | +8/-0 | reviewed | `region_crops` schema |
| `deepagents_lab/src/deepagents_lab/web/security.py` | modified | +15/-0 | reviewed | 上下文窗口头解析 |
| `deepagents_lab/src/deepagents_lab/agent/model_limits.py` | added | +271/-0 | reviewed | 新文件；M-01、L-01 |

#### Spring Boot 网关（19）

| 文件 | 状态 | 增/删 | 结果 | 备注 |
|---|---|---:|---|---|
| `paper_reader-backed/src/main/java/com/workbench/client/PythonAiClient.java` | modified | +8/-0 | reviewed | 上下文窗口头透传 |
| `paper_reader-backed/src/main/java/com/workbench/common/CropUrlRewriter.java` | modified | +43/-1 | reviewed | region_crops URL 改写 |
| `paper_reader-backed/src/main/java/com/workbench/config/PaperSchemaInitializer.java` | modified | +14/-0 | reviewed | 新列迁移 |
| `paper_reader-backed/src/main/java/com/workbench/dto/AiConfigResp.java` | modified | +6/-0 | reviewed | 窗口字段 |
| `paper_reader-backed/src/main/java/com/workbench/dto/AskRequest.java` | modified | +18/-1 | reviewed | region_crops |
| `paper_reader-backed/src/main/java/com/workbench/dto/DecryptedLlmConfig.java` | modified | +2/-0 | reviewed | 窗口字段 |
| `paper_reader-backed/src/main/java/com/workbench/dto/TestAiConfigResp.java` | modified | +6/-0 | reviewed | 窗口探测返回 |
| `paper_reader-backed/src/main/java/com/workbench/dto/UpdateAiConfigRequest.java` | modified | +6/-0 | reviewed | 窗口保存请求 |
| `paper_reader-backed/src/main/java/com/workbench/dto/UsageAggregateRow.java` | modified | +1/-0 | reviewed | 汇总字段 |
| `paper_reader-backed/src/main/java/com/workbench/dto/UsageSummaryResp.java` | modified | +8/-0 | reviewed | by_route |
| `paper_reader-backed/src/main/java/com/workbench/entity/UserAiConfig.java` | modified | +6/-0 | reviewed | 实体字段 |
| `paper_reader-backed/src/main/java/com/workbench/mapper/AiUsageLedgerMapper.java` | modified | +22/-1 | reviewed | 路由聚合 SQL |
| `paper_reader-backed/src/main/java/com/workbench/service/AnnotationService.java` | modified | +76/-3 | reviewed | 压缩记账 |
| `paper_reader-backed/src/main/java/com/workbench/service/ChatProxyService.java` | modified | +98/-23 | reviewed | L-07；失败记账 |
| `paper_reader-backed/src/main/java/com/workbench/service/TranslationProxyService.java` | modified | +139/-6 | reviewed | M-05、M-06、L-06 |
| `paper_reader-backed/src/main/java/com/workbench/service/UsageService.java` | modified | +13/-0 | reviewed | 按路由统计 |
| `paper_reader-backed/src/main/java/com/workbench/service/UserAiConfigService.java` | modified | +94/-0 | reviewed | H-01、M-03、M-04、L-05 |
| `paper_reader-backed/src/main/java/com/workbench/common/ModelContextWindowResolver.java` | added | +217/-0 | reviewed | 新文件 |
| `paper_reader-backed/src/main/java/com/workbench/dto/UsageRouteRow.java` | added | +39/-0 | reviewed | 新文件 |

#### React 前端与通用（26）

| 文件 | 状态 | 增/删 | 结果 | 备注 |
|---|---|---:|---|---|
| `.gitignore` | modified | +1/-0 | reviewed | 忽略 `docs/tech/` |
| `paper_reader-front/src/api/aiConfig.ts` | modified | +14/-1 | reviewed | 窗口字段归一化 |
| `paper_reader-front/src/api/papers.ts` | modified | +44/-6 | reviewed | 用量新字段 |
| `paper_reader-front/src/components/AiSettingsModal.tsx` | modified | +64/-0 | reviewed | M-07 |
| `paper_reader-front/src/components/PaperCard.tsx` | modified | +3/-3 | reviewed | 触屏常显 |
| `paper_reader-front/src/components/PdfWorkspace.tsx` | modified | +4/-49 | reviewed | 去悬浮引导 Pill |
| `paper_reader-front/src/components/RightChatPanel.tsx` | modified | +437/-30 | reviewed | M-10；划词/引用/字号/ContextMeterPill |
| `paper_reader-front/src/components/UsageModal.tsx` | modified | +60/-6 | reviewed | by_route 展示 |
| `paper_reader-front/src/components/UserGuideModal.tsx` | modified | +56/-15 | reviewed | 文案更新 |
| `paper_reader-front/src/components/library/LibrarySidebar.tsx` | modified | +5/-5 | reviewed | L-15 |
| `paper_reader-front/src/components/pdf-workspace/PdfPageView.tsx` | modified | +25/-4 | reviewed | M-09、L-10 |
| `paper_reader-front/src/components/pdf-workspace/types.ts` | modified | +5/-0 | reviewed | L-14 |
| `paper_reader-front/src/components/pdf-workspace/usePdfScale.ts` | modified | +56/-13 | reviewed | L-11、L-12 |
| `paper_reader-front/src/index.css` | modified | +41/-3 | reviewed | 字号变量/动画抑制 |
| `paper_reader-front/src/pages/LibraryPage.tsx` | modified | +46/-36 | reviewed | 桌面推挤侧栏/容器查询 |
| `paper_reader-front/src/pages/WorkbenchPage.tsx` | modified | +3/-0 | reviewed | props 透传 |
| `paper_reader-front/src/pages/workbench/WorkbenchCenterPane.tsx` | modified | +76/-21 | reviewed | M-08 |
| `paper_reader-front/src/pages/workbench/constants.ts` | modified | +7/-0 | reviewed | 字号常量 |
| `paper_reader-front/src/pages/workbench/hooks/usePaperConversation.ts` | modified | +97/-20 | reviewed | L-09 |
| `paper_reader-front/src/pages/workbench/storage.ts` | modified | +19/-0 | reviewed | 字号持久化 |
| `paper_reader-front/src/types/workbench.ts` | modified | +68/-1 | reviewed | 契约类型 |
| `paper_reader-front/src/utils/imageUpload.ts` | modified | +6/-5 | reviewed | L-13 |
| `paper_reader-front/src/components/ChatSelectionPopover.tsx` | added | +100/-0 | reviewed | 新文件 |
| `paper_reader-front/src/components/ContextMeterPill.tsx` | added | +167/-0 | reviewed | 新文件 |
| `paper_reader-front/src/utils/chatQuote.ts` | added | +30/-0 | reviewed | 新文件 |
| `paper_reader-front/src/utils/pdfRegionCrop.ts` | added | +226/-0 | reviewed | 新文件；裁剪门禁 |

### 5.2 被规则排除文件（11 个，不在本次审查结论范围）

| 文件 | 状态 | 增/删 | 排除原因 |
|---|---|---:|---|
| `README.md` | modified | +4/-1 | `unsupported_ext` |
| `docs/PROGRESS.md` | modified | +13/-10 | `unsupported_ext` |
| `docs/USER_GUIDE.md` | modified | +31/-16 | `unsupported_ext` |
| `paper_reader-backed/README.md` | modified | +23/-265 | `unsupported_ext` |
| `paper_reader-front/README.md` | modified | +20/-265 | `unsupported_ext` |
| `deepagents_lab/tests/test_agent_graph.py` | modified | +188/-8 | `default_path`（测试默认排除） |
| `deepagents_lab/tests/test_agent_runner.py` | modified | +73/-0 | `default_path` |
| `deepagents_lab/tests/test_object_enrich.py` | modified | +43/-0 | `default_path` |
| `deepagents_lab/tests/test_web_api.py` | modified | +255/-0 | `default_path` |
| `paper_reader-backed/src/test/java/com/workbench/service/ChatProxyServiceSseTest.java` | modified | +168/-0 | `default_path` |
| `paper_reader-backed/src/test/java/com/workbench/service/UserAiConfigServiceTest.java` | modified | +24/-9 | `default_path` |

---

## 6. 结论与后续行动

1. **架构与功能面**：本轮改动整体围绕“模型上下文窗口解析/压缩水位 → 用量账单与仪表盘 → region_crops 选区裁图 → 阅读器/侧栏交互与性能优化”展开，Python / Java / React 三端契约基本对齐；`region_crops` 的独立载荷、鉴权 URL 改写、旧库迁移、字体缩放与布局动画锁等主线设计有清晰的工程边界。
2. **主要风险**集中在三处边界：
   - **配置写回边界**（H-01、M-03、M-04、L-05）：测试接口与保存接口共享了写数据库路径，且外部探测放在事务里且 URL 归一化不一致；
   - **上下文窗口语义一致性**（M-01、M-02、L-01）：8k/16k 模型阈值越界、恢复接口回落默认 128k 并覆盖前端配置、异常探测值永久粘滞；
   - **高并发 SSE 路径**（M-05、M-06、L-07）：事件循环线程内同步数据库写入、翻译页事件无幂等导致重复记账。
   - 前端则主要是异步竞态与布局/表单边界（M-07~M-10）。
3. **建议下一步**：
   - 先修 H-01，并顺手补 M-03/M-04（同一文件同一批改动，改动面小、回归价值高）；
   - 再修 M-01/M-02 让上下文压缩与仪表盘一致；
   - 为 M-05/M-06/L-07 设计统一异步幂等记账模块；
   - 前端按 M-07~M-10 逐项修复，并为对应路径补组件/交互回归（窄面板 340px、连续快速框选、切换论文、非法输入保存）；
   - 本次审查未执行全量测试与端到端验证，建议修复后在真实浏览器与本地 SQLite/MySQL 环境完成一轮验收。

---

## 附录 A：复现审查命令

```powershell
# 1) 预览工作区可审查文件与排除项
ocr delegate preview --format json

# 2) 按文件路径获取分组规则（需在仓库根目录执行）
ocr delegate rule --format json <path1> <path2> ...

# 3) 查看已跟踪文件的 diff
git --no-pager diff --no-ext-diff --no-textconv --no-color HEAD -- "<path>"

# 4) 新文件（untracked/added）直接读取整个文件
```

- 审查模式：delegation（`ocr` CLI v1.15.3，`@alibaba-group/open-code-review`）
- 报告生成日期：2026-12-28
- 本报告仅记录审查结论，不包含任何代码修改。

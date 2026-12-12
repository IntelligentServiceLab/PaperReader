# 阶段 4B 架构设计：Spring Boot 2.7 + MySQL 5.7 业务主后端 & 类 NeoRead 前端

> 本文档严格适配本机环境：**JDK 8 (`1.8.0_301`) + Spring Boot 2.7.18 + Maven 3.9 + MySQL 5.7.36 + Node 22 (npm)**，并直接对接本仓库已完成收官的 Python FastAPI AI 引擎（`deepagents_lab.web.api`）。

---

## 一、双后端职责与调用拓扑

```mermaid
flowchart LR
    FE["React + TypeScript 前端\n(类 NeoRead 三栏工作台)"] -->|JWT + HTTPS / SSE| SB["Spring Boot 2.7.18\n(:8080 业务主后端)"]
    SB <--> DB[("MySQL 5.7.36\n用户 / 论文权限 / 标签归属 / 用量账单")]
    SB -->|内网 HTTP / SSE\nWebClient + SseEmitter| PY["Python FastAPI\n(:8000 deepagents_lab AI 引擎)"]
    PY <--> Z["Zilliz Cloud (向量)\n+ 纪元上下文 / 官方裁图"]
```

### 核心设计原则（零返工、强隔离）
1. **前端只和 Spring Boot 通信**：所有请求带 `Authorization: Bearer <JWT>`，Python FastAPI 仅监听内网 `127.0.0.1:8000`，不直接暴露给公网。
2. **文件去重、多用户共享解析**：用户上传 PDF 时，Spring Boot 计算 `file_sha256`；若全站已有同一份 PDF，直接复用已有 `paper_id` 并在 `user_paper_rel` 建立绑定，**不重复花钱跑 MinerU / VLM 增强 / Zilliz 入库**。
3. **保留 Python 侧 KV-Cache 纪元能力，Spring Boot 负责用户级 ACL 与审计**：
   - Python 侧已完成极具价值的 **Append-Only 纪元上下文 + 跨轮证据/图片增量去重 + 纪元压缩**；
   - Spring Boot 通过 MySQL 中的 `user_annotation_acl` 维护 `user_id ↔ (paper_id, annotation_id, thread_id)` 的归属隔离（确保用户 A 无法查看或删除用户 B 的标签和会话），并在 SSE `done` 事件落盘每次调用的 Token 与 `cached_tokens` 账单。

---

## 二、MySQL 5.7.36 建表 SQL（完全兼容 5.7，无 8.0 专属语法）

```sql
CREATE DATABASE IF NOT EXISTS paper_workbench
  DEFAULT CHARACTER SET utf8mb4
  DEFAULT COLLATE utf8mb4_unicode_ci;

USE paper_workbench;

-- 1. 用户表
CREATE TABLE IF NOT EXISTS sys_user (
    id              BIGINT       NOT NULL AUTO_INCREMENT COMMENT '用户主键',
    username        VARCHAR(64)  NOT NULL COMMENT '登录用户名',
    email           VARCHAR(128) DEFAULT NULL COMMENT '邮箱',
    password_hash   VARCHAR(128) NOT NULL COMMENT 'BCrypt 密码哈希',
    role            VARCHAR(32)  NOT NULL DEFAULT 'USER' COMMENT '角色: USER / ADMIN',
    status          TINYINT      NOT NULL DEFAULT 1 COMMENT '状态: 1正常 0禁用',
    created_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uk_username (username),
    UNIQUE KEY uk_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='系统用户表';

-- 2. 论文主表（按 SHA-256 全站去重）
CREATE TABLE IF NOT EXISTS paper_doc (
    id              BIGINT       NOT NULL AUTO_INCREMENT,
    paper_id        VARCHAR(128) NOT NULL COMMENT '与 Zilliz/Python AI 侧一致的全局 paper_id',
    title           VARCHAR(255) NOT NULL COMMENT '论文显示标题',
    file_name       VARCHAR(255) NOT NULL COMMENT '原始 PDF 文件名',
    file_sha256     CHAR(64)     NOT NULL COMMENT 'PDF 文件 SHA-256，用于全站去重',
    file_size_bytes BIGINT       NOT NULL DEFAULT 0 COMMENT '文件字节数',
    storage_path    VARCHAR(512) NOT NULL COMMENT '原始 PDF 存储路径',
    mineru_dir      VARCHAR(512) DEFAULT NULL COMMENT 'MinerU 解包目录路径',
    parse_status    VARCHAR(32)  NOT NULL DEFAULT 'READY' COMMENT 'PENDING/PROCESSING/READY/FAILED',
    error_message   VARCHAR(512) DEFAULT NULL COMMENT '解析失败原因',
    created_by      BIGINT       NOT NULL COMMENT '首次上传用户 ID',
    created_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uk_paper_id (paper_id),
    UNIQUE KEY uk_file_sha256 (file_sha256),
    KEY idx_parse_status (parse_status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='论文主表';

-- 3. 用户-论文权限关联表（多用户共享同一论文解析结果，但各自私有阅读空间）
CREATE TABLE IF NOT EXISTS user_paper_rel (
    id              BIGINT       NOT NULL AUTO_INCREMENT,
    user_id         BIGINT       NOT NULL,
    paper_id        VARCHAR(128) NOT NULL,
    alias_title     VARCHAR(255) DEFAULT NULL COMMENT '用户自定义论文标题',
    last_page       INT          NOT NULL DEFAULT 1 COMMENT '上次阅读页码(1-based)',
    created_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uk_user_paper (user_id, paper_id),
    KEY idx_user_updated (user_id, updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户论文归属与阅读进度表';

-- 4. 用户-文档标签/会话归属隔离表（保证多用户标签与会话严格隔离）
CREATE TABLE IF NOT EXISTS user_annotation_acl (
    id              BIGINT       NOT NULL AUTO_INCREMENT,
    user_id         BIGINT       NOT NULL,
    paper_id        VARCHAR(128) NOT NULL,
    thread_id       VARCHAR(64)  NOT NULL COMMENT 'Python Agent 会话 ID',
    annotation_id   VARCHAR(64)  DEFAULT NULL COMMENT '钉在文档上的标签 ID（全篇自由会话为空）',
    pdf_page        INT          DEFAULT NULL COMMENT '标签所在页(1-based)',
    bbox_json       JSON         DEFAULT NULL COMMENT '0-1000 norm_1000_top_left 坐标框',
    title           VARCHAR(255) NOT NULL DEFAULT '' COMMENT '会话或标签摘要标题',
    created_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uk_thread_id (thread_id),
    UNIQUE KEY uk_annotation_id (annotation_id),
    KEY idx_user_paper_page (user_id, paper_id, pdf_page)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户标签与会话权限隔离表';

-- 5. AI 用量与性能审计账单表
CREATE TABLE IF NOT EXISTS ai_usage_ledger (
    id                BIGINT       NOT NULL AUTO_INCREMENT,
    user_id           BIGINT       NOT NULL,
    paper_id          VARCHAR(128) NOT NULL,
    thread_id         VARCHAR(64)  NOT NULL,
    run_id            VARCHAR(64)  NOT NULL,
    route             VARCHAR(32)  NOT NULL DEFAULT '' COMMENT 'paper_qa / chitchat / clarify',
    stop_reason       VARCHAR(64)  NOT NULL DEFAULT '',
    duration_ms       INT          NOT NULL DEFAULT 0,
    llm_calls         INT          NOT NULL DEFAULT 0,
    prompt_tokens     INT          NOT NULL DEFAULT 0,
    completion_tokens INT          NOT NULL DEFAULT 0,
    total_tokens      INT          NOT NULL DEFAULT 0,
    cached_tokens     INT          NOT NULL DEFAULT 0,
    sent_image_count  INT          NOT NULL DEFAULT 0,
    status            VARCHAR(32)  NOT NULL DEFAULT 'completed' COMMENT 'completed / failed / interrupted',
    created_at        DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uk_run_id (run_id),
    KEY idx_user_created (user_id, created_at),
    KEY idx_paper_created (paper_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='AI 问答 Token 与性能审计表';
```

---

## 三、Spring Boot 2.7 工程结构与核心依赖

### 核心 Maven 依赖（JDK 8 兼容）
- `org.springframework.boot:spring-boot-starter-parent:2.7.18`
- `spring-boot-starter-web`（Servlet MVC + `SseEmitter`）
- `spring-boot-starter-webflux`（仅使用 `WebClient` 异步消费 Python SSE 流）
- `spring-boot-starter-security` + `io.jsonwebtoken:jjwt-api:0.11.5`（JWT 无状态鉴权）
- `spring-boot-starter-validation`（DTO 校验）
- `com.baomidou:mybatis-plus-boot-starter:3.5.7` + `mysql:mysql-connector-java:8.0.33`
- `org.projectlombok:lombok`

### 推荐包结构
```text
paper-workbench-server/
├─ pom.xml
└─ src/main/java/com/workbench/
   ├─ WorkbenchApplication.java
   ├─ config/          # SecurityConfig / JwtFilter / WebClientConfig / CorsConfig
   ├─ common/          # ApiResult<T> / BizException / GlobalExceptionHandler
   ├─ entity/          # SysUser / PaperDoc / UserPaperRel / UserAnnotationAcl / AiUsageLedger
   ├─ mapper/          # MyBatis-Plus BaseMapper 接口
   ├─ client/          # PythonAiClient（统一封装对 http://127.0.0.1:8000 的 HTTP/SSE 调用）
   ├─ service/         # AuthService / PaperService / AnnotationService / ChatProxyService / UsageService
   └─ controller/      # AuthController / PaperController / AnnotationController / ChatController / UsageController
```

---

## 四、Spring Boot 对外 API 与 Python FastAPI 映射表

| 模块 | Spring Boot 对外接口（需 JWT） | 权限与业务处理 | 内部调用 Python FastAPI (`:8000`) |
| :--- | :--- | :--- | :--- |
| **认证** | `POST /api/v1/auth/register`<br>`POST /api/v1/auth/login`<br>`GET /api/v1/auth/me` | BCrypt 加密校验、签发 JWT | 无（纯 Java 业务） |
| **论文库** | `GET /api/v1/papers`<br>`POST /api/v1/papers/sync`<br>`PUT /api/v1/papers/{paperId}/progress` | 按 `user_id` 查 `user_paper_rel`；支持一键同步已入库 Zilliz 论文到用户书架、保存上次阅读页码 | `GET /api/papers`（同步元数据） |
| **PDF & 目录 & 裁图** | `GET /api/v1/papers/{paperId}/pdf`<br>`GET /api/v1/papers/{paperId}/toc`<br>`GET /api/v1/papers/{paperId}/crop?path=...` | 校验当前 `user_id` 拥有该 `paperId` 权限后安全代理流式透传 | `GET /api/papers/{paper_id}/pdf`<br>`GET /api/papers/{paper_id}/toc`<br>`GET /api/papers/{paper_id}/crop` |
| **文档标签 & 会话** | `GET /api/v1/papers/{paperId}/annotations`<br>`GET /api/v1/annotations/{annId}`<br>`DELETE /api/v1/annotations/{annId}`<br>`GET /api/v1/papers/{paperId}/threads`<br>`POST /api/v1/threads/{threadId}/compact` | 先查 `user_annotation_acl` 校验归属，只返回当前用户自己的标签/会话；删除时同步清理 MySQL ACL 与 Python 端 | `GET /api/papers/{paper_id}/annotations`<br>`GET /api/annotations/{ann_id}`<br>`DELETE /api/annotations/{ann_id}`<br>`GET /api/papers/{paper_id}/threads`<br>`POST /api/threads/{thread_id}/compact` |
| **SSE 流式问答** | `POST /api/v1/papers/{paperId}/ask/stream` | 校验论文/标签归属 → `WebClient` 订阅 Python SSE 并通过 `SseEmitter` 实时转发 `status` / `token` / `done` → 收到 `done` 后写入 `user_annotation_acl` 与 `ai_usage_ledger` | `POST /api/papers/{paper_id}/ask/stream` |
| **运行中断** | `POST /api/v1/runs/{runId}/interrupt` | 校验 `runId` 归属当前用户后透传 | `POST /api/runs/{run_id}/interrupt` |
| **用量看板** | `GET /api/v1/usage/summary` | 汇总 `ai_usage_ledger`（总调用、总 Token、KV-Cache 平均命中率、平均耗时） | 无（纯 MySQL 聚合） |

---

## 五、类 NeoRead 前端工程对接要点（React + Vite + TypeScript）

1. **三栏布局直接沿用已验证好的交互模型**：
   - 左栏：用户书架（论文切换 + 上次阅读页恢复）、TOC 章节树、当前用户的文档标签列表；
   - 中栏：PDF.js 连续滚动 + 0–1000 `norm_1000_top_left` 透明坐标叠加层（琥珀色持久化标签框 + 拖拽框选 + 蓝色脉冲引用回指高亮）；
   - 右栏：SSE 流式对话（实时进度条 + 逐字吐字 + `[E1]`/`[R1]` 可点击引用胶囊 + 裁图预览 + 纪元压缩按钮 + Trace/缓存命中率徽章）。
2. **登录与鉴权**：
   - 新增简洁登录/注册页，JWT 存 `localStorage`，统一通过 Axios/Fetch 拦截器注入 `Authorization: Bearer <token>`；
   - 注意 SSE 请求因是 `POST` 且需带 `Authorization` 请求头，前端使用 `fetch()` + `ReadableStream` 解析 SSE（不要用不支持自定义 Header 的原生 `EventSource`）。
3. **开发期跨域**：Vite `server.proxy` 将 `/api` 代理到 Spring Boot `http://127.0.0.1:8080`，零跨域折腾。

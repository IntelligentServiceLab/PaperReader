-- 科研阅读工作台 MySQL 5.7.36 建表脚本
-- 严格兼容 MySQL 5.7（InnoDB + utf8mb4 + 原生 JSON 列，无 MySQL 8.0 专属语法）

CREATE DATABASE IF NOT EXISTS paper_workbench
  DEFAULT CHARACTER SET utf8mb4
  DEFAULT COLLATE utf8mb4_unicode_ci;

USE paper_workbench;

-- 1. 用户表
CREATE TABLE IF NOT EXISTS sys_user (
    id                    BIGINT       NOT NULL AUTO_INCREMENT COMMENT '用户主键',
    username              VARCHAR(64)  NOT NULL COMMENT '登录用户名',
    email                 VARCHAR(128) DEFAULT NULL COMMENT '邮箱',
    password_hash         VARCHAR(128) NOT NULL COMMENT 'BCrypt 密码哈希',
    role                  VARCHAR(32)  NOT NULL DEFAULT 'USER' COMMENT '角色: USER / ADMIN',
    status                TINYINT      NOT NULL DEFAULT 1 COMMENT '状态: 1正常 0禁用',
    failed_login_attempts INT          NOT NULL DEFAULT 0 COMMENT '连续登录失败次数',
    locked_until          DATETIME     DEFAULT NULL COMMENT '账号锁定截止时间',
    last_login_at         DATETIME     DEFAULT NULL COMMENT '最近登录成功时间',
    last_login_ip         VARCHAR(64)  DEFAULT NULL COMMENT '最近登录 IP',
    created_at            DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at            DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uk_username (username),
    UNIQUE KEY uk_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='系统用户表';

-- 2. Refresh Token 轮换与重放检测表
CREATE TABLE IF NOT EXISTS sys_refresh_token (
    id               BIGINT       NOT NULL AUTO_INCREMENT COMMENT '主键',
    user_id          BIGINT       NOT NULL COMMENT '所属用户 ID',
    token_hash       CHAR(64)     NOT NULL COMMENT 'Refresh Token SHA-256 哈希',
    family_id        VARCHAR(64)  NOT NULL COMMENT '令牌族 ID（用于重放检测整族吊销）',
    expires_at       DATETIME     NOT NULL COMMENT '过期时间',
    revoked_at       DATETIME     DEFAULT NULL COMMENT '作废/吊销时间',
    replaced_by_hash CHAR(64)     DEFAULT NULL COMMENT '轮换后的新令牌哈希',
    client_ip        VARCHAR(64)  DEFAULT NULL COMMENT '客户端 IP',
    user_agent       VARCHAR(255) DEFAULT NULL COMMENT '客户端 User-Agent',
    created_at       DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uk_token_hash (token_hash),
    KEY idx_user_revoked (user_id, revoked_at),
    KEY idx_family_id (family_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='Refresh Token 轮换与重放检测表';

-- 3. 认证安全审计日志表
CREATE TABLE IF NOT EXISTS sys_auth_audit_log (
    id          BIGINT       NOT NULL AUTO_INCREMENT COMMENT '主键',
    user_id     BIGINT       DEFAULT NULL COMMENT '关联用户 ID（可空）',
    identifier  VARCHAR(128) NOT NULL DEFAULT '' COMMENT '登录/注册标识（用户名或邮箱）',
    event_type  VARCHAR(32)  NOT NULL COMMENT 'REGISTER/LOGIN_SUCCESS/LOGIN_FAIL/REFRESH/REPLAY_DETECTED/LOGOUT/PASSWORD_CHANGE',
    success     TINYINT      NOT NULL DEFAULT 1 COMMENT '是否成功: 1是 0否',
    detail      VARCHAR(255) NOT NULL DEFAULT '' COMMENT '事件描述',
    client_ip   VARCHAR(64)  DEFAULT NULL COMMENT '客户端 IP',
    user_agent  VARCHAR(255) DEFAULT NULL COMMENT '客户端 User-Agent',
    created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_user_created (user_id, created_at),
    KEY idx_event_created (event_type, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='认证安全审计日志表';

-- 4. 论文主表（按 SHA-256 全站去重）
CREATE TABLE IF NOT EXISTS paper_doc (
    id              BIGINT       NOT NULL AUTO_INCREMENT,
    paper_id        VARCHAR(128) NOT NULL COMMENT '与 Zilliz/Python AI 侧一致的全局 paper_id',
    title           VARCHAR(255) NOT NULL COMMENT '论文显示标题',
    file_name       VARCHAR(255) NOT NULL COMMENT '原始 PDF 文件名',
    file_sha256     CHAR(64)     NOT NULL COMMENT 'PDF 文件 SHA-256，用于全站去重',
    file_size_bytes BIGINT       NOT NULL DEFAULT 0 COMMENT '文件字节数',
    storage_path    VARCHAR(512) NOT NULL COMMENT '原始 PDF 存储路径',
    mineru_dir      VARCHAR(512) DEFAULT NULL COMMENT 'MinerU 解包目录路径',
    total_pages     INT          NOT NULL DEFAULT 0 COMMENT 'PDF 总页数',
    parse_status         VARCHAR(32)  NOT NULL DEFAULT 'READY' COMMENT 'PENDING/PROCESSING/READY/FAILED/LOCAL_ONLY',
    error_message        VARCHAR(512) DEFAULT NULL COMMENT '解析失败原因',
    ingest_job_id        VARCHAR(64)  DEFAULT NULL COMMENT 'Python 异步入库任务 ID',
    used_platform_mineru TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '是否消耗了创建者的平台免费 MinerU 解析额度',
    created_by           BIGINT       NOT NULL COMMENT '首次上传用户 ID',
    created_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uk_paper_id (paper_id),
    UNIQUE KEY uk_file_sha256 (file_sha256),
    KEY idx_parse_status (parse_status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='论文主表';

-- 5. 用户-论文权限关联表（多用户共享同一论文解析结果，但各自私有阅读空间）
CREATE TABLE IF NOT EXISTS user_paper_rel (
    id              BIGINT       NOT NULL AUTO_INCREMENT,
    user_id         BIGINT       NOT NULL,
    paper_id        VARCHAR(128) NOT NULL,
    alias_title     VARCHAR(255) DEFAULT NULL COMMENT '用户自定义论文标题',
    last_page       INT          NOT NULL DEFAULT 1 COMMENT '上次阅读页码(1-based)',
    is_completed    TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '是否手动标记已读完',
    completed_at    DATETIME     DEFAULT NULL COMMENT '标记已读完时间',
    created_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uk_user_paper (user_id, paper_id),
    KEY idx_user_updated (user_id, updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户论文归属与阅读进度表';

-- 6. 用户-文档标签/会话归属隔离表（保证多用户标签与会话严格隔离）
CREATE TABLE IF NOT EXISTS user_annotation_acl (
    id              BIGINT       NOT NULL AUTO_INCREMENT,
    user_id         BIGINT       NOT NULL,
    paper_id        VARCHAR(128) NOT NULL,
    thread_id       VARCHAR(64)  NOT NULL COMMENT 'Python Agent 会话 ID',
    annotation_id   VARCHAR(64)  DEFAULT NULL COMMENT '钉在文档上的标签 ID（全篇自由会话为空）',
    pdf_page        INT          DEFAULT NULL COMMENT '标签所在页(1-based)',
    bbox_json       JSON         DEFAULT NULL COMMENT '0-1000 norm_1000_top_left 坐标框',
    title           VARCHAR(255) NOT NULL DEFAULT '' COMMENT '会话或标签摘要标题',
    note            TEXT         DEFAULT NULL COMMENT '用户自定义标签笔记',
    created_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uk_thread_id (thread_id),
    UNIQUE KEY uk_annotation_id (annotation_id),
    KEY idx_user_paper_page (user_id, paper_id, pdf_page)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户标签与会话权限隔离表';

-- 7. AI 用量与性能审计账单表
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

-- 8. 用户私有 PDF 多色文字高亮与批注表
CREATE TABLE IF NOT EXISTS user_pdf_highlight (
    id            BIGINT       NOT NULL AUTO_INCREMENT,
    user_id       BIGINT       NOT NULL,
    paper_id      VARCHAR(128) NOT NULL,
    pdf_page      INT          NOT NULL COMMENT '1-based 页码',
    kind          VARCHAR(16)  NOT NULL DEFAULT 'highlight' COMMENT '批注类型: highlight / textbox',
    rects_json    JSON         NOT NULL COMMENT '多行 0-1000 归一化矩形数组 [[x0,y0,x1,y1],...]',
    color         VARCHAR(16)  NOT NULL DEFAULT 'yellow' COMMENT 'yellow/green/blue/pink/purple/ink',
    font_size     INT          NOT NULL DEFAULT 14 COMMENT '文字框字号(px)',
    selected_text TEXT         NOT NULL COMMENT '划选原文或文字框内容',
    comment       TEXT         DEFAULT NULL COMMENT '用户批注备注',
    created_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_user_paper_page (user_id, paper_id, pdf_page)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户私有 PDF 多色文字高亮与批注表';

-- 9. 用户个人 AI 模型与 MinerU 密钥配置表
CREATE TABLE IF NOT EXISTS user_ai_config (
    id                     BIGINT       NOT NULL AUTO_INCREMENT,
    user_id                BIGINT       NOT NULL,
    provider_name          VARCHAR(64)  NOT NULL DEFAULT 'custom' COMMENT '预设服务商标识',
    base_url               VARCHAR(255) DEFAULT NULL COMMENT 'OpenAI 兼容接口 Base URL',
    model_name             VARCHAR(128) DEFAULT NULL COMMENT '多模态/对话模型名',
    api_key_encrypted      TEXT         DEFAULT NULL COMMENT 'LLM API Key AES-256-GCM 密文',
    api_key_masked         VARCHAR(64)  DEFAULT NULL COMMENT 'LLM API Key 脱敏掩码',
    mineru_token_encrypted TEXT         DEFAULT NULL COMMENT 'MinerU Token AES-256-GCM 密文',
    mineru_token_masked    VARCHAR(64)  DEFAULT NULL COMMENT 'MinerU Token 脱敏掩码',
    last_verified_at       DATETIME     DEFAULT NULL COMMENT '最近 LLM 连通性验证时间',
    created_at             DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at             DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uk_user_id (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户个人 AI 模型与 MinerU 密钥配置表';

CREATE TABLE IF NOT EXISTS research_group (
    id                 BIGINT       NOT NULL AUTO_INCREMENT,
    group_code         VARCHAR(16)  NOT NULL COMMENT '小组邀请码(如 GRP-8X2K9A)',
    name               VARCHAR(100) NOT NULL COMMENT '小组名称',
    description        VARCHAR(500) DEFAULT NULL COMMENT '小组简介',
    join_password_hash VARCHAR(128) NOT NULL COMMENT '加组口令 BCrypt 哈希',
    leader_user_id     BIGINT       NOT NULL COMMENT '组长用户 ID',
    created_at         DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at         DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uk_group_code (group_code),
    KEY idx_leader (leader_user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='科研小组主表';

CREATE TABLE IF NOT EXISTS group_member (
    id        BIGINT      NOT NULL AUTO_INCREMENT,
    group_id  BIGINT      NOT NULL,
    user_id   BIGINT      NOT NULL,
    role      VARCHAR(16) NOT NULL DEFAULT 'MEMBER' COMMENT 'LEADER / MEMBER',
    joined_at DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uk_group_user (group_id, user_id),
    KEY idx_user_id (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='科研小组成员表';

CREATE TABLE IF NOT EXISTS group_paper (
    id                        BIGINT       NOT NULL AUTO_INCREMENT,
    group_id                  BIGINT       NOT NULL,
    paper_id                  VARCHAR(128) NOT NULL,
    shared_by_user_id         BIGINT       NOT NULL COMMENT '共享人用户 ID',
    is_recommended            TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '是否组长推荐',
    recommended_user_ids_json JSON         DEFAULT NULL COMMENT '指定推荐成员 user_id 数组；NULL/空数组表示推荐全组',
    guide_note                TEXT         DEFAULT NULL COMMENT '组长推荐语/导读笔记',
    created_at                DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at                DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uk_group_paper (group_id, paper_id),
    KEY idx_group_rec (group_id, is_recommended, updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='小组共享论文与推荐导读表';

-- 13. 邮箱找回密码一次性验证码表
CREATE TABLE IF NOT EXISTS sys_password_reset_code (
    id             BIGINT       NOT NULL AUTO_INCREMENT COMMENT '主键',
    user_id        BIGINT       NOT NULL COMMENT '所属用户 ID',
    email          VARCHAR(128) NOT NULL COMMENT '接收验证码的邮箱快照',
    code_hash      CHAR(64)     NOT NULL COMMENT 'SHA-256(userId:code) 摘要',
    attempt_count  INT          NOT NULL DEFAULT 0 COMMENT '已尝试校验次数',
    max_attempts   INT          NOT NULL DEFAULT 5 COMMENT '最大允许校验次数',
    expires_at     DATETIME     NOT NULL COMMENT '过期时间',
    used_at        DATETIME     DEFAULT NULL COMMENT '使用时间',
    invalidated_at DATETIME     DEFAULT NULL COMMENT '主动失效时间（重发/超限）',
    client_ip      VARCHAR(64)  DEFAULT NULL COMMENT '请求方 IP',
    created_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_user_created (user_id, created_at),
    KEY idx_user_active (user_id, used_at, invalidated_at, expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='邮箱找回密码一次性验证码表';

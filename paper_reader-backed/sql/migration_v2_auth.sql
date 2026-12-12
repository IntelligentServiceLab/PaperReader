-- 增量迁移脚本 v2（严格兼容 MySQL 5.7.36）：认证模块升级（防爆破锁定 + 双令牌轮换 + 审计日志）
-- 适用于已执行过初版 schema.sql 的数据库实例

USE paper_workbench;

-- 1. sys_user 补充登录失败计数、锁定截止时间与最近登录信息
ALTER TABLE sys_user
    ADD COLUMN failed_login_attempts INT         NOT NULL DEFAULT 0 COMMENT '连续登录失败次数' AFTER status,
    ADD COLUMN locked_until          DATETIME    DEFAULT NULL COMMENT '账号锁定截止时间' AFTER failed_login_attempts,
    ADD COLUMN last_login_at         DATETIME    DEFAULT NULL COMMENT '最近登录成功时间' AFTER locked_until,
    ADD COLUMN last_login_ip         VARCHAR(64) DEFAULT NULL COMMENT '最近登录 IP' AFTER last_login_at;

-- 2. 新增 Refresh Token 轮换与重放检测表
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

-- 3. 新增认证安全审计日志表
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

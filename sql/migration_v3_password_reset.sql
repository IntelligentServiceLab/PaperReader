-- 增量迁移脚本 v3（严格兼容 MySQL 5.7.36）：新增邮箱找回密码一次性验证码表
-- 适用于已执行过初版 schema.sql 的数据库实例

USE paper_workbench;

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

package com.workbench.config;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.stereotype.Component;

import javax.sql.DataSource;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;

/**
 * 启动自动数据库增量迁移组件（严格兼容 MySQL 5.7）：
 * 1. paper_doc 补充 total_pages；
 * 2. user_paper_rel 补充 is_completed、completed_at；
 * 3. 创建 user_pdf_highlight 表。
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class PaperSchemaInitializer implements ApplicationRunner {

    private static final String CHECK_TABLE_SQL =
            "SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES " +
            "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?";

    private static final String CHECK_COLUMN_SQL =
            "SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS " +
            "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?";

    private static final String CREATE_HIGHLIGHT_TABLE_SQL =
            "CREATE TABLE IF NOT EXISTS user_pdf_highlight (" +
            "    id            BIGINT       NOT NULL AUTO_INCREMENT," +
            "    user_id       BIGINT       NOT NULL," +
            "    paper_id      VARCHAR(128) NOT NULL," +
            "    pdf_page      INT          NOT NULL COMMENT '1-based 页码'," +
            "    kind          VARCHAR(16)  NOT NULL DEFAULT 'highlight' COMMENT '批注类型: highlight / textbox'," +
            "    rects_json    JSON         NOT NULL COMMENT '多行 0-1000 归一化矩形数组 [[x0,y0,x1,y1],...]'," +
            "    color         VARCHAR(16)  NOT NULL DEFAULT 'yellow' COMMENT 'yellow/green/blue/pink/purple/ink'," +
            "    font_size     INT          NOT NULL DEFAULT 14 COMMENT '文字框字号(px)'," +
            "    selected_text TEXT         NOT NULL COMMENT '划选原文'," +
            "    comment       TEXT         DEFAULT NULL COMMENT '用户批注备注'," +
            "    created_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP," +
            "    updated_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP," +
            "    PRIMARY KEY (id)," +
            "    KEY idx_user_paper_page (user_id, paper_id, pdf_page)" +
            ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户私有 PDF 多色文字高亮与批注表'";

    private static final String CREATE_USER_AI_CONFIG_TABLE_SQL =
            "CREATE TABLE IF NOT EXISTS user_ai_config (" +
            "    id                     BIGINT       NOT NULL AUTO_INCREMENT," +
            "    user_id                BIGINT       NOT NULL," +
            "    provider_name          VARCHAR(64)  NOT NULL DEFAULT 'custom' COMMENT '预设服务商标识'," +
            "    base_url               VARCHAR(255) DEFAULT NULL COMMENT 'OpenAI 兼容接口 Base URL'," +
            "    model_name             VARCHAR(128) DEFAULT NULL COMMENT '多模态/对话模型名'," +
            "    api_key_encrypted      TEXT         DEFAULT NULL COMMENT 'LLM API Key AES-256-GCM 密文'," +
            "    api_key_masked         VARCHAR(64)  DEFAULT NULL COMMENT 'LLM API Key 脱敏掩码'," +
            "    mineru_token_encrypted TEXT         DEFAULT NULL COMMENT 'MinerU Token AES-256-GCM 密文'," +
            "    mineru_token_masked    VARCHAR(64)  DEFAULT NULL COMMENT 'MinerU Token 脱敏掩码'," +
            "    last_verified_at       DATETIME     DEFAULT NULL COMMENT '最近 LLM 连通性验证时间'," +
            "    created_at             DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP," +
            "    updated_at             DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP," +
            "    PRIMARY KEY (id)," +
            "    UNIQUE KEY uk_user_id (user_id)" +
            ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户个人 AI 模型与 MinerU 密钥配置表'";

    private static final String CREATE_RESEARCH_GROUP_TABLE_SQL =
            "CREATE TABLE IF NOT EXISTS research_group (" +
            "    id                 BIGINT       NOT NULL AUTO_INCREMENT," +
            "    group_code         VARCHAR(16)  NOT NULL COMMENT '小组邀请码(如 GRP-8X2K9A)'," +
            "    name               VARCHAR(100) NOT NULL COMMENT '小组名称'," +
            "    description        VARCHAR(500) DEFAULT NULL COMMENT '小组简介'," +
            "    join_password_hash VARCHAR(128) NOT NULL COMMENT '加组口令 BCrypt 哈希'," +
            "    leader_user_id     BIGINT       NOT NULL COMMENT '组长用户 ID'," +
            "    created_at         DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP," +
            "    updated_at         DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP," +
            "    PRIMARY KEY (id)," +
            "    UNIQUE KEY uk_group_code (group_code)," +
            "    KEY idx_leader (leader_user_id)" +
            ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='科研小组主表'";

    private static final String CREATE_GROUP_MEMBER_TABLE_SQL =
            "CREATE TABLE IF NOT EXISTS group_member (" +
            "    id        BIGINT      NOT NULL AUTO_INCREMENT," +
            "    group_id  BIGINT      NOT NULL," +
            "    user_id   BIGINT      NOT NULL," +
            "    role      VARCHAR(16) NOT NULL DEFAULT 'MEMBER' COMMENT 'LEADER / MEMBER'," +
            "    joined_at DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP," +
            "    PRIMARY KEY (id)," +
            "    UNIQUE KEY uk_group_user (group_id, user_id)," +
            "    KEY idx_user_id (user_id)" +
            ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='科研小组成员表'";

    private static final String CREATE_GROUP_PAPER_TABLE_SQL =
            "CREATE TABLE IF NOT EXISTS group_paper (" +
            "    id                        BIGINT       NOT NULL AUTO_INCREMENT," +
            "    group_id                  BIGINT       NOT NULL," +
            "    paper_id                  VARCHAR(128) NOT NULL," +
            "    shared_by_user_id         BIGINT       NOT NULL COMMENT '共享人用户 ID'," +
            "    is_recommended            TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '是否组长推荐'," +
            "    recommended_user_ids_json JSON         DEFAULT NULL COMMENT '指定推荐成员 user_id 数组；NULL/空数组表示推荐全组'," +
            "    guide_note                TEXT         DEFAULT NULL COMMENT '组长推荐语/导读笔记'," +
            "    created_at                DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP," +
            "    updated_at                DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP," +
            "    PRIMARY KEY (id)," +
            "    UNIQUE KEY uk_group_paper (group_id, paper_id)," +
            "    KEY idx_group_rec (group_id, is_recommended, updated_at)" +
            ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='小组共享论文与推荐导读表'";

    private static final String CREATE_PASSWORD_RESET_CODE_TABLE_SQL =
            "CREATE TABLE IF NOT EXISTS sys_password_reset_code (" +
            "    id             BIGINT       NOT NULL AUTO_INCREMENT COMMENT '主键'," +
            "    user_id        BIGINT       NOT NULL COMMENT '所属用户 ID'," +
            "    email          VARCHAR(128) NOT NULL COMMENT '接收验证码的邮箱快照'," +
            "    code_hash      CHAR(64)     NOT NULL COMMENT 'SHA-256(userId:code) 摘要'," +
            "    attempt_count  INT          NOT NULL DEFAULT 0 COMMENT '已尝试校验次数'," +
            "    max_attempts   INT          NOT NULL DEFAULT 5 COMMENT '最大允许校验次数'," +
            "    expires_at     DATETIME     NOT NULL COMMENT '过期时间'," +
            "    used_at        DATETIME     DEFAULT NULL COMMENT '使用时间'," +
            "    invalidated_at DATETIME     DEFAULT NULL COMMENT '主动失效时间（重发/超限）'," +
            "    client_ip      VARCHAR(64)  DEFAULT NULL COMMENT '请求方 IP'," +
            "    created_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP," +
            "    PRIMARY KEY (id)," +
            "    KEY idx_user_created (user_id, created_at)," +
            "    KEY idx_user_active (user_id, used_at, invalidated_at, expires_at)" +
            ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='邮箱找回密码一次性验证码表'";

    private final ObjectProvider<DataSource> dataSourceProvider;

    @Override
    public void run(ApplicationArguments args) {
        DataSource dataSource = dataSourceProvider.getIfAvailable();
        if (dataSource == null) {
            return;
        }
        try (Connection conn = dataSource.getConnection()) {
            ensureColumnExists(
                    conn,
                    "paper_doc",
                    "total_pages",
                    "ALTER TABLE paper_doc ADD COLUMN total_pages INT NOT NULL DEFAULT 0 COMMENT 'PDF 总页数'"
            );
            ensureColumnExists(
                    conn,
                    "paper_doc",
                    "used_platform_mineru",
                    "ALTER TABLE paper_doc ADD COLUMN used_platform_mineru TINYINT(1) NOT NULL DEFAULT 0 COMMENT '是否消耗了创建者的平台免费 MinerU 解析额度'"
            );
            ensureColumnExists(
                    conn,
                    "user_paper_rel",
                    "is_completed",
                    "ALTER TABLE user_paper_rel ADD COLUMN is_completed TINYINT(1) NOT NULL DEFAULT 0 COMMENT '是否手动标记已读完'"
            );
            ensureColumnExists(
                    conn,
                    "user_paper_rel",
                    "completed_at",
                    "ALTER TABLE user_paper_rel ADD COLUMN completed_at DATETIME DEFAULT NULL COMMENT '标记已读完时间'"
            );
            try (Statement stmt = conn.createStatement()) {
                stmt.execute(CREATE_HIGHLIGHT_TABLE_SQL);
                stmt.execute(CREATE_USER_AI_CONFIG_TABLE_SQL);
                stmt.execute(CREATE_RESEARCH_GROUP_TABLE_SQL);
                stmt.execute(CREATE_GROUP_MEMBER_TABLE_SQL);
                stmt.execute(CREATE_GROUP_PAPER_TABLE_SQL);
                stmt.execute(CREATE_PASSWORD_RESET_CODE_TABLE_SQL);
            }
            ensureColumnExists(
                    conn,
                    "user_pdf_highlight",
                    "kind",
                    "ALTER TABLE user_pdf_highlight ADD COLUMN kind VARCHAR(16) NOT NULL DEFAULT 'highlight' COMMENT '批注类型: highlight / textbox'"
            );
            ensureColumnExists(
                    conn,
                    "user_pdf_highlight",
                    "font_size",
                    "ALTER TABLE user_pdf_highlight ADD COLUMN font_size INT NOT NULL DEFAULT 14 COMMENT '文字框字号(px)'"
            );
        } catch (SQLException ex) {
            log.warn("Skipped MySQL schema auto-migration: {}", ex.getMessage());
        }
    }

    private void ensureColumnExists(Connection conn,
                                    String tableName,
                                    String columnName,
                                    String alterSql) throws SQLException {
        if (!tableExists(conn, tableName)) {
            return;
        }
        if (!columnExists(conn, tableName, columnName)) {
            try (Statement stmt = conn.createStatement()) {
                stmt.execute(alterSql);
            }
            log.info("Auto-migrated MySQL table {}: added column {}", tableName, columnName);
        }
    }

    private boolean tableExists(Connection conn, String tableName) throws SQLException {
        try (PreparedStatement ps = conn.prepareStatement(CHECK_TABLE_SQL)) {
            ps.setString(1, tableName);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next() && rs.getInt(1) > 0;
            }
        }
    }

    private boolean columnExists(Connection conn, String tableName, String columnName) throws SQLException {
        try (PreparedStatement ps = conn.prepareStatement(CHECK_COLUMN_SQL)) {
            ps.setString(1, tableName);
            ps.setString(2, columnName);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next() && rs.getInt(1) > 0;
            }
        }
    }
}

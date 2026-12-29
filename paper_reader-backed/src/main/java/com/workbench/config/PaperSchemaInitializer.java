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
import java.util.HashMap;
import java.util.Map;

/**
 * 启动自动数据库增量迁移组件（严格兼容 MySQL 5.7）：
 * 1. paper_doc 补充 total_pages、used_platform_mineru；
 * 2. user_paper_rel 补充 is_completed、completed_at、reading_status、source_type、last_opened_at 并做一次性幂等回填；
 * 3. 创建高亮、AI 配置、科研小组、找回密码及私有合集/标签分类表。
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
            "    style_json    JSON         DEFAULT NULL COMMENT '可扩展样式 JSON（bg/border 等）'," +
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
            "    auto_enrich_on_shelf   TINYINT(1)   NOT NULL DEFAULT 1 COMMENT '在读书架自动预热图表增强开关(1开启/0仅打开阅读时按需增强)'," +
            "    context_window_tokens  INT          DEFAULT NULL COMMENT '生效模型上下文窗口上限(tokens)'," +
            "    context_window_source  VARCHAR(16)  DEFAULT NULL COMMENT '上下文上限来源: user/api/registry/default'," +
            "    custom_headers_json    TEXT         DEFAULT NULL COMMENT '自定义上游请求头键值对 JSON（支持 {{session_id}} 模板）'," +
            "    active_llm_profile_id  BIGINT       DEFAULT NULL COMMENT '当前激活的 user_llm_profile.id'," +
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

    private static final String CREATE_USER_COLLECTION_TABLE_SQL =
            "CREATE TABLE IF NOT EXISTS user_collection (" +
            "    id         BIGINT       NOT NULL AUTO_INCREMENT," +
            "    user_id    BIGINT       NOT NULL," +
            "    parent_id  BIGINT       DEFAULT NULL COMMENT '父合集 ID，NULL 为顶级，最多 3 层嵌套'," +
            "    name       VARCHAR(100) NOT NULL COMMENT '合集名称'," +
            "    sort_order INT          NOT NULL DEFAULT 0 COMMENT '排序序号'," +
            "    created_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP," +
            "    updated_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP," +
            "    PRIMARY KEY (id)," +
            "    KEY idx_user_parent (user_id, parent_id, sort_order)" +
            ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户私有论文合集表'";

    private static final String CREATE_USER_COLLECTION_PAPER_REL_TABLE_SQL =
            "CREATE TABLE IF NOT EXISTS user_collection_paper_rel (" +
            "    id            BIGINT       NOT NULL AUTO_INCREMENT," +
            "    user_id       BIGINT       NOT NULL," +
            "    collection_id BIGINT       NOT NULL," +
            "    paper_id      VARCHAR(128) NOT NULL," +
            "    created_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP," +
            "    PRIMARY KEY (id)," +
            "    UNIQUE KEY uk_user_col_paper (user_id, collection_id, paper_id)," +
            "    KEY idx_user_paper (user_id, paper_id)" +
            ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户合集-论文多对多关联表'";

    private static final String CREATE_USER_PAPER_TAG_TABLE_SQL =
            "CREATE TABLE IF NOT EXISTS user_paper_tag (" +
            "    id         BIGINT      NOT NULL AUTO_INCREMENT," +
            "    user_id    BIGINT      NOT NULL," +
            "    name       VARCHAR(64) NOT NULL COMMENT '标签名称'," +
            "    color      VARCHAR(16) NOT NULL DEFAULT 'amber' COMMENT '预设色: amber/blue/green/purple/rose/slate'," +
            "    created_at DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP," +
            "    updated_at DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP," +
            "    PRIMARY KEY (id)," +
            "    UNIQUE KEY uk_user_tag_name (user_id, name)" +
            ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户私有论文标签表'";

    private static final String CREATE_USER_PAPER_TAG_REL_TABLE_SQL =
            "CREATE TABLE IF NOT EXISTS user_paper_tag_rel (" +
            "    id         BIGINT       NOT NULL AUTO_INCREMENT," +
            "    user_id    BIGINT       NOT NULL," +
            "    tag_id     BIGINT       NOT NULL," +
            "    paper_id   VARCHAR(128) NOT NULL," +
            "    created_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP," +
            "    PRIMARY KEY (id)," +
            "    UNIQUE KEY uk_user_tag_paper (user_id, tag_id, paper_id)," +
            "    KEY idx_user_paper (user_id, paper_id)" +
            ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户标签-论文多对多关联表'";

    private static final String CREATE_USER_NOTE_TAG_TABLE_SQL =
            "CREATE TABLE IF NOT EXISTS user_note_tag (" +
            "    id                   BIGINT       NOT NULL AUTO_INCREMENT," +
            "    user_id              BIGINT       NOT NULL," +
            "    paper_id             VARCHAR(128) NOT NULL," +
            "    title                VARCHAR(255) NOT NULL COMMENT '精读笔记标题'," +
            "    content_md           MEDIUMTEXT   NOT NULL COMMENT 'Markdown + LaTeX 笔记正文'," +
            "    pdf_page             INT          DEFAULT NULL COMMENT '可选绑定页码（1-based），NULL 表示全篇主题笔记'," +
            "    bbox_json            JSON         DEFAULT NULL COMMENT '可选绑定区域 [x0,y0,x1,y1]（0-1000 归一化）'," +
            "    selected_text        TEXT         DEFAULT NULL COMMENT '可选关联原文摘录'," +
            "    source_refs_json     JSON         DEFAULT NULL COMMENT '弱引用来源对话数组 [{\"thread_id\":\"...\",\"message_id\":\"...\"}]'," +
            "    legacy_annotation_id VARCHAR(64)  DEFAULT NULL COMMENT '历史旧 annotation 幂等迁移标识'," +
            "    created_at           DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP," +
            "    updated_at           DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP," +
            "    PRIMARY KEY (id)," +
            "    UNIQUE KEY uk_user_legacy_ann (user_id, legacy_annotation_id)," +
            "    KEY idx_user_paper_page (user_id, paper_id, pdf_page, updated_at)" +
            ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户私有精读笔记标签表（与 AI 对话彻底解耦）'";

    private static final String CREATE_USER_LLM_PROFILE_TABLE_SQL =
            "CREATE TABLE IF NOT EXISTS user_llm_profile (" +
            "    id                    BIGINT       NOT NULL AUTO_INCREMENT," +
            "    user_id               BIGINT       NOT NULL," +
            "    display_name          VARCHAR(64)  NOT NULL COMMENT '用户自定义展示名称'," +
            "    provider_name         VARCHAR(64)  NOT NULL DEFAULT 'custom' COMMENT '预设服务商标识'," +
            "    base_url              VARCHAR(255) NOT NULL COMMENT 'OpenAI 兼容接口 Base URL'," +
            "    model_name            VARCHAR(128) NOT NULL COMMENT '目标模型名'," +
            "    api_key_encrypted     TEXT         NOT NULL COMMENT 'LLM API Key AES-256-GCM 密文'," +
            "    api_key_masked        VARCHAR(64)  DEFAULT NULL COMMENT 'LLM API Key 脱敏掩码'," +
            "    context_window_tokens INT          DEFAULT NULL COMMENT '生效模型上下文窗口上限(tokens)'," +
            "    context_window_source VARCHAR(16)  DEFAULT NULL COMMENT '上下文上限来源: user/api/registry/default'," +
            "    custom_headers_json   TEXT         DEFAULT NULL COMMENT '自定义上游请求头 JSON（支持 {{session_id}} 模板）'," +
            "    last_verified_at      DATETIME     DEFAULT NULL COMMENT '最近 LLM 连通性验证时间'," +
            "    last_test_ok          TINYINT(1)   DEFAULT NULL COMMENT '最近测试结果: 1成功/0失败/NULL未测'," +
            "    last_test_latency_ms  INT          DEFAULT NULL COMMENT '最近测试耗时(ms)'," +
            "    last_test_message     VARCHAR(255) DEFAULT NULL COMMENT '最近测试脱敏摘要'," +
            "    sort_order            INT          NOT NULL DEFAULT 0 COMMENT '排序序号'," +
            "    created_at            DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP," +
            "    updated_at            DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP," +
            "    PRIMARY KEY (id)," +
            "    KEY idx_user_sort (user_id, sort_order, id)" +
            ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户多供应商 LLM 配置档案表'";

    private static final int READING_SHELF_LIMIT = 9;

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
            boolean addedEnrichStatus = ensureColumnExists(
                    conn,
                    "paper_doc",
                    "enrich_status",
                    "ALTER TABLE paper_doc ADD COLUMN enrich_status VARCHAR(16) NOT NULL DEFAULT 'PENDING' COMMENT '视觉增强状态: PENDING/RUNNING/PARTIAL/DONE'"
            );
            ensureColumnExists(
                    conn,
                    "paper_doc",
                    "enrich_warning",
                    "ALTER TABLE paper_doc ADD COLUMN enrich_warning VARCHAR(500) DEFAULT NULL COMMENT '最近一次视觉增强诊断提示'"
            );
            ensureColumnExists(
                    conn,
                    "paper_doc",
                    "enrich_job_id",
                    "ALTER TABLE paper_doc ADD COLUMN enrich_job_id VARCHAR(64) DEFAULT NULL COMMENT '当前运行中的后台视觉增强任务 ID'"
            );
            if (addedEnrichStatus) {
                backfillLegacyReadyEnrichStatus(conn);
            }
            recoverStuckEnrichRunningRecords(conn);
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
            boolean addedReadingStatus = ensureColumnExists(
                    conn,
                    "user_paper_rel",
                    "reading_status",
                    "ALTER TABLE user_paper_rel ADD COLUMN reading_status VARCHAR(16) NOT NULL DEFAULT 'LIBRARY' COMMENT '阅读状态: READING(在读书架) / LIBRARY(论文库待读) / COMPLETED(已读完)'"
            );
            boolean addedSourceType = ensureColumnExists(
                    conn,
                    "user_paper_rel",
                    "source_type",
                    "ALTER TABLE user_paper_rel ADD COLUMN source_type VARCHAR(16) NOT NULL DEFAULT 'UPLOAD' COMMENT '入库来源: UPLOAD(本人上传) / GROUP_IMPORT(小组收藏)'"
            );
            ensureColumnExists(
                    conn,
                    "user_paper_rel",
                    "last_opened_at",
                    "ALTER TABLE user_paper_rel ADD COLUMN last_opened_at DATETIME DEFAULT NULL COMMENT '最近打开阅读器时间'"
            );
            if (addedReadingStatus) {
                backfillReadingStatus(conn);
            }
            if (addedSourceType) {
                backfillSourceType(conn);
            }
            try (Statement stmt = conn.createStatement()) {
                stmt.execute(CREATE_HIGHLIGHT_TABLE_SQL);
                stmt.execute(CREATE_USER_AI_CONFIG_TABLE_SQL);
                stmt.execute(CREATE_USER_LLM_PROFILE_TABLE_SQL);
                stmt.execute(CREATE_RESEARCH_GROUP_TABLE_SQL);
                stmt.execute(CREATE_GROUP_MEMBER_TABLE_SQL);
                stmt.execute(CREATE_GROUP_PAPER_TABLE_SQL);
                stmt.execute(CREATE_PASSWORD_RESET_CODE_TABLE_SQL);
                stmt.execute(CREATE_USER_COLLECTION_TABLE_SQL);
                stmt.execute(CREATE_USER_COLLECTION_PAPER_REL_TABLE_SQL);
                stmt.execute(CREATE_USER_PAPER_TAG_TABLE_SQL);
                stmt.execute(CREATE_USER_PAPER_TAG_REL_TABLE_SQL);
                stmt.execute(CREATE_USER_NOTE_TAG_TABLE_SQL);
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
            ensureColumnExists(
                    conn,
                    "user_pdf_highlight",
                    "style_json",
                    "ALTER TABLE user_pdf_highlight ADD COLUMN style_json JSON DEFAULT NULL COMMENT '可扩展样式 JSON（bg/border 等）'"
            );
            ensureColumnExists(
                    conn,
                    "user_ai_config",
                    "auto_enrich_on_shelf",
                    "ALTER TABLE user_ai_config ADD COLUMN auto_enrich_on_shelf TINYINT(1) NOT NULL DEFAULT 1 COMMENT '在读书架自动预热图表增强开关(1开启/0仅打开阅读时按需增强)'"
            );
            ensureColumnExists(
                    conn,
                    "user_ai_config",
                    "context_window_tokens",
                    "ALTER TABLE user_ai_config ADD COLUMN context_window_tokens INT DEFAULT NULL COMMENT '生效模型上下文窗口上限(tokens)'"
            );
            ensureColumnExists(
                    conn,
                    "user_ai_config",
                    "context_window_source",
                    "ALTER TABLE user_ai_config ADD COLUMN context_window_source VARCHAR(16) DEFAULT NULL COMMENT '上下文上限来源: user/api/registry/default'"
            );
            ensureColumnExists(
                    conn,
                    "user_ai_config",
                    "custom_headers_json",
                    "ALTER TABLE user_ai_config ADD COLUMN custom_headers_json TEXT DEFAULT NULL COMMENT '自定义上游请求头键值对 JSON（支持 {{session_id}} 模板）'"
            );
            ensureColumnExists(
                    conn,
                    "user_ai_config",
                    "active_llm_profile_id",
                    "ALTER TABLE user_ai_config ADD COLUMN active_llm_profile_id BIGINT DEFAULT NULL COMMENT '当前激活的 user_llm_profile.id'"
            );
            migrateLegacyAiConfigToProfiles(conn);
            healCustomProfilesByBaseUrl(conn);
        } catch (SQLException ex) {
            log.warn("Skipped MySQL schema auto-migration: {}", ex.getMessage());
        }
    }

    /**
     * 存量单槽位 user_ai_config 幂等迁移至多档案 user_llm_profile（仅迁移 active_llm_profile_id 为空且 LLM 字段完整的老记录）。
     */
    private void migrateLegacyAiConfigToProfiles(Connection conn) throws SQLException {
        if (!tableExists(conn, "user_ai_config") || !tableExists(conn, "user_llm_profile")) {
            return;
        }
        String selectSql =
                "SELECT id, user_id, provider_name, base_url, model_name, api_key_encrypted, api_key_masked, " +
                "context_window_tokens, context_window_source, custom_headers_json, last_verified_at " +
                "FROM user_ai_config " +
                "WHERE active_llm_profile_id IS NULL " +
                "AND api_key_encrypted IS NOT NULL AND api_key_encrypted <> '' " +
                "AND base_url IS NOT NULL AND base_url <> '' " +
                "AND model_name IS NOT NULL AND model_name <> ''";
        String countUserProfilesSql = "SELECT COUNT(*), MIN(id) FROM user_llm_profile WHERE user_id = ?";
        String insertProfileSql =
                "INSERT INTO user_llm_profile (" +
                "user_id, display_name, provider_name, base_url, model_name, api_key_encrypted, api_key_masked, " +
                "context_window_tokens, context_window_source, custom_headers_json, last_verified_at, last_test_ok, sort_order" +
                ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)";
        String updatePointerSql = "UPDATE user_ai_config SET active_llm_profile_id = ? WHERE id = ?";

        int migrated = 0;
        try (Statement stmt = conn.createStatement();
             ResultSet rs = stmt.executeQuery(selectSql);
             PreparedStatement countPs = conn.prepareStatement(countUserProfilesSql);
             PreparedStatement insertPs = conn.prepareStatement(insertProfileSql, Statement.RETURN_GENERATED_KEYS);
             PreparedStatement updatePs = conn.prepareStatement(updatePointerSql)) {
            while (rs.next()) {
                long configId = rs.getLong("id");
                long userId = rs.getLong("user_id");
                long targetProfileId = -1L;

                countPs.setLong(1, userId);
                try (ResultSet crs = countPs.executeQuery()) {
                    if (crs.next() && crs.getInt(1) > 0) {
                        targetProfileId = crs.getLong(2);
                    }
                }

                if (targetProfileId <= 0) {
                    String baseUrl = rs.getString("base_url");
                    String modelName = rs.getString("model_name");
                    String providerName = normalizeProviderByBaseUrl(rs.getString("provider_name"), baseUrl);
                    String displayName = resolveDefaultDisplayName(providerName, modelName);
                    insertPs.setLong(1, userId);
                    insertPs.setString(2, displayName);
                    insertPs.setString(3, providerName);
                    insertPs.setString(4, baseUrl);
                    insertPs.setString(5, modelName);
                    insertPs.setString(6, rs.getString("api_key_encrypted"));
                    insertPs.setString(7, rs.getString("api_key_masked"));
                    int ctxWin = rs.getInt("context_window_tokens");
                    if (rs.wasNull()) {
                        insertPs.setNull(8, java.sql.Types.INTEGER);
                    } else {
                        insertPs.setInt(8, ctxWin);
                    }
                    insertPs.setString(9, rs.getString("context_window_source"));
                    insertPs.setString(10, rs.getString("custom_headers_json"));
                    java.sql.Timestamp lastVerified = rs.getTimestamp("last_verified_at");
                    if (lastVerified == null) {
                        insertPs.setNull(11, java.sql.Types.TIMESTAMP);
                        insertPs.setNull(12, java.sql.Types.TINYINT);
                    } else {
                        insertPs.setTimestamp(11, lastVerified);
                        insertPs.setInt(12, 1);
                    }
                    insertPs.executeUpdate();
                    try (ResultSet keys = insertPs.getGeneratedKeys()) {
                        if (keys.next()) {
                            targetProfileId = keys.getLong(1);
                        }
                    }
                }

                if (targetProfileId > 0) {
                    updatePs.setLong(1, targetProfileId);
                    updatePs.setLong(2, configId);
                    updatePs.executeUpdate();
                    migrated++;
                }
            }
        }
        if (migrated > 0) {
            log.info("Migrated {} legacy user_ai_config rows to user_llm_profile", migrated);
        }
    }

    /**
     * 幂等自愈：将历史上以 provider_name='custom' 保存但 Base URL 明确指向官方服务商的档案修正为对应预设标识；
     * 若展示名仍是迁移时自动兜底的 model_name，也同步修正为更直观的服务商中文/英文名。
     */
    private void healCustomProfilesByBaseUrl(Connection conn) throws SQLException {
        if (!tableExists(conn, "user_llm_profile")) {
            return;
        }
        String selectSql =
                "SELECT id, provider_name, display_name, base_url, model_name FROM user_llm_profile " +
                "WHERE provider_name IS NULL OR provider_name = '' OR provider_name = 'custom'";
        String updateSql = "UPDATE user_llm_profile SET provider_name = ?, display_name = ? WHERE id = ?";
        int healed = 0;
        try (Statement stmt = conn.createStatement();
             ResultSet rs = stmt.executeQuery(selectSql);
             PreparedStatement ps = conn.prepareStatement(updateSql)) {
            while (rs.next()) {
                long id = rs.getLong("id");
                String rawProvider = rs.getString("provider_name");
                String displayName = rs.getString("display_name");
                String baseUrl = rs.getString("base_url");
                String modelName = rs.getString("model_name");
                String inferred = normalizeProviderByBaseUrl(rawProvider, baseUrl);
                if ("custom".equals(inferred)) {
                    continue;
                }
                String nextDisplayName = displayName;
                if (displayName == null || displayName.trim().isEmpty()
                        || (modelName != null && displayName.trim().equals(modelName.trim()))) {
                    nextDisplayName = resolveDefaultDisplayName(inferred, modelName);
                }
                ps.setString(1, inferred);
                ps.setString(2, nextDisplayName);
                ps.setLong(3, id);
                ps.addBatch();
                healed++;
            }
            if (healed > 0) {
                ps.executeBatch();
                log.info("Healed {} custom user_llm_profile rows to known providers by base_url", healed);
            }
        }
    }

    private String normalizeProviderByBaseUrl(String providerName, String baseUrl) {
        String cleaned = providerName != null ? providerName.trim().toLowerCase() : "";
        if (!cleaned.isEmpty() && !"custom".equals(cleaned)) {
            return cleaned;
        }
        String url = baseUrl != null ? baseUrl.trim().toLowerCase() : "";
        if (url.contains("api.commandcode.ai")) {
            return "commandcode";
        }
        if (url.contains("dashscope.aliyuncs.com")) {
            return "aliyun-bailian";
        }
        if (url.contains("api.deepseek.com")) {
            return "deepseek";
        }
        if (url.contains("api.siliconflow.cn") || url.contains("api.siliconflow.com")) {
            return "siliconflow";
        }
        if (url.contains("api.openai.com")) {
            return "openai";
        }
        if (url.contains("openrouter.ai")) {
            return "openrouter";
        }
        return "custom";
    }

    private String resolveDefaultDisplayName(String providerName, String modelName) {
        String key = providerName != null ? providerName.trim().toLowerCase() : "custom";
        if ("aliyun-bailian".equals(key)) {
            return "阿里云百炼";
        }
        if ("deepseek".equals(key)) {
            return "DeepSeek";
        }
        if ("openai".equals(key)) {
            return "OpenAI";
        }
        if ("siliconflow".equals(key)) {
            return "硅基流动";
        }
        if ("commandcode".equals(key)) {
            return "Command Code";
        }
        if ("openrouter".equals(key)) {
            return "OpenRouter";
        }
        if (modelName != null && !modelName.trim().isEmpty()) {
            String trimmed = modelName.trim();
            return trimmed.length() <= 64 ? trimmed : trimmed.substring(0, 64);
        }
        return "默认供应商";
    }

    /**
     * 存量已 READY 老论文一次性幂等迁移：默认将 enrich_status 置为 DONE，避免升级后对历史论文重复补跑。
     */
    private void backfillLegacyReadyEnrichStatus(Connection conn) throws SQLException {
        if (!tableExists(conn, "paper_doc")) {
            return;
        }
        String sql = "UPDATE paper_doc SET enrich_status = 'DONE' WHERE parse_status = 'READY'";
        try (Statement stmt = conn.createStatement()) {
            int updated = stmt.executeUpdate(sql);
            log.info("Backfilled paper_doc.enrich_status='DONE' for {} legacy READY rows", updated);
        }
    }

    /**
     * 每次启动幂等自愈：将上次停机/重启残留的 RUNNING 僵尸增强记录重置回 PENDING 并清空 enrich_job_id。
     */
    private void recoverStuckEnrichRunningRecords(Connection conn) throws SQLException {
        if (!tableExists(conn, "paper_doc") || !columnExists(conn, "paper_doc", "enrich_status")) {
            return;
        }
        String sql = "UPDATE paper_doc SET enrich_status = 'PENDING', enrich_job_id = NULL " +
                "WHERE parse_status = 'READY' AND enrich_status = 'RUNNING'";
        try (Statement stmt = conn.createStatement()) {
            int recovered = stmt.executeUpdate(sql);
            if (recovered > 0) {
                log.info("Recovered {} stuck RUNNING paper_doc.enrich_status rows back to PENDING", recovered);
            }
        }
    }

    /**
     * 存量数据一次性幂等回填 reading_status（兼容 MySQL 5.7，不依赖窗口函数）：
     * is_completed = 1 -> COMPLETED；其余未读完按每用户 updated_at 降序前 9 篇 -> READING，超出 -> LIBRARY。
     */
    private void backfillReadingStatus(Connection conn) throws SQLException {
        String selectSql =
                "SELECT id, user_id, is_completed FROM user_paper_rel " +
                "ORDER BY user_id ASC, updated_at DESC, id DESC";
        String updateSql = "UPDATE user_paper_rel SET reading_status = ? WHERE id = ?";
        Map<Long, Integer> userReadingCounts = new HashMap<>();
        int updated = 0;

        try (Statement stmt = conn.createStatement();
             ResultSet rs = stmt.executeQuery(selectSql);
             PreparedStatement ps = conn.prepareStatement(updateSql)) {
            while (rs.next()) {
                long id = rs.getLong("id");
                long userId = rs.getLong("user_id");
                boolean isCompleted = rs.getInt("is_completed") == 1;
                String status;
                if (isCompleted) {
                    status = "COMPLETED";
                } else {
                    int current = userReadingCounts.getOrDefault(userId, 0);
                    if (current < READING_SHELF_LIMIT) {
                        status = "READING";
                        userReadingCounts.put(userId, current + 1);
                    } else {
                        status = "LIBRARY";
                    }
                }
                ps.setString(1, status);
                ps.setLong(2, id);
                ps.addBatch();
                updated++;
                if (updated % 500 == 0) {
                    ps.executeBatch();
                }
            }
            if (updated % 500 != 0) {
                ps.executeBatch();
            }
        }
        log.info("Backfilled user_paper_rel.reading_status for {} rows", updated);
    }

    /**
     * 存量数据一次性幂等回填 source_type：
     * paper_doc.created_by == user_paper_rel.user_id 置为 UPLOAD，否则置为 GROUP_IMPORT。
     */
    private void backfillSourceType(Connection conn) throws SQLException {
        if (!tableExists(conn, "paper_doc")) {
            return;
        }
        String sql =
                "UPDATE user_paper_rel r " +
                "INNER JOIN paper_doc d ON d.paper_id = r.paper_id " +
                "SET r.source_type = CASE WHEN d.created_by = r.user_id THEN 'UPLOAD' ELSE 'GROUP_IMPORT' END";
        try (Statement stmt = conn.createStatement()) {
            int updated = stmt.executeUpdate(sql);
            log.info("Backfilled user_paper_rel.source_type for {} rows", updated);
        }
    }

    private boolean ensureColumnExists(Connection conn,
                                       String tableName,
                                       String columnName,
                                       String alterSql) throws SQLException {
        if (!tableExists(conn, tableName)) {
            return false;
        }
        if (!columnExists(conn, tableName, columnName)) {
            try (Statement stmt = conn.createStatement()) {
                stmt.execute(alterSql);
            }
            log.info("Auto-migrated MySQL table {}: added column {}", tableName, columnName);
            return true;
        }
        return false;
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

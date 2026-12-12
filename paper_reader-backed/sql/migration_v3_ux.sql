-- 增量迁移脚本 v3（严格兼容 MySQL 5.7.36）：UX 第二波（PDF 异步入库任务追踪 + 文档标签笔记）
-- 适用于已执行过 v1/v2 建表脚本的数据库实例

USE paper_workbench;

-- 1. paper_doc 增加 Python 异步入库任务 ID
ALTER TABLE paper_doc
    ADD COLUMN ingest_job_id VARCHAR(64) DEFAULT NULL COMMENT 'Python 异步入库任务 ID' AFTER error_message;

-- 2. user_annotation_acl 增加用户自定义标签笔记
ALTER TABLE user_annotation_acl
    ADD COLUMN note TEXT DEFAULT NULL COMMENT '用户自定义标签笔记' AFTER title;

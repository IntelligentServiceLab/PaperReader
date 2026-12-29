package com.workbench.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/**
 * 用户私有精读笔记标签表 user_note_tag 实体（与 AI 对话彻底解耦）。
 */
@Data
@TableName("user_note_tag")
public class UserNoteTag {

    @TableId(type = IdType.AUTO)
    private Long id;

    private Long userId;

    private String paperId;

    private String title;

    private String contentMd;

    /** 可选绑定页码（1-based），NULL 表示全篇主题精读笔记。 */
    private Integer pdfPage;

    /** 可选绑定区域 JSON：[x0, y0, x1, y1]（0-1000 归一化）。 */
    private String bboxJson;

    /** 可选关联原文摘录。 */
    private String selectedText;

    /** 弱引用来源对话 JSON 数组：[{"thread_id":"...","message_id":"..."}]。 */
    private String sourceRefsJson;

    /** 历史旧 annotation 幂等迁移标识（NULL 不参与唯一冲突）。 */
    private String legacyAnnotationId;

    private LocalDateTime createdAt;

    private LocalDateTime updatedAt;
}

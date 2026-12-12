package com.workbench.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/**
 * 用户-文档标签/会话权限隔离表 user_annotation_acl 实体。
 */
@Data
@TableName("user_annotation_acl")
public class UserAnnotationAcl {

    @TableId(type = IdType.AUTO)
    private Long id;

    private Long userId;

    private String paperId;

    private String threadId;

    private String annotationId;

    private Integer pdfPage;

    private String bboxJson;

    private String title;

    private String note;

    private LocalDateTime createdAt;

    private LocalDateTime updatedAt;
}

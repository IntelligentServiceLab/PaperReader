package com.workbench.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/**
 * 用户-论文归属与阅读进度表 user_paper_rel 实体。
 */
@Data
@TableName("user_paper_rel")
public class UserPaperRel {

    @TableId(type = IdType.AUTO)
    private Long id;

    private Long userId;

    private String paperId;

    private String aliasTitle;

    private Integer lastPage;

    private String readingStatus;

    private String sourceType;

    private Boolean isCompleted;

    private LocalDateTime completedAt;

    private LocalDateTime lastOpenedAt;

    private LocalDateTime createdAt;

    private LocalDateTime updatedAt;
}

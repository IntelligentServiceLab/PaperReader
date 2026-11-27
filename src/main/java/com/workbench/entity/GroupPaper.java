package com.workbench.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/**
 * 小组共享论文与推荐导读表 group_paper 实体。
 */
@Data
@TableName("group_paper")
public class GroupPaper {

    @TableId(type = IdType.AUTO)
    private Long id;

    private Long groupId;

    private String paperId;

    private Long sharedByUserId;

    private Boolean isRecommended;

    private String recommendedUserIdsJson;

    private String guideNote;

    private LocalDateTime createdAt;

    private LocalDateTime updatedAt;
}

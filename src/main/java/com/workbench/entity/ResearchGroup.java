package com.workbench.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/**
 * 科研小组主表 research_group 实体。
 */
@Data
@TableName("research_group")
public class ResearchGroup {

    @TableId(type = IdType.AUTO)
    private Long id;

    private String groupCode;

    private String name;

    private String description;

    private String joinPasswordHash;

    private Long leaderUserId;

    private LocalDateTime createdAt;

    private LocalDateTime updatedAt;
}

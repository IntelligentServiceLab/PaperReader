package com.workbench.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/**
 * 用户论文标签与论文多对多关联表 user_paper_tag_rel 实体。
 */
@Data
@TableName("user_paper_tag_rel")
public class UserPaperTagRel {

    @TableId(type = IdType.AUTO)
    private Long id;

    private Long userId;

    private Long tagId;

    private String paperId;

    private LocalDateTime createdAt;
}

package com.workbench.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/**
 * 用户合集与论文多对多关联表 user_collection_paper_rel 实体。
 */
@Data
@TableName("user_collection_paper_rel")
public class UserCollectionPaperRel {

    @TableId(type = IdType.AUTO)
    private Long id;

    private Long userId;

    private Long collectionId;

    private String paperId;

    private LocalDateTime createdAt;
}

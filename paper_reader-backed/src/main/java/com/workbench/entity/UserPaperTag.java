package com.workbench.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/**
 * 用户私有论文标签表 user_paper_tag 实体。
 */
@Data
@TableName("user_paper_tag")
public class UserPaperTag {

    @TableId(type = IdType.AUTO)
    private Long id;

    private Long userId;

    private String name;

    /** 预设色: amber / blue / green / purple / rose / slate。 */
    private String color;

    private LocalDateTime createdAt;

    private LocalDateTime updatedAt;
}

package com.workbench.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/**
 * 用户私有论文合集/文件夹表 user_collection 实体。
 */
@Data
@TableName("user_collection")
public class UserCollection {

    @TableId(type = IdType.AUTO)
    private Long id;

    private Long userId;

    /** 父合集 ID，NULL 为顶级合集，最多支持 3 层嵌套。 */
    private Long parentId;

    private String name;

    private Integer sortOrder;

    private LocalDateTime createdAt;

    private LocalDateTime updatedAt;
}

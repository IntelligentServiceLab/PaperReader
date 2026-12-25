package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

import javax.validation.constraints.Size;

/**
 * 更新论文合集（重命名 / 调整父级 / 排序）请求。
 */
@Data
public class UpdateCollectionRequest {

    @Size(max = 100, message = "合集名称不能超过 100 个字符")
    private String name;

    /** 父合集 ID；传 0 或配合 move_to_root=true 表示移至顶级。 */
    @JsonProperty("parent_id")
    @JsonAlias("parentId")
    private Long parentId;

    @JsonProperty("move_to_root")
    @JsonAlias("moveToRoot")
    private Boolean moveToRoot;

    @JsonProperty("sort_order")
    @JsonAlias("sortOrder")
    private Integer sortOrder;
}

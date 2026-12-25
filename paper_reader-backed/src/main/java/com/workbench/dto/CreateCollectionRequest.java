package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

import javax.validation.constraints.NotBlank;
import javax.validation.constraints.Size;

/**
 * 新建论文合集请求。
 */
@Data
public class CreateCollectionRequest {

    @NotBlank(message = "合集名称不能为空")
    @Size(max = 100, message = "合集名称不能超过 100 个字符")
    private String name;

    @JsonProperty("parent_id")
    @JsonAlias("parentId")
    private Long parentId;

    @JsonProperty("sort_order")
    @JsonAlias("sortOrder")
    private Integer sortOrder;
}

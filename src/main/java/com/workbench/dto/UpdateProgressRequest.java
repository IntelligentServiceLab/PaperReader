package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

import javax.validation.constraints.Min;
import javax.validation.constraints.NotNull;

/**
 * 保存阅读页码与可选总页数同步请求。
 */
@Data
public class UpdateProgressRequest {

    @NotNull(message = "last_page 不能为空")
    @Min(value = 1, message = "last_page 必须大于等于 1")
    @JsonProperty("last_page")
    @JsonAlias("lastPage")
    private Integer lastPage;

    @Min(value = 1, message = "total_pages 必须大于等于 1")
    @JsonProperty("total_pages")
    @JsonAlias("totalPages")
    private Integer totalPages;
}

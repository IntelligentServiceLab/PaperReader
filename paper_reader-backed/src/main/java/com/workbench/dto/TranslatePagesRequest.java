package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import lombok.Data;

import javax.validation.constraints.NotEmpty;
import java.util.List;

/**
 * 按页按需翻译请求体（P0 高优先级，与 Python TranslatePagesRequest 对齐）。
 */
@Data
@JsonInclude(JsonInclude.Include.NON_NULL)
public class TranslatePagesRequest {

    @NotEmpty(message = "pages 不能为空")
    private List<Integer> pages;

    private String lang = "zh-CN";
}

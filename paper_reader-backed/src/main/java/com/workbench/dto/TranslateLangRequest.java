package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import lombok.Data;

/**
 * 全篇翻译、取消或单块重试的目标语种请求体（与 Python TranslateLangRequest 对齐）。
 */
@Data
@JsonInclude(JsonInclude.Include.NON_NULL)
public class TranslateLangRequest {

    private String lang = "zh-CN";

    /** 单块重试专用：为 true 时允许用户按需强制翻译默认跳过的 code 块。 */
    private Boolean force;
}

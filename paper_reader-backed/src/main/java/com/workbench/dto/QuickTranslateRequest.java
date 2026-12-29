package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

import javax.validation.constraints.NotBlank;
import javax.validation.constraints.Size;

/**
 * 无状态轻量划词快译请求体。
 */
@Data
@JsonInclude(JsonInclude.Include.NON_NULL)
public class QuickTranslateRequest {

    @NotBlank(message = "待翻译文本不能为空")
    @Size(max = 4000, message = "单次快译文本不能超过 4000 个字符")
    private String text;

    @JsonProperty("target_lang")
    @JsonAlias("targetLang")
    @Size(max = 32, message = "目标语种长度不能超过 32 个字符")
    private String targetLang = "zh-CN";

    @JsonProperty("context_hint")
    @JsonAlias("contextHint")
    @Size(max = 300, message = "语境提示不能超过 300 个字符")
    private String contextHint;
}

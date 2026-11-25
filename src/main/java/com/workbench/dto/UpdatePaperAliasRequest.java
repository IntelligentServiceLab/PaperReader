package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

import javax.validation.constraints.Size;

/**
 * 论文个人元数据局部更新请求（重命名别名、标记/取消已读完）。
 */
@Data
public class UpdatePaperAliasRequest {

    @Size(max = 255, message = "论文别名长度不能超过 255 个字符")
    @JsonProperty("alias_title")
    @JsonAlias("aliasTitle")
    private String aliasTitle;

    @JsonProperty("is_completed")
    @JsonAlias("isCompleted")
    private Boolean isCompleted;
}

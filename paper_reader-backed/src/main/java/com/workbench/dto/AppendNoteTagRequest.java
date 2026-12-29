package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

import javax.validation.Valid;
import javax.validation.constraints.NotBlank;
import javax.validation.constraints.Size;

/**
 * 追加内容到已有精读笔记请求 DTO（后端执行幂等去重、分隔符拼接与 5 万字上限拦截）。
 */
@Data
public class AppendNoteTagRequest {

    @NotBlank(message = "待追加内容不能为空")
    @Size(max = 30000, message = "单次追加内容不能超过 30,000 个字符")
    @JsonProperty("incoming_content")
    @JsonAlias({"incomingContent", "content"})
    private String incomingContent;

    @Valid
    @JsonProperty("source_ref")
    @JsonAlias("sourceRef")
    private NoteTagSourceRefDto sourceRef;
}

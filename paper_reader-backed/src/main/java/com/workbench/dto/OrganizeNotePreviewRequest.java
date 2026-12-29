package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

import javax.validation.constraints.NotBlank;
import javax.validation.constraints.Size;

/**
 * 精读笔记 AI 梳理预览请求 DTO（纯预览，绝不直接改写 user_note_tag）。
 */
@Data
@JsonInclude(JsonInclude.Include.NON_NULL)
public class OrganizeNotePreviewRequest {

    /** 可选目标精读笔记 ID；传入时校验归属并默认读取其正文作为 existing_note。 */
    @JsonProperty("note_tag_id")
    @JsonAlias("noteTagId")
    private Long noteTagId;

    @JsonProperty("existing_note")
    @JsonAlias("existingNote")
    @Size(max = 50000, message = "原笔记长度不能超过 50,000 个字符")
    private String existingNote;

    @NotBlank(message = "待整理的新内容不能为空")
    @Size(max = 30000, message = "待整理的新内容不能超过 30,000 个字符")
    @JsonProperty("incoming_content")
    @JsonAlias("incomingContent")
    private String incomingContent;

    @JsonProperty("question_context")
    @JsonAlias("questionContext")
    @Size(max = 2000, message = "来源提问语境不能超过 2,000 个字符")
    private String questionContext;

    @Size(max = 32, message = "整理模式标识非法")
    private String mode = "merge_dedup";

    @JsonProperty("custom_instruction")
    @JsonAlias("customInstruction")
    @Size(max = 300, message = "补充指令不能超过 300 个字符")
    private String customInstruction;
}

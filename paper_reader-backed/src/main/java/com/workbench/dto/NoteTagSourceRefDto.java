package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import javax.validation.constraints.Size;

/**
 * 精读笔记来源对话弱引用 DTO（删对话不毁笔记，仅用于在仍在列表时展示「回看原对话」）。
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
@JsonInclude(JsonInclude.Include.NON_NULL)
public class NoteTagSourceRefDto {

    @JsonProperty("thread_id")
    @JsonAlias("threadId")
    @Size(max = 128, message = "thread_id 长度不能超过 128 个字符")
    private String threadId;

    @JsonProperty("message_id")
    @JsonAlias("messageId")
    @Size(max = 128, message = "message_id 长度不能超过 128 个字符")
    private String messageId;
}

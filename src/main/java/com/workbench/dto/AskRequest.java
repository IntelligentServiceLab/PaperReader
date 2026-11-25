package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

import javax.validation.Valid;
import javax.validation.constraints.Max;
import javax.validation.constraints.Min;
import javax.validation.constraints.NotBlank;

/**
 * 多模态科研问答请求体（与 Python AskRequest 100% 字段对齐）。
 */
@Data
@JsonInclude(JsonInclude.Include.NON_NULL)
public class AskRequest {

    @NotBlank(message = "question 不能为空")
    private String question;

    @Valid
    private RegionPayloadDto region;

    @JsonProperty("selected_text")
    @JsonAlias("selectedText")
    private String selectedText = "";

    private String note = "";

    @JsonProperty("annotation_id")
    @JsonAlias("annotationId")
    private String annotationId;

    @JsonProperty("thread_id")
    @JsonAlias("threadId")
    private String threadId;

    @Min(value = 1, message = "max_steps 需在 1 到 20 之间")
    @Max(value = 20, message = "max_steps 需在 1 到 20 之间")
    @JsonProperty("max_steps")
    @JsonAlias("maxSteps")
    private Integer maxSteps;

    @Min(value = 0, message = "max_images 需在 0 到 20 之间")
    @Max(value = 20, message = "max_images 需在 0 到 20 之间")
    @JsonProperty("max_images")
    @JsonAlias("maxImages")
    private Integer maxImages;

    @Min(value = 0, message = "max_parents 需在 0 到 20 之间")
    @Max(value = 20, message = "max_parents 需在 0 到 20 之间")
    @JsonProperty("max_parents")
    @JsonAlias("maxParents")
    private Integer maxParents;

    @Min(value = 1, message = "max_tool_calls 需在 1 到 50 之间")
    @Max(value = 50, message = "max_tool_calls 需在 1 到 50 之间")
    @JsonProperty("max_tool_calls")
    @JsonAlias("maxToolCalls")
    private Integer maxToolCalls;
}

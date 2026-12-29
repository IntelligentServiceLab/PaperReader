package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

import javax.validation.Valid;
import javax.validation.constraints.Max;
import javax.validation.constraints.Min;
import javax.validation.constraints.NotBlank;
import javax.validation.constraints.Size;
import java.util.List;

/**
 * 多模态科研问答请求体（与 Python AskRequest 100% 字段对齐）。
 */
@Data
@JsonInclude(JsonInclude.Include.NON_NULL)
public class AskRequest {

    /** 用户上传图片载荷（Base64 Data URL）。 */
    @Data
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public static class UserImageDto {

        @NotBlank(message = "图片数据不能为空")
        @JsonProperty("data_url")
        @JsonAlias("dataUrl")
        private String dataUrl;

        private String name;
    }

    /** 前端按选区重渲染裁剪的独立图像载荷（与 images 正交，不占 3 张贴图配额）。 */
    @Data
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public static class RegionCropsDto {

        @Valid
        private UserImageDto focus;

        @Valid
        private UserImageDto context;
    }

    /** 提问文本；当附带 images 或 region_crops 时允许为空。 */
    private String question;

    @Valid
    @Size(max = 3, message = "单次最多上传 3 张图片")
    private List<UserImageDto> images;

    @Valid
    private RegionPayloadDto region;

    @Valid
    @JsonProperty("region_crops")
    @JsonAlias("regionCrops")
    private RegionCropsDto regionCrops;

    @JsonProperty("selected_text")
    @JsonAlias("selectedText")
    private String selectedText = "";

    private String note = "";

    /** 默认保兼容；新统一对话前端显式传 false，选区提问走统一 Thread 不再自动钉永久标签框。 */
    @JsonProperty("pin_annotation")
    @JsonAlias("pinAnnotation")
    private Boolean pinAnnotation;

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

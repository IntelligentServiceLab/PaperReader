package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

import javax.validation.Valid;
import javax.validation.constraints.Max;
import javax.validation.constraints.Min;
import javax.validation.constraints.NotBlank;
import javax.validation.constraints.NotNull;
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

    /** 单个多选区联合提问附件 DTO（A45：支持最多 4 个选区、其中最多 3 张局部裁图）。 */
    @Data
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public static class RegionAttachmentDto {

        @NotNull(message = "选区页码不能为空")
        @Min(value = 1, message = "选区页码必须从 1 开始")
        @JsonProperty("pdf_page")
        @JsonAlias("pdfPage")
        private Integer pdfPage;

        @NotNull(message = "选区坐标不能为空")
        @Size(min = 4, max = 4, message = "选区坐标必须包含 4 个数值")
        private List<Double> bbox;

        @JsonProperty("selected_text")
        @JsonAlias("selectedText")
        private String selectedText = "";

        @Valid
        @JsonProperty("crop_focus")
        @JsonAlias("cropFocus")
        private UserImageDto cropFocus;
    }

    /** 提问文本；当附带 images、region_crops 或 regions 时允许为空。 */
    private String question;

    @Valid
    @Size(max = 3, message = "单次最多上传 3 张图片")
    private List<UserImageDto> images;

    @Valid
    private RegionPayloadDto region;

    /** 多选区联合提问数组（与旧单数 region 并存保持 100% 向后兼容）。 */
    @Valid
    @Size(max = 4, message = "单次提问最多同时附加 4 个选区")
    private List<RegionAttachmentDto> regions;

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

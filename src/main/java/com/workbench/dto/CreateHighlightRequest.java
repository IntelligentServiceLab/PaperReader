package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

import javax.validation.constraints.Min;
import javax.validation.constraints.NotBlank;
import javax.validation.constraints.NotEmpty;
import javax.validation.constraints.NotNull;
import java.util.List;

/**
 * 创建多色荧光高亮或自由文字框请求。
 */
@Data
public class CreateHighlightRequest {

    @NotNull(message = "pdf_page 不能为空")
    @Min(value = 1, message = "pdf_page 必须大于等于 1")
    @JsonProperty("pdf_page")
    @JsonAlias("pdfPage")
    private Integer pdfPage;

    @JsonProperty("kind")
    private String kind;

    @NotEmpty(message = "rects 不能为空")
    private List<List<Double>> rects;

    private String color;

    @JsonProperty("font_size")
    @JsonAlias("fontSize")
    private Integer fontSize;

    @NotBlank(message = "selected_text 不能为空")
    @JsonProperty("selected_text")
    @JsonAlias("selectedText")
    private String selectedText;

    private String comment;
}

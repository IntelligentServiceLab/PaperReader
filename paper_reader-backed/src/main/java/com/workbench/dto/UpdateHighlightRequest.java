package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

import java.util.List;

/**
 * 更新高亮或自由文字框请求（支持局部更新）。
 */
@Data
public class UpdateHighlightRequest {

    private String color;

    private String comment;

    @JsonProperty("selected_text")
    @JsonAlias("selectedText")
    private String selectedText;

    @JsonProperty("rects")
    private List<List<Double>> rects;

    @JsonProperty("font_size")
    @JsonAlias("fontSize")
    private Integer fontSize;
}

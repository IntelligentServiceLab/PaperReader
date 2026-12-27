package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

import java.util.List;
import java.util.Map;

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

    /** 可扩展展示样式（局部更新：省略保持不变，传对象按白名单校验覆写）。 */
    @JsonProperty("style")
    private Map<String, Object> style;
}

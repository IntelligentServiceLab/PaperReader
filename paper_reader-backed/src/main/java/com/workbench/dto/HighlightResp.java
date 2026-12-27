package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;

/**
 * PDF 多色荧光高亮 / 自由文字框响应 DTO。
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class HighlightResp {

    private Long id;

    @JsonProperty("paper_id")
    private String paperId;

    @JsonProperty("pdf_page")
    private Integer pdfPage;

    @JsonProperty("kind")
    private String kind;

    private List<List<Double>> rects;

    private String color;

    @JsonProperty("font_size")
    private Integer fontSize;

    @JsonProperty("style")
    private Map<String, Object> style;

    @JsonProperty("selected_text")
    private String selectedText;

    private String comment;

    @JsonProperty("created_at")
    private LocalDateTime createdAt;

    @JsonProperty("updated_at")
    private LocalDateTime updatedAt;
}

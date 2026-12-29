package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.LocalDateTime;
import java.util.List;

/**
 * 精读笔记响应 DTO。
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class NoteTagResp {

    private Long id;

    @JsonProperty("paper_id")
    private String paperId;

    private String title;

    @JsonProperty("content_md")
    private String contentMd;

    @JsonProperty("pdf_page")
    private Integer pdfPage;

    private List<Double> bbox;

    @JsonProperty("selected_text")
    private String selectedText;

    @JsonProperty("source_refs")
    private List<NoteTagSourceRefDto> sourceRefs;

    @JsonProperty("legacy_annotation_id")
    private String legacyAnnotationId;

    /** 追加接口专用的幂等去重提示（仅 /append 响应返回）。 */
    private Boolean duplicate;

    @JsonProperty("created_at")
    private LocalDateTime createdAt;

    @JsonProperty("updated_at")
    private LocalDateTime updatedAt;
}

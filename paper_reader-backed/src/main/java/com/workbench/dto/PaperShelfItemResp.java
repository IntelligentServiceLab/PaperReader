package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.LocalDateTime;
import java.util.List;

/**
 * 书架/论文库论文条目响应。
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class PaperShelfItemResp {

    @JsonProperty("paper_id")
    private String paperId;

    private String title;

    @JsonProperty("original_title")
    private String originalTitle;

    @JsonProperty("alias_title")
    private String aliasTitle;

    @JsonProperty("file_name")
    private String fileName;

    @JsonProperty("file_size_bytes")
    private Long fileSizeBytes;

    @JsonProperty("total_pages")
    private Integer totalPages;

    @JsonProperty("parse_status")
    private String parseStatus;

    @JsonProperty("error_message")
    private String errorMessage;

    @JsonProperty("last_page")
    private Integer lastPage;

    @JsonProperty("reading_status")
    private String readingStatus;

    @JsonProperty("source_type")
    private String sourceType;

    @JsonProperty("last_opened_at")
    private LocalDateTime lastOpenedAt;

    @JsonProperty("collection_ids")
    private List<Long> collectionIds;

    @JsonProperty("tag_ids")
    private List<Long> tagIds;

    @JsonProperty("is_completed")
    private Boolean isCompleted;

    @JsonProperty("completed_at")
    private LocalDateTime completedAt;

    @JsonProperty("annotation_count")
    private Long annotationCount;

    @JsonProperty("thread_count")
    private Long threadCount;

    @JsonProperty("created_at")
    private LocalDateTime createdAt;

    @JsonProperty("updated_at")
    private LocalDateTime updatedAt;
}

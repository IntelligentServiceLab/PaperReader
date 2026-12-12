package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.LocalDateTime;
import java.util.List;

/**
 * 小组共享论文条目响应（包含推荐范围、导读笔记与组内已读名单）。
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class GroupPaperResp {

    @JsonProperty("paper_id")
    private String paperId;

    private String title;

    @JsonProperty("original_title")
    private String originalTitle;

    @JsonProperty("file_name")
    private String fileName;

    @JsonProperty("file_size_bytes")
    private Long fileSizeBytes;

    @JsonProperty("total_pages")
    private Integer totalPages;

    @JsonProperty("parse_status")
    private String parseStatus;

    @JsonProperty("shared_by_user_id")
    private Long sharedByUserId;

    @JsonProperty("shared_by_username")
    private String sharedByUsername;

    @JsonProperty("is_recommended")
    private boolean isRecommended;

    @JsonProperty("recommend_scope")
    private String recommendScope;

    @JsonProperty("recommended_members")
    private List<GroupSimpleUserResp> recommendedMembers;

    @JsonProperty("recommended_to_me")
    private boolean recommendedToMe;

    @JsonProperty("guide_note")
    private String guideNote;

    @JsonProperty("created_at")
    private LocalDateTime createdAt;

    @JsonProperty("updated_at")
    private LocalDateTime updatedAt;

    @JsonProperty("completed_readers")
    private List<GroupCompletedReaderResp> completedReaders;

    @JsonProperty("my_completed")
    private boolean myCompleted;

    @JsonProperty("in_my_shelf")
    private Boolean inMyShelf;
}

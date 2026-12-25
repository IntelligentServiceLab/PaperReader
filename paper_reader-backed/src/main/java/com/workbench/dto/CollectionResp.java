package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.LocalDateTime;

/**
 * 用户论文合集响应。
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class CollectionResp {

    private Long id;

    @JsonProperty("parent_id")
    private Long parentId;

    private String name;

    @JsonProperty("sort_order")
    private Integer sortOrder;

    @JsonProperty("paper_count")
    private Long paperCount;

    @JsonProperty("created_at")
    private LocalDateTime createdAt;

    @JsonProperty("updated_at")
    private LocalDateTime updatedAt;
}

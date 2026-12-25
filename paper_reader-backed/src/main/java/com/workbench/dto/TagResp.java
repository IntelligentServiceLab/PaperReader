package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.LocalDateTime;

/**
 * 用户论文标签响应。
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class TagResp {

    private Long id;

    private String name;

    private String color;

    @JsonProperty("paper_count")
    private Long paperCount;

    @JsonProperty("created_at")
    private LocalDateTime createdAt;

    @JsonProperty("updated_at")
    private LocalDateTime updatedAt;
}

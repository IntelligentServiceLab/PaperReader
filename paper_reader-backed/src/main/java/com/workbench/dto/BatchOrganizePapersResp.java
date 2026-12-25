package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.List;

/**
 * 批量整理文献响应。
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class BatchOrganizePapersResp {

    @JsonProperty("updated_count")
    private int updatedCount;

    @JsonProperty("reading_count")
    private int readingCount;

    @JsonProperty("demoted_paper_ids")
    private List<String> demotedPaperIds;
}

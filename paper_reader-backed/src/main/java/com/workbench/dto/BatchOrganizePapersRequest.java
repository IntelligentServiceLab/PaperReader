package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

import javax.validation.constraints.NotEmpty;
import javax.validation.constraints.Size;
import java.util.List;

/**
 * 批量整理文献请求（单事务原子执行，单次上限 100 篇）。
 */
@Data
public class BatchOrganizePapersRequest {

    @NotEmpty(message = "paper_ids 不能为空")
    @Size(max = 100, message = "单次最多批量整理 100 篇论文")
    @JsonProperty("paper_ids")
    @JsonAlias("paperIds")
    private List<String> paperIds;

    @JsonProperty("reading_status")
    @JsonAlias("readingStatus")
    private String readingStatus;

    @JsonProperty("add_collection_ids")
    @JsonAlias("addCollectionIds")
    private List<Long> addCollectionIds;

    @JsonProperty("remove_collection_ids")
    @JsonAlias("removeCollectionIds")
    private List<Long> removeCollectionIds;

    @JsonProperty("add_tag_ids")
    @JsonAlias("addTagIds")
    private List<Long> addTagIds;

    @JsonProperty("remove_tag_ids")
    @JsonAlias("removeTagIds")
    private List<Long> removeTagIds;
}

package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

import java.util.List;

/**
 * 覆盖设置单篇论文所属标签 IDs 请求。
 */
@Data
public class SetPaperTagsRequest {

    @JsonProperty("tag_ids")
    @JsonAlias("tagIds")
    private List<Long> tagIds;
}

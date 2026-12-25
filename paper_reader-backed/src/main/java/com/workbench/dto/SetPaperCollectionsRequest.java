package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

import java.util.List;

/**
 * 覆盖设置单篇论文所属合集 IDs 请求。
 */
@Data
public class SetPaperCollectionsRequest {

    @JsonProperty("collection_ids")
    @JsonAlias("collectionIds")
    private List<Long> collectionIds;
}

package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

import javax.validation.constraints.NotEmpty;
import javax.validation.constraints.Size;
import java.util.List;

/**
 * 将个人书架多篇论文批量共享到小组请求。
 */
@Data
public class BatchShareGroupPapersRequest {

    @JsonProperty("paper_ids")
    @JsonAlias("paperIds")
    @NotEmpty(message = "paper_ids 不能为空")
    @Size(max = 50, message = "单次最多批量共享 50 篇论文")
    private List<String> paperIds;

    @JsonProperty("is_recommended")
    @JsonAlias("isRecommended")
    private Boolean isRecommended;

    @JsonProperty("recommended_user_ids")
    @JsonAlias("recommendedUserIds")
    private List<Long> recommendedUserIds;

    @JsonProperty("guide_note")
    @JsonAlias("guideNote")
    @Size(max = 5000, message = "导读笔记不能超过 5000 字")
    private String guideNote;
}

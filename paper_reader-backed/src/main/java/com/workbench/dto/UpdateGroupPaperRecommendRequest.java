package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

import javax.validation.constraints.Size;
import java.util.List;

/**
 * 组长更新小组共享论文的推荐范围与导读笔记请求。
 */
@Data
public class UpdateGroupPaperRecommendRequest {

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

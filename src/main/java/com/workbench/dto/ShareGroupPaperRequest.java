package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

import javax.validation.constraints.NotBlank;
import javax.validation.constraints.Size;
import java.util.List;

/**
 * 将个人书架论文共享到小组请求。
 */
@Data
public class ShareGroupPaperRequest {

    @JsonProperty("paper_id")
    @JsonAlias("paperId")
    @NotBlank(message = "paper_id 不能为空")
    private String paperId;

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

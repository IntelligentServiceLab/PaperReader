package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

/**
 * 轻量用户信息（用于指定推荐成员展示）。
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class GroupSimpleUserResp {

    @JsonProperty("user_id")
    private Long userId;

    private String username;
}

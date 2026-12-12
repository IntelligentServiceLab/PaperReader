package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.LocalDateTime;
import java.util.List;

/**
 * 科研小组详情（含成员名单）响应。
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class GroupDetailResp {

    private Long id;

    @JsonProperty("group_code")
    private String groupCode;

    private String name;

    private String description;

    @JsonProperty("my_role")
    private String myRole;

    @JsonProperty("leader_user_id")
    private Long leaderUserId;

    @JsonProperty("leader_username")
    private String leaderUsername;

    @JsonProperty("member_count")
    private int memberCount;

    @JsonProperty("paper_count")
    private int paperCount;

    @JsonProperty("created_at")
    private LocalDateTime createdAt;

    private List<GroupMemberResp> members;
}

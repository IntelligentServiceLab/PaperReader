package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.LocalDateTime;

/**
 * 科研小组成员信息。
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class GroupMemberResp {

    @JsonProperty("user_id")
    private Long userId;

    private String username;

    private String role;

    @JsonProperty("joined_at")
    private LocalDateTime joinedAt;
}

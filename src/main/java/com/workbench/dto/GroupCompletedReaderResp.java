package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.LocalDateTime;

/**
 * 论文已读成员轻量记录。
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class GroupCompletedReaderResp {

    @JsonProperty("user_id")
    private Long userId;

    private String username;

    @JsonProperty("completed_at")
    private LocalDateTime completedAt;
}

package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.LocalDateTime;

/**
 * 当前登录用户资料响应。
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class UserProfileResp {

    private Long id;
    private String username;
    private String email;
    private String role;
    private Integer status;

    @JsonProperty("last_login_at")
    private LocalDateTime lastLoginAt;

    @JsonProperty("created_at")
    private LocalDateTime createdAt;
}

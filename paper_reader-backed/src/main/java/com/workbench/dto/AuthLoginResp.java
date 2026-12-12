package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

/**
 * 登录 / 注册成功响应。
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class AuthLoginResp {

    private String token;

    @JsonProperty("token_type")
    private String tokenType;

    @JsonProperty("expires_in_ms")
    private Long expiresInMs;

    private UserProfileResp user;
}

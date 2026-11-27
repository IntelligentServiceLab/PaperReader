package com.workbench.dto;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

/**
 * 发送找回密码邮箱验证码响应。
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class ForgotPasswordSendCodeResp {

    private String message;

    private int cooldownSeconds;

    private int expiresInSeconds;
}

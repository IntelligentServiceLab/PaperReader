package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import lombok.Data;

import javax.validation.constraints.NotBlank;

/**
 * 发送找回密码邮箱验证码请求。
 */
@Data
public class ForgotPasswordSendCodeRequest {

    @NotBlank(message = "请输入用户名或绑定邮箱")
    @JsonAlias({"username", "email"})
    private String identifier;

    @NotBlank(message = "验证码 ID 不能为空")
    @JsonAlias("captcha_id")
    private String captchaId;

    @NotBlank(message = "请输入图形验证码")
    @JsonAlias("captcha_code")
    private String captchaCode;
}

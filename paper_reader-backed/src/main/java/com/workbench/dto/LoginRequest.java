package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import lombok.Data;

import javax.validation.constraints.NotBlank;

/**
 * 用户登录请求（identifier 支持用户名或邮箱，兼容保留 username 别名）。
 */
@Data
public class LoginRequest {

    @NotBlank(message = "用户名或邮箱不能为空")
    @JsonAlias({"username", "email"})
    private String identifier;

    @NotBlank(message = "密码不能为空")
    private String password;

    @NotBlank(message = "验证码 ID 不能为空")
    @JsonAlias("captcha_id")
    private String captchaId;

    @NotBlank(message = "请输入图形验证码")
    @JsonAlias("captcha_code")
    private String captchaCode;
}

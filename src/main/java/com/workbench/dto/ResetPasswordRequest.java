package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import lombok.Data;

import javax.validation.constraints.NotBlank;
import javax.validation.constraints.Size;

/**
 * 邮箱验证码重置密码请求。
 */
@Data
public class ResetPasswordRequest {

    @NotBlank(message = "请输入用户名或绑定邮箱")
    @JsonAlias({"username", "email"})
    private String identifier;

    @NotBlank(message = "请输入邮箱验证码")
    @Size(min = 4, max = 16, message = "邮箱验证码格式不正确")
    @JsonAlias("reset_code")
    private String code;

    @NotBlank(message = "新密码不能为空")
    @Size(min = 8, max = 64, message = "新密码长度需在 8 到 64 个字符之间")
    @JsonAlias("new_password")
    private String newPassword;
}

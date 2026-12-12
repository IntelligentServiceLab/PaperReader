package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import lombok.Data;

import javax.validation.constraints.Email;
import javax.validation.constraints.NotBlank;
import javax.validation.constraints.Size;

/**
 * 绑定或修改邮箱请求。
 */
@Data
public class UpdateEmailRequest {

    @NotBlank(message = "请输入当前密码")
    @JsonAlias("current_password")
    private String currentPassword;

    @NotBlank(message = "新邮箱不能为空")
    @Email(message = "邮箱格式不正确")
    @Size(max = 128, message = "邮箱长度不能超过 128 个字符")
    @JsonAlias("new_email")
    private String newEmail;
}

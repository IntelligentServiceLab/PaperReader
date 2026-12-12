package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import lombok.Data;

import javax.validation.constraints.NotBlank;
import javax.validation.constraints.Size;

/**
 * 修改密码请求。
 */
@Data
public class ChangePasswordRequest {

    @NotBlank(message = "原密码不能为空")
    @JsonAlias("old_password")
    private String oldPassword;

    @NotBlank(message = "新密码不能为空")
    @Size(min = 8, max = 64, message = "新密码长度需在 8 到 64 个字符之间")
    @JsonAlias("new_password")
    private String newPassword;
}

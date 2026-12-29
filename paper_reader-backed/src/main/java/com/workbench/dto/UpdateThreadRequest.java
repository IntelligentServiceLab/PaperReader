package com.workbench.dto;

import lombok.Data;

import javax.validation.constraints.NotBlank;
import javax.validation.constraints.Size;

/**
 * 会话重命名请求体。
 */
@Data
public class UpdateThreadRequest {

    @NotBlank(message = "对话标题不能为空")
    @Size(max = 120, message = "对话标题不能超过 120 个字符")
    private String title;
}

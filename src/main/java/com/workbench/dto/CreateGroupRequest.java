package com.workbench.dto;

import lombok.Data;

import javax.validation.constraints.NotBlank;
import javax.validation.constraints.Size;

/**
 * 创建科研小组请求。
 */
@Data
public class CreateGroupRequest {

    @NotBlank(message = "小组名称不能为空")
    @Size(max = 100, message = "小组名称不能超过 100 字")
    private String name;

    @Size(max = 500, message = "小组简介不能超过 500 字")
    private String description;
}

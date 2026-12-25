package com.workbench.dto;

import lombok.Data;

import javax.validation.constraints.Size;

/**
 * 更新论文标签（改名 / 换色）请求。
 */
@Data
public class UpdateTagRequest {

    @Size(max = 64, message = "标签名称不能超过 64 个字符")
    private String name;

    @Size(max = 16, message = "标签颜色标识长度非法")
    private String color;
}

package com.workbench.dto;

import lombok.Data;

import javax.validation.constraints.Size;

/**
 * 文档标签标题与笔记编辑请求。
 */
@Data
public class UpdateAnnotationRequest {

    @Size(max = 255, message = "标签标题不能超过 255 个字符")
    private String title;

    @Size(max = 10000, message = "标签笔记不能超过 10000 个字符")
    private String note;
}

package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

import javax.validation.constraints.NotBlank;

/**
 * 更新论文阅读状态请求（READING / LIBRARY / COMPLETED）。
 */
@Data
public class UpdateReadingStatusRequest {

    @NotBlank(message = "reading_status 不能为空")
    @JsonProperty("reading_status")
    @JsonAlias("readingStatus")
    private String readingStatus;
}

package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

/**
 * PDF 上传与秒传去重响应。
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
@JsonInclude(JsonInclude.Include.NON_NULL)
public class PaperUploadResp {

    private String paperId;
    private String title;
    private String parseStatus;
    private String jobId;
    private boolean instantHit;

    @JsonProperty("mineru_quota_exceeded")
    private Boolean mineruQuotaExceeded;
}

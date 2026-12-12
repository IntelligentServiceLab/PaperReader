package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

/**
 * Python GET /api/jobs/{job_id} 响应。
 */
@Data
public class PythonJobStatusResponse {

    @JsonProperty("job_id")
    private String jobId;

    @JsonProperty("paper_id")
    private String paperId;

    private String status;

    private String stage;

    private Integer progress;

    @JsonProperty("mineru_dir")
    private String mineruDir;

    private String error;

    @JsonProperty("created_at")
    private String createdAt;

    @JsonProperty("updated_at")
    private String updatedAt;
}

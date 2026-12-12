package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

/**
 * Python POST /api/papers/ingest (202 Accepted) 响应。
 */
@Data
public class PythonIngestResponse {

    @JsonProperty("job_id")
    private String jobId;

    @JsonProperty("paper_id")
    private String paperId;

    private String status;
}

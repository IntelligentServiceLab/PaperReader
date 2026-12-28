package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

/**
 * AI 模型连通性测试结果。
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
@JsonInclude(JsonInclude.Include.NON_NULL)
public class TestAiConfigResp {

    private boolean ok;

    @JsonProperty("latency_ms")
    private long latencyMs;

    private String message;

    private String model;

    @JsonProperty("context_window_tokens")
    private Integer contextWindowTokens;

    @JsonProperty("context_window_source")
    private String contextWindowSource;
}

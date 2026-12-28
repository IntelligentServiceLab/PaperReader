package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

/**
 * 按业务场景（route）聚合的 AI 用量明细。
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class UsageRouteRow {

    private String route;

    private long calls;

    @JsonProperty("llm_calls")
    private long llmCalls;

    @JsonProperty("prompt_tokens")
    private long promptTokens;

    @JsonProperty("completion_tokens")
    private long completionTokens;

    @JsonProperty("total_tokens")
    private long totalTokens;

    @JsonProperty("cached_tokens")
    private long cachedTokens;

    @JsonProperty("sent_images")
    private long sentImages;
}

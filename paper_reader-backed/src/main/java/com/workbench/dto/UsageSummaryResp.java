package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.List;

/**
 * 用户 AI 用量统计看板响应。
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class UsageSummaryResp {

    @JsonProperty("total_calls")
    private long totalCalls;

    @JsonProperty("total_llm_calls")
    private long totalLlmCalls;

    @JsonProperty("total_prompt_tokens")
    private long totalPromptTokens;

    @JsonProperty("total_completion_tokens")
    private long totalCompletionTokens;

    @JsonProperty("total_tokens")
    private long totalTokens;

    @JsonProperty("total_cached_tokens")
    private long totalCachedTokens;

    @JsonProperty("total_sent_images")
    private long totalSentImages;

    @JsonProperty("avg_cache_hit_rate")
    private double avgCacheHitRate;

    @JsonProperty("avg_duration_ms")
    private double avgDurationMs;

    @JsonProperty("by_route")
    private List<UsageRouteRow> byRoute;
}

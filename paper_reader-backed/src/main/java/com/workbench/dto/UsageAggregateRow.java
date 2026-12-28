package com.workbench.dto;

import lombok.Data;

/**
 * MyBatis 用量聚合查询中间行。
 */
@Data
public class UsageAggregateRow {

    private Long totalCalls;
    private Long totalLlmCalls;
    private Long totalPromptTokens;
    private Long totalCompletionTokens;
    private Long totalTokens;
    private Long totalCachedTokens;
    private Long totalSentImages;
    private Double avgDurationMs;
}

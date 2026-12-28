package com.workbench.service;

import com.workbench.dto.UsageAggregateRow;
import com.workbench.dto.UsageRouteRow;
import com.workbench.dto.UsageSummaryResp;
import com.workbench.mapper.AiUsageLedgerMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

import java.util.Collections;
import java.util.List;

/**
 * AI 用量与缓存命中率统计服务。
 */
@Service
@RequiredArgsConstructor
public class UsageService {

    private final AiUsageLedgerMapper aiUsageLedgerMapper;

    public UsageSummaryResp getUserUsageSummary(Long userId) {
        UsageAggregateRow row = aiUsageLedgerMapper.selectUsageAggregateByUserId(userId);
        List<UsageRouteRow> byRoute = aiUsageLedgerMapper.selectUsageByRouteByUserId(userId);
        if (byRoute == null) {
            byRoute = Collections.emptyList();
        }
        if (row == null) {
            return UsageSummaryResp.builder()
                    .totalCalls(0L)
                    .totalLlmCalls(0L)
                    .totalPromptTokens(0L)
                    .totalCompletionTokens(0L)
                    .totalTokens(0L)
                    .totalCachedTokens(0L)
                    .totalSentImages(0L)
                    .avgCacheHitRate(0.0)
                    .avgDurationMs(0.0)
                    .byRoute(byRoute)
                    .build();
        }

        long totalCalls = safeLong(row.getTotalCalls());
        long totalLlmCalls = safeLong(row.getTotalLlmCalls());
        long totalPromptTokens = safeLong(row.getTotalPromptTokens());
        long totalCompletionTokens = safeLong(row.getTotalCompletionTokens());
        long totalTokens = safeLong(row.getTotalTokens());
        long totalCachedTokens = safeLong(row.getTotalCachedTokens());
        long totalSentImages = safeLong(row.getTotalSentImages());
        double rawAvgDuration = row.getAvgDurationMs() != null ? row.getAvgDurationMs() : 0.0;

        double avgCacheHitRate = totalPromptTokens > 0
                ? Math.round((totalCachedTokens * 1000.0) / totalPromptTokens) / 10.0
                : 0.0;
        double avgDurationMs = Math.round(rawAvgDuration * 10.0) / 10.0;

        return UsageSummaryResp.builder()
                .totalCalls(totalCalls)
                .totalLlmCalls(totalLlmCalls)
                .totalPromptTokens(totalPromptTokens)
                .totalCompletionTokens(totalCompletionTokens)
                .totalTokens(totalTokens)
                .totalCachedTokens(totalCachedTokens)
                .totalSentImages(totalSentImages)
                .avgCacheHitRate(avgCacheHitRate)
                .avgDurationMs(avgDurationMs)
                .byRoute(byRoute)
                .build();
    }

    private long safeLong(Long val) {
        return val != null ? val : 0L;
    }
}

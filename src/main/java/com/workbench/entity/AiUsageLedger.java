package com.workbench.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/**
 * AI 问答 Token 与性能审计账单表 ai_usage_ledger 实体。
 */
@Data
@TableName("ai_usage_ledger")
public class AiUsageLedger {

    @TableId(type = IdType.AUTO)
    private Long id;

    private Long userId;

    private String paperId;

    private String threadId;

    private String runId;

    private String route;

    private String stopReason;

    private Integer durationMs;

    private Integer llmCalls;

    private Integer promptTokens;

    private Integer completionTokens;

    private Integer totalTokens;

    private Integer cachedTokens;

    private Integer sentImageCount;

    private String status;

    private LocalDateTime createdAt;
}

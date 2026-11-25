package com.workbench.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.workbench.dto.UsageAggregateRow;
import com.workbench.entity.AiUsageLedger;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

/**
 * ai_usage_ledger 表 Mapper。
 */
@Mapper
public interface AiUsageLedgerMapper extends BaseMapper<AiUsageLedger> {

    /**
     * 按用户聚合 AI 调用次数、Token 用量、缓存命中 Token 与平均耗时。
     */
    @Select("SELECT " +
            "COUNT(*) AS total_calls, " +
            "COALESCE(SUM(llm_calls), 0) AS total_llm_calls, " +
            "COALESCE(SUM(prompt_tokens), 0) AS total_prompt_tokens, " +
            "COALESCE(SUM(completion_tokens), 0) AS total_completion_tokens, " +
            "COALESCE(SUM(total_tokens), 0) AS total_tokens, " +
            "COALESCE(SUM(cached_tokens), 0) AS total_cached_tokens, " +
            "COALESCE(AVG(duration_ms), 0) AS avg_duration_ms " +
            "FROM ai_usage_ledger WHERE user_id = #{userId}")
    UsageAggregateRow selectUsageAggregateByUserId(@Param("userId") Long userId);
}

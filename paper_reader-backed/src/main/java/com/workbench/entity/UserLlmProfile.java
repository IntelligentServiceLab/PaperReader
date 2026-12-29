package com.workbench.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/**
 * 用户多供应商 LLM 配置档案表 user_llm_profile 实体（cc-switch 风格多档案直连切换）。
 */
@Data
@TableName("user_llm_profile")
public class UserLlmProfile {

    @TableId(type = IdType.AUTO)
    private Long id;

    private Long userId;

    /** 用户自定义展示名称（如 "Command Code 主力" / "百炼视觉"）。 */
    private String displayName;

    /** 预设服务商标识：aliyun-bailian / deepseek / openai / siliconflow / commandcode / openrouter / custom。 */
    private String providerName;

    private String baseUrl;

    private String modelName;

    private String apiKeyEncrypted;

    private String apiKeyMasked;

    /** 生效的模型上下文窗口上限（tokens）。 */
    private Integer contextWindowTokens;

    /** 上下文窗口上限来源：user / api / registry / default。 */
    private String contextWindowSource;

    /** 自定义上游请求头键值对 JSON（支持 {{session_id}} / {{request_id}} 模板变量）。 */
    private String customHeadersJson;

    private LocalDateTime lastVerifiedAt;

    /** 最近一次连通性测试结果：true 成功 / false 失败 / null 未测试。 */
    private Boolean lastTestOk;

    /** 最近一次连通性测试耗时（毫秒）。 */
    private Integer lastTestLatencyMs;

    /** 最近一次连通性测试脱敏摘要。 */
    private String lastTestMessage;

    private Integer sortOrder;

    private LocalDateTime createdAt;

    private LocalDateTime updatedAt;
}

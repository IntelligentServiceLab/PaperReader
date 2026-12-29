package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.LocalDateTime;
import java.util.Map;

/**
 * 单条 LLM 供应商配置档案响应（绝不返回明文 API Key）。
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class LlmProfileResp {

    @JsonProperty("id")
    private Long id;

    @JsonProperty("display_name")
    private String displayName;

    @JsonProperty("provider_name")
    private String providerName;

    @JsonProperty("base_url")
    private String baseUrl;

    @JsonProperty("model_name")
    private String modelName;

    @JsonProperty("api_key_masked")
    private String apiKeyMasked;

    @JsonProperty("context_window_tokens")
    private Integer contextWindowTokens;

    @JsonProperty("context_window_source")
    private String contextWindowSource;

    @JsonProperty("custom_headers")
    private Map<String, String> customHeaders;

    @JsonProperty("is_active")
    private boolean active;

    @JsonProperty("quota_supported")
    private boolean quotaSupported;

    @JsonProperty("last_verified_at")
    private LocalDateTime lastVerifiedAt;

    @JsonProperty("last_test_ok")
    private Boolean lastTestOk;

    @JsonProperty("last_test_latency_ms")
    private Integer lastTestLatencyMs;

    @JsonProperty("last_test_message")
    private String lastTestMessage;

    @JsonProperty("sort_order")
    private Integer sortOrder;

    @JsonProperty("updated_at")
    private LocalDateTime updatedAt;
}

package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;

/**
 * 个人 AI 模型与 MinerU 密钥配置响应（绝不返回明文密钥）。
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class AiConfigResp {

    @JsonProperty("llm_configured")
    private boolean llmConfigured;

    @JsonProperty("provider_name")
    private String providerName;

    @JsonProperty("base_url")
    private String baseUrl;

    @JsonProperty("model_name")
    private String modelName;

    @JsonProperty("api_key_masked")
    private String apiKeyMasked;

    @JsonProperty("mineru_configured")
    private boolean mineruConfigured;

    @JsonProperty("mineru_token_masked")
    private String mineruTokenMasked;

    @JsonProperty("platform_mineru_used")
    private int platformMineruUsed;

    @JsonProperty("platform_mineru_limit")
    private int platformMineruLimit;

    @JsonProperty("auto_enrich_on_shelf")
    private boolean autoEnrichOnShelf;

    @JsonProperty("context_window_tokens")
    private Integer contextWindowTokens;

    @JsonProperty("context_window_source")
    private String contextWindowSource;

    @JsonProperty("custom_headers")
    private Map<String, String> customHeaders;

    @JsonProperty("active_profile_id")
    private Long activeProfileId;

    @JsonProperty("active_profile_name")
    private String activeProfileName;

    @JsonProperty("profiles")
    private List<LlmProfileResp> profiles;

    @JsonProperty("last_verified_at")
    private LocalDateTime lastVerifiedAt;
}

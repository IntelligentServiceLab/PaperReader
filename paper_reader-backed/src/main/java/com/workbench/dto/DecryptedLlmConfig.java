package com.workbench.dto;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;
import lombok.ToString;

import java.util.Map;

/**
 * 内部传递的用户解密后 LLM 与 MinerU 凭证。
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class DecryptedLlmConfig {

    private String providerName;
    private String baseUrl;
    private String modelName;
    @ToString.Exclude
    private String apiKey;
    @ToString.Exclude
    private String mineruToken;
    private Boolean autoEnrichOnShelf;
    private Integer contextWindowTokens;
    private String contextWindowSource;
    @ToString.Exclude
    private Map<String, String> customHeaders;

    public boolean hasLlmKey() {
        return apiKey != null && !apiKey.trim().isEmpty();
    }

    public boolean hasMineruToken() {
        return mineruToken != null && !mineruToken.trim().isEmpty();
    }

    public boolean isAutoEnrichOnShelfEnabled() {
        return !Boolean.FALSE.equals(autoEnrichOnShelf);
    }
}

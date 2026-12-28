package com.workbench.dto;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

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
    private String apiKey;
    private String mineruToken;
    private Boolean autoEnrichOnShelf;
    private Integer contextWindowTokens;
    private String contextWindowSource;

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

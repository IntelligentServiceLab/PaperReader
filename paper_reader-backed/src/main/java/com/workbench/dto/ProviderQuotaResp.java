package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.LocalDateTime;
import java.util.List;

/**
 * 上游服务商余额 / 滚动窗口额度查询统一响应结构（绝不包含明文密钥）。
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class ProviderQuotaResp {

    @JsonProperty("profile_id")
    private Long profileId;

    @JsonProperty("provider_name")
    private String providerName;

    @JsonProperty("supported")
    private boolean supported;

    /** ok / unsupported / error */
    @JsonProperty("status")
    private String status;

    /** money / windows / none */
    @JsonProperty("kind")
    private String kind;

    @JsonProperty("currency")
    private String currency;

    @JsonProperty("total_balance")
    private String totalBalance;

    @JsonProperty("granted_balance")
    private String grantedBalance;

    @JsonProperty("topped_up_balance")
    private String toppedUpBalance;

    @JsonProperty("is_available")
    private Boolean isAvailable;

    @JsonProperty("windows")
    private List<QuotaWindowItem> windows;

    @JsonProperty("message")
    private String message;

    @JsonProperty("queried_at")
    private LocalDateTime queriedAt;

    @JsonProperty("cached")
    private boolean cached;

    @Data
    @Builder
    @NoArgsConstructor
    @AllArgsConstructor
    public static class QuotaWindowItem {

        @JsonProperty("label")
        private String label;

        /** 剩余百分比 0..100（整数）。 */
        @JsonProperty("remaining_pct")
        private Integer remainingPct;

        @JsonProperty("used")
        private String used;

        @JsonProperty("cap")
        private String cap;

        /** 重置时间 ISO-8601 字符串（可为空）。 */
        @JsonProperty("reset_at")
        private String resetAt;
    }
}

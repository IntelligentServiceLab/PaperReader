package com.workbench.service.quota;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.workbench.common.CustomLlmHeadersHelper;
import com.workbench.dto.ProviderQuotaResp;
import com.workbench.dto.ProviderQuotaResp.QuotaWindowItem;
import com.workbench.entity.UserLlmProfile;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.util.StringUtils;
import org.springframework.web.reactive.function.client.WebClient;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.net.URI;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Command Code 滚动窗口额度查询适配器（参考 cc-switch 实现：{@code GET https://api.commandcode.ai/alpha/billing/credits}）。
 *
 * <p>注：该端点为 Command Code 内部 alpha 计费接口，适配器对字段缺失与空桶（0 总额度）做严格容错，
 * 避免过期订阅或零额度被误判为 100% 剩余。
 */
public class CommandCodeQuotaAdapter implements ProviderQuotaAdapter {

    private static final String OFFICIAL_HOST = "api.commandcode.ai";
    private static final String CREDITS_URL = "https://api.commandcode.ai/alpha/billing/credits";
    private static final Duration TIMEOUT = Duration.ofSeconds(5);

    private final WebClient webClient;
    private final ObjectMapper objectMapper;

    public CommandCodeQuotaAdapter(WebClient webClient, ObjectMapper objectMapper) {
        this.webClient = webClient;
        this.objectMapper = objectMapper;
    }

    @Override
    public boolean supports(UserLlmProfile profile) {
        if (profile == null) {
            return false;
        }
        String host = extractHost(profile.getBaseUrl());
        if (OFFICIAL_HOST.equals(host)) {
            return true;
        }
        return "commandcode".equalsIgnoreCase(safeTrim(profile.getProviderName()))
                && !StringUtils.hasText(host);
    }

    @Override
    public ProviderQuotaResp query(UserLlmProfile profile, String apiKey) {
        Map<String, String> customHeaders = CustomLlmHeadersHelper.fromJson(profile.getCustomHeadersJson());
        HttpStatus status;
        String rawBody;
        try {
            QuotaHttpResult res = webClient.get()
                    .uri(CREDITS_URL)
                    .header(HttpHeaders.AUTHORIZATION, "Bearer " + apiKey)
                    .headers(headers -> CustomLlmHeadersHelper.applyToWebClientHeaders(
                            headers, customHeaders, "quota-" + profile.getId()))
                    .accept(MediaType.APPLICATION_JSON)
                    .exchangeToMono(resp -> resp.bodyToMono(String.class)
                            .defaultIfEmpty("")
                            .map(body -> new QuotaHttpResult(resp.statusCode(), body)))
                    .block(TIMEOUT);
            if (res == null) {
                return error(profile, "Command Code 额度接口未返回响应");
            }
            status = res.status;
            rawBody = res.body;
        } catch (Exception ex) {
            return error(profile, QuotaHttpHelper.formatTransportError("Command Code", ex));
        }

        if (!status.is2xxSuccessful()) {
            return error(profile, QuotaHttpHelper.formatHttpError("Command Code", status.value()));
        }

        try {
            JsonNode root = objectMapper.readTree(rawBody);
            JsonNode data = root.has("data") && root.get("data").isObject() ? root.get("data") : root;
            List<QuotaWindowItem> windows = new ArrayList<>();

            JsonNode windowLimits = data.path("windowLimits");
            if (windowLimits.isObject()) {
                addWindowIfPresent(windows, "5小时剩余", windowLimits.get("fiveHour"));
                addWindowIfPresent(windows, "每周", windowLimits.get("weekly"));
            }

            // 真实 /alpha/billing/credits 响应将月度/充值/免费额度包在 credits 子对象下，同时兼容顶层老结构
            JsonNode creditsNode = data.has("credits") && data.get("credits").isObject()
                    ? data.get("credits")
                    : data;
            JsonNode monthlyNode = firstPresent(creditsNode, data, "monthlyCredits");
            JsonNode purchasedNode = firstPresent(creditsNode, data, "purchasedCredits");
            JsonNode freeNode = firstPresent(creditsNode, data, "freeCredits");

            BigDecimal monthlyRemaining = parseBucketRemaining(monthlyNode);
            BigDecimal monthlyCap = parseBucketTotal(monthlyNode);
            BigDecimal purchasedRemaining = parseBucketRemaining(purchasedNode);
            BigDecimal freeRemaining = parseBucketRemaining(freeNode);

            boolean monthlyAddedToWindows = false;
            if (monthlyCap != null && monthlyCap.compareTo(BigDecimal.ZERO) > 0 && monthlyRemaining != null) {
                int pct = computeRemainingPct(monthlyCap.subtract(monthlyRemaining), monthlyCap);
                String resetAt = parseResetAt(monthlyNode, "resetAt");
                if (resetAt == null) {
                    resetAt = parseResetAt(monthlyNode, "expiresAt");
                }
                windows.add(QuotaWindowItem.builder()
                        .label("每月")
                        .remainingPct(pct)
                        .used(monthlyCap.subtract(monthlyRemaining).max(BigDecimal.ZERO).toPlainString())
                        .cap(monthlyCap.toPlainString())
                        .resetAt(resetAt)
                        .build());
                monthlyAddedToWindows = true;
            } else if (monthlyRemaining != null && monthlyRemaining.compareTo(BigDecimal.ZERO) == 0 && monthlyCap != null) {
                // 空桶/已过期订阅严禁误判为 100%
                windows.add(QuotaWindowItem.builder()
                        .label("每月")
                        .remainingPct(0)
                        .used("0")
                        .cap("0")
                        .resetAt(parseResetAt(monthlyNode, "resetAt"))
                        .build());
                monthlyAddedToWindows = true;
            }

            BigDecimal extraTotal = BigDecimal.ZERO;
            boolean hasExtra = false;
            if (!monthlyAddedToWindows && monthlyRemaining != null) {
                // 真实接口中 monthlyCredits 为纯数字（剩余额度），无总量上限时并入余额展示
                extraTotal = extraTotal.add(monthlyRemaining.max(BigDecimal.ZERO));
                hasExtra = true;
            }
            if (purchasedRemaining != null) {
                extraTotal = extraTotal.add(purchasedRemaining.max(BigDecimal.ZERO));
                hasExtra = true;
            }
            if (freeRemaining != null) {
                extraTotal = extraTotal.add(freeRemaining.max(BigDecimal.ZERO));
                hasExtra = true;
            }

            if (windows.isEmpty() && !hasExtra) {
                return error(profile, "Command Code 返回结构暂不支持解析");
            }

            boolean available = windows.stream().anyMatch(w -> w.getRemainingPct() != null && w.getRemainingPct() > 0)
                    || extraTotal.compareTo(BigDecimal.ZERO) > 0;

            return ProviderQuotaResp.builder()
                    .profileId(profile.getId())
                    .providerName("commandcode")
                    .supported(true)
                    .status("ok")
                    .kind(windows.isEmpty() ? "money" : "windows")
                    .currency("CREDITS")
                    .totalBalance(hasExtra ? extraTotal.stripTrailingZeros().toPlainString() : null)
                    .windows(windows)
                    .isAvailable(available)
                    .queriedAt(LocalDateTime.now())
                    .build();
        } catch (Exception ex) {
            return error(profile, "Command Code 额度响应解析失败");
        }
    }

    private void addWindowIfPresent(List<QuotaWindowItem> target, String label, JsonNode node) {
        if (node == null || !node.isObject()) {
            return;
        }
        BigDecimal used = parseDecimal(node.get("used"));
        BigDecimal cap = parseDecimal(node.get("cap"));
        if (cap == null) {
            cap = parseDecimal(node.get("limit"));
        }
        if (used == null || cap == null) {
            return;
        }
        int pct = computeRemainingPct(used, cap);
        target.add(QuotaWindowItem.builder()
                .label(label)
                .remainingPct(pct)
                .used(used.max(BigDecimal.ZERO).stripTrailingZeros().toPlainString())
                .cap(cap.max(BigDecimal.ZERO).stripTrailingZeros().toPlainString())
                .resetAt(parseResetAt(node, "resetAt"))
                .build());
    }

    private BigDecimal parseBucketRemaining(JsonNode bucket) {
        if (bucket == null || bucket.isNull()) {
            return null;
        }
        if (bucket.isNumber() || bucket.isTextual()) {
            return parseDecimal(bucket);
        }
        if (bucket.isObject()) {
            BigDecimal rem = parseDecimal(bucket.get("remaining"));
            if (rem != null) {
                return rem;
            }
            BigDecimal bal = parseDecimal(bucket.get("balance"));
            if (bal != null) {
                return bal;
            }
            BigDecimal total = parseBucketTotal(bucket);
            BigDecimal used = parseDecimal(bucket.get("used"));
            if (total != null && used != null) {
                return total.subtract(used).max(BigDecimal.ZERO);
            }
        }
        return null;
    }

    private BigDecimal parseBucketTotal(JsonNode bucket) {
        if (bucket == null || !bucket.isObject()) {
            return null;
        }
        BigDecimal total = parseDecimal(bucket.get("total"));
        if (total != null) {
            return total;
        }
        BigDecimal cap = parseDecimal(bucket.get("cap"));
        if (cap != null) {
            return cap;
        }
        BigDecimal limit = parseDecimal(bucket.get("limit"));
        if (limit != null) {
            return limit;
        }
        return parseDecimal(bucket.get("granted"));
    }

    private int computeRemainingPct(BigDecimal used, BigDecimal cap) {
        if (cap == null || cap.compareTo(BigDecimal.ZERO) <= 0) {
            return 0;
        }
        BigDecimal safeUsed = used != null ? used.max(BigDecimal.ZERO) : BigDecimal.ZERO;
        BigDecimal remaining = cap.subtract(safeUsed).max(BigDecimal.ZERO);
        return remaining.multiply(BigDecimal.valueOf(100))
                .divide(cap, 0, RoundingMode.HALF_UP)
                .min(BigDecimal.valueOf(100))
                .max(BigDecimal.ZERO)
                .intValue();
    }

    private BigDecimal parseDecimal(JsonNode node) {
        if (node == null || node.isNull()) {
            return null;
        }
        try {
            if (node.isNumber()) {
                return node.decimalValue();
            }
            String txt = node.asText("").trim();
            return StringUtils.hasText(txt) ? new BigDecimal(txt) : null;
        } catch (Exception ignored) {
            return null;
        }
    }

    private ProviderQuotaResp error(UserLlmProfile profile, String message) {
        return ProviderQuotaResp.builder()
                .profileId(profile.getId())
                .providerName("commandcode")
                .supported(true)
                .status("error")
                .kind("none")
                .message(message)
                .queriedAt(LocalDateTime.now())
                .build();
    }

    private static String extractHost(String rawUrl) {
        if (!StringUtils.hasText(rawUrl)) {
            return "";
        }
        try {
            URI uri = URI.create(rawUrl.trim());
            return uri.getHost() != null ? uri.getHost().toLowerCase(Locale.ROOT) : "";
        } catch (Exception ignored) {
            return "";
        }
    }

    private static String safeTrim(String s) {
        return s != null ? s.trim() : "";
    }

    private static JsonNode firstPresent(JsonNode primary, JsonNode fallback, String field) {
        if (primary != null && primary.isObject() && primary.hasNonNull(field)) {
            return primary.get(field);
        }
        if (fallback != null && fallback.isObject() && fallback.hasNonNull(field)) {
            return fallback.get(field);
        }
        return null;
    }

    /**
     * 规范化 resetAt：忽略 0/负数/空值，正整数按 Unix 秒或毫秒转为 ISO-8601 UTC 时间戳。
     */
    private static String parseResetAt(JsonNode node, String field) {
        if (node == null || !node.isObject() || !node.hasNonNull(field)) {
            return null;
        }
        JsonNode val = node.get(field);
        if (val.isNumber()) {
            long ts = val.asLong();
            if (ts <= 0L) {
                return null;
            }
            Instant instant = ts < 1_000_000_000_000L ? Instant.ofEpochSecond(ts) : Instant.ofEpochMilli(ts);
            return instant.toString();
        }
        String txt = val.asText("").trim();
        if (!StringUtils.hasText(txt) || "0".equals(txt)) {
            return null;
        }
        if (txt.matches("^\\d+$")) {
            try {
                long ts = Long.parseLong(txt);
                if (ts <= 0L) {
                    return null;
                }
                Instant instant = ts < 1_000_000_000_000L ? Instant.ofEpochSecond(ts) : Instant.ofEpochMilli(ts);
                return instant.toString();
            } catch (NumberFormatException ignored) {
                return null;
            }
        }
        return txt;
    }
}

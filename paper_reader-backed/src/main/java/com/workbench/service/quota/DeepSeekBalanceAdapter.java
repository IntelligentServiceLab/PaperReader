package com.workbench.service.quota;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.workbench.dto.ProviderQuotaResp;
import com.workbench.entity.UserLlmProfile;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.util.StringUtils;
import org.springframework.web.reactive.function.client.WebClient;

import java.net.URI;
import java.time.Duration;
import java.time.LocalDateTime;
import java.util.Locale;

/**
 * DeepSeek 官方余额查询适配器（{@code GET https://api.deepseek.com/user/balance}）。
 */
public class DeepSeekBalanceAdapter implements ProviderQuotaAdapter {

    private static final String OFFICIAL_HOST = "api.deepseek.com";
    private static final String BALANCE_URL = "https://api.deepseek.com/user/balance";
    private static final Duration TIMEOUT = Duration.ofSeconds(5);

    private final WebClient webClient;
    private final ObjectMapper objectMapper;

    public DeepSeekBalanceAdapter(WebClient webClient, ObjectMapper objectMapper) {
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
        return "deepseek".equalsIgnoreCase(safeTrim(profile.getProviderName()))
                && (!StringUtils.hasText(host) || OFFICIAL_HOST.equals(host));
    }

    @Override
    public ProviderQuotaResp query(UserLlmProfile profile, String apiKey) {
        String rawBody;
        HttpStatus status;
        try {
            QuotaHttpResult res = webClient.get()
                    .uri(BALANCE_URL)
                    .header(HttpHeaders.AUTHORIZATION, "Bearer " + apiKey)
                    .accept(MediaType.APPLICATION_JSON)
                    .exchangeToMono(resp -> resp.bodyToMono(String.class)
                            .defaultIfEmpty("")
                            .map(body -> new QuotaHttpResult(resp.statusCode(), body)))
                    .block(TIMEOUT);
            if (res == null) {
                return error(profile, "DeepSeek 余额接口未返回响应");
            }
            status = res.status;
            rawBody = res.body;
        } catch (Exception ex) {
            return error(profile, QuotaHttpHelper.formatTransportError("DeepSeek", ex));
        }

        if (!status.is2xxSuccessful()) {
            return error(profile, QuotaHttpHelper.formatHttpError("DeepSeek", status.value()));
        }

        try {
            JsonNode root = objectMapper.readTree(rawBody);
            Boolean available = root.hasNonNull("is_available") ? root.get("is_available").asBoolean() : null;
            JsonNode infos = root.get("balance_infos");
            JsonNode picked = pickBalanceInfo(infos);
            if (picked == null) {
                return ProviderQuotaResp.builder()
                        .profileId(profile.getId())
                        .providerName("deepseek")
                        .supported(true)
                        .status("ok")
                        .kind("money")
                        .currency("CNY")
                        .totalBalance("0.00")
                        .isAvailable(available)
                        .queriedAt(LocalDateTime.now())
                        .build();
            }
            return ProviderQuotaResp.builder()
                    .profileId(profile.getId())
                    .providerName("deepseek")
                    .supported(true)
                    .status("ok")
                    .kind("money")
                    .currency(picked.path("currency").asText("CNY"))
                    .totalBalance(picked.path("total_balance").asText("0.00"))
                    .grantedBalance(textOrNull(picked, "granted_balance"))
                    .toppedUpBalance(textOrNull(picked, "topped_up_balance"))
                    .isAvailable(available)
                    .queriedAt(LocalDateTime.now())
                    .build();
        } catch (Exception ex) {
            return error(profile, "DeepSeek 余额响应解析失败");
        }
    }

    private JsonNode pickBalanceInfo(JsonNode infos) {
        if (infos == null || !infos.isArray() || infos.size() == 0) {
            return null;
        }
        JsonNode first = infos.get(0);
        for (JsonNode item : infos) {
            if ("CNY".equalsIgnoreCase(item.path("currency").asText(""))) {
                return item;
            }
        }
        return first;
    }

    private ProviderQuotaResp error(UserLlmProfile profile, String message) {
        return ProviderQuotaResp.builder()
                .profileId(profile.getId())
                .providerName("deepseek")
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

    private static String textOrNull(JsonNode node, String field) {
        return node.hasNonNull(field) ? node.get(field).asText() : null;
    }
}

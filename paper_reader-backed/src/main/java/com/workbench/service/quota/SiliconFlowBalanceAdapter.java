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

import java.math.BigDecimal;
import java.net.URI;
import java.time.Duration;
import java.time.LocalDateTime;
import java.util.Locale;

/**
 * 硅基流动（SiliconFlow）余额查询适配器（{@code GET https://api.siliconflow.{cn,com}/v1/user/info}）。
 */
public class SiliconFlowBalanceAdapter implements ProviderQuotaAdapter {

    private static final String CN_HOST = "api.siliconflow.cn";
    private static final String COM_HOST = "api.siliconflow.com";
    private static final Duration TIMEOUT = Duration.ofSeconds(5);

    private final WebClient webClient;
    private final ObjectMapper objectMapper;

    public SiliconFlowBalanceAdapter(WebClient webClient, ObjectMapper objectMapper) {
        this.webClient = webClient;
        this.objectMapper = objectMapper;
    }

    @Override
    public boolean supports(UserLlmProfile profile) {
        if (profile == null) {
            return false;
        }
        String host = extractHost(profile.getBaseUrl());
        if (CN_HOST.equals(host) || COM_HOST.equals(host)) {
            return true;
        }
        return "siliconflow".equalsIgnoreCase(safeTrim(profile.getProviderName()))
                && !StringUtils.hasText(host);
    }

    @Override
    public ProviderQuotaResp query(UserLlmProfile profile, String apiKey) {
        String host = extractHost(profile.getBaseUrl());
        String targetHost = COM_HOST.equals(host) ? COM_HOST : CN_HOST;
        String url = "https://" + targetHost + "/v1/user/info";
        String currency = COM_HOST.equals(targetHost) ? "USD" : "CNY";

        HttpStatus status;
        String rawBody;
        try {
            QuotaHttpResult res = webClient.get()
                    .uri(url)
                    .header(HttpHeaders.AUTHORIZATION, "Bearer " + apiKey)
                    .accept(MediaType.APPLICATION_JSON)
                    .exchangeToMono(resp -> resp.bodyToMono(String.class)
                            .defaultIfEmpty("")
                            .map(body -> new QuotaHttpResult(resp.statusCode(), body)))
                    .block(TIMEOUT);
            if (res == null) {
                return error(profile, "硅基流动余额接口未返回响应");
            }
            status = res.status;
            rawBody = res.body;
        } catch (Exception ex) {
            return error(profile, QuotaHttpHelper.formatTransportError("硅基流动", ex));
        }

        if (!status.is2xxSuccessful()) {
            return error(profile, QuotaHttpHelper.formatHttpError("硅基流动", status.value()));
        }

        try {
            JsonNode root = objectMapper.readTree(rawBody);
            JsonNode data = root.has("data") && root.get("data").isObject() ? root.get("data") : root;
            String total = firstNonBlank(data, "totalBalance", "balance");
            String charge = firstNonBlank(data, "chargeBalance");
            String granted = firstNonBlank(data, "balance");
            if (!StringUtils.hasText(total)) {
                return error(profile, "硅基流动未返回余额字段（上游接口可能已调整）");
            }
            Boolean available = null;
            try {
                BigDecimal totalDec = new BigDecimal(total.trim());
                available = totalDec.compareTo(BigDecimal.ZERO) > 0;
            } catch (Exception ignored) {
                // 保持 available = null
            }
            return ProviderQuotaResp.builder()
                    .profileId(profile.getId())
                    .providerName("siliconflow")
                    .supported(true)
                    .status("ok")
                    .kind("money")
                    .currency(currency)
                    .totalBalance(total.trim())
                    .grantedBalance(StringUtils.hasText(granted) ? granted.trim() : null)
                    .toppedUpBalance(StringUtils.hasText(charge) ? charge.trim() : null)
                    .isAvailable(available)
                    .queriedAt(LocalDateTime.now())
                    .build();
        } catch (Exception ex) {
            return error(profile, "硅基流动余额响应解析失败");
        }
    }

    private ProviderQuotaResp error(UserLlmProfile profile, String message) {
        return ProviderQuotaResp.builder()
                .profileId(profile.getId())
                .providerName("siliconflow")
                .supported(true)
                .status("error")
                .kind("none")
                .message(message)
                .queriedAt(LocalDateTime.now())
                .build();
    }

    private static String firstNonBlank(JsonNode node, String... keys) {
        for (String key : keys) {
            if (node.hasNonNull(key)) {
                String val = node.get(key).asText("");
                if (StringUtils.hasText(val)) {
                    return val;
                }
            }
        }
        return null;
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
}

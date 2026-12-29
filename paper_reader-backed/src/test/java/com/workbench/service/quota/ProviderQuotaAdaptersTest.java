package com.workbench.service.quota;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.workbench.dto.ProviderQuotaResp;
import com.workbench.entity.UserLlmProfile;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.web.reactive.function.client.ClientRequest;
import org.springframework.web.reactive.function.client.ClientResponse;
import org.springframework.web.reactive.function.client.WebClient;
import reactor.core.publisher.Mono;

import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class ProviderQuotaAdaptersTest {

    private final ObjectMapper objectMapper = new ObjectMapper();

    private WebClient mockClient(AtomicInteger callCount,
                                 AtomicReference<ClientRequest> captured,
                                 AtomicReference<ClientResponse> nextResponse) {
        return WebClient.builder()
                .exchangeFunction(req -> {
                    callCount.incrementAndGet();
                    captured.set(req);
                    return Mono.just(nextResponse.get());
                })
                .build();
    }

    @Test
    void deepSeekBalanceParsesCnyAndCachesResult() {
        AtomicInteger calls = new AtomicInteger();
        AtomicReference<ClientRequest> captured = new AtomicReference<>();
        AtomicReference<ClientResponse> resp = new AtomicReference<>(
                ClientResponse.create(HttpStatus.OK)
                        .header(HttpHeaders.CONTENT_TYPE, MediaType.APPLICATION_JSON_VALUE)
                        .body("{\"is_available\":true,\"balance_infos\":[" +
                                "{\"currency\":\"USD\",\"total_balance\":\"1.00\",\"granted_balance\":\"0.00\",\"topped_up_balance\":\"1.00\"}," +
                                "{\"currency\":\"CNY\",\"total_balance\":\"88.50\",\"granted_balance\":\"10.00\",\"topped_up_balance\":\"78.50\"}" +
                                "]}")
                        .build()
        );
        ProviderQuotaService service = new ProviderQuotaService(mockClient(calls, captured, resp), objectMapper);

        UserLlmProfile profile = new UserLlmProfile();
        profile.setId(1L);
        profile.setProviderName("deepseek");
        profile.setBaseUrl("https://api.deepseek.com/v1");
        profile.setApiKeyMasked("sk-****1234");

        assertTrue(service.supportsQuota(profile));
        ProviderQuotaResp first = service.queryQuota(profile, "sk-ds-key", false);
        assertEquals("ok", first.getStatus());
        assertEquals("money", first.getKind());
        assertEquals("CNY", first.getCurrency());
        assertEquals("88.50", first.getTotalBalance());
        assertEquals("10.00", first.getGrantedBalance());
        assertEquals("78.50", first.getToppedUpBalance());
        assertFalse(first.isCached());
        assertEquals("https://api.deepseek.com/user/balance", captured.get().url().toString());
        assertEquals(1, calls.get());

        // 命中 60s 缓存不再请求上游
        ProviderQuotaResp cached = service.queryQuota(profile, "sk-ds-key", false);
        assertTrue(cached.isCached());
        assertEquals(1, calls.get());

        // refresh=true 强制刷新
        service.queryQuota(profile, "sk-ds-key", true);
        assertEquals(2, calls.get());
    }

    @Test
    void siliconFlowBalanceParsesCnAndComHosts() {
        AtomicInteger calls = new AtomicInteger();
        AtomicReference<ClientRequest> captured = new AtomicReference<>();
        AtomicReference<ClientResponse> resp = new AtomicReference<>(
                ClientResponse.create(HttpStatus.OK)
                        .header(HttpHeaders.CONTENT_TYPE, MediaType.APPLICATION_JSON_VALUE)
                        .body("{\"code\":200,\"status\":true,\"data\":{\"balance\":\"4.50\",\"chargeBalance\":\"20.00\",\"totalBalance\":\"24.50\"}}")
                        .build()
        );
        ProviderQuotaService service = new ProviderQuotaService(mockClient(calls, captured, resp), objectMapper);

        UserLlmProfile profile = new UserLlmProfile();
        profile.setId(2L);
        profile.setProviderName("siliconflow");
        profile.setBaseUrl("https://api.siliconflow.cn/v1");
        profile.setApiKeyMasked("sk-****sf");

        ProviderQuotaResp result = service.queryQuota(profile, "sk-sf-key", false);
        assertEquals("ok", result.getStatus());
        assertEquals("money", result.getKind());
        assertEquals("CNY", result.getCurrency());
        assertEquals("24.50", result.getTotalBalance());
        assertEquals("https://api.siliconflow.cn/v1/user/info", captured.get().url().toString());
    }

    @Test
    void commandCodeParsesWindowsAndHandlesEmptyBucketWithoutFalseHundredPercent() {
        AtomicInteger calls = new AtomicInteger();
        AtomicReference<ClientRequest> captured = new AtomicReference<>();
        AtomicReference<ClientResponse> resp = new AtomicReference<>(
                ClientResponse.create(HttpStatus.OK)
                        .header(HttpHeaders.CONTENT_TYPE, MediaType.APPLICATION_JSON_VALUE)
                        .body("{\"windowLimits\":{" +
                                "\"fiveHour\":{\"used\":2,\"cap\":100,\"resetAt\":\"2026-12-29T19:00:00Z\"}," +
                                "\"weekly\":{\"used\":10,\"cap\":100,\"resetAt\":\"2027-01-01T00:00:00Z\"}" +
                                "},\"monthlyCredits\":{\"remaining\":0,\"total\":0}}")
                        .build()
        );
        ProviderQuotaService service = new ProviderQuotaService(mockClient(calls, captured, resp), objectMapper);

        UserLlmProfile profile = new UserLlmProfile();
        profile.setId(3L);
        profile.setProviderName("commandcode");
        profile.setBaseUrl("https://api.commandcode.ai/provider/v1");
        profile.setCustomHeadersJson("{\"CommandCode-Session-Id\":\"{{session_id}}\"}");

        ProviderQuotaResp result = service.queryQuota(profile, "sk-cc-key", false);
        assertEquals("ok", result.getStatus());
        assertEquals("windows", result.getKind());
        assertEquals("https://api.commandcode.ai/alpha/billing/credits", captured.get().url().toString());
        assertNotNull(captured.get().headers().getFirst("CommandCode-Session-Id"));
        assertEquals(3, result.getWindows().size());
        assertEquals(98, result.getWindows().get(0).getRemainingPct());
        assertEquals(90, result.getWindows().get(1).getRemainingPct());
        // 空桶必须返回 0%，绝不误判为 100%
        assertEquals(0, result.getWindows().get(2).getRemainingPct());
    }

    @Test
    void commandCodeParsesNestedCreditsAndZeroResetAt() {
        AtomicInteger calls = new AtomicInteger();
        AtomicReference<ClientRequest> captured = new AtomicReference<>();
        AtomicReference<ClientResponse> resp = new AtomicReference<>(
                ClientResponse.create(HttpStatus.OK)
                        .header(HttpHeaders.CONTENT_TYPE, MediaType.APPLICATION_JSON_VALUE)
                        .body("{\"credits\":{" +
                                "\"belowThreshold\":false,\"creditThreshold\":0," +
                                "\"monthlyCredits\":12.5,\"purchasedCredits\":3,\"freeCredits\":0" +
                                "},\"windowLimits\":{" +
                                "\"fiveHour\":{\"used\":0,\"cap\":14,\"resetAt\":0}," +
                                "\"weekly\":{\"used\":7,\"cap\":35,\"resetAt\":1798560000}" +
                                "}}")
                        .build()
        );
        ProviderQuotaService service = new ProviderQuotaService(mockClient(calls, captured, resp), objectMapper);

        UserLlmProfile profile = new UserLlmProfile();
        profile.setId(30L);
        profile.setProviderName("commandcode");
        profile.setBaseUrl("https://api.commandcode.ai/provider/v1");

        ProviderQuotaResp result = service.queryQuota(profile, "sk-cc-key", false);
        assertEquals("ok", result.getStatus());
        assertEquals("windows", result.getKind());
        assertEquals("15.5", result.getTotalBalance());
        assertEquals(2, result.getWindows().size());
        assertEquals(100, result.getWindows().get(0).getRemainingPct());
        assertNull(result.getWindows().get(0).getResetAt());
        assertEquals(80, result.getWindows().get(1).getRemainingPct());
        assertNotNull(result.getWindows().get(1).getResetAt());
        assertTrue(result.getWindows().get(1).getResetAt().endsWith("Z"));
    }

    @Test
    void unsupportedProvidersNeverTriggerOutboundHttpCall() {
        AtomicInteger calls = new AtomicInteger();
        AtomicReference<ClientRequest> captured = new AtomicReference<>();
        AtomicReference<ClientResponse> resp = new AtomicReference<>();
        ProviderQuotaService service = new ProviderQuotaService(mockClient(calls, captured, resp), objectMapper);

        UserLlmProfile bailian = new UserLlmProfile();
        bailian.setId(4L);
        bailian.setProviderName("aliyun-bailian");
        bailian.setBaseUrl("https://dashscope.aliyuncs.com/compatible-mode/v1");

        UserLlmProfile openai = new UserLlmProfile();
        openai.setId(5L);
        openai.setProviderName("openai");
        openai.setBaseUrl("https://api.openai.com/v1");

        assertFalse(service.supportsQuota(bailian));
        assertFalse(service.supportsQuota(openai));
        assertEquals("unsupported", service.queryQuota(bailian, "sk-b", false).getStatus());
        assertEquals("unsupported", service.queryQuota(openai, "sk-o", false).getStatus());
        assertEquals(0, calls.get());
    }

    @Test
    void quotaErrorsNeverLeakApiKey() {
        AtomicInteger calls = new AtomicInteger();
        AtomicReference<ClientRequest> captured = new AtomicReference<>();
        AtomicReference<ClientResponse> resp = new AtomicReference<>(
                ClientResponse.create(HttpStatus.UNAUTHORIZED)
                        .body("invalid key sk-ultra-secret-value")
                        .build()
        );
        ProviderQuotaService service = new ProviderQuotaService(mockClient(calls, captured, resp), objectMapper);

        UserLlmProfile ds = new UserLlmProfile();
        ds.setId(6L);
        ds.setProviderName("deepseek");
        ds.setBaseUrl("https://api.deepseek.com/v1");

        ProviderQuotaResp result = service.queryQuota(ds, "sk-ultra-secret-value", false);
        assertEquals("error", result.getStatus());
        assertNotNull(result.getMessage());
        assertFalse(result.getMessage().contains("sk-ultra-secret-value"));
    }
}

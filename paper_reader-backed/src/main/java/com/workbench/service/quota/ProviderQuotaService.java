package com.workbench.service.quota;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.workbench.dto.ProviderQuotaResp;
import com.workbench.entity.UserLlmProfile;
import io.netty.channel.ChannelOption;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.client.reactive.ReactorClientHttpConnector;
import org.springframework.stereotype.Service;
import org.springframework.web.reactive.function.client.WebClient;
import reactor.netty.http.client.HttpClient;

import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 多供应商余额 / 滚动窗口额度查询统一调度服务（Strategy 聚合 + 60s TTL 缓存 + 脱敏保护）。
 */
@Slf4j
@Service
public class ProviderQuotaService {

    private static final Duration CACHE_TTL = Duration.ofSeconds(60);
    private static final int CONNECT_TIMEOUT_MS = 5000;

    private final List<ProviderQuotaAdapter> adapters;
    private final Map<Long, CacheEntry> cache = new ConcurrentHashMap<>();

    @Autowired
    public ProviderQuotaService(ObjectMapper objectMapper) {
        this(buildDefaultWebClient(), objectMapper);
    }

    public ProviderQuotaService(WebClient webClient, ObjectMapper objectMapper) {
        this.adapters = Collections.unmodifiableList(Arrays.asList(
                new DeepSeekBalanceAdapter(webClient, objectMapper),
                new SiliconFlowBalanceAdapter(webClient, objectMapper),
                new CommandCodeQuotaAdapter(webClient, objectMapper)
        ));
    }

    private static WebClient buildDefaultWebClient() {
        HttpClient httpClient = HttpClient.create()
                .option(ChannelOption.CONNECT_TIMEOUT_MILLIS, CONNECT_TIMEOUT_MS)
                .responseTimeout(Duration.ofSeconds(5));
        return WebClient.builder()
                .clientConnector(new ReactorClientHttpConnector(httpClient))
                .build();
    }

    /**
     * 判断该档案是否匹配任一支持余额/额度直查的官方白名单适配器。
     */
    public boolean supportsQuota(UserLlmProfile profile) {
        return findAdapter(profile) != null;
    }

    /**
     * 查询指定档案的余额或滚动窗口额度；默认命中 60 秒内存缓存（变更 Key/地址自动失效）。
     */
    public ProviderQuotaResp queryQuota(UserLlmProfile profile, String apiKey, boolean forceRefresh) {
        if (profile == null) {
            return ProviderQuotaResp.builder()
                    .supported(false)
                    .status("unsupported")
                    .kind("none")
                    .message("未找到供应商档案")
                    .queriedAt(LocalDateTime.now())
                    .build();
        }
        ProviderQuotaAdapter adapter = findAdapter(profile);
        if (adapter == null) {
            return ProviderQuotaResp.builder()
                    .profileId(profile.getId())
                    .providerName(profile.getProviderName())
                    .supported(false)
                    .status("unsupported")
                    .kind("none")
                    .message("当前服务商不支持仅凭 API Key 直查余额")
                    .queriedAt(LocalDateTime.now())
                    .build();
        }

        String fingerprint = buildFingerprint(profile);
        Long profileId = profile.getId();
        if (!forceRefresh && profileId != null) {
            CacheEntry entry = cache.get(profileId);
            if (entry != null
                    && entry.fingerprint.equals(fingerprint)
                    && Instant.now().isBefore(entry.expiresAt)) {
                return copyAsCached(entry.response);
            }
        }

        ProviderQuotaResp fresh;
        try {
            fresh = adapter.query(profile, apiKey);
        } catch (Exception ex) {
            log.warn("Quota query failed unexpectedly for profile {}: {}", profileId, ex.getClass().getSimpleName());
            fresh = ProviderQuotaResp.builder()
                    .profileId(profileId)
                    .providerName(profile.getProviderName())
                    .supported(true)
                    .status("error")
                    .kind("none")
                    .message("额度查询失败")
                    .queriedAt(LocalDateTime.now())
                    .build();
        }

        if (profileId != null && fresh != null && "ok".equals(fresh.getStatus())) {
            cache.put(profileId, new CacheEntry(fingerprint, fresh, Instant.now().plus(CACHE_TTL)));
        }
        return fresh;
    }

    /**
     * 档案更新或删除时主动失效缓存。
     */
    public void evictCache(Long profileId) {
        if (profileId != null) {
            cache.remove(profileId);
        }
    }

    private ProviderQuotaAdapter findAdapter(UserLlmProfile profile) {
        if (profile == null) {
            return null;
        }
        for (ProviderQuotaAdapter adapter : adapters) {
            if (adapter.supports(profile)) {
                return adapter;
            }
        }
        return null;
    }

    private String buildFingerprint(UserLlmProfile profile) {
        return (profile.getProviderName() != null ? profile.getProviderName() : "") + "|"
                + (profile.getBaseUrl() != null ? profile.getBaseUrl() : "") + "|"
                + (profile.getApiKeyMasked() != null ? profile.getApiKeyMasked() : "") + "|"
                + (profile.getCustomHeadersJson() != null ? profile.getCustomHeadersJson().hashCode() : 0);
    }

    private ProviderQuotaResp copyAsCached(ProviderQuotaResp src) {
        return ProviderQuotaResp.builder()
                .profileId(src.getProfileId())
                .providerName(src.getProviderName())
                .supported(src.isSupported())
                .status(src.getStatus())
                .kind(src.getKind())
                .currency(src.getCurrency())
                .totalBalance(src.getTotalBalance())
                .grantedBalance(src.getGrantedBalance())
                .toppedUpBalance(src.getToppedUpBalance())
                .isAvailable(src.getIsAvailable())
                .windows(src.getWindows())
                .message(src.getMessage())
                .queriedAt(src.getQueriedAt())
                .cached(true)
                .build();
    }

    private static final class CacheEntry {
        private final String fingerprint;
        private final ProviderQuotaResp response;
        private final Instant expiresAt;

        private CacheEntry(String fingerprint, ProviderQuotaResp response, Instant expiresAt) {
            this.fingerprint = fingerprint;
            this.response = response;
            this.expiresAt = expiresAt;
        }
    }
}

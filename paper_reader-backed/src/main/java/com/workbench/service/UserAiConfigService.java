package com.workbench.service;

import com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.workbench.common.BizException;
import com.workbench.common.CustomLlmHeadersHelper;
import com.workbench.common.ModelContextWindowResolver;
import com.workbench.common.UpstreamErrorFormatter;
import com.workbench.config.AiProperties;
import com.workbench.dto.AiConfigResp;
import com.workbench.dto.AiModelsResp;
import com.workbench.dto.DecryptedLlmConfig;
import com.workbench.dto.LlmProfileResp;
import com.workbench.dto.ProviderQuotaResp;
import com.workbench.dto.TestAiConfigRequest;
import com.workbench.dto.TestAiConfigResp;
import com.workbench.dto.UpdateAiConfigRequest;
import com.workbench.dto.UpsertLlmProfileRequest;
import com.workbench.entity.PaperDoc;
import com.workbench.entity.UserAiConfig;
import com.workbench.entity.UserLlmProfile;
import com.workbench.mapper.PaperDocMapper;
import com.workbench.mapper.UserAiConfigMapper;
import com.workbench.mapper.UserLlmProfileMapper;
import com.workbench.service.quota.ProviderQuotaService;
import io.netty.channel.ChannelOption;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.client.reactive.ReactorClientHttpConnector;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;
import org.springframework.web.reactive.function.client.WebClient;
import reactor.netty.http.client.HttpClient;

import java.net.InetAddress;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.UnknownHostException;
import java.time.Duration;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;

/**
 * 用户个人 AI 模型（OpenAI 兼容）与 MinerU Token 配置、SSRF 校验、连通性探测及免费额度统计服务。
 */
@Slf4j
@Service
public class UserAiConfigService {

    private static final int PROBE_TIMEOUT_SECONDS = 20;
    public static final int MAX_LLM_PROFILES_PER_USER = 20;
    private static final Pattern IPV4_LITERAL_PATTERN =
            Pattern.compile("^\\d{1,3}(\\.\\d{1,3}){3}$");
    private static final List<String> MULTIMODAL_KEYWORDS = Collections.unmodifiableList(
            Arrays.asList(
                    "vl", "vision", "4o", "omni", "qvq", "gemini", "glm-4v", "glm-4.5v",
                    "gpt-5", "gpt-4.1", "claude-3", "claude-sonnet-4", "claude-opus-4", "kimi-k2.5"
            )
    );
    private static final List<String> KNOWN_TEXT_ONLY_PATTERNS = Collections.unmodifiableList(
            Arrays.asList(
                    "deepseek-chat", "deepseek-reasoner", "deepseek-r1", "deepseek-v3",
                    "qwen-turbo", "qwen-long", "qwq", "gpt-3.5", "text-embedding"
            )
    );

    private final UserAiConfigMapper userAiConfigMapper;
    private final PaperDocMapper paperDocMapper;
    private final AiKeyCryptoService aiKeyCryptoService;
    private final AiProperties aiProperties;
    private final ObjectMapper objectMapper;
    private final WebClient probeWebClient;
    private BackgroundEnrichService backgroundEnrichService;
    private UserLlmProfileMapper userLlmProfileMapper;
    private ProviderQuotaService providerQuotaService;

    @Autowired(required = false)
    public void setBackgroundEnrichService(@org.springframework.context.annotation.Lazy BackgroundEnrichService backgroundEnrichService) {
        this.backgroundEnrichService = backgroundEnrichService;
    }

    @Autowired(required = false)
    public void setUserLlmProfileMapper(UserLlmProfileMapper userLlmProfileMapper) {
        this.userLlmProfileMapper = userLlmProfileMapper;
    }

    @Autowired(required = false)
    public void setProviderQuotaService(ProviderQuotaService providerQuotaService) {
        this.providerQuotaService = providerQuotaService;
    }

    @Autowired
    public UserAiConfigService(UserAiConfigMapper userAiConfigMapper,
                               PaperDocMapper paperDocMapper,
                               AiKeyCryptoService aiKeyCryptoService,
                               AiProperties aiProperties,
                               ObjectMapper objectMapper) {
        this(userAiConfigMapper, paperDocMapper, aiKeyCryptoService, aiProperties, objectMapper, buildDefaultProbeClient());
    }

    UserAiConfigService(UserAiConfigMapper userAiConfigMapper,
                        PaperDocMapper paperDocMapper,
                        AiKeyCryptoService aiKeyCryptoService,
                        AiProperties aiProperties,
                        ObjectMapper objectMapper,
                        WebClient probeWebClient) {
        this.userAiConfigMapper = userAiConfigMapper;
        this.paperDocMapper = paperDocMapper;
        this.aiKeyCryptoService = aiKeyCryptoService;
        this.aiProperties = aiProperties;
        this.objectMapper = objectMapper;
        this.probeWebClient = probeWebClient;
    }

    private static WebClient buildDefaultProbeClient() {
        HttpClient httpClient = HttpClient.create()
                .option(ChannelOption.CONNECT_TIMEOUT_MILLIS, PROBE_TIMEOUT_SECONDS * 1000)
                .responseTimeout(Duration.ofSeconds(PROBE_TIMEOUT_SECONDS));
        return WebClient.builder()
                .clientConnector(new ReactorClientHttpConnector(httpClient))
                .build();
    }

    public AiConfigResp getConfig(Long userId) {
        UserAiConfig config = findByUserId(userId);
        int used = countPlatformMineruUsed(userId);
        int limit = aiProperties.getPlatformMineruFreeLimit();

        List<UserLlmProfile> profileEntities = listProfileEntities(userId);
        UserLlmProfile activeProfile = pickActiveProfile(config, profileEntities);

        boolean mineruConfigured = config != null && StringUtils.hasText(config.getMineruTokenEncrypted());
        boolean llmConfigured;
        String providerName;
        String baseUrl;
        String modelName;
        String apiKeyMasked;
        Integer effWindow;
        String effSource;
        Map<String, String> customHeaders;
        LocalDateTime lastVerifiedAt;

        if (activeProfile != null) {
            llmConfigured = isProfileComplete(activeProfile);
            providerName = StringUtils.hasText(activeProfile.getProviderName())
                    ? activeProfile.getProviderName() : "custom";
            baseUrl = activeProfile.getBaseUrl();
            modelName = activeProfile.getModelName();
            apiKeyMasked = activeProfile.getApiKeyMasked();
            effWindow = ModelContextWindowResolver.normalize(activeProfile.getContextWindowTokens());
            effSource = activeProfile.getContextWindowSource();
            customHeaders = CustomLlmHeadersHelper.fromJson(activeProfile.getCustomHeadersJson());
            lastVerifiedAt = activeProfile.getLastVerifiedAt();
        } else {
            llmConfigured = isLlmConfigComplete(config);
            providerName = config != null && StringUtils.hasText(config.getProviderName())
                    ? config.getProviderName() : "custom";
            baseUrl = config != null ? config.getBaseUrl() : null;
            modelName = config != null ? config.getModelName() : null;
            apiKeyMasked = config != null ? config.getApiKeyMasked() : null;
            effWindow = config != null ? ModelContextWindowResolver.normalize(config.getContextWindowTokens()) : null;
            effSource = config != null ? config.getContextWindowSource() : null;
            customHeaders = config != null
                    ? CustomLlmHeadersHelper.fromJson(config.getCustomHeadersJson())
                    : Collections.emptyMap();
            lastVerifiedAt = config != null ? config.getLastVerifiedAt() : null;
        }

        if (effWindow == null && StringUtils.hasText(modelName)) {
            ModelContextWindowResolver.ResolvedWindow resolved =
                    ModelContextWindowResolver.resolveFromRegistry(modelName);
            effWindow = resolved.getTokens();
            effSource = resolved.getSource();
        }

        Long activeProfileId = activeProfile != null ? activeProfile.getId() : null;
        String activeProfileName = activeProfile != null ? activeProfile.getDisplayName() : null;
        List<LlmProfileResp> profileResps = new ArrayList<>(profileEntities.size());
        for (UserLlmProfile p : profileEntities) {
            profileResps.add(toProfileResp(p, activeProfileId));
        }

        return AiConfigResp.builder()
                .llmConfigured(llmConfigured)
                .providerName(providerName)
                .baseUrl(baseUrl)
                .modelName(modelName)
                .apiKeyMasked(apiKeyMasked)
                .mineruConfigured(mineruConfigured)
                .mineruTokenMasked(config != null ? config.getMineruTokenMasked() : null)
                .platformMineruUsed(used)
                .platformMineruLimit(limit)
                .autoEnrichOnShelf(config == null || !Boolean.FALSE.equals(config.getAutoEnrichOnShelf()))
                .contextWindowTokens(effWindow)
                .contextWindowSource(effSource)
                .customHeaders(customHeaders)
                .activeProfileId(activeProfileId)
                .activeProfileName(activeProfileName)
                .profiles(profileResps)
                .lastVerifiedAt(lastVerifiedAt)
                .build();
    }

    /**
     * 确定纯文本黑名单：仅拦截明确不支持图片输入的纯文本/嵌入模型，绝不误杀 claude-* / gpt-4.1 / gpt-5 / glm-4.5v 等新多模态模型。
     */
    public boolean isKnownTextOnlyModel(String modelName) {
        if (!StringUtils.hasText(modelName)) {
            return false;
        }
        String lower = modelName.trim().toLowerCase(Locale.ROOT);
        for (String pattern : KNOWN_TEXT_ONLY_PATTERNS) {
            if (lower.contains(pattern)) {
                return true;
            }
        }
        return false;
    }

    @Transactional(rollbackFor = Exception.class)
    public AiConfigResp updateConfig(Long userId, UpdateAiConfigRequest request) {
        if (request == null) {
            throw BizException.badRequest("请求体不能为空");
        }
        UserAiConfig existing = findByUserId(userId);

        String providerName = StringUtils.hasText(request.getProviderName())
                ? truncate(request.getProviderName().trim(), 64)
                : (existing != null && StringUtils.hasText(existing.getProviderName())
                        ? existing.getProviderName() : "custom");

        String nextBaseUrl = StringUtils.hasText(request.getBaseUrl())
                ? validateAndNormalizeBaseUrl(request.getBaseUrl())
                : (existing != null ? existing.getBaseUrl() : null);

        String nextModelName = StringUtils.hasText(request.getModelName())
                ? truncate(request.getModelName().trim(), 128)
                : (existing != null ? existing.getModelName() : null);

        String nextApiKeyEncrypted = existing != null ? existing.getApiKeyEncrypted() : null;
        String nextApiKeyMasked = existing != null ? existing.getApiKeyMasked() : null;
        boolean llmCredentialChanged = false;
        if (StringUtils.hasText(request.getApiKey())) {
            String rawKey = request.getApiKey().trim();
            nextApiKeyEncrypted = aiKeyCryptoService.encrypt(rawKey);
            nextApiKeyMasked = aiKeyCryptoService.maskKey(rawKey);
            llmCredentialChanged = true;
        }

        if (StringUtils.hasText(nextApiKeyEncrypted)
                && (!StringUtils.hasText(nextBaseUrl) || !StringUtils.hasText(nextModelName))) {
            throw BizException.badRequest("配置 API Key 时请同时填写合法的 Base URL 与模型名称");
        }

        if (existing != null && (!Objects.equals(existing.getBaseUrl(), nextBaseUrl)
                || !Objects.equals(existing.getModelName(), nextModelName))) {
            llmCredentialChanged = true;
        }

        Map<String, String> existingCustomHeaders = existing != null
                ? CustomLlmHeadersHelper.fromJson(existing.getCustomHeadersJson())
                : Collections.emptyMap();
        Map<String, String> nextCustomHeaders = existingCustomHeaders;
        String nextCustomHeadersJson = existing != null ? existing.getCustomHeadersJson() : null;
        if (request.getCustomHeaders() != null) {
            nextCustomHeaders = CustomLlmHeadersHelper.validateAndNormalize(request.getCustomHeaders());
            nextCustomHeadersJson = CustomLlmHeadersHelper.toJson(nextCustomHeaders);
            if (!Objects.equals(existingCustomHeaders, nextCustomHeaders)) {
                llmCredentialChanged = true;
            }
        }

        String nextMineruEncrypted = existing != null ? existing.getMineruTokenEncrypted() : null;
        String nextMineruMasked = existing != null ? existing.getMineruTokenMasked() : null;
        if (Boolean.TRUE.equals(request.getClearMineruToken())) {
            nextMineruEncrypted = null;
            nextMineruMasked = null;
        } else if (StringUtils.hasText(request.getMineruToken())) {
            String rawMineru = request.getMineruToken().trim();
            nextMineruEncrypted = aiKeyCryptoService.encrypt(rawMineru);
            nextMineruMasked = aiKeyCryptoService.maskKey(rawMineru);
        }

        Boolean nextAutoEnrichOnShelf = request.getAutoEnrichOnShelf() != null
                ? request.getAutoEnrichOnShelf()
                : (existing != null && existing.getAutoEnrichOnShelf() != null
                        ? existing.getAutoEnrichOnShelf()
                        : Boolean.TRUE);

        LocalDateTime now = LocalDateTime.now();
        LocalDateTime nextVerifiedAt = llmCredentialChanged
                ? null
                : (existing != null ? existing.getLastVerifiedAt() : null);

        Integer nextContextWindow = existing != null ? existing.getContextWindowTokens() : null;
        String nextContextSource = existing != null ? existing.getContextWindowSource() : null;
        Integer explicitReqWindow = ModelContextWindowResolver.normalize(request.getContextWindowTokens());
        if (request.getContextWindowTokens() != null && explicitReqWindow == null) {
            throw BizException.badRequest("上下文窗口上限需在 8192 ~ 2000000 tokens 之间");
        }
        if (explicitReqWindow != null) {
            nextContextWindow = explicitReqWindow;
            nextContextSource = "user";
        } else if (Boolean.TRUE.equals(request.getClearContextWindow())
                || llmCredentialChanged
                || nextContextWindow == null) {
            // 留空或模型切换时：自动走 /models 接口探测（无 Token 消耗）-> 内置目录 -> 128k 兜底。
            ModelContextWindowResolver.ResolvedWindow resolved = resolveContextWindowAuto(
                    nextBaseUrl,
                    nextModelName,
                    StringUtils.hasText(nextApiKeyEncrypted)
                            ? aiKeyCryptoService.decrypt(nextApiKeyEncrypted)
                            : null,
                    nextCustomHeaders,
                    buildProbeSessionId(userId)
            );
            nextContextWindow = resolved.getTokens();
            nextContextSource = resolved.getSource();
        }

        if (existing == null) {
            UserAiConfig entity = new UserAiConfig();
            entity.setUserId(userId);
            entity.setProviderName(providerName);
            entity.setBaseUrl(nextBaseUrl);
            entity.setModelName(nextModelName);
            entity.setApiKeyEncrypted(nextApiKeyEncrypted);
            entity.setApiKeyMasked(nextApiKeyMasked);
            entity.setMineruTokenEncrypted(nextMineruEncrypted);
            entity.setMineruTokenMasked(nextMineruMasked);
            entity.setAutoEnrichOnShelf(nextAutoEnrichOnShelf);
            entity.setContextWindowTokens(nextContextWindow);
            entity.setContextWindowSource(nextContextSource);
            entity.setCustomHeadersJson(nextCustomHeadersJson);
            entity.setLastVerifiedAt(nextVerifiedAt);
            entity.setCreatedAt(now);
            entity.setUpdatedAt(now);
            userAiConfigMapper.insert(entity);
        } else {
            LambdaUpdateWrapper<UserAiConfig> wrapper = Wrappers.<UserAiConfig>lambdaUpdate()
                    .eq(UserAiConfig::getId, existing.getId())
                    .set(UserAiConfig::getProviderName, providerName)
                    .set(UserAiConfig::getBaseUrl, nextBaseUrl)
                    .set(UserAiConfig::getModelName, nextModelName)
                    .set(UserAiConfig::getApiKeyEncrypted, nextApiKeyEncrypted)
                    .set(UserAiConfig::getApiKeyMasked, nextApiKeyMasked)
                    .set(UserAiConfig::getMineruTokenEncrypted, nextMineruEncrypted)
                    .set(UserAiConfig::getMineruTokenMasked, nextMineruMasked)
                    .set(UserAiConfig::getAutoEnrichOnShelf, nextAutoEnrichOnShelf)
                    .set(UserAiConfig::getContextWindowTokens, nextContextWindow)
                    .set(UserAiConfig::getContextWindowSource, nextContextSource)
                    .set(UserAiConfig::getCustomHeadersJson, nextCustomHeadersJson)
                    .set(UserAiConfig::getLastVerifiedAt, nextVerifiedAt)
                    .set(UserAiConfig::getUpdatedAt, now);
            userAiConfigMapper.update(null, wrapper);
        }

        if (backgroundEnrichService != null) {
            final boolean shouldClearCaches = llmCredentialChanged;
            final String activePaperId = StringUtils.hasText(request.getActivePaperId())
                    ? request.getActivePaperId().trim()
                    : null;
            final DecryptedLlmConfig nextDecrypted = StringUtils.hasText(nextApiKeyEncrypted)
                    && StringUtils.hasText(nextBaseUrl)
                    && StringUtils.hasText(nextModelName)
                    ? DecryptedLlmConfig.builder()
                            .providerName(providerName)
                            .baseUrl(nextBaseUrl)
                            .modelName(nextModelName)
                            .apiKey(aiKeyCryptoService.decrypt(nextApiKeyEncrypted))
                            .mineruToken(StringUtils.hasText(nextMineruEncrypted)
                                    ? aiKeyCryptoService.decrypt(nextMineruEncrypted)
                                    : null)
                            .autoEnrichOnShelf(nextAutoEnrichOnShelf)
                            .customHeaders(nextCustomHeaders)
                            .build()
                    : null;

            if (shouldClearCaches || (activePaperId != null && nextDecrypted != null)) {
                backgroundEnrichService.scheduleAfterCommitOrNow(() -> {
                    if (shouldClearCaches) {
                        backgroundEnrichService.clearUserModelCaches(userId);
                    }
                    if (activePaperId != null && nextDecrypted != null) {
                        backgroundEnrichService.enqueueOwnedPaperIfEligible(userId, activePaperId, nextDecrypted);
                    }
                });
            }
        }

        // 兼容老 PUT /api/v1/ai-config 同步维护激活档案（仅当启用了 user_llm_profile 且传入了 LLM 凭据变更时）
        if (userLlmProfileMapper != null && llmCredentialChanged
                && StringUtils.hasText(nextApiKeyEncrypted)
                && StringUtils.hasText(nextBaseUrl)
                && StringUtils.hasText(nextModelName)) {
            syncLegacyUpdateToActiveProfile(userId, providerName, nextBaseUrl, nextModelName,
                    nextApiKeyEncrypted, nextApiKeyMasked, nextContextWindow, nextContextSource,
                    nextCustomHeadersJson, nextVerifiedAt, now);
        }

        return getConfig(userId);
    }

    /**
     * 新建一条 LLM 供应商配置档案（首条档案或默认 activateImmediately 时立即切换生效）。
     */
    @Transactional(rollbackFor = Exception.class)
    public AiConfigResp createProfile(Long userId, UpsertLlmProfileRequest request) {
        ensureProfileMapperReady();
        if (request == null) {
            throw BizException.badRequest("请求体不能为空");
        }
        List<UserLlmProfile> existingProfiles = listProfileEntities(userId);
        if (existingProfiles.size() >= MAX_LLM_PROFILES_PER_USER) {
            throw BizException.badRequest("最多支持保存 " + MAX_LLM_PROFILES_PER_USER + " 个供应商配置档案");
        }

        String baseUrl = validateAndNormalizeBaseUrl(request.getBaseUrl());
        String providerName = inferProviderName(request.getProviderName(), baseUrl);
        if (!StringUtils.hasText(request.getModelName())) {
            throw BizException.badRequest("模型名称不能为空");
        }
        String modelName = truncate(request.getModelName().trim(), 128);
        if (!StringUtils.hasText(request.getApiKey())) {
            throw BizException.badRequest("新增供应商时 API Key 不能为空");
        }
        String rawKey = request.getApiKey().trim();
        String apiKeyEncrypted = aiKeyCryptoService.encrypt(rawKey);
        String apiKeyMasked = aiKeyCryptoService.maskKey(rawKey);
        String displayName = resolveProfileDisplayName(request.getDisplayName(), providerName, modelName);

        Map<String, String> customHeaders = request.getCustomHeaders() != null
                ? CustomLlmHeadersHelper.validateAndNormalize(request.getCustomHeaders())
                : Collections.emptyMap();
        String customHeadersJson = CustomLlmHeadersHelper.toJson(customHeaders);

        Integer explicitReqWindow = ModelContextWindowResolver.normalize(request.getContextWindowTokens());
        if (request.getContextWindowTokens() != null && explicitReqWindow == null) {
            throw BizException.badRequest("上下文窗口上限需在 8192 ~ 2000000 tokens 之间");
        }
        ModelContextWindowResolver.ResolvedWindow resolvedCtx = explicitReqWindow != null
                ? new ModelContextWindowResolver.ResolvedWindow(explicitReqWindow, "user")
                : resolveContextWindowAuto(baseUrl, modelName, rawKey, customHeaders, buildProbeSessionId(userId));

        int nextSort = existingProfiles.isEmpty() ? 0
                : existingProfiles.stream()
                        .mapToInt(p -> p.getSortOrder() != null ? p.getSortOrder() : 0)
                        .max().orElse(0) + 1;

        LocalDateTime now = LocalDateTime.now();
        UserLlmProfile entity = new UserLlmProfile();
        entity.setUserId(userId);
        entity.setDisplayName(displayName);
        entity.setProviderName(providerName);
        entity.setBaseUrl(baseUrl);
        entity.setModelName(modelName);
        entity.setApiKeyEncrypted(apiKeyEncrypted);
        entity.setApiKeyMasked(apiKeyMasked);
        entity.setContextWindowTokens(resolvedCtx.getTokens());
        entity.setContextWindowSource(resolvedCtx.getSource());
        entity.setCustomHeadersJson(customHeadersJson);
        entity.setSortOrder(nextSort);
        entity.setCreatedAt(now);
        entity.setUpdatedAt(now);
        userLlmProfileMapper.insert(entity);

        boolean shouldActivate = existingProfiles.isEmpty()
                || !Boolean.FALSE.equals(request.getActivateImmediately());
        if (shouldActivate) {
            setActiveProfileAndMirror(userId, entity, now);
            scheduleCacheClearAndOptionalEnrich(userId, true, request.getActivePaperId(), entity);
        }

        return getConfig(userId);
    }

    /**
     * 更新指定供应商配置档案（归属权严格校验；api_key 留空保持原密文不变）。
     */
    @Transactional(rollbackFor = Exception.class)
    public AiConfigResp updateProfile(Long userId, Long profileId, UpsertLlmProfileRequest request) {
        ensureProfileMapperReady();
        if (request == null) {
            throw BizException.badRequest("请求体不能为空");
        }
        UserLlmProfile existing = requireOwnedProfile(userId, profileId);

        String baseUrl = StringUtils.hasText(request.getBaseUrl())
                ? validateAndNormalizeBaseUrl(request.getBaseUrl())
                : existing.getBaseUrl();
        String providerName = inferProviderName(
                StringUtils.hasText(request.getProviderName())
                        ? request.getProviderName() : existing.getProviderName(),
                baseUrl);
        String modelName = StringUtils.hasText(request.getModelName())
                ? truncate(request.getModelName().trim(), 128)
                : existing.getModelName();
        String displayName = StringUtils.hasText(request.getDisplayName())
                ? truncate(request.getDisplayName().trim(), 64)
                : existing.getDisplayName();

        String apiKeyEncrypted = existing.getApiKeyEncrypted();
        String apiKeyMasked = existing.getApiKeyMasked();
        boolean credentialChanged = !Objects.equals(existing.getBaseUrl(), baseUrl)
                || !Objects.equals(existing.getModelName(), modelName);
        if (StringUtils.hasText(request.getApiKey())) {
            String rawKey = request.getApiKey().trim();
            apiKeyEncrypted = aiKeyCryptoService.encrypt(rawKey);
            apiKeyMasked = aiKeyCryptoService.maskKey(rawKey);
            credentialChanged = true;
        }

        Map<String, String> existingHeaders = CustomLlmHeadersHelper.fromJson(existing.getCustomHeadersJson());
        Map<String, String> nextHeaders = existingHeaders;
        String nextHeadersJson = existing.getCustomHeadersJson();
        if (request.getCustomHeaders() != null) {
            nextHeaders = CustomLlmHeadersHelper.validateAndNormalize(request.getCustomHeaders());
            nextHeadersJson = CustomLlmHeadersHelper.toJson(nextHeaders);
            if (!Objects.equals(existingHeaders, nextHeaders)) {
                credentialChanged = true;
            }
        }

        Integer nextCtxWindow = existing.getContextWindowTokens();
        String nextCtxSource = existing.getContextWindowSource();
        Integer explicitReqWindow = ModelContextWindowResolver.normalize(request.getContextWindowTokens());
        if (request.getContextWindowTokens() != null && explicitReqWindow == null) {
            throw BizException.badRequest("上下文窗口上限需在 8192 ~ 2000000 tokens 之间");
        }
        if (explicitReqWindow != null) {
            nextCtxWindow = explicitReqWindow;
            nextCtxSource = "user";
        } else if (Boolean.TRUE.equals(request.getClearContextWindow())
                || credentialChanged
                || nextCtxWindow == null) {
            String plainKey = StringUtils.hasText(apiKeyEncrypted)
                    ? aiKeyCryptoService.decrypt(apiKeyEncrypted) : null;
            ModelContextWindowResolver.ResolvedWindow resolved = resolveContextWindowAuto(
                    baseUrl, modelName, plainKey, nextHeaders, buildProbeSessionId(userId));
            nextCtxWindow = resolved.getTokens();
            nextCtxSource = resolved.getSource();
        }

        LocalDateTime now = LocalDateTime.now();
        LocalDateTime nextVerifiedAt = credentialChanged ? null : existing.getLastVerifiedAt();
        Boolean nextTestOk = credentialChanged ? null : existing.getLastTestOk();
        Integer nextTestLatency = credentialChanged ? null : existing.getLastTestLatencyMs();
        String nextTestMsg = credentialChanged ? null : existing.getLastTestMessage();

        userLlmProfileMapper.update(
                null,
                Wrappers.<UserLlmProfile>lambdaUpdate()
                        .eq(UserLlmProfile::getId, existing.getId())
                        .eq(UserLlmProfile::getUserId, userId)
                        .set(UserLlmProfile::getDisplayName, displayName)
                        .set(UserLlmProfile::getProviderName, providerName)
                        .set(UserLlmProfile::getBaseUrl, baseUrl)
                        .set(UserLlmProfile::getModelName, modelName)
                        .set(UserLlmProfile::getApiKeyEncrypted, apiKeyEncrypted)
                        .set(UserLlmProfile::getApiKeyMasked, apiKeyMasked)
                        .set(UserLlmProfile::getContextWindowTokens, nextCtxWindow)
                        .set(UserLlmProfile::getContextWindowSource, nextCtxSource)
                        .set(UserLlmProfile::getCustomHeadersJson, nextHeadersJson)
                        .set(UserLlmProfile::getLastVerifiedAt, nextVerifiedAt)
                        .set(UserLlmProfile::getLastTestOk, nextTestOk)
                        .set(UserLlmProfile::getLastTestLatencyMs, nextTestLatency)
                        .set(UserLlmProfile::getLastTestMessage, nextTestMsg)
                        .set(UserLlmProfile::getUpdatedAt, now)
        );

        if (providerQuotaService != null) {
            providerQuotaService.evictCache(existing.getId());
        }

        UserLlmProfile updated = new UserLlmProfile();
        updated.setId(existing.getId());
        updated.setUserId(userId);
        updated.setDisplayName(displayName);
        updated.setProviderName(providerName);
        updated.setBaseUrl(baseUrl);
        updated.setModelName(modelName);
        updated.setApiKeyEncrypted(apiKeyEncrypted);
        updated.setApiKeyMasked(apiKeyMasked);
        updated.setContextWindowTokens(nextCtxWindow);
        updated.setContextWindowSource(nextCtxSource);
        updated.setCustomHeadersJson(nextHeadersJson);
        updated.setLastVerifiedAt(nextVerifiedAt);

        UserAiConfig cfg = findByUserId(userId);
        boolean isActive = cfg != null && Objects.equals(cfg.getActiveLlmProfileId(), existing.getId());
        if (isActive || Boolean.TRUE.equals(request.getActivateImmediately())) {
            setActiveProfileAndMirror(userId, updated, now);
            scheduleCacheClearAndOptionalEnrich(userId, credentialChanged || !isActive, request.getActivePaperId(), updated);
        }

        return getConfig(userId);
    }

    /**
     * 一键切换激活指定供应商档案（单事务更新指针 + 镜像旧列 + 清理旧模型缓存）。
     */
    @Transactional(rollbackFor = Exception.class)
    public AiConfigResp activateProfile(Long userId, Long profileId, String activePaperId) {
        ensureProfileMapperReady();
        UserLlmProfile target = requireOwnedProfile(userId, profileId);
        LocalDateTime now = LocalDateTime.now();
        setActiveProfileAndMirror(userId, target, now);
        scheduleCacheClearAndOptionalEnrich(userId, true, activePaperId, target);
        return getConfig(userId);
    }

    /**
     * 复制指定供应商档案（保留地址/预设/请求头与独立密文拷贝，方便配置同服务商多模型）。
     */
    @Transactional(rollbackFor = Exception.class)
    public AiConfigResp duplicateProfile(Long userId, Long profileId) {
        ensureProfileMapperReady();
        UserLlmProfile src = requireOwnedProfile(userId, profileId);
        List<UserLlmProfile> existingProfiles = listProfileEntities(userId);
        if (existingProfiles.size() >= MAX_LLM_PROFILES_PER_USER) {
            throw BizException.badRequest("最多支持保存 " + MAX_LLM_PROFILES_PER_USER + " 个供应商配置档案");
        }
        int nextSort = existingProfiles.stream()
                .mapToInt(p -> p.getSortOrder() != null ? p.getSortOrder() : 0)
                .max().orElse(0) + 1;
        String baseName = StringUtils.hasText(src.getDisplayName()) ? src.getDisplayName().trim() : "供应商";
        String copyName = baseName.length() + 3 <= 64 ? baseName + " 副本" : baseName.substring(0, 61) + " 副本";

        LocalDateTime now = LocalDateTime.now();
        UserLlmProfile copy = new UserLlmProfile();
        copy.setUserId(userId);
        copy.setDisplayName(copyName);
        copy.setProviderName(src.getProviderName());
        copy.setBaseUrl(src.getBaseUrl());
        copy.setModelName(src.getModelName());
        copy.setApiKeyEncrypted(src.getApiKeyEncrypted());
        copy.setApiKeyMasked(src.getApiKeyMasked());
        copy.setContextWindowTokens(src.getContextWindowTokens());
        copy.setContextWindowSource(src.getContextWindowSource());
        copy.setCustomHeadersJson(src.getCustomHeadersJson());
        copy.setSortOrder(nextSort);
        copy.setCreatedAt(now);
        copy.setUpdatedAt(now);
        userLlmProfileMapper.insert(copy);
        return getConfig(userId);
    }

    /**
     * 删除指定供应商档案（若删除的是当前激活档案，自动回退至剩余排序第一条，无剩余置 NULL）。
     */
    @Transactional(rollbackFor = Exception.class)
    public AiConfigResp deleteProfile(Long userId, Long profileId) {
        ensureProfileMapperReady();
        UserLlmProfile target = requireOwnedProfile(userId, profileId);
        userLlmProfileMapper.delete(
                Wrappers.<UserLlmProfile>lambdaQuery()
                        .eq(UserLlmProfile::getId, target.getId())
                        .eq(UserLlmProfile::getUserId, userId)
        );
        if (providerQuotaService != null) {
            providerQuotaService.evictCache(target.getId());
        }

        UserAiConfig cfg = findByUserId(userId);
        if (cfg != null && Objects.equals(cfg.getActiveLlmProfileId(), target.getId())) {
            List<UserLlmProfile> remaining = listProfileEntities(userId);
            LocalDateTime now = LocalDateTime.now();
            if (!remaining.isEmpty()) {
                setActiveProfileAndMirror(userId, remaining.get(0), now);
                scheduleCacheClearAndOptionalEnrich(userId, true, null, remaining.get(0));
            } else {
                clearActiveProfileAndMirror(userId, cfg, now);
                if (backgroundEnrichService != null) {
                    backgroundEnrichService.scheduleAfterCommitOrNow(
                            () -> backgroundEnrichService.clearUserModelCaches(userId));
                }
            }
        }
        return getConfig(userId);
    }

    /**
     * 查询指定供应商档案的余额 / 滚动窗口额度（仅对官方白名单支持的服务商发起外网请求）。
     */
    public ProviderQuotaResp queryProfileQuota(Long userId, Long profileId, boolean forceRefresh) {
        ensureProfileMapperReady();
        UserLlmProfile profile = requireOwnedProfile(userId, profileId);
        if (providerQuotaService == null || !providerQuotaService.supportsQuota(profile)) {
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
        String apiKey = StringUtils.hasText(profile.getApiKeyEncrypted())
                ? aiKeyCryptoService.decrypt(profile.getApiKeyEncrypted())
                : null;
        if (!StringUtils.hasText(apiKey)) {
            return ProviderQuotaResp.builder()
                    .profileId(profile.getId())
                    .providerName(profile.getProviderName())
                    .supported(true)
                    .status("error")
                    .kind("none")
                    .message("缺少有效 API Key")
                    .queriedAt(LocalDateTime.now())
                    .build();
        }
        return providerQuotaService.queryQuota(profile, apiKey, forceRefresh);
    }

    /**
     * 测试指定已保存供应商档案的连通性（支持传入未保存草稿字段覆盖测通），并将结果回写至该档案。
     */
    public TestAiConfigResp testProfile(Long userId, Long profileId, TestAiConfigRequest request) {
        ensureProfileMapperReady();
        requireOwnedProfile(userId, profileId);
        TestAiConfigRequest effectiveReq = request != null ? request : new TestAiConfigRequest();
        effectiveReq.setProfileId(profileId);
        return testConfig(userId, effectiveReq);
    }

    public TestAiConfigResp testConfig(Long userId, TestAiConfigRequest request) {
        UserAiConfig existing = findByUserId(userId);
        UserLlmProfile targetProfile = resolveTargetProfileForProbe(userId, existing, request);

        String fallbackBaseUrl = targetProfile != null ? targetProfile.getBaseUrl()
                : (existing != null ? existing.getBaseUrl() : null);
        String fallbackModelName = targetProfile != null ? targetProfile.getModelName()
                : (existing != null ? existing.getModelName() : null);
        String fallbackEncryptedKey = targetProfile != null ? targetProfile.getApiKeyEncrypted()
                : (existing != null ? existing.getApiKeyEncrypted() : null);
        String fallbackHeadersJson = targetProfile != null ? targetProfile.getCustomHeadersJson()
                : (existing != null ? existing.getCustomHeadersJson() : null);

        String rawBaseUrl = request != null && StringUtils.hasText(request.getBaseUrl())
                ? request.getBaseUrl() : fallbackBaseUrl;
        String modelName = request != null && StringUtils.hasText(request.getModelName())
                ? request.getModelName().trim() : fallbackModelName;
        String apiKey = request != null && StringUtils.hasText(request.getApiKey())
                ? request.getApiKey().trim()
                : (StringUtils.hasText(fallbackEncryptedKey)
                        ? aiKeyCryptoService.decrypt(fallbackEncryptedKey)
                        : null);

        if (!StringUtils.hasText(rawBaseUrl) || !StringUtils.hasText(modelName) || !StringUtils.hasText(apiKey)) {
            throw BizException.badRequest("请先填写 Base URL、模型名称与 API Key");
        }

        String normalizedBaseUrl = validateAndNormalizeBaseUrl(rawBaseUrl);
        Map<String, String> effectiveCustomHeaders = (request != null && request.getCustomHeaders() != null)
                ? CustomLlmHeadersHelper.validateAndNormalize(request.getCustomHeaders())
                : CustomLlmHeadersHelper.fromJson(fallbackHeadersJson);
        String probeSessionId = buildProbeSessionId(userId);
        String probeUrl = normalizedBaseUrl.endsWith("/chat/completions")
                ? normalizedBaseUrl
                : normalizedBaseUrl + "/chat/completions";

        Map<String, Object> msg = new HashMap<>();
        msg.put("role", "user");
        msg.put("content", "hi");

        Map<String, Object> body = new HashMap<>();
        body.put("model", modelName);
        body.put("messages", Collections.singletonList(msg));
        // 顶层参数防 Thinking 模型长时间思考超时（禁止嵌套 extra_body）
        body.put("max_tokens", 16);
        body.put("enable_thinking", false);

        long startNanos = System.nanoTime();
        try {
            ProbeOutcome outcome = sendChatProbe(probeUrl, apiKey, body, effectiveCustomHeaders, probeSessionId);
            // 仅对 400/422 快速返回逐级降级：先去掉 enable_thinking，仍 400/422 再去掉 max_tokens；401/403 与超时绝不重试
            if (outcome != null && !outcome.success && isParamDowngradeStatus(outcome.statusCode)) {
                Map<String, Object> bodyNoThinking = new HashMap<>(body);
                bodyNoThinking.remove("enable_thinking");
                outcome = sendChatProbe(probeUrl, apiKey, bodyNoThinking, effectiveCustomHeaders, probeSessionId);

                if (outcome != null && !outcome.success && isParamDowngradeStatus(outcome.statusCode)) {
                    Map<String, Object> minimalBody = new HashMap<>(bodyNoThinking);
                    minimalBody.remove("max_tokens");
                    outcome = sendChatProbe(probeUrl, apiKey, minimalBody, effectiveCustomHeaders, probeSessionId);
                }
            }

            long latencyMs = Math.max(1L, (System.nanoTime() - startNanos) / 1_000_000L);
            if (outcome != null && outcome.success) {
                Integer savedCtxWin = targetProfile != null ? targetProfile.getContextWindowTokens()
                        : (existing != null ? existing.getContextWindowTokens() : null);
                String savedCtxSrc = targetProfile != null ? targetProfile.getContextWindowSource()
                        : (existing != null ? existing.getContextWindowSource() : null);
                ModelContextWindowResolver.ResolvedWindow detected =
                        ("user".equals(savedCtxSrc)
                                && ModelContextWindowResolver.normalize(savedCtxWin) != null)
                                ? new ModelContextWindowResolver.ResolvedWindow(savedCtxWin, "user")
                                : resolveContextWindowAuto(
                                        normalizedBaseUrl, modelName, apiKey, effectiveCustomHeaders, probeSessionId);
                LocalDateTime now = LocalDateTime.now();
                if (targetProfile != null && userLlmProfileMapper != null) {
                    userLlmProfileMapper.update(
                            null,
                            Wrappers.<UserLlmProfile>lambdaUpdate()
                                    .eq(UserLlmProfile::getId, targetProfile.getId())
                                    .eq(UserLlmProfile::getUserId, userId)
                                    .set(UserLlmProfile::getLastVerifiedAt, now)
                                    .set(UserLlmProfile::getLastTestOk, Boolean.TRUE)
                                    .set(UserLlmProfile::getLastTestLatencyMs, (int) Math.min(Integer.MAX_VALUE, latencyMs))
                                    .set(UserLlmProfile::getLastTestMessage, "连通性测试成功")
                                    .set(UserLlmProfile::getContextWindowTokens, detected.getTokens())
                                    .set(UserLlmProfile::getContextWindowSource, detected.getSource())
                                    .set(UserLlmProfile::getUpdatedAt, now)
                    );
                }
                if (existing != null && (targetProfile == null
                        || Objects.equals(existing.getActiveLlmProfileId(), targetProfile.getId()))) {
                    userAiConfigMapper.update(
                            null,
                            Wrappers.<UserAiConfig>lambdaUpdate()
                                    .eq(UserAiConfig::getId, existing.getId())
                                    .set(UserAiConfig::getLastVerifiedAt, now)
                                    .set(UserAiConfig::getContextWindowTokens, detected.getTokens())
                                    .set(UserAiConfig::getContextWindowSource, detected.getSource())
                                    .set(UserAiConfig::getUpdatedAt, now)
                    );
                }
                return TestAiConfigResp.builder()
                        .ok(true)
                        .latencyMs(latencyMs)
                        .model(modelName)
                        .contextWindowTokens(detected.getTokens())
                        .contextWindowSource(detected.getSource())
                        .message("连通性测试成功")
                        .build();
            }

            int statusCode = outcome != null ? outcome.statusCode : 0;
            String rawOutcomeBody = outcome != null ? outcome.body : "";
            log.warn(
                    "upstream_error stage=ai_config_probe http_status={} error_code={} retry_after={} request_id={} model={} host={} body={}",
                    statusCode,
                    UpstreamErrorFormatter.classifyHttpCode(statusCode, rawOutcomeBody),
                    outcome != null && StringUtils.hasText(outcome.retryAfter) ? outcome.retryAfter : "-",
                    outcome != null && StringUtils.hasText(outcome.requestId) ? outcome.requestId : "-",
                    modelName,
                    UpstreamErrorFormatter.extractHost(normalizedBaseUrl),
                    UpstreamErrorFormatter.formatBodyForLog(rawOutcomeBody, apiKey, aiKeyCryptoService.maskKey(apiKey))
            );
            String errMsg = extractUpstreamErrorMessage(statusCode, rawOutcomeBody);
            persistProfileTestFailure(userId, targetProfile, latencyMs, errMsg);
            return TestAiConfigResp.builder()
                    .ok(false)
                    .latencyMs(latencyMs)
                    .model(modelName)
                    .message(errMsg)
                    .build();
        } catch (Exception ex) {
            long latencyMs = Math.max(1L, (System.nanoTime() - startNanos) / 1_000_000L);
            log.warn("LLM connectivity test failed for user {}: {}", userId, maskSecretInMessage(ex.getMessage(), apiKey));
            String msgText = isTimeoutException(ex)
                    ? "请求目标服务超时（" + PROBE_TIMEOUT_SECONDS + "秒）。若配置了 Thinking/推理型模型，建议更换常规视觉模型（如 qwen3-vl-plus、gpt-4o）"
                    : UpstreamErrorFormatter.formatTransportError(ex, apiKey, aiKeyCryptoService.maskKey(apiKey));
            persistProfileTestFailure(userId, targetProfile, latencyMs, msgText);
            return TestAiConfigResp.builder()
                    .ok(false)
                    .latencyMs(latencyMs)
                    .model(modelName)
                    .message(msgText)
                    .build();
        }
    }

    private ProbeOutcome sendChatProbe(String probeUrl,
                                       String apiKey,
                                       Map<String, Object> body,
                                       Map<String, String> customHeaders,
                                       String sessionId) {
        return probeWebClient.post()
                .uri(probeUrl)
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + apiKey)
                .headers(headers -> CustomLlmHeadersHelper.applyToWebClientHeaders(headers, customHeaders, sessionId))
                .contentType(MediaType.APPLICATION_JSON)
                .accept(MediaType.APPLICATION_JSON)
                .bodyValue(body)
                .exchangeToMono(resp -> {
                    HttpStatus status = resp.statusCode();
                    HttpHeaders respHeaders = resp.headers().asHttpHeaders();
                    String reqId = UpstreamErrorFormatter.extractRequestId(respHeaders);
                    String retryAfter = respHeaders.getFirst(HttpHeaders.RETRY_AFTER);
                    return resp.bodyToMono(String.class)
                            .defaultIfEmpty("")
                            .map(raw -> new ProbeOutcome(status.is2xxSuccessful(), status.value(), raw, reqId, retryAfter));
                })
                .block(Duration.ofSeconds(PROBE_TIMEOUT_SECONDS));
    }

    private boolean isParamDowngradeStatus(int statusCode) {
        return statusCode == 400 || statusCode == 422;
    }

    private boolean isTimeoutException(Throwable ex) {
        Throwable cursor = ex;
        while (cursor != null) {
            if (cursor instanceof java.util.concurrent.TimeoutException
                    || cursor.getClass().getSimpleName().toLowerCase(Locale.ROOT).contains("timeout")) {
                return true;
            }
            String m = cursor.getMessage();
            if (m != null && m.toLowerCase(Locale.ROOT).contains("timeout")) {
                return true;
            }
            cursor = cursor.getCause();
        }
        return false;
    }

    public AiModelsResp listModels(Long userId, TestAiConfigRequest request) {
        UserAiConfig existing = findByUserId(userId);
        UserLlmProfile targetProfile = resolveTargetProfileForProbe(userId, existing, request);

        String fallbackBaseUrl = targetProfile != null ? targetProfile.getBaseUrl()
                : (existing != null ? existing.getBaseUrl() : null);
        String fallbackEncryptedKey = targetProfile != null ? targetProfile.getApiKeyEncrypted()
                : (existing != null ? existing.getApiKeyEncrypted() : null);
        String fallbackHeadersJson = targetProfile != null ? targetProfile.getCustomHeadersJson()
                : (existing != null ? existing.getCustomHeadersJson() : null);

        String rawBaseUrl = request != null && StringUtils.hasText(request.getBaseUrl())
                ? request.getBaseUrl() : fallbackBaseUrl;
        String apiKey = request != null && StringUtils.hasText(request.getApiKey())
                ? request.getApiKey().trim()
                : (StringUtils.hasText(fallbackEncryptedKey)
                        ? aiKeyCryptoService.decrypt(fallbackEncryptedKey)
                        : null);

        if (!StringUtils.hasText(rawBaseUrl) || !StringUtils.hasText(apiKey)) {
            throw BizException.badRequest("请先填写 Base URL 与 API Key");
        }

        String normalizedBaseUrl = validateAndNormalizeBaseUrl(rawBaseUrl);
        Map<String, String> effectiveCustomHeaders = (request != null && request.getCustomHeaders() != null)
                ? CustomLlmHeadersHelper.validateAndNormalize(request.getCustomHeaders())
                : CustomLlmHeadersHelper.fromJson(fallbackHeadersJson);
        String probeSessionId = buildProbeSessionId(userId);
        if (normalizedBaseUrl.endsWith("/chat/completions")) {
            normalizedBaseUrl = normalizedBaseUrl.substring(0, normalizedBaseUrl.length() - "/chat/completions".length());
        }
        String modelsUrl = normalizedBaseUrl + "/models";

        ProbeOutcome outcome;
        try {
            outcome = probeWebClient.get()
                    .uri(modelsUrl)
                    .header(HttpHeaders.AUTHORIZATION, "Bearer " + apiKey)
                    .headers(headers -> CustomLlmHeadersHelper.applyToWebClientHeaders(headers, effectiveCustomHeaders, probeSessionId))
                    .accept(MediaType.APPLICATION_JSON)
                    .exchangeToMono(resp -> {
                        HttpStatus status = resp.statusCode();
                        HttpHeaders respHeaders = resp.headers().asHttpHeaders();
                        String reqId = UpstreamErrorFormatter.extractRequestId(respHeaders);
                        String retryAfter = respHeaders.getFirst(HttpHeaders.RETRY_AFTER);
                        return resp.bodyToMono(String.class)
                                .defaultIfEmpty("")
                                .map(raw -> new ProbeOutcome(status.is2xxSuccessful(), status.value(), raw, reqId, retryAfter));
                    })
                    .block(Duration.ofSeconds(PROBE_TIMEOUT_SECONDS));
        } catch (Exception ex) {
            log.warn("Fetch models failed for user {}: {}", userId, maskSecretInMessage(ex.getMessage(), apiKey));
            throw BizException.badGateway("拉取模型列表失败: "
                    + UpstreamErrorFormatter.formatTransportError(ex, apiKey, aiKeyCryptoService.maskKey(apiKey)));
        }

        if (outcome == null) {
            throw BizException.badGateway("上游模型服务未返回响应");
        }
        if (!outcome.success) {
            log.warn(
                    "upstream_error stage=list_models http_status={} error_code={} retry_after={} request_id={} model=- host={} body={}",
                    outcome.statusCode,
                    UpstreamErrorFormatter.classifyHttpCode(outcome.statusCode, outcome.body),
                    StringUtils.hasText(outcome.retryAfter) ? outcome.retryAfter : "-",
                    StringUtils.hasText(outcome.requestId) ? outcome.requestId : "-",
                    UpstreamErrorFormatter.extractHost(normalizedBaseUrl),
                    UpstreamErrorFormatter.formatBodyForLog(outcome.body, apiKey, aiKeyCryptoService.maskKey(apiKey))
            );
            throw mapModelsHttpFailure(outcome.statusCode, outcome.body, apiKey);
        }

        List<String> models = parseAndSortModels(outcome.body);
        return AiModelsResp.builder()
                .models(models)
                .count(models.size())
                .build();
    }

    @Transactional(rollbackFor = Exception.class)
    public AiConfigResp deleteConfig(Long userId) {
        if (userLlmProfileMapper != null) {
            List<UserLlmProfile> existingProfiles = listProfileEntities(userId);
            if (providerQuotaService != null) {
                for (UserLlmProfile p : existingProfiles) {
                    providerQuotaService.evictCache(p.getId());
                }
            }
            userLlmProfileMapper.delete(
                    Wrappers.<UserLlmProfile>lambdaQuery().eq(UserLlmProfile::getUserId, userId)
            );
        }
        userAiConfigMapper.delete(
                Wrappers.<UserAiConfig>lambdaQuery().eq(UserAiConfig::getUserId, userId)
        );
        return getConfig(userId);
    }

    public DecryptedLlmConfig getOptionalDecryptedConfig(Long userId) {
        UserAiConfig config = findByUserId(userId);
        List<UserLlmProfile> profiles = listProfileEntities(userId);
        UserLlmProfile activeProfile = pickActiveProfile(config, profiles);
        if (config == null && activeProfile == null) {
            return null;
        }
        String decryptedMineruToken = config != null && StringUtils.hasText(config.getMineruTokenEncrypted())
                ? aiKeyCryptoService.decrypt(config.getMineruTokenEncrypted())
                : null;
        boolean autoEnrich = config == null || !Boolean.FALSE.equals(config.getAutoEnrichOnShelf());

        String providerName;
        String baseUrl;
        String modelName;
        String decryptedApiKey;
        Integer effWindow;
        String effSource;
        Map<String, String> customHeaders;

        if (activeProfile != null) {
            providerName = activeProfile.getProviderName();
            baseUrl = activeProfile.getBaseUrl();
            modelName = activeProfile.getModelName();
            decryptedApiKey = StringUtils.hasText(activeProfile.getApiKeyEncrypted())
                    ? aiKeyCryptoService.decrypt(activeProfile.getApiKeyEncrypted())
                    : null;
            effWindow = ModelContextWindowResolver.normalize(activeProfile.getContextWindowTokens());
            effSource = activeProfile.getContextWindowSource();
            customHeaders = CustomLlmHeadersHelper.fromJson(activeProfile.getCustomHeadersJson());
        } else {
            providerName = config.getProviderName();
            baseUrl = config.getBaseUrl();
            modelName = config.getModelName();
            decryptedApiKey = StringUtils.hasText(config.getApiKeyEncrypted())
                    ? aiKeyCryptoService.decrypt(config.getApiKeyEncrypted())
                    : null;
            effWindow = ModelContextWindowResolver.normalize(config.getContextWindowTokens());
            effSource = config.getContextWindowSource();
            customHeaders = CustomLlmHeadersHelper.fromJson(config.getCustomHeadersJson());
        }

        if (effWindow == null && StringUtils.hasText(modelName)) {
            ModelContextWindowResolver.ResolvedWindow resolved =
                    ModelContextWindowResolver.resolveFromRegistry(modelName);
            effWindow = resolved.getTokens();
            effSource = resolved.getSource();
        }
        return DecryptedLlmConfig.builder()
                .providerName(providerName)
                .baseUrl(baseUrl)
                .modelName(modelName)
                .apiKey(decryptedApiKey)
                .mineruToken(decryptedMineruToken)
                .autoEnrichOnShelf(autoEnrich)
                .contextWindowTokens(effWindow)
                .contextWindowSource(effSource)
                .customHeaders(customHeaders)
                .build();
    }

    /**
     * 零 Token 消耗探测模型上下文上限：优先调用 GET {baseUrl}/models 读取元数据，未命中则回落内置目录 -> 128k 兜底。
     */
    private ModelContextWindowResolver.ResolvedWindow resolveContextWindowAuto(String baseUrl,
                                                                               String modelName,
                                                                               String apiKey,
                                                                               Map<String, String> customHeaders,
                                                                               String sessionId) {
        if (StringUtils.hasText(baseUrl) && StringUtils.hasText(modelName) && StringUtils.hasText(apiKey)) {
            try {
                String normalizedBaseUrl = validateAndNormalizeBaseUrl(baseUrl);
                ProbeOutcome outcome = probeWebClient.get()
                        .uri(normalizedBaseUrl + "/models")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + apiKey)
                        .headers(headers -> CustomLlmHeadersHelper.applyToWebClientHeaders(headers, customHeaders, sessionId))
                        .accept(MediaType.APPLICATION_JSON)
                        .exchangeToMono(resp -> {
                            HttpStatus status = resp.statusCode();
                            return resp.bodyToMono(String.class)
                                    .defaultIfEmpty("")
                                    .map(raw -> new ProbeOutcome(status.is2xxSuccessful(), status.value(), raw));
                        })
                        .block(Duration.ofSeconds(5));
                if (outcome != null && outcome.success) {
                    ModelContextWindowResolver.ResolvedWindow probed =
                            ModelContextWindowResolver.resolveFromModelsResponse(
                                    outcome.body, modelName, objectMapper);
                    if (probed != null) {
                        return probed;
                    }
                }
            } catch (Exception ex) {
                log.debug("Skipped /models context window probe for {}: {}", modelName, ex.getMessage());
            }
        }
        return ModelContextWindowResolver.resolveFromRegistry(modelName);
    }

    public DecryptedLlmConfig requireDecryptedLlmConfig(Long userId) {
        DecryptedLlmConfig config = getOptionalDecryptedConfig(userId);
        if (config == null || !config.hasLlmKey()
                || !StringUtils.hasText(config.getBaseUrl())
                || !StringUtils.hasText(config.getModelName())) {
            throw BizException.forbidden("请先在「AI 配置」中填写你的 API Key 以解锁 AI 功能");
        }
        return config;
    }

    public int countPlatformMineruUsed(Long userId) {
        Long count = paperDocMapper.selectCount(
                Wrappers.<PaperDoc>lambdaQuery()
                        .eq(PaperDoc::getCreatedBy, userId)
                        .eq(PaperDoc::getUsedPlatformMineru, true)
                        .in(PaperDoc::getParseStatus, Arrays.asList("PROCESSING", "READY"))
        );
        return count != null ? count.intValue() : 0;
    }

    /**
     * 严格校验并规范化 OpenAI 兼容 Base URL：
     * 仅允许 https:// 公网地址与本地 http://localhost / http://127.0.0.1，拒绝内网与云元数据 SSRF 地址。
     */
    public String validateAndNormalizeBaseUrl(String rawUrl) {
        if (!StringUtils.hasText(rawUrl)) {
            throw BizException.badRequest("Base URL 不能为空");
        }
        String trimmed = rawUrl.trim();
        if (trimmed.length() > 255) {
            throw BizException.badRequest("Base URL 长度不能超过 255");
        }
        URI uri;
        try {
            uri = new URI(trimmed);
        } catch (URISyntaxException ex) {
            throw BizException.badRequest("Base URL 格式不合法");
        }

        String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase(Locale.ROOT) : "";
        if (!"https".equals(scheme) && !"http".equals(scheme)) {
            throw BizException.badRequest("Base URL 仅支持 https:// 或本地 http://localhost / http://127.0.0.1");
        }
        if (StringUtils.hasText(uri.getRawUserInfo())) {
            throw BizException.badRequest("Base URL 不允许包含认证凭据");
        }
        if (StringUtils.hasText(uri.getRawQuery()) || StringUtils.hasText(uri.getRawFragment())) {
            throw BizException.badRequest("Base URL 不应包含查询参数或锚点");
        }
        String rawHost = uri.getHost();
        if (!StringUtils.hasText(rawHost)) {
            throw BizException.badRequest("Base URL 缺少合法主机名");
        }
        int port = uri.getPort();
        if (port < -1 || port == 0 || port > 65535) {
            throw BizException.badRequest("Base URL 端口不合法");
        }

        String host = stripIpv6Brackets(rawHost.trim().toLowerCase(Locale.ROOT));
        if ("http".equals(scheme)) {
            if (!"localhost".equals(host) && !"127.0.0.1".equals(host)) {
                throw BizException.badRequest("仅允许 https:// 公网地址或本地 http://localhost / http://127.0.0.1");
            }
        } else {
            validateHttpsHostNotInternal(host);
        }

        String normalizedPath = uri.getRawPath() != null ? uri.getRawPath() : "";
        while (normalizedPath.endsWith("/")) {
            normalizedPath = normalizedPath.substring(0, normalizedPath.length() - 1);
        }
        String hostPart = host.contains(":") ? "[" + host + "]" : host;
        String portPart = port > 0 ? ":" + port : "";
        return scheme + "://" + hostPart + portPart + normalizedPath;
    }

    private void validateHttpsHostNotInternal(String host) {
        if ("localhost".equals(host)
                || host.endsWith(".localhost")
                || host.endsWith(".local")
                || host.endsWith(".internal")
                || "metadata".equals(host)
                || "metadata.google.internal".equals(host)
                || "metadata.azure.internal".equals(host)) {
            throw BizException.badRequest("禁止将内网或云元数据地址配置为 Base URL");
        }

        if (isIpLiteral(host)) {
            try {
                InetAddress addr = InetAddress.getByName(host);
                if (isForbiddenAddress(addr, true)) {
                    throw BizException.badRequest("禁止将内网、回环或云元数据 IP 配置为 Base URL");
                }
            } catch (UnknownHostException ex) {
                throw BizException.badRequest("无法识别的 IP 地址");
            }
            return;
        }

        try {
            InetAddress[] resolved = InetAddress.getAllByName(host);
            for (InetAddress addr : resolved) {
                // 域名解析放行 198.18.0.0/15，兼容本地代理 TUN / Fake-IP DNS 模式，仍拒绝内网与云元数据地址
                if (isForbiddenAddress(addr, false)) {
                    throw BizException.badRequest("目标域名解析到了受限内网或保留地址，已拒绝");
                }
            }
        } catch (UnknownHostException ignored) {
            // 离线环境或测试环境中域名未解析时放行，实际连通性测试时再验证可达性
        }
    }

    private boolean isIpLiteral(String host) {
        return IPV4_LITERAL_PATTERN.matcher(host).matches() || host.contains(":");
    }

    private boolean isForbiddenAddress(InetAddress addr, boolean blockBenchmarkRange) {
        if (addr.isAnyLocalAddress()
                || addr.isLoopbackAddress()
                || addr.isLinkLocalAddress()
                || addr.isSiteLocalAddress()
                || addr.isMulticastAddress()) {
            return true;
        }
        byte[] raw = addr.getAddress();
        if (raw.length == 4) {
            int first = raw[0] & 0xFF;
            int second = raw[1] & 0xFF;
            // 0.0.0.0/8 ("This network")
            if (first == 0) {
                return true;
            }
            // 100.64.0.0/10 (Carrier-Grade NAT)
            if (first == 100 && (second >= 64 && second <= 127)) {
                return true;
            }
            // 169.254.0.0/16 (Link-Local / Cloud Metadata)
            if (first == 169 && second == 254) {
                return true;
            }
            // 198.18.0.0/15 (Benchmarking; direct IP literal still blocked, DNS Fake-IP allowed)
            if (blockBenchmarkRange && first == 198 && (second == 18 || second == 19)) {
                return true;
            }
        } else if (raw.length == 16) {
            int first = raw[0] & 0xFF;
            // fc00::/7 (Unique Local IPv6)
            if ((first & 0xFE) == 0xFC) {
                return true;
            }
        }
        return false;
    }

    private String stripIpv6Brackets(String host) {
        if (host.startsWith("[") && host.endsWith("]") && host.length() > 2) {
            return host.substring(1, host.length() - 1);
        }
        return host;
    }

    private void ensureProfileMapperReady() {
        if (userLlmProfileMapper == null) {
            throw BizException.badGateway("多供应商配置模块未就绪");
        }
    }

    private List<UserLlmProfile> listProfileEntities(Long userId) {
        if (userLlmProfileMapper == null || userId == null) {
            return Collections.emptyList();
        }
        List<UserLlmProfile> list = userLlmProfileMapper.selectList(
                Wrappers.<UserLlmProfile>lambdaQuery()
                        .eq(UserLlmProfile::getUserId, userId)
                        .orderByAsc(UserLlmProfile::getSortOrder)
                        .orderByAsc(UserLlmProfile::getId)
        );
        return list != null ? list : Collections.emptyList();
    }

    private UserLlmProfile pickActiveProfile(UserAiConfig config, List<UserLlmProfile> profiles) {
        if (profiles == null || profiles.isEmpty()) {
            return null;
        }
        if (config != null && config.getActiveLlmProfileId() != null) {
            for (UserLlmProfile p : profiles) {
                if (Objects.equals(p.getId(), config.getActiveLlmProfileId())) {
                    return p;
                }
            }
        }
        return profiles.get(0);
    }

    private UserLlmProfile requireOwnedProfile(Long userId, Long profileId) {
        if (profileId == null || profileId <= 0) {
            throw BizException.badRequest("无效的供应商档案 ID");
        }
        UserLlmProfile profile = userLlmProfileMapper.selectOne(
                Wrappers.<UserLlmProfile>lambdaQuery()
                        .eq(UserLlmProfile::getId, profileId)
                        .eq(UserLlmProfile::getUserId, userId)
        );
        if (profile == null) {
            throw BizException.notFound("未找到对应的供应商配置档案");
        }
        return profile;
    }

    private UserLlmProfile resolveTargetProfileForProbe(Long userId,
                                                        UserAiConfig config,
                                                        TestAiConfigRequest request) {
        if (userLlmProfileMapper == null) {
            return null;
        }
        if (request != null && request.getProfileId() != null) {
            return requireOwnedProfile(userId, request.getProfileId());
        }
        return pickActiveProfile(config, listProfileEntities(userId));
    }

    private void setActiveProfileAndMirror(Long userId, UserLlmProfile active, LocalDateTime now) {
        UserAiConfig cfg = findByUserId(userId);
        if (cfg == null) {
            UserAiConfig entity = new UserAiConfig();
            entity.setUserId(userId);
            entity.setProviderName(active.getProviderName());
            entity.setBaseUrl(active.getBaseUrl());
            entity.setModelName(active.getModelName());
            entity.setApiKeyEncrypted(active.getApiKeyEncrypted());
            entity.setApiKeyMasked(active.getApiKeyMasked());
            entity.setAutoEnrichOnShelf(Boolean.TRUE);
            entity.setContextWindowTokens(active.getContextWindowTokens());
            entity.setContextWindowSource(active.getContextWindowSource());
            entity.setCustomHeadersJson(active.getCustomHeadersJson());
            entity.setActiveLlmProfileId(active.getId());
            entity.setLastVerifiedAt(active.getLastVerifiedAt());
            entity.setCreatedAt(now);
            entity.setUpdatedAt(now);
            userAiConfigMapper.insert(entity);
        } else {
            userAiConfigMapper.update(
                    null,
                    Wrappers.<UserAiConfig>lambdaUpdate()
                            .eq(UserAiConfig::getId, cfg.getId())
                            .set(UserAiConfig::getActiveLlmProfileId, active.getId())
                            .set(UserAiConfig::getProviderName, active.getProviderName())
                            .set(UserAiConfig::getBaseUrl, active.getBaseUrl())
                            .set(UserAiConfig::getModelName, active.getModelName())
                            .set(UserAiConfig::getApiKeyEncrypted, active.getApiKeyEncrypted())
                            .set(UserAiConfig::getApiKeyMasked, active.getApiKeyMasked())
                            .set(UserAiConfig::getContextWindowTokens, active.getContextWindowTokens())
                            .set(UserAiConfig::getContextWindowSource, active.getContextWindowSource())
                            .set(UserAiConfig::getCustomHeadersJson, active.getCustomHeadersJson())
                            .set(UserAiConfig::getLastVerifiedAt, active.getLastVerifiedAt())
                            .set(UserAiConfig::getUpdatedAt, now)
            );
        }
    }

    private void clearActiveProfileAndMirror(Long userId, UserAiConfig cfg, LocalDateTime now) {
        if (cfg == null) {
            return;
        }
        userAiConfigMapper.update(
                null,
                Wrappers.<UserAiConfig>lambdaUpdate()
                        .eq(UserAiConfig::getId, cfg.getId())
                        .set(UserAiConfig::getActiveLlmProfileId, null)
                        .set(UserAiConfig::getProviderName, "custom")
                        .set(UserAiConfig::getBaseUrl, null)
                        .set(UserAiConfig::getModelName, null)
                        .set(UserAiConfig::getApiKeyEncrypted, null)
                        .set(UserAiConfig::getApiKeyMasked, null)
                        .set(UserAiConfig::getContextWindowTokens, null)
                        .set(UserAiConfig::getContextWindowSource, null)
                        .set(UserAiConfig::getCustomHeadersJson, null)
                        .set(UserAiConfig::getLastVerifiedAt, null)
                        .set(UserAiConfig::getUpdatedAt, now)
        );
    }

    private void syncLegacyUpdateToActiveProfile(Long userId,
                                                 String providerName,
                                                 String baseUrl,
                                                 String modelName,
                                                 String apiKeyEncrypted,
                                                 String apiKeyMasked,
                                                 Integer ctxWindow,
                                                 String ctxSource,
                                                 String customHeadersJson,
                                                 LocalDateTime verifiedAt,
                                                 LocalDateTime now) {
        UserAiConfig cfg = findByUserId(userId);
        List<UserLlmProfile> profiles = listProfileEntities(userId);
        UserLlmProfile active = pickActiveProfile(cfg, profiles);
        if (active == null) {
            UserLlmProfile created = new UserLlmProfile();
            created.setUserId(userId);
            created.setDisplayName(resolveProfileDisplayName(null, providerName, modelName));
            created.setProviderName(providerName);
            created.setBaseUrl(baseUrl);
            created.setModelName(modelName);
            created.setApiKeyEncrypted(apiKeyEncrypted);
            created.setApiKeyMasked(apiKeyMasked);
            created.setContextWindowTokens(ctxWindow);
            created.setContextWindowSource(ctxSource);
            created.setCustomHeadersJson(customHeadersJson);
            created.setLastVerifiedAt(verifiedAt);
            created.setSortOrder(0);
            created.setCreatedAt(now);
            created.setUpdatedAt(now);
            userLlmProfileMapper.insert(created);
            setActiveProfileAndMirror(userId, created, now);
        } else {
            userLlmProfileMapper.update(
                    null,
                    Wrappers.<UserLlmProfile>lambdaUpdate()
                            .eq(UserLlmProfile::getId, active.getId())
                            .eq(UserLlmProfile::getUserId, userId)
                            .set(UserLlmProfile::getProviderName, providerName)
                            .set(UserLlmProfile::getBaseUrl, baseUrl)
                            .set(UserLlmProfile::getModelName, modelName)
                            .set(UserLlmProfile::getApiKeyEncrypted, apiKeyEncrypted)
                            .set(UserLlmProfile::getApiKeyMasked, apiKeyMasked)
                            .set(UserLlmProfile::getContextWindowTokens, ctxWindow)
                            .set(UserLlmProfile::getContextWindowSource, ctxSource)
                            .set(UserLlmProfile::getCustomHeadersJson, customHeadersJson)
                            .set(UserLlmProfile::getLastVerifiedAt, verifiedAt)
                            .set(UserLlmProfile::getUpdatedAt, now)
            );
            if (providerQuotaService != null) {
                providerQuotaService.evictCache(active.getId());
            }
        }
    }

    private void persistProfileTestFailure(Long userId, UserLlmProfile targetProfile, long latencyMs, String message) {
        if (targetProfile == null || userLlmProfileMapper == null) {
            return;
        }
        String truncatedMsg = truncate(message, 250);
        userLlmProfileMapper.update(
                null,
                Wrappers.<UserLlmProfile>lambdaUpdate()
                        .eq(UserLlmProfile::getId, targetProfile.getId())
                        .eq(UserLlmProfile::getUserId, userId)
                        .set(UserLlmProfile::getLastTestOk, Boolean.FALSE)
                        .set(UserLlmProfile::getLastTestLatencyMs, (int) Math.min(Integer.MAX_VALUE, latencyMs))
                        .set(UserLlmProfile::getLastTestMessage, truncatedMsg)
                        .set(UserLlmProfile::getUpdatedAt, LocalDateTime.now())
        );
    }

    private void scheduleCacheClearAndOptionalEnrich(Long userId,
                                                     boolean shouldClearCaches,
                                                     String rawActivePaperId,
                                                     UserLlmProfile profile) {
        if (backgroundEnrichService == null) {
            return;
        }
        String activePaperId = StringUtils.hasText(rawActivePaperId) ? rawActivePaperId.trim() : null;
        UserAiConfig cfg = findByUserId(userId);
        DecryptedLlmConfig nextDecrypted = (isProfileComplete(profile) && activePaperId != null)
                ? DecryptedLlmConfig.builder()
                        .providerName(profile.getProviderName())
                        .baseUrl(profile.getBaseUrl())
                        .modelName(profile.getModelName())
                        .apiKey(aiKeyCryptoService.decrypt(profile.getApiKeyEncrypted()))
                        .mineruToken(cfg != null && StringUtils.hasText(cfg.getMineruTokenEncrypted())
                                ? aiKeyCryptoService.decrypt(cfg.getMineruTokenEncrypted()) : null)
                        .autoEnrichOnShelf(cfg == null || !Boolean.FALSE.equals(cfg.getAutoEnrichOnShelf()))
                        .customHeaders(CustomLlmHeadersHelper.fromJson(profile.getCustomHeadersJson()))
                        .build()
                : null;
        if (shouldClearCaches || nextDecrypted != null) {
            backgroundEnrichService.scheduleAfterCommitOrNow(() -> {
                if (shouldClearCaches) {
                    backgroundEnrichService.clearUserModelCaches(userId);
                }
                if (activePaperId != null && nextDecrypted != null) {
                    backgroundEnrichService.enqueueOwnedPaperIfEligible(userId, activePaperId, nextDecrypted);
                }
            });
        }
    }

    private LlmProfileResp toProfileResp(UserLlmProfile p, Long activeProfileId) {
        Integer effWindow = ModelContextWindowResolver.normalize(p.getContextWindowTokens());
        String effSource = p.getContextWindowSource();
        if (effWindow == null && StringUtils.hasText(p.getModelName())) {
            ModelContextWindowResolver.ResolvedWindow resolved =
                    ModelContextWindowResolver.resolveFromRegistry(p.getModelName());
            effWindow = resolved.getTokens();
            effSource = resolved.getSource();
        }
        boolean quotaSupported = providerQuotaService != null && providerQuotaService.supportsQuota(p);
        return LlmProfileResp.builder()
                .id(p.getId())
                .displayName(p.getDisplayName())
                .providerName(StringUtils.hasText(p.getProviderName()) ? p.getProviderName() : "custom")
                .baseUrl(p.getBaseUrl())
                .modelName(p.getModelName())
                .apiKeyMasked(p.getApiKeyMasked())
                .contextWindowTokens(effWindow)
                .contextWindowSource(effSource)
                .customHeaders(CustomLlmHeadersHelper.fromJson(p.getCustomHeadersJson()))
                .active(activeProfileId != null && Objects.equals(activeProfileId, p.getId()))
                .quotaSupported(quotaSupported)
                .lastVerifiedAt(p.getLastVerifiedAt())
                .lastTestOk(p.getLastTestOk())
                .lastTestLatencyMs(p.getLastTestLatencyMs())
                .lastTestMessage(p.getLastTestMessage())
                .sortOrder(p.getSortOrder())
                .updatedAt(p.getUpdatedAt())
                .build();
    }

    private boolean isProfileComplete(UserLlmProfile profile) {
        return profile != null
                && StringUtils.hasText(profile.getApiKeyEncrypted())
                && StringUtils.hasText(profile.getBaseUrl())
                && StringUtils.hasText(profile.getModelName());
    }

    private String inferProviderName(String rawProvider, String baseUrl) {
        String cleaned = StringUtils.hasText(rawProvider) ? truncate(rawProvider.trim(), 64) : "custom";
        if (!"custom".equalsIgnoreCase(cleaned)) {
            return cleaned;
        }
        String url = baseUrl != null ? baseUrl.trim().toLowerCase(Locale.ROOT) : "";
        if (url.contains("api.commandcode.ai")) return "commandcode";
        if (url.contains("dashscope.aliyuncs.com")) return "aliyun-bailian";
        if (url.contains("api.deepseek.com")) return "deepseek";
        if (url.contains("api.siliconflow.cn") || url.contains("api.siliconflow.com")) return "siliconflow";
        if (url.contains("api.openai.com")) return "openai";
        if (url.contains("openrouter.ai")) return "openrouter";
        return "custom";
    }

    private String resolveProfileDisplayName(String explicitName, String providerName, String modelName) {
        if (StringUtils.hasText(explicitName)) {
            return truncate(explicitName.trim(), 64);
        }
        String key = providerName != null ? providerName.trim().toLowerCase(Locale.ROOT) : "custom";
        if ("aliyun-bailian".equals(key)) return "阿里云百炼";
        if ("deepseek".equals(key)) return "DeepSeek";
        if ("openai".equals(key)) return "OpenAI";
        if ("siliconflow".equals(key)) return "硅基流动";
        if ("commandcode".equals(key)) return "Command Code";
        if ("openrouter".equals(key)) return "OpenRouter";
        return StringUtils.hasText(modelName) ? truncate(modelName.trim(), 64) : "自定义供应商";
    }

    private String buildProbeSessionId(Long userId) {
        String shortUuid = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
        return "probe-" + (userId != null ? userId : "anon") + "-" + shortUuid;
    }

    private UserAiConfig findByUserId(Long userId) {
        return userAiConfigMapper.selectOne(
                Wrappers.<UserAiConfig>lambdaQuery().eq(UserAiConfig::getUserId, userId)
        );
    }

    private boolean isLlmConfigComplete(UserAiConfig config) {
        return config != null
                && StringUtils.hasText(config.getApiKeyEncrypted())
                && StringUtils.hasText(config.getBaseUrl())
                && StringUtils.hasText(config.getModelName());
    }

    private String extractUpstreamErrorMessage(int statusCode, String rawBody) {
        return UpstreamErrorFormatter.formatHttpError(objectMapper, statusCode, rawBody, null, null);
    }

    private BizException mapModelsHttpFailure(int statusCode, String rawBody, String apiKey) {
        if (statusCode == 401 || statusCode == 403) {
            return BizException.badRequest("API Key 无效或无权限访问模型列表（HTTP " + statusCode + "）");
        }
        if (statusCode == 404 || statusCode == 405) {
            return BizException.badRequest("当前服务商不支持 /models 接口自动拉取，请手动填写模型名");
        }
        String msg = UpstreamErrorFormatter.formatHttpError(
                objectMapper, statusCode, rawBody, apiKey, aiKeyCryptoService.maskKey(apiKey));
        return BizException.badGateway("拉取模型列表失败: " + msg);
    }

    private List<String> parseAndSortModels(String rawBody) {
        if (!StringUtils.hasText(rawBody)) {
            throw BizException.badGateway("服务商返回的模型列表为空");
        }
        JsonNode root;
        try {
            root = objectMapper.readTree(rawBody);
        } catch (Exception ex) {
            throw BizException.badGateway("服务商返回的模型列表格式无效");
        }

        Set<String> uniqueIds = new LinkedHashSet<>();
        if (root.has("data") && root.get("data").isArray()) {
            collectModelIds(root.get("data"), uniqueIds);
        } else if (root.has("models") && root.get("models").isArray()) {
            collectModelIds(root.get("models"), uniqueIds);
        } else if (root.isArray()) {
            collectModelIds(root, uniqueIds);
        }

        List<String> sorted = new ArrayList<>(uniqueIds);
        sorted.sort(Comparator
                .comparing((String id) -> !isMultimodalPreferred(id))
                .thenComparing(String::compareToIgnoreCase)
                .thenComparing(Comparator.naturalOrder()));
        return sorted;
    }

    private void collectModelIds(JsonNode arrayNode, Set<String> collector) {
        for (JsonNode item : arrayNode) {
            if (item == null || item.isNull()) {
                continue;
            }
            String id = null;
            if (item.isTextual()) {
                id = item.asText();
            } else if (item.isObject()) {
                if (item.hasNonNull("id")) {
                    id = item.get("id").asText();
                } else if (item.hasNonNull("name")) {
                    id = item.get("name").asText();
                }
            }
            if (StringUtils.hasText(id)) {
                collector.add(id.trim());
            }
        }
    }

    private boolean isMultimodalPreferred(String modelId) {
        String lower = modelId.toLowerCase(Locale.ROOT);
        for (String keyword : MULTIMODAL_KEYWORDS) {
            if (lower.contains(keyword)) {
                return true;
            }
        }
        return false;
    }

    private String maskSecretInMessage(String message, String secret) {
        return UpstreamErrorFormatter.maskSecrets(
                message, secret, StringUtils.hasText(secret) ? aiKeyCryptoService.maskKey(secret) : null);
    }

    private String truncate(String val, int maxLen) {
        if (val == null) {
            return null;
        }
        return val.length() <= maxLen ? val : val.substring(0, maxLen);
    }

    private static final class ProbeOutcome {
        private final boolean success;
        private final int statusCode;
        private final String body;
        private final String requestId;
        private final String retryAfter;

        private ProbeOutcome(boolean success, int statusCode, String body) {
            this(success, statusCode, body, "-", null);
        }

        private ProbeOutcome(boolean success, int statusCode, String body, String requestId, String retryAfter) {
            this.success = success;
            this.statusCode = statusCode;
            this.body = body;
            this.requestId = requestId;
            this.retryAfter = retryAfter;
        }
    }
}

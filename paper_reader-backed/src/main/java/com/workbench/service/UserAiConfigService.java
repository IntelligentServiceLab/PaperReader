package com.workbench.service;

import com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.workbench.common.BizException;
import com.workbench.common.ModelContextWindowResolver;
import com.workbench.common.UpstreamErrorFormatter;
import com.workbench.config.AiProperties;
import com.workbench.dto.AiConfigResp;
import com.workbench.dto.AiModelsResp;
import com.workbench.dto.DecryptedLlmConfig;
import com.workbench.dto.TestAiConfigRequest;
import com.workbench.dto.TestAiConfigResp;
import com.workbench.dto.UpdateAiConfigRequest;
import com.workbench.entity.PaperDoc;
import com.workbench.entity.UserAiConfig;
import com.workbench.mapper.PaperDocMapper;
import com.workbench.mapper.UserAiConfigMapper;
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
import java.util.regex.Pattern;

/**
 * 用户个人 AI 模型（OpenAI 兼容）与 MinerU Token 配置、SSRF 校验、连通性探测及免费额度统计服务。
 */
@Slf4j
@Service
public class UserAiConfigService {

    private static final int PROBE_TIMEOUT_SECONDS = 20;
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

    @Autowired(required = false)
    public void setBackgroundEnrichService(@org.springframework.context.annotation.Lazy BackgroundEnrichService backgroundEnrichService) {
        this.backgroundEnrichService = backgroundEnrichService;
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

        boolean llmConfigured = isLlmConfigComplete(config);
        boolean mineruConfigured = config != null && StringUtils.hasText(config.getMineruTokenEncrypted());
        Integer effWindow = config != null ? ModelContextWindowResolver.normalize(config.getContextWindowTokens()) : null;
        String effSource = config != null ? config.getContextWindowSource() : null;
        if (effWindow == null && config != null && StringUtils.hasText(config.getModelName())) {
            ModelContextWindowResolver.ResolvedWindow resolved =
                    ModelContextWindowResolver.resolveFromRegistry(config.getModelName());
            effWindow = resolved.getTokens();
            effSource = resolved.getSource();
        }

        return AiConfigResp.builder()
                .llmConfigured(llmConfigured)
                .providerName(config != null && StringUtils.hasText(config.getProviderName())
                        ? config.getProviderName() : "custom")
                .baseUrl(config != null ? config.getBaseUrl() : null)
                .modelName(config != null ? config.getModelName() : null)
                .apiKeyMasked(config != null ? config.getApiKeyMasked() : null)
                .mineruConfigured(mineruConfigured)
                .mineruTokenMasked(config != null ? config.getMineruTokenMasked() : null)
                .platformMineruUsed(used)
                .platformMineruLimit(limit)
                .autoEnrichOnShelf(config == null || !Boolean.FALSE.equals(config.getAutoEnrichOnShelf()))
                .contextWindowTokens(effWindow)
                .contextWindowSource(effSource)
                .lastVerifiedAt(config != null ? config.getLastVerifiedAt() : null)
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
                            : null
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

        return getConfig(userId);
    }

    public TestAiConfigResp testConfig(Long userId, TestAiConfigRequest request) {
        UserAiConfig existing = findByUserId(userId);
        String rawBaseUrl = request != null && StringUtils.hasText(request.getBaseUrl())
                ? request.getBaseUrl()
                : (existing != null ? existing.getBaseUrl() : null);
        String modelName = request != null && StringUtils.hasText(request.getModelName())
                ? request.getModelName().trim()
                : (existing != null ? existing.getModelName() : null);
        String apiKey = request != null && StringUtils.hasText(request.getApiKey())
                ? request.getApiKey().trim()
                : (existing != null && StringUtils.hasText(existing.getApiKeyEncrypted())
                        ? aiKeyCryptoService.decrypt(existing.getApiKeyEncrypted())
                        : null);

        if (!StringUtils.hasText(rawBaseUrl) || !StringUtils.hasText(modelName) || !StringUtils.hasText(apiKey)) {
            throw BizException.badRequest("请先填写 Base URL、模型名称与 API Key");
        }

        String normalizedBaseUrl = validateAndNormalizeBaseUrl(rawBaseUrl);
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
            ProbeOutcome outcome = sendChatProbe(probeUrl, apiKey, body);
            // 仅对 400/422 快速返回逐级降级：先去掉 enable_thinking，仍 400/422 再去掉 max_tokens；401/403 与超时绝不重试
            if (outcome != null && !outcome.success && isParamDowngradeStatus(outcome.statusCode)) {
                Map<String, Object> bodyNoThinking = new HashMap<>(body);
                bodyNoThinking.remove("enable_thinking");
                outcome = sendChatProbe(probeUrl, apiKey, bodyNoThinking);

                if (outcome != null && !outcome.success && isParamDowngradeStatus(outcome.statusCode)) {
                    Map<String, Object> minimalBody = new HashMap<>(bodyNoThinking);
                    minimalBody.remove("max_tokens");
                    outcome = sendChatProbe(probeUrl, apiKey, minimalBody);
                }
            }

            long latencyMs = Math.max(1L, (System.nanoTime() - startNanos) / 1_000_000L);
            if (outcome != null && outcome.success) {
                ModelContextWindowResolver.ResolvedWindow detected =
                        (existing != null && "user".equals(existing.getContextWindowSource())
                                && ModelContextWindowResolver.normalize(existing.getContextWindowTokens()) != null)
                                ? new ModelContextWindowResolver.ResolvedWindow(
                                        existing.getContextWindowTokens(), "user")
                                : resolveContextWindowAuto(normalizedBaseUrl, modelName, apiKey);
                if (existing != null) {
                    LocalDateTime now = LocalDateTime.now();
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
            return TestAiConfigResp.builder()
                    .ok(false)
                    .latencyMs(latencyMs)
                    .model(modelName)
                    .message(msgText)
                    .build();
        }
    }

    private ProbeOutcome sendChatProbe(String probeUrl, String apiKey, Map<String, Object> body) {
        return probeWebClient.post()
                .uri(probeUrl)
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + apiKey)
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
        String rawBaseUrl = request != null && StringUtils.hasText(request.getBaseUrl())
                ? request.getBaseUrl()
                : (existing != null ? existing.getBaseUrl() : null);
        String apiKey = request != null && StringUtils.hasText(request.getApiKey())
                ? request.getApiKey().trim()
                : (existing != null && StringUtils.hasText(existing.getApiKeyEncrypted())
                        ? aiKeyCryptoService.decrypt(existing.getApiKeyEncrypted())
                        : null);

        if (!StringUtils.hasText(rawBaseUrl) || !StringUtils.hasText(apiKey)) {
            throw BizException.badRequest("请先填写 Base URL 与 API Key");
        }

        String normalizedBaseUrl = validateAndNormalizeBaseUrl(rawBaseUrl);
        if (normalizedBaseUrl.endsWith("/chat/completions")) {
            normalizedBaseUrl = normalizedBaseUrl.substring(0, normalizedBaseUrl.length() - "/chat/completions".length());
        }
        String modelsUrl = normalizedBaseUrl + "/models";

        ProbeOutcome outcome;
        try {
            outcome = probeWebClient.get()
                    .uri(modelsUrl)
                    .header(HttpHeaders.AUTHORIZATION, "Bearer " + apiKey)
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
        userAiConfigMapper.delete(
                Wrappers.<UserAiConfig>lambdaQuery().eq(UserAiConfig::getUserId, userId)
        );
        return getConfig(userId);
    }

    public DecryptedLlmConfig getOptionalDecryptedConfig(Long userId) {
        UserAiConfig config = findByUserId(userId);
        if (config == null) {
            return null;
        }
        String decryptedApiKey = StringUtils.hasText(config.getApiKeyEncrypted())
                ? aiKeyCryptoService.decrypt(config.getApiKeyEncrypted())
                : null;
        String decryptedMineruToken = StringUtils.hasText(config.getMineruTokenEncrypted())
                ? aiKeyCryptoService.decrypt(config.getMineruTokenEncrypted())
                : null;
        Integer effWindow = ModelContextWindowResolver.normalize(config.getContextWindowTokens());
        String effSource = config.getContextWindowSource();
        if (effWindow == null && StringUtils.hasText(config.getModelName())) {
            ModelContextWindowResolver.ResolvedWindow resolved =
                    ModelContextWindowResolver.resolveFromRegistry(config.getModelName());
            effWindow = resolved.getTokens();
            effSource = resolved.getSource();
        }
        return DecryptedLlmConfig.builder()
                .providerName(config.getProviderName())
                .baseUrl(config.getBaseUrl())
                .modelName(config.getModelName())
                .apiKey(decryptedApiKey)
                .mineruToken(decryptedMineruToken)
                .autoEnrichOnShelf(config.getAutoEnrichOnShelf() != null ? config.getAutoEnrichOnShelf() : Boolean.TRUE)
                .contextWindowTokens(effWindow)
                .contextWindowSource(effSource)
                .build();
    }

    /**
     * 零 Token 消耗探测模型上下文上限：优先调用 GET {baseUrl}/models 读取元数据，未命中则回落内置目录 -> 128k 兜底。
     */
    private ModelContextWindowResolver.ResolvedWindow resolveContextWindowAuto(String baseUrl,
                                                                               String modelName,
                                                                               String apiKey) {
        if (StringUtils.hasText(baseUrl) && StringUtils.hasText(modelName) && StringUtils.hasText(apiKey)) {
            try {
                String normalizedBaseUrl = validateAndNormalizeBaseUrl(baseUrl);
                ProbeOutcome outcome = probeWebClient.get()
                        .uri(normalizedBaseUrl + "/models")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + apiKey)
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

package com.workbench.service;

import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.workbench.common.BizException;
import com.workbench.config.AiProperties;
import com.workbench.dto.AiConfigResp;
import com.workbench.dto.AiModelsResp;
import com.workbench.dto.DecryptedLlmConfig;
import com.workbench.dto.TestAiConfigRequest;
import com.workbench.dto.TestAiConfigResp;
import com.workbench.dto.UpdateAiConfigRequest;
import com.workbench.entity.UserAiConfig;
import com.workbench.mapper.PaperDocMapper;
import com.workbench.mapper.UserAiConfigMapper;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.core.io.buffer.DataBufferUtils;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.codec.HttpMessageWriter;
import org.springframework.http.server.reactive.ServerHttpRequest;
import org.springframework.mock.http.client.reactive.MockClientHttpRequest;
import org.springframework.web.reactive.function.BodyInserter;
import org.springframework.web.reactive.function.client.ClientRequest;
import org.springframework.web.reactive.function.client.ClientResponse;
import org.springframework.web.reactive.function.client.ExchangeFunction;
import org.springframework.web.reactive.function.client.ExchangeStrategies;
import org.springframework.web.reactive.function.client.WebClient;
import reactor.core.publisher.Mono;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class UserAiConfigServiceTest {

    @Mock
    private UserAiConfigMapper userAiConfigMapper;
    @Mock
    private PaperDocMapper paperDocMapper;

    private AiKeyCryptoService cryptoService;
    private AiProperties aiProperties;
    private ObjectMapper objectMapper;
    private AtomicReference<ClientResponse> nextProbeResponse;
    private AtomicReference<ClientRequest> capturedProbeRequest;
    private AtomicReference<ClientRequest> capturedModelsRequest;
    private List<String> capturedProbeBodies;
    private UserAiConfigService service;

    @BeforeEach
    void setUp() {
        TableInfoHelper.initTableInfo(
                new MapperBuilderAssistant(new MybatisConfiguration(), ""), UserAiConfig.class);
        aiProperties = new AiProperties();
        aiProperties.setKeyEncryptionSecret("unit-test-ai-secret-key-32-bytes");
        aiProperties.setPlatformMineruFreeLimit(3);
        cryptoService = new AiKeyCryptoService(aiProperties);
        objectMapper = new ObjectMapper();
        nextProbeResponse = new AtomicReference<>();
        capturedProbeRequest = new AtomicReference<>();
        capturedModelsRequest = new AtomicReference<>();
        capturedProbeBodies = new ArrayList<>();

        ExchangeStrategies strategies = ExchangeStrategies.withDefaults();
        ExchangeFunction exchangeFunction = request -> {
            if ("POST".equalsIgnoreCase(request.method().name())) {
                capturedProbeRequest.set(request);
                capturedProbeBodies.add(extractRequestBody(request, strategies));
            } else {
                capturedModelsRequest.set(request);
            }
            return Mono.just(nextProbeResponse.get());
        };
        WebClient probeClient = WebClient.builder().exchangeFunction(exchangeFunction).build();
        service = new UserAiConfigService(
                userAiConfigMapper, paperDocMapper, cryptoService, aiProperties, objectMapper, probeClient);
    }

    private static String extractRequestBody(ClientRequest request, ExchangeStrategies strategies) {
        if (request.method() == HttpMethod.GET) {
            return "";
        }
        MockClientHttpRequest mockRequest = new MockClientHttpRequest(request.method(), request.url());
        request.body().insert(mockRequest, new BodyInserter.Context() {
            @Override
            public List<HttpMessageWriter<?>> messageWriters() {
                return strategies.messageWriters();
            }

            @Override
            public Optional<ServerHttpRequest> serverRequest() {
                return Optional.empty();
            }

            @Override
            public Map<String, Object> hints() {
                return Collections.emptyMap();
            }
        }).block();
        return mockRequest.getBodyAsString().blockOptional().orElse("");
    }

    @Test
    void ssrfBaseUrlValidationAllowsHttpsAndLocalhostAndBlocksInternalAndMetadata() {
        assertEquals("https://api.openai.com/v1",
                service.validateAndNormalizeBaseUrl("https://api.openai.com/v1/"));
        assertEquals("https://dashscope.aliyuncs.com/compatible-mode/v1",
                service.validateAndNormalizeBaseUrl("https://dashscope.aliyuncs.com/compatible-mode/v1"));
        assertEquals("http://localhost:11434/v1",
                service.validateAndNormalizeBaseUrl("http://localhost:11434/v1/"));
        assertEquals("http://127.0.0.1:8000/v1",
                service.validateAndNormalizeBaseUrl("http://127.0.0.1:8000/v1"));

        String[] blockedUrls = {
                "http://169.254.169.254/latest/meta-data",
                "https://169.254.169.254/v1",
                "http://api.openai.com/v1",
                "http://10.0.0.1:8080/v1",
                "https://10.0.0.1/v1",
                "https://172.16.0.1/v1",
                "https://192.168.1.10/v1",
                "https://198.18.0.1/v1",
                "https://127.0.0.1/v1",
                "https://localhost/v1",
                "https://metadata.google.internal/computeMetadata/v1",
                "https://internal.service.local/v1",
                "ftp://api.openai.com/v1",
                "https://user:pass@api.openai.com/v1",
                "https://api.openai.com/v1?foo=bar"
        };
        for (String blocked : blockedUrls) {
            BizException ex = assertThrows(BizException.class,
                    () -> service.validateAndNormalizeBaseUrl(blocked),
                    "Expected SSRF rejection for: " + blocked);
            assertEquals(400, ex.getCode());
        }
    }

    @Test
    void updateConfigEncryptsKeysPreservesWhenBlankAndClearsMineruToken() {
        when(userAiConfigMapper.selectOne(any())).thenReturn(null);
        when(paperDocMapper.selectCount(any())).thenReturn(1L);

        UpdateAiConfigRequest createReq = new UpdateAiConfigRequest();
        createReq.setProviderName("deepseek");
        createReq.setBaseUrl("https://api.deepseek.com/v1/");
        createReq.setModelName("deepseek-chat");
        createReq.setApiKey("sk-deepseek-secret-9a8b");
        createReq.setMineruToken("mru-token-secret-4321");

        // 首次插入
        service.updateConfig(10L, createReq);

        ArgumentCaptor<UserAiConfig> insertCaptor = ArgumentCaptor.forClass(UserAiConfig.class);
        verify(userAiConfigMapper).insert(insertCaptor.capture());
        UserAiConfig saved = insertCaptor.getValue();
        saved.setId(100L);
        assertEquals("deepseek", saved.getProviderName());
        assertEquals("https://api.deepseek.com/v1", saved.getBaseUrl());
        assertEquals("deepseek-chat", saved.getModelName());
        assertEquals("sk-****9a8b", saved.getApiKeyMasked());
        assertEquals("mru****4321", saved.getMineruTokenMasked());
        assertEquals("sk-deepseek-secret-9a8b", cryptoService.decrypt(saved.getApiKeyEncrypted()));
        assertEquals("mru-token-secret-4321", cryptoService.decrypt(saved.getMineruTokenEncrypted()));

        // 查询时绝不暴露明文
        when(userAiConfigMapper.selectOne(any())).thenReturn(saved);
        AiConfigResp resp = service.getConfig(10L);
        assertTrue(resp.isLlmConfigured());
        assertTrue(resp.isMineruConfigured());
        assertEquals("sk-****9a8b", resp.getApiKeyMasked());
        assertEquals("mru****4321", resp.getMineruTokenMasked());
        assertEquals(1, resp.getPlatformMineruUsed());
        assertEquals(3, resp.getPlatformMineruLimit());

        // 局部更新：留空 apiKey 保留旧密文，clear_mineru_token=true 清空 MinerU Token
        UpdateAiConfigRequest patchReq = new UpdateAiConfigRequest();
        patchReq.setModelName("deepseek-reasoner");
        patchReq.setApiKey("");
        patchReq.setClearMineruToken(true);
        service.updateConfig(10L, patchReq);
        verify(userAiConfigMapper).update(eq(null), any());

        // requireDecryptedLlmConfig 返回解密密钥，缺失时抛出 403
        DecryptedLlmConfig decrypted = service.requireDecryptedLlmConfig(10L);
        assertEquals("sk-deepseek-secret-9a8b", decrypted.getApiKey());
        assertEquals("mru-token-secret-4321", decrypted.getMineruToken());

        when(userAiConfigMapper.selectOne(any())).thenReturn(null);
        BizException forbiddenEx = assertThrows(BizException.class,
                () -> service.requireDecryptedLlmConfig(10L));
        assertEquals(403, forbiddenEx.getCode());
        assertTrue(forbiddenEx.getMessage().contains("API Key"));
    }

    @Test
    void testConfigSendsMinimalProbeAndUpdatesLastVerifiedAtOnSuccess() throws Exception {
        UserAiConfig saved = new UserAiConfig();
        saved.setId(55L);
        saved.setUserId(10L);
        saved.setProviderName("openai");
        saved.setBaseUrl("https://api.openai.com/v1");
        saved.setModelName("gpt-4o-mini");
        saved.setApiKeyEncrypted(cryptoService.encrypt("sk-live-test-1234"));
        saved.setApiKeyMasked("sk-****1234");
        when(userAiConfigMapper.selectOne(any())).thenReturn(saved);

        nextProbeResponse.set(ClientResponse.create(HttpStatus.OK)
                .header(HttpHeaders.CONTENT_TYPE, MediaType.APPLICATION_JSON_VALUE)
                .body("{\"id\":\"chatcmpl-1\"}")
                .build());

        TestAiConfigResp okResp = service.testConfig(10L, new TestAiConfigRequest());
        assertTrue(okResp.isOk());
        assertEquals("gpt-4o-mini", okResp.getModel());
        assertEquals(Integer.valueOf(128_000), okResp.getContextWindowTokens());
        assertEquals("registry", okResp.getContextWindowSource());
        assertNotNull(capturedProbeRequest.get());
        assertEquals("https://api.openai.com/v1/chat/completions", capturedProbeRequest.get().url().toString());
        assertEquals("Bearer sk-live-test-1234",
                capturedProbeRequest.get().headers().getFirst(HttpHeaders.AUTHORIZATION));
        assertEquals(1, capturedProbeBodies.size());
        JsonNode probeJson = objectMapper.readTree(capturedProbeBodies.get(0));
        assertEquals("gpt-4o-mini", probeJson.get("model").asText());
        assertEquals(16, probeJson.get("max_tokens").asInt());
        assertFalse(probeJson.get("enable_thinking").asBoolean());
        assertFalse(probeJson.has("extra_body"));
        verify(userAiConfigMapper).update(eq(null), any());

        // 失败时不抛 500，401/403 绝不重试，返回 ok=false 与可读错误提示
        nextProbeResponse.set(ClientResponse.create(HttpStatus.UNAUTHORIZED)
                .header(HttpHeaders.CONTENT_TYPE, MediaType.APPLICATION_JSON_VALUE)
                .body("{\"error\":{\"message\":\"Invalid API key\"}}")
                .build());

        TestAiConfigRequest overrideReq = new TestAiConfigRequest();
        overrideReq.setApiKey("sk-wrong-key");
        TestAiConfigResp failResp = service.testConfig(10L, overrideReq);
        assertFalse(failResp.isOk());
        assertEquals(2, capturedProbeBodies.size());
        assertTrue(failResp.getMessage().contains("Invalid API key"));
        assertFalse(failResp.getMessage().contains("sk-wrong-key"));
    }

    @Test
    void testConfigDowngradesOn400And422AndNeverRetriesOnTimeout() throws Exception {
        UserAiConfig saved = new UserAiConfig();
        saved.setId(66L);
        saved.setUserId(10L);
        saved.setBaseUrl("https://api.example.com/v1");
        saved.setModelName("claude-sonnet-4");
        saved.setApiKeyEncrypted(cryptoService.encrypt("sk-downgrade-9999"));
        when(userAiConfigMapper.selectOne(any())).thenReturn(saved);

        List<ClientResponse> scripted = new ArrayList<>(Arrays.asList(
                ClientResponse.create(HttpStatus.BAD_REQUEST)
                        .header(HttpHeaders.CONTENT_TYPE, MediaType.APPLICATION_JSON_VALUE)
                        .body("{\"error\":{\"message\":\"unknown field enable_thinking\"}}").build(),
                ClientResponse.create(HttpStatus.UNPROCESSABLE_ENTITY)
                        .header(HttpHeaders.CONTENT_TYPE, MediaType.APPLICATION_JSON_VALUE)
                        .body("{\"error\":{\"message\":\"max_tokens unsupported\"}}").build(),
                ClientResponse.create(HttpStatus.OK)
                        .header(HttpHeaders.CONTENT_TYPE, MediaType.APPLICATION_JSON_VALUE)
                        .body("{\"id\":\"ok\"}").build(),
                ClientResponse.create(HttpStatus.OK)
                        .header(HttpHeaders.CONTENT_TYPE, MediaType.APPLICATION_JSON_VALUE)
                        .body("{\"data\":[{\"id\":\"claude-sonnet-4\",\"context_length\":200000}]}").build()
        ));
        List<String> downgradeBodies = new ArrayList<>();
        ExchangeStrategies strategies = ExchangeStrategies.withDefaults();
        WebClient downgradeClient = WebClient.builder().exchangeFunction(req -> {
            if ("POST".equalsIgnoreCase(req.method().name())) {
                downgradeBodies.add(extractRequestBody(req, strategies));
            }
            return Mono.just(scripted.remove(0));
        }).build();
        UserAiConfigService downgradeService = new UserAiConfigService(
                userAiConfigMapper, paperDocMapper, cryptoService, aiProperties, objectMapper, downgradeClient);

        TestAiConfigResp resp = downgradeService.testConfig(10L, new TestAiConfigRequest());
        assertTrue(resp.isOk());
        assertEquals(Integer.valueOf(200_000), resp.getContextWindowTokens());
        assertEquals("api", resp.getContextWindowSource());
        assertEquals(3, downgradeBodies.size());
        JsonNode first = objectMapper.readTree(downgradeBodies.get(0));
        JsonNode second = objectMapper.readTree(downgradeBodies.get(1));
        JsonNode third = objectMapper.readTree(downgradeBodies.get(2));
        assertTrue(first.has("enable_thinking") && first.has("max_tokens"));
        assertFalse(second.has("enable_thinking"));
        assertTrue(second.has("max_tokens"));
        assertFalse(third.has("enable_thinking") || third.has("max_tokens"));

        // 超时异常绝不重试且返回 Thinking 模型温和引导
        List<String> timeoutBodies = new ArrayList<>();
        WebClient timeoutClient = WebClient.builder().exchangeFunction(req -> {
            timeoutBodies.add(extractRequestBody(req, strategies));
            return Mono.error(new RuntimeException(new java.util.concurrent.TimeoutException("read timeout")));
        }).build();
        UserAiConfigService timeoutService = new UserAiConfigService(
                userAiConfigMapper, paperDocMapper, cryptoService, aiProperties, objectMapper, timeoutClient);
        TestAiConfigResp timeoutResp = timeoutService.testConfig(10L, new TestAiConfigRequest());
        assertFalse(timeoutResp.isOk());
        assertEquals(1, timeoutBodies.size());
        assertTrue(timeoutResp.getMessage().contains("Thinking"));
    }

    @Test
    void knownTextOnlyBlacklistAndSaveConfigTriggersCacheClearAndSingleActivePaper() {
        assertTrue(service.isKnownTextOnlyModel("deepseek-chat"));
        assertTrue(service.isKnownTextOnlyModel("deepseek-reasoner"));
        assertTrue(service.isKnownTextOnlyModel("qwen-turbo"));
        assertTrue(service.isKnownTextOnlyModel("gpt-3.5-turbo"));
        assertFalse(service.isKnownTextOnlyModel("claude-sonnet-4"));
        assertFalse(service.isKnownTextOnlyModel("gpt-4.1"));
        assertFalse(service.isKnownTextOnlyModel("glm-4.5v"));
        assertFalse(service.isKnownTextOnlyModel("qwen3-vl-plus"));

        BackgroundEnrichService bgMock = org.mockito.Mockito.mock(BackgroundEnrichService.class);
        org.mockito.Mockito.doAnswer(inv -> {
            ((Runnable) inv.getArgument(0)).run();
            return null;
        }).when(bgMock).scheduleAfterCommitOrNow(any(Runnable.class));
        service.setBackgroundEnrichService(bgMock);

        UserAiConfig existing = new UserAiConfig();
        existing.setId(100L);
        existing.setUserId(10L);
        existing.setProviderName("deepseek");
        existing.setBaseUrl("https://api.deepseek.com/v1");
        existing.setModelName("deepseek-chat");
        existing.setApiKeyEncrypted(cryptoService.encrypt("sk-old-1234"));
        existing.setAutoEnrichOnShelf(true);
        when(userAiConfigMapper.selectOne(any())).thenReturn(existing);
        when(paperDocMapper.selectCount(any())).thenReturn(0L);

        UpdateAiConfigRequest req = new UpdateAiConfigRequest();
        req.setBaseUrl("https://dashscope.aliyuncs.com/compatible-mode/v1");
        req.setModelName("qwen3-vl-plus");
        req.setAutoEnrichOnShelf(false);
        req.setActivePaperId("paper_active_1");

        service.updateConfig(10L, req);

        verify(bgMock).clearUserModelCaches(10L);
        verify(bgMock).enqueueOwnedPaperIfEligible(eq(10L), eq("paper_active_1"), any(DecryptedLlmConfig.class));
    }

    @Test
    void deleteConfigDeletesRowAndResetsState() {
        when(userAiConfigMapper.selectOne(any())).thenReturn(null);
        when(paperDocMapper.selectCount(any())).thenReturn(0L);

        AiConfigResp resp = service.deleteConfig(10L);
        verify(userAiConfigMapper).delete(any());
        assertFalse(resp.isLlmConfigured());
        assertFalse(resp.isMineruConfigured());
        assertNull(resp.getApiKeyMasked());
    }

    @Test
    void listModelsFetchesDeduplicatesAndPrioritizesMultimodalModels() {
        UserAiConfig saved = new UserAiConfig();
        saved.setUserId(10L);
        saved.setBaseUrl("https://api.example.com/v1");
        saved.setApiKeyEncrypted(cryptoService.encrypt("sk-saved-models-8888"));
        when(userAiConfigMapper.selectOne(any())).thenReturn(saved);

        String openAiPayload = "{\"data\":["
                + "{\"id\":\"gpt-3.5-turbo\"},"
                + "{\"id\":\"qwen-vl-max\"},"
                + "{\"id\":\"deepseek-chat\"},"
                + "{\"id\":\"gpt-4o\"},"
                + "{\"id\":\"gpt-4o\"},"
                + "{\"id\":\"   \"},"
                + "{\"id\":\"gemini-2.0-flash\"},"
                + "{\"id\":\"qvq-72b-preview\"},"
                + "{\"id\":\"omni-turbo\"},"
                + "{\"id\":\"glm-4v-plus\"},"
                + "{\"id\":\"claude-vision-test\"}"
                + "]}";
        nextProbeResponse.set(ClientResponse.create(HttpStatus.OK)
                .header(HttpHeaders.CONTENT_TYPE, MediaType.APPLICATION_JSON_VALUE)
                .body(openAiPayload)
                .build());

        AiModelsResp resp = service.listModels(10L, null);
        assertEquals(HttpMethod.GET, capturedModelsRequest.get().method());
        assertEquals("https://api.example.com/v1/models", capturedModelsRequest.get().url().toString());
        assertEquals("Bearer sk-saved-models-8888",
                capturedModelsRequest.get().headers().getFirst(HttpHeaders.AUTHORIZATION));
        assertEquals(Arrays.asList(
                "claude-vision-test",
                "gemini-2.0-flash",
                "glm-4v-plus",
                "gpt-4o",
                "omni-turbo",
                "qvq-72b-preview",
                "qwen-vl-max",
                "deepseek-chat",
                "gpt-3.5-turbo"
        ), resp.getModels());
        assertEquals(9, resp.getCount());

        // 兼容 {"models": [...]} 格式并支持请求临时覆盖 baseUrl 与 apiKey
        nextProbeResponse.set(ClientResponse.create(HttpStatus.OK)
                .header(HttpHeaders.CONTENT_TYPE, MediaType.APPLICATION_JSON_VALUE)
                .body("{\"models\":[{\"id\":\"llama3.1\"},\"qwen2.5-vl-7b\"]}")
                .build());

        TestAiConfigRequest overrideReq = new TestAiConfigRequest();
        overrideReq.setBaseUrl("http://localhost:11434/v1/");
        overrideReq.setApiKey("sk-local-ollama");
        AiModelsResp fallbackResp = service.listModels(10L, overrideReq);
        assertEquals("http://localhost:11434/v1/models", capturedModelsRequest.get().url().toString());
        assertEquals("Bearer sk-local-ollama",
                capturedModelsRequest.get().headers().getFirst(HttpHeaders.AUTHORIZATION));
        assertEquals(Arrays.asList("qwen2.5-vl-7b", "llama3.1"), fallbackResp.getModels());
        assertEquals(2, fallbackResp.getCount());
    }

    @Test
    void listModelsRejectsMissingCredentialsAndNeverLeaksKeyOnErrors() {
        when(userAiConfigMapper.selectOne(any())).thenReturn(null);

        BizException missingEx = assertThrows(BizException.class,
                () -> service.listModels(10L, new TestAiConfigRequest()));
        assertEquals(400, missingEx.getCode());
        assertTrue(missingEx.getMessage().contains("Base URL"));

        // 401/403 不泄露明文 Key
        TestAiConfigRequest req = new TestAiConfigRequest();
        req.setBaseUrl("https://api.openai.com/v1");
        req.setApiKey("sk-super-secret-leak-check");
        nextProbeResponse.set(ClientResponse.create(HttpStatus.UNAUTHORIZED)
                .header(HttpHeaders.CONTENT_TYPE, MediaType.APPLICATION_JSON_VALUE)
                .body("{\"error\":{\"message\":\"Bad key sk-super-secret-leak-check\"}}")
                .build());

        BizException authEx = assertThrows(BizException.class, () -> service.listModels(10L, req));
        assertEquals(400, authEx.getCode());
        assertFalse(authEx.getMessage().contains("sk-super-secret-leak-check"));

        // 404 服务商不支持 /models
        nextProbeResponse.set(ClientResponse.create(HttpStatus.NOT_FOUND)
                .header(HttpHeaders.CONTENT_TYPE, MediaType.APPLICATION_JSON_VALUE)
                .body("{\"message\":\"Not Found\"}")
                .build());

        BizException notFoundEx = assertThrows(BizException.class, () -> service.listModels(10L, req));
        assertEquals(400, notFoundEx.getCode());
        assertTrue(notFoundEx.getMessage().contains("/models"));
    }

    @Test
    void customHeadersPersistClearAndApplyToProbeAndListModels() {
        UserAiConfig existing = new UserAiConfig();
        existing.setId(5L);
        existing.setUserId(10L);
        existing.setProviderName("custom");
        existing.setBaseUrl("https://api.openai.com/v1");
        existing.setModelName("gpt-4o");
        existing.setApiKeyEncrypted(cryptoService.encrypt("sk-demo-key"));
        existing.setApiKeyMasked("sk-****-key");
        when(userAiConfigMapper.selectOne(any())).thenReturn(existing);
        when(paperDocMapper.selectCount(any())).thenReturn(0L);

        // 1. 黑名单头必须返回 400 拦截
        UpdateAiConfigRequest badUpdate = new UpdateAiConfigRequest();
        badUpdate.setCustomHeaders(Collections.singletonMap("Authorization", "Bearer evil"));
        BizException badEx = assertThrows(BizException.class, () -> service.updateConfig(10L, badUpdate));
        assertEquals(400, badEx.getCode());

        // 2. 保存合法自定义头（支持 {{session_id}} 模板）
        UpdateAiConfigRequest saveReq = new UpdateAiConfigRequest();
        Map<String, String> headers = new java.util.LinkedHashMap<>();
        headers.put("CommandCode-Session-Id", "{{session_id}}");
        headers.put("X-Title", "PaperReader");
        saveReq.setCustomHeaders(headers);

        nextProbeResponse.set(ClientResponse.create(HttpStatus.OK)
                .header(HttpHeaders.CONTENT_TYPE, MediaType.APPLICATION_JSON_VALUE)
                .body("{\"data\":[]}")
                .build());
        service.updateConfig(10L, saveReq);
        assertNotNull(capturedModelsRequest.get());
        String autoProbeSid = capturedModelsRequest.get().headers().getFirst("CommandCode-Session-Id");
        assertNotNull(autoProbeSid);
        assertTrue(autoProbeSid.startsWith("probe-10-"));
        assertEquals("PaperReader", capturedModelsRequest.get().headers().getFirst("X-Title"));

        // 3. testConfig 支持未保存草稿实时透传自定义头并渲染 {{session_id}}
        TestAiConfigRequest draftProbe = new TestAiConfigRequest();
        draftProbe.setBaseUrl("https://api.openai.com/v1");
        draftProbe.setModelName("gpt-4o");
        draftProbe.setApiKey("sk-draft");
        draftProbe.setCustomHeaders(Collections.singletonMap("CommandCode-Session-Id", "{{session_id}}"));
        nextProbeResponse.set(ClientResponse.create(HttpStatus.OK)
                .header(HttpHeaders.CONTENT_TYPE, MediaType.APPLICATION_JSON_VALUE)
                .body("{\"choices\":[{\"message\":{\"content\":\"ok\"}}]}")
                .build());
        TestAiConfigResp testResp = service.testConfig(10L, draftProbe);
        assertTrue(testResp.isOk());
        String probeSid = capturedProbeRequest.get().headers().getFirst("CommandCode-Session-Id");
        assertNotNull(probeSid);
        assertTrue(probeSid.startsWith("probe-10-"));

        // 4. 显式传空 Map {} 清空自定义头，且 DecryptedLlmConfig 回填空 Map
        UpdateAiConfigRequest clearReq = new UpdateAiConfigRequest();
        clearReq.setCustomHeaders(Collections.emptyMap());
        service.updateConfig(10L, clearReq);
        existing.setCustomHeadersJson(null);
        AiConfigResp resp = service.getConfig(10L);
        assertNotNull(resp.getCustomHeaders());
        assertTrue(resp.getCustomHeaders().isEmpty());
        DecryptedLlmConfig decrypted = service.getOptionalDecryptedConfig(10L);
        assertNotNull(decrypted);
        assertTrue(decrypted.getCustomHeaders().isEmpty());

        // 5. PythonAiClient 编码透传验证（Base64 UTF-8 JSON）
        String encoded = com.workbench.common.CustomLlmHeadersHelper.encodeBase64Header(headers);
        assertNotNull(encoded);
        String decoded = new String(java.util.Base64.getDecoder().decode(encoded), StandardCharsets.UTF_8);
        assertTrue(decoded.contains("CommandCode-Session-Id"));
    }
}

package com.workbench.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.workbench.client.PythonAiClient;
import com.workbench.common.BizException;
import com.workbench.common.GlobalExceptionHandler;
import com.workbench.config.AiProperties;
import com.workbench.config.AuthUserPrincipal;
import com.workbench.controller.TranslationController;
import com.workbench.dto.DecryptedLlmConfig;
import com.workbench.dto.QuickTranslateRequest;
import com.workbench.dto.TranslatePagesRequest;
import com.workbench.entity.AiUsageLedger;
import com.workbench.entity.GroupMember;
import com.workbench.entity.PaperDoc;
import com.workbench.mapper.AiUsageLedgerMapper;
import com.workbench.mapper.GroupMemberMapper;
import com.workbench.mapper.GroupPaperMapper;
import com.workbench.mapper.PaperDocMapper;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.codec.ServerSentEvent;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Sinks;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.request;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@ExtendWith(MockitoExtension.class)
class TranslationProxyServiceTest {

    @Mock
    private PaperService paperService;
    @Mock
    private UserAiConfigService userAiConfigService;
    @Mock
    private PythonAiClient pythonAiClient;
    @Mock
    private GroupMemberMapper groupMemberMapper;
    @Mock
    private GroupPaperMapper groupPaperMapper;
    @Mock
    private PaperDocMapper paperDocMapper;

    private ObjectMapper objectMapper;
    private TranslationProxyService translationProxyService;
    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        objectMapper = new ObjectMapper();
        AiProperties aiProperties = new AiProperties();
        aiProperties.setSseTimeoutMs(30000L);
        translationProxyService = new TranslationProxyService(
                paperService,
                userAiConfigService,
                pythonAiClient,
                groupMemberMapper,
                groupPaperMapper,
                paperDocMapper,
                objectMapper,
                aiProperties
        );
        mockMvc = MockMvcBuilders.standaloneSetup(new TranslationController(translationProxyService))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @AfterEach
    void tearDown() {
        SecurityContextHolder.clearContext();
    }

    private PaperDoc readyDoc(String paperId) {
        PaperDoc doc = new PaperDoc();
        doc.setPaperId(paperId);
        doc.setParseStatus("READY");
        return doc;
    }

    private DecryptedLlmConfig sampleLlmConfig() {
        return DecryptedLlmConfig.builder()
                .baseUrl("https://api.openai.com/v1")
                .modelName("gpt-4o-mini")
                .apiKey("sk-user-secret")
                .build();
    }

    @Test
    @SuppressWarnings("unchecked")
    void getTranslationRewritesBlockImgUrlWithoutRequiringByok() {
        when(paperService.assertUserHasPaperDoc(10L, "paper-1")).thenReturn(readyDoc("paper-1"));

        Map<String, Object> blk = new HashMap<>();
        blk.put("block_id", "b1");
        blk.put("img_url", "/api/papers/paper-1/crop?path=images/fig1.jpg");
        Map<String, Object> page = new HashMap<>();
        page.put("pdf_page", 1);
        page.put("blocks", Collections.singletonList(blk));
        Map<String, Object> pythonResp = new HashMap<>();
        pythonResp.put("paper_id", "paper-1");
        pythonResp.put("pages", Collections.singletonList(page));

        when(pythonAiClient.getPaperTranslation("paper-1", "zh-CN")).thenReturn(pythonResp);

        Map<String, Object> actual = translationProxyService.getTranslation(10L, "paper-1", null);
        List<Map<String, Object>> pages = (List<Map<String, Object>>) actual.get("pages");
        List<Map<String, Object>> blocks = (List<Map<String, Object>>) pages.get(0).get("blocks");
        assertEquals("/api/v1/papers/paper-1/crop?path=images/fig1.jpg", blocks.get(0).get("img_url"));
        verify(userAiConfigService, never()).requireDecryptedLlmConfig(any());
    }

    @Test
    void getTranslationAllowsGroupSharedPaperAccess() {
        when(paperService.assertUserHasPaperDoc(22L, "paper-grp"))
                .thenThrow(BizException.forbidden("当前用户未拥有该论文的访问权限: paper-grp"));
        GroupMember membership = new GroupMember();
        membership.setGroupId(9L);
        membership.setUserId(22L);
        when(groupMemberMapper.selectList(any())).thenReturn(Collections.singletonList(membership));
        when(groupPaperMapper.selectCount(any())).thenReturn(1L);
        when(paperDocMapper.selectOne(any())).thenReturn(readyDoc("paper-grp"));

        Map<String, Object> pythonResp = new HashMap<>();
        pythonResp.put("paper_id", "paper-grp");
        when(pythonAiClient.getPaperTranslation("paper-grp", "en")).thenReturn(pythonResp);

        Map<String, Object> actual = translationProxyService.getTranslation(22L, "paper-grp", "en");
        assertEquals("paper-grp", actual.get("paper_id"));
    }

    @Test
    void rejectsNonReadyAndUnauthorizedPaperWithClearMessages() {
        PaperDoc localOnly = new PaperDoc();
        localOnly.setPaperId("p-local");
        localOnly.setParseStatus("LOCAL_ONLY");
        when(paperService.assertUserHasPaperDoc(1L, "p-local")).thenReturn(localOnly);

        BizException localEx = assertThrows(BizException.class,
                () -> translationProxyService.getTranslation(1L, "p-local", "zh-CN"));
        assertEquals(409, localEx.getCode());
        assertTrue(localEx.getMessage().contains("开启 AI 解析"));

        PaperDoc processing = new PaperDoc();
        processing.setPaperId("p-proc");
        processing.setParseStatus("PROCESSING");
        when(paperService.assertUserHasPaperDoc(1L, "p-proc")).thenReturn(processing);

        BizException procEx = assertThrows(BizException.class,
                () -> translationProxyService.getTranslation(1L, "p-proc", "zh-CN"));
        assertEquals(409, procEx.getCode());
        assertTrue(procEx.getMessage().contains("后台解析"));

        when(paperService.assertUserHasPaperDoc(2L, "p-other"))
                .thenThrow(BizException.forbidden("当前用户未拥有该论文的访问权限: p-other"));
        when(groupMemberMapper.selectList(any())).thenReturn(Collections.emptyList());

        BizException forbiddenEx = assertThrows(BizException.class,
                () -> translationProxyService.getTranslation(2L, "p-other", "zh-CN"));
        assertEquals(403, forbiddenEx.getCode());
    }

    @Test
    void streamPagesTranslationForwardsByokHeadersRewritesCropUrlAndSetsNoBufferingHeaders() throws Exception {
        AuthUserPrincipal principal = new AuthUserPrincipal(12L, "alice", "USER");
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, Collections.emptyList())
        );

        DecryptedLlmConfig llmConfig = sampleLlmConfig();
        when(userAiConfigService.requireDecryptedLlmConfig(12L)).thenReturn(llmConfig);
        when(paperService.assertUserHasPaperDoc(12L, "paper-1")).thenReturn(readyDoc("paper-1"));

        ServerSentEvent<String> blockEv = ServerSentEvent.<String>builder()
                .data("{\"type\":\"block_done\",\"pdf_page\":1,\"block\":{\"block_id\":\"blk_1\",\"translated_text\":\"中文译文\",\"img_url\":\"/api/papers/paper-1/crop?path=images/fig1.jpg\"}}")
                .build();
        ServerSentEvent<String> doneEv = ServerSentEvent.<String>builder()
                .data("{\"type\":\"done\",\"translated_pages\":1,\"total_pages\":5,\"status\":\"partial\"}")
                .build();

        when(pythonAiClient.streamTranslatePages(eq("paper-1"), any(), eq(llmConfig)))
                .thenReturn(Flux.just(blockEv, doneEv));

        MvcResult mvcResult = mockMvc.perform(post("/api/papers/paper-1/translation/pages")
                        .contentType("application/json")
                        .content("{\"pages\":[1],\"lang\":\"zh-CN\"}"))
                .andExpect(request().asyncStarted())
                .andReturn();

        MvcResult completedResult = mockMvc.perform(asyncDispatch(mvcResult))
                .andExpect(status().isOk())
                .andExpect(header().string("X-Accel-Buffering", "no"))
                .andReturn();

        String body = completedResult.getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertTrue(body.contains("中文译文"), "Actual SSE body: " + body);
        assertTrue(body.contains("/api/v1/papers/paper-1/crop?path=images/fig1.jpg"), "Actual SSE body: " + body);
        assertTrue(completedResult.getResponse().getHeader("Cache-Control").contains("no-cache"));
    }

    @Test
    void streamFullTranslationDisposesUpstreamSubscriptionOnClientDisconnect() throws Exception {
        AuthUserPrincipal principal = new AuthUserPrincipal(15L, "bob", "USER");
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, Collections.emptyList())
        );

        DecryptedLlmConfig llmConfig = sampleLlmConfig();
        when(userAiConfigService.requireDecryptedLlmConfig(15L)).thenReturn(llmConfig);
        when(paperService.assertUserHasPaperDoc(15L, "paper-2")).thenReturn(readyDoc("paper-2"));

        AtomicBoolean cancelled = new AtomicBoolean(false);
        Sinks.Many<ServerSentEvent<String>> sink = Sinks.many().unicast().onBackpressureBuffer();
        Flux<ServerSentEvent<String>> upstream = sink.asFlux().doOnCancel(() -> cancelled.set(true));
        when(pythonAiClient.streamTranslateFull(eq("paper-2"), any(), eq(llmConfig))).thenReturn(upstream);

        MvcResult mvcResult = mockMvc.perform(post("/api/papers/paper-2/translation/full")
                        .contentType("application/json")
                        .content("{\"lang\":\"zh-CN\"}"))
                .andExpect(request().asyncStarted())
                .andReturn();

        mvcResult.getRequest().getAsyncContext().complete();

        assertTrue(cancelled.get(), "Expected upstream Flux to be disposed when SSE async context completes");
    }

    @Test
    void retryBlockRequiresByokAndRewritesImgUrl() throws Exception {
        DecryptedLlmConfig llmConfig = sampleLlmConfig();
        when(userAiConfigService.requireDecryptedLlmConfig(12L)).thenReturn(llmConfig);
        when(paperService.assertUserHasPaperDoc(12L, "paper-1")).thenReturn(readyDoc("paper-1"));

        Map<String, Object> blk = new HashMap<>();
        blk.put("block_id", "blk_9");
        blk.put("img_url", "/api/papers/paper-1/crop?path=images/tbl.jpg");
        Map<String, Object> retryResp = new HashMap<>();
        retryResp.put("ok", true);
        retryResp.put("block", blk);
        when(pythonAiClient.retryTranslationBlock(eq("paper-1"), eq("blk_9"), any(), eq(llmConfig)))
                .thenReturn(retryResp);

        @SuppressWarnings("unchecked")
        Map<String, Object> actual = translationProxyService.retryBlock(12L, "paper-1", "blk_9", null);
        @SuppressWarnings("unchecked")
        Map<String, Object> actualBlock = (Map<String, Object>) actual.get("block");
        assertEquals("/api/v1/papers/paper-1/crop?path=images/tbl.jpg", actualBlock.get("img_url"));

        String rewrittenSse = translationProxyService.processSsePayload(
                "{\"type\":\"block_done\",\"block\":{\"block_id\":\"b2\",\"img_url\":\"/api/papers/paper-1/crop?path=images/a.png\"}}");
        JsonNode root = objectMapper.readTree(rewrittenSse);
        assertEquals("/api/v1/papers/paper-1/crop?path=images/a.png", root.path("block").path("img_url").asText());
    }

    @Test
    void writeEndpointsRejectUnconfiguredByok() {
        when(userAiConfigService.requireDecryptedLlmConfig(99L))
                .thenThrow(BizException.forbidden("请先在「AI 配置」中填写你的 API Key 以解锁 AI 功能"));

        TranslatePagesRequest pagesReq = new TranslatePagesRequest();
        pagesReq.setPages(Arrays.asList(1, 2));

        BizException pagesEx = assertThrows(BizException.class,
                () -> translationProxyService.streamPagesTranslation(99L, "paper-1", pagesReq));
        assertEquals(403, pagesEx.getCode());

        BizException fullEx = assertThrows(BizException.class,
                () -> translationProxyService.streamFullTranslation(99L, "paper-1", null));
        assertEquals(403, fullEx.getCode());

        BizException retryEx = assertThrows(BizException.class,
                () -> translationProxyService.retryBlock(99L, "paper-1", "b1", null));
        assertEquals(403, retryEx.getCode());
    }

    @Test
    void quickTranslateRecordsUsageLedgerAndAllowsLocalOnlyPaper() {
        AiUsageLedgerMapper ledgerMapper = org.mockito.Mockito.mock(AiUsageLedgerMapper.class);
        AiProperties aiProperties = new AiProperties();
        aiProperties.setSseTimeoutMs(30000L);
        TranslationProxyService serviceWithLedger = new TranslationProxyService(
                paperService,
                userAiConfigService,
                pythonAiClient,
                groupMemberMapper,
                groupPaperMapper,
                paperDocMapper,
                ledgerMapper,
                objectMapper,
                aiProperties
        );

        PaperDoc localOnlyDoc = new PaperDoc();
        localOnlyDoc.setPaperId("paper-local");
        localOnlyDoc.setParseStatus("LOCAL_ONLY");
        when(paperService.assertUserHasPaperDoc(12L, "paper-local")).thenReturn(localOnlyDoc);
        DecryptedLlmConfig llmConfig = sampleLlmConfig();
        when(userAiConfigService.requireDecryptedLlmConfig(12L)).thenReturn(llmConfig);

        Map<String, Object> usage = new HashMap<>();
        usage.put("prompt_tokens", 28);
        usage.put("completion_tokens", 16);
        usage.put("total_tokens", 44);
        usage.put("cached_tokens", 0);
        usage.put("duration_ms", 320);
        usage.put("llm_calls", 1);
        Map<String, Object> pyResp = new HashMap<>();
        pyResp.put("translated_text", "中文学术译文");
        pyResp.put("usage", usage);
        when(pythonAiClient.quickTranslate(any(QuickTranslateRequest.class), eq(llmConfig))).thenReturn(pyResp);

        QuickTranslateRequest req = new QuickTranslateRequest();
        req.setText("Attention is all you need.");
        req.setTargetLang("zh-CN");
        req.setContextHint("Transformer");

        Map<String, Object> res = serviceWithLedger.quickTranslate(12L, "paper-local", req);
        assertEquals("中文学术译文", res.get("translated_text"));

        ArgumentCaptor<AiUsageLedger> captor = ArgumentCaptor.forClass(AiUsageLedger.class);
        verify(ledgerMapper).insert(captor.capture());
        AiUsageLedger ledger = captor.getValue();
        assertEquals(12L, ledger.getUserId());
        assertEquals("paper-local", ledger.getPaperId());
        assertEquals("quick_translate", ledger.getRoute());
        assertEquals("completed", ledger.getStatus());
        assertEquals(44, ledger.getTotalTokens());
        assertEquals(320, ledger.getDurationMs());

        // 未配置 BYOK 返回 403 且不记账
        when(userAiConfigService.requireDecryptedLlmConfig(99L))
                .thenThrow(BizException.forbidden("请先配置 API Key"));
        when(paperService.assertUserHasPaperDoc(99L, "paper-local")).thenReturn(localOnlyDoc);
        assertEquals(403, assertThrows(BizException.class,
                () -> serviceWithLedger.quickTranslate(99L, "paper-local", req)).getCode());
    }
}

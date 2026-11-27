package com.workbench.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.workbench.client.PythonAiClient;
import com.workbench.common.BizException;
import com.workbench.common.GlobalExceptionHandler;
import com.workbench.config.AiProperties;
import com.workbench.config.AuthUserPrincipal;
import com.workbench.controller.ChatController;
import com.workbench.dto.AskRequest;
import com.workbench.dto.DecryptedLlmConfig;
import com.workbench.dto.RegionPayloadDto;
import com.workbench.entity.AiUsageLedger;
import com.workbench.entity.PaperDoc;
import com.workbench.entity.UserAnnotationAcl;
import com.workbench.mapper.AiUsageLedgerMapper;
import com.workbench.mapper.UserAnnotationAclMapper;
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

import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;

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
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.request;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@ExtendWith(MockitoExtension.class)
class ChatProxyServiceSseTest {

    @Mock
    private PaperService paperService;
    @Mock
    private AnnotationService annotationService;
    @Mock
    private UserAiConfigService userAiConfigService;
    @Mock
    private PythonAiClient pythonAiClient;
    @Mock
    private UserAnnotationAclMapper userAnnotationAclMapper;
    @Mock
    private AiUsageLedgerMapper aiUsageLedgerMapper;

    private ObjectMapper objectMapper;
    private ChatProxyService chatProxyService;
    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        objectMapper = new ObjectMapper();
        AiProperties aiProperties = new AiProperties();
        aiProperties.setSseTimeoutMs(30000L);
        chatProxyService = new ChatProxyService(
                paperService,
                annotationService,
                userAiConfigService,
                pythonAiClient,
                userAnnotationAclMapper,
                aiUsageLedgerMapper,
                objectMapper,
                aiProperties
        );
        mockMvc = MockMvcBuilders.standaloneSetup(new ChatController(chatProxyService))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @AfterEach
    void tearDown() {
        SecurityContextHolder.clearContext();
    }

    @Test
    void processDoneEventPersistsAclAndUsageAndRewritesCropUrl() throws Exception {
        AskRequest req = new AskRequest();
        req.setQuestion("解释图 2 的注意力结构");
        RegionPayloadDto region = new RegionPayloadDto();
        region.setPdfPage(3);
        region.setBbox(Arrays.asList(100.0, 200.0, 800.0, 500.0));
        req.setRegion(region);

        String doneJson = "{"
                + "\"type\":\"done\","
                + "\"result\":{"
                + "  \"paper_id\":\"paper-xyz\","
                + "  \"thread_id\":\"thr_abc123\","
                + "  \"annotation_id\":\"ann_abc123\","
                + "  \"run_id\":\"run_999\","
                + "  \"route\":\"paper_qa\","
                + "  \"stop_reason\":\"completed\","
                + "  \"answer\":\"图 2 展示了分组查询注意力。\","
                + "  \"annotation\":{\"pdf_page\":3,\"bbox\":[100.0,200.0,800.0,500.0],\"selected_text\":\"GQA 结构图\"},"
                + "  \"sent_images\":[{\"object_id\":\"fig_2\",\"path\":\"images/fig2.jpg\",\"url\":\"/api/papers/paper-xyz/crop?path=images/fig2.jpg\"}],"
                + "  \"usage\":{\"duration_ms\":1850,\"llm_calls\":3,\"prompt_tokens\":4200,\"completion_tokens\":380,\"total_tokens\":4580,\"cached_tokens\":3100}"
                + "}"
                + "}";

        when(userAnnotationAclMapper.selectOne(any())).thenReturn(null);
        when(aiUsageLedgerMapper.selectOne(any())).thenReturn(null);

        String rewritten = chatProxyService.processSsePayload(88L, "paper-xyz", req, doneJson);
        JsonNode root = objectMapper.readTree(rewritten);
        String rewrittenUrl = root.path("result").path("sent_images").get(0).path("url").asText();
        assertEquals("/api/v1/papers/paper-xyz/crop?path=images/fig2.jpg", rewrittenUrl);

        ArgumentCaptor<UserAnnotationAcl> aclCaptor = ArgumentCaptor.forClass(UserAnnotationAcl.class);
        verify(userAnnotationAclMapper).insert(aclCaptor.capture());
        UserAnnotationAcl savedAcl = aclCaptor.getValue();
        assertEquals(88L, savedAcl.getUserId());
        assertEquals("paper-xyz", savedAcl.getPaperId());
        assertEquals("thr_abc123", savedAcl.getThreadId());
        assertEquals("ann_abc123", savedAcl.getAnnotationId());
        assertEquals(3, savedAcl.getPdfPage());
        assertEquals("[100.0,200.0,800.0,500.0]", savedAcl.getBboxJson());
        assertEquals("GQA 结构图", savedAcl.getTitle());

        ArgumentCaptor<AiUsageLedger> ledgerCaptor = ArgumentCaptor.forClass(AiUsageLedger.class);
        verify(aiUsageLedgerMapper).insert(ledgerCaptor.capture());
        AiUsageLedger savedLedger = ledgerCaptor.getValue();
        assertEquals(88L, savedLedger.getUserId());
        assertEquals("paper-xyz", savedLedger.getPaperId());
        assertEquals("thr_abc123", savedLedger.getThreadId());
        assertEquals("run_999", savedLedger.getRunId());
        assertEquals("paper_qa", savedLedger.getRoute());
        assertEquals("completed", savedLedger.getStopReason());
        assertEquals(1850, savedLedger.getDurationMs());
        assertEquals(3, savedLedger.getLlmCalls());
        assertEquals(4200, savedLedger.getPromptTokens());
        assertEquals(380, savedLedger.getCompletionTokens());
        assertEquals(4580, savedLedger.getTotalTokens());
        assertEquals(3100, savedLedger.getCachedTokens());
        assertEquals(1, savedLedger.getSentImageCount());
        assertEquals("completed", savedLedger.getStatus());
    }

    @Test
    void askStreamForwardsUtf8SseEventsAndPersistsOnDone() throws Exception {
        AuthUserPrincipal principal = new AuthUserPrincipal(12L, "alice", "USER");
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, Collections.emptyList())
        );

        PaperDoc readyDoc = new PaperDoc();
        readyDoc.setPaperId("paper-1");
        readyDoc.setParseStatus("READY");
        DecryptedLlmConfig llmConfig = DecryptedLlmConfig.builder()
                .baseUrl("https://api.openai.com/v1")
                .modelName("gpt-4o-mini")
                .apiKey("sk-user-secret")
                .build();
        when(userAiConfigService.requireDecryptedLlmConfig(12L)).thenReturn(llmConfig);
        when(paperService.assertUserHasPaperDoc(12L, "paper-1")).thenReturn(readyDoc);
        when(userAnnotationAclMapper.selectOne(any())).thenReturn(null);
        when(aiUsageLedgerMapper.selectOne(any())).thenReturn(null);

        ServerSentEvent<String> statusEv = ServerSentEvent.<String>builder()
                .data("{\"type\":\"status\",\"stage\":\"planner\",\"message\":\"正在规划检索\"}")
                .build();
        ServerSentEvent<String> tokenEv = ServerSentEvent.<String>builder()
                .data("{\"type\":\"token\",\"content\":\"这是中文回答\"}")
                .build();
        ServerSentEvent<String> doneEv = ServerSentEvent.<String>builder()
                .data("{\"type\":\"done\",\"result\":{\"thread_id\":\"thr_1\",\"run_id\":\"run_1\",\"route\":\"chitchat\",\"stop_reason\":\"completed\",\"sent_images\":[],\"usage\":{\"duration_ms\":500,\"llm_calls\":1,\"prompt_tokens\":100,\"completion_tokens\":20,\"total_tokens\":120,\"cached_tokens\":0}}}")
                .build();

        when(pythonAiClient.streamAsk(eq("paper-1"), any(), eq(llmConfig)))
                .thenReturn(Flux.just(statusEv, tokenEv, doneEv));

        MvcResult mvcResult = mockMvc.perform(post("/api/v1/papers/paper-1/ask/stream")
                        .contentType("application/json")
                        .content("{\"question\":\"你好\"}"))
                .andExpect(request().asyncStarted())
                .andReturn();

        MvcResult completedResult = mockMvc.perform(asyncDispatch(mvcResult))
                .andExpect(status().isOk())
                .andReturn();

        String body = completedResult.getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertTrue(body.contains("正在规划检索"), "Actual SSE body: " + body);
        assertTrue(body.contains("这是中文回答"), "Actual SSE body: " + body);
        assertTrue(body.contains("\"run_id\":\"run_1\""), "Actual SSE body: " + body);
        verify(aiUsageLedgerMapper).insert(any(AiUsageLedger.class));
    }

    @Test
    void interruptRunShouldRejectOtherUsersRunWith403() {
        AiUsageLedger otherUserLedger = new AiUsageLedger();
        otherUserLedger.setUserId(1L);
        otherUserLedger.setRunId("run_other");
        when(aiUsageLedgerMapper.selectOne(any())).thenReturn(otherUserLedger);

        BizException ex = assertThrows(BizException.class,
                () -> chatProxyService.interruptRun(2L, "run_other", null));
        assertEquals(403, ex.getCode());
    }

    @Test
    void askStreamRejectsNonReadyPaperWithFriendlyConflictMessage() {
        DecryptedLlmConfig llmConfig = DecryptedLlmConfig.builder()
                .baseUrl("https://api.openai.com/v1")
                .modelName("gpt-4o-mini")
                .apiKey("sk-user-secret")
                .build();
        when(userAiConfigService.requireDecryptedLlmConfig(12L)).thenReturn(llmConfig);

        PaperDoc processingDoc = new PaperDoc();
        processingDoc.setPaperId("paper-proc");
        processingDoc.setParseStatus("PROCESSING");
        when(paperService.assertUserHasPaperDoc(12L, "paper-proc")).thenReturn(processingDoc);

        AskRequest req = new AskRequest();
        req.setQuestion("这篇论文主要研究了什么？");

        BizException ex = assertThrows(BizException.class,
                () -> chatProxyService.askStream(12L, "paper-proc", req));
        assertEquals(409, ex.getCode());
        assertTrue(ex.getMessage().contains("后台解析"));
        verify(pythonAiClient, never()).streamAsk(any(), any());
        verify(pythonAiClient, never()).streamAsk(any(), any(), any());
    }

    @Test
    void askStreamRejectsUnconfiguredLlmKeyWith403() throws Exception {
        AuthUserPrincipal principal = new AuthUserPrincipal(12L, "alice", "USER");
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, Collections.emptyList())
        );

        when(userAiConfigService.requireDecryptedLlmConfig(12L))
                .thenThrow(BizException.forbidden("请先在「AI 配置」中填写你的 API Key 以解锁 AI 功能"));

        MvcResult res = mockMvc.perform(post("/api/v1/papers/paper-1/ask/stream")
                        .contentType("application/json")
                        .content("{\"question\":\"你好\"}"))
                .andExpect(status().isForbidden())
                .andReturn();

        String json = res.getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertTrue(json.contains("请先在「AI 配置」中填写你的 API Key 以解锁 AI 功能"));
        verify(pythonAiClient, never()).streamAsk(any(), any(), any());
    }
}

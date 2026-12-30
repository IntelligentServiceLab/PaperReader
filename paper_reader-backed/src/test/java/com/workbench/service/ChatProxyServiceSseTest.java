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
        assertEquals("解释图 2 的注意力结构", savedAcl.getTitle());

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

    @Test
    void validateAskPermissionsAllowsImageOnlyAndRejectsInvalidImages() {
        PaperDoc readyDoc = new PaperDoc();
        readyDoc.setPaperId("paper-img");
        readyDoc.setParseStatus("READY");
        when(paperService.assertUserHasPaperDoc(12L, "paper-img")).thenReturn(readyDoc);

        // 1) 空文本 + 空图 -> 400
        AskRequest emptyReq = new AskRequest();
        emptyReq.setQuestion("   ");
        BizException emptyEx = assertThrows(BizException.class,
                () -> chatProxyService.validateAskPermissions(12L, "paper-img", emptyReq));
        assertEquals(400, emptyEx.getCode());

        // 2) 非法 MIME -> 400
        AskRequest.UserImageDto badMime = new AskRequest.UserImageDto();
        badMime.setDataUrl("data:image/svg+xml;base64,PHN2Zz4=");
        AskRequest badMimeReq = new AskRequest();
        badMimeReq.setImages(Collections.singletonList(badMime));
        BizException mimeEx = assertThrows(BizException.class,
                () -> chatProxyService.validateAskPermissions(12L, "paper-img", badMimeReq));
        assertEquals(400, mimeEx.getCode());

        // 3) 超过 3 张 -> 400
        AskRequest.UserImageDto validImg = new AskRequest.UserImageDto();
        validImg.setDataUrl("data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=");
        validImg.setName("shot.webp");
        AskRequest tooManyReq = new AskRequest();
        tooManyReq.setImages(Arrays.asList(validImg, validImg, validImg, validImg));
        BizException manyEx = assertThrows(BizException.class,
                () -> chatProxyService.validateAskPermissions(12L, "paper-img", tooManyReq));
        assertEquals(400, manyEx.getCode());

        // 4) 超大字符串 -> 400
        StringBuilder huge = new StringBuilder("data:image/png;base64,");
        for (int i = 0; i < 2_900_005; i++) {
            huge.append('A');
        }
        AskRequest.UserImageDto hugeImg = new AskRequest.UserImageDto();
        hugeImg.setDataUrl(huge.toString());
        AskRequest hugeReq = new AskRequest();
        hugeReq.setImages(Collections.singletonList(hugeImg));
        BizException hugeEx = assertThrows(BizException.class,
                () -> chatProxyService.validateAskPermissions(12L, "paper-img", hugeReq));
        assertEquals(400, hugeEx.getCode());

        // 5) 纯图无文字合法请求 -> 放行
        AskRequest imageOnlyReq = new AskRequest();
        imageOnlyReq.setImages(Collections.singletonList(validImg));
        chatProxyService.validateAskPermissions(12L, "paper-img", imageOnlyReq);
    }

    @Test
    void processDoneEventRewritesUserImagesUrlAndSetsDefaultTitleForImageOnly() throws Exception {
        AskRequest.UserImageDto img = new AskRequest.UserImageDto();
        img.setDataUrl("data:image/webp;base64,UklGRg==");
        img.setName("paste.webp");
        AskRequest req = new AskRequest();
        req.setImages(Collections.singletonList(img));

        String doneJson = "{"
                + "\"type\":\"done\","
                + "\"result\":{"
                + "  \"paper_id\":\"paper-img\","
                + "  \"thread_id\":\"thr_img1\","
                + "  \"run_id\":\"run_img1\","
                + "  \"route\":\"visual_direct\","
                + "  \"stop_reason\":\"visual_direct\","
                + "  \"answer\":\"这是截图解析\","
                + "  \"sent_images\":[],"
                + "  \"user_images\":[{\"path\":\"images/user_uploads/abc.webp\",\"name\":\"paste.webp\",\"url\":\"/api/papers/paper-img/crop?path=images/user_uploads/abc.webp\"}],"
                + "  \"usage\":{\"duration_ms\":500,\"llm_calls\":2,\"prompt_tokens\":300,\"completion_tokens\":80,\"total_tokens\":380,\"cached_tokens\":0}"
                + "}"
                + "}";

        when(userAnnotationAclMapper.selectOne(any())).thenReturn(null);
        when(aiUsageLedgerMapper.selectOne(any())).thenReturn(null);

        String rewritten = chatProxyService.processSsePayload(7L, "paper-img", req, doneJson);
        JsonNode root = objectMapper.readTree(rewritten);
        String url = root.path("result").path("user_images").get(0).path("url").asText();
        assertEquals("/api/v1/papers/paper-img/crop?path=images/user_uploads/abc.webp", url);

        ArgumentCaptor<UserAnnotationAcl> aclCaptor = ArgumentCaptor.forClass(UserAnnotationAcl.class);
        verify(userAnnotationAclMapper).insert(aclCaptor.capture());
        assertEquals("图表/截图问答", aclCaptor.getValue().getTitle());
    }

    @Test
    void processDoneEventPrefersPlannerThreadTitleOverSelectedTextAndStripsQuotePrefix() throws Exception {
        AskRequest req = new AskRequest();
        req.setQuestion("> 引用段落\n\n为什么损失函数要加这一项？");
        req.setSelectedText("Very long raw English paragraph selected from PDF page 3...");
        String doneJson = "{"
                + "\"type\":\"done\","
                + "\"result\":{"
                + "  \"paper_id\":\"paper-t\","
                + "  \"thread_id\":\"thr_t1\","
                + "  \"thread_title\":\"损失函数正则项作用\","
                + "  \"run_id\":\"run_t1\","
                + "  \"route\":\"paper_qa\","
                + "  \"stop_reason\":\"completed\","
                + "  \"answer\":\"正则项用于防止过拟合。\","
                + "  \"sent_images\":[],"
                + "  \"usage\":{\"duration_ms\":200,\"llm_calls\":2,\"prompt_tokens\":100,\"completion_tokens\":40,\"total_tokens\":140,\"cached_tokens\":0}"
                + "}"
                + "}";
        when(userAnnotationAclMapper.selectOne(any())).thenReturn(null);
        when(aiUsageLedgerMapper.selectOne(any())).thenReturn(null);

        chatProxyService.processSsePayload(9L, "paper-t", req, doneJson);
        ArgumentCaptor<UserAnnotationAcl> aclCaptor = ArgumentCaptor.forClass(UserAnnotationAcl.class);
        verify(userAnnotationAclMapper).insert(aclCaptor.capture());
        assertEquals("损失函数正则项作用", aclCaptor.getValue().getTitle());
    }

    @Test
    @SuppressWarnings("unchecked")
    void openThreadRewritesMessageUserImageUrls() {
        PaperDoc readyDoc = new PaperDoc();
        readyDoc.setPaperId("paper-img");
        readyDoc.setParseStatus("READY");
        UserAnnotationAcl acl = new UserAnnotationAcl();
        acl.setUserId(1L);
        acl.setPaperId("paper-img");
        acl.setThreadId("thr_img1");
        when(userAnnotationAclMapper.selectOne(any())).thenReturn(acl);
        when(paperService.assertUserHasPaper(1L, "paper-img")).thenReturn(null);

        java.util.Map<String, Object> imgItem = new java.util.HashMap<>();
        imgItem.put("path", "images/user_uploads/abc.webp");
        imgItem.put("url", "/api/papers/paper-img/crop?path=images/user_uploads/abc.webp");
        java.util.Map<String, Object> msg = new java.util.HashMap<>();
        msg.put("role", "user");
        msg.put("content", "解析图片");
        msg.put("user_images", Collections.singletonList(imgItem));
        java.util.Map<String, Object> pythonResp = new java.util.HashMap<>();
        pythonResp.put("messages", Collections.singletonList(msg));
        when(pythonAiClient.openThread("thr_img1")).thenReturn(pythonResp);

        AnnotationService realAnnService = new AnnotationService(
                userAnnotationAclMapper, paperService, pythonAiClient);
        java.util.Map<String, Object> opened = realAnnService.openThread(1L, "thr_img1");
        java.util.List<java.util.Map<String, Object>> msgs =
                (java.util.List<java.util.Map<String, Object>>) opened.get("messages");
        java.util.List<java.util.Map<String, Object>> imgs =
                (java.util.List<java.util.Map<String, Object>>) msgs.get(0).get("user_images");
        assertEquals("/api/v1/papers/paper-img/crop?path=images/user_uploads/abc.webp", imgs.get(0).get("url"));
    }

    @Test
    void askStreamAllowsThreadIdWithRegionAndDoesNotOverwriteExistingAclCoordinates() throws Exception {
        AuthUserPrincipal principal = new AuthUserPrincipal(12L, "alice", "USER");
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, Collections.emptyList())
        );

        PaperDoc readyDoc = new PaperDoc();
        readyDoc.setPaperId("paper-1");
        readyDoc.setParseStatus("READY");

        UserAnnotationAcl existingAcl = new UserAnnotationAcl();
        existingAcl.setId(5L);
        existingAcl.setUserId(12L);
        existingAcl.setPaperId("paper-1");
        existingAcl.setThreadId("thr_existing");
        existingAcl.setAnnotationId("ann_existing");
        existingAcl.setPdfPage(1);
        existingAcl.setBboxJson("[100.0,200.0,500.0,400.0]");
        existingAcl.setTitle("原始标签标题");

        DecryptedLlmConfig llmConfig = DecryptedLlmConfig.builder()
                .baseUrl("https://api.openai.com/v1")
                .modelName("gpt-4o-mini")
                .apiKey("sk-user-secret")
                .build();

        when(userAiConfigService.requireDecryptedLlmConfig(12L)).thenReturn(llmConfig);
        when(paperService.assertUserHasPaperDoc(12L, "paper-1")).thenReturn(readyDoc);
        when(annotationService.requireOwnedThread(12L, "thr_existing")).thenReturn(existingAcl);
        when(userAnnotationAclMapper.selectOne(any())).thenReturn(existingAcl);
        when(aiUsageLedgerMapper.selectOne(any())).thenReturn(null);

        ServerSentEvent<String> doneEv = ServerSentEvent.<String>builder()
                .data("{\"type\":\"done\",\"result\":{\"thread_id\":\"thr_existing\",\"annotation_id\":\"ann_existing\",\"run_id\":\"run_ovr_1\",\"route\":\"paper_qa\",\"stop_reason\":\"completed\",\"sent_images\":[],\"usage\":{\"duration_ms\":300,\"llm_calls\":2,\"prompt_tokens\":150,\"completion_tokens\":50,\"total_tokens\":200,\"cached_tokens\":0}}}")
                .build();
        when(pythonAiClient.streamAsk(eq("paper-1"), any(AskRequest.class), eq(llmConfig)))
                .thenReturn(Flux.just(doneEv));

        String reqJson = "{"
                + "\"question\":\"结合这段第 2 页内容解释\","
                + "\"thread_id\":\"thr_existing\","
                + "\"region\":{\"pdf_page\":2,\"bbox\":[10,20,800,600]},"
                + "\"selected_text\":\"Table 1 准确率\""
                + "}";

        MvcResult mvcResult = mockMvc.perform(post("/api/v1/papers/paper-1/ask/stream")
                        .contentType("application/json")
                        .content(reqJson))
                .andExpect(request().asyncStarted())
                .andReturn();

        mockMvc.perform(asyncDispatch(mvcResult))
                .andExpect(status().isOk());

        // 1) 校验 thread_id 与临时 region/selected_text 原样共存透传给 Python
        ArgumentCaptor<AskRequest> reqCaptor = ArgumentCaptor.forClass(AskRequest.class);
        verify(pythonAiClient).streamAsk(eq("paper-1"), reqCaptor.capture(), eq(llmConfig));
        AskRequest forwarded = reqCaptor.getValue();
        assertEquals("thr_existing", forwarded.getThreadId());
        assertEquals(2, forwarded.getRegion().getPdfPage());
        assertEquals(Arrays.asList(10.0, 20.0, 800.0, 600.0), forwarded.getRegion().getBbox());
        assertEquals("Table 1 准确率", forwarded.getSelectedText());

        // 2) 校验已有 ACL 记录绝不被临时续聊 region 覆写坐标与元数据
        ArgumentCaptor<UserAnnotationAcl> aclCaptor = ArgumentCaptor.forClass(UserAnnotationAcl.class);
        verify(userAnnotationAclMapper).updateById(aclCaptor.capture());
        verify(userAnnotationAclMapper, never()).insert(any(UserAnnotationAcl.class));
        UserAnnotationAcl updated = aclCaptor.getValue();
        assertEquals("ann_existing", updated.getAnnotationId());
        assertEquals(1, updated.getPdfPage());
        assertEquals("[100.0,200.0,500.0,400.0]", updated.getBboxJson());
        assertEquals("原始标签标题", updated.getTitle());
    }

    @Test
    @SuppressWarnings("unchecked")
    void regionCropsIsOrthogonalToUserImagesValidatedAndUrlRewritten() throws Exception {
        PaperDoc readyDoc = new PaperDoc();
        readyDoc.setPaperId("paper-crop");
        readyDoc.setParseStatus("READY");
        when(paperService.assertUserHasPaperDoc(12L, "paper-crop")).thenReturn(readyDoc);

        AskRequest.UserImageDto validImg = new AskRequest.UserImageDto();
        validImg.setDataUrl("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=");
        validImg.setName("shot.png");

        // 1) 3 张外部贴图 + 1 张独立 region_crops.focus 应放行（不占 3 张配额）
        AskRequest req = new AskRequest();
        req.setQuestion("解释局部模块");
        req.setImages(Arrays.asList(validImg, validImg, validImg));
        AskRequest.RegionCropsDto crops = new AskRequest.RegionCropsDto();
        crops.setFocus(validImg);
        req.setRegionCrops(crops);
        chatProxyService.validateAskPermissions(12L, "paper-crop", req);

        // 2) 非法 MIME 的 region_crops.focus 应返回 400
        AskRequest.UserImageDto badImg = new AskRequest.UserImageDto();
        badImg.setDataUrl("data:image/svg+xml;base64,PHN2Zz4=");
        AskRequest.RegionCropsDto badCrops = new AskRequest.RegionCropsDto();
        badCrops.setFocus(badImg);
        AskRequest badReq = new AskRequest();
        badReq.setQuestion("test");
        badReq.setRegionCrops(badCrops);
        BizException badEx = assertThrows(BizException.class,
                () -> chatProxyService.validateAskPermissions(12L, "paper-crop", badReq));
        assertEquals(400, badEx.getCode());

        // 3) SSE done 事件中 result.region_crops.focus.url 应改写为网关前缀
        String doneJson = "{"
                + "\"type\":\"done\","
                + "\"result\":{"
                + "  \"paper_id\":\"paper-crop\","
                + "  \"thread_id\":\"thr_crop1\","
                + "  \"run_id\":\"run_crop1\","
                + "  \"route\":\"paper_qa\","
                + "  \"stop_reason\":\"completed\","
                + "  \"answer\":\"局部解析\","
                + "  \"sent_images\":[],"
                + "  \"region_crops\":{\"focus\":{\"path\":\"images/user_uploads/thr_crop1/region_focus_abc.png\",\"name\":\"region-p5-focus.png\",\"url\":\"/api/papers/paper-crop/crop?path=images/user_uploads/thr_crop1/region_focus_abc.png\"}},"
                + "  \"usage\":{\"duration_ms\":200,\"llm_calls\":2,\"prompt_tokens\":100,\"completion_tokens\":40,\"total_tokens\":140,\"cached_tokens\":0}"
                + "}"
                + "}";
        when(userAnnotationAclMapper.selectOne(any())).thenReturn(null);
        when(aiUsageLedgerMapper.selectOne(any())).thenReturn(null);
        String rewritten = chatProxyService.processSsePayload(12L, "paper-crop", req, doneJson);
        JsonNode root = objectMapper.readTree(rewritten);
        assertEquals(
                "/api/v1/papers/paper-crop/crop?path=images/user_uploads/thr_crop1/region_focus_abc.png",
                root.path("result").path("region_crops").path("focus").path("url").asText()
        );

        // 4) openThread 应同步改写历史 messages[].region_crops.focus.url
        UserAnnotationAcl acl = new UserAnnotationAcl();
        acl.setUserId(12L);
        acl.setPaperId("paper-crop");
        acl.setThreadId("thr_crop1");
        when(userAnnotationAclMapper.selectOne(any())).thenReturn(acl);
        when(paperService.assertUserHasPaper(12L, "paper-crop")).thenReturn(null);

        java.util.Map<String, Object> focusMap = new java.util.HashMap<>();
        focusMap.put("path", "images/user_uploads/thr_crop1/region_focus_abc.png");
        focusMap.put("url", "/api/papers/paper-crop/crop?path=images/user_uploads/thr_crop1/region_focus_abc.png");
        java.util.Map<String, Object> cropMap = new java.util.HashMap<>();
        cropMap.put("focus", focusMap);
        java.util.Map<String, Object> msg = new java.util.HashMap<>();
        msg.put("role", "user");
        msg.put("content", "解释局部模块");
        msg.put("region_crops", cropMap);
        java.util.Map<String, Object> pythonResp = new java.util.HashMap<>();
        pythonResp.put("messages", Collections.singletonList(msg));
        when(pythonAiClient.openThread("thr_crop1")).thenReturn(pythonResp);

        AnnotationService realAnnService = new AnnotationService(
                userAnnotationAclMapper, paperService, pythonAiClient);
        java.util.Map<String, Object> opened = realAnnService.openThread(12L, "thr_crop1");
        java.util.List<java.util.Map<String, Object>> msgs =
                (java.util.List<java.util.Map<String, Object>>) opened.get("messages");
        java.util.Map<String, Object> openedCrops =
                (java.util.Map<String, Object>) msgs.get(0).get("region_crops");
        java.util.Map<String, Object> openedFocus =
                (java.util.Map<String, Object>) openedCrops.get("focus");
        assertEquals(
                "/api/v1/papers/paper-crop/crop?path=images/user_uploads/thr_crop1/region_focus_abc.png",
                openedFocus.get("url")
        );
    }

    @Test
    @SuppressWarnings("unchecked")
    void multiRegionsValidationAndItemsUrlRewritingWorkAsExpected() throws Exception {
        PaperDoc readyDoc = new PaperDoc();
        readyDoc.setPaperId("paper-mr");
        readyDoc.setParseStatus("READY");
        when(paperService.assertUserHasPaperDoc(12L, "paper-mr")).thenReturn(readyDoc);

        AskRequest.UserImageDto validImg = new AskRequest.UserImageDto();
        validImg.setDataUrl("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=");
        validImg.setName("crop.png");

        AskRequest.RegionAttachmentDto r1 = new AskRequest.RegionAttachmentDto();
        r1.setPdfPage(1);
        r1.setBbox(Arrays.asList(10.0, 20.0, 200.0, 300.0));
        r1.setCropFocus(validImg);

        AskRequest.RegionAttachmentDto r2 = new AskRequest.RegionAttachmentDto();
        r2.setPdfPage(2);
        r2.setBbox(Arrays.asList(50.0, 60.0, 400.0, 500.0));
        r2.setSelectedText("Table 1");

        // 1) 纯 regions 无文本提问 -> 放行
        AskRequest regionsOnlyReq = new AskRequest();
        regionsOnlyReq.setRegions(Arrays.asList(r1, r2));
        chatProxyService.validateAskPermissions(12L, "paper-mr", regionsOnlyReq);

        // 2) 超过 4 个选区 -> 400 中文提示
        AskRequest tooManyRegions = new AskRequest();
        tooManyRegions.setQuestion("对比");
        tooManyRegions.setRegions(Arrays.asList(r2, r2, r2, r2, r2));
        BizException regionsEx = assertThrows(BizException.class,
                () -> chatProxyService.validateAskPermissions(12L, "paper-mr", tooManyRegions));
        assertEquals(400, regionsEx.getCode());
        assertTrue(regionsEx.getMessage().contains("4"));

        // 3) 4 个选区但 4 张 crop_focus -> 400 中文提示
        AskRequest tooManyCrops = new AskRequest();
        tooManyCrops.setQuestion("对比");
        tooManyCrops.setRegions(Arrays.asList(r1, r1, r1, r1));
        BizException cropsEx = assertThrows(BizException.class,
                () -> chatProxyService.validateAskPermissions(12L, "paper-mr", tooManyCrops));
        assertEquals(400, cropsEx.getCode());
        assertTrue(cropsEx.getMessage().contains("3"));

        // 4) SSE done 事件同步改写 region_crops.items[].url 并准确计入 sentImageCount
        String doneJson = "{"
                + "\"type\":\"done\","
                + "\"result\":{"
                + "  \"paper_id\":\"paper-mr\","
                + "  \"thread_id\":\"thr_mr1\","
                + "  \"run_id\":\"run_mr1\","
                + "  \"route\":\"paper_qa\","
                + "  \"stop_reason\":\"completed\","
                + "  \"answer\":\"多选区对比完成\","
                + "  \"sent_images\":[{\"object_id\":\"tbl_1\",\"url\":\"/api/papers/paper-mr/crop?path=images/t1.png\"}],"
                + "  \"region_crops\":{\"items\":["
                + "    {\"region_index\":1,\"path\":\"images/user_uploads/thr_mr1/r1.png\",\"name\":\"r1.png\",\"url\":\"/api/papers/paper-mr/crop?path=images/user_uploads/thr_mr1/r1.png\"},"
                + "    {\"region_index\":2,\"path\":\"images/user_uploads/thr_mr1/r2.png\",\"name\":\"r2.png\",\"url\":\"/api/papers/paper-mr/crop?path=images/user_uploads/thr_mr1/r2.png\"}"
                + "  ]},"
                + "  \"usage\":{\"duration_ms\":300,\"llm_calls\":2,\"prompt_tokens\":200,\"completion_tokens\":60,\"total_tokens\":260,\"cached_tokens\":0}"
                + "}"
                + "}";
        when(userAnnotationAclMapper.selectOne(any())).thenReturn(null);
        when(aiUsageLedgerMapper.selectOne(any())).thenReturn(null);
        String rewritten = chatProxyService.processSsePayload(12L, "paper-mr", regionsOnlyReq, doneJson);
        JsonNode root = objectMapper.readTree(rewritten);
        JsonNode items = root.path("result").path("region_crops").path("items");
        assertEquals(2, items.size());
        assertEquals("/api/v1/papers/paper-mr/crop?path=images/user_uploads/thr_mr1/r1.png", items.get(0).path("url").asText());
        assertEquals("/api/v1/papers/paper-mr/crop?path=images/user_uploads/thr_mr1/r2.png", items.get(1).path("url").asText());

        ArgumentCaptor<AiUsageLedger> ledgerCaptor = ArgumentCaptor.forClass(AiUsageLedger.class);
        verify(aiUsageLedgerMapper).insert(ledgerCaptor.capture());
        assertEquals(3, ledgerCaptor.getValue().getSentImageCount());

        // 5) openThread 同步改写历史 messages[].region_crops.items[].url
        UserAnnotationAcl acl = new UserAnnotationAcl();
        acl.setUserId(12L);
        acl.setPaperId("paper-mr");
        acl.setThreadId("thr_mr1");
        when(userAnnotationAclMapper.selectOne(any())).thenReturn(acl);
        when(paperService.assertUserHasPaper(12L, "paper-mr")).thenReturn(null);

        java.util.Map<String, Object> item1 = new java.util.HashMap<>();
        item1.put("region_index", 1);
        item1.put("path", "images/user_uploads/thr_mr1/r1.png");
        item1.put("url", "/api/papers/paper-mr/crop?path=images/user_uploads/thr_mr1/r1.png");
        java.util.Map<String, Object> cropMap = new java.util.HashMap<>();
        cropMap.put("items", Collections.singletonList(item1));
        java.util.Map<String, Object> msg = new java.util.HashMap<>();
        msg.put("role", "user");
        msg.put("content", "对比");
        msg.put("region_crops", cropMap);
        java.util.Map<String, Object> pythonResp = new java.util.HashMap<>();
        pythonResp.put("messages", Collections.singletonList(msg));
        when(pythonAiClient.openThread("thr_mr1")).thenReturn(pythonResp);

        AnnotationService realAnnService = new AnnotationService(
                userAnnotationAclMapper, paperService, pythonAiClient);
        java.util.Map<String, Object> opened = realAnnService.openThread(12L, "thr_mr1");
        java.util.List<java.util.Map<String, Object>> msgs =
                (java.util.List<java.util.Map<String, Object>>) opened.get("messages");
        java.util.Map<String, Object> openedCrops =
                (java.util.Map<String, Object>) msgs.get(0).get("region_crops");
        java.util.List<java.util.Map<String, Object>> openedItems =
                (java.util.List<java.util.Map<String, Object>>) openedCrops.get("items");
        assertEquals(
                "/api/v1/papers/paper-mr/crop?path=images/user_uploads/thr_mr1/r1.png",
                openedItems.get(0).get("url")
        );
    }
}

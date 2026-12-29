// TODO: 后续如需全站复用统计、跨实例进度展示与翻译账单归属，新增 MySQL 表 paper_translation_state，并在 SSE page_done 时同步进度、reuse_count 与 ai_usage_ledger(route='paper_translate')。
package com.workbench.service;

import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.workbench.client.PythonAiClient;
import com.workbench.common.BizException;
import com.workbench.common.CropUrlRewriter;
import com.workbench.config.AiProperties;
import com.workbench.dto.DecryptedLlmConfig;
import com.workbench.dto.QuickTranslateRequest;
import com.workbench.dto.TranslateLangRequest;
import com.workbench.dto.TranslatePagesRequest;
import com.workbench.entity.AiUsageLedger;
import com.workbench.entity.GroupMember;
import com.workbench.entity.GroupPaper;
import com.workbench.entity.PaperDoc;
import com.workbench.mapper.AiUsageLedgerMapper;
import com.workbench.mapper.GroupMemberMapper;
import com.workbench.mapper.GroupPaperMapper;
import com.workbench.mapper.PaperDocMapper;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.codec.ServerSentEvent;
import org.springframework.http.server.ServerHttpResponse;
import org.springframework.stereotype.Service;
import org.springframework.util.StringUtils;
import org.springframework.web.reactive.function.client.WebClientRequestException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import reactor.core.Disposable;
import reactor.core.publisher.Flux;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.stream.Collectors;

/**
 * 论文全文翻译权限校验、BYOK 凭据透传与 SSE 流式代理服务（MVP 阶段翻译状态由 Python SQLite 托管）。
 */
@Slf4j
@Service
public class TranslationProxyService {

    private static final String DEFAULT_LANG = "zh-CN";
    private static final MediaType UTF8_TEXT_PLAIN = new MediaType("text", "plain", StandardCharsets.UTF_8);

    private final PaperService paperService;
    private final UserAiConfigService userAiConfigService;
    private final PythonAiClient pythonAiClient;
    private final GroupMemberMapper groupMemberMapper;
    private final GroupPaperMapper groupPaperMapper;
    private final PaperDocMapper paperDocMapper;
    private final AiUsageLedgerMapper aiUsageLedgerMapper;
    private final ObjectMapper objectMapper;
    private final AiProperties aiProperties;

    @Autowired
    public TranslationProxyService(PaperService paperService,
                                   UserAiConfigService userAiConfigService,
                                   PythonAiClient pythonAiClient,
                                   GroupMemberMapper groupMemberMapper,
                                   GroupPaperMapper groupPaperMapper,
                                   PaperDocMapper paperDocMapper,
                                   AiUsageLedgerMapper aiUsageLedgerMapper,
                                   ObjectMapper objectMapper,
                                   AiProperties aiProperties) {
        this.paperService = paperService;
        this.userAiConfigService = userAiConfigService;
        this.pythonAiClient = pythonAiClient;
        this.groupMemberMapper = groupMemberMapper;
        this.groupPaperMapper = groupPaperMapper;
        this.paperDocMapper = paperDocMapper;
        this.aiUsageLedgerMapper = aiUsageLedgerMapper;
        this.objectMapper = objectMapper;
        this.aiProperties = aiProperties != null ? aiProperties : new AiProperties();
    }

    TranslationProxyService(PaperService paperService,
                            UserAiConfigService userAiConfigService,
                            PythonAiClient pythonAiClient,
                            GroupMemberMapper groupMemberMapper,
                            GroupPaperMapper groupPaperMapper,
                            PaperDocMapper paperDocMapper,
                            ObjectMapper objectMapper,
                            AiProperties aiProperties) {
        this(paperService, userAiConfigService, pythonAiClient,
                groupMemberMapper, groupPaperMapper, paperDocMapper, null, objectMapper, aiProperties);
    }

    TranslationProxyService(PaperService paperService,
                            UserAiConfigService userAiConfigService,
                            PythonAiClient pythonAiClient,
                            ObjectMapper objectMapper,
                            AiProperties aiProperties) {
        this(paperService, userAiConfigService, pythonAiClient,
                null, null, null, null, objectMapper, aiProperties);
    }

    public Map<String, Object> getTranslation(Long userId, String paperId, String lang) {
        assertReadyPaperDoc(userId, paperId);
        Map<String, Object> resp = pythonAiClient.getPaperTranslation(paperId, normalizeLang(lang));
        CropUrlRewriter.rewriteTranslationInMap(resp);
        return resp;
    }

    public SseEmitter streamPagesTranslation(Long userId, String paperId, TranslatePagesRequest request) {
        if (request == null || request.getPages() == null || request.getPages().isEmpty()) {
            throw BizException.badRequest("pages 不能为空");
        }
        DecryptedLlmConfig llmConfig = userAiConfigService.requireDecryptedLlmConfig(userId);
        assertReadyPaperDoc(userId, paperId);

        TranslatePagesRequest normalized = new TranslatePagesRequest();
        normalized.setPages(request.getPages());
        normalized.setLang(normalizeLang(request.getLang()));
        return forwardTranslationSse(
                userId,
                paperId,
                normalized.getLang(),
                pythonAiClient.streamTranslatePages(paperId, normalized, llmConfig));
    }

    public SseEmitter streamFullTranslation(Long userId, String paperId, TranslateLangRequest request) {
        DecryptedLlmConfig llmConfig = userAiConfigService.requireDecryptedLlmConfig(userId);
        assertReadyPaperDoc(userId, paperId);
        TranslateLangRequest normalized = normalizeLangRequest(request);
        return forwardTranslationSse(
                userId,
                paperId,
                normalized.getLang(),
                pythonAiClient.streamTranslateFull(paperId, normalized, llmConfig));
    }

    public Map<String, Object> cancelTranslation(Long userId, String paperId, TranslateLangRequest request) {
        assertReadyPaperDoc(userId, paperId);
        return pythonAiClient.cancelPaperTranslation(paperId, normalizeLangRequest(request));
    }

    public Map<String, Object> retryBlock(Long userId,
                                          String paperId,
                                          String blockId,
                                          TranslateLangRequest request) {
        if (!StringUtils.hasText(blockId)) {
            throw BizException.badRequest("blockId 不能为空");
        }
        DecryptedLlmConfig llmConfig = userAiConfigService.requireDecryptedLlmConfig(userId);
        assertReadyPaperDoc(userId, paperId);

        Map<String, Object> resp = pythonAiClient.retryTranslationBlock(
                paperId, blockId.trim(), normalizeLangRequest(request), llmConfig);
        CropUrlRewriter.rewriteTranslationInMap(resp);
        recordRetryBlockUsage(userId, paperId, blockId.trim(), resp);
        return resp;
    }

    /**
     * 无状态轻量划词快译代理：仅校验论文访问权限（兼容未解析的 LOCAL_ONLY 论文），
     * 透传用户 BYOK 配置至 Python 无锁 `/api/translate/quick`，并将用量记入 `ai_usage_ledger`。
     */
    public Map<String, Object> quickTranslate(Long userId,
                                              String paperId,
                                              QuickTranslateRequest request) {
        if (request == null || !StringUtils.hasText(request.getText())) {
            throw BizException.badRequest("待翻译文本不能为空");
        }
        resolveAccessiblePaperDoc(userId, paperId);
        DecryptedLlmConfig llmConfig = userAiConfigService.requireDecryptedLlmConfig(userId);

        QuickTranslateRequest normalized = new QuickTranslateRequest();
        normalized.setText(request.getText().trim());
        normalized.setTargetLang(normalizeLang(request.getTargetLang()));
        if (StringUtils.hasText(request.getContextHint())) {
            String hint = request.getContextHint().trim();
            normalized.setContextHint(hint.length() > 300 ? hint.substring(0, 300) : hint);
        }

        Map<String, Object> resp = pythonAiClient.quickTranslate(normalized, llmConfig);
        recordQuickTranslateUsage(userId, paperId, resp);
        return resp;
    }

    /**
     * 校验用户是否拥有论文访问权限（个人书架 user_paper_rel 或所在科研小组共享库 group_paper），并要求 parse_status=READY。
     */
    public PaperDoc assertReadyPaperDoc(Long userId, String paperId) {
        PaperDoc doc = resolveAccessiblePaperDoc(userId, paperId);
        String status = doc.getParseStatus();
        if ("LOCAL_ONLY".equalsIgnoreCase(status)) {
            throw BizException.conflict("该论文尚未开启 AI 解析，请先点击「开启 AI 解析」");
        }
        if ("FAILED".equalsIgnoreCase(status)) {
            throw BizException.conflict("论文 AI 解析失败，请先重新开启 AI 解析后再使用全文翻译");
        }
        if (!"READY".equalsIgnoreCase(status)) {
            throw BizException.conflict("论文正在后台解析与构建 AI 索引中，请待解析完成后再使用全文翻译");
        }
        return doc;
    }

    private PaperDoc resolveAccessiblePaperDoc(Long userId, String paperId) {
        try {
            return paperService.assertUserHasPaperDoc(userId, paperId);
        } catch (BizException ex) {
            if (ex.getCode() != 403 || !hasGroupSharedAccess(userId, paperId)) {
                throw ex;
            }
            PaperDoc doc = paperDocMapper.selectOne(
                    Wrappers.<PaperDoc>lambdaQuery().eq(PaperDoc::getPaperId, paperId)
            );
            if (doc == null) {
                throw BizException.notFound("论文不存在: " + paperId);
            }
            return doc;
        }
    }

    private boolean hasGroupSharedAccess(Long userId, String paperId) {
        if (groupMemberMapper == null || groupPaperMapper == null || paperDocMapper == null) {
            return false;
        }
        List<GroupMember> memberships = groupMemberMapper.selectList(
                Wrappers.<GroupMember>lambdaQuery().eq(GroupMember::getUserId, userId)
        );
        if (memberships == null || memberships.isEmpty()) {
            return false;
        }
        List<Long> groupIds = memberships.stream()
                .map(GroupMember::getGroupId)
                .distinct()
                .collect(Collectors.toList());
        Long sharedCount = groupPaperMapper.selectCount(
                Wrappers.<GroupPaper>lambdaQuery()
                        .eq(GroupPaper::getPaperId, paperId)
                        .in(GroupPaper::getGroupId, groupIds)
        );
        return sharedCount != null && sharedCount > 0L;
    }

    /**
     * 处理并透传单条翻译 SSE JSON 载荷：按 CropUrlRewriter 统一改写 block.img_url。
     */
    public String processSsePayload(String rawJson) {
        if (!StringUtils.hasText(rawJson)) {
            return rawJson;
        }
        try {
            JsonNode root = objectMapper.readTree(rawJson);
            if (root != null && root.isObject() && (root.has("block") || root.has("pages"))) {
                CropUrlRewriter.rewriteTranslationBlockInJsonNode(root);
                return objectMapper.writeValueAsString(root);
            }
            return rawJson;
        } catch (Exception ex) {
            log.warn("Failed to rewrite translation SSE payload, forwarding raw data: {}", ex.getMessage());
            return rawJson;
        }
    }

    private SseEmitter forwardTranslationSse(Long userId,
                                             String paperId,
                                             String lang,
                                             Flux<ServerSentEvent<String>> upstreamFlux) {
        SseEmitter emitter = new SseEmitter(aiProperties.getSseTimeoutMs()) {
            @Override
            protected void extendResponse(ServerHttpResponse outputMessage) {
                super.extendResponse(outputMessage);
                outputMessage.getHeaders().setContentType(
                        new MediaType("text", "event-stream", StandardCharsets.UTF_8));
                outputMessage.getHeaders().setCacheControl(CacheControl.noCache().noTransform());
                outputMessage.getHeaders().set("X-Accel-Buffering", "no");
            }
        };

        AtomicBoolean completed = new AtomicBoolean(false);
        AtomicReference<Disposable> subscriptionRef = new AtomicReference<>();

        Disposable subscription = upstreamFlux.subscribe(
                sse -> onUpstreamSseEvent(userId, paperId, lang, sse, emitter, completed, subscriptionRef),
                err -> onUpstreamError(err, emitter, completed),
                () -> completeEmitter(emitter, completed)
        );
        subscriptionRef.set(subscription);
        if (completed.get()) {
            subscription.dispose();
        }

        emitter.onCompletion(() -> {
            completed.set(true);
            disposeQuietly(subscriptionRef.get());
        });
        emitter.onTimeout(() -> {
            completed.set(true);
            disposeQuietly(subscriptionRef.get());
            emitter.complete();
        });
        emitter.onError(ex -> {
            completed.set(true);
            disposeQuietly(subscriptionRef.get());
        });

        return emitter;
    }

    private void onUpstreamSseEvent(Long userId,
                                    String paperId,
                                    String lang,
                                    ServerSentEvent<String> sse,
                                    SseEmitter emitter,
                                    AtomicBoolean completed,
                                    AtomicReference<Disposable> subscriptionRef) {
        if (completed.get()) {
            return;
        }
        String rawData = sse.data();
        if (!StringUtils.hasText(rawData)) {
            return;
        }
        String processed = processSsePayload(rawData);
        String eventType = resolveEventType(processed, sse.event());
        if ("page_done".equals(eventType)) {
            recordPageDoneUsage(userId, paperId, lang, processed);
        }
        try {
            SseEmitter.SseEventBuilder builder = SseEmitter.event()
                    .data(" " + processed, UTF8_TEXT_PLAIN);
            if (StringUtils.hasText(eventType)) {
                builder.name(eventType);
            }
            emitter.send(builder);
        } catch (IOException | IllegalStateException ex) {
            log.debug("Client disconnected during translation SSE stream: {}", ex.getMessage());
            completed.set(true);
            disposeQuietly(subscriptionRef.get());
            emitter.complete();
        }
    }

    private void recordPageDoneUsage(Long userId, String paperId, String lang, String processedJson) {
        if (aiUsageLedgerMapper == null || userId == null || !StringUtils.hasText(processedJson)) {
            return;
        }
        try {
            JsonNode root = objectMapper.readTree(processedJson);
            JsonNode usage = root.path("usage");
            int totalTokens = usage.path("total_tokens").asInt(0);
            int promptTokens = usage.path("prompt_tokens").asInt(0);
            int completionTokens = usage.path("completion_tokens").asInt(0);
            if (totalTokens <= 0 && promptTokens <= 0 && completionTokens <= 0) {
                return;
            }
            int pdfPage = root.path("pdf_page").asInt(0);
            String runId = buildShortRunId("tr", paperId + ":p" + pdfPage);
            AiUsageLedger ledger = new AiUsageLedger();
            ledger.setUserId(userId);
            ledger.setPaperId(paperId);
            ledger.setThreadId(lang != null ? lang : DEFAULT_LANG);
            ledger.setRunId(runId);
            ledger.setRoute("paper_translate");
            ledger.setStopReason("page_done");
            ledger.setDurationMs(0);
            ledger.setLlmCalls(1);
            ledger.setPromptTokens(promptTokens);
            ledger.setCompletionTokens(completionTokens);
            ledger.setTotalTokens(totalTokens > 0 ? totalTokens : promptTokens + completionTokens);
            ledger.setCachedTokens(usage.path("cached_tokens").asInt(0));
            ledger.setSentImageCount(0);
            ledger.setStatus("completed");
            ledger.setCreatedAt(LocalDateTime.now());
            aiUsageLedgerMapper.insert(ledger);
        } catch (Exception ex) {
            log.warn("Failed to persist translation page_done usage: {}", ex.getMessage());
        }
    }

    @SuppressWarnings("unchecked")
    private void recordRetryBlockUsage(Long userId, String paperId, String blockId, Map<String, Object> resp) {
        if (aiUsageLedgerMapper == null || userId == null || resp == null) {
            return;
        }
        Object usageObj = resp.get("usage");
        if (!(usageObj instanceof Map)) {
            return;
        }
        try {
            Map<String, Object> usage = (Map<String, Object>) usageObj;
            int promptTokens = toSafeInt(usage.get("prompt_tokens"));
            int completionTokens = toSafeInt(usage.get("completion_tokens"));
            int totalTokens = toSafeInt(usage.get("total_tokens"));
            if (totalTokens <= 0 && promptTokens <= 0 && completionTokens <= 0) {
                return;
            }
            AiUsageLedger ledger = new AiUsageLedger();
            ledger.setUserId(userId);
            ledger.setPaperId(paperId);
            ledger.setThreadId(blockId != null && blockId.length() > 64 ? blockId.substring(0, 64) : (blockId != null ? blockId : ""));
            ledger.setRunId(buildShortRunId("trb", paperId));
            ledger.setRoute("paper_translate");
            ledger.setStopReason("retry_block");
            ledger.setDurationMs(0);
            ledger.setLlmCalls(1);
            ledger.setPromptTokens(promptTokens);
            ledger.setCompletionTokens(completionTokens);
            ledger.setTotalTokens(totalTokens > 0 ? totalTokens : promptTokens + completionTokens);
            ledger.setCachedTokens(toSafeInt(usage.get("cached_tokens")));
            ledger.setSentImageCount(0);
            ledger.setStatus("completed");
            ledger.setCreatedAt(LocalDateTime.now());
            aiUsageLedgerMapper.insert(ledger);
        } catch (Exception ex) {
            log.warn("Failed to persist translation retry_block usage: {}", ex.getMessage());
        }
    }

    @SuppressWarnings("unchecked")
    private void recordQuickTranslateUsage(Long userId, String paperId, Map<String, Object> resp) {
        if (aiUsageLedgerMapper == null || userId == null || resp == null) {
            return;
        }
        Object usageObj = resp.get("usage");
        if (!(usageObj instanceof Map)) {
            return;
        }
        try {
            Map<String, Object> usage = (Map<String, Object>) usageObj;
            int promptTokens = toSafeInt(usage.get("prompt_tokens"));
            int completionTokens = toSafeInt(usage.get("completion_tokens"));
            int totalTokens = toSafeInt(usage.get("total_tokens"));
            if (totalTokens <= 0 && promptTokens <= 0 && completionTokens <= 0) {
                return;
            }
            AiUsageLedger ledger = new AiUsageLedger();
            ledger.setUserId(userId);
            ledger.setPaperId(paperId);
            ledger.setThreadId("quick_translate");
            ledger.setRunId(buildShortRunId("qtr", paperId));
            ledger.setRoute("quick_translate");
            ledger.setStopReason("completed");
            ledger.setDurationMs(toSafeInt(usage.get("duration_ms")));
            ledger.setLlmCalls(Math.max(1, toSafeInt(usage.get("llm_calls"))));
            ledger.setPromptTokens(promptTokens);
            ledger.setCompletionTokens(completionTokens);
            ledger.setTotalTokens(totalTokens > 0 ? totalTokens : promptTokens + completionTokens);
            ledger.setCachedTokens(toSafeInt(usage.get("cached_tokens")));
            ledger.setSentImageCount(0);
            ledger.setStatus("completed");
            ledger.setCreatedAt(LocalDateTime.now());
            aiUsageLedgerMapper.insert(ledger);
        } catch (Exception ex) {
            log.warn("Failed to persist quick_translate usage: {}", ex.getMessage());
        }
    }

    private String buildShortRunId(String prefix, String seed) {
        String uuidPart = UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        String raw = prefix + ":" + (seed != null ? seed : "") + ":" + uuidPart;
        return raw.length() > 64 ? raw.substring(0, 64) : raw;
    }

    private int toSafeInt(Object val) {
        if (val instanceof Number) {
            return ((Number) val).intValue();
        }
        if (val == null) {
            return 0;
        }
        try {
            return Integer.parseInt(val.toString().trim());
        } catch (NumberFormatException ignored) {
            return 0;
        }
    }

    private String resolveEventType(String json, String upstreamEventName) {
        if (StringUtils.hasText(upstreamEventName)) {
            return upstreamEventName;
        }
        try {
            JsonNode node = objectMapper.readTree(json);
            String type = node.path("type").asText("");
            return StringUtils.hasText(type) ? type : null;
        } catch (Exception ignored) {
            return null;
        }
    }

    private void onUpstreamError(Throwable err, SseEmitter emitter, AtomicBoolean completed) {
        if (completed.compareAndSet(false, true)) {
            log.error("Upstream translation SSE stream failed", err);
            try {
                String detail;
                if (err instanceof WebClientRequestException) {
                    detail = "AI 分析服务暂未就绪，请稍后重试";
                } else {
                    detail = StringUtils.hasText(err.getMessage()) ? err.getMessage() : "下游 AI 翻译流式调用失败";
                }
                Map<String, String> errPayload = new HashMap<>();
                errPayload.put("type", "error");
                errPayload.put("detail", detail);
                String json = objectMapper.writeValueAsString(errPayload);
                emitter.send(SseEmitter.event()
                        .name("error")
                        .data(" " + json, UTF8_TEXT_PLAIN));
            } catch (Exception ignored) {
                // 客户端已断开时忽略发送错误
            } finally {
                emitter.complete();
            }
        }
    }

    private void completeEmitter(SseEmitter emitter, AtomicBoolean completed) {
        if (completed.compareAndSet(false, true)) {
            emitter.complete();
        }
    }

    private void disposeQuietly(Disposable disposable) {
        if (disposable != null && !disposable.isDisposed()) {
            disposable.dispose();
        }
    }

    private TranslateLangRequest normalizeLangRequest(TranslateLangRequest request) {
        TranslateLangRequest normalized = new TranslateLangRequest();
        normalized.setLang(normalizeLang(request != null ? request.getLang() : null));
        if (request != null && Boolean.TRUE.equals(request.getForce())) {
            normalized.setForce(Boolean.TRUE);
        }
        return normalized;
    }

    private String normalizeLang(String rawLang) {
        return StringUtils.hasText(rawLang) ? rawLang.trim() : DEFAULT_LANG;
    }
}

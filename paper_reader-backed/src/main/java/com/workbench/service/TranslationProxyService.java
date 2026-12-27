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
import com.workbench.dto.TranslateLangRequest;
import com.workbench.dto.TranslatePagesRequest;
import com.workbench.entity.GroupMember;
import com.workbench.entity.GroupPaper;
import com.workbench.entity.PaperDoc;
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
import java.util.HashMap;
import java.util.List;
import java.util.Map;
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
    private final ObjectMapper objectMapper;
    private final AiProperties aiProperties;

    @Autowired
    public TranslationProxyService(PaperService paperService,
                                   UserAiConfigService userAiConfigService,
                                   PythonAiClient pythonAiClient,
                                   GroupMemberMapper groupMemberMapper,
                                   GroupPaperMapper groupPaperMapper,
                                   PaperDocMapper paperDocMapper,
                                   ObjectMapper objectMapper,
                                   AiProperties aiProperties) {
        this.paperService = paperService;
        this.userAiConfigService = userAiConfigService;
        this.pythonAiClient = pythonAiClient;
        this.groupMemberMapper = groupMemberMapper;
        this.groupPaperMapper = groupPaperMapper;
        this.paperDocMapper = paperDocMapper;
        this.objectMapper = objectMapper;
        this.aiProperties = aiProperties != null ? aiProperties : new AiProperties();
    }

    TranslationProxyService(PaperService paperService,
                            UserAiConfigService userAiConfigService,
                            PythonAiClient pythonAiClient,
                            ObjectMapper objectMapper,
                            AiProperties aiProperties) {
        this(paperService, userAiConfigService, pythonAiClient,
                null, null, null, objectMapper, aiProperties);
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
        return forwardTranslationSse(pythonAiClient.streamTranslatePages(paperId, normalized, llmConfig));
    }

    public SseEmitter streamFullTranslation(Long userId, String paperId, TranslateLangRequest request) {
        DecryptedLlmConfig llmConfig = userAiConfigService.requireDecryptedLlmConfig(userId);
        assertReadyPaperDoc(userId, paperId);
        return forwardTranslationSse(
                pythonAiClient.streamTranslateFull(paperId, normalizeLangRequest(request), llmConfig));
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

    private SseEmitter forwardTranslationSse(Flux<ServerSentEvent<String>> upstreamFlux) {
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
                sse -> onUpstreamSseEvent(sse, emitter, completed, subscriptionRef),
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

    private void onUpstreamSseEvent(ServerSentEvent<String> sse,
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

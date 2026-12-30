package com.workbench.service;

import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.workbench.client.PythonAiClient;
import com.workbench.common.BizException;
import com.workbench.common.CropUrlRewriter;
import com.workbench.config.AiProperties;
import com.workbench.dto.AskRequest;
import com.workbench.dto.DecryptedLlmConfig;
import com.workbench.dto.InterruptRequest;
import com.workbench.entity.AiUsageLedger;
import com.workbench.entity.PaperDoc;
import com.workbench.entity.UserAnnotationAcl;
import com.workbench.mapper.AiUsageLedgerMapper;
import com.workbench.mapper.UserAnnotationAclMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.MediaType;
import org.springframework.http.codec.ServerSentEvent;
import org.springframework.http.server.ServerHttpResponse;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import reactor.core.Disposable;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * SSE 流式问答代理与用量记账服务。
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class ChatProxyService {

    private static final MediaType UTF8_TEXT_PLAIN = new MediaType("text", "plain", StandardCharsets.UTF_8);
    private static final int MAX_USER_IMAGES = 3;
    private static final int MAX_ASK_REGIONS = 4;
    private static final int MAX_REGION_FOCUS_CROPS = 3;
    private static final int MAX_USER_IMAGE_DATA_URL_LEN = 2_900_000;
    private static final String[] ALLOWED_DATA_URL_PREFIXES = {
            "data:image/png;base64,",
            "data:image/jpeg;base64,",
            "data:image/webp;base64,"
    };

    private final PaperService paperService;
    private final AnnotationService annotationService;
    private final UserAiConfigService userAiConfigService;
    private final PythonAiClient pythonAiClient;
    private final UserAnnotationAclMapper userAnnotationAclMapper;
    private final AiUsageLedgerMapper aiUsageLedgerMapper;
    private final ObjectMapper objectMapper;
    private final AiProperties aiProperties;

    public SseEmitter askStream(Long userId, String paperId, AskRequest request) {
        DecryptedLlmConfig llmConfig = userAiConfigService.requireDecryptedLlmConfig(userId);
        validateAskPermissions(userId, paperId, request);

        SseEmitter emitter = new SseEmitter(aiProperties.getSseTimeoutMs()) {
            @Override
            protected void extendResponse(ServerHttpResponse outputMessage) {
                super.extendResponse(outputMessage);
                outputMessage.getHeaders().setContentType(
                        new MediaType("text", "event-stream", StandardCharsets.UTF_8));
            }
        };
        AtomicBoolean completed = new AtomicBoolean(false);

        Disposable subscription = pythonAiClient.streamAsk(paperId, request, llmConfig)
                .subscribe(
                        sse -> onUpstreamSseEvent(userId, paperId, request, sse, emitter, completed),
                        err -> onUpstreamError(err, emitter, completed),
                        () -> completeEmitter(emitter, completed)
                );

        emitter.onCompletion(() -> {
            completed.set(true);
            subscription.dispose();
        });
        emitter.onTimeout(() -> {
            completed.set(true);
            subscription.dispose();
            emitter.complete();
        });
        emitter.onError(ex -> {
            completed.set(true);
            subscription.dispose();
        });

        return emitter;
    }

    public void validateAskPermissions(Long userId, String paperId, AskRequest request) {
        PaperDoc doc = paperService.assertUserHasPaperDoc(userId, paperId);
        if ("LOCAL_ONLY".equalsIgnoreCase(doc.getParseStatus())) {
            throw BizException.conflict("该论文尚未开启 AI 解析，请先点击「开启 AI 解析」");
        }
        if (!"READY".equalsIgnoreCase(doc.getParseStatus())) {
            throw BizException.conflict("论文正在后台解析与构建 AI 索引中，请待右侧进度完成后再提问");
        }

        validateAskInput(request);

        if (StringUtils.hasText(request.getThreadId())) {
            UserAnnotationAcl acl = annotationService.requireOwnedThread(userId, request.getThreadId().trim());
            if (!paperId.equals(acl.getPaperId())) {
                throw BizException.badRequest("会话与当前论文不匹配");
            }
        } else if (StringUtils.hasText(request.getAnnotationId())) {
            UserAnnotationAcl acl = annotationService.requireOwnedAnnotation(userId, request.getAnnotationId().trim());
            if (!paperId.equals(acl.getPaperId())) {
                throw BizException.badRequest("标签与当前论文不匹配");
            }
        }
    }

    private void validateAskInput(AskRequest request) {
        if (request == null) {
            throw BizException.badRequest("请输入问题、粘贴图片或选择论文选区");
        }
        boolean hasQuestion = StringUtils.hasText(request.getQuestion());
        List<AskRequest.UserImageDto> images = request.getImages();
        boolean hasImages = images != null && !images.isEmpty();
        AskRequest.RegionCropsDto regionCrops = request.getRegionCrops();
        boolean hasRegionCrops = regionCrops != null
                && (regionCrops.getFocus() != null || regionCrops.getContext() != null);
        List<AskRequest.RegionAttachmentDto> regions = request.getRegions();
        boolean hasRegions = regions != null && !regions.isEmpty();
        if (!hasQuestion && !hasImages && !hasRegionCrops && !hasRegions) {
            throw BizException.badRequest("请输入问题、粘贴图片或选择论文选区");
        }
        if (hasImages) {
            if (images.size() > MAX_USER_IMAGES) {
                throw BizException.badRequest("单次最多上传 3 张图片");
            }
            for (int i = 0; i < images.size(); i++) {
                validateSingleUserImage(images.get(i), "第 " + (i + 1) + " 张图片");
            }
        }
        if (regionCrops != null) {
            if (regionCrops.getFocus() != null) {
                validateSingleUserImage(regionCrops.getFocus(), "选区局部裁图（focus）");
            }
            if (regionCrops.getContext() != null) {
                validateSingleUserImage(regionCrops.getContext(), "选区整图上下文（context）");
            }
        }
        if (hasRegions) {
            if (regions.size() > MAX_ASK_REGIONS) {
                throw BizException.badRequest("单次提问最多同时附加 4 个选区");
            }
            int focusCropCount = 0;
            for (int i = 0; i < regions.size(); i++) {
                AskRequest.RegionAttachmentDto item = regions.get(i);
                if (item == null) {
                    throw BizException.badRequest("第 " + (i + 1) + " 个选区数据为空");
                }
                if (item.getPdfPage() == null || item.getPdfPage() < 1) {
                    throw BizException.badRequest("第 " + (i + 1) + " 个选区页码必须从 1 开始");
                }
                if (item.getBbox() == null || item.getBbox().size() != 4) {
                    throw BizException.badRequest("第 " + (i + 1) + " 个选区坐标必须包含 4 个数值");
                }
                if (item.getCropFocus() != null) {
                    focusCropCount++;
                    if (focusCropCount > MAX_REGION_FOCUS_CROPS) {
                        throw BizException.badRequest("单次提问最多附加 3 张选区局部裁图");
                    }
                    validateSingleUserImage(item.getCropFocus(), "第 " + (i + 1) + " 个选区局部裁图");
                }
            }
        }
    }

    private void validateSingleUserImage(AskRequest.UserImageDto img, String label) {
        String dataUrl = img != null ? img.getDataUrl() : null;
        if (!StringUtils.hasText(dataUrl)) {
            throw BizException.badRequest(label + "数据为空");
        }
        if (dataUrl.length() > MAX_USER_IMAGE_DATA_URL_LEN) {
            throw BizException.badRequest(label + "体积超出限制（单张最大 2MB）");
        }
        String trimmed = dataUrl.trim().toLowerCase();
        boolean allowed = false;
        for (String prefix : ALLOWED_DATA_URL_PREFIXES) {
            if (trimmed.startsWith(prefix)) {
                allowed = true;
                break;
            }
        }
        if (!allowed) {
            throw BizException.badRequest(label + "格式不支持，仅允许 PNG、JPEG 或 WebP");
        }
    }

    /**
     * 解析单条上游 SSE 事件 JSON；遇到 done 事件时落盘 ACL 与用量账单并透传给前端。
     */
    public String processSsePayload(Long userId, String paperId, AskRequest request, String rawJson) {
        if (!StringUtils.hasText(rawJson)) {
            return rawJson;
        }
        try {
            JsonNode root = objectMapper.readTree(rawJson);
            String eventType = root.path("type").asText("");
            if ("done".equals(eventType) && root.has("result") && root.get("result").isObject()) {
                JsonNode resultNode = root.get("result");
                CropUrlRewriter.rewriteSentImagesInJsonNode(resultNode);
                CropUrlRewriter.rewriteUserImagesInJsonNode(resultNode);
                CropUrlRewriter.rewriteRegionCropsInJsonNode(resultNode);
                persistDoneArtifacts(userId, paperId, request, resultNode);
                return objectMapper.writeValueAsString(root);
            }
            if ("error".equals(eventType) && root.has("usage") && root.get("usage").isObject()) {
                persistFailedUsage(userId, paperId, request, root.get("usage"));
            }
            return rawJson;
        } catch (Exception ex) {
            log.warn("Failed to parse or persist SSE payload, forwarding raw data: {}", ex.getMessage());
            return rawJson;
        }
    }

    private void persistFailedUsage(Long userId, String paperId, AskRequest request, JsonNode usage) {
        int totalTokens = usage.path("total_tokens").asInt(0);
        int llmCalls = usage.path("llm_calls").asInt(0);
        if (totalTokens <= 0 && llmCalls <= 0) {
            return;
        }
        String runId = textOrNull(usage.get("run_id"));
        if (!StringUtils.hasText(runId)) {
            runId = "err:" + java.util.UUID.randomUUID().toString().replace("-", "").substring(0, 16);
        }
        AiUsageLedger existingLedger = aiUsageLedgerMapper.selectOne(
                Wrappers.<AiUsageLedger>lambdaQuery().eq(AiUsageLedger::getRunId, runId)
        );
        if (existingLedger != null) {
            return;
        }
        String threadId = textOrNull(usage.get("thread_id"));
        if (!StringUtils.hasText(threadId) && request != null && StringUtils.hasText(request.getThreadId())) {
            threadId = request.getThreadId().trim();
        }
        AiUsageLedger ledger = new AiUsageLedger();
        ledger.setUserId(userId);
        ledger.setPaperId(paperId);
        ledger.setThreadId(threadId != null ? threadId : "");
        ledger.setRunId(runId);
        ledger.setRoute("paper_qa");
        ledger.setStopReason("error");
        ledger.setDurationMs(usage.path("duration_ms").asInt(0));
        ledger.setLlmCalls(llmCalls);
        ledger.setPromptTokens(usage.path("prompt_tokens").asInt(0));
        ledger.setCompletionTokens(usage.path("completion_tokens").asInt(0));
        ledger.setTotalTokens(totalTokens);
        ledger.setCachedTokens(usage.path("cached_tokens").asInt(0));
        ledger.setSentImageCount(0);
        ledger.setStatus("failed");
        ledger.setCreatedAt(LocalDateTime.now());
        aiUsageLedgerMapper.insert(ledger);
    }

    @Transactional(rollbackFor = Exception.class)
    public void persistDoneArtifacts(Long userId, String paperId, AskRequest request, JsonNode resultNode) {
        String threadId = textOrNull(resultNode.get("thread_id"));
        String annotationId = textOrNull(resultNode.get("annotation_id"));
        String runId = textOrNull(resultNode.get("run_id"));
        LocalDateTime now = LocalDateTime.now();

        if (StringUtils.hasText(threadId)) {
            upsertAnnotationAcl(userId, paperId, request, resultNode, threadId, annotationId, now);
        }

        if (StringUtils.hasText(runId)) {
            AiUsageLedger existingLedger = aiUsageLedgerMapper.selectOne(
                    Wrappers.<AiUsageLedger>lambdaQuery().eq(AiUsageLedger::getRunId, runId)
            );
            if (existingLedger == null) {
                JsonNode usage = resultNode.path("usage");
                int sentImageCount = countAllAttachedImages(resultNode);

                AiUsageLedger ledger = new AiUsageLedger();
                ledger.setUserId(userId);
                ledger.setPaperId(paperId);
                ledger.setThreadId(threadId != null ? threadId : "");
                ledger.setRunId(runId);
                ledger.setRoute(resultNode.path("route").asText(""));
                ledger.setStopReason(resultNode.path("stop_reason").asText(""));
                ledger.setDurationMs(usage.path("duration_ms").asInt(0));
                ledger.setLlmCalls(usage.path("llm_calls").asInt(0));
                ledger.setPromptTokens(usage.path("prompt_tokens").asInt(0));
                ledger.setCompletionTokens(usage.path("completion_tokens").asInt(0));
                ledger.setTotalTokens(usage.path("total_tokens").asInt(0));
                ledger.setCachedTokens(usage.path("cached_tokens").asInt(0));
                ledger.setSentImageCount(sentImageCount);
                ledger.setStatus("completed");
                ledger.setCreatedAt(now);
                aiUsageLedgerMapper.insert(ledger);
            }
        }
    }

    private int countAllAttachedImages(JsonNode resultNode) {
        int count = 0;
        if (resultNode.has("sent_images") && resultNode.get("sent_images").isArray()) {
            count += resultNode.get("sent_images").size();
        }
        if (resultNode.has("user_images") && resultNode.get("user_images").isArray()) {
            count += resultNode.get("user_images").size();
        }
        JsonNode crops = resultNode.get("region_crops");
        if (crops != null && crops.isObject()) {
            JsonNode itemsNode = crops.get("items");
            if (itemsNode != null && itemsNode.isArray() && itemsNode.size() > 0) {
                count += itemsNode.size();
            } else if (crops.hasNonNull("focus") && crops.get("focus").isObject()) {
                count++;
            }
            if (crops.hasNonNull("context") && crops.get("context").isObject()) {
                count++;
            }
        }
        return count;
    }

    public Map<String, Object> interruptRun(Long userId, String runId, InterruptRequest request) {
        AiUsageLedger ledger = aiUsageLedgerMapper.selectOne(
                Wrappers.<AiUsageLedger>lambdaQuery().eq(AiUsageLedger::getRunId, runId)
        );
        if (ledger != null) {
            if (!userId.equals(ledger.getUserId())) {
                throw BizException.forbidden("无权中断其他用户的运行轮次");
            }
            Map<String, Object> resp = pythonAiClient.interruptRun(runId, request);
            ledger.setStatus("interrupted");
            aiUsageLedgerMapper.updateById(ledger);
            return resp;
        }

        // 若该 run 尚未进入账单表（正在运行中），通过当前用户拥有的会话核验归属
        boolean owned = isRunOwnedByUserThreads(userId, runId);
        if (!owned) {
            throw BizException.forbidden("未找到属于当前用户的运行轮次或无权中断: " + runId);
        }
        return pythonAiClient.interruptRun(runId, request);
    }

    private boolean isRunOwnedByUserThreads(Long userId, String runId) {
        List<UserAnnotationAcl> userThreads = userAnnotationAclMapper.selectList(
                Wrappers.<UserAnnotationAcl>lambdaQuery()
                        .eq(UserAnnotationAcl::getUserId, userId)
                        .orderByDesc(UserAnnotationAcl::getUpdatedAt)
        );
        if (userThreads == null || userThreads.isEmpty()) {
            return false;
        }
        for (UserAnnotationAcl acl : userThreads) {
            try {
                Map<String, Object> threadDetail = pythonAiClient.openThread(acl.getThreadId());
                if (threadDetail != null && threadDetail.get("latest_run") instanceof Map) {
                    Object latestRunId = ((Map<?, ?>) threadDetail.get("latest_run")).get("run_id");
                    if (runId.equals(latestRunId)) {
                        return true;
                    }
                }
            } catch (BizException ignored) {
                // 忽略个别已失效会话，继续排查其余自有会话
            }
        }
        return false;
    }

    private void upsertAnnotationAcl(Long userId,
                                     String paperId,
                                     AskRequest request,
                                     JsonNode resultNode,
                                     String threadId,
                                     String annotationId,
                                     LocalDateTime now) {
        UserAnnotationAcl existing = userAnnotationAclMapper.selectOne(
                Wrappers.<UserAnnotationAcl>lambdaQuery().eq(UserAnnotationAcl::getThreadId, threadId)
        );
        if (existing != null) {
            if (!userId.equals(existing.getUserId())) {
                log.warn("Thread {} belongs to user {}, mismatch with current user {}",
                        threadId, existing.getUserId(), userId);
                return;
            }
            if (!StringUtils.hasText(existing.getAnnotationId()) && StringUtils.hasText(annotationId)) {
                existing.setAnnotationId(annotationId);
            }
            existing.setUpdatedAt(now);
            userAnnotationAclMapper.updateById(existing);
            return;
        }

        JsonNode annNode = resultNode.get("annotation");
        Integer pdfPage = extractPdfPage(annNode, request);
        String bboxJson = extractBboxJson(annNode, request);
        String title = extractTitle(resultNode, annNode, request);

        UserAnnotationAcl acl = new UserAnnotationAcl();
        acl.setUserId(userId);
        acl.setPaperId(paperId);
        acl.setThreadId(threadId);
        acl.setAnnotationId(StringUtils.hasText(annotationId) ? annotationId : null);
        acl.setPdfPage(pdfPage);
        acl.setBboxJson(bboxJson);
        acl.setTitle(title);
        acl.setCreatedAt(now);
        acl.setUpdatedAt(now);
        userAnnotationAclMapper.insert(acl);
    }

    private Integer extractPdfPage(JsonNode annNode, AskRequest request) {
        if (annNode != null && annNode.hasNonNull("pdf_page")) {
            return annNode.get("pdf_page").asInt();
        }
        if (request != null && request.getRegions() != null && !request.getRegions().isEmpty()
                && request.getRegions().get(0) != null) {
            return request.getRegions().get(0).getPdfPage();
        }
        if (request != null && request.getRegion() != null) {
            return request.getRegion().getPdfPage();
        }
        return null;
    }

    private String extractBboxJson(JsonNode annNode, AskRequest request) {
        try {
            if (annNode != null && annNode.has("bbox") && annNode.get("bbox").isArray()) {
                return objectMapper.writeValueAsString(annNode.get("bbox"));
            }
            if (request != null && request.getRegions() != null && !request.getRegions().isEmpty()
                    && request.getRegions().get(0) != null && request.getRegions().get(0).getBbox() != null) {
                return objectMapper.writeValueAsString(request.getRegions().get(0).getBbox());
            }
            if (request != null && request.getRegion() != null && request.getRegion().getBbox() != null) {
                return objectMapper.writeValueAsString(request.getRegion().getBbox());
            }
        } catch (JsonProcessingException ex) {
            log.warn("Failed to serialize bbox JSON: {}", ex.getMessage());
        }
        return null;
    }

    private String extractTitle(JsonNode resultNode, JsonNode annNode, AskRequest request) {
        // 1. 优先采用 planner 节点首轮顺手生成的简洁语义标题（零额外 LLM 调用）。
        String plannerTitle = textOrNull(resultNode != null ? resultNode.get("thread_title") : null);
        if (StringUtils.hasText(plannerTitle)) {
            String clean = plannerTitle.trim();
            return clean.length() > 120 ? clean.substring(0, 120) : clean;
        }
        // 2. 兜底取清洗后的用户核心提问（剥离引用块前缀），避免用原始长段 selected_text 覆盖语义标题。
        if (request != null && StringUtils.hasText(request.getQuestion())) {
            String coreQuestion = stripQuotePrefix(request.getQuestion());
            if (StringUtils.hasText(coreQuestion) && !isGenericPrompt(coreQuestion)) {
                return coreQuestion.length() > 40 ? coreQuestion.substring(0, 40) : coreQuestion;
            }
        }
        // 3. 提问本身为空或过于泛化时，再回退到选区摘录或图片占位。
        String sel = annNode != null ? textOrNull(annNode.get("selected_text")) : null;
        if (!StringUtils.hasText(sel) && request != null) {
            if (request.getRegions() != null) {
                for (AskRequest.RegionAttachmentDto item : request.getRegions()) {
                    if (item != null && StringUtils.hasText(item.getSelectedText())) {
                        sel = item.getSelectedText();
                        break;
                    }
                }
            }
            if (!StringUtils.hasText(sel)) {
                sel = request.getSelectedText();
            }
        }
        if (StringUtils.hasText(sel)) {
            String cleanSel = sel.replaceAll("\\s+", " ").trim();
            return cleanSel.length() > 36 ? cleanSel.substring(0, 36) : cleanSel;
        }
        if (request != null) {
            boolean hasImages = request.getImages() != null && !request.getImages().isEmpty();
            boolean hasCrops = request.getRegionCrops() != null
                    && (request.getRegionCrops().getFocus() != null || request.getRegionCrops().getContext() != null);
            boolean hasRegionCrops = false;
            if (request.getRegions() != null) {
                for (AskRequest.RegionAttachmentDto item : request.getRegions()) {
                    if (item != null && item.getCropFocus() != null) {
                        hasRegionCrops = true;
                        break;
                    }
                }
            }
            if (hasImages || hasCrops || hasRegionCrops) {
                return "图表/截图问答";
            }
        }
        return "";
    }

    private String stripQuotePrefix(String raw) {
        StringBuilder sb = new StringBuilder();
        for (String line : raw.split("\\r?\\n")) {
            String trimmed = line.trim();
            if (!trimmed.isEmpty() && !trimmed.startsWith(">")) {
                if (sb.length() > 0) {
                    sb.append(' ');
                }
                sb.append(trimmed);
            }
        }
        return sb.toString().replaceAll("\\s+", " ").trim();
    }

    private boolean isGenericPrompt(String text) {
        return "请结合图片内容进行详细解析。".equals(text)
                || "请结合图片内容进行详细解析".equals(text)
                || "请进一步详细解释上述内容".equals(text)
                || "请将我选中的这段内容准确翻译为中文，保留专业术语".equals(text);
    }

    private String textOrNull(JsonNode node) {
        if (node == null || node.isNull()) {
            return null;
        }
        String val = node.asText(null);
        return StringUtils.hasText(val) ? val : null;
    }

    private void onUpstreamSseEvent(Long userId,
                                    String paperId,
                                    AskRequest request,
                                    ServerSentEvent<String> sse,
                                    SseEmitter emitter,
                                    AtomicBoolean completed) {
        if (completed.get()) {
            return;
        }
        String rawData = sse.data();
        if (!StringUtils.hasText(rawData)) {
            return;
        }
        String processed = processSsePayload(userId, paperId, request, rawData);
        String eventType = resolveEventType(processed, sse.event());
        try {
            SseEmitter.SseEventBuilder builder = SseEmitter.event()
                    .data(" " + processed, UTF8_TEXT_PLAIN);
            if (StringUtils.hasText(eventType)) {
                builder.name(eventType);
            }
            emitter.send(builder);
        } catch (IOException ex) {
            log.debug("Client disconnected while sending SSE event: {}", ex.getMessage());
            completed.set(true);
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
            log.error("Upstream SSE stream failed", err);
            try {
                Map<String, String> errPayload = new HashMap<>();
                errPayload.put("type", "error");
                errPayload.put("detail", err.getMessage() != null ? err.getMessage() : "下游 AI 流式调用失败");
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
}

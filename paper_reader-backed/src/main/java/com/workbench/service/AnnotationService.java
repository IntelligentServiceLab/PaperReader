package com.workbench.service;

import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.workbench.client.PythonAiClient;
import com.workbench.common.BizException;
import com.workbench.common.CropUrlRewriter;
import com.workbench.common.PinGeometry;
import com.workbench.dto.DecryptedLlmConfig;
import com.workbench.dto.UpdateAnnotationRequest;
import com.workbench.dto.UpdateThreadPinRequest;
import com.workbench.dto.UpdateThreadRequest;
import com.workbench.entity.AiUsageLedger;
import com.workbench.entity.PaperDoc;
import com.workbench.entity.UserAnnotationAcl;
import com.workbench.mapper.AiUsageLedgerMapper;
import com.workbench.mapper.UserAnnotationAclMapper;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import java.time.LocalDateTime;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * 多用户文档标签与会话隔离服务（基于 user_annotation_acl 强制校验归属与合并自定义笔记/标题）。
 */
@Service
public class AnnotationService {

    private final UserAnnotationAclMapper userAnnotationAclMapper;
    private final PaperService paperService;
    private final PythonAiClient pythonAiClient;
    private final UserAiConfigService userAiConfigService;
    private final AiUsageLedgerMapper aiUsageLedgerMapper;
    private NoteTagService noteTagService;
    private ObjectMapper objectMapper;

    @Autowired(required = false)
    public void setNoteTagService(NoteTagService noteTagService) {
        this.noteTagService = noteTagService;
    }

    @Autowired(required = false)
    public void setObjectMapper(ObjectMapper objectMapper) {
        this.objectMapper = objectMapper;
    }

    @Autowired
    public AnnotationService(UserAnnotationAclMapper userAnnotationAclMapper,
                             PaperService paperService,
                             PythonAiClient pythonAiClient,
                             UserAiConfigService userAiConfigService,
                             AiUsageLedgerMapper aiUsageLedgerMapper) {
        this.userAnnotationAclMapper = userAnnotationAclMapper;
        this.paperService = paperService;
        this.pythonAiClient = pythonAiClient;
        this.userAiConfigService = userAiConfigService;
        this.aiUsageLedgerMapper = aiUsageLedgerMapper;
    }

    AnnotationService(UserAnnotationAclMapper userAnnotationAclMapper,
                      PaperService paperService,
                      PythonAiClient pythonAiClient,
                      UserAiConfigService userAiConfigService) {
        this(userAnnotationAclMapper, paperService, pythonAiClient, userAiConfigService, null);
    }

    AnnotationService(UserAnnotationAclMapper userAnnotationAclMapper,
                      PaperService paperService,
                      PythonAiClient pythonAiClient) {
        this(userAnnotationAclMapper, paperService, pythonAiClient, null, null);
    }

    public Map<String, Object> listPaperAnnotations(Long userId, String paperId) {
        PaperDoc doc = paperService.assertUserHasPaperDoc(userId, paperId);
        if (!"READY".equalsIgnoreCase(doc.getParseStatus())) {
            Map<String, Object> empty = new HashMap<>();
            empty.put("annotations", Collections.emptyList());
            return empty;
        }

        List<UserAnnotationAcl> userAcls = userAnnotationAclMapper.selectList(
                Wrappers.<UserAnnotationAcl>lambdaQuery()
                        .eq(UserAnnotationAcl::getUserId, userId)
                        .eq(UserAnnotationAcl::getPaperId, paperId)
                        .isNotNull(UserAnnotationAcl::getAnnotationId)
        );
        Map<String, UserAnnotationAcl> aclMap = new HashMap<>();
        if (userAcls != null) {
            for (UserAnnotationAcl acl : userAcls) {
                aclMap.put(acl.getAnnotationId(), acl);
            }
        }

        Map<String, Object> pythonResp = pythonAiClient.getPaperAnnotations(paperId);
        List<Map<String, Object>> filtered = filterByIdKey(
                pythonResp != null ? pythonResp.get("annotations") : null,
                "annotation_id",
                aclMap.keySet()
        ).stream()
                .map(item -> {
                    Map<String, Object> copy = new HashMap<>(item);
                    UserAnnotationAcl acl = aclMap.get(copy.get("annotation_id"));
                    mergeAclMetadata(copy, acl);
                    return copy;
                })
                .collect(Collectors.toList());

        Map<String, Object> result = new HashMap<>();
        result.put("annotations", filtered);
        return result;
    }

    @SuppressWarnings("unchecked")
    public Map<String, Object> openAnnotation(Long userId, String annotationId) {
        UserAnnotationAcl acl = requireOwnedAnnotation(userId, annotationId);
        paperService.assertUserHasPaper(userId, acl.getPaperId());

        Map<String, Object> opened = new HashMap<>(pythonAiClient.openAnnotation(annotationId));
        CropUrlRewriter.rewriteSentImagesInMap(opened);
        CropUrlRewriter.rewriteMessageUserImagesInMap(opened);

        Object annObj = opened.get("annotation");
        if (annObj instanceof Map) {
            Map<String, Object> annCopy = new HashMap<>((Map<String, Object>) annObj);
            mergeAclMetadata(annCopy, acl);
            opened.put("annotation", annCopy);
        }
        return opened;
    }

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> updateAnnotation(Long userId, String annotationId, UpdateAnnotationRequest request) {
        UserAnnotationAcl acl = requireOwnedAnnotation(userId, annotationId);
        paperService.assertUserHasPaper(userId, acl.getPaperId());

        if (request != null) {
            if (request.getTitle() != null) {
                String trimmed = request.getTitle().trim();
                acl.setTitle(trimmed.length() <= 255 ? trimmed : trimmed.substring(0, 255));
            }
            if (request.getNote() != null) {
                acl.setNote(request.getNote());
            }
        }
        LocalDateTime now = LocalDateTime.now();
        acl.setUpdatedAt(now);
        userAnnotationAclMapper.updateById(acl);

        Map<String, Object> updated = new HashMap<>();
        updated.put("annotation_id", acl.getAnnotationId());
        updated.put("paper_id", acl.getPaperId());
        updated.put("thread_id", acl.getThreadId());
        updated.put("pdf_page", acl.getPdfPage());
        updated.put("title", acl.getTitle());
        updated.put("note", acl.getNote());
        updated.put("updated_at", now);
        return updated;
    }

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> deleteAnnotation(Long userId, String annotationId) {
        UserAnnotationAcl acl = requireOwnedAnnotation(userId, annotationId);
        paperService.assertUserHasPaper(userId, acl.getPaperId());

        Map<String, Object> deletedResp;
        try {
            deletedResp = pythonAiClient.deleteAnnotation(annotationId);
        } catch (BizException ex) {
            if (ex.getCode() == 404) {
                deletedResp = new HashMap<>();
                deletedResp.put("deleted", true);
                deletedResp.put("annotation_id", annotationId);
                deletedResp.put("thread_id", acl.getThreadId());
                deletedResp.put("paper_id", acl.getPaperId());
            } else {
                throw ex;
            }
        }
        if (noteTagService != null && StringUtils.hasText(acl.getAnnotationId()) && StringUtils.hasText(acl.getNote())) {
            noteTagService.migrateSingleLegacyAclIfNeeded(acl);
        }
        userAnnotationAclMapper.deleteById(acl.getId());
        return deletedResp;
    }

    public Map<String, Object> listPaperThreads(Long userId, String paperId) {
        PaperDoc doc = paperService.assertUserHasPaperDoc(userId, paperId);
        if (!"READY".equalsIgnoreCase(doc.getParseStatus())) {
            Map<String, Object> empty = new HashMap<>();
            empty.put("threads", Collections.emptyList());
            return empty;
        }

        // 全量查出当前用户在该论文下的全部会话（含历史带 annotation_id 的旧会话），统一收敛到「对话」Tab。
        List<UserAnnotationAcl> userAcls = userAnnotationAclMapper.selectList(
                Wrappers.<UserAnnotationAcl>lambdaQuery()
                        .eq(UserAnnotationAcl::getUserId, userId)
                        .eq(UserAnnotationAcl::getPaperId, paperId)
        );
        Map<String, UserAnnotationAcl> aclByThreadId = new HashMap<>();
        if (userAcls != null) {
            for (UserAnnotationAcl acl : userAcls) {
                if (StringUtils.hasText(acl.getThreadId())) {
                    aclByThreadId.put(acl.getThreadId(), acl);
                }
            }
        }

        Map<String, Object> pythonResp = pythonAiClient.getPaperThreads(paperId);
        List<Map<String, Object>> filtered = filterByIdKey(
                pythonResp != null ? pythonResp.get("threads") : null,
                "thread_id",
                aclByThreadId.keySet()
        ).stream()
                .map(item -> {
                    Map<String, Object> copy = new HashMap<>(item);
                    UserAnnotationAcl acl = aclByThreadId.get(copy.get("thread_id"));
                    if (acl != null && StringUtils.hasText(acl.getTitle())) {
                        copy.put("title", acl.getTitle());
                    }
                    mergeThreadPinMetadata(copy, acl);
                    return copy;
                })
                .collect(Collectors.toList());

        Map<String, Object> result = new HashMap<>();
        result.put("threads", filtered);
        return result;
    }

    @SuppressWarnings("unchecked")
    public Map<String, Object> openThread(Long userId, String threadId) {
        UserAnnotationAcl acl = requireOwnedThread(userId, threadId);
        paperService.assertUserHasPaper(userId, acl.getPaperId());

        Map<String, Object> opened = new HashMap<>(pythonAiClient.openThread(threadId));
        CropUrlRewriter.rewriteSentImagesInMap(opened);
        CropUrlRewriter.rewriteMessageUserImagesInMap(opened);
        Object thrObj = opened.get("thread");
        if (thrObj instanceof Map) {
            Map<String, Object> thrCopy = new HashMap<>((Map<String, Object>) thrObj);
            if (StringUtils.hasText(acl.getTitle())) {
                thrCopy.put("title", acl.getTitle());
            }
            mergeThreadPinMetadata(thrCopy, acl);
            opened.put("thread", thrCopy);
        }
        return opened;
    }

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> renameThread(Long userId, String threadId, UpdateThreadRequest request) {
        UserAnnotationAcl acl = requireOwnedThread(userId, threadId);
        paperService.assertUserHasPaper(userId, acl.getPaperId());
        String rawTitle = request != null ? request.getTitle() : null;
        String trimmed = rawTitle != null ? rawTitle.trim() : "";
        if (!StringUtils.hasText(trimmed)) {
            throw BizException.badRequest("对话标题不能为空");
        }
        if (trimmed.length() > 120) {
            trimmed = trimmed.substring(0, 120);
        }

        Map<String, Object> pyResp = pythonAiClient.renameThread(threadId, trimmed);
        LocalDateTime now = LocalDateTime.now();
        acl.setTitle(trimmed);
        acl.setUpdatedAt(now);
        userAnnotationAclMapper.updateById(acl);

        Map<String, Object> updated = pyResp != null ? new HashMap<>(pyResp) : new HashMap<>();
        updated.put("thread_id", threadId);
        updated.put("paper_id", acl.getPaperId());
        updated.put("title", trimmed);
        return updated;
    }

    /**
     * 设置、移动或取下会话在 PDF 页面上的 Zotero 式图钉（复用 user_annotation_acl.pdf_page/bbox_json，零 DDL）。
     */
    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> updateThreadPin(Long userId, String threadId, UpdateThreadPinRequest request) {
        UserAnnotationAcl acl = requireOwnedThread(userId, threadId);
        paperService.assertUserHasPaper(userId, acl.getPaperId());
        if (request == null) {
            throw BizException.badRequest("请求体不能为空");
        }

        boolean clearPin = Boolean.TRUE.equals(request.getClearPin());
        LocalDateTime now = LocalDateTime.now();
        Integer nextPage = null;
        List<Double> nextBbox = null;

        if (clearPin) {
            // 若为带非空手写笔记且尚未迁入 user_note_tag 的历史旧标签会话，取下对话图钉前先保底迁入精读笔记。
            if (noteTagService != null && StringUtils.hasText(acl.getAnnotationId()) && StringUtils.hasText(acl.getNote())) {
                noteTagService.migrateSingleLegacyAclIfNeeded(acl);
            }
            userAnnotationAclMapper.update(
                    null,
                    Wrappers.<UserAnnotationAcl>lambdaUpdate()
                            .eq(UserAnnotationAcl::getId, acl.getId())
                            .set(UserAnnotationAcl::getPdfPage, null)
                            .set(UserAnnotationAcl::getBboxJson, null)
                            .set(UserAnnotationAcl::getUpdatedAt, now)
            );
        } else {
            if (request.getPdfPage() == null || request.getBbox() == null) {
                throw BizException.badRequest("放置图钉时 pdf_page 与 bbox 必须成对提供");
            }
            PinGeometry.validateRegionOrPinPair(request.getPdfPage(), request.getBbox());
            String bboxJson = PinGeometry.serializeBbox(objectMapper, request.getBbox());
            userAnnotationAclMapper.update(
                    null,
                    Wrappers.<UserAnnotationAcl>lambdaUpdate()
                            .eq(UserAnnotationAcl::getId, acl.getId())
                            .set(UserAnnotationAcl::getPdfPage, request.getPdfPage())
                            .set(UserAnnotationAcl::getBboxJson, bboxJson)
                            .set(UserAnnotationAcl::getUpdatedAt, now)
            );
            nextPage = request.getPdfPage();
            nextBbox = request.getBbox();
        }

        Map<String, Object> resp = new HashMap<>();
        resp.put("thread_id", threadId);
        resp.put("paper_id", acl.getPaperId());
        resp.put("pin_page", nextPage);
        resp.put("pin_bbox", nextBbox);
        return resp;
    }

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> deleteThread(Long userId, String threadId) {
        UserAnnotationAcl acl = requireOwnedThread(userId, threadId);
        paperService.assertUserHasPaper(userId, acl.getPaperId());

        Map<String, Object> deletedResp;
        try {
            deletedResp = pythonAiClient.deleteThread(threadId);
        } catch (BizException ex) {
            // Python 侧已不存在时幂等放行，确保 MySQL ACL 孤儿记录可被清理。
            if (ex.getCode() == 404) {
                deletedResp = new HashMap<>();
                deletedResp.put("deleted", true);
                deletedResp.put("thread_id", threadId);
                deletedResp.put("paper_id", acl.getPaperId());
                deletedResp.put("annotation_id", acl.getAnnotationId());
            } else {
                throw ex;
            }
        }
        if (noteTagService != null && StringUtils.hasText(acl.getAnnotationId()) && StringUtils.hasText(acl.getNote())) {
            noteTagService.migrateSingleLegacyAclIfNeeded(acl);
        }
        userAnnotationAclMapper.deleteById(acl.getId());
        return deletedResp;
    }

    public Map<String, Object> compactThread(Long userId, String threadId) {
        UserAnnotationAcl acl = requireOwnedThread(userId, threadId);
        paperService.assertUserHasPaper(userId, acl.getPaperId());
        if (userAiConfigService == null) {
            throw BizException.forbidden("请先在「AI 配置」中填写你的 API Key 以解锁 AI 功能");
        }
        DecryptedLlmConfig llmConfig = userAiConfigService.requireDecryptedLlmConfig(userId);
        Map<String, Object> resp = pythonAiClient.compactThread(threadId, llmConfig);
        recordCompactUsage(userId, acl.getPaperId(), threadId, resp);
        return resp;
    }

    @SuppressWarnings("unchecked")
    private void recordCompactUsage(Long userId, String paperId, String threadId, Map<String, Object> resp) {
        if (aiUsageLedgerMapper == null || resp == null) {
            return;
        }
        Object usageObj = resp.get("usage");
        if (!(usageObj instanceof Map)) {
            return;
        }
        Map<String, Object> usage = (Map<String, Object>) usageObj;
        int totalTokens = toInt(usage.get("total_tokens"));
        int llmCalls = toInt(usage.get("llm_calls"));
        if (totalTokens <= 0 && llmCalls <= 0) {
            return;
        }
        int epochIndex = toInt(resp.get("epoch_index"));
        String runId = "compact:" + threadId + ":e" + epochIndex;
        if (runId.length() > 64) {
            runId = runId.substring(0, 64);
        }
        AiUsageLedger existing = aiUsageLedgerMapper.selectOne(
                Wrappers.<AiUsageLedger>lambdaQuery().eq(AiUsageLedger::getRunId, runId)
        );
        if (existing != null) {
            return;
        }
        AiUsageLedger ledger = new AiUsageLedger();
        ledger.setUserId(userId);
        ledger.setPaperId(paperId);
        ledger.setThreadId(threadId);
        ledger.setRunId(runId);
        ledger.setRoute("thread_compact");
        ledger.setStopReason("compacted");
        ledger.setDurationMs(toInt(usage.get("duration_ms")));
        ledger.setLlmCalls(Math.max(1, llmCalls));
        ledger.setPromptTokens(toInt(usage.get("prompt_tokens")));
        ledger.setCompletionTokens(toInt(usage.get("completion_tokens")));
        ledger.setTotalTokens(totalTokens);
        ledger.setCachedTokens(toInt(usage.get("cached_tokens")));
        ledger.setSentImageCount(0);
        ledger.setStatus("completed");
        ledger.setCreatedAt(LocalDateTime.now());
        aiUsageLedgerMapper.insert(ledger);
    }

    private int toInt(Object val) {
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

    public UserAnnotationAcl requireOwnedAnnotation(Long userId, String annotationId) {
        UserAnnotationAcl acl = userAnnotationAclMapper.selectOne(
                Wrappers.<UserAnnotationAcl>lambdaQuery()
                        .eq(UserAnnotationAcl::getAnnotationId, annotationId)
        );
        if (acl == null) {
            throw BizException.notFound("未找到标签: " + annotationId);
        }
        if (!userId.equals(acl.getUserId())) {
            throw BizException.forbidden("无权操作其他用户的文档标签");
        }
        return acl;
    }

    public UserAnnotationAcl requireOwnedThread(Long userId, String threadId) {
        UserAnnotationAcl acl = userAnnotationAclMapper.selectOne(
                Wrappers.<UserAnnotationAcl>lambdaQuery()
                        .eq(UserAnnotationAcl::getThreadId, threadId)
        );
        if (acl == null) {
            throw BizException.notFound("未找到会话: " + threadId);
        }
        if (!userId.equals(acl.getUserId())) {
            throw BizException.forbidden("无权操作其他用户的会话");
        }
        return acl;
    }

    private void mergeAclMetadata(Map<String, Object> target, UserAnnotationAcl acl) {
        if (acl == null) {
            return;
        }
        if (StringUtils.hasText(acl.getTitle())) {
            target.put("title", acl.getTitle());
        }
        if (acl.getNote() != null) {
            target.put("note", acl.getNote());
        }
    }

    /**
     * 将 user_annotation_acl 上的图钉位置透出为 pin_page / pin_bbox；
     * 对于带 annotation_id 的历史旧标签记录，仅当 bbox 为显式图钉点时才透出，避免升级后旧框自动冒出多余对话图钉。
     */
    private void mergeThreadPinMetadata(Map<String, Object> target, UserAnnotationAcl acl) {
        if (acl == null || acl.getPdfPage() == null || acl.getPdfPage() < 1) {
            return;
        }
        List<Double> parsed = PinGeometry.deserializeBbox(objectMapper, acl.getBboxJson());
        if (!PinGeometry.isValidPinOrRegionBbox(parsed)) {
            return;
        }
        boolean isLegacyRect = StringUtils.hasText(acl.getAnnotationId()) && !PinGeometry.isPinPointBbox(parsed);
        if (isLegacyRect) {
            return;
        }
        target.put("pin_page", acl.getPdfPage());
        target.put("pin_bbox", parsed);
    }

    @SuppressWarnings("unchecked")
    private List<Map<String, Object>> filterByIdKey(Object rawList, String idKey, Set<String> allowedIds) {
        if (!(rawList instanceof List) || allowedIds.isEmpty()) {
            return Collections.emptyList();
        }
        return ((List<Object>) rawList).stream()
                .filter(item -> item instanceof Map)
                .map(item -> (Map<String, Object>) item)
                .filter(map -> {
                    Object idVal = map.get(idKey);
                    return idVal instanceof String && allowedIds.contains(idVal);
                })
                .collect(Collectors.toList());
    }
}

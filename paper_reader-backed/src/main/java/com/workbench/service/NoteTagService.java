package com.workbench.service;

import com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.workbench.client.PythonAiClient;
import com.workbench.common.BizException;
import com.workbench.dto.AppendNoteTagRequest;
import com.workbench.dto.CreateNoteTagRequest;
import com.workbench.dto.DecryptedLlmConfig;
import com.workbench.dto.NoteTagResp;
import com.workbench.dto.NoteTagSourceRefDto;
import com.workbench.dto.OrganizeNotePreviewRequest;
import com.workbench.dto.UpdateNoteTagRequest;
import com.workbench.entity.AiUsageLedger;
import com.workbench.entity.UserAnnotationAcl;
import com.workbench.entity.UserNoteTag;
import com.workbench.mapper.AiUsageLedgerMapper;
import com.workbench.mapper.UserAnnotationAclMapper;
import com.workbench.mapper.UserNoteTagMapper;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * MySQL 原生「精读笔记」领域服务：
 * 1. 与 Python SQLite 对话彻底解耦（删对话不毁笔记，删笔记不毁对话）；
 * 2. 支持绑定 PDF 区域与无区域全篇主题笔记双形态，及后补/解除区域绑定；
 * 3. 对 user_annotation_acl 带非空手写 note 的历史旧记录执行纯 Java + MyBatis 幂等懒迁移；
 * 4. 代理无状态 AI 梳理预览并记入 ai_usage_ledger（route="note_organize"），预览接口绝不修改数据库。
 */
@Slf4j
@Service
public class NoteTagService {

    public static final int MAX_CONTENT_LENGTH = 50000;
    public static final int MAX_INCOMING_LENGTH = 30000;
    public static final int MAX_TITLE_LENGTH = 255;
    public static final int MAX_CUSTOM_INSTRUCTION_LENGTH = 300;
    private static final int MAX_SOURCE_REFS = 100;
    private static final String APPEND_SEPARATOR = "\n\n---\n\n";

    private static final Set<String> ALLOWED_ORGANIZE_MODES = Collections.unmodifiableSet(
            new HashSet<>(Arrays.asList("merge_dedup", "bullet_summary", "preserve_math"))
    );

    private static final TypeReference<List<Double>> BBOX_TYPE =
            new TypeReference<List<Double>>() {
            };
    private static final TypeReference<List<NoteTagSourceRefDto>> SOURCE_REFS_TYPE =
            new TypeReference<List<NoteTagSourceRefDto>>() {
            };

    private final UserNoteTagMapper userNoteTagMapper;
    private final UserAnnotationAclMapper userAnnotationAclMapper;
    private final PaperService paperService;
    private final UserAiConfigService userAiConfigService;
    private final PythonAiClient pythonAiClient;
    private final AiUsageLedgerMapper aiUsageLedgerMapper;
    private final ObjectMapper objectMapper;

    @Autowired
    public NoteTagService(UserNoteTagMapper userNoteTagMapper,
                          UserAnnotationAclMapper userAnnotationAclMapper,
                          PaperService paperService,
                          UserAiConfigService userAiConfigService,
                          PythonAiClient pythonAiClient,
                          AiUsageLedgerMapper aiUsageLedgerMapper,
                          ObjectMapper objectMapper) {
        this.userNoteTagMapper = userNoteTagMapper;
        this.userAnnotationAclMapper = userAnnotationAclMapper;
        this.paperService = paperService;
        this.userAiConfigService = userAiConfigService;
        this.pythonAiClient = pythonAiClient;
        this.aiUsageLedgerMapper = aiUsageLedgerMapper;
        this.objectMapper = objectMapper;
    }

    /**
     * 查询某篇论文下的全部精读笔记：
     * - 先执行针对 user_annotation_acl 带手写 note 旧记录的纯 Java + MyBatis 幂等懒迁移；
     * - 排序规则：全篇主题笔记（pdf_page == null）置顶，其余按 pdf_page ASC, created_at ASC, id ASC。
     */
    public List<NoteTagResp> listNoteTags(Long userId, String paperId) {
        paperService.assertUserHasPaper(userId, paperId);
        migrateLegacyAnnotationsIfNeeded(userId, paperId);

        List<UserNoteTag> rows = userNoteTagMapper.selectList(
                Wrappers.<UserNoteTag>lambdaQuery()
                        .eq(UserNoteTag::getUserId, userId)
                        .eq(UserNoteTag::getPaperId, paperId)
        );
        if (rows == null || rows.isEmpty()) {
            return Collections.emptyList();
        }
        List<UserNoteTag> sorted = new ArrayList<>(rows);
        sorted.sort(Comparator
                .comparing((UserNoteTag t) -> t.getPdfPage() != null)
                .thenComparing(t -> t.getPdfPage() != null ? t.getPdfPage() : 0)
                .thenComparing(t -> t.getCreatedAt() != null ? t.getCreatedAt() : LocalDateTime.MIN)
                .thenComparing(t -> t.getId() != null ? t.getId() : 0L));

        List<NoteTagResp> result = new ArrayList<>(sorted.size());
        for (UserNoteTag row : sorted) {
            result.add(toResp(row, null));
        }
        return result;
    }

    @Transactional(rollbackFor = Exception.class)
    public NoteTagResp createNoteTag(Long userId, String paperId, CreateNoteTagRequest request) {
        paperService.assertUserHasPaper(userId, paperId);
        if (request == null) {
            throw BizException.badRequest("请求体不能为空");
        }
        String title = normalizeRequiredTitle(request.getTitle());
        String contentMd = normalizeContentMd(request.getContentMd(), true);
        validateRegionPair(request.getPdfPage(), request.getBbox());

        List<NoteTagSourceRefDto> mergedRefs = mergeSourceRefs(
                Collections.emptyList(),
                request.getSourceRef(),
                request.getSourceRefs()
        );
        LocalDateTime now = LocalDateTime.now();

        UserNoteTag entity = new UserNoteTag();
        entity.setUserId(userId);
        entity.setPaperId(paperId);
        entity.setTitle(title);
        entity.setContentMd(contentMd);
        entity.setPdfPage(request.getPdfPage());
        entity.setBboxJson(serializeBbox(request.getBbox()));
        entity.setSelectedText(StringUtils.hasText(request.getSelectedText())
                ? request.getSelectedText().trim()
                : null);
        entity.setSourceRefsJson(serializeSourceRefs(mergedRefs));
        entity.setLegacyAnnotationId(null);
        entity.setCreatedAt(now);
        entity.setUpdatedAt(now);
        userNoteTagMapper.insert(entity);

        return toResp(entity, null);
    }

    @Transactional(rollbackFor = Exception.class)
    public NoteTagResp updateNoteTag(Long userId, Long noteTagId, UpdateNoteTagRequest request) {
        UserNoteTag entity = requireOwnedNoteTag(userId, noteTagId);
        if (request == null) {
            return toResp(entity, null);
        }

        boolean clearRegion = Boolean.TRUE.equals(request.getClearRegion());
        boolean hasRegionUpdate = request.getPdfPage() != null || request.getBbox() != null;
        if (hasRegionUpdate && !clearRegion) {
            validateRegionPair(request.getPdfPage(), request.getBbox());
        }

        LambdaUpdateWrapper<UserNoteTag> wrapper = Wrappers.<UserNoteTag>lambdaUpdate()
                .eq(UserNoteTag::getId, entity.getId());
        boolean dirty = false;

        if (request.getTitle() != null) {
            String title = normalizeRequiredTitle(request.getTitle());
            wrapper.set(UserNoteTag::getTitle, title);
            entity.setTitle(title);
            dirty = true;
        }
        if (request.getContentMd() != null) {
            String contentMd = normalizeContentMd(request.getContentMd(), false);
            wrapper.set(UserNoteTag::getContentMd, contentMd);
            entity.setContentMd(contentMd);
            dirty = true;
        }
        if (clearRegion) {
            wrapper.set(UserNoteTag::getPdfPage, null);
            wrapper.set(UserNoteTag::getBboxJson, null);
            entity.setPdfPage(null);
            entity.setBboxJson(null);
            dirty = true;
        } else if (hasRegionUpdate) {
            String bboxJson = serializeBbox(request.getBbox());
            wrapper.set(UserNoteTag::getPdfPage, request.getPdfPage());
            wrapper.set(UserNoteTag::getBboxJson, bboxJson);
            entity.setPdfPage(request.getPdfPage());
            entity.setBboxJson(bboxJson);
            dirty = true;
        }
        if (request.getSelectedText() != null) {
            String nextSelected = StringUtils.hasText(request.getSelectedText())
                    ? request.getSelectedText().trim()
                    : null;
            wrapper.set(UserNoteTag::getSelectedText, nextSelected);
            entity.setSelectedText(nextSelected);
            dirty = true;
        }
        if (request.getSourceRef() != null || (request.getSourceRefs() != null && !request.getSourceRefs().isEmpty())) {
            List<NoteTagSourceRefDto> merged = mergeSourceRefs(
                    deserializeSourceRefs(entity.getSourceRefsJson()),
                    request.getSourceRef(),
                    request.getSourceRefs()
            );
            String refsJson = serializeSourceRefs(merged);
            wrapper.set(UserNoteTag::getSourceRefsJson, refsJson);
            entity.setSourceRefsJson(refsJson);
            dirty = true;
        }

        if (dirty) {
            LocalDateTime now = LocalDateTime.now();
            wrapper.set(UserNoteTag::getUpdatedAt, now);
            userNoteTagMapper.update(null, wrapper);
            entity.setUpdatedAt(now);
        }

        return toResp(entity, null);
    }

    @Transactional(rollbackFor = Exception.class)
    public NoteTagResp appendNoteTag(Long userId, Long noteTagId, AppendNoteTagRequest request) {
        UserNoteTag entity = requireOwnedNoteTag(userId, noteTagId);
        if (request == null || !StringUtils.hasText(request.getIncomingContent())) {
            throw BizException.badRequest("待追加内容不能为空");
        }
        String incoming = request.getIncomingContent().trim();
        if (incoming.length() > MAX_INCOMING_LENGTH) {
            throw BizException.badRequest("单次追加内容不能超过 30,000 个字符");
        }

        String existing = entity.getContentMd() != null ? entity.getContentMd().trim() : "";
        boolean isDuplicate = StringUtils.hasText(existing) && existing.contains(incoming);

        List<NoteTagSourceRefDto> mergedRefs = mergeSourceRefs(
                deserializeSourceRefs(entity.getSourceRefsJson()),
                request.getSourceRef(),
                null
        );
        String nextRefsJson = serializeSourceRefs(mergedRefs);

        if (isDuplicate) {
            if (request.getSourceRef() != null && !String.valueOf(nextRefsJson).equals(String.valueOf(entity.getSourceRefsJson()))) {
                LocalDateTime now = LocalDateTime.now();
                userNoteTagMapper.update(null, Wrappers.<UserNoteTag>lambdaUpdate()
                        .eq(UserNoteTag::getId, entity.getId())
                        .set(UserNoteTag::getSourceRefsJson, nextRefsJson)
                        .set(UserNoteTag::getUpdatedAt, now));
                entity.setSourceRefsJson(nextRefsJson);
                entity.setUpdatedAt(now);
            }
            return toResp(entity, Boolean.TRUE);
        }

        String nextContent = StringUtils.hasText(existing)
                ? existing + APPEND_SEPARATOR + incoming
                : incoming;
        if (nextContent.length() > MAX_CONTENT_LENGTH) {
            throw BizException.badRequest("精读笔记已超出 50,000 字上限，请先精简或新建一篇精读笔记");
        }

        LocalDateTime now = LocalDateTime.now();
        userNoteTagMapper.update(null, Wrappers.<UserNoteTag>lambdaUpdate()
                .eq(UserNoteTag::getId, entity.getId())
                .set(UserNoteTag::getContentMd, nextContent)
                .set(UserNoteTag::getSourceRefsJson, nextRefsJson)
                .set(UserNoteTag::getUpdatedAt, now));
        entity.setContentMd(nextContent);
        entity.setSourceRefsJson(nextRefsJson);
        entity.setUpdatedAt(now);

        return toResp(entity, Boolean.FALSE);
    }

    /**
     * 仅删除 user_note_tag 记录，绝不触碰 Python SQLite threads 或 MySQL user_annotation_acl。
     */
    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> deleteNoteTag(Long userId, Long noteTagId) {
        UserNoteTag entity = requireOwnedNoteTag(userId, noteTagId);
        userNoteTagMapper.deleteById(entity.getId());

        Map<String, Object> resp = new HashMap<>();
        resp.put("id", noteTagId);
        resp.put("deleted", true);
        return resp;
    }

    /**
     * 纯预览 AI 梳理整理：校验归属 + 代理无锁 Python /api/notes/organize + 记入 ai_usage_ledger。
     * 严禁修改 user_note_tag。
     */
    public Map<String, Object> organizeNotePreview(Long userId,
                                                   String paperId,
                                                   OrganizeNotePreviewRequest request) {
        paperService.assertUserHasPaper(userId, paperId);
        if (request == null || !StringUtils.hasText(request.getIncomingContent())) {
            throw BizException.badRequest("待整理的新内容不能为空");
        }
        String incoming = request.getIncomingContent().trim();
        if (incoming.length() > MAX_INCOMING_LENGTH) {
            throw BizException.badRequest("待整理的新内容不能超过 30,000 个字符");
        }
        String mode = StringUtils.hasText(request.getMode())
                ? request.getMode().trim()
                : "merge_dedup";
        if (!ALLOWED_ORGANIZE_MODES.contains(mode)) {
            throw BizException.badRequest("不支持的整理模式: " + mode);
        }

        String resolvedExisting = request.getExistingNote() != null ? request.getExistingNote() : "";
        String threadSeed = "note_organize";
        if (request.getNoteTagId() != null) {
            UserNoteTag target = requireOwnedNoteTag(userId, request.getNoteTagId());
            if (!paperId.equals(target.getPaperId())) {
                throw BizException.forbidden("该精读笔记不属于当前论文");
            }
            if (!StringUtils.hasText(resolvedExisting) && target.getContentMd() != null) {
                resolvedExisting = target.getContentMd();
            }
            threadSeed = "note:" + target.getId();
        }
        if (resolvedExisting.length() > MAX_CONTENT_LENGTH) {
            throw BizException.badRequest("原笔记长度不能超过 50,000 个字符");
        }

        String customInstruction = request.getCustomInstruction() != null
                ? request.getCustomInstruction().trim()
                : "";
        if (customInstruction.length() > MAX_CUSTOM_INSTRUCTION_LENGTH) {
            throw BizException.badRequest("补充指令不能超过 300 个字符");
        }

        DecryptedLlmConfig llmConfig = userAiConfigService.requireDecryptedLlmConfig(userId);

        OrganizeNotePreviewRequest payload = new OrganizeNotePreviewRequest();
        payload.setExistingNote(resolvedExisting);
        payload.setIncomingContent(incoming);
        payload.setMode(mode);
        if (StringUtils.hasText(request.getQuestionContext())) {
            String q = request.getQuestionContext().trim();
            payload.setQuestionContext(q.length() > 2000 ? q.substring(0, 2000) : q);
        }
        if (StringUtils.hasText(customInstruction)) {
            payload.setCustomInstruction(customInstruction);
        }

        Map<String, Object> pyResp = pythonAiClient.organizeNote(payload, llmConfig);
        recordOrganizeUsage(userId, paperId, threadSeed, mode, pyResp);
        return pyResp != null ? pyResp : Collections.emptyMap();
    }

    /**
     * 在删除旧对话/旧标签前对单条带非空 note 的历史 ACL 记录执行幂等迁入，确保「删对话绝不毁旧笔记」。
     */
    public void migrateSingleLegacyAclIfNeeded(UserAnnotationAcl acl) {
        if (acl == null || acl.getUserId() == null || !StringUtils.hasText(acl.getPaperId())
                || !StringUtils.hasText(acl.getAnnotationId()) || !StringUtils.hasText(acl.getNote())) {
            return;
        }
        String legacyId = acl.getAnnotationId().trim();
        Long existingCount = userNoteTagMapper.selectCount(
                Wrappers.<UserNoteTag>lambdaQuery()
                        .eq(UserNoteTag::getUserId, acl.getUserId())
                        .eq(UserNoteTag::getLegacyAnnotationId, legacyId)
        );
        if (existingCount != null && existingCount > 0L) {
            return;
        }
        insertMigratedLegacyAcl(acl);
    }

    /**
     * 纯 Java + MyBatis 幂等懒迁移（兼容 MySQL 5.7 与 H2）：
     * 将 user_annotation_acl 中带非空手写 note 的历史旧标签一次性迁入 user_note_tag。
     */
    private void migrateLegacyAnnotationsIfNeeded(Long userId, String paperId) {
        if (userAnnotationAclMapper == null) {
            return;
        }
        List<UserAnnotationAcl> legacyAcls = userAnnotationAclMapper.selectList(
                Wrappers.<UserAnnotationAcl>lambdaQuery()
                        .eq(UserAnnotationAcl::getUserId, userId)
                        .eq(UserAnnotationAcl::getPaperId, paperId)
                        .isNotNull(UserAnnotationAcl::getAnnotationId)
                        .isNotNull(UserAnnotationAcl::getNote)
        );
        if (legacyAcls == null || legacyAcls.isEmpty()) {
            return;
        }

        List<UserAnnotationAcl> candidates = new ArrayList<>();
        List<String> candidateAnnIds = new ArrayList<>();
        for (UserAnnotationAcl acl : legacyAcls) {
            if (!StringUtils.hasText(acl.getAnnotationId()) || !StringUtils.hasText(acl.getNote())) {
                continue;
            }
            candidates.add(acl);
            candidateAnnIds.add(acl.getAnnotationId().trim());
        }
        if (candidates.isEmpty()) {
            return;
        }

        List<UserNoteTag> alreadyMigrated = userNoteTagMapper.selectList(
                Wrappers.<UserNoteTag>lambdaQuery()
                        .eq(UserNoteTag::getUserId, userId)
                        .in(UserNoteTag::getLegacyAnnotationId, candidateAnnIds)
        );
        Set<String> migratedSet = new HashSet<>();
        if (alreadyMigrated != null) {
            for (UserNoteTag row : alreadyMigrated) {
                if (StringUtils.hasText(row.getLegacyAnnotationId())) {
                    migratedSet.add(row.getLegacyAnnotationId().trim());
                }
            }
        }

        for (UserAnnotationAcl acl : candidates) {
            String legacyId = acl.getAnnotationId().trim();
            if (migratedSet.contains(legacyId)) {
                continue;
            }
            insertMigratedLegacyAcl(acl);
            migratedSet.add(legacyId);
        }
    }

    private void insertMigratedLegacyAcl(UserAnnotationAcl acl) {
        String legacyId = acl.getAnnotationId().trim();
        UserNoteTag migrated = new UserNoteTag();
        migrated.setUserId(acl.getUserId());
        migrated.setPaperId(acl.getPaperId());
        migrated.setTitle(deriveLegacyTitle(acl));
        String rawNote = acl.getNote().trim();
        migrated.setContentMd(rawNote.length() > MAX_CONTENT_LENGTH
                ? rawNote.substring(0, MAX_CONTENT_LENGTH)
                : rawNote);
        List<Double> parsedBbox = deserializeBbox(acl.getBboxJson());
        if (acl.getPdfPage() != null && acl.getPdfPage() >= 1 && isValidBbox(parsedBbox)) {
            migrated.setPdfPage(acl.getPdfPage());
            migrated.setBboxJson(serializeBbox(parsedBbox));
        } else {
            migrated.setPdfPage(null);
            migrated.setBboxJson(null);
        }
        if (StringUtils.hasText(acl.getThreadId())) {
            NoteTagSourceRefDto ref = NoteTagSourceRefDto.builder()
                    .threadId(acl.getThreadId().trim())
                    .build();
            migrated.setSourceRefsJson(serializeSourceRefs(Collections.singletonList(ref)));
        }
        migrated.setLegacyAnnotationId(legacyId);
        LocalDateTime createdAt = acl.getCreatedAt() != null ? acl.getCreatedAt() : LocalDateTime.now();
        LocalDateTime updatedAt = acl.getUpdatedAt() != null ? acl.getUpdatedAt() : createdAt;
        migrated.setCreatedAt(createdAt);
        migrated.setUpdatedAt(updatedAt);
        try {
            userNoteTagMapper.insert(migrated);
        } catch (DuplicateKeyException dup) {
            // 并发请求已由其他线程迁入，安全幂等跳过
            log.debug("Legacy annotation {} already migrated concurrently for user {}", legacyId, acl.getUserId());
        }
    }

    private String deriveLegacyTitle(UserAnnotationAcl acl) {
        if (StringUtils.hasText(acl.getTitle())) {
            String t = acl.getTitle().trim();
            return t.length() > MAX_TITLE_LENGTH ? t.substring(0, MAX_TITLE_LENGTH) : t;
        }
        String noteFirstLine = acl.getNote() == null ? "" : acl.getNote().trim().split("\\r?\\n")[0].trim();
        noteFirstLine = noteFirstLine.replaceFirst("^#+\\s*", "").trim();
        if (StringUtils.hasText(noteFirstLine)) {
            return noteFirstLine.length() > 40 ? noteFirstLine.substring(0, 40) : noteFirstLine;
        }
        if (acl.getPdfPage() != null && acl.getPdfPage() >= 1) {
            return "第 " + acl.getPdfPage() + " 页精读笔记";
        }
        return "历史精读笔记";
    }

    private UserNoteTag requireOwnedNoteTag(Long userId, Long noteTagId) {
        UserNoteTag entity = userNoteTagMapper.selectById(noteTagId);
        if (entity == null) {
            throw BizException.notFound("未找到精读笔记: " + noteTagId);
        }
        if (!userId.equals(entity.getUserId())) {
            throw BizException.forbidden("无权操作其他用户的精读笔记");
        }
        return entity;
    }

    private String normalizeRequiredTitle(String rawTitle) {
        String trimmed = rawTitle != null ? rawTitle.trim() : "";
        if (!StringUtils.hasText(trimmed)) {
            throw BizException.badRequest("精读笔记标题不能为空");
        }
        if (trimmed.length() > MAX_TITLE_LENGTH) {
            throw BizException.badRequest("标题长度不能超过 255 个字符");
        }
        return trimmed;
    }

    private String normalizeContentMd(String rawContent, boolean nullAsEmpty) {
        if (rawContent == null) {
            if (nullAsEmpty) {
                return "";
            }
            throw BizException.badRequest("精读笔记正文不能为 null");
        }
        if (rawContent.length() > MAX_CONTENT_LENGTH) {
            throw BizException.badRequest("精读笔记正文不能超过 50,000 个字符");
        }
        return rawContent;
    }

    private void validateRegionPair(Integer pdfPage, List<Double> bbox) {
        if (pdfPage == null && bbox == null) {
            return;
        }
        if (pdfPage == null || pdfPage < 1) {
            throw BizException.badRequest("绑定区域时 pdf_page 必须大于等于 1 且与 bbox 成对提供");
        }
        if (!isValidBbox(bbox)) {
            throw BizException.badRequest("bbox 需为 4 元数组且满足 0 <= x0 < x1 <= 1000、0 <= y0 < y1 <= 1000");
        }
    }

    private boolean isValidBbox(List<Double> bbox) {
        if (bbox == null || bbox.size() != 4) {
            return false;
        }
        Double x0 = bbox.get(0);
        Double y0 = bbox.get(1);
        Double x1 = bbox.get(2);
        Double y1 = bbox.get(3);
        if (!isFinite(x0) || !isFinite(y0) || !isFinite(x1) || !isFinite(y1)) {
            return false;
        }
        return x0 >= 0.0 && x0 < x1 && x1 <= 1000.0 && y0 >= 0.0 && y0 < y1 && y1 <= 1000.0;
    }

    private boolean isFinite(Double val) {
        return val != null && !val.isNaN() && !val.isInfinite();
    }

    private List<NoteTagSourceRefDto> mergeSourceRefs(List<NoteTagSourceRefDto> existing,
                                                        NoteTagSourceRefDto single,
                                                        List<NoteTagSourceRefDto> batch) {
        Map<String, NoteTagSourceRefDto> dedup = new LinkedHashMap<>();
        if (existing != null) {
            for (NoteTagSourceRefDto ref : existing) {
                addRefIfValid(dedup, ref);
            }
        }
        if (batch != null) {
            for (NoteTagSourceRefDto ref : batch) {
                addRefIfValid(dedup, ref);
            }
        }
        addRefIfValid(dedup, single);
        return new ArrayList<>(dedup.values());
    }

    private void addRefIfValid(Map<String, NoteTagSourceRefDto> dedup, NoteTagSourceRefDto ref) {
        if (ref == null || !StringUtils.hasText(ref.getThreadId()) || dedup.size() >= MAX_SOURCE_REFS) {
            return;
        }
        String tid = ref.getThreadId().trim();
        String mid = StringUtils.hasText(ref.getMessageId()) ? ref.getMessageId().trim() : null;
        String key = tid + "|" + (mid != null ? mid : "");
        if (!dedup.containsKey(key)) {
            dedup.put(key, NoteTagSourceRefDto.builder().threadId(tid).messageId(mid).build());
        }
    }

    private String serializeBbox(List<Double> bbox) {
        if (bbox == null || bbox.isEmpty()) {
            return null;
        }
        try {
            return objectMapper.writeValueAsString(bbox);
        } catch (JsonProcessingException ex) {
            throw BizException.badRequest("序列化 bbox 失败: " + ex.getMessage());
        }
    }

    private List<Double> deserializeBbox(String bboxJson) {
        if (!StringUtils.hasText(bboxJson)) {
            return null;
        }
        try {
            List<Double> parsed = objectMapper.readValue(bboxJson, BBOX_TYPE);
            return (parsed != null && parsed.size() == 4) ? parsed : null;
        } catch (JsonProcessingException ex) {
            return null;
        }
    }

    private String serializeSourceRefs(List<NoteTagSourceRefDto> refs) {
        if (refs == null || refs.isEmpty()) {
            return null;
        }
        try {
            return objectMapper.writeValueAsString(refs);
        } catch (JsonProcessingException ex) {
            throw BizException.badRequest("序列化 source_refs 失败: " + ex.getMessage());
        }
    }

    private List<NoteTagSourceRefDto> deserializeSourceRefs(String refsJson) {
        if (!StringUtils.hasText(refsJson)) {
            return Collections.emptyList();
        }
        try {
            List<NoteTagSourceRefDto> parsed = objectMapper.readValue(refsJson, SOURCE_REFS_TYPE);
            return parsed != null ? parsed : Collections.emptyList();
        } catch (JsonProcessingException ex) {
            return Collections.emptyList();
        }
    }

    @SuppressWarnings("unchecked")
    private void recordOrganizeUsage(Long userId,
                                     String paperId,
                                     String threadSeed,
                                     String mode,
                                     Map<String, Object> resp) {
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
            ledger.setThreadId(threadSeed.length() > 64 ? threadSeed.substring(0, 64) : threadSeed);
            ledger.setRunId(buildShortRunId("no", paperId));
            ledger.setRoute("note_organize");
            ledger.setStopReason(mode.toLowerCase(Locale.ROOT));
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
            log.warn("Failed to persist note_organize usage: {}", ex.getMessage());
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

    private NoteTagResp toResp(UserNoteTag entity, Boolean duplicateFlag) {
        return NoteTagResp.builder()
                .id(entity.getId())
                .paperId(entity.getPaperId())
                .title(entity.getTitle())
                .contentMd(entity.getContentMd() != null ? entity.getContentMd() : "")
                .pdfPage(entity.getPdfPage())
                .bbox(deserializeBbox(entity.getBboxJson()))
                .selectedText(entity.getSelectedText())
                .sourceRefs(deserializeSourceRefs(entity.getSourceRefsJson()))
                .legacyAnnotationId(entity.getLegacyAnnotationId())
                .duplicate(duplicateFlag)
                .createdAt(entity.getCreatedAt())
                .updatedAt(entity.getUpdatedAt())
                .build();
    }
}

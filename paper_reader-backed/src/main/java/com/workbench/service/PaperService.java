package com.workbench.service;

import com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.workbench.client.PythonAiClient;
import com.workbench.common.BizException;
import com.workbench.common.HashUtils;
import com.workbench.config.AiProperties;
import com.workbench.config.StorageProperties;
import com.workbench.dto.DecryptedLlmConfig;
import com.workbench.dto.PaperShelfItemResp;
import com.workbench.dto.PaperStatusResp;
import com.workbench.dto.PaperUploadResp;
import com.workbench.dto.PythonIngestResponse;
import com.workbench.dto.PythonJobStatusResponse;
import com.workbench.dto.UpdatePaperAliasRequest;
import com.workbench.entity.PaperDoc;
import com.workbench.entity.UserAnnotationAcl;
import com.workbench.entity.UserCollectionPaperRel;
import com.workbench.entity.UserNoteTag;
import com.workbench.entity.UserPaperRel;
import com.workbench.entity.UserPaperTagRel;
import com.workbench.entity.UserPdfHighlight;
import com.workbench.mapper.PaperDocMapper;
import com.workbench.mapper.UserAnnotationAclMapper;
import com.workbench.mapper.UserCollectionPaperRelMapper;
import com.workbench.mapper.UserNoteTagMapper;
import com.workbench.mapper.UserPaperRelMapper;
import com.workbench.mapper.UserPaperTagRelMapper;
import com.workbench.mapper.UserPdfHighlightMapper;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;
import org.springframework.web.multipart.MultipartFile;

import javax.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * 论文书架/论文库、PDF 上传秒传去重、异步解析进度、Zilliz 同步、阅读进度与 PDF/TOC/裁图安全代理服务。
 */
@Service
public class PaperService {

    /** 在读书架黄金容量上限（3x3 网格）。 */
    public static final int READING_SHELF_LIMIT = 9;
    public static final String STATUS_READING = "READING";
    public static final String STATUS_LIBRARY = "LIBRARY";
    public static final String STATUS_COMPLETED = "COMPLETED";
    public static final String SOURCE_UPLOAD = "UPLOAD";
    public static final String SOURCE_GROUP_IMPORT = "GROUP_IMPORT";

    private final PaperDocMapper paperDocMapper;
    private final UserPaperRelMapper userPaperRelMapper;
    private final UserAnnotationAclMapper userAnnotationAclMapper;
    private final UserPdfHighlightMapper userPdfHighlightMapper;
    private final UserCollectionPaperRelMapper userCollectionPaperRelMapper;
    private final UserPaperTagRelMapper userPaperTagRelMapper;
    private final PythonAiClient pythonAiClient;
    private final StorageProperties storageProperties;
    private final UserAiConfigService userAiConfigService;
    private final AiProperties aiProperties;
    private BackgroundEnrichService backgroundEnrichService;
    private UserNoteTagMapper userNoteTagMapper;

    @Autowired(required = false)
    public void setBackgroundEnrichService(BackgroundEnrichService backgroundEnrichService) {
        this.backgroundEnrichService = backgroundEnrichService;
    }

    @Autowired(required = false)
    public void setUserNoteTagMapper(UserNoteTagMapper userNoteTagMapper) {
        this.userNoteTagMapper = userNoteTagMapper;
    }

    @Autowired
    public PaperService(PaperDocMapper paperDocMapper,
                        UserPaperRelMapper userPaperRelMapper,
                        UserAnnotationAclMapper userAnnotationAclMapper,
                        UserPdfHighlightMapper userPdfHighlightMapper,
                        UserCollectionPaperRelMapper userCollectionPaperRelMapper,
                        UserPaperTagRelMapper userPaperTagRelMapper,
                        PythonAiClient pythonAiClient,
                        StorageProperties storageProperties,
                        UserAiConfigService userAiConfigService,
                        AiProperties aiProperties) {
        this.paperDocMapper = paperDocMapper;
        this.userPaperRelMapper = userPaperRelMapper;
        this.userAnnotationAclMapper = userAnnotationAclMapper;
        this.userPdfHighlightMapper = userPdfHighlightMapper;
        this.userCollectionPaperRelMapper = userCollectionPaperRelMapper;
        this.userPaperTagRelMapper = userPaperTagRelMapper;
        this.pythonAiClient = pythonAiClient;
        this.storageProperties = storageProperties;
        this.userAiConfigService = userAiConfigService;
        this.aiProperties = aiProperties != null ? aiProperties : new AiProperties();
    }

    PaperService(PaperDocMapper paperDocMapper,
                 UserPaperRelMapper userPaperRelMapper,
                 UserAnnotationAclMapper userAnnotationAclMapper,
                 UserPdfHighlightMapper userPdfHighlightMapper,
                 PythonAiClient pythonAiClient,
                 StorageProperties storageProperties,
                 UserAiConfigService userAiConfigService,
                 AiProperties aiProperties) {
        this(paperDocMapper, userPaperRelMapper, userAnnotationAclMapper, userPdfHighlightMapper,
                null, null, pythonAiClient, storageProperties, userAiConfigService, aiProperties);
    }

    PaperService(PaperDocMapper paperDocMapper,
                 UserPaperRelMapper userPaperRelMapper,
                 UserAnnotationAclMapper userAnnotationAclMapper,
                 UserPdfHighlightMapper userPdfHighlightMapper,
                 PythonAiClient pythonAiClient,
                 StorageProperties storageProperties) {
        this(paperDocMapper, userPaperRelMapper, userAnnotationAclMapper, userPdfHighlightMapper,
                null, null, pythonAiClient, storageProperties, null, new AiProperties());
    }

    PaperService(PaperDocMapper paperDocMapper,
                 UserPaperRelMapper userPaperRelMapper,
                 UserAnnotationAclMapper userAnnotationAclMapper,
                 PythonAiClient pythonAiClient,
                 StorageProperties storageProperties) {
        this(paperDocMapper, userPaperRelMapper, userAnnotationAclMapper, null,
                null, null, pythonAiClient, storageProperties, null, new AiProperties());
    }

    PaperService(PaperDocMapper paperDocMapper,
                 UserPaperRelMapper userPaperRelMapper,
                 UserAnnotationAclMapper userAnnotationAclMapper,
                 PythonAiClient pythonAiClient) {
        this(paperDocMapper, userPaperRelMapper, userAnnotationAclMapper, null,
                null, null, pythonAiClient, new StorageProperties(), null, new AiProperties());
    }

    public List<PaperShelfItemResp> listUserPapers(Long userId) {
        List<UserPaperRel> rels = userPaperRelMapper.selectList(
                Wrappers.<UserPaperRel>lambdaQuery()
                        .eq(UserPaperRel::getUserId, userId)
                        .orderByDesc(UserPaperRel::getUpdatedAt)
        );
        if (rels == null || rels.isEmpty()) {
            return Collections.emptyList();
        }

        List<String> paperIds = rels.stream()
                .map(UserPaperRel::getPaperId)
                .collect(Collectors.toList());

        List<PaperDoc> docs = paperDocMapper.selectList(
                Wrappers.<PaperDoc>lambdaQuery().in(PaperDoc::getPaperId, paperIds)
        );
        Map<String, PaperDoc> docMap = new HashMap<>();
        if (docs != null) {
            for (PaperDoc doc : docs) {
                docMap.put(doc.getPaperId(), doc);
            }
        }

        List<UserAnnotationAcl> acls = userAnnotationAclMapper.selectList(
                Wrappers.<UserAnnotationAcl>lambdaQuery()
                        .eq(UserAnnotationAcl::getUserId, userId)
                        .in(UserAnnotationAcl::getPaperId, paperIds)
        );
        Map<String, Long> annCountMap = new HashMap<>();
        Map<String, Long> threadCountMap = new HashMap<>();
        if (acls != null) {
            for (UserAnnotationAcl acl : acls) {
                threadCountMap.merge(acl.getPaperId(), 1L, Long::sum);
                if (userNoteTagMapper == null && StringUtils.hasText(acl.getAnnotationId())) {
                    annCountMap.merge(acl.getPaperId(), 1L, Long::sum);
                }
            }
        }
        if (userNoteTagMapper != null) {
            List<UserNoteTag> noteTags = userNoteTagMapper.selectList(
                    Wrappers.<UserNoteTag>lambdaQuery()
                            .eq(UserNoteTag::getUserId, userId)
                            .in(UserNoteTag::getPaperId, paperIds)
            );
            Set<String> migratedLegacyIds = new HashSet<>();
            if (noteTags != null) {
                for (UserNoteTag tag : noteTags) {
                    annCountMap.merge(tag.getPaperId(), 1L, Long::sum);
                    if (StringUtils.hasText(tag.getLegacyAnnotationId())) {
                        migratedLegacyIds.add(tag.getLegacyAnnotationId().trim());
                    }
                }
            }
            // 对尚未触发懒迁移、但带非空手写笔记的历史旧记录做精确补计，确保删旧对话后计数仍准确。
            if (acls != null) {
                for (UserAnnotationAcl acl : acls) {
                    if (StringUtils.hasText(acl.getAnnotationId())
                            && StringUtils.hasText(acl.getNote())
                            && !migratedLegacyIds.contains(acl.getAnnotationId().trim())) {
                        annCountMap.merge(acl.getPaperId(), 1L, Long::sum);
                    }
                }
            }
        }

        Map<String, List<Long>> collectionIdsMap = loadCollectionIdsMap(userId, paperIds);
        Map<String, List<Long>> tagIdsMap = loadTagIdsMap(userId, paperIds);

        return rels.stream()
                .map(rel -> buildShelfItem(
                        rel,
                        docMap.get(rel.getPaperId()),
                        annCountMap.getOrDefault(rel.getPaperId(), 0L),
                        threadCountMap.getOrDefault(rel.getPaperId(), 0L),
                        collectionIdsMap.getOrDefault(rel.getPaperId(), Collections.emptyList()),
                        tagIdsMap.getOrDefault(rel.getPaperId(), Collections.emptyList())))
                .collect(Collectors.toList());
    }

    @Transactional(rollbackFor = Exception.class)
    public PaperUploadResp uploadPdf(Long userId, MultipartFile file, String customTitle) {
        if (file == null || file.isEmpty()) {
            throw BizException.badRequest("请上传非空的 PDF 文件");
        }
        if (file.getSize() > storageProperties.getMaxPdfBytes()) {
            throw BizException.badRequest("PDF 文件大小超过上限");
        }

        String safeFileName = sanitizePdfFilename(file.getOriginalFilename());
        byte[] bytes;
        try {
            bytes = file.getBytes();
        } catch (IOException ex) {
            throw BizException.badRequest("读取上传文件失败: " + ex.getMessage());
        }
        if (!hasPdfMagicHeader(bytes)) {
            throw BizException.badRequest("仅支持合法的 PDF 文件（缺少 %PDF- 文件头）");
        }

        String fileSha256 = HashUtils.sha256Hex(bytes);
        LocalDateTime now = LocalDateTime.now();
        String requestedAlias = StringUtils.hasText(customTitle) ? truncate(customTitle.trim(), 255) : null;

        PaperDoc existing = paperDocMapper.selectOne(
                Wrappers.<PaperDoc>lambdaQuery().eq(PaperDoc::getFileSha256, fileSha256)
        );
        if (existing != null) {
            if ("READY".equalsIgnoreCase(existing.getParseStatus())) {
                UserPaperRel rel = ensureUserPaperRel(userId, existing.getPaperId(), requestedAlias, now);
                String effectiveTitle = StringUtils.hasText(rel.getAliasTitle())
                        ? rel.getAliasTitle()
                        : existing.getTitle();
                return PaperUploadResp.builder()
                        .paperId(existing.getPaperId())
                        .title(effectiveTitle)
                        .parseStatus("READY")
                        .instantHit(true)
                        .build();
            }
            if ("PROCESSING".equalsIgnoreCase(existing.getParseStatus())) {
                UserPaperRel rel = ensureUserPaperRel(userId, existing.getPaperId(), requestedAlias, now);
                String effectiveTitle = StringUtils.hasText(rel.getAliasTitle())
                        ? rel.getAliasTitle()
                        : existing.getTitle();
                return PaperUploadResp.builder()
                        .paperId(existing.getPaperId())
                        .title(effectiveTitle)
                        .parseStatus("PROCESSING")
                        .jobId(existing.getIngestJobId())
                        .instantHit(false)
                        .build();
            }
        }

        String paperId = existing != null ? existing.getPaperId() : "paper_" + fileSha256.substring(0, 16);
        String defaultTitle = stripPdfExtension(safeFileName);
        String docTitle = requestedAlias != null ? requestedAlias : defaultTitle;

        DecryptedLlmConfig userConfig = userAiConfigService != null
                ? userAiConfigService.getOptionalDecryptedConfig(userId)
                : null;
        boolean llmConfigured = isLlmConfigured(userConfig);
        boolean hasPersonalMineru = llmConfigured && userConfig.hasMineruToken();
        boolean quotaExceeded = false;
        boolean shouldIngest = false;
        boolean usePlatformMineru = false;

        if (llmConfigured) {
            if (hasPersonalMineru) {
                shouldIngest = true;
            } else {
                int used = userAiConfigService.countPlatformMineruUsed(userId);
                int limit = aiProperties.getPlatformMineruFreeLimit();
                if (used < limit) {
                    shouldIngest = true;
                    usePlatformMineru = true;
                } else {
                    quotaExceeded = true;
                }
            }
        }

        Path savedPath = writePdfToStorage(paperId, bytes);
        try {
            PaperDoc doc = existing != null ? existing : new PaperDoc();
            doc.setPaperId(paperId);
            doc.setTitle(docTitle);
            doc.setFileName(safeFileName);
            doc.setFileSha256(fileSha256);
            doc.setFileSizeBytes((long) bytes.length);
            doc.setStoragePath(savedPath.toString());
            doc.setTotalPages(doc.getTotalPages() != null ? doc.getTotalPages() : 0);
            doc.setParseStatus(shouldIngest ? "PROCESSING" : "LOCAL_ONLY");
            doc.setUsedPlatformMineru(shouldIngest && usePlatformMineru);
            doc.setErrorMessage(null);
            doc.setIngestJobId(null);
            doc.setEnrichStatus(BackgroundEnrichService.ENRICH_PENDING);
            doc.setEnrichWarning(null);
            doc.setEnrichJobId(null);
            doc.setUpdatedAt(now);
            if (existing == null) {
                doc.setCreatedBy(userId);
                doc.setCreatedAt(now);
                paperDocMapper.insert(doc);
            } else {
                if (shouldIngest && usePlatformMineru) {
                    doc.setCreatedBy(userId);
                }
                paperDocMapper.updateById(doc);
            }

            ensureUserPaperRel(userId, paperId, requestedAlias, now);

            if (!shouldIngest) {
                return PaperUploadResp.builder()
                        .paperId(paperId)
                        .title(docTitle)
                        .parseStatus("LOCAL_ONLY")
                        .instantHit(false)
                        .mineruQuotaExceeded(quotaExceeded ? Boolean.TRUE : null)
                        .build();
            }

            PythonIngestResponse ingestResp = pythonAiClient.ingestPaper(paperId, savedPath.toString(), userConfig);
            if (ingestResp == null || !StringUtils.hasText(ingestResp.getJobId())) {
                throw BizException.badGateway("下游 Python 入库服务未返回有效任务 ID");
            }
            doc.setIngestJobId(ingestResp.getJobId().trim());
            doc.setUpdatedAt(LocalDateTime.now());
            paperDocMapper.updateById(doc);

            return PaperUploadResp.builder()
                    .paperId(paperId)
                    .title(docTitle)
                    .parseStatus("PROCESSING")
                    .jobId(doc.getIngestJobId())
                    .instantHit(false)
                    .build();
        } catch (RuntimeException ex) {
            if (existing == null) {
                try {
                    Files.deleteIfExists(savedPath);
                } catch (IOException ignored) {
                }
            }
            throw ex;
        }
    }

    @Transactional(rollbackFor = Exception.class)
    public PaperStatusResp enablePaperAi(Long userId, String paperId) {
        PaperDoc doc = assertUserHasPaperDoc(userId, paperId);
        String currentStatus = doc.getParseStatus() != null
                ? doc.getParseStatus().toUpperCase(Locale.ROOT)
                : "LOCAL_ONLY";

        if ("READY".equals(currentStatus)) {
            return PaperStatusResp.builder()
                    .paperId(paperId)
                    .parseStatus("READY")
                    .stage("completed")
                    .progress(100)
                    .errorMessage(null)
                    .build();
        }
        if ("PROCESSING".equals(currentStatus) && StringUtils.hasText(doc.getIngestJobId())) {
            return getPaperStatus(userId, paperId);
        }

        if (userAiConfigService == null) {
            throw BizException.forbidden("请先在「AI 配置」中填写你的 API Key 以解锁 AI 功能");
        }
        DecryptedLlmConfig llmConfig = userAiConfigService.requireDecryptedLlmConfig(userId);

        // 优先复用已有 mineru_dir（严禁调用 Files.isDirectory 避免跨容器挂载视图差异）
        String resolvedMineru = StringUtils.hasText(doc.getMineruDir()) ? doc.getMineruDir().trim() : null;
        if (resolvedMineru == null
                && "FAILED".equals(currentStatus)
                && StringUtils.hasText(doc.getIngestJobId())) {
            try {
                PythonJobStatusResponse prevJob = pythonAiClient.getJobStatus(doc.getIngestJobId());
                if (prevJob != null && StringUtils.hasText(prevJob.getMineruDir())) {
                    resolvedMineru = prevJob.getMineruDir().trim();
                    doc.setMineruDir(resolvedMineru);
                }
            } catch (RuntimeException ignored) {
                // 历史任务已清理或不可查时平滑回退常规入库路径
            }
        }

        boolean reusingMineru = StringUtils.hasText(resolvedMineru);
        boolean usePlatformMineru = false;
        if (!reusingMineru && !llmConfig.hasMineruToken()) {
            int used = userAiConfigService.countPlatformMineruUsed(userId);
            int limit = aiProperties.getPlatformMineruFreeLimit();
            if (used >= limit) {
                throw BizException.forbidden(
                        "你已用完 " + limit + " 篇免费公共解析额度，请在「AI 配置」中填写个人 MinerU Token（官网每日免费 5000 页）"
                );
            }
            usePlatformMineru = true;
        }

        Path localPdf = resolveLocalPdfPath(doc);
        if (!reusingMineru && localPdf == null) {
            throw BizException.badRequest("未找到该论文的本地 PDF 文件，请重新上传");
        }

        if (localPdf != null) {
            doc.setStoragePath(localPdf.toString());
        }
        doc.setParseStatus("PROCESSING");
        doc.setErrorMessage(null);
        doc.setIngestJobId(null);
        doc.setEnrichStatus(BackgroundEnrichService.ENRICH_PENDING);
        doc.setEnrichWarning(null);
        doc.setEnrichJobId(null);
        // 复用已有 mineru_dir 或历史已消耗平台额度时，绝不重置 usedPlatformMineru 与 createdBy 审计字段
        boolean previouslyUsedPlatform = Boolean.TRUE.equals(doc.getUsedPlatformMineru());
        if (usePlatformMineru) {
            doc.setUsedPlatformMineru(true);
            if (!previouslyUsedPlatform || doc.getCreatedBy() == null) {
                doc.setCreatedBy(userId);
            }
        } else if (!reusingMineru && !previouslyUsedPlatform) {
            doc.setUsedPlatformMineru(false);
        }
        doc.setUpdatedAt(LocalDateTime.now());
        paperDocMapper.updateById(doc);

        PythonIngestResponse ingestResp = reusingMineru
                ? pythonAiClient.ingestPaper(
                        paperId,
                        localPdf != null ? localPdf.toString() : "",
                        resolvedMineru,
                        false,
                        llmConfig)
                : pythonAiClient.ingestPaper(paperId, localPdf.toString(), llmConfig);
        if (ingestResp == null || !StringUtils.hasText(ingestResp.getJobId())) {
            throw BizException.badGateway("下游 Python 入库服务未返回有效任务 ID");
        }
        doc.setIngestJobId(ingestResp.getJobId().trim());
        doc.setUpdatedAt(LocalDateTime.now());
        paperDocMapper.updateById(doc);

        return PaperStatusResp.builder()
                .paperId(paperId)
                .parseStatus("PROCESSING")
                .stage("queued")
                .progress(0)
                .errorMessage(null)
                .build();
    }

    private boolean isLlmConfigured(DecryptedLlmConfig config) {
        return config != null
                && config.hasLlmKey()
                && StringUtils.hasText(config.getBaseUrl())
                && StringUtils.hasText(config.getModelName());
    }

    @Transactional(rollbackFor = Exception.class)
    public PaperStatusResp getPaperStatus(Long userId, String paperId) {
        PaperDoc doc = assertUserHasPaperDoc(userId, paperId);
        String status = doc.getParseStatus() != null ? doc.getParseStatus().toUpperCase(Locale.ROOT) : "READY";

        if ("READY".equals(status)) {
            return PaperStatusResp.builder()
                    .paperId(paperId)
                    .parseStatus("READY")
                    .stage("completed")
                    .progress(100)
                    .errorMessage(null)
                    .build();
        }
        if ("LOCAL_ONLY".equals(status)) {
            return PaperStatusResp.builder()
                    .paperId(paperId)
                    .parseStatus("LOCAL_ONLY")
                    .stage("local_only")
                    .progress(0)
                    .errorMessage(null)
                    .build();
        }
        if ("FAILED".equals(status)) {
            return PaperStatusResp.builder()
                    .paperId(paperId)
                    .parseStatus("FAILED")
                    .stage("failed")
                    .progress(0)
                    .errorMessage(doc.getErrorMessage())
                    .build();
        }

        if (!StringUtils.hasText(doc.getIngestJobId())) {
            return PaperStatusResp.builder()
                    .paperId(paperId)
                    .parseStatus(status)
                    .stage("queued")
                    .progress(0)
                    .errorMessage(null)
                    .build();
        }

        PythonJobStatusResponse job = pythonAiClient.getJobStatus(doc.getIngestJobId());
        if (job == null) {
            return PaperStatusResp.builder()
                    .paperId(paperId)
                    .parseStatus("PROCESSING")
                    .stage("running")
                    .progress(0)
                    .errorMessage(null)
                    .build();
        }

        String jobStatus = job.getStatus() != null ? job.getStatus().trim().toLowerCase(Locale.ROOT) : "";
        int progress = job.getProgress() != null ? job.getProgress() : 0;

        if ("completed".equals(jobStatus)) {
            doc.setParseStatus("READY");
            if (StringUtils.hasText(job.getMineruDir())) {
                doc.setMineruDir(job.getMineruDir().trim());
            }
            doc.setErrorMessage(null);
            doc.setEnrichJobId(null);
            boolean noPendingEnrich = job.getPendingEnrichCount() != null && job.getPendingEnrichCount() == 0;
            if (noPendingEnrich) {
                doc.setEnrichStatus(BackgroundEnrichService.ENRICH_DONE);
                doc.setEnrichWarning(null);
            } else {
                doc.setEnrichStatus(BackgroundEnrichService.ENRICH_PENDING);
                doc.setEnrichWarning(null);
            }
            doc.setUpdatedAt(LocalDateTime.now());
            paperDocMapper.updateById(doc);

            if (!noPendingEnrich) {
                UserPaperRel rel = findUserPaperRel(userId, paperId);
                if (rel != null && STATUS_READING.equals(resolveEffectiveReadingStatus(rel))) {
                    triggerBackgroundEnrichIfNeeded(userId, paperId, true);
                }
            }

            return PaperStatusResp.builder()
                    .paperId(paperId)
                    .parseStatus("READY")
                    .stage("completed")
                    .progress(100)
                    .errorMessage(null)
                    .build();
        }

        if ("failed".equals(jobStatus)) {
            String errMsg = StringUtils.hasText(job.getError()) ? truncate(job.getError().trim(), 512) : "解析失败";
            doc.setParseStatus("FAILED");
            if (StringUtils.hasText(job.getMineruDir())) {
                doc.setMineruDir(job.getMineruDir().trim());
            }
            doc.setErrorMessage(errMsg);
            doc.setUpdatedAt(LocalDateTime.now());
            paperDocMapper.updateById(doc);
            return PaperStatusResp.builder()
                    .paperId(paperId)
                    .parseStatus("FAILED")
                    .stage("failed")
                    .progress(progress)
                    .errorMessage(errMsg)
                    .build();
        }

        return PaperStatusResp.builder()
                .paperId(paperId)
                .parseStatus("PROCESSING")
                .stage(StringUtils.hasText(job.getStage()) ? job.getStage() : jobStatus)
                .progress(progress)
                .errorMessage(null)
                .build();
    }

    @Transactional(rollbackFor = Exception.class)
    public PaperShelfItemResp renamePaperAlias(Long userId, String paperId, String rawAliasTitle) {
        UpdatePaperAliasRequest req = new UpdatePaperAliasRequest();
        req.setAliasTitle(rawAliasTitle != null ? rawAliasTitle : "");
        return updatePaperMeta(userId, paperId, req);
    }

    @Transactional(rollbackFor = Exception.class)
    public PaperShelfItemResp updatePaperMeta(Long userId, String paperId, UpdatePaperAliasRequest request) {
        PaperDoc doc = assertPaperExists(paperId);
        UserPaperRel rel = requireUserPaperRel(userId, paperId);

        boolean hasAlias = request != null && request.getAliasTitle() != null;
        boolean hasCompleted = request != null && request.getIsCompleted() != null;

        if (hasAlias || hasCompleted) {
            LocalDateTime now = LocalDateTime.now();
            LambdaUpdateWrapper<UserPaperRel> wrapper = Wrappers.<UserPaperRel>lambdaUpdate()
                    .eq(UserPaperRel::getId, rel.getId());

            if (hasAlias) {
                String newAlias = StringUtils.hasText(request.getAliasTitle())
                        ? truncate(request.getAliasTitle().trim(), 255)
                        : null;
                wrapper.set(UserPaperRel::getAliasTitle, newAlias);
                rel.setAliasTitle(newAlias);
            }
            boolean shouldEvict = false;
            if (hasCompleted) {
                Boolean completed = request.getIsCompleted();
                LocalDateTime completedAt = Boolean.TRUE.equals(completed) ? now : null;
                String nextStatus = Boolean.TRUE.equals(completed) ? STATUS_COMPLETED : STATUS_READING;
                wrapper.set(UserPaperRel::getIsCompleted, completed)
                        .set(UserPaperRel::getCompletedAt, completedAt)
                        .set(UserPaperRel::getReadingStatus, nextStatus);
                rel.setIsCompleted(completed);
                rel.setCompletedAt(completedAt);
                rel.setReadingStatus(nextStatus);
                if (!Boolean.TRUE.equals(completed)) {
                    wrapper.set(UserPaperRel::getLastOpenedAt, now);
                    rel.setLastOpenedAt(now);
                    shouldEvict = true;
                }
            }
            wrapper.set(UserPaperRel::getUpdatedAt, now);
            userPaperRelMapper.update(null, wrapper);
            rel.setUpdatedAt(now);

            if (shouldEvict) {
                evictExcessReadingPapers(userId, Collections.singleton(paperId));
            }
        }

        return buildSingleShelfItem(userId, rel, doc);
    }

    /**
     * 更新单篇论文阅读状态（READING / LIBRARY / COMPLETED），严格同步 is_completed / completed_at。
     * 移入 READING 时若超过 9 篇上限，按 COALESCE(last_opened_at, updated_at) ASC 将最久未读篇温和移回 LIBRARY。
     */
    @Transactional(rollbackFor = Exception.class)
    public PaperShelfItemResp updateReadingStatus(Long userId, String paperId, String rawStatus) {
        String targetStatus = normalizeReadingStatus(rawStatus);
        PaperDoc doc = assertPaperExists(paperId);
        UserPaperRel rel = requireUserPaperRel(userId, paperId);
        LocalDateTime now = LocalDateTime.now();

        if (STATUS_READING.equals(targetStatus)) {
            promoteToReadingWithLimit(userId, rel, now);
            if ("READY".equalsIgnoreCase(doc.getParseStatus())
                    && BackgroundEnrichService.isEnrichEligible(doc.getEnrichStatus())) {
                triggerBackgroundEnrichIfNeeded(userId, paperId, true);
            }
        } else {
            boolean completed = STATUS_COMPLETED.equals(targetStatus);
            LocalDateTime completedAt = completed ? now : null;
            LambdaUpdateWrapper<UserPaperRel> wrapper = Wrappers.<UserPaperRel>lambdaUpdate()
                    .eq(UserPaperRel::getId, rel.getId())
                    .set(UserPaperRel::getReadingStatus, targetStatus)
                    .set(UserPaperRel::getIsCompleted, completed)
                    .set(UserPaperRel::getCompletedAt, completedAt)
                    .set(UserPaperRel::getUpdatedAt, now);
            userPaperRelMapper.update(null, wrapper);
            rel.setReadingStatus(targetStatus);
            rel.setIsCompleted(completed);
            rel.setCompletedAt(completedAt);
            rel.setUpdatedAt(now);
        }

        return buildSingleShelfItem(userId, rel, doc);
    }

    /**
     * 供批量整理服务复用：单事务批量应用 reading_status 并执行 9 篇上限 LRU 淘汰。
     * 若单批向 READING 移入超过 9 篇，按请求顺序仅保留最后 9 篇在 READING，其余落回 LIBRARY。
     */
    @Transactional(rollbackFor = Exception.class)
    public List<String> applyReadingStatusBatch(Long userId,
                                                List<String> orderedPaperIds,
                                                String rawStatus,
                                                LocalDateTime now) {
        if (orderedPaperIds == null || orderedPaperIds.isEmpty()) {
            return Collections.emptyList();
        }
        String targetStatus = normalizeReadingStatus(rawStatus);

        if (STATUS_COMPLETED.equals(targetStatus)) {
            userPaperRelMapper.update(null, Wrappers.<UserPaperRel>lambdaUpdate()
                    .eq(UserPaperRel::getUserId, userId)
                    .in(UserPaperRel::getPaperId, orderedPaperIds)
                    .set(UserPaperRel::getReadingStatus, STATUS_COMPLETED)
                    .set(UserPaperRel::getIsCompleted, true)
                    .set(UserPaperRel::getCompletedAt, now)
                    .set(UserPaperRel::getUpdatedAt, now));
            return Collections.emptyList();
        }

        if (STATUS_LIBRARY.equals(targetStatus)) {
            userPaperRelMapper.update(null, Wrappers.<UserPaperRel>lambdaUpdate()
                    .eq(UserPaperRel::getUserId, userId)
                    .in(UserPaperRel::getPaperId, orderedPaperIds)
                    .set(UserPaperRel::getReadingStatus, STATUS_LIBRARY)
                    .set(UserPaperRel::getIsCompleted, false)
                    .set(UserPaperRel::getCompletedAt, null)
                    .set(UserPaperRel::getUpdatedAt, now));
            return Collections.emptyList();
        }

        // STATUS_READING：单批最多保留最新 9 篇（请求顺序靠后者视为最新）
        int total = orderedPaperIds.size();
        int keepStart = Math.max(0, total - READING_SHELF_LIMIT);
        List<String> overflowFromBatch = keepStart > 0
                ? new ArrayList<>(orderedPaperIds.subList(0, keepStart))
                : Collections.emptyList();
        List<String> keepFromBatch = new ArrayList<>(orderedPaperIds.subList(keepStart, total));

        if (!overflowFromBatch.isEmpty()) {
            userPaperRelMapper.update(null, Wrappers.<UserPaperRel>lambdaUpdate()
                    .eq(UserPaperRel::getUserId, userId)
                    .in(UserPaperRel::getPaperId, overflowFromBatch)
                    .set(UserPaperRel::getReadingStatus, STATUS_LIBRARY)
                    .set(UserPaperRel::getIsCompleted, false)
                    .set(UserPaperRel::getCompletedAt, null)
                    .set(UserPaperRel::getUpdatedAt, now));
        }

        userPaperRelMapper.update(null, Wrappers.<UserPaperRel>lambdaUpdate()
                .eq(UserPaperRel::getUserId, userId)
                .in(UserPaperRel::getPaperId, keepFromBatch)
                .set(UserPaperRel::getReadingStatus, STATUS_READING)
                .set(UserPaperRel::getIsCompleted, false)
                .set(UserPaperRel::getCompletedAt, null)
                .set(UserPaperRel::getLastOpenedAt, now)
                .set(UserPaperRel::getUpdatedAt, now));

        List<String> demoted = new ArrayList<>(overflowFromBatch);
        demoted.addAll(evictExcessReadingPapers(userId, new HashSet<>(keepFromBatch)));
        return demoted;
    }

    public int countUserReadingPapers(Long userId) {
        Long count = userPaperRelMapper.selectCount(
                Wrappers.<UserPaperRel>lambdaQuery()
                        .eq(UserPaperRel::getUserId, userId)
                        .eq(UserPaperRel::getReadingStatus, STATUS_READING)
        );
        return count != null ? count.intValue() : 0;
    }

    public static String normalizeReadingStatus(String rawStatus) {
        if (!StringUtils.hasText(rawStatus)) {
            throw BizException.badRequest("reading_status 不能为空");
        }
        String normalized = rawStatus.trim().toUpperCase(Locale.ROOT);
        if (!STATUS_READING.equals(normalized)
                && !STATUS_LIBRARY.equals(normalized)
                && !STATUS_COMPLETED.equals(normalized)) {
            throw BizException.badRequest("不支持的 reading_status: " + rawStatus + "（仅支持 READING/LIBRARY/COMPLETED）");
        }
        return normalized;
    }

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> removePaperFromShelf(Long userId, String paperId) {
        UserPaperRel rel = assertUserHasPaper(userId, paperId);
        userPaperRelMapper.deleteById(rel.getId());
        userAnnotationAclMapper.delete(
                Wrappers.<UserAnnotationAcl>lambdaQuery()
                        .eq(UserAnnotationAcl::getUserId, userId)
                        .eq(UserAnnotationAcl::getPaperId, paperId)
        );
        if (userPdfHighlightMapper != null) {
            userPdfHighlightMapper.delete(
                    Wrappers.<UserPdfHighlight>lambdaQuery()
                            .eq(UserPdfHighlight::getUserId, userId)
                            .eq(UserPdfHighlight::getPaperId, paperId)
            );
        }
        if (userCollectionPaperRelMapper != null) {
            userCollectionPaperRelMapper.delete(
                    Wrappers.<UserCollectionPaperRel>lambdaQuery()
                            .eq(UserCollectionPaperRel::getUserId, userId)
                            .eq(UserCollectionPaperRel::getPaperId, paperId)
            );
        }
        if (userPaperTagRelMapper != null) {
            userPaperTagRelMapper.delete(
                    Wrappers.<UserPaperTagRel>lambdaQuery()
                            .eq(UserPaperTagRel::getUserId, userId)
                            .eq(UserPaperTagRel::getPaperId, paperId)
            );
        }

        Map<String, Object> result = new HashMap<>();
        result.put("paper_id", paperId);
        result.put("removed", true);
        return result;
    }

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> updateReadingProgress(Long userId, String paperId, Integer lastPage) {
        return updateReadingProgress(userId, paperId, lastPage, null);
    }

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> updateReadingProgress(Long userId,
                                                     String paperId,
                                                     Integer lastPage,
                                                     Integer totalPages) {
        PaperDoc doc = assertPaperExists(paperId);
        UserPaperRel rel = requireUserPaperRel(userId, paperId);
        LocalDateTime now = LocalDateTime.now();

        int resolvedTotalPages = doc.getTotalPages() != null ? doc.getTotalPages() : 0;
        if (totalPages != null && totalPages > 0) {
            resolvedTotalPages = totalPages;
            if (doc.getTotalPages() == null || doc.getTotalPages() <= 0 || !totalPages.equals(doc.getTotalPages())) {
                doc.setTotalPages(totalPages);
                doc.setUpdatedAt(now);
                paperDocMapper.updateById(doc);
            }
        }

        int clampedLastPage = (lastPage != null && lastPage >= 1) ? lastPage : 1;
        if (totalPages != null && totalPages > 0 && clampedLastPage > totalPages) {
            clampedLastPage = totalPages;
        }
        String effectiveStatus = resolveEffectiveReadingStatus(rel);
        rel.setLastPage(clampedLastPage);
        rel.setLastOpenedAt(now);
        rel.setUpdatedAt(now);
        if (STATUS_LIBRARY.equals(effectiveStatus)) {
            rel.setReadingStatus(STATUS_READING);
            rel.setIsCompleted(false);
            rel.setCompletedAt(null);
            userPaperRelMapper.updateById(rel);
            evictExcessReadingPapers(userId, Collections.singleton(paperId));
        } else {
            userPaperRelMapper.updateById(rel);
        }

        Map<String, Object> result = new HashMap<>();
        result.put("paper_id", paperId);
        result.put("last_page", clampedLastPage);
        result.put("total_pages", resolvedTotalPages);
        result.put("reading_status", resolveEffectiveReadingStatus(rel));
        return result;
    }

    public List<Map<String, Object>> getPaperToc(Long userId, String paperId) {
        PaperDoc doc = assertPaperExists(paperId);
        UserPaperRel rel = requireUserPaperRel(userId, paperId);
        markPaperOpened(userId, rel);
        if (!"READY".equalsIgnoreCase(doc.getParseStatus())) {
            return Collections.emptyList();
        }
        // 打开阅读器（同时覆盖 READING 与 COMPLETED 复习）时按需静默触发单篇增强，不受 auto_enrich_on_shelf 限制
        if (BackgroundEnrichService.isEnrichEligible(doc.getEnrichStatus())) {
            triggerBackgroundEnrichIfNeeded(userId, paperId, false);
        }
        return pythonAiClient.getPaperToc(paperId);
    }

    private void triggerBackgroundEnrichIfNeeded(Long userId, String paperId, boolean requireAutoEnrichOnShelf) {
        if (backgroundEnrichService == null || userAiConfigService == null) {
            return;
        }
        DecryptedLlmConfig llmConfig = userAiConfigService.getOptionalDecryptedConfig(userId);
        if (!isLlmConfigured(llmConfig)) {
            return;
        }
        if (requireAutoEnrichOnShelf && !llmConfig.isAutoEnrichOnShelfEnabled()) {
            return;
        }
        backgroundEnrichService.scheduleAfterCommitOrNow(
                () -> backgroundEnrichService.enqueuePaperEnrich(userId, paperId, llmConfig)
        );
    }

    public void streamPaperPdf(Long userId, String paperId, HttpServletResponse response) {
        PaperDoc doc = assertUserHasPaperDoc(userId, paperId);
        Path localPdf = resolveLocalPdfPath(doc);
        if (localPdf != null) {
            streamLocalPdfFile(localPdf, doc.getFileName(), response);
            return;
        }
        pythonAiClient.streamPaperPdf(paperId, response);
    }

    @Transactional(rollbackFor = Exception.class)
    public boolean ensurePaperBoundToUser(Long userId, String paperId) {
        return ensurePaperBoundToUser(userId, paperId, SOURCE_GROUP_IMPORT);
    }

    @Transactional(rollbackFor = Exception.class)
    public boolean ensurePaperBoundToUser(Long userId, String paperId, String sourceType) {
        assertPaperExists(paperId);
        if (findUserPaperRel(userId, paperId) != null) {
            return true;
        }
        insertNewUserPaperRel(userId, paperId, null, sourceType, LocalDateTime.now());
        return false;
    }

    private Path resolveLocalPdfPath(PaperDoc doc) {
        if (doc == null) {
            return null;
        }
        if (StringUtils.hasText(doc.getStoragePath())) {
            Path stored = Paths.get(doc.getStoragePath()).toAbsolutePath().normalize();
            if (Files.isRegularFile(stored)) {
                return stored;
            }
        }
        if (StringUtils.hasText(doc.getPaperId())
                && storageProperties != null
                && StringUtils.hasText(storageProperties.getPdfDir())) {
            Path fallback = Paths.get(storageProperties.getPdfDir())
                    .toAbsolutePath()
                    .normalize()
                    .resolve(doc.getPaperId() + ".pdf")
                    .normalize();
            if (Files.isRegularFile(fallback)) {
                return fallback;
            }
        }
        return null;
    }

    private void streamLocalPdfFile(Path localPdf, String preferredName, HttpServletResponse response) {
        String downloadName = StringUtils.hasText(preferredName)
                ? preferredName.replaceAll("[\\r\\n\"]", "_")
                : localPdf.getFileName().toString();
        try {
            long fileSize = Files.size(localPdf);
            response.setContentType(MediaType.APPLICATION_PDF_VALUE);
            response.setContentLengthLong(fileSize);
            response.setHeader(
                    HttpHeaders.CONTENT_DISPOSITION,
                    ContentDisposition.builder("inline")
                            .filename(downloadName, StandardCharsets.UTF_8)
                            .build()
                            .toString()
            );
            response.setHeader(HttpHeaders.CACHE_CONTROL, "private, max-age=3600");
            Files.copy(localPdf, response.getOutputStream());
            response.getOutputStream().flush();
        } catch (IOException ex) {
            throw new IllegalStateException("读取或输出本地 PDF 文件失败: " + ex.getMessage(), ex);
        }
    }

    public void streamPaperCrop(Long userId, String paperId, String path, HttpServletResponse response) {
        assertUserHasPaper(userId, paperId);
        if (!StringUtils.hasText(path)) {
            throw BizException.badRequest("裁图路径 path 不能为空");
        }
        String cleaned = path.trim();
        if (cleaned.startsWith("/") || cleaned.contains("\\") || cleaned.contains(":") || cleaned.contains("..")) {
            throw BizException.badRequest("非法的裁图路径参数");
        }
        pythonAiClient.streamPaperCrop(paperId, cleaned, response);
    }

    public UserPaperRel assertUserHasPaper(Long userId, String paperId) {
        assertPaperExists(paperId);
        return requireUserPaperRel(userId, paperId);
    }

    public PaperDoc assertUserHasPaperDoc(Long userId, String paperId) {
        PaperDoc doc = assertPaperExists(paperId);
        requireUserPaperRel(userId, paperId);
        return doc;
    }

    /**
     * 批量校验论文是否存在且均属于指定用户书架（2 次 IN 查询，避免 N+1）。
     *
     * @param userId   当前用户 ID
     * @param paperIds 待校验的论文 ID 集合
     * @return 以 paperId 为键的论文元数据映射
     */
    public Map<String, PaperDoc> assertUserHasPaperDocs(Long userId, Collection<String> paperIds) {
        if (paperIds == null || paperIds.isEmpty()) {
            return Collections.emptyMap();
        }
        Set<String> uniqueIds = new LinkedHashSet<>();
        for (String rawId : paperIds) {
            if (StringUtils.hasText(rawId)) {
                uniqueIds.add(rawId.trim());
            }
        }
        if (uniqueIds.isEmpty()) {
            return Collections.emptyMap();
        }

        List<PaperDoc> docs = paperDocMapper.selectList(
                Wrappers.<PaperDoc>lambdaQuery().in(PaperDoc::getPaperId, uniqueIds)
        );
        Map<String, PaperDoc> docMap = new HashMap<>();
        if (docs != null) {
            for (PaperDoc doc : docs) {
                docMap.put(doc.getPaperId(), doc);
            }
        }
        for (String paperId : uniqueIds) {
            if (!docMap.containsKey(paperId)) {
                throw BizException.notFound("论文不存在: " + paperId);
            }
        }

        List<UserPaperRel> rels = userPaperRelMapper.selectList(
                Wrappers.<UserPaperRel>lambdaQuery()
                        .eq(UserPaperRel::getUserId, userId)
                        .in(UserPaperRel::getPaperId, uniqueIds)
        );
        Set<String> ownedIds = new HashSet<>();
        if (rels != null) {
            for (UserPaperRel rel : rels) {
                ownedIds.add(rel.getPaperId());
            }
        }
        for (String paperId : uniqueIds) {
            if (!ownedIds.contains(paperId)) {
                throw BizException.forbidden("当前用户未拥有该论文的访问权限: " + paperId);
            }
        }
        return docMap;
    }

    private PaperDoc assertPaperExists(String paperId) {
        PaperDoc doc = paperDocMapper.selectOne(
                Wrappers.<PaperDoc>lambdaQuery().eq(PaperDoc::getPaperId, paperId)
        );
        if (doc == null) {
            throw BizException.notFound("论文不存在: " + paperId);
        }
        return doc;
    }

    private UserPaperRel requireUserPaperRel(Long userId, String paperId) {
        UserPaperRel rel = userPaperRelMapper.selectOne(
                Wrappers.<UserPaperRel>lambdaQuery()
                        .eq(UserPaperRel::getUserId, userId)
                        .eq(UserPaperRel::getPaperId, paperId)
        );
        if (rel == null) {
            throw BizException.forbidden("当前用户未拥有该论文的访问权限: " + paperId);
        }
        return rel;
    }

    private UserPaperRel findUserPaperRel(Long userId, String paperId) {
        return userPaperRelMapper.selectOne(
                Wrappers.<UserPaperRel>lambdaQuery()
                        .eq(UserPaperRel::getUserId, userId)
                        .eq(UserPaperRel::getPaperId, paperId)
        );
    }

    private UserPaperRel ensureUserPaperRel(Long userId, String paperId, String aliasTitle, LocalDateTime now) {
        UserPaperRel rel = findUserPaperRel(userId, paperId);
        if (rel != null) {
            if (StringUtils.hasText(aliasTitle) && !aliasTitle.equals(rel.getAliasTitle())) {
                rel.setAliasTitle(aliasTitle);
                rel.setUpdatedAt(now);
                userPaperRelMapper.updateById(rel);
            }
            return rel;
        }
        return insertNewUserPaperRel(userId, paperId, aliasTitle, SOURCE_UPLOAD, now);
    }

    private UserPaperRel insertNewUserPaperRel(Long userId,
                                               String paperId,
                                               String aliasTitle,
                                               String sourceType,
                                               LocalDateTime now) {
        String resolvedSource = SOURCE_GROUP_IMPORT.equalsIgnoreCase(sourceType)
                ? SOURCE_GROUP_IMPORT
                : SOURCE_UPLOAD;
        String initialStatus;
        LocalDateTime initialLastOpenedAt = null;
        if (SOURCE_GROUP_IMPORT.equals(resolvedSource)) {
            initialStatus = STATUS_LIBRARY;
        } else {
            int currentReading = countUserReadingPapers(userId);
            if (currentReading < READING_SHELF_LIMIT) {
                initialStatus = STATUS_READING;
                initialLastOpenedAt = now;
            } else {
                initialStatus = STATUS_LIBRARY;
            }
        }

        UserPaperRel rel = new UserPaperRel();
        rel.setUserId(userId);
        rel.setPaperId(paperId);
        rel.setAliasTitle(aliasTitle);
        rel.setLastPage(1);
        rel.setReadingStatus(initialStatus);
        rel.setSourceType(resolvedSource);
        rel.setIsCompleted(false);
        rel.setCompletedAt(null);
        rel.setLastOpenedAt(initialLastOpenedAt);
        rel.setCreatedAt(now);
        rel.setUpdatedAt(now);
        userPaperRelMapper.insert(rel);
        return rel;
    }

    /**
     * 打开阅读器时记录访问时间：若原处于 LIBRARY 则自动晋升至 READING（超 9 篇按 LRU 温和移回）；
     * 已读完 COMPLETED 复习时仅刷新 last_opened_at，不撤销已读完标记。
     */
    private void markPaperOpened(Long userId, UserPaperRel rel) {
        if (rel == null || rel.getId() == null) {
            return;
        }
        LocalDateTime now = LocalDateTime.now();
        String effectiveStatus = resolveEffectiveReadingStatus(rel);
        if (STATUS_LIBRARY.equals(effectiveStatus)) {
            promoteToReadingWithLimit(userId, rel, now);
        } else {
            userPaperRelMapper.update(null, Wrappers.<UserPaperRel>lambdaUpdate()
                    .eq(UserPaperRel::getId, rel.getId())
                    .set(UserPaperRel::getLastOpenedAt, now));
            rel.setLastOpenedAt(now);
        }
    }

    /**
     * 将目标论文置为 READING 并刷新 last_opened_at；若超过 9 篇上限，按 COALESCE(last_opened_at, updated_at) ASC
     * 将最久未打开的超额记录温和移回 LIBRARY（绝不删除论文或合集/标签关联）。
     */
    private List<String> promoteToReadingWithLimit(Long userId, UserPaperRel targetRel, LocalDateTime now) {
        userPaperRelMapper.update(null, Wrappers.<UserPaperRel>lambdaUpdate()
                .eq(UserPaperRel::getId, targetRel.getId())
                .set(UserPaperRel::getReadingStatus, STATUS_READING)
                .set(UserPaperRel::getIsCompleted, false)
                .set(UserPaperRel::getCompletedAt, null)
                .set(UserPaperRel::getLastOpenedAt, now)
                .set(UserPaperRel::getUpdatedAt, now));
        targetRel.setReadingStatus(STATUS_READING);
        targetRel.setIsCompleted(false);
        targetRel.setCompletedAt(null);
        targetRel.setLastOpenedAt(now);
        targetRel.setUpdatedAt(now);
        return evictExcessReadingPapers(userId, Collections.singleton(targetRel.getPaperId()));
    }

    private List<String> evictExcessReadingPapers(Long userId, Set<String> protectedPaperIds) {
        List<UserPaperRel> readingRels = userPaperRelMapper.selectList(
                Wrappers.<UserPaperRel>lambdaQuery()
                        .eq(UserPaperRel::getUserId, userId)
                        .eq(UserPaperRel::getReadingStatus, STATUS_READING)
        );
        if (readingRels == null || readingRels.size() <= READING_SHELF_LIMIT) {
            return Collections.emptyList();
        }
        Set<String> protectedSet = protectedPaperIds != null ? protectedPaperIds : Collections.emptySet();
        List<UserPaperRel> sorted = new ArrayList<>(readingRels);
        sorted.sort(Comparator
                .comparing((UserPaperRel r) -> r.getLastOpenedAt() != null ? r.getLastOpenedAt() : r.getUpdatedAt(),
                        Comparator.nullsFirst(Comparator.naturalOrder()))
                .thenComparing(r -> protectedSet.contains(r.getPaperId()) ? 1 : 0)
                .thenComparing(UserPaperRel::getId, Comparator.nullsFirst(Comparator.naturalOrder())));

        int evictCount = sorted.size() - READING_SHELF_LIMIT;
        List<Long> evictIds = new ArrayList<>(evictCount);
        List<String> demotedPaperIds = new ArrayList<>(evictCount);
        for (int i = 0; i < evictCount; i++) {
            UserPaperRel victim = sorted.get(i);
            if (victim.getId() != null) {
                evictIds.add(victim.getId());
            }
            if (victim.getPaperId() != null) {
                demotedPaperIds.add(victim.getPaperId());
            }
        }
        if (!evictIds.isEmpty()) {
            userPaperRelMapper.update(null, Wrappers.<UserPaperRel>lambdaUpdate()
                    .in(UserPaperRel::getId, evictIds)
                    .set(UserPaperRel::getReadingStatus, STATUS_LIBRARY));
        }
        return demotedPaperIds;
    }

    private String resolveEffectiveReadingStatus(UserPaperRel rel) {
        if (rel != null && StringUtils.hasText(rel.getReadingStatus())) {
            return rel.getReadingStatus().trim().toUpperCase(Locale.ROOT);
        }
        if (rel != null && Boolean.TRUE.equals(rel.getIsCompleted())) {
            return STATUS_COMPLETED;
        }
        return STATUS_LIBRARY;
    }

    private Map<String, List<Long>> loadCollectionIdsMap(Long userId, List<String> paperIds) {
        if (userCollectionPaperRelMapper == null || paperIds == null || paperIds.isEmpty()) {
            return Collections.emptyMap();
        }
        List<UserCollectionPaperRel> rows = userCollectionPaperRelMapper.selectList(
                Wrappers.<UserCollectionPaperRel>lambdaQuery()
                        .eq(UserCollectionPaperRel::getUserId, userId)
                        .in(UserCollectionPaperRel::getPaperId, paperIds)
        );
        if (rows == null || rows.isEmpty()) {
            return Collections.emptyMap();
        }
        Map<String, List<Long>> map = new HashMap<>();
        for (UserCollectionPaperRel row : rows) {
            if (row.getPaperId() != null && row.getCollectionId() != null) {
                map.computeIfAbsent(row.getPaperId(), k -> new ArrayList<>()).add(row.getCollectionId());
            }
        }
        return map;
    }

    private Map<String, List<Long>> loadTagIdsMap(Long userId, List<String> paperIds) {
        if (userPaperTagRelMapper == null || paperIds == null || paperIds.isEmpty()) {
            return Collections.emptyMap();
        }
        List<UserPaperTagRel> rows = userPaperTagRelMapper.selectList(
                Wrappers.<UserPaperTagRel>lambdaQuery()
                        .eq(UserPaperTagRel::getUserId, userId)
                        .in(UserPaperTagRel::getPaperId, paperIds)
        );
        if (rows == null || rows.isEmpty()) {
            return Collections.emptyMap();
        }
        Map<String, List<Long>> map = new HashMap<>();
        for (UserPaperTagRel row : rows) {
            if (row.getPaperId() != null && row.getTagId() != null) {
                map.computeIfAbsent(row.getPaperId(), k -> new ArrayList<>()).add(row.getTagId());
            }
        }
        return map;
    }

    private PaperShelfItemResp buildSingleShelfItem(Long userId, UserPaperRel rel, PaperDoc doc) {
        String paperId = rel.getPaperId();
        List<UserAnnotationAcl> acls = userAnnotationAclMapper.selectList(
                Wrappers.<UserAnnotationAcl>lambdaQuery()
                        .eq(UserAnnotationAcl::getUserId, userId)
                        .eq(UserAnnotationAcl::getPaperId, paperId)
        );
        long threadCount = acls != null ? acls.size() : 0L;
        long annCount = acls != null
                ? acls.stream().filter(a -> StringUtils.hasText(a.getAnnotationId())).count()
                : 0L;
        List<String> singleList = Collections.singletonList(paperId);
        List<Long> colIds = loadCollectionIdsMap(userId, singleList)
                .getOrDefault(paperId, Collections.emptyList());
        List<Long> tagIds = loadTagIdsMap(userId, singleList)
                .getOrDefault(paperId, Collections.emptyList());
        return buildShelfItem(rel, doc, annCount, threadCount, colIds, tagIds);
    }

    private String sanitizePdfFilename(String rawFilename) {
        String name = StringUtils.hasText(rawFilename)
                ? Paths.get(rawFilename.replace("\\", "/")).getFileName().toString().trim()
                : "";
        if (!StringUtils.hasText(name) || !name.toLowerCase(Locale.ROOT).endsWith(".pdf")) {
            throw BizException.badRequest("仅支持上传 .pdf 格式文件");
        }
        return truncate(name, 255);
    }

    private boolean hasPdfMagicHeader(byte[] bytes) {
        return bytes != null
                && bytes.length >= 5
                && bytes[0] == '%'
                && bytes[1] == 'P'
                && bytes[2] == 'D'
                && bytes[3] == 'F'
                && bytes[4] == '-';
    }

    private String stripPdfExtension(String fileName) {
        if (fileName.toLowerCase(Locale.ROOT).endsWith(".pdf") && fileName.length() > 4) {
            return fileName.substring(0, fileName.length() - 4);
        }
        return fileName;
    }

    private Path writePdfToStorage(String paperId, byte[] bytes) {
        try {
            Path baseDir = Paths.get(storageProperties.getPdfDir()).toAbsolutePath().normalize();
            Files.createDirectories(baseDir);
            Path targetPath = baseDir.resolve(paperId + ".pdf").normalize();
            if (!targetPath.startsWith(baseDir)) {
                throw BizException.badRequest("非法的存储路径");
            }
            Files.write(targetPath, bytes);
            return targetPath;
        } catch (IOException ex) {
            throw new IllegalStateException("保存上传 PDF 文件失败: " + ex.getMessage(), ex);
        }
    }

    private PaperShelfItemResp buildShelfItem(UserPaperRel rel,
                                              PaperDoc doc,
                                              long annotationCount,
                                              long threadCount,
                                              List<Long> collectionIds,
                                              List<Long> tagIds) {
        String originalTitle = doc != null ? doc.getTitle() : rel.getPaperId();
        String aliasTitle = StringUtils.hasText(rel.getAliasTitle()) ? rel.getAliasTitle() : null;
        String displayTitle = aliasTitle != null ? aliasTitle : originalTitle;
        String readingStatus = resolveEffectiveReadingStatus(rel);
        String sourceType = StringUtils.hasText(rel.getSourceType())
                ? rel.getSourceType().trim().toUpperCase(Locale.ROOT)
                : SOURCE_UPLOAD;
        boolean isCompleted = STATUS_COMPLETED.equals(readingStatus) || Boolean.TRUE.equals(rel.getIsCompleted());
        return PaperShelfItemResp.builder()
                .paperId(rel.getPaperId())
                .title(displayTitle)
                .originalTitle(originalTitle)
                .aliasTitle(aliasTitle)
                .fileName(doc != null ? doc.getFileName() : rel.getPaperId() + ".pdf")
                .fileSizeBytes(doc != null && doc.getFileSizeBytes() != null ? doc.getFileSizeBytes() : 0L)
                .totalPages(doc != null && doc.getTotalPages() != null ? doc.getTotalPages() : 0)
                .parseStatus(doc != null ? doc.getParseStatus() : "READY")
                .errorMessage(doc != null ? doc.getErrorMessage() : null)
                .lastPage(rel.getLastPage() != null ? rel.getLastPage() : 1)
                .readingStatus(readingStatus)
                .sourceType(sourceType)
                .lastOpenedAt(rel.getLastOpenedAt())
                .collectionIds(collectionIds != null ? collectionIds : Collections.emptyList())
                .tagIds(tagIds != null ? tagIds : Collections.emptyList())
                .isCompleted(isCompleted)
                .completedAt(rel.getCompletedAt())
                .annotationCount(annotationCount)
                .threadCount(threadCount)
                .createdAt(rel.getCreatedAt())
                .updatedAt(rel.getUpdatedAt())
                .build();
    }

    private String truncate(String val, int maxLen) {
        if (val == null) {
            return null;
        }
        return val.length() <= maxLen ? val : val.substring(0, maxLen);
    }
}

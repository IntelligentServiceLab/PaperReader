package com.workbench.service;

import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.workbench.client.PythonAiClient;
import com.workbench.common.BizException;
import com.workbench.dto.DecryptedLlmConfig;
import com.workbench.dto.PythonIngestResponse;
import com.workbench.dto.PythonJobStatusResponse;
import com.workbench.entity.PaperDoc;
import com.workbench.entity.UserPaperRel;
import com.workbench.mapper.PaperDocMapper;
import com.workbench.mapper.UserPaperRelMapper;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Lazy;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.util.StringUtils;

import javax.annotation.PreDestroy;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;

/**
 * 论文图表视觉增强后台静默调度服务（单线程守护队列，适配 2C2G）：
 * 1. 事务提交后再投递（afterCommit），后台回写全程仅定向列更新 enrich_*，绝不碰 parse_status；
 * 2. 按 paperId 去重防并发互撞；
 * 3. 确定纯文本黑名单 + 运行时 vision_unsupported 记忆（nonVisionModels）+ 10 分钟同模型冷却。
 */
@Slf4j
@Service
public class BackgroundEnrichService {

    public static final String ENRICH_PENDING = "PENDING";
    public static final String ENRICH_RUNNING = "RUNNING";
    public static final String ENRICH_PARTIAL = "PARTIAL";
    public static final String ENRICH_DONE = "DONE";

    private static final Duration DEFAULT_COOLDOWN = Duration.ofMinutes(10);
    private static final long DEFAULT_POLL_INTERVAL_MS = 3000L;
    private static final long DEFAULT_MAX_POLL_DURATION_MS = 10 * 60 * 1000L;

    private final PaperDocMapper paperDocMapper;
    private final UserPaperRelMapper userPaperRelMapper;
    private final PythonAiClient pythonAiClient;
    private final UserAiConfigService userAiConfigService;
    private final ExecutorService executor;
    private final long pollIntervalMs;
    private final long maxPollDurationMs;
    private final Duration failureCooldown;

    private final ConcurrentHashMap<String, Boolean> queuedPapers = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, Instant> failureCooldowns = new ConcurrentHashMap<>();
    private final Set<String> nonVisionModels = ConcurrentHashMap.newKeySet();

    @Autowired
    public BackgroundEnrichService(PaperDocMapper paperDocMapper,
                                   UserPaperRelMapper userPaperRelMapper,
                                   PythonAiClient pythonAiClient,
                                   @Lazy UserAiConfigService userAiConfigService) {
        this(
                paperDocMapper,
                userPaperRelMapper,
                pythonAiClient,
                userAiConfigService,
                Executors.newSingleThreadExecutor(r -> {
                    Thread t = new Thread(r, "bg-paper-enrich");
                    t.setDaemon(true);
                    return t;
                }),
                DEFAULT_POLL_INTERVAL_MS,
                DEFAULT_MAX_POLL_DURATION_MS,
                DEFAULT_COOLDOWN
        );
    }

    BackgroundEnrichService(PaperDocMapper paperDocMapper,
                            UserPaperRelMapper userPaperRelMapper,
                            PythonAiClient pythonAiClient,
                            UserAiConfigService userAiConfigService,
                            ExecutorService executor,
                            long pollIntervalMs,
                            long maxPollDurationMs,
                            Duration failureCooldown) {
        this.paperDocMapper = paperDocMapper;
        this.userPaperRelMapper = userPaperRelMapper;
        this.pythonAiClient = pythonAiClient;
        this.userAiConfigService = userAiConfigService;
        this.executor = executor;
        this.pollIntervalMs = Math.max(0L, pollIntervalMs);
        this.maxPollDurationMs = Math.max(100L, maxPollDurationMs);
        this.failureCooldown = failureCooldown != null ? failureCooldown : DEFAULT_COOLDOWN;
    }

    @PreDestroy
    public void shutdown() {
        executor.shutdownNow();
    }

    /**
     * 若当前存在活跃 Spring 事务，则在事务提交后执行；否则立即执行。
     */
    public void scheduleAfterCommitOrNow(Runnable task) {
        if (task == null) {
            return;
        }
        if (TransactionSynchronizationManager.isActualTransactionActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    task.run();
                }
            });
        } else {
            task.run();
        }
    }

    /**
     * 清理指定用户的失败冷却缓存与运行时纯文本拒收记忆（换模型/Key 时调用）。
     */
    public void clearUserModelCaches(Long userId) {
        if (userId == null) {
            return;
        }
        String prefix = userId + ":";
        failureCooldowns.keySet().removeIf(k -> k.startsWith(prefix));
        nonVisionModels.removeIf(k -> k.startsWith(prefix));
    }

    /**
     * 校验论文归属权与状态后，仅对单篇 activePaperId 尝试静默补跑（阅读器内保存 AI 配置时调用）。
     */
    public void enqueueOwnedPaperIfEligible(Long userId, String paperId, DecryptedLlmConfig llmConfig) {
        if (userId == null || !StringUtils.hasText(paperId) || !isLlmConfigComplete(llmConfig)) {
            return;
        }
        String cleanedId = paperId.trim();
        UserPaperRel rel = userPaperRelMapper.selectOne(
                Wrappers.<UserPaperRel>lambdaQuery()
                        .eq(UserPaperRel::getUserId, userId)
                        .eq(UserPaperRel::getPaperId, cleanedId)
        );
        if (rel == null) {
            return;
        }
        PaperDoc doc = paperDocMapper.selectOne(
                Wrappers.<PaperDoc>lambdaQuery().eq(PaperDoc::getPaperId, cleanedId)
        );
        if (doc == null || !"READY".equalsIgnoreCase(doc.getParseStatus()) || !isEnrichEligible(doc.getEnrichStatus())) {
            return;
        }
        enqueuePaperEnrich(userId, cleanedId, llmConfig);
    }

    /**
     * 静默投递单篇论文的后台图表语义增强任务。
     */
    public void enqueuePaperEnrich(Long userId, String paperId, DecryptedLlmConfig llmConfig) {
        if (userId == null || !StringUtils.hasText(paperId) || !isLlmConfigComplete(llmConfig)) {
            return;
        }
        String cleanedId = paperId.trim();
        if (userAiConfigService != null && userAiConfigService.isKnownTextOnlyModel(llmConfig.getModelName())) {
            log.debug("Skip background enrich for paper {} because model {} is known text-only",
                    cleanedId, llmConfig.getModelName());
            return;
        }

        String fp = modelFingerprint(llmConfig);
        String nonVisionKey = userId + ":" + fp;
        if (nonVisionModels.contains(nonVisionKey)) {
            log.debug("Skip background enrich for paper {} due to cached vision_unsupported for user {}",
                    cleanedId, userId);
            return;
        }

        String cooldownKey = userId + ":" + cleanedId + ":" + fp;
        Instant cooldownUntil = failureCooldowns.get(cooldownKey);
        if (cooldownUntil != null) {
            if (Instant.now().isBefore(cooldownUntil)) {
                log.debug("Skip background enrich for paper {} due to failure cooldown", cleanedId);
                return;
            }
            failureCooldowns.remove(cooldownKey, cooldownUntil);
        }

        if (queuedPapers.putIfAbsent(cleanedId, Boolean.TRUE) != null) {
            return;
        }

        try {
            executor.submit(() -> runPaperEnrich(userId, cleanedId, llmConfig, fp));
        } catch (RejectedExecutionException ex) {
            queuedPapers.remove(cleanedId);
            log.debug("Background enrich executor rejected paper {}: {}", cleanedId, ex.getMessage());
        }
    }

    private void runPaperEnrich(Long userId, String paperId, DecryptedLlmConfig llmConfig, String fp) {
        String originalStatus = ENRICH_PENDING;
        boolean markedRunning = false;
        try {
            PaperDoc doc = paperDocMapper.selectOne(
                    Wrappers.<PaperDoc>lambdaQuery().eq(PaperDoc::getPaperId, paperId)
            );
            if (doc == null || !"READY".equalsIgnoreCase(doc.getParseStatus())) {
                return;
            }
            if (!isEnrichEligible(doc.getEnrichStatus())) {
                return;
            }
            originalStatus = resolveFallbackStatus(doc.getEnrichStatus());

            updateEnrichColumns(paperId, ENRICH_RUNNING, false, null, false, null);
            markedRunning = true;

            PythonIngestResponse ingestResp = pythonAiClient.retryEnrichPaper(paperId, llmConfig);
            if (ingestResp == null || !StringUtils.hasText(ingestResp.getJobId())) {
                updateEnrichColumns(paperId, originalStatus, false, null, true, null);
                recordCooldown(userId, paperId, fp);
                return;
            }
            String jobId = ingestResp.getJobId().trim();
            updateEnrichColumns(paperId, ENRICH_RUNNING, false, null, true, jobId);

            long deadlineNanos = System.nanoTime() + maxPollDurationMs * 1_000_000L;
            while (true) {
                if (pollIntervalMs > 0) {
                    try {
                        Thread.sleep(pollIntervalMs);
                    } catch (InterruptedException ie) {
                        Thread.currentThread().interrupt();
                        updateEnrichColumns(paperId, originalStatus, false, null, true, null);
                        return;
                    }
                }

                PythonJobStatusResponse job = pythonAiClient.getJobStatus(jobId);
                if (job == null) {
                    updateEnrichColumns(paperId, originalStatus, false, null, true, null);
                    recordCooldown(userId, paperId, fp);
                    return;
                }

                String status = job.getStatus() != null ? job.getStatus().trim().toLowerCase(Locale.ROOT) : "";
                if ("completed".equals(status)) {
                    boolean hasWarning = StringUtils.hasText(job.getWarning());
                    boolean hasPending = job.getPendingEnrichCount() != null && job.getPendingEnrichCount() > 0;
                    if (!hasWarning && !hasPending) {
                        updateEnrichColumns(paperId, ENRICH_DONE, true, null, true, null);
                    } else {
                        String warningText = hasWarning
                                ? truncate(job.getWarning().trim(), 500)
                                : "部分图表语义增强暂未完成，正文问答不受影响，后续阅读时将自动补齐。";
                        updateEnrichColumns(paperId, ENRICH_PARTIAL, true, warningText, true, null);
                        if ("vision_unsupported".equalsIgnoreCase(job.getAbortReasonCode())) {
                            nonVisionModels.add(userId + ":" + fp);
                        } else {
                            recordCooldown(userId, paperId, fp);
                        }
                    }
                    return;
                }

                if ("failed".equals(status)) {
                    updateEnrichColumns(paperId, originalStatus, false, null, true, null);
                    recordCooldown(userId, paperId, fp);
                    return;
                }

                if (System.nanoTime() >= deadlineNanos) {
                    log.warn("Background enrich polling timed out for paper {} (job={})", paperId, jobId);
                    updateEnrichColumns(paperId, originalStatus, false, null, true, null);
                    recordCooldown(userId, paperId, fp);
                    return;
                }
            }
        } catch (BizException ex) {
            log.warn("Background enrich stopped due to BizException for paper {}: {}", paperId, ex.getMessage());
            if (markedRunning) {
                updateEnrichColumns(paperId, originalStatus, false, null, true, null);
            }
            recordCooldown(userId, paperId, fp);
        } catch (RuntimeException ex) {
            log.warn("Background enrich failed unexpectedly for paper {}: {}", paperId, ex.getMessage());
            if (markedRunning) {
                updateEnrichColumns(paperId, originalStatus, false, null, true, null);
            }
            recordCooldown(userId, paperId, fp);
        } finally {
            queuedPapers.remove(paperId);
        }
    }

    private void updateEnrichColumns(String paperId,
                                     String enrichStatus,
                                     boolean updateWarning,
                                     String enrichWarning,
                                     boolean updateJobId,
                                     String enrichJobId) {
        com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper<PaperDoc> wrapper =
                Wrappers.<PaperDoc>lambdaUpdate()
                        .eq(PaperDoc::getPaperId, paperId)
                        .set(PaperDoc::getEnrichStatus, enrichStatus)
                        .set(PaperDoc::getUpdatedAt, LocalDateTime.now());
        if (updateWarning) {
            wrapper.set(PaperDoc::getEnrichWarning, enrichWarning);
        }
        if (updateJobId) {
            wrapper.set(PaperDoc::getEnrichJobId, enrichJobId);
        }
        paperDocMapper.update(null, wrapper);
    }

    private void recordCooldown(Long userId, String paperId, String fp) {
        failureCooldowns.put(userId + ":" + paperId + ":" + fp, Instant.now().plus(failureCooldown));
    }

    public static boolean isEnrichEligible(String enrichStatus) {
        if (!StringUtils.hasText(enrichStatus)) {
            return true;
        }
        String upper = enrichStatus.trim().toUpperCase(Locale.ROOT);
        return ENRICH_PENDING.equals(upper) || ENRICH_PARTIAL.equals(upper);
    }

    private static String resolveFallbackStatus(String enrichStatus) {
        if (StringUtils.hasText(enrichStatus)
                && ENRICH_PARTIAL.equalsIgnoreCase(enrichStatus.trim())) {
            return ENRICH_PARTIAL;
        }
        return ENRICH_PENDING;
    }

    private static boolean isLlmConfigComplete(DecryptedLlmConfig config) {
        return config != null
                && config.hasLlmKey()
                && StringUtils.hasText(config.getBaseUrl())
                && StringUtils.hasText(config.getModelName());
    }

    private static String modelFingerprint(DecryptedLlmConfig config) {
        String base = config.getBaseUrl() != null ? config.getBaseUrl().trim().toLowerCase(Locale.ROOT) : "";
        String model = config.getModelName() != null ? config.getModelName().trim().toLowerCase(Locale.ROOT) : "";
        return base + "|" + model;
    }

    private static String truncate(String val, int maxLen) {
        if (val == null) {
            return null;
        }
        return val.length() <= maxLen ? val : val.substring(0, maxLen);
    }
}

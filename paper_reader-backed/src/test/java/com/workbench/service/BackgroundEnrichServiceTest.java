package com.workbench.service;

import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import com.workbench.client.PythonAiClient;
import com.workbench.common.BizException;
import com.workbench.dto.DecryptedLlmConfig;
import com.workbench.dto.PythonIngestResponse;
import com.workbench.dto.PythonJobStatusResponse;
import com.workbench.entity.PaperDoc;
import com.workbench.entity.UserPaperRel;
import com.workbench.mapper.PaperDocMapper;
import com.workbench.mapper.UserPaperRelMapper;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.time.Duration;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.AbstractExecutorService;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class BackgroundEnrichServiceTest {

    @Mock
    private PaperDocMapper paperDocMapper;
    @Mock
    private UserPaperRelMapper userPaperRelMapper;
    @Mock
    private PythonAiClient pythonAiClient;
    @Mock
    private UserAiConfigService userAiConfigService;

    private BackgroundEnrichService service;

    @BeforeEach
    void setUp() {
        MapperBuilderAssistant assistant = new MapperBuilderAssistant(new MybatisConfiguration(), "");
        TableInfoHelper.initTableInfo(assistant, PaperDoc.class);
        TableInfoHelper.initTableInfo(assistant, UserPaperRel.class);

        ExecutorService directExecutor = new AbstractExecutorService() {
            private volatile boolean shutdown;

            @Override
            public void shutdown() {
                shutdown = true;
            }

            @Override
            public List<Runnable> shutdownNow() {
                shutdown = true;
                return Collections.emptyList();
            }

            @Override
            public boolean isShutdown() {
                return shutdown;
            }

            @Override
            public boolean isTerminated() {
                return shutdown;
            }

            @Override
            public boolean awaitTermination(long timeout, TimeUnit unit) {
                return true;
            }

            @Override
            public void execute(Runnable command) {
                command.run();
            }
        };

        service = new BackgroundEnrichService(
                paperDocMapper,
                userPaperRelMapper,
                pythonAiClient,
                userAiConfigService,
                directExecutor,
                0L,
                5000L,
                Duration.ofMinutes(10)
        );
    }

    private DecryptedLlmConfig config(String model) {
        return DecryptedLlmConfig.builder()
                .baseUrl("https://api.example.com/v1")
                .modelName(model)
                .apiKey("sk-test-1234")
                .autoEnrichOnShelf(true)
                .build();
    }

    private PaperDoc readyPendingDoc(String paperId) {
        PaperDoc doc = new PaperDoc();
        doc.setId(1L);
        doc.setPaperId(paperId);
        doc.setParseStatus("READY");
        doc.setEnrichStatus("PENDING");
        return doc;
    }

    @Test
    void runsTargetedColumnUpdatesFromRunningToDoneWithoutTouchingParseStatus() {
        DecryptedLlmConfig cfg = config("qwen3-vl-plus");
        when(userAiConfigService.isKnownTextOnlyModel("qwen3-vl-plus")).thenReturn(false);
        when(paperDocMapper.selectOne(any())).thenReturn(readyPendingDoc("p_ok"));

        PythonIngestResponse ingest = new PythonIngestResponse();
        ingest.setJobId("job_e1");
        when(pythonAiClient.retryEnrichPaper("p_ok", cfg)).thenReturn(ingest);

        PythonJobStatusResponse done = new PythonJobStatusResponse();
        done.setStatus("completed");
        done.setPendingEnrichCount(0);
        when(pythonAiClient.getJobStatus("job_e1")).thenReturn(done);

        service.enqueuePaperEnrich(10L, "p_ok", cfg);

        verify(pythonAiClient, times(1)).retryEnrichPaper("p_ok", cfg);
        // RUNNING -> 写入 enrich_job_id -> DONE，全程使用定向列 update(null, wrapper)，不调用 updateById
        verify(paperDocMapper, times(3)).update(eq(null), any());
        verify(paperDocMapper, never()).updateById(any(PaperDoc.class));
    }

    @Test
    void skipsKnownTextOnlyModelWithZeroPythonRequests() {
        DecryptedLlmConfig cfg = config("deepseek-chat");
        when(userAiConfigService.isKnownTextOnlyModel("deepseek-chat")).thenReturn(true);

        service.enqueuePaperEnrich(10L, "p_text", cfg);

        verify(pythonAiClient, never()).retryEnrichPaper(anyString(), any());
        verify(paperDocMapper, never()).update(any(), any());
    }

    @Test
    void remembersVisionUnsupportedInNonVisionModelsAndClearsOnModelChange() {
        DecryptedLlmConfig cfg = config("custom-text-model");
        when(userAiConfigService.isKnownTextOnlyModel("custom-text-model")).thenReturn(false);
        when(paperDocMapper.selectOne(any())).thenReturn(readyPendingDoc("p_nv1"), readyPendingDoc("p_nv2"));

        PythonIngestResponse ingest = new PythonIngestResponse();
        ingest.setJobId("job_nv");
        when(pythonAiClient.retryEnrichPaper(anyString(), eq(cfg))).thenReturn(ingest);

        PythonJobStatusResponse partial = new PythonJobStatusResponse();
        partial.setStatus("completed");
        partial.setWarning("模型不支持图片理解");
        partial.setAbortReasonCode("vision_unsupported");
        partial.setPendingEnrichCount(3);
        when(pythonAiClient.getJobStatus("job_nv")).thenReturn(partial);

        // 首次触发遇到 vision_unsupported -> 写入 nonVisionModels
        service.enqueuePaperEnrich(10L, "p_nv1", cfg);
        verify(pythonAiClient, times(1)).retryEnrichPaper("p_nv1", cfg);

        // 同一用户同模型对另一篇论文：0 次再撞墙
        service.enqueuePaperEnrich(10L, "p_nv2", cfg);
        verify(pythonAiClient, never()).retryEnrichPaper("p_nv2", cfg);

        // 换模型/清理缓存后即可重新触发
        service.clearUserModelCaches(10L);
        service.enqueuePaperEnrich(10L, "p_nv2", cfg);
        verify(pythonAiClient, times(1)).retryEnrichPaper("p_nv2", cfg);
    }

    @Test
    void handlesBizException404AndAppliesTenMinuteCooldownWithoutChangingReadyStatus() {
        DecryptedLlmConfig cfg = config("gpt-4o");
        PaperDoc doc = readyPendingDoc("p_404");
        when(userAiConfigService.isKnownTextOnlyModel("gpt-4o")).thenReturn(false);
        when(paperDocMapper.selectOne(any())).thenReturn(doc);
        when(pythonAiClient.retryEnrichPaper("p_404", cfg))
                .thenThrow(BizException.notFound("未找到论文"));

        service.enqueuePaperEnrich(10L, "p_404", cfg);

        assertEquals("READY", doc.getParseStatus());
        verify(paperDocMapper, never()).updateById(any(PaperDoc.class));
        verify(pythonAiClient, times(1)).retryEnrichPaper("p_404", cfg);

        // 10 分钟冷却期内再次投递静默跳过
        service.enqueuePaperEnrich(10L, "p_404", cfg);
        verify(pythonAiClient, times(1)).retryEnrichPaper("p_404", cfg);

        // 清理缓存后立即允许重试
        service.clearUserModelCaches(10L);
        service.enqueuePaperEnrich(10L, "p_404", cfg);
        verify(pythonAiClient, times(2)).retryEnrichPaper("p_404", cfg);
    }
}

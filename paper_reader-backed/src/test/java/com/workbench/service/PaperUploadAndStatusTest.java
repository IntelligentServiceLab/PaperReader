package com.workbench.service;

import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import com.workbench.client.PythonAiClient;
import com.workbench.common.BizException;
import com.workbench.common.HashUtils;
import com.workbench.config.AiProperties;
import com.workbench.config.PaperSchemaInitializer;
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
import com.workbench.entity.UserPaperRel;
import com.workbench.entity.UserPaperTagRel;
import com.workbench.mapper.PaperDocMapper;
import com.workbench.mapper.UserAnnotationAclMapper;
import com.workbench.mapper.UserCollectionPaperRelMapper;
import com.workbench.mapper.UserPaperRelMapper;
import com.workbench.mapper.UserPaperTagRelMapper;
import com.workbench.mapper.UserPdfHighlightMapper;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.mock.web.MockMultipartFile;

import javax.sql.DataSource;
import java.io.Serializable;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.time.LocalDateTime;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class PaperUploadAndStatusTest {

    @TempDir
    Path tempDir;

    @Mock
    private PaperDocMapper paperDocMapper;
    @Mock
    private UserPaperRelMapper userPaperRelMapper;
    @Mock
    private UserAnnotationAclMapper userAnnotationAclMapper;
    @Mock
    private UserPdfHighlightMapper userPdfHighlightMapper;
    @Mock
    private UserCollectionPaperRelMapper userCollectionPaperRelMapper;
    @Mock
    private UserPaperTagRelMapper userPaperTagRelMapper;
    @Mock
    private PythonAiClient pythonAiClient;
    @Mock
    private UserAiConfigService userAiConfigService;

    private AiProperties aiProperties;
    private PaperService paperService;

    @BeforeEach
    void setUp() {
        MapperBuilderAssistant assistant = new MapperBuilderAssistant(new MybatisConfiguration(), "");
        TableInfoHelper.initTableInfo(assistant, UserPaperRel.class);
        TableInfoHelper.initTableInfo(assistant, UserCollectionPaperRel.class);
        TableInfoHelper.initTableInfo(assistant, UserPaperTagRel.class);
        StorageProperties storageProperties = new StorageProperties();
        storageProperties.setPdfDir(tempDir.toString());
        aiProperties = new AiProperties();
        aiProperties.setPlatformMineruFreeLimit(3);
        paperService = new PaperService(
                paperDocMapper,
                userPaperRelMapper,
                userAnnotationAclMapper,
                userPdfHighlightMapper,
                userCollectionPaperRelMapper,
                userPaperTagRelMapper,
                pythonAiClient,
                storageProperties,
                userAiConfigService,
                aiProperties
        );
    }

    private DecryptedLlmConfig sampleLlmConfig(String mineruToken) {
        return DecryptedLlmConfig.builder()
                .providerName("openai")
                .baseUrl("https://api.openai.com/v1")
                .modelName("gpt-4o-mini")
                .apiKey("sk-user-test-key-1234")
                .mineruToken(mineruToken)
                .build();
    }

    @Test
    void rejectsNonPdfExtensionOrMissingMagicHeader() {
        MockMultipartFile txtFile = new MockMultipartFile(
                "file", "notes.txt", "text/plain", "%PDF-1.4 fake".getBytes(StandardCharsets.UTF_8));
        BizException extEx = assertThrows(BizException.class,
                () -> paperService.uploadPdf(1L, txtFile, null));
        assertEquals(400, extEx.getCode());

        MockMultipartFile spoofedPdf = new MockMultipartFile(
                "file", "evil.pdf", "application/pdf", "<html>not a pdf</html>".getBytes(StandardCharsets.UTF_8));
        BizException magicEx = assertThrows(BizException.class,
                () -> paperService.uploadPdf(1L, spoofedPdf, null));
        assertEquals(400, magicEx.getCode());

        verify(pythonAiClient, never()).ingestPaper(anyString(), anyString());
        verify(paperDocMapper, never()).insert(any(PaperDoc.class));
    }

    @Test
    void instantHitBySha256WithDifferentTitleDoesNotModifySharedDocAndUpdatesOwnAlias() {
        byte[] pdfBytes = "%PDF-1.7\n1 0 obj\n<<>>\nendobj\n".getBytes(StandardCharsets.UTF_8);
        String sha256 = HashUtils.sha256Hex(pdfBytes);

        PaperDoc existing = new PaperDoc();
        existing.setId(10L);
        existing.setPaperId("paper_existing_1");
        existing.setTitle("Shared Original Title");
        existing.setFileSha256(sha256);
        existing.setParseStatus("READY");

        // 首次由用户 B 上传同内容不同标题 -> 绑定 rel 且不改写共享 paper_doc.title
        when(paperDocMapper.selectOne(any())).thenReturn(existing);
        when(userPaperRelMapper.selectOne(any())).thenReturn(null);

        MockMultipartFile file = new MockMultipartFile(
                "file", "renamed.pdf", "application/pdf", pdfBytes);
        PaperUploadResp firstResp = paperService.uploadPdf(2L, file, "User B Alias");

        assertEquals("paper_existing_1", firstResp.getPaperId());
        assertEquals("User B Alias", firstResp.getTitle());
        assertEquals("READY", firstResp.getParseStatus());
        assertTrue(firstResp.isInstantHit());
        assertNull(firstResp.getJobId());
        assertEquals("Shared Original Title", existing.getTitle());

        verify(pythonAiClient, never()).ingestPaper(anyString(), anyString());
        verify(paperDocMapper, never()).insert(any(PaperDoc.class));
        verify(paperDocMapper, never()).updateById(any(PaperDoc.class));

        ArgumentCaptor<UserPaperRel> relCaptor = ArgumentCaptor.forClass(UserPaperRel.class);
        verify(userPaperRelMapper).insert(relCaptor.capture());
        UserPaperRel insertedRel = relCaptor.getValue();
        insertedRel.setId(22L);
        assertEquals("User B Alias", insertedRel.getAliasTitle());

        // 用户 B 再次上传同内容并显式传入新标题 -> 仅更新用户自己的 user_paper_rel.alias_title
        when(userPaperRelMapper.selectOne(any())).thenReturn(insertedRel);
        PaperUploadResp secondResp = paperService.uploadPdf(2L, file, "User B Updated Alias");
        assertEquals("User B Updated Alias", secondResp.getTitle());
        assertTrue(secondResp.isInstantHit());
        assertEquals("User B Updated Alias", insertedRel.getAliasTitle());
        assertEquals("Shared Original Title", existing.getTitle());
        verify(userPaperRelMapper).updateById(insertedRel);
        verify(paperDocMapper, never()).updateById(any(PaperDoc.class));
    }

    @Test
    void differentContentsWithSameTitleAndFilenameCreateDistinctPaperIds() {
        byte[] pdfBytesA = "%PDF-1.7\ncontent version A\n".getBytes(StandardCharsets.UTF_8);
        byte[] pdfBytesB = "%PDF-1.7\ncontent version B\n".getBytes(StandardCharsets.UTF_8);

        when(paperDocMapper.selectOne(any())).thenReturn(null);
        when(userPaperRelMapper.selectOne(any())).thenReturn(null);
        when(userAiConfigService.getOptionalDecryptedConfig(1L)).thenReturn(sampleLlmConfig(null));
        when(userAiConfigService.getOptionalDecryptedConfig(2L)).thenReturn(sampleLlmConfig(null));
        when(userAiConfigService.countPlatformMineruUsed(1L)).thenReturn(0);
        when(userAiConfigService.countPlatformMineruUsed(2L)).thenReturn(0);

        PythonIngestResponse ingestA = new PythonIngestResponse();
        ingestA.setJobId("job_a");
        ingestA.setStatus("queued");
        PythonIngestResponse ingestB = new PythonIngestResponse();
        ingestB.setJobId("job_b");
        ingestB.setStatus("queued");
        when(pythonAiClient.ingestPaper(anyString(), anyString(), any())).thenReturn(ingestA, ingestB);

        MockMultipartFile fileA = new MockMultipartFile(
                "file", "same_name.pdf", "application/pdf", pdfBytesA);
        MockMultipartFile fileB = new MockMultipartFile(
                "file", "same_name.pdf", "application/pdf", pdfBytesB);

        PaperUploadResp respA = paperService.uploadPdf(1L, fileA, "Same Paper Title");
        PaperUploadResp respB = paperService.uploadPdf(2L, fileB, "Same Paper Title");

        assertNotEquals(respA.getPaperId(), respB.getPaperId());
        assertEquals("Same Paper Title", respA.getTitle());
        assertEquals("Same Paper Title", respB.getTitle());
        assertFalse(respA.isInstantHit());
        assertFalse(respB.isInstantHit());
        verify(paperDocMapper, times(2)).insert(any(PaperDoc.class));
        verify(pythonAiClient, times(2)).ingestPaper(anyString(), anyString(), any());
    }

    @Test
    void multiUserShelfIsolationBlocksUnboundUserFromAllPaperEndpoints() {
        PaperDoc doc = new PaperDoc();
        doc.setId(1L);
        doc.setPaperId("paper_private");
        doc.setParseStatus("READY");

        when(paperDocMapper.selectOne(any())).thenReturn(doc);
        // 用户 99 未绑定该论文
        when(userPaperRelMapper.selectOne(any())).thenReturn(null);

        assertEquals(403, assertThrows(BizException.class,
                () -> paperService.getPaperStatus(99L, "paper_private")).getCode());
        assertEquals(403, assertThrows(BizException.class,
                () -> paperService.updateReadingProgress(99L, "paper_private", 3)).getCode());
        assertEquals(403, assertThrows(BizException.class,
                () -> paperService.getPaperToc(99L, "paper_private")).getCode());
        assertEquals(403, assertThrows(BizException.class,
                () -> paperService.streamPaperPdf(99L, "paper_private", new MockHttpServletResponse())).getCode());
        assertEquals(403, assertThrows(BizException.class,
                () -> paperService.streamPaperCrop(99L, "paper_private", "images/a.png", new MockHttpServletResponse())).getCode());
        assertEquals(403, assertThrows(BizException.class,
                () -> paperService.removePaperFromShelf(99L, "paper_private")).getCode());
    }

    @Test
    void removePaperFromShelfOnlyRemovesCurrentUserRelAndAclWithoutAffectingOtherUser() {
        PaperDoc sharedDoc = new PaperDoc();
        sharedDoc.setId(10L);
        sharedDoc.setPaperId("paper_shared");
        sharedDoc.setParseStatus("READY");

        UserPaperRel user1Rel = new UserPaperRel();
        user1Rel.setId(101L);
        user1Rel.setUserId(1L);
        user1Rel.setPaperId("paper_shared");

        UserPaperRel user2Rel = new UserPaperRel();
        user2Rel.setId(102L);
        user2Rel.setUserId(2L);
        user2Rel.setPaperId("paper_shared");
        user2Rel.setLastPage(7);

        when(paperDocMapper.selectOne(any())).thenReturn(sharedDoc);
        when(userPaperRelMapper.selectOne(any())).thenReturn(user1Rel);

        Map<String, Object> removeResp = paperService.removePaperFromShelf(1L, "paper_shared");
        assertEquals("paper_shared", removeResp.get("paper_id"));
        assertEquals(true, removeResp.get("removed"));

        // 仅删除用户 1 的关联、标签与高亮，绝不删除共享 paper_doc
        verify(userPaperRelMapper).deleteById(101L);
        verify(userAnnotationAclMapper).delete(any());
        verify(userPdfHighlightMapper).delete(any());
        verify(userCollectionPaperRelMapper).delete(any());
        verify(userPaperTagRelMapper).delete(any());
        verify(paperDocMapper, never()).deleteById(any(Serializable.class));
        verify(paperDocMapper, never()).delete(any());

        // 用户 2 仍可正常列出与访问该论文
        when(userPaperRelMapper.selectList(any())).thenReturn(Collections.singletonList(user2Rel));
        when(paperDocMapper.selectList(any())).thenReturn(Collections.singletonList(sharedDoc));
        when(userAnnotationAclMapper.selectList(any())).thenReturn(Collections.emptyList());

        List<PaperShelfItemResp> user2Shelf = paperService.listUserPapers(2L);
        assertEquals(1, user2Shelf.size());
        assertEquals("paper_shared", user2Shelf.get(0).getPaperId());
        assertEquals(7, user2Shelf.get(0).getLastPage());
    }

    @Test
    void newPdfUploadCallsIngestAndStatusPollingAdvancesToReady() {
        byte[] pdfBytes = "%PDF-1.7\nnew content\n".getBytes(StandardCharsets.UTF_8);
        when(paperDocMapper.selectOne(any())).thenReturn(null);
        when(userPaperRelMapper.selectOne(any())).thenReturn(null);
        when(userAiConfigService.getOptionalDecryptedConfig(5L)).thenReturn(sampleLlmConfig(null));
        when(userAiConfigService.countPlatformMineruUsed(5L)).thenReturn(0);

        PythonIngestResponse ingestResp = new PythonIngestResponse();
        ingestResp.setJobId("job_abc123");
        ingestResp.setStatus("queued");
        when(pythonAiClient.ingestPaper(anyString(), anyString(), any())).thenReturn(ingestResp);

        MockMultipartFile file = new MockMultipartFile(
                "file", "attention_paper.pdf", "application/pdf", pdfBytes);
        PaperUploadResp uploadResp = paperService.uploadPdf(5L, file, null);

        assertEquals("attention_paper", uploadResp.getTitle());
        assertEquals("PROCESSING", uploadResp.getParseStatus());
        assertEquals("job_abc123", uploadResp.getJobId());
        assertFalse(uploadResp.isInstantHit());

        ArgumentCaptor<PaperDoc> docCaptor = ArgumentCaptor.forClass(PaperDoc.class);
        verify(paperDocMapper).insert(docCaptor.capture());
        PaperDoc insertedDoc = docCaptor.getValue();
        assertTrue(Files.isRegularFile(Paths.get(insertedDoc.getStoragePath())));
        assertEquals("job_abc123", insertedDoc.getIngestJobId());

        // 验证状态轮询先返回 PROCESSING，随后 Python completed 后推进为 READY
        UserPaperRel rel = new UserPaperRel();
        rel.setUserId(5L);
        rel.setPaperId(insertedDoc.getPaperId());
        rel.setLastPage(1);
        when(paperDocMapper.selectOne(any())).thenReturn(insertedDoc);
        when(userPaperRelMapper.selectOne(any())).thenReturn(rel);

        PythonJobStatusResponse runningJob = new PythonJobStatusResponse();
        runningJob.setJobId("job_abc123");
        runningJob.setStatus("running");
        runningJob.setStage("enriching");
        runningJob.setProgress(55);
        when(pythonAiClient.getJobStatus("job_abc123")).thenReturn(runningJob);

        PaperStatusResp midStatus = paperService.getPaperStatus(5L, insertedDoc.getPaperId());
        assertEquals("PROCESSING", midStatus.getParseStatus());
        assertEquals("enriching", midStatus.getStage());
        assertEquals(55, midStatus.getProgress());

        PythonJobStatusResponse doneJob = new PythonJobStatusResponse();
        doneJob.setJobId("job_abc123");
        doneJob.setStatus("completed");
        doneJob.setStage("completed");
        doneJob.setProgress(100);
        doneJob.setMineruDir("/data/mineru/paper_1");
        when(pythonAiClient.getJobStatus("job_abc123")).thenReturn(doneJob);

        PaperStatusResp finalStatus = paperService.getPaperStatus(5L, insertedDoc.getPaperId());
        assertEquals("READY", finalStatus.getParseStatus());
        assertEquals("completed", finalStatus.getStage());
        assertEquals(100, finalStatus.getProgress());
        assertEquals("READY", insertedDoc.getParseStatus());
        assertEquals("/data/mineru/paper_1", insertedDoc.getMineruDir());

        // 验证书架列表返回 parse_status
        when(userPaperRelMapper.selectList(any())).thenReturn(Collections.singletonList(rel));
        when(paperDocMapper.selectList(any())).thenReturn(Collections.singletonList(insertedDoc));
        when(userAnnotationAclMapper.selectList(any())).thenReturn(Collections.emptyList());

        List<PaperShelfItemResp> shelf = paperService.listUserPapers(5L);
        assertEquals(1, shelf.size());
        assertEquals("READY", shelf.get(0).getParseStatus());
    }

    @Test
    void renamePaperAliasSetsAndClearsAliasWithoutModifyingSharedDoc() {
        PaperDoc sharedDoc = new PaperDoc();
        sharedDoc.setId(10L);
        sharedDoc.setPaperId("paper_1");
        sharedDoc.setTitle("Shared Global Title");
        sharedDoc.setFileName("shared.pdf");
        sharedDoc.setFileSizeBytes(1024L);
        sharedDoc.setTotalPages(12);
        sharedDoc.setParseStatus("READY");

        UserPaperRel user1Rel = new UserPaperRel();
        user1Rel.setId(101L);
        user1Rel.setUserId(1L);
        user1Rel.setPaperId("paper_1");
        user1Rel.setLastPage(3);

        UserPaperRel user2Rel = new UserPaperRel();
        user2Rel.setId(102L);
        user2Rel.setUserId(2L);
        user2Rel.setPaperId("paper_1");
        user2Rel.setAliasTitle("User 2 Own Alias");

        when(paperDocMapper.selectOne(any())).thenReturn(sharedDoc);
        when(userPaperRelMapper.selectOne(any())).thenReturn(user1Rel);
        when(userAnnotationAclMapper.selectList(any())).thenReturn(Collections.emptyList());

        PaperShelfItemResp renamed = paperService.renamePaperAlias(1L, "paper_1", "  我的自定义别名  ");
        assertEquals("我的自定义别名", renamed.getTitle());
        assertEquals("我的自定义别名", renamed.getAliasTitle());
        assertEquals("Shared Global Title", renamed.getOriginalTitle());
        assertEquals("Shared Global Title", sharedDoc.getTitle());
        assertEquals("User 2 Own Alias", user2Rel.getAliasTitle());
        verify(paperDocMapper, never()).updateById(any(PaperDoc.class));

        // 传入空白恢复原标题（alias_title 显式置为 null）
        PaperShelfItemResp cleared = paperService.renamePaperAlias(1L, "paper_1", "   ");
        assertEquals("Shared Global Title", cleared.getTitle());
        assertNull(cleared.getAliasTitle());
        assertEquals("Shared Global Title", cleared.getOriginalTitle());
        verify(userPaperRelMapper, times(2)).update(eq(null), any());
    }

    @Test
    void updateReadingProgressSyncsTotalPagesAndClampsLastPage() {
        PaperDoc doc = new PaperDoc();
        doc.setId(10L);
        doc.setPaperId("paper_prog");
        doc.setTitle("Progress Paper");
        doc.setTotalPages(0);
        doc.setParseStatus("READY");

        UserPaperRel rel = new UserPaperRel();
        rel.setId(201L);
        rel.setUserId(1L);
        rel.setPaperId("paper_prog");
        rel.setLastPage(1);

        when(paperDocMapper.selectOne(any())).thenReturn(doc);
        when(userPaperRelMapper.selectOne(any())).thenReturn(rel);

        Map<String, Object> first = paperService.updateReadingProgress(1L, "paper_prog", 5, 24);
        assertEquals("paper_prog", first.get("paper_id"));
        assertEquals(5, first.get("last_page"));
        assertEquals(24, first.get("total_pages"));
        assertEquals(24, doc.getTotalPages());
        assertEquals(5, rel.getLastPage());
        verify(paperDocMapper, times(1)).updateById(doc);

        // 超出总页数时自动钳位到 total_pages
        Map<String, Object> clamped = paperService.updateReadingProgress(1L, "paper_prog", 99, 24);
        assertEquals(24, clamped.get("last_page"));
        assertEquals(24, clamped.get("total_pages"));
        assertEquals(24, rel.getLastPage());
        verify(paperDocMapper, times(1)).updateById(doc);
    }

    @Test
    void listUserPapersReturnsAliasTitleTotalPagesAndThreadCount() {
        LocalDateTime createdAt = LocalDateTime.of(2026, 11, 25, 9, 0);
        PaperDoc doc = new PaperDoc();
        doc.setId(10L);
        doc.setPaperId("paper_card");
        doc.setTitle("Original Card Title");
        doc.setFileName("card.pdf");
        doc.setFileSizeBytes(2_516_582L);
        doc.setTotalPages(18);
        doc.setParseStatus("FAILED");
        doc.setErrorMessage("MinerU timeout");

        UserPaperRel rel = new UserPaperRel();
        rel.setId(301L);
        rel.setUserId(7L);
        rel.setPaperId("paper_card");
        rel.setAliasTitle(null);
        rel.setLastPage(4);
        rel.setCreatedAt(createdAt);
        rel.setUpdatedAt(createdAt);

        UserAnnotationAcl annAcl = new UserAnnotationAcl();
        annAcl.setUserId(7L);
        annAcl.setPaperId("paper_card");
        annAcl.setThreadId("thr_1");
        annAcl.setAnnotationId("ann_1");

        UserAnnotationAcl freeThreadAcl = new UserAnnotationAcl();
        freeThreadAcl.setUserId(7L);
        freeThreadAcl.setPaperId("paper_card");
        freeThreadAcl.setThreadId("thr_2");
        freeThreadAcl.setAnnotationId(null);

        when(userPaperRelMapper.selectList(any())).thenReturn(Collections.singletonList(rel));
        when(paperDocMapper.selectList(any())).thenReturn(Collections.singletonList(doc));
        when(userAnnotationAclMapper.selectList(any())).thenReturn(Arrays.asList(annAcl, freeThreadAcl));

        List<PaperShelfItemResp> items = paperService.listUserPapers(7L);
        assertEquals(1, items.size());
        PaperShelfItemResp item = items.get(0);
        assertNull(item.getAliasTitle());
        assertEquals("Original Card Title", item.getTitle());
        assertEquals("Original Card Title", item.getOriginalTitle());
        assertEquals(18, item.getTotalPages());
        assertEquals(2_516_582L, item.getFileSizeBytes());
        assertEquals(1L, item.getAnnotationCount());
        assertEquals(2L, item.getThreadCount());
        assertEquals("FAILED", item.getParseStatus());
        assertEquals("MinerU timeout", item.getErrorMessage());
        assertNotNull(item.getCreatedAt());
        assertEquals(createdAt, item.getCreatedAt());
    }

    @Test
    @SuppressWarnings("unchecked")
    void schemaInitializerSkipsSafelyWhenNoDataSourcePresent() {
        ObjectProvider<DataSource> provider = mock(ObjectProvider.class);
        when(provider.getIfAvailable()).thenReturn(null);
        PaperSchemaInitializer initializer = new PaperSchemaInitializer(provider);
        initializer.run(null);
    }

    @Test
    void partialPatchUpdatesAliasAndCompletedIndependently() {
        PaperDoc doc = new PaperDoc();
        doc.setId(10L);
        doc.setPaperId("paper_patch");
        doc.setTitle("Original Paper");
        doc.setTotalPages(10);
        doc.setParseStatus("READY");

        UserPaperRel rel = new UserPaperRel();
        rel.setId(501L);
        rel.setUserId(1L);
        rel.setPaperId("paper_patch");
        rel.setAliasTitle("Initial Alias");
        rel.setIsCompleted(false);
        rel.setCompletedAt(null);

        when(paperDocMapper.selectOne(any())).thenReturn(doc);
        when(userPaperRelMapper.selectOne(any())).thenReturn(rel);
        when(userAnnotationAclMapper.selectList(any())).thenReturn(Collections.emptyList());

        // 1. 仅切换 is_completed = true，保留 alias_title
        UpdatePaperAliasRequest markDoneReq = new UpdatePaperAliasRequest();
        markDoneReq.setIsCompleted(true);
        PaperShelfItemResp resp1 = paperService.updatePaperMeta(1L, "paper_patch", markDoneReq);
        assertEquals("Initial Alias", resp1.getAliasTitle());
        assertEquals("Initial Alias", resp1.getTitle());
        assertEquals(true, resp1.getIsCompleted());
        assertNotNull(resp1.getCompletedAt());

        // 2. 仅修改 alias_title，保留 is_completed = true 与 completed_at
        UpdatePaperAliasRequest renameReq = new UpdatePaperAliasRequest();
        renameReq.setAliasTitle("Renamed Alias");
        PaperShelfItemResp resp2 = paperService.updatePaperMeta(1L, "paper_patch", renameReq);
        assertEquals("Renamed Alias", resp2.getAliasTitle());
        assertEquals(true, resp2.getIsCompleted());
        assertNotNull(resp2.getCompletedAt());

        // 3. 仅取消 is_completed = false，保留 alias_title 并清空 completed_at
        UpdatePaperAliasRequest unmarkReq = new UpdatePaperAliasRequest();
        unmarkReq.setIsCompleted(false);
        PaperShelfItemResp resp3 = paperService.updatePaperMeta(1L, "paper_patch", unmarkReq);
        assertEquals("Renamed Alias", resp3.getAliasTitle());
        assertEquals(false, resp3.getIsCompleted());
        assertNull(resp3.getCompletedAt());

        verify(userPaperRelMapper, times(3)).update(eq(null), any());
    }

    @Test
    void streamPaperPdfServesLocalFileDirectlyWhenProcessingAndTocReturnsEmpty() throws Exception {
        byte[] pdfBytes = "%PDF-1.7\ninstant-read-content\n".getBytes(StandardCharsets.UTF_8);
        Path localPdf = tempDir.resolve("paper_local.pdf");
        Files.write(localPdf, pdfBytes);

        PaperDoc processingDoc = new PaperDoc();
        processingDoc.setId(20L);
        processingDoc.setPaperId("paper_local");
        processingDoc.setFileName("测试论文.pdf");
        processingDoc.setStoragePath(localPdf.toString());
        processingDoc.setParseStatus("PROCESSING");

        UserPaperRel rel = new UserPaperRel();
        rel.setUserId(1L);
        rel.setPaperId("paper_local");

        when(paperDocMapper.selectOne(any())).thenReturn(processingDoc);
        when(userPaperRelMapper.selectOne(any())).thenReturn(rel);

        MockHttpServletResponse response = new MockHttpServletResponse();
        paperService.streamPaperPdf(1L, "paper_local", response);

        assertEquals("application/pdf", response.getContentType());
        assertEquals(pdfBytes.length, response.getContentLength());
        assertTrue(response.getHeader("Content-Disposition").contains("inline"));
        assertEquals("private, max-age=3600", response.getHeader("Cache-Control"));
        assertArrayEquals(pdfBytes, response.getContentAsByteArray());
        verify(pythonAiClient, never()).streamPaperPdf(anyString(), any());

        // PROCESSING 状态下 TOC 优雅降级返回空列表，不调用 Python
        List<Map<String, Object>> toc = paperService.getPaperToc(1L, "paper_local");
        assertTrue(toc.isEmpty());
        verify(pythonAiClient, never()).getPaperToc(anyString());

        // 若本地文件（含兜底目录）均不存在，则回退代理到 Python
        Files.deleteIfExists(localPdf);
        processingDoc.setStoragePath(tempDir.resolve("missing.pdf").toString());
        MockHttpServletResponse fallbackResp = new MockHttpServletResponse();
        paperService.streamPaperPdf(1L, "paper_local", fallbackResp);
        verify(pythonAiClient, times(1)).streamPaperPdf("paper_local", fallbackResp);
    }

    @Test
    void uploadWithoutLlmKeyFallsBackToLocalOnlyAndAllowsLocalPdfReading() throws Exception {
        byte[] pdfBytes = "%PDF-1.7\nlocal only paper\n".getBytes(StandardCharsets.UTF_8);
        when(paperDocMapper.selectOne(any())).thenReturn(null);
        when(userPaperRelMapper.selectOne(any())).thenReturn(null);
        when(userAiConfigService.getOptionalDecryptedConfig(1L)).thenReturn(null);

        MockMultipartFile file = new MockMultipartFile(
                "file", "local_only.pdf", "application/pdf", pdfBytes);
        PaperUploadResp resp = paperService.uploadPdf(1L, file, null);

        assertEquals("LOCAL_ONLY", resp.getParseStatus());
        assertFalse(resp.isInstantHit());
        assertNull(resp.getJobId());
        assertNull(resp.getMineruQuotaExceeded());
        verify(pythonAiClient, never()).ingestPaper(anyString(), anyString(), any());
        verify(pythonAiClient, never()).ingestPaper(anyString(), anyString());

        ArgumentCaptor<PaperDoc> docCaptor = ArgumentCaptor.forClass(PaperDoc.class);
        verify(paperDocMapper).insert(docCaptor.capture());
        PaperDoc savedDoc = docCaptor.getValue();
        assertEquals("LOCAL_ONLY", savedDoc.getParseStatus());
        assertEquals(Boolean.FALSE, savedDoc.getUsedPlatformMineru());
        assertTrue(Files.isRegularFile(Paths.get(savedDoc.getStoragePath())));

        // LOCAL_ONLY 状态下可正常直出本地 PDF 与返回空 TOC，且状态为 local_only
        UserPaperRel rel = new UserPaperRel();
        rel.setUserId(1L);
        rel.setPaperId(savedDoc.getPaperId());
        when(paperDocMapper.selectOne(any())).thenReturn(savedDoc);
        when(userPaperRelMapper.selectOne(any())).thenReturn(rel);

        MockHttpServletResponse pdfResp = new MockHttpServletResponse();
        paperService.streamPaperPdf(1L, savedDoc.getPaperId(), pdfResp);
        assertArrayEquals(pdfBytes, pdfResp.getContentAsByteArray());
        assertTrue(paperService.getPaperToc(1L, savedDoc.getPaperId()).isEmpty());
        assertEquals("local_only", paperService.getPaperStatus(1L, savedDoc.getPaperId()).getStage());
    }

    @Test
    void platformMineruQuotaAllowsThreePapersBlocksFourthAndDoesNotResetOnShelfRemoval() {
        DecryptedLlmConfig llmWithoutMineru = sampleLlmConfig(null);
        when(userAiConfigService.getOptionalDecryptedConfig(8L)).thenReturn(llmWithoutMineru);
        when(userAiConfigService.requireDecryptedLlmConfig(8L)).thenReturn(llmWithoutMineru);
        when(userPaperRelMapper.selectOne(any())).thenReturn(null);

        // 第 1~3 篇成功消耗平台免费额度
        when(userAiConfigService.countPlatformMineruUsed(8L)).thenReturn(0, 1, 2);
        PythonIngestResponse ingestResp = new PythonIngestResponse();
        ingestResp.setJobId("job_quota");
        ingestResp.setStatus("queued");
        when(pythonAiClient.ingestPaper(anyString(), anyString(), eq(llmWithoutMineru))).thenReturn(ingestResp);

        for (int i = 1; i <= 3; i++) {
            when(paperDocMapper.selectOne(any())).thenReturn(null);
            byte[] pdf = ("%PDF-1.7\npaper-" + i + "\n").getBytes(StandardCharsets.UTF_8);
            MockMultipartFile file = new MockMultipartFile("file", "p" + i + ".pdf", "application/pdf", pdf);
            PaperUploadResp r = paperService.uploadPdf(8L, file, null);
            assertEquals("PROCESSING", r.getParseStatus());
            assertNull(r.getMineruQuotaExceeded());
        }

        ArgumentCaptor<PaperDoc> docCaptor = ArgumentCaptor.forClass(PaperDoc.class);
        verify(paperDocMapper, times(3)).insert(docCaptor.capture());
        for (PaperDoc doc : docCaptor.getAllValues()) {
            assertEquals(Boolean.TRUE, doc.getUsedPlatformMineru());
        }

        // 从书架删除第 1 篇不会删除 paper_doc，额度仍为 3
        PaperDoc doc1 = docCaptor.getAllValues().get(0);
        doc1.setId(101L);
        UserPaperRel rel1 = new UserPaperRel();
        rel1.setId(201L);
        rel1.setUserId(8L);
        rel1.setPaperId(doc1.getPaperId());
        when(paperDocMapper.selectOne(any())).thenReturn(doc1);
        when(userPaperRelMapper.selectOne(any())).thenReturn(rel1);
        paperService.removePaperFromShelf(8L, doc1.getPaperId());
        verify(paperDocMapper, never()).deleteById(any(Serializable.class));

        // 第 4 篇未填个人 MinerU Token 时落盘为 LOCAL_ONLY 且标记 mineru_quota_exceeded=true
        when(paperDocMapper.selectOne(any())).thenReturn(null);
        when(userPaperRelMapper.selectOne(any())).thenReturn(null);
        when(userAiConfigService.countPlatformMineruUsed(8L)).thenReturn(3);
        byte[] pdf4 = "%PDF-1.7\npaper-4\n".getBytes(StandardCharsets.UTF_8);
        MockMultipartFile file4 = new MockMultipartFile("file", "p4.pdf", "application/pdf", pdf4);
        PaperUploadResp resp4 = paperService.uploadPdf(8L, file4, null);

        assertEquals("LOCAL_ONLY", resp4.getParseStatus());
        assertEquals(Boolean.TRUE, resp4.getMineruQuotaExceeded());
        verify(pythonAiClient, times(3)).ingestPaper(anyString(), anyString(), any());

        // 对第 4 篇调用 enable-ai 在未填 MinerU Token 时被 403 拦截
        PaperDoc doc4 = new PaperDoc();
        doc4.setId(104L);
        doc4.setPaperId(resp4.getPaperId());
        doc4.setParseStatus("LOCAL_ONLY");
        doc4.setStoragePath(tempDir.resolve(resp4.getPaperId() + ".pdf").toString());
        UserPaperRel rel4 = new UserPaperRel();
        rel4.setUserId(8L);
        rel4.setPaperId(resp4.getPaperId());
        when(paperDocMapper.selectOne(any())).thenReturn(doc4);
        when(userPaperRelMapper.selectOne(any())).thenReturn(rel4);

        BizException quotaEx = assertThrows(BizException.class,
                () -> paperService.enablePaperAi(8L, resp4.getPaperId()));
        assertEquals(403, quotaEx.getCode());
        assertTrue(quotaEx.getMessage().contains("3 篇免费公共解析额度"));

        // 全站秒传 READY 论文不受额度限制，也不消耗额度
        PaperDoc readyGlobalDoc = new PaperDoc();
        readyGlobalDoc.setId(999L);
        readyGlobalDoc.setPaperId("paper_global_ready");
        readyGlobalDoc.setTitle("Global Ready");
        readyGlobalDoc.setParseStatus("READY");
        when(paperDocMapper.selectOne(any())).thenReturn(readyGlobalDoc);
        when(userPaperRelMapper.selectOne(any())).thenReturn(null);
        PaperUploadResp instantResp = paperService.uploadPdf(8L, file4, null);
        assertTrue(instantResp.isInstantHit());
        assertEquals("READY", instantResp.getParseStatus());
    }

    @Test
    void personalMineruTokenBypassesThreePaperLimitForUploadAndEnableAi() {
        DecryptedLlmConfig fullConfig = sampleLlmConfig("mru-personal-token-5000");
        when(userAiConfigService.getOptionalDecryptedConfig(9L)).thenReturn(fullConfig);
        when(userAiConfigService.requireDecryptedLlmConfig(9L)).thenReturn(fullConfig);
        when(paperDocMapper.selectOne(any())).thenReturn(null);
        when(userPaperRelMapper.selectOne(any())).thenReturn(null);

        PythonIngestResponse ingestResp = new PythonIngestResponse();
        ingestResp.setJobId("job_personal");
        ingestResp.setStatus("queued");
        when(pythonAiClient.ingestPaper(anyString(), anyString(), eq(fullConfig))).thenReturn(ingestResp);

        byte[] pdfBytes = "%PDF-1.7\npaper-personal-mineru\n".getBytes(StandardCharsets.UTF_8);
        MockMultipartFile file = new MockMultipartFile("file", "p_personal.pdf", "application/pdf", pdfBytes);
        PaperUploadResp uploadResp = paperService.uploadPdf(9L, file, null);

        assertEquals("PROCESSING", uploadResp.getParseStatus());
        assertEquals("job_personal", uploadResp.getJobId());
        verify(userAiConfigService, never()).countPlatformMineruUsed(9L);

        ArgumentCaptor<PaperDoc> docCaptor = ArgumentCaptor.forClass(PaperDoc.class);
        verify(paperDocMapper).insert(docCaptor.capture());
        PaperDoc saved = docCaptor.getValue();
        assertEquals(Boolean.FALSE, saved.getUsedPlatformMineru());

        // 对已存在的 LOCAL_ONLY 论文调用 enable-ai 也可突破 3 篇限制
        saved.setId(55L);
        saved.setParseStatus("LOCAL_ONLY");
        saved.setIngestJobId(null);
        UserPaperRel rel = new UserPaperRel();
        rel.setUserId(9L);
        rel.setPaperId(saved.getPaperId());
        when(paperDocMapper.selectOne(any())).thenReturn(saved);
        when(userPaperRelMapper.selectOne(any())).thenReturn(rel);

        PaperStatusResp enableResp = paperService.enablePaperAi(9L, saved.getPaperId());
        assertEquals("PROCESSING", enableResp.getParseStatus());
        assertEquals(Boolean.FALSE, saved.getUsedPlatformMineru());
        verify(pythonAiClient, times(2)).ingestPaper(anyString(), anyString(), eq(fullConfig));
    }

    @Test
    void resolveLocalPdfPathFallsBackToConfiguredPdfDirAfterDirectoryMigration() throws Exception {
        byte[] pdfBytes = "%PDF-1.7\nmigrated-pdf-content\n".getBytes(StandardCharsets.UTF_8);
        String paperId = "paper_migrated_001";
        Path migratedPdf = tempDir.resolve(paperId + ".pdf");
        Files.write(migratedPdf, pdfBytes);

        PaperDoc doc = new PaperDoc();
        doc.setId(88L);
        doc.setPaperId(paperId);
        doc.setFileName("migrated.pdf");
        doc.setParseStatus("LOCAL_ONLY");
        doc.setStoragePath("C:/old-removed-location/data/pdfs/" + paperId + ".pdf");

        UserPaperRel rel = new UserPaperRel();
        rel.setUserId(1L);
        rel.setPaperId(paperId);

        when(paperDocMapper.selectOne(any())).thenReturn(doc);
        when(userPaperRelMapper.selectOne(any())).thenReturn(rel);

        // streamPaperPdf 自动回退到当前 storageProperties.getPdfDir()/paperId.pdf
        MockHttpServletResponse pdfResp = new MockHttpServletResponse();
        paperService.streamPaperPdf(1L, paperId, pdfResp);
        assertArrayEquals(pdfBytes, pdfResp.getContentAsByteArray());
        verify(pythonAiClient, never()).streamPaperPdf(anyString(), any());

        // enablePaperAi 也自动兜底解析到当前目录 PDF 并刷新 storagePath
        DecryptedLlmConfig config = sampleLlmConfig("mru-token-1");
        when(userAiConfigService.requireDecryptedLlmConfig(1L)).thenReturn(config);
        PythonIngestResponse ingestResp = new PythonIngestResponse();
        ingestResp.setJobId("job_migrated");
        when(pythonAiClient.ingestPaper(eq(paperId), eq(migratedPdf.toAbsolutePath().normalize().toString()), eq(config)))
                .thenReturn(ingestResp);

        PaperStatusResp statusResp = paperService.enablePaperAi(1L, paperId);
        assertEquals("PROCESSING", statusResp.getParseStatus());
        assertEquals(migratedPdf.toAbsolutePath().normalize().toString(), doc.getStoragePath());
    }

    @Test
    void uploadAutoFillsReadingUpToNineThenSpillsToLibraryAndGroupImportGoesToLibrary() {
        byte[] pdfBytes = "%PDF-1.7\ninstant-fill-test\n".getBytes(StandardCharsets.UTF_8);
        PaperDoc existing = new PaperDoc();
        existing.setId(50L);
        existing.setPaperId("paper_fill");
        existing.setTitle("Fill Test");
        existing.setParseStatus("READY");
        when(paperDocMapper.selectOne(any())).thenReturn(existing);
        when(userPaperRelMapper.selectOne(any())).thenReturn(null);

        // 未满 9 篇 -> 入 READING
        when(userPaperRelMapper.selectCount(any())).thenReturn(8L);
        MockMultipartFile file = new MockMultipartFile("file", "fill.pdf", "application/pdf", pdfBytes);
        paperService.uploadPdf(1L, file, null);

        // 已满 9 篇 -> 溢出入 LIBRARY
        when(userPaperRelMapper.selectCount(any())).thenReturn(9L);
        paperService.uploadPdf(2L, file, null);

        // 小组收藏 -> 强制 GROUP_IMPORT + LIBRARY
        paperService.ensurePaperBoundToUser(3L, "paper_fill", PaperService.SOURCE_GROUP_IMPORT);

        ArgumentCaptor<UserPaperRel> captor = ArgumentCaptor.forClass(UserPaperRel.class);
        verify(userPaperRelMapper, times(3)).insert(captor.capture());
        List<UserPaperRel> inserted = captor.getAllValues();

        assertEquals("READING", inserted.get(0).getReadingStatus());
        assertEquals("UPLOAD", inserted.get(0).getSourceType());
        assertNotNull(inserted.get(0).getLastOpenedAt());

        assertEquals("LIBRARY", inserted.get(1).getReadingStatus());
        assertEquals("UPLOAD", inserted.get(1).getSourceType());
        assertNull(inserted.get(1).getLastOpenedAt());

        assertEquals("LIBRARY", inserted.get(2).getReadingStatus());
        assertEquals("GROUP_IMPORT", inserted.get(2).getSourceType());
        assertNull(inserted.get(2).getLastOpenedAt());
    }

    @Test
    void openingLibraryPaperPromotesToReadingAndEvictsLeastRecentlyOpened() {
        PaperDoc targetDoc = new PaperDoc();
        targetDoc.setId(1L);
        targetDoc.setPaperId("paper_new");
        targetDoc.setTitle("New Paper");
        targetDoc.setParseStatus("READY");

        UserPaperRel targetRel = new UserPaperRel();
        targetRel.setId(100L);
        targetRel.setUserId(1L);
        targetRel.setPaperId("paper_new");
        targetRel.setReadingStatus("LIBRARY");
        targetRel.setIsCompleted(false);
        targetRel.setUpdatedAt(LocalDateTime.of(2026, 12, 1, 10, 0));

        // 构造 9 篇已在 READING 的记录，再加上刚晋升的 targetRel 共 10 篇
        List<UserPaperRel> readingList = new java.util.ArrayList<>();
        for (int i = 1; i <= 9; i++) {
            UserPaperRel r = new UserPaperRel();
            r.setId((long) i);
            r.setUserId(1L);
            r.setPaperId("paper_" + i);
            r.setReadingStatus("READING");
            r.setLastOpenedAt(i == 1
                    ? null // paper_1 使用 updated_at（最早）验证 COALESCE(last_opened_at, updated_at)
                    : LocalDateTime.of(2026, 12, 20, i, 0));
            r.setUpdatedAt(LocalDateTime.of(2026, 12, 10, i, 0));
            readingList.add(r);
        }
        readingList.add(targetRel);

        when(paperDocMapper.selectOne(any())).thenReturn(targetDoc);
        when(userPaperRelMapper.selectOne(any())).thenReturn(targetRel);
        when(userPaperRelMapper.selectList(any())).thenReturn(readingList);
        when(pythonAiClient.getPaperToc("paper_new")).thenReturn(Collections.emptyList());

        paperService.getPaperToc(1L, "paper_new");
        assertEquals("READING", targetRel.getReadingStatus());
        assertNotNull(targetRel.getLastOpenedAt());
        // 1 次更新 targetRel + 1 次淘汰最久未读 paper_1 为 LIBRARY
        verify(userPaperRelMapper, times(2)).update(eq(null), any());
    }

    @Test
    void listUserPapersPopulatesTaxonomyFieldsViaBatchInQueries() {
        PaperDoc doc = new PaperDoc();
        doc.setId(1L);
        doc.setPaperId("p_tax");
        doc.setTitle("Taxonomy Paper");
        doc.setParseStatus("READY");

        UserPaperRel rel = new UserPaperRel();
        rel.setId(11L);
        rel.setUserId(7L);
        rel.setPaperId("p_tax");
        rel.setReadingStatus("LIBRARY");
        rel.setSourceType("GROUP_IMPORT");
        rel.setIsCompleted(false);

        UserCollectionPaperRel colRel = new UserCollectionPaperRel();
        colRel.setPaperId("p_tax");
        colRel.setCollectionId(101L);
        UserPaperTagRel tagRel = new UserPaperTagRel();
        tagRel.setPaperId("p_tax");
        tagRel.setTagId(202L);

        when(userPaperRelMapper.selectList(any())).thenReturn(Collections.singletonList(rel));
        when(paperDocMapper.selectList(any())).thenReturn(Collections.singletonList(doc));
        when(userAnnotationAclMapper.selectList(any())).thenReturn(Collections.emptyList());
        when(userCollectionPaperRelMapper.selectList(any())).thenReturn(Collections.singletonList(colRel));
        when(userPaperTagRelMapper.selectList(any())).thenReturn(Collections.singletonList(tagRel));

        List<PaperShelfItemResp> list = paperService.listUserPapers(7L);
        assertEquals(1, list.size());
        PaperShelfItemResp item = list.get(0);
        assertEquals("LIBRARY", item.getReadingStatus());
        assertEquals("GROUP_IMPORT", item.getSourceType());
        assertEquals(Collections.singletonList(101L), item.getCollectionIds());
        assertEquals(Collections.singletonList(202L), item.getTagIds());
        verify(userCollectionPaperRelMapper, times(1)).selectList(any());
        verify(userPaperTagRelMapper, times(1)).selectList(any());
    }

    @Test
    void updateReadingStatusSyncsCompletedFlagBidirectionally() {
        PaperDoc doc = new PaperDoc();
        doc.setId(1L);
        doc.setPaperId("p_sync");
        doc.setTitle("Sync Paper");
        doc.setParseStatus("READY");

        UserPaperRel rel = new UserPaperRel();
        rel.setId(21L);
        rel.setUserId(1L);
        rel.setPaperId("p_sync");
        rel.setReadingStatus("READING");
        rel.setIsCompleted(false);

        when(paperDocMapper.selectOne(any())).thenReturn(doc);
        when(userPaperRelMapper.selectOne(any())).thenReturn(rel);
        when(userAnnotationAclMapper.selectList(any())).thenReturn(Collections.emptyList());

        PaperShelfItemResp done = paperService.updateReadingStatus(1L, "p_sync", "COMPLETED");
        assertEquals("COMPLETED", done.getReadingStatus());
        assertEquals(true, done.getIsCompleted());
        assertNotNull(done.getCompletedAt());

        PaperShelfItemResp backToLib = paperService.updateReadingStatus(1L, "p_sync", "LIBRARY");
        assertEquals("LIBRARY", backToLib.getReadingStatus());
        assertEquals(false, backToLib.getIsCompleted());
        assertNull(backToLib.getCompletedAt());

        PaperShelfItemResp backToRead = paperService.updateReadingStatus(1L, "p_sync", "READING");
        assertEquals("READING", backToRead.getReadingStatus());
        assertEquals(false, backToRead.getIsCompleted());
        assertNull(backToRead.getCompletedAt());

        assertEquals(400, assertThrows(BizException.class,
                () -> paperService.updateReadingStatus(1L, "p_sync", "UNKNOWN")).getCode());
    }

    @Test
    void a19StatusCompletedHandlesPendingCountZeroAndShelfPrewarmAndFailedMineruDir() {
        BackgroundEnrichService bgMock = mock(BackgroundEnrichService.class);
        org.mockito.Mockito.doAnswer(inv -> {
            ((Runnable) inv.getArgument(0)).run();
            return null;
        }).when(bgMock).scheduleAfterCommitOrNow(any(Runnable.class));
        paperService.setBackgroundEnrichService(bgMock);

        // 1) pending_enrich_count == 0 -> 直接置 DONE，不触发后台增强
        PaperDoc docZero = new PaperDoc();
        docZero.setId(1L);
        docZero.setPaperId("p_zero");
        docZero.setParseStatus("PROCESSING");
        docZero.setIngestJobId("job_zero");
        UserPaperRel relZero = new UserPaperRel();
        relZero.setId(11L);
        relZero.setUserId(5L);
        relZero.setPaperId("p_zero");
        relZero.setReadingStatus("READING");

        PythonJobStatusResponse doneZero = new PythonJobStatusResponse();
        doneZero.setStatus("completed");
        doneZero.setMineruDir("/data/mineru/p_zero");
        doneZero.setPendingEnrichCount(0);

        when(paperDocMapper.selectOne(any())).thenReturn(docZero);
        when(userPaperRelMapper.selectOne(any())).thenReturn(relZero);
        when(pythonAiClient.getJobStatus("job_zero")).thenReturn(doneZero);

        PaperStatusResp respZero = paperService.getPaperStatus(5L, "p_zero");
        assertEquals("READY", respZero.getParseStatus());
        assertEquals("DONE", docZero.getEnrichStatus());
        verify(bgMock, never()).enqueuePaperEnrich(eq(5L), eq("p_zero"), any());

        // 2) pending_enrich_count > 0 且在 READING 且开启 auto_enrich_on_shelf -> afterCommit 触发
        PaperDoc docPending = new PaperDoc();
        docPending.setId(2L);
        docPending.setPaperId("p_pending");
        docPending.setParseStatus("PROCESSING");
        docPending.setIngestJobId("job_pending");
        UserPaperRel relPending = new UserPaperRel();
        relPending.setId(12L);
        relPending.setUserId(5L);
        relPending.setPaperId("p_pending");
        relPending.setReadingStatus("READING");

        PythonJobStatusResponse donePending = new PythonJobStatusResponse();
        donePending.setStatus("completed");
        donePending.setMineruDir("/data/mineru/p_pending");
        donePending.setPendingEnrichCount(4);

        DecryptedLlmConfig autoOnCfg = DecryptedLlmConfig.builder()
                .baseUrl("https://api.example.com/v1")
                .modelName("qwen3-vl-plus")
                .apiKey("sk-key-1234")
                .autoEnrichOnShelf(true)
                .build();
        when(paperDocMapper.selectOne(any())).thenReturn(docPending);
        when(userPaperRelMapper.selectOne(any())).thenReturn(relPending);
        when(pythonAiClient.getJobStatus("job_pending")).thenReturn(donePending);
        when(userAiConfigService.getOptionalDecryptedConfig(5L)).thenReturn(autoOnCfg);

        paperService.getPaperStatus(5L, "p_pending");
        assertEquals("PENDING", docPending.getEnrichStatus());
        verify(bgMock, times(1)).enqueuePaperEnrich(5L, "p_pending", autoOnCfg);

        // 3) 失败任务原样持久化 mineru_dir（不调用 Files.isDirectory）
        PaperDoc docFailed = new PaperDoc();
        docFailed.setId(3L);
        docFailed.setPaperId("p_fail");
        docFailed.setParseStatus("PROCESSING");
        docFailed.setIngestJobId("job_fail");
        PythonJobStatusResponse failedJob = new PythonJobStatusResponse();
        failedJob.setStatus("failed");
        failedJob.setError("索引落盘失败");
        failedJob.setMineruDir("/container/mineru/p_fail");

        when(paperDocMapper.selectOne(any())).thenReturn(docFailed);
        when(pythonAiClient.getJobStatus("job_fail")).thenReturn(failedJob);

        paperService.getPaperStatus(5L, "p_fail");
        assertEquals("FAILED", docFailed.getParseStatus());
        assertEquals("/container/mineru/p_fail", docFailed.getMineruDir());
    }

    @Test
    void a19GetPaperTocAndUpdateReadingStatusTriggerEnrichWhileBatchDoesNot() {
        BackgroundEnrichService bgMock = mock(BackgroundEnrichService.class);
        org.mockito.Mockito.doAnswer(inv -> {
            ((Runnable) inv.getArgument(0)).run();
            return null;
        }).when(bgMock).scheduleAfterCommitOrNow(any(Runnable.class));
        paperService.setBackgroundEnrichService(bgMock);

        DecryptedLlmConfig autoOffCfg = DecryptedLlmConfig.builder()
                .baseUrl("https://api.example.com/v1")
                .modelName("qwen3-vl-plus")
                .apiKey("sk-key-1234")
                .autoEnrichOnShelf(false)
                .build();
        when(userAiConfigService.getOptionalDecryptedConfig(5L)).thenReturn(autoOffCfg);

        // getPaperToc 打开已完成论文复习时，即便关闭 auto_enrich_on_shelf 也必须触发单篇增强
        PaperDoc completedDoc = new PaperDoc();
        completedDoc.setId(10L);
        completedDoc.setPaperId("p_comp");
        completedDoc.setParseStatus("READY");
        completedDoc.setEnrichStatus("PENDING");
        UserPaperRel completedRel = new UserPaperRel();
        completedRel.setId(101L);
        completedRel.setUserId(5L);
        completedRel.setPaperId("p_comp");
        completedRel.setReadingStatus("COMPLETED");

        when(paperDocMapper.selectOne(any())).thenReturn(completedDoc);
        when(userPaperRelMapper.selectOne(any())).thenReturn(completedRel);
        when(pythonAiClient.getPaperToc("p_comp")).thenReturn(Collections.emptyList());

        paperService.getPaperToc(5L, "p_comp");
        verify(bgMock, times(1)).enqueuePaperEnrich(5L, "p_comp", autoOffCfg);

        // updateReadingStatus(READING) 尊重 auto_enrich_on_shelf=false -> 不触发
        when(userAnnotationAclMapper.selectList(any())).thenReturn(Collections.emptyList());
        paperService.updateReadingStatus(5L, "p_comp", "READING");
        verify(bgMock, times(1)).enqueuePaperEnrich(5L, "p_comp", autoOffCfg);

        // applyReadingStatusBatch(READING) 刻意不触发后台增强（甚至不查询 AI 配置）
        paperService.applyReadingStatusBatch(5L, Arrays.asList("p_b1", "p_b2"), "READING", LocalDateTime.now());
        verify(bgMock, never()).enqueuePaperEnrich(eq(5L), eq("p_b1"), any());
        verify(bgMock, never()).enqueuePaperEnrich(eq(5L), eq("p_b2"), any());
    }

    @Test
    void a19EnablePaperAiRecoversMineruDirSkipsQuotaAndPreservesAuditFields() {
        PaperDoc failedDoc = new PaperDoc();
        failedDoc.setId(99L);
        failedDoc.setPaperId("p_legacy_fail");
        failedDoc.setParseStatus("FAILED");
        failedDoc.setIngestJobId("job_old_fail");
        failedDoc.setMineruDir(null);
        failedDoc.setUsedPlatformMineru(true);
        failedDoc.setCreatedBy(88L);

        UserPaperRel rel = new UserPaperRel();
        rel.setId(991L);
        rel.setUserId(5L);
        rel.setPaperId("p_legacy_fail");

        DecryptedLlmConfig noMineruTokenCfg = sampleLlmConfig(null);
        PythonJobStatusResponse prevJob = new PythonJobStatusResponse();
        prevJob.setMineruDir("/container/recovered/p_legacy_fail");

        PythonIngestResponse retryResp = new PythonIngestResponse();
        retryResp.setJobId("job_retry_1");

        when(paperDocMapper.selectOne(any())).thenReturn(failedDoc);
        when(userPaperRelMapper.selectOne(any())).thenReturn(rel);
        when(userAiConfigService.requireDecryptedLlmConfig(5L)).thenReturn(noMineruTokenCfg);
        when(pythonAiClient.getJobStatus("job_old_fail")).thenReturn(prevJob);
        when(pythonAiClient.ingestPaper(
                eq("p_legacy_fail"), eq(""), eq("/container/recovered/p_legacy_fail"), eq(false), eq(noMineruTokenCfg)))
                .thenReturn(retryResp);

        PaperStatusResp resp = paperService.enablePaperAi(5L, "p_legacy_fail");
        assertEquals("PROCESSING", resp.getParseStatus());
        assertEquals("/container/recovered/p_legacy_fail", failedDoc.getMineruDir());
        // 复用 mineru_dir 免额度校验，且不重置历史 usedPlatformMineru=true 与 createdBy=88L 审计字段
        verify(userAiConfigService, never()).countPlatformMineruUsed(5L);
        assertEquals(true, failedDoc.getUsedPlatformMineru());
        assertEquals(88L, failedDoc.getCreatedBy());
        verify(pythonAiClient).ingestPaper(
                "p_legacy_fail", "", "/container/recovered/p_legacy_fail", false, noMineruTokenCfg);
    }
}

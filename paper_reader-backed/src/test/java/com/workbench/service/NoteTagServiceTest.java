package com.workbench.service;

import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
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
import com.workbench.entity.UserPaperRel;
import com.workbench.mapper.AiUsageLedgerMapper;
import com.workbench.mapper.UserAnnotationAclMapper;
import com.workbench.mapper.UserNoteTagMapper;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.time.LocalDateTime;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class NoteTagServiceTest {

    @Mock
    private UserNoteTagMapper userNoteTagMapper;
    @Mock
    private UserAnnotationAclMapper userAnnotationAclMapper;
    @Mock
    private PaperService paperService;
    @Mock
    private UserAiConfigService userAiConfigService;
    @Mock
    private PythonAiClient pythonAiClient;
    @Mock
    private AiUsageLedgerMapper aiUsageLedgerMapper;

    private NoteTagService noteTagService;

    @BeforeEach
    void setUp() {
        MapperBuilderAssistant assistant = new MapperBuilderAssistant(new MybatisConfiguration(), "");
        TableInfoHelper.initTableInfo(assistant, UserNoteTag.class);
        TableInfoHelper.initTableInfo(assistant, UserAnnotationAcl.class);
        TableInfoHelper.initTableInfo(assistant, AiUsageLedger.class);

        ObjectMapper objectMapper = new ObjectMapper();
        objectMapper.registerModule(new JavaTimeModule());
        noteTagService = new NoteTagService(
                userNoteTagMapper,
                userAnnotationAclMapper,
                paperService,
                userAiConfigService,
                pythonAiClient,
                aiUsageLedgerMapper,
                objectMapper
        );
    }

    @Test
    void createGlobalAndRegionalNotesAndBindOrClearRegion() {
        when(paperService.assertUserHasPaper(1L, "p1")).thenReturn(new UserPaperRel());
        doAnswer(inv -> {
            UserNoteTag e = inv.getArgument(0);
            e.setId(101L);
            return 1;
        }).when(userNoteTagMapper).insert(any(UserNoteTag.class));

        // 1. 创建无区域全篇主题笔记
        CreateNoteTagRequest globalReq = new CreateNoteTagRequest();
        globalReq.setTitle("全篇方法主线");
        globalReq.setContentMd("核心思路：双流融合");
        globalReq.setSourceRef(NoteTagSourceRefDto.builder().threadId("thr_1").messageId("m_1").build());
        NoteTagResp created = noteTagService.createNoteTag(1L, "p1", globalReq);
        assertEquals(101L, created.getId());
        assertNull(created.getPdfPage());
        assertNull(created.getBbox());
        assertEquals(1, created.getSourceRefs().size());
        assertEquals("thr_1", created.getSourceRefs().get(0).getThreadId());

        // 2. 后补绑定 PDF 区域
        UserNoteTag stored = new UserNoteTag();
        stored.setId(101L);
        stored.setUserId(1L);
        stored.setPaperId("p1");
        stored.setTitle("全篇方法主线");
        stored.setContentMd("核心思路：双流融合");
        when(userNoteTagMapper.selectById(101L)).thenReturn(stored);

        UpdateNoteTagRequest bindReq = new UpdateNoteTagRequest();
        bindReq.setPdfPage(3);
        bindReq.setBbox(Arrays.asList(100.0, 200.0, 600.0, 500.0));
        NoteTagResp bound = noteTagService.updateNoteTag(1L, 101L, bindReq);
        assertEquals(3, bound.getPdfPage());
        assertEquals(4, bound.getBbox().size());

        // 3. 显式解除区域绑定转为全篇主题
        UpdateNoteTagRequest clearReq = new UpdateNoteTagRequest();
        clearReq.setClearRegion(true);
        NoteTagResp cleared = noteTagService.updateNoteTag(1L, 101L, clearReq);
        assertNull(cleared.getPdfPage());
        assertNull(cleared.getBbox());

        // 4. 非法区域参数（缺失页码或 bbox 越界）返回 400
        CreateNoteTagRequest missingPage = new CreateNoteTagRequest();
        missingPage.setTitle("Bad");
        missingPage.setBbox(Arrays.asList(10.0, 20.0, 30.0, 40.0));
        assertEquals(400, assertThrows(BizException.class,
                () -> noteTagService.createNoteTag(1L, "p1", missingPage)).getCode());

        CreateNoteTagRequest badBbox = new CreateNoteTagRequest();
        badBbox.setTitle("Bad");
        badBbox.setPdfPage(2);
        badBbox.setBbox(Arrays.asList(500.0, 20.0, 400.0, 40.0));
        assertEquals(400, assertThrows(BizException.class,
                () -> noteTagService.createNoteTag(1L, "p1", badBbox)).getCode());
    }

    @Test
    void appendChecksDedupConcatAndFiftyThousandCharLimit() {
        UserNoteTag stored = new UserNoteTag();
        stored.setId(202L);
        stored.setUserId(1L);
        stored.setPaperId("p1");
        stored.setTitle("实验笔记");
        stored.setContentMd("第一段内容");
        when(userNoteTagMapper.selectById(202L)).thenReturn(stored);

        // 正常追加
        AppendNoteTagRequest addReq = new AppendNoteTagRequest();
        addReq.setIncomingContent("第二段内容");
        addReq.setSourceRef(NoteTagSourceRefDto.builder().threadId("thr_2").build());
        NoteTagResp appended = noteTagService.appendNoteTag(1L, 202L, addReq);
        assertFalse(Boolean.TRUE.equals(appended.getDuplicate()));
        assertEquals("第一段内容\n\n---\n\n第二段内容", appended.getContentMd());
        assertEquals(1, appended.getSourceRefs().size());

        // 重复追加幂等跳过
        NoteTagResp dup = noteTagService.appendNoteTag(1L, 202L, addReq);
        assertTrue(Boolean.TRUE.equals(dup.getDuplicate()));

        // 超 50,000 字拦截（使用不同内容以跳过幂等去重分支）
        StringBuilder bigA = new StringBuilder();
        StringBuilder bigB = new StringBuilder();
        for (int i = 0; i < 29000; i++) {
            bigA.append('a');
            bigB.append('b');
        }
        stored.setContentMd(bigA.toString());
        AppendNoteTagRequest overflowReq = new AppendNoteTagRequest();
        overflowReq.setIncomingContent(bigB.toString());
        BizException ex = assertThrows(BizException.class,
                () -> noteTagService.appendNoteTag(1L, 202L, overflowReq));
        assertEquals(400, ex.getCode());
    }

    @Test
    void lazyMigrationIsIdempotentAndSkipsEmptyNotes() {
        when(paperService.assertUserHasPaper(1L, "p1")).thenReturn(new UserPaperRel());

        UserAnnotationAcl withNote = new UserAnnotationAcl();
        withNote.setId(1L);
        withNote.setUserId(1L);
        withNote.setPaperId("p1");
        withNote.setThreadId("thr_old");
        withNote.setAnnotationId("ann_old_1");
        withNote.setPdfPage(2);
        withNote.setBboxJson("[100,150,700,350]");
        withNote.setTitle("旧手写标题");
        withNote.setNote("旧手写精读内容");
        withNote.setCreatedAt(LocalDateTime.now().minusDays(1));

        UserAnnotationAcl emptyNote = new UserAnnotationAcl();
        emptyNote.setId(2L);
        emptyNote.setUserId(1L);
        emptyNote.setPaperId("p1");
        emptyNote.setAnnotationId("ann_empty");
        emptyNote.setNote("   ");

        when(userAnnotationAclMapper.selectList(any())).thenReturn(Arrays.asList(withNote, emptyNote));
        // 首次查询尚未迁移，第二次查询已存在
        UserNoteTag migrated = new UserNoteTag();
        migrated.setId(301L);
        migrated.setUserId(1L);
        migrated.setPaperId("p1");
        migrated.setTitle("旧手写标题");
        migrated.setContentMd("旧手写精读内容");
        migrated.setPdfPage(2);
        migrated.setBboxJson("[100.0,150.0,700.0,350.0]");
        migrated.setSourceRefsJson("[{\"thread_id\":\"thr_old\"}]");
        migrated.setLegacyAnnotationId("ann_old_1");

        when(userNoteTagMapper.selectList(any()))
                .thenReturn(Collections.emptyList()) // 第一次查 alreadyMigrated
                .thenReturn(Collections.singletonList(migrated)) // 第一次返回列表
                .thenReturn(Collections.singletonList(migrated)) // 第二次查 alreadyMigrated
                .thenReturn(Collections.singletonList(migrated)); // 第二次返回列表

        List<NoteTagResp> first = noteTagService.listNoteTags(1L, "p1");
        List<NoteTagResp> second = noteTagService.listNoteTags(1L, "p1");

        assertEquals(1, first.size());
        assertEquals(1, second.size());
        assertEquals("ann_old_1", first.get(0).getLegacyAnnotationId());
        assertEquals("thr_old", first.get(0).getSourceRefs().get(0).getThreadId());
        // 两次 listNoteTags 总共只执行 1 次插入（空 note 绝不迁移）
        verify(userNoteTagMapper, times(1)).insert(any(UserNoteTag.class));
    }

    @Test
    void organizePreviewDoesNotModifyDbAndWritesUsageLedger() {
        when(paperService.assertUserHasPaper(1L, "p1")).thenReturn(new UserPaperRel());
        UserNoteTag target = new UserNoteTag();
        target.setId(401L);
        target.setUserId(1L);
        target.setPaperId("p1");
        target.setContentMd("原笔记 $x=1$");
        when(userNoteTagMapper.selectById(401L)).thenReturn(target);

        DecryptedLlmConfig cfg = DecryptedLlmConfig.builder()
                .apiKey("sk-test")
                .baseUrl("https://api.example/v1")
                .modelName("gpt-4o")
                .build();
        when(userAiConfigService.requireDecryptedLlmConfig(1L)).thenReturn(cfg);

        Map<String, Object> usage = new HashMap<>();
        usage.put("prompt_tokens", 100);
        usage.put("completion_tokens", 50);
        usage.put("total_tokens", 150);
        usage.put("cached_tokens", 20);
        usage.put("duration_ms", 420);
        usage.put("llm_calls", 1);
        Map<String, Object> pyResp = new HashMap<>();
        pyResp.put("organized_md", "整理后 $x=1$");
        pyResp.put("usage", usage);
        when(pythonAiClient.organizeNote(any(), eq(cfg))).thenReturn(pyResp);

        OrganizeNotePreviewRequest req = new OrganizeNotePreviewRequest();
        req.setNoteTagId(401L);
        req.setIncomingContent("新内容");
        req.setMode("preserve_math");

        Map<String, Object> resp = noteTagService.organizeNotePreview(1L, "p1", req);
        assertEquals("整理后 $x=1$", resp.get("organized_md"));
        // 严禁修改 user_note_tag
        verify(userNoteTagMapper, never()).update(any(), any());
        verify(userNoteTagMapper, never()).updateById(any(UserNoteTag.class));

        ArgumentCaptor<AiUsageLedger> ledgerCaptor = ArgumentCaptor.forClass(AiUsageLedger.class);
        verify(aiUsageLedgerMapper).insert(ledgerCaptor.capture());
        assertEquals("note_organize", ledgerCaptor.getValue().getRoute());
        assertEquals(150, ledgerCaptor.getValue().getTotalTokens());
        assertEquals("completed", ledgerCaptor.getValue().getStatus());
    }

    @Test
    void ownershipIsolationAndIndependentDeletion() {
        UserNoteTag others = new UserNoteTag();
        others.setId(501L);
        others.setUserId(99L);
        others.setPaperId("p1");
        others.setTitle("他人笔记");
        others.setContentMd("secret");
        when(userNoteTagMapper.selectById(501L)).thenReturn(others);

        assertEquals(403, assertThrows(BizException.class,
                () -> noteTagService.deleteNoteTag(1L, 501L)).getCode());
        AppendNoteTagRequest appendReq = new AppendNoteTagRequest();
        appendReq.setIncomingContent("x");
        assertEquals(403, assertThrows(BizException.class,
                () -> noteTagService.appendNoteTag(1L, 501L, appendReq)).getCode());

        // 本人删除精读笔记绝不触碰 userAnnotationAclMapper 或 pythonAiClient
        UserNoteTag mine = new UserNoteTag();
        mine.setId(502L);
        mine.setUserId(1L);
        mine.setPaperId("p1");
        when(userNoteTagMapper.selectById(502L)).thenReturn(mine);

        Map<String, Object> del = noteTagService.deleteNoteTag(1L, 502L);
        assertEquals(true, del.get("deleted"));
        verify(userNoteTagMapper).deleteById(502L);
        verify(userAnnotationAclMapper, never()).deleteById(any(java.io.Serializable.class));
        verify(pythonAiClient, never()).deleteThread(any());

        // 删除旧对话前会通过 migrateSingleLegacyAclIfNeeded 安全保底迁移
        UserAnnotationAcl legacy = new UserAnnotationAcl();
        legacy.setUserId(1L);
        legacy.setPaperId("p1");
        legacy.setThreadId("thr_del");
        legacy.setAnnotationId("ann_del");
        legacy.setNote("珍贵旧笔记");
        when(userNoteTagMapper.selectCount(any())).thenReturn(0L);
        noteTagService.migrateSingleLegacyAclIfNeeded(legacy);
        verify(userNoteTagMapper).insert(any(UserNoteTag.class));
    }

    @Test
    void updateSupportsZeroAreaPinPointAndClearRegion() {
        UserNoteTag existing = new UserNoteTag();
        existing.setId(601L);
        existing.setUserId(1L);
        existing.setPaperId("p1");
        existing.setTitle("公式笔记");
        existing.setContentMd("内容");
        existing.setPdfPage(2);
        existing.setBboxJson("[100,200,300,400]");
        when(userNoteTagMapper.selectById(601L)).thenReturn(existing);

        // 允许零面积图钉点坐标 [x, y, x, y]
        UpdateNoteTagRequest pinReq = new UpdateNoteTagRequest();
        pinReq.setPdfPage(5);
        pinReq.setBbox(Arrays.asList(240.5, 380.25, 240.5, 380.25));
        NoteTagResp pinned = noteTagService.updateNoteTag(1L, 601L, pinReq);
        assertEquals(Integer.valueOf(5), pinned.getPdfPage());
        assertEquals(Arrays.asList(240.5, 380.25, 240.5, 380.25), pinned.getBbox());

        // 非法倒序坐标依然抛出 400
        UpdateNoteTagRequest badReq = new UpdateNoteTagRequest();
        badReq.setPdfPage(5);
        badReq.setBbox(Arrays.asList(300.0, 200.0, 100.0, 400.0));
        assertEquals(400, assertThrows(BizException.class,
                () -> noteTagService.updateNoteTag(1L, 601L, badReq)).getCode());

        // clear_region=true 显式解除图钉绑定，转为全篇主题笔记
        UpdateNoteTagRequest clearReq = new UpdateNoteTagRequest();
        clearReq.setClearRegion(Boolean.TRUE);
        NoteTagResp cleared = noteTagService.updateNoteTag(1L, 601L, clearReq);
        assertNull(cleared.getPdfPage());
        assertNull(cleared.getBbox());
    }
}

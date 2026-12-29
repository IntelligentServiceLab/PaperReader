package com.workbench.service;

import com.workbench.client.PythonAiClient;
import com.workbench.common.BizException;
import com.workbench.dto.DecryptedLlmConfig;
import com.workbench.dto.UpdateAnnotationRequest;
import com.workbench.dto.UpdateThreadRequest;
import com.workbench.entity.PaperDoc;
import com.workbench.entity.UserAnnotationAcl;
import com.workbench.entity.UserPaperRel;
import com.workbench.mapper.PaperDocMapper;
import com.workbench.mapper.UserAnnotationAclMapper;
import com.workbench.mapper.UserPaperRelMapper;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.io.Serializable;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class AnnotationAclIsolationTest {

    @Mock
    private UserAnnotationAclMapper userAnnotationAclMapper;
    @Mock
    private PaperDocMapper paperDocMapper;
    @Mock
    private UserPaperRelMapper userPaperRelMapper;
    @Mock
    private PythonAiClient pythonAiClient;

    @Test
    @SuppressWarnings("unchecked")
    void listAnnotationsFiltersOutOtherUsersAnnotations() {
        PaperService paperService = new PaperService(
                paperDocMapper, userPaperRelMapper, userAnnotationAclMapper, pythonAiClient);
        AnnotationService annotationService = new AnnotationService(
                userAnnotationAclMapper, paperService, pythonAiClient);

        PaperDoc doc = new PaperDoc();
        doc.setPaperId("paper-1");
        doc.setParseStatus("READY");
        UserPaperRel rel = new UserPaperRel();
        rel.setUserId(1L);
        rel.setPaperId("paper-1");

        when(paperDocMapper.selectOne(any())).thenReturn(doc);
        when(userPaperRelMapper.selectOne(any())).thenReturn(rel);

        UserAnnotationAcl ownedAcl = new UserAnnotationAcl();
        ownedAcl.setUserId(1L);
        ownedAcl.setPaperId("paper-1");
        ownedAcl.setAnnotationId("ann_user1");
        when(userAnnotationAclMapper.selectList(any())).thenReturn(Collections.singletonList(ownedAcl));

        Map<String, Object> ann1 = new HashMap<>();
        ann1.put("annotation_id", "ann_user1");
        ann1.put("pdf_page", 2);
        Map<String, Object> ann2 = new HashMap<>();
        ann2.put("annotation_id", "ann_user2");
        ann2.put("pdf_page", 4);

        Map<String, Object> pythonResp = new HashMap<>();
        pythonResp.put("annotations", Arrays.asList(ann1, ann2));
        when(pythonAiClient.getPaperAnnotations("paper-1")).thenReturn(pythonResp);

        Map<String, Object> result = annotationService.listPaperAnnotations(1L, "paper-1");
        List<Map<String, Object>> filtered = (List<Map<String, Object>>) result.get("annotations");

        assertEquals(1, filtered.size());
        assertEquals("ann_user1", filtered.get(0).get("annotation_id"));
    }

    @Test
    void crossUserOpenAndDeleteAnnotationShouldThrow403() {
        PaperService paperService = new PaperService(
                paperDocMapper, userPaperRelMapper, userAnnotationAclMapper, pythonAiClient);
        AnnotationService annotationService = new AnnotationService(
                userAnnotationAclMapper, paperService, pythonAiClient);

        UserAnnotationAcl user1Acl = new UserAnnotationAcl();
        user1Acl.setId(99L);
        user1Acl.setUserId(1L);
        user1Acl.setPaperId("paper-1");
        user1Acl.setThreadId("thr_1");
        user1Acl.setAnnotationId("ann_1");

        when(userAnnotationAclMapper.selectOne(any())).thenReturn(user1Acl);

        BizException openEx = assertThrows(BizException.class,
                () -> annotationService.openAnnotation(2L, "ann_1"));
        assertEquals(403, openEx.getCode());

        BizException delEx = assertThrows(BizException.class,
                () -> annotationService.deleteAnnotation(2L, "ann_1"));
        assertEquals(403, delEx.getCode());

        verify(pythonAiClient, never()).deleteAnnotation(any());
        verify(userAnnotationAclMapper, never()).deleteById(any(Serializable.class));
    }

    @Test
    void ownerDeleteAnnotationCleansBothPythonAndMySqlAcl() {
        PaperService paperService = new PaperService(
                paperDocMapper, userPaperRelMapper, userAnnotationAclMapper, pythonAiClient);
        AnnotationService annotationService = new AnnotationService(
                userAnnotationAclMapper, paperService, pythonAiClient);

        UserAnnotationAcl user1Acl = new UserAnnotationAcl();
        user1Acl.setId(99L);
        user1Acl.setUserId(1L);
        user1Acl.setPaperId("paper-1");
        user1Acl.setThreadId("thr_1");
        user1Acl.setAnnotationId("ann_1");

        PaperDoc doc = new PaperDoc();
        doc.setPaperId("paper-1");
        doc.setParseStatus("READY");
        UserPaperRel rel = new UserPaperRel();
        rel.setUserId(1L);
        rel.setPaperId("paper-1");

        when(userAnnotationAclMapper.selectOne(any())).thenReturn(user1Acl);
        when(paperDocMapper.selectOne(any())).thenReturn(doc);
        when(userPaperRelMapper.selectOne(any())).thenReturn(rel);

        Map<String, Object> pyDeleted = new HashMap<>();
        pyDeleted.put("deleted", true);
        pyDeleted.put("annotation_id", "ann_1");
        when(pythonAiClient.deleteAnnotation("ann_1")).thenReturn(pyDeleted);

        Map<String, Object> res = annotationService.deleteAnnotation(1L, "ann_1");
        assertEquals(true, res.get("deleted"));
        verify(pythonAiClient).deleteAnnotation("ann_1");
        verify(userAnnotationAclMapper).deleteById(99L);
    }

    @Test
    @SuppressWarnings("unchecked")
    void patchAnnotationEnforcesOwnershipAndMergesNoteAndTitle() {
        PaperService paperService = new PaperService(
                paperDocMapper, userPaperRelMapper, userAnnotationAclMapper, pythonAiClient);
        AnnotationService annotationService = new AnnotationService(
                userAnnotationAclMapper, paperService, pythonAiClient);

        UserAnnotationAcl ownerAcl = new UserAnnotationAcl();
        ownerAcl.setId(55L);
        ownerAcl.setUserId(1L);
        ownerAcl.setPaperId("paper-1");
        ownerAcl.setThreadId("thr_1");
        ownerAcl.setAnnotationId("ann_1");
        ownerAcl.setPdfPage(2);
        ownerAcl.setTitle("原始标题");

        UpdateAnnotationRequest req = new UpdateAnnotationRequest();
        req.setTitle("自定义标题");
        req.setNote("这是用户编辑后的笔记");

        // 非本人返回 403
        when(userAnnotationAclMapper.selectOne(any())).thenReturn(ownerAcl);
        BizException forbiddenEx = assertThrows(BizException.class,
                () -> annotationService.updateAnnotation(2L, "ann_1", req));
        assertEquals(403, forbiddenEx.getCode());
        verify(userAnnotationAclMapper, never()).updateById(any(UserAnnotationAcl.class));

        // 不存在返回 404
        when(userAnnotationAclMapper.selectOne(any())).thenReturn(null);
        BizException notFoundEx = assertThrows(BizException.class,
                () -> annotationService.updateAnnotation(1L, "ann_missing", req));
        assertEquals(404, notFoundEx.getCode());

        // 本人更新成功并在 list/open 时合并 MySQL note 与 title
        PaperDoc doc = new PaperDoc();
        doc.setPaperId("paper-1");
        doc.setParseStatus("READY");
        UserPaperRel rel = new UserPaperRel();
        rel.setUserId(1L);
        rel.setPaperId("paper-1");

        when(userAnnotationAclMapper.selectOne(any())).thenReturn(ownerAcl);
        when(paperDocMapper.selectOne(any())).thenReturn(doc);
        when(userPaperRelMapper.selectOne(any())).thenReturn(rel);

        Map<String, Object> updated = annotationService.updateAnnotation(1L, "ann_1", req);
        assertEquals("自定义标题", updated.get("title"));
        assertEquals("这是用户编辑后的笔记", updated.get("note"));
        verify(userAnnotationAclMapper).updateById(ownerAcl);

        when(userAnnotationAclMapper.selectList(any())).thenReturn(Collections.singletonList(ownerAcl));
        Map<String, Object> pyAnn = new HashMap<>();
        pyAnn.put("annotation_id", "ann_1");
        pyAnn.put("note", "");
        Map<String, Object> pyListResp = new HashMap<>();
        pyListResp.put("annotations", Collections.singletonList(pyAnn));
        when(pythonAiClient.getPaperAnnotations("paper-1")).thenReturn(pyListResp);

        Map<String, Object> listResult = annotationService.listPaperAnnotations(1L, "paper-1");
        List<Map<String, Object>> anns = (List<Map<String, Object>>) listResult.get("annotations");
        assertEquals("自定义标题", anns.get(0).get("title"));
        assertEquals("这是用户编辑后的笔记", anns.get(0).get("note"));

        Map<String, Object> pyOpenResp = new HashMap<>();
        pyOpenResp.put("annotation", pyAnn);
        when(pythonAiClient.openAnnotation("ann_1")).thenReturn(pyOpenResp);
        Map<String, Object> opened = annotationService.openAnnotation(1L, "ann_1");
        Map<String, Object> openedAnn = (Map<String, Object>) opened.get("annotation");
        assertEquals("自定义标题", openedAnn.get("title"));
        assertEquals("这是用户编辑后的笔记", openedAnn.get("note"));
    }

    @Test
    @SuppressWarnings("unchecked")
    void listAnnotationsAndThreadsReturnEmptyWhenPaperNotReady() {
        PaperService paperService = new PaperService(
                paperDocMapper, userPaperRelMapper, userAnnotationAclMapper, pythonAiClient);
        AnnotationService annotationService = new AnnotationService(
                userAnnotationAclMapper, paperService, pythonAiClient);

        PaperDoc processingDoc = new PaperDoc();
        processingDoc.setPaperId("paper-proc");
        processingDoc.setParseStatus("PROCESSING");
        UserPaperRel rel = new UserPaperRel();
        rel.setUserId(1L);
        rel.setPaperId("paper-proc");

        when(paperDocMapper.selectOne(any())).thenReturn(processingDoc);
        when(userPaperRelMapper.selectOne(any())).thenReturn(rel);

        Map<String, Object> anns = annotationService.listPaperAnnotations(1L, "paper-proc");
        Map<String, Object> threads = annotationService.listPaperThreads(1L, "paper-proc");

        assertEquals(0, ((List<Object>) anns.get("annotations")).size());
        assertEquals(0, ((List<Object>) threads.get("threads")).size());
        verify(pythonAiClient, never()).getPaperAnnotations(any());
        verify(pythonAiClient, never()).getPaperThreads(any());
    }

    @Test
    void compactThreadRequiresLlmKeyAndForwardsConfig() {
        UserAiConfigService userAiConfigService = mock(UserAiConfigService.class);
        PaperService paperService = new PaperService(
                paperDocMapper, userPaperRelMapper, userAnnotationAclMapper, pythonAiClient);
        AnnotationService annotationService = new AnnotationService(
                userAnnotationAclMapper, paperService, pythonAiClient, userAiConfigService);

        UserAnnotationAcl acl = new UserAnnotationAcl();
        acl.setUserId(1L);
        acl.setPaperId("paper-1");
        acl.setThreadId("thr_1");
        PaperDoc doc = new PaperDoc();
        doc.setPaperId("paper-1");
        doc.setParseStatus("READY");
        UserPaperRel rel = new UserPaperRel();
        rel.setUserId(1L);
        rel.setPaperId("paper-1");

        when(userAnnotationAclMapper.selectOne(any())).thenReturn(acl);
        when(paperDocMapper.selectOne(any())).thenReturn(doc);
        when(userPaperRelMapper.selectOne(any())).thenReturn(rel);
        when(userAiConfigService.requireDecryptedLlmConfig(1L))
                .thenThrow(BizException.forbidden("请先在「AI 配置」中填写你的 API Key 以解锁 AI 功能"));

        BizException ex = assertThrows(BizException.class,
                () -> annotationService.compactThread(1L, "thr_1"));
        assertEquals(403, ex.getCode());
        verify(pythonAiClient, never()).compactThread(any(), any());

        DecryptedLlmConfig llmConfig = DecryptedLlmConfig.builder()
                .baseUrl("https://api.openai.com/v1")
                .modelName("gpt-4o-mini")
                .apiKey("sk-compact-key")
                .build();
        doReturn(llmConfig).when(userAiConfigService).requireDecryptedLlmConfig(1L);
        Map<String, Object> compactResp = Collections.singletonMap("compacted", true);
        when(pythonAiClient.compactThread("thr_1", llmConfig)).thenReturn(compactResp);

        Map<String, Object> res = annotationService.compactThread(1L, "thr_1");
        assertEquals(true, res.get("compacted"));
        verify(pythonAiClient).compactThread("thr_1", llmConfig);
    }

    @Test
    @SuppressWarnings("unchecked")
    void renameAndDeleteThreadEnforceOwnershipAndListThreadsMergesAllUserThreads() {
        PaperService paperService = new PaperService(
                paperDocMapper, userPaperRelMapper, userAnnotationAclMapper, pythonAiClient);
        AnnotationService annotationService = new AnnotationService(
                userAnnotationAclMapper, paperService, pythonAiClient);

        UserAnnotationAcl ownerAcl = new UserAnnotationAcl();
        ownerAcl.setId(77L);
        ownerAcl.setUserId(1L);
        ownerAcl.setPaperId("paper-1");
        ownerAcl.setThreadId("thr_owner");
        ownerAcl.setAnnotationId("ann_legacy");
        ownerAcl.setTitle("自定义对话标题");

        UpdateThreadRequest renameReq = new UpdateThreadRequest();
        renameReq.setTitle("重命名后的标题");

        // 跨用户重命名 / 删除均抛 403 且绝不调下游 Python
        when(userAnnotationAclMapper.selectOne(any())).thenReturn(ownerAcl);
        assertEquals(403, assertThrows(BizException.class,
                () -> annotationService.renameThread(2L, "thr_owner", renameReq)).getCode());
        assertEquals(403, assertThrows(BizException.class,
                () -> annotationService.deleteThread(2L, "thr_owner")).getCode());
        verify(pythonAiClient, never()).renameThread(any(), any());
        verify(pythonAiClient, never()).deleteThread(any());

        // 本人重命名与删除均同步 Python 与 MySQL ACL
        PaperDoc doc = new PaperDoc();
        doc.setPaperId("paper-1");
        doc.setParseStatus("READY");
        UserPaperRel rel = new UserPaperRel();
        rel.setUserId(1L);
        rel.setPaperId("paper-1");
        when(paperDocMapper.selectOne(any())).thenReturn(doc);
        when(userPaperRelMapper.selectOne(any())).thenReturn(rel);

        // listPaperThreads 返回该用户全部会话（含历史带 annotation_id 会话），并覆盖回显 acl.title
        when(userAnnotationAclMapper.selectList(any())).thenReturn(Collections.singletonList(ownerAcl));
        Map<String, Object> pyThr1 = new HashMap<>();
        pyThr1.put("thread_id", "thr_owner");
        pyThr1.put("annotation_id", "ann_legacy");
        pyThr1.put("title", "原始旧标题");
        Map<String, Object> pyThrOther = new HashMap<>();
        pyThrOther.put("thread_id", "thr_other");
        pyThrOther.put("title", "别人的会话");
        Map<String, Object> pyList = new HashMap<>();
        pyList.put("threads", Arrays.asList(pyThr1, pyThrOther));
        when(pythonAiClient.getPaperThreads("paper-1")).thenReturn(pyList);

        Map<String, Object> listRes = annotationService.listPaperThreads(1L, "paper-1");
        List<Map<String, Object>> threads = (List<Map<String, Object>>) listRes.get("threads");
        assertEquals(1, threads.size());
        assertEquals("thr_owner", threads.get(0).get("thread_id"));
        assertEquals("ann_legacy", threads.get(0).get("annotation_id"));
        assertEquals("自定义对话标题", threads.get(0).get("title"));

        Map<String, Object> pyRenamed = new HashMap<>();
        pyRenamed.put("thread_id", "thr_owner");
        pyRenamed.put("title", "重命名后的标题");
        when(pythonAiClient.renameThread("thr_owner", "重命名后的标题")).thenReturn(pyRenamed);
        Map<String, Object> renamed = annotationService.renameThread(1L, "thr_owner", renameReq);
        assertEquals("重命名后的标题", renamed.get("title"));
        verify(userAnnotationAclMapper).updateById(ownerAcl);

        Map<String, Object> pyDeleted = new HashMap<>();
        pyDeleted.put("deleted", true);
        pyDeleted.put("thread_id", "thr_owner");
        when(pythonAiClient.deleteThread("thr_owner")).thenReturn(pyDeleted);
        Map<String, Object> deleted = annotationService.deleteThread(1L, "thr_owner");
        assertEquals(true, deleted.get("deleted"));
        verify(pythonAiClient).deleteThread("thr_owner");
        verify(userAnnotationAclMapper).deleteById(77L);
    }
}

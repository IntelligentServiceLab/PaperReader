package com.workbench.service;

import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import com.workbench.common.BizException;
import com.workbench.dto.BatchOrganizePapersRequest;
import com.workbench.dto.BatchOrganizePapersResp;
import com.workbench.dto.CollectionResp;
import com.workbench.dto.CreateCollectionRequest;
import com.workbench.dto.CreateTagRequest;
import com.workbench.dto.TagResp;
import com.workbench.dto.UpdateCollectionRequest;
import com.workbench.dto.UpdateTagRequest;
import com.workbench.entity.UserCollection;
import com.workbench.entity.UserCollectionPaperRel;
import com.workbench.entity.UserPaperTag;
import com.workbench.entity.UserPaperTagRel;
import com.workbench.mapper.UserCollectionMapper;
import com.workbench.mapper.UserCollectionPaperRelMapper;
import com.workbench.mapper.UserPaperTagMapper;
import com.workbench.mapper.UserPaperTagRelMapper;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class LibraryTaxonomyServiceTest {

    @Mock
    private UserCollectionMapper userCollectionMapper;
    @Mock
    private UserCollectionPaperRelMapper userCollectionPaperRelMapper;
    @Mock
    private UserPaperTagMapper userPaperTagMapper;
    @Mock
    private UserPaperTagRelMapper userPaperTagRelMapper;
    @Mock
    private PaperService paperService;

    private LibraryTaxonomyService service;

    @BeforeEach
    void setUp() {
        MapperBuilderAssistant assistant = new MapperBuilderAssistant(new MybatisConfiguration(), "");
        TableInfoHelper.initTableInfo(assistant, UserCollection.class);
        TableInfoHelper.initTableInfo(assistant, UserCollectionPaperRel.class);
        TableInfoHelper.initTableInfo(assistant, UserPaperTag.class);
        TableInfoHelper.initTableInfo(assistant, UserPaperTagRel.class);
        service = new LibraryTaxonomyService(
                userCollectionMapper,
                userCollectionPaperRelMapper,
                userPaperTagMapper,
                userPaperTagRelMapper,
                paperService
        );
    }

    private UserCollection col(Long id, Long userId, Long parentId, String name) {
        UserCollection c = new UserCollection();
        c.setId(id);
        c.setUserId(userId);
        c.setParentId(parentId);
        c.setName(name);
        c.setSortOrder(0);
        c.setCreatedAt(LocalDateTime.now());
        return c;
    }

    private UserPaperTag tag(Long id, Long userId, String name, String color) {
        UserPaperTag t = new UserPaperTag();
        t.setId(id);
        t.setUserId(userId);
        t.setName(name);
        t.setColor(color);
        return t;
    }

    @Test
    void collectionCreateAllowsThreeLevelsAndRejectsFourthLevel() {
        UserCollection l1 = col(1L, 10L, null, "2026 开题");
        UserCollection l2 = col(2L, 10L, 1L, "多模态");
        UserCollection l3 = col(3L, 10L, 2L, "RAG");

        when(userCollectionMapper.selectList(any())).thenReturn(Arrays.asList(l1, l2));
        CreateCollectionRequest createL3 = new CreateCollectionRequest();
        createL3.setName("RAG");
        createL3.setParentId(2L);
        CollectionResp resp = service.createCollection(10L, createL3);
        assertEquals("RAG", resp.getName());
        assertEquals(2L, resp.getParentId());
        verify(userCollectionMapper).insert(any(UserCollection.class));

        // 第 4 层拦截
        when(userCollectionMapper.selectList(any())).thenReturn(Arrays.asList(l1, l2, l3));
        CreateCollectionRequest createL4 = new CreateCollectionRequest();
        createL4.setName("子分类4");
        createL4.setParentId(3L);
        BizException ex = assertThrows(BizException.class, () -> service.createCollection(10L, createL4));
        assertEquals(400, ex.getCode());
        assertTrue(ex.getMessage().contains("3"));
    }

    @Test
    void collectionUpdateRejectsSelfCycleDescendantCycleAndSubtreeDepthOverflow() {
        UserCollection l1 = col(1L, 10L, null, "根A");
        UserCollection l2 = col(2L, 10L, 1L, "子A");
        UserCollection otherRoot = col(3L, 10L, null, "根B");
        UserCollection otherChild = col(4L, 10L, 3L, "子B");
        when(userCollectionMapper.selectList(any())).thenReturn(Arrays.asList(l1, l2, otherRoot, otherChild));

        // 自循环
        UpdateCollectionRequest selfReq = new UpdateCollectionRequest();
        selfReq.setParentId(1L);
        assertEquals(400, assertThrows(BizException.class,
                () -> service.updateCollection(10L, 1L, selfReq)).getCode());

        // 移动到自己的子合集之下
        UpdateCollectionRequest descReq = new UpdateCollectionRequest();
        descReq.setParentId(2L);
        assertEquals(400, assertThrows(BizException.class,
                () -> service.updateCollection(10L, 1L, descReq)).getCode());

        // 将含 1 层子节点的子树（总高 2）挂到第 2 层节点之下 -> 总深 4 > 3，应拦截
        UpdateCollectionRequest overflowReq = new UpdateCollectionRequest();
        overflowReq.setParentId(4L);
        assertEquals(400, assertThrows(BizException.class,
                () -> service.updateCollection(10L, 1L, overflowReq)).getCode());

        // 移动到顶级成功
        UpdateCollectionRequest moveRootReq = new UpdateCollectionRequest();
        moveRootReq.setMoveToRoot(true);
        moveRootReq.setName("独立子A");
        CollectionResp moved = service.updateCollection(10L, 2L, moveRootReq);
        assertEquals("独立子A", moved.getName());
        assertEquals(null, moved.getParentId());
    }

    @Test
    @SuppressWarnings("unchecked")
    void deleteCollectionCascadesSubtreeRelationsWithoutDeletingPapers() {
        UserCollection l1 = col(1L, 10L, null, "父");
        UserCollection l2 = col(2L, 10L, 1L, "子");
        UserCollection l3 = col(3L, 10L, 2L, "孙");
        UserCollection unrelated = col(9L, 10L, null, "其他");
        when(userCollectionMapper.selectList(any())).thenReturn(Arrays.asList(l1, l2, l3, unrelated));

        Map<String, Object> result = service.deleteCollection(10L, 1L);
        assertEquals(true, result.get("deleted"));
        List<Long> deletedIds = (List<Long>) result.get("deleted_collection_ids");
        assertEquals(3, deletedIds.size());
        assertTrue(deletedIds.containsAll(Arrays.asList(1L, 2L, 3L)));

        // 仅删除合集关联与合集记录，绝不调用 paperService 删除论文
        verify(userCollectionPaperRelMapper).delete(any());
        verify(userCollectionMapper).delete(any());
        verify(paperService, never()).removePaperFromShelf(any(), any());
    }

    @Test
    void tagCrudDeduplicatesCaseInsensitivelyAndEnforcesUserOwnership() {
        UserPaperTag existing = tag(11L, 10L, "Baseline", "blue");
        when(userPaperTagMapper.selectList(any())).thenReturn(Collections.singletonList(existing));

        CreateTagRequest dupReq = new CreateTagRequest();
        dupReq.setName("baseline");
        dupReq.setColor("amber");
        assertEquals(409, assertThrows(BizException.class,
                () -> service.createTag(10L, dupReq)).getCode());

        // 非法颜色拦截
        CreateTagRequest badColor = new CreateTagRequest();
        badColor.setName("新标签");
        badColor.setColor("neon");
        assertEquals(400, assertThrows(BizException.class,
                () -> service.createTag(10L, badColor)).getCode());

        // 跨用户修改标签 403 越权拦截
        when(userPaperTagMapper.selectById(11L)).thenReturn(existing);
        UpdateTagRequest renameReq = new UpdateTagRequest();
        renameReq.setName("Hijack");
        assertEquals(403, assertThrows(BizException.class,
                () -> service.updateTag(99L, 11L, renameReq)).getCode());

        // 跨用户删除标签 403 越权拦截
        assertEquals(403, assertThrows(BizException.class,
                () -> service.deleteTag(99L, 11L)).getCode());

        // 本人正常创建新标签
        CreateTagRequest okReq = new CreateTagRequest();
        okReq.setName("精读必看");
        okReq.setColor("rose");
        TagResp created = service.createTag(10L, okReq);
        assertEquals("精读必看", created.getName());
        assertEquals("rose", created.getColor());
        verify(userPaperTagMapper).insert(any(UserPaperTag.class));
    }

    @Test
    void batchOrganizeValidatesLimitsOwnershipAndAppliesIdempotently() {
        // 超过 100 篇拦截
        List<String> tooMany = new ArrayList<>();
        for (int i = 0; i < 101; i++) {
            tooMany.add("paper_" + i);
        }
        BatchOrganizePapersRequest overLimitReq = new BatchOrganizePapersRequest();
        overLimitReq.setPaperIds(tooMany);
        assertEquals(400, assertThrows(BizException.class,
                () -> service.batchOrganize(10L, overLimitReq)).getCode());

        // 任一论文越权 -> 整批抛 403 且零写入
        BatchOrganizePapersRequest unauthReq = new BatchOrganizePapersRequest();
        unauthReq.setPaperIds(Arrays.asList("p1", "p_other"));
        unauthReq.setReadingStatus("READING");
        doThrow(BizException.forbidden("无权访问")).when(paperService).assertUserHasPaperDocs(eq(10L), any());
        assertEquals(403, assertThrows(BizException.class,
                () -> service.batchOrganize(10L, unauthReq)).getCode());
        verify(userCollectionPaperRelMapper, never()).insert(any(UserCollectionPaperRel.class));
        verify(userPaperTagRelMapper, never()).insert(any(UserPaperTagRel.class));

        // 正常批量整理：去重、幂等跳过已存在关联、调用 reading_status 批量更新
        org.mockito.Mockito.reset(paperService);
        when(userCollectionMapper.selectList(any())).thenReturn(Collections.singletonList(col(5L, 10L, null, "RAG")));
        when(userPaperTagMapper.selectList(any())).thenReturn(Collections.singletonList(tag(7L, 10L, "精读", "amber")));

        UserCollectionPaperRel existingColRel = new UserCollectionPaperRel();
        existingColRel.setCollectionId(5L);
        existingColRel.setPaperId("p1");
        when(userCollectionPaperRelMapper.selectList(any())).thenReturn(Collections.singletonList(existingColRel));
        when(userPaperTagRelMapper.selectList(any())).thenReturn(Collections.emptyList());
        when(paperService.applyReadingStatusBatch(eq(10L), eq(Arrays.asList("p1", "p2")), eq("READING"), any()))
                .thenReturn(Collections.singletonList("p_evicted"));
        when(paperService.countUserReadingPapers(10L)).thenReturn(9);

        BatchOrganizePapersRequest okReq = new BatchOrganizePapersRequest();
        okReq.setPaperIds(Arrays.asList("p1", "p2", "p1"));
        okReq.setReadingStatus("READING");
        okReq.setAddCollectionIds(Collections.singletonList(5L));
        okReq.setAddTagIds(Collections.singletonList(7L));

        BatchOrganizePapersResp resp = service.batchOrganize(10L, okReq);
        assertEquals(2, resp.getUpdatedCount());
        assertEquals(9, resp.getReadingCount());
        assertEquals(Collections.singletonList("p_evicted"), resp.getDemotedPaperIds());

        // p1 已在合集 5 中，仅插入 p2
        ArgumentCaptor<UserCollectionPaperRel> colCap = ArgumentCaptor.forClass(UserCollectionPaperRel.class);
        verify(userCollectionPaperRelMapper, times(1)).insert(colCap.capture());
        assertEquals("p2", colCap.getValue().getPaperId());

        // 标签 7 插入 p1 和 p2 两条
        verify(userPaperTagRelMapper, times(2)).insert(any(UserPaperTagRel.class));
    }
}

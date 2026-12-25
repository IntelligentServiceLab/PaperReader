package com.workbench.service;

import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.workbench.common.BizException;
import com.workbench.dto.BatchShareGroupPapersRequest;
import com.workbench.dto.CreateGroupRequest;
import com.workbench.dto.GroupDetailResp;
import com.workbench.dto.GroupPaperResp;
import com.workbench.dto.GroupSummaryResp;
import com.workbench.dto.JoinGroupRequest;
import com.workbench.dto.ShareGroupPaperRequest;
import com.workbench.dto.UpdateGroupPaperRecommendRequest;
import com.workbench.entity.GroupMember;
import com.workbench.entity.GroupPaper;
import com.workbench.entity.PaperDoc;
import com.workbench.entity.ResearchGroup;
import com.workbench.entity.SysUser;
import com.workbench.entity.UserPaperRel;
import com.workbench.mapper.GroupMemberMapper;
import com.workbench.mapper.GroupPaperMapper;
import com.workbench.mapper.PaperDocMapper;
import com.workbench.mapper.ResearchGroupMapper;
import com.workbench.mapper.SysUserMapper;
import com.workbench.mapper.UserPaperRelMapper;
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
import java.util.List;
import java.util.Locale;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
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
class GroupServiceTest {

    @Mock
    private ResearchGroupMapper researchGroupMapper;
    @Mock
    private GroupMemberMapper groupMemberMapper;
    @Mock
    private GroupPaperMapper groupPaperMapper;
    @Mock
    private PaperDocMapper paperDocMapper;
    @Mock
    private UserPaperRelMapper userPaperRelMapper;
    @Mock
    private SysUserMapper sysUserMapper;
    @Mock
    private PaperService paperService;

    private ObjectMapper objectMapper;
    private GroupService groupService;

    @BeforeEach
    void setUp() {
        MapperBuilderAssistant assistant = new MapperBuilderAssistant(new MybatisConfiguration(), "");
        TableInfoHelper.initTableInfo(assistant, ResearchGroup.class);
        TableInfoHelper.initTableInfo(assistant, GroupMember.class);
        TableInfoHelper.initTableInfo(assistant, GroupPaper.class);
        objectMapper = new ObjectMapper();
        groupService = new GroupService(
                researchGroupMapper,
                groupMemberMapper,
                groupPaperMapper,
                paperDocMapper,
                userPaperRelMapper,
                sysUserMapper,
                paperService,
                objectMapper
        );
    }

    @Test
    void createGroupAndJoinByInviteCodeOnlyAndRejectDuplicateJoin() {
        when(researchGroupMapper.selectCount(any())).thenReturn(0L);
        doAnswer(inv -> {
            ResearchGroup g = inv.getArgument(0);
            g.setId(10L);
            return 1;
        }).when(researchGroupMapper).insert(any(ResearchGroup.class));

        SysUser alice = makeUser(1L, "alice");
        when(sysUserMapper.selectList(any())).thenReturn(Collections.singletonList(alice));

        CreateGroupRequest createReq = new CreateGroupRequest();
        createReq.setName("RAG 研读组");
        createReq.setDescription("每周精读 2 篇");

        GroupSummaryResp created = groupService.createGroup(1L, createReq);
        assertEquals(10L, created.getId());
        assertNotNull(created.getGroupCode());
        assertTrue(created.getGroupCode().startsWith("GRP-"));
        assertEquals(12, created.getGroupCode().length());
        for (char c : created.getGroupCode().substring(4).toCharArray()) {
            assertFalse("0O1I".indexOf(c) >= 0, "Unexpected ambiguous group_code char: " + c);
        }
        assertEquals("LEADER", created.getMyRole());
        assertEquals("alice", created.getLeaderUsername());

        ArgumentCaptor<ResearchGroup> groupCaptor = ArgumentCaptor.forClass(ResearchGroup.class);
        verify(researchGroupMapper).insert(groupCaptor.capture());
        ResearchGroup storedGroup = groupCaptor.getValue();
        assertEquals("", storedGroup.getJoinPasswordHash());

        ArgumentCaptor<GroupMember> memberCaptor = ArgumentCaptor.forClass(GroupMember.class);
        verify(groupMemberMapper).insert(memberCaptor.capture());
        assertEquals("LEADER", memberCaptor.getValue().getRole());

        // 仅凭邀请码加入成功（忽略大小写去空白，不返回 groupCode）
        when(researchGroupMapper.selectOne(any())).thenReturn(storedGroup);
        when(groupMemberMapper.selectOne(any())).thenReturn(null);
        when(groupMemberMapper.selectList(any())).thenReturn(Arrays.asList(
                makeMember(1L, 10L, 1L, "LEADER"),
                makeMember(2L, 10L, 2L, "MEMBER")
        ));
        when(groupPaperMapper.selectCount(any())).thenReturn(0L);

        JoinGroupRequest okReq = new JoinGroupRequest();
        okReq.setGroupCode("  " + storedGroup.getGroupCode().toLowerCase(Locale.ROOT) + " ");
        GroupSummaryResp joined = groupService.joinGroup(2L, okReq);
        assertEquals("MEMBER", joined.getMyRole());
        assertEquals(2, joined.getMemberCount());
        assertNull(joined.getGroupCode());

        // 同一用户重复加入同一小组返回明确错误（409），不再重复插表
        when(groupMemberMapper.selectOne(any())).thenReturn(makeMember(2L, 10L, 2L, "MEMBER"));
        BizException dupEx = assertThrows(BizException.class,
                () -> groupService.joinGroup(2L, okReq));
        assertEquals(409, dupEx.getCode());
        assertTrue(dupEx.getMessage().contains("已加入"));
        verify(groupMemberMapper, times(2)).insert(any(GroupMember.class));
    }

    @Test
    void groupCodePrivacyHidesCodeFromListAndMembersAndAllowsLeaderReset() {
        ResearchGroup group = makeGroup(10L, 1L);
        group.setGroupCode("GRP-OLD8CODE");

        GroupMember leader = makeMember(1L, 10L, 1L, "LEADER");
        GroupMember bob = makeMember(2L, 10L, 2L, "MEMBER");

        // listMyGroups 统一不暴露邀请码（即使当前用户为组长）
        when(groupMemberMapper.selectList(any()))
                .thenReturn(Collections.singletonList(leader))
                .thenReturn(Arrays.asList(leader, bob))
                .thenReturn(Arrays.asList(leader, bob))
                .thenReturn(Arrays.asList(leader, bob));
        when(researchGroupMapper.selectList(any())).thenReturn(Collections.singletonList(group));
        when(groupPaperMapper.selectList(any())).thenReturn(Collections.emptyList());
        when(sysUserMapper.selectList(any())).thenReturn(Arrays.asList(
                makeUser(1L, "alice"),
                makeUser(2L, "bob")
        ));

        List<GroupSummaryResp> list = groupService.listMyGroups(1L);
        assertEquals(1, list.size());
        assertNull(list.get(0).getGroupCode());

        // getGroupDetail: 普通成员返回 groupCode = null，组长返回真实 groupCode
        when(researchGroupMapper.selectById(10L)).thenReturn(group);
        when(groupPaperMapper.selectCount(any())).thenReturn(0L);
        when(groupMemberMapper.selectOne(any())).thenReturn(bob);
        GroupDetailResp memberDetail = groupService.getGroupDetail(2L, 10L);
        assertNull(memberDetail.getGroupCode());

        when(groupMemberMapper.selectOne(any())).thenReturn(leader);
        GroupDetailResp leaderDetail = groupService.getGroupDetail(1L, 10L);
        assertEquals("GRP-OLD8CODE", leaderDetail.getGroupCode());

        // 普通成员不可重置邀请码 -> 403
        when(groupMemberMapper.selectOne(any())).thenReturn(bob);
        BizException forbiddenReset = assertThrows(BizException.class,
                () -> groupService.resetGroupCode(2L, 10L));
        assertEquals(403, forbiddenReset.getCode());
        verify(researchGroupMapper, never()).update(any(), any());

        // 组长重置邀请码 -> 更新为新 8 位随机码并返回
        when(groupMemberMapper.selectOne(any())).thenReturn(leader);
        when(researchGroupMapper.selectCount(any())).thenReturn(0L);
        Map<String, Object> resetRes = groupService.resetGroupCode(1L, 10L);
        verify(researchGroupMapper).update(eq(null), any());
        assertEquals(10L, resetRes.get("group_id"));
        String newCode = (String) resetRes.get("group_code");
        assertNotNull(newCode);
        assertTrue(newCode.startsWith("GRP-"));
        assertEquals(12, newCode.length());
        assertNotEquals("GRP-OLD8CODE", newCode);
    }

    @Test
    void recommendAllVsSpecificCompletedReadersAndInMyShelfVisibilityAcrossMembers() {
        ResearchGroup group = makeGroup(10L, 1L);
        when(researchGroupMapper.selectById(10L)).thenReturn(group);
        when(groupMemberMapper.selectOne(any()))
                .thenReturn(makeMember(2L, 10L, 2L, "MEMBER"))
                .thenReturn(makeMember(3L, 10L, 3L, "MEMBER"));

        List<GroupMember> members = Arrays.asList(
                makeMember(1L, 10L, 1L, "LEADER"),
                makeMember(2L, 10L, 2L, "MEMBER"),
                makeMember(3L, 10L, 3L, "MEMBER")
        );
        when(groupMemberMapper.selectList(any())).thenReturn(members);

        LocalDateTime t1 = LocalDateTime.of(2026, 11, 25, 10, 0);
        LocalDateTime t2 = LocalDateTime.of(2026, 11, 25, 11, 0);
        LocalDateTime t3 = LocalDateTime.of(2026, 11, 25, 9, 0);

        GroupPaper pNormal = makeGroupPaper(1L, 10L, "p_normal", 2L, false, null, null, t2);
        GroupPaper pAll = makeGroupPaper(2L, 10L, "p_all", 1L, true, null, "全组精读", t3);
        GroupPaper pSpecific = makeGroupPaper(3L, 10L, "p_spec", 1L, true, "[2]", "请 Bob 精读", t1);
        when(groupPaperMapper.selectList(any())).thenReturn(Arrays.asList(pNormal, pAll, pSpecific));

        when(paperDocMapper.selectList(any())).thenReturn(Arrays.asList(
                makeDoc("p_all", "Paper All"),
                makeDoc("p_spec", "Paper Specific"),
                makeDoc("p_normal", "Paper Normal")
        ));
        when(sysUserMapper.selectList(any())).thenReturn(Arrays.asList(
                makeUser(1L, "alice"),
                makeUser(2L, "bob"),
                makeUser(3L, "carol")
        ));

        UserPaperRel aliceDoneSpec = makeRel(1L, "p_spec", true, LocalDateTime.of(2026, 11, 25, 12, 0));
        UserPaperRel bobDoneSpec = makeRel(2L, "p_spec", true, LocalDateTime.of(2026, 11, 25, 13, 0));
        UserPaperRel carolUnreadAll = makeRel(3L, "p_all", false, null);
        when(userPaperRelMapper.selectList(any())).thenReturn(Arrays.asList(
                aliceDoneSpec, bobDoneSpec, carolUnreadAll
        ));

        // 视角 1：Bob (userId=2) 在书架中拥有 p_spec，未拥有 p_all 与 p_normal
        List<GroupPaperResp> bobView = groupService.listGroupPapers(2L, 10L);
        assertEquals(3, bobView.size());
        assertEquals("p_spec", bobView.get(0).getPaperId());
        assertEquals("SPECIFIC", bobView.get(0).getRecommendScope());
        assertTrue(bobView.get(0).isRecommendedToMe());
        assertEquals(Boolean.TRUE, bobView.get(0).getInMyShelf());
        assertEquals(1, bobView.get(0).getRecommendedMembers().size());
        assertEquals("bob", bobView.get(0).getRecommendedMembers().get(0).getUsername());
        assertEquals(2, bobView.get(0).getCompletedReaders().size());
        assertEquals("bob", bobView.get(0).getCompletedReaders().get(0).getUsername());
        assertEquals("alice", bobView.get(0).getCompletedReaders().get(1).getUsername());
        assertTrue(bobView.get(0).isMyCompleted());

        assertEquals("p_all", bobView.get(1).getPaperId());
        assertEquals("ALL", bobView.get(1).getRecommendScope());
        assertTrue(bobView.get(1).isRecommendedToMe());
        assertEquals(Boolean.FALSE, bobView.get(1).getInMyShelf());

        assertEquals("p_normal", bobView.get(2).getPaperId());
        assertNull(bobView.get(2).getRecommendScope());
        assertFalse(bobView.get(2).isRecommendedToMe());
        assertEquals(Boolean.FALSE, bobView.get(2).getInMyShelf());

        // 视角 2：Carol (userId=3) 仅书架中拥有 p_all，不拥有 p_spec
        List<GroupPaperResp> carolView = groupService.listGroupPapers(3L, 10L);
        assertEquals(3, carolView.size());
        assertEquals("p_spec", carolView.get(0).getPaperId());
        assertFalse(carolView.get(0).isRecommendedToMe());
        assertFalse(carolView.get(0).isMyCompleted());
        assertEquals(Boolean.FALSE, carolView.get(0).getInMyShelf());
        assertEquals("p_all", carolView.get(1).getPaperId());
        assertTrue(carolView.get(1).isRecommendedToMe());
        assertEquals(Boolean.TRUE, carolView.get(1).getInMyShelf());
    }

    @Test
    void rbacChecksAndSaveToShelfAndDeleteCascade() {
        ResearchGroup group = makeGroup(10L, 1L);
        when(researchGroupMapper.selectById(10L)).thenReturn(group);

        GroupMember leader = makeMember(1L, 10L, 1L, "LEADER");
        GroupMember bob = makeMember(2L, 10L, 2L, "MEMBER");
        GroupMember carol = makeMember(3L, 10L, 3L, "MEMBER");

        // 非组长分享论文时尝试推荐 -> 403
        when(groupMemberMapper.selectOne(any())).thenReturn(bob);
        ShareGroupPaperRequest badShare = new ShareGroupPaperRequest();
        badShare.setPaperId("p1");
        badShare.setIsRecommended(true);
        BizException shareEx = assertThrows(BizException.class,
                () -> groupService.sharePaperToGroup(2L, 10L, badShare));
        assertEquals(403, shareEx.getCode());
        verify(groupPaperMapper, never()).insert(any(GroupPaper.class));

        // 非组长修改推荐 -> 403
        UpdateGroupPaperRecommendRequest patchReq = new UpdateGroupPaperRecommendRequest();
        patchReq.setIsRecommended(false);
        BizException patchEx = assertThrows(BizException.class,
                () -> groupService.updateGroupPaperRecommend(2L, 10L, "p1", patchReq));
        assertEquals(403, patchEx.getCode());

        // 组长取消推荐自动清空 recommended_user_ids_json
        when(groupMemberMapper.selectOne(any())).thenReturn(leader);
        when(groupMemberMapper.selectList(any())).thenReturn(Arrays.asList(leader, bob, carol));
        GroupPaper recPaper = makeGroupPaper(8L, 10L, "p1", 1L, true, "[2]", "导读", LocalDateTime.now());
        when(groupPaperMapper.selectOne(any())).thenReturn(recPaper);
        when(paperDocMapper.selectList(any())).thenReturn(Collections.singletonList(makeDoc("p1", "Title")));
        when(sysUserMapper.selectList(any())).thenReturn(Collections.singletonList(makeUser(1L, "alice")));
        when(userPaperRelMapper.selectList(any())).thenReturn(Collections.emptyList());

        GroupPaperResp unrecResp = groupService.updateGroupPaperRecommend(1L, 10L, "p1", patchReq);
        assertFalse(unrecResp.isRecommended());
        assertNull(unrecResp.getRecommendScope());
        assertNull(recPaper.getRecommendedUserIdsJson());

        // 组长不能直接退组 -> 400
        BizException leaderLeaveEx = assertThrows(BizException.class,
                () -> groupService.leaveGroup(1L, 10L));
        assertEquals(400, leaderLeaveEx.getCode());

        // 普通成员 Carol 不能移出 Bob 共享的论文 -> 403
        when(groupMemberMapper.selectOne(any())).thenReturn(carol);
        GroupPaper bobPaper = makeGroupPaper(9L, 10L, "p_bob", 2L, false, null, null, LocalDateTime.now());
        when(groupPaperMapper.selectOne(any())).thenReturn(bobPaper);
        BizException removeEx = assertThrows(BizException.class,
                () -> groupService.removeGroupPaper(3L, 10L, "p_bob"));
        assertEquals(403, removeEx.getCode());

        // 组成员 Carol 保存到个人论文库（强制 GROUP_IMPORT，首次 already_in_shelf=false，二次幂等 already_in_shelf=true）
        when(paperService.ensurePaperBoundToUser(3L, "p_bob", PaperService.SOURCE_GROUP_IMPORT))
                .thenReturn(false, true);
        Map<String, Object> firstSave = groupService.saveGroupPaperToShelf(3L, 10L, "p_bob");
        assertEquals("p_bob", firstSave.get("paper_id"));
        assertEquals(Boolean.TRUE, firstSave.get("in_my_shelf"));
        assertEquals(Boolean.FALSE, firstSave.get("already_in_shelf"));

        Map<String, Object> secondSave = groupService.saveGroupPaperToShelf(3L, 10L, "p_bob");
        assertEquals(Boolean.TRUE, secondSave.get("in_my_shelf"));
        assertEquals(Boolean.TRUE, secondSave.get("already_in_shelf"));
        verify(paperService, times(2)).ensurePaperBoundToUser(3L, "p_bob", PaperService.SOURCE_GROUP_IMPORT);

        // 组成员打开小组论文 -> 幂等绑定个人论文库
        Map<String, Object> openRes = groupService.openGroupPaper(3L, 10L, "p_bob");
        assertEquals("p_bob", openRes.get("paper_id"));
        verify(paperService, times(1)).ensurePaperBoundToUser(3L, "p_bob");

        // 非小组成员不能加入书架或打开小组论文 -> 403
        when(groupMemberMapper.selectOne(any())).thenReturn(null);
        BizException nonMemberSaveEx = assertThrows(BizException.class,
                () -> groupService.saveGroupPaperToShelf(99L, 10L, "p_bob"));
        assertEquals(403, nonMemberSaveEx.getCode());

        // 组长解散小组触发级联删除
        when(groupMemberMapper.selectOne(any())).thenReturn(leader);
        Map<String, Object> deletedRes = groupService.deleteGroup(1L, 10L);
        assertEquals(Boolean.TRUE, deletedRes.get("deleted"));
        verify(groupMemberMapper).delete(any());
        verify(groupPaperMapper).delete(any());
        verify(researchGroupMapper).deleteById(eq(10L));
    }

    @Test
    void batchShareNormalDedupIdempotentAndLeaderPatch() {
        ResearchGroup group = makeGroup(10L, 1L);
        GroupMember leader = makeMember(1L, 10L, 1L, "LEADER");
        GroupMember bob = makeMember(2L, 10L, 2L, "MEMBER");
        when(researchGroupMapper.selectById(10L)).thenReturn(group);
        when(groupMemberMapper.selectOne(any())).thenReturn(leader);
        when(groupMemberMapper.selectList(any())).thenReturn(Arrays.asList(leader, bob));

        // 含重复、首尾空格与空白项；其中 p1 已在小组中，p2/p3 为新共享
        GroupPaper existingP1 = makeGroupPaper(101L, 10L, "p1", 2L, false, null, null,
                LocalDateTime.of(2026, 12, 20, 10, 0));
        when(groupPaperMapper.selectList(any())).thenReturn(Collections.singletonList(existingP1));
        when(paperDocMapper.selectList(any())).thenReturn(Arrays.asList(
                makeDoc("p1", "Paper 1"),
                makeDoc("p2", "Paper 2"),
                makeDoc("p3", "Paper 3")
        ));
        when(sysUserMapper.selectList(any())).thenReturn(Arrays.asList(
                makeUser(1L, "alice"),
                makeUser(2L, "bob")
        ));
        when(userPaperRelMapper.selectList(any())).thenReturn(Collections.emptyList());

        BatchShareGroupPapersRequest req = new BatchShareGroupPapersRequest();
        req.setPaperIds(Arrays.asList(" p1 ", "p2", "p1", "   ", "p3"));
        req.setIsRecommended(true);
        req.setRecommendedUserIds(Collections.singletonList(2L));
        req.setGuideNote("本周精读");

        List<GroupPaperResp> res = groupService.sharePapersToGroupBatch(1L, 10L, req);
        assertEquals(3, res.size());

        // 批量归属校验只调用一次（IN 查询），不再逐篇调用 assertUserHasPaperDoc
        verify(paperService, times(1)).assertUserHasPaperDocs(eq(1L), any());
        verify(paperService, never()).assertUserHasPaperDoc(any(), any());

        // p1 幂等跳过插入，仅执行组长推荐更新；仅插入 p2 和 p3
        verify(groupPaperMapper, times(1)).update(eq(null), any());
        verify(groupPaperMapper, times(2)).insert(any(GroupPaper.class));
        assertTrue(existingP1.getIsRecommended());
        assertEquals("[2]", existingP1.getRecommendedUserIdsJson());
        assertEquals("本周精读", existingP1.getGuideNote());
        assertTrue(res.stream().allMatch(GroupPaperResp::isRecommended));
        assertTrue(res.stream().allMatch(r -> "SPECIFIC".equals(r.getRecommendScope())));
    }

    @Test
    void batchShareRejectsInvalidRequestsAtomicallyWithoutPartialInsert() {
        ResearchGroup group = makeGroup(10L, 1L);
        GroupMember bob = makeMember(2L, 10L, 2L, "MEMBER");

        // 1. 清洗后为空列表 -> 400
        BatchShareGroupPapersRequest blankReq = new BatchShareGroupPapersRequest();
        blankReq.setPaperIds(Arrays.asList("", "   "));
        BizException emptyEx = assertThrows(BizException.class,
                () -> groupService.sharePapersToGroupBatch(2L, 10L, blankReq));
        assertEquals(400, emptyEx.getCode());

        // 2. 超过单次 50 篇上限 -> 400
        List<String> tooMany = new java.util.ArrayList<>();
        for (int i = 1; i <= 51; i++) {
            tooMany.add("p" + i);
        }
        BatchShareGroupPapersRequest overLimitReq = new BatchShareGroupPapersRequest();
        overLimitReq.setPaperIds(tooMany);
        BizException limitEx = assertThrows(BizException.class,
                () -> groupService.sharePapersToGroupBatch(2L, 10L, overLimitReq));
        assertEquals(400, limitEx.getCode());

        // 3. 普通成员携带推荐/导读参数 -> 403，零插入
        when(researchGroupMapper.selectById(10L)).thenReturn(group);
        when(groupMemberMapper.selectOne(any())).thenReturn(bob);
        BatchShareGroupPapersRequest forbiddenRecReq = new BatchShareGroupPapersRequest();
        forbiddenRecReq.setPaperIds(Arrays.asList("p1", "p2"));
        forbiddenRecReq.setIsRecommended(true);
        BizException recEx = assertThrows(BizException.class,
                () -> groupService.sharePapersToGroupBatch(2L, 10L, forbiddenRecReq));
        assertEquals(403, recEx.getCode());

        // 4. 含非本人书架论文 -> 批量归属校验抛出 403，整批零插入
        BatchShareGroupPapersRequest unownedReq = new BatchShareGroupPapersRequest();
        unownedReq.setPaperIds(Arrays.asList("p1", "p_other"));
        when(paperService.assertUserHasPaperDocs(eq(2L), any()))
                .thenThrow(BizException.forbidden("当前用户未拥有该论文的访问权限: p_other"));
        BizException unownedEx = assertThrows(BizException.class,
                () -> groupService.sharePapersToGroupBatch(2L, 10L, unownedReq));
        assertEquals(403, unownedEx.getCode());

        verify(groupPaperMapper, never()).insert(any(GroupPaper.class));
        verify(groupPaperMapper, never()).update(any(), any());
    }

    private SysUser makeUser(Long id, String username) {
        SysUser user = new SysUser();
        user.setId(id);
        user.setUsername(username);
        return user;
    }

    private ResearchGroup makeGroup(Long id, Long leaderUserId) {
        ResearchGroup g = new ResearchGroup();
        g.setId(id);
        g.setGroupCode("GRP-AB23CD45");
        g.setName("Test Group");
        g.setLeaderUserId(leaderUserId);
        return g;
    }

    private GroupMember makeMember(Long id, Long groupId, Long userId, String role) {
        GroupMember m = new GroupMember();
        m.setId(id);
        m.setGroupId(groupId);
        m.setUserId(userId);
        m.setRole(role);
        m.setJoinedAt(LocalDateTime.now());
        return m;
    }

    private GroupPaper makeGroupPaper(Long id,
                                     Long groupId,
                                     String paperId,
                                     Long sharedByUserId,
                                     boolean isRecommended,
                                     String recJson,
                                     String guideNote,
                                     LocalDateTime updatedAt) {
        GroupPaper gp = new GroupPaper();
        gp.setId(id);
        gp.setGroupId(groupId);
        gp.setPaperId(paperId);
        gp.setSharedByUserId(sharedByUserId);
        gp.setIsRecommended(isRecommended);
        gp.setRecommendedUserIdsJson(recJson);
        gp.setGuideNote(guideNote);
        gp.setCreatedAt(updatedAt);
        gp.setUpdatedAt(updatedAt);
        return gp;
    }

    private PaperDoc makeDoc(String paperId, String title) {
        PaperDoc doc = new PaperDoc();
        doc.setPaperId(paperId);
        doc.setTitle(title);
        doc.setFileName(paperId + ".pdf");
        doc.setFileSizeBytes(1024L);
        doc.setTotalPages(10);
        doc.setParseStatus("READY");
        return doc;
    }

    private UserPaperRel makeRel(Long userId, String paperId, boolean completed, LocalDateTime completedAt) {
        UserPaperRel rel = new UserPaperRel();
        rel.setUserId(userId);
        rel.setPaperId(paperId);
        rel.setIsCompleted(completed);
        rel.setCompletedAt(completedAt);
        return rel;
    }
}

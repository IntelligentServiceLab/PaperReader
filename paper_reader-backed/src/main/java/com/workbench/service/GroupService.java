package com.workbench.service;

import com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.workbench.common.BizException;
import com.workbench.dto.BatchShareGroupPapersRequest;
import com.workbench.dto.CreateGroupRequest;
import com.workbench.dto.GroupCompletedReaderResp;
import com.workbench.dto.GroupDetailResp;
import com.workbench.dto.GroupMemberResp;
import com.workbench.dto.GroupPaperResp;
import com.workbench.dto.GroupSimpleUserResp;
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
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import java.security.SecureRandom;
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
import java.util.Objects;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * 科研小组协同、成员口令准入、推荐导读与共享论文库服务（Wave 5A）。
 */
@Service
@RequiredArgsConstructor
public class GroupService {

    private static final String ROLE_LEADER = "LEADER";
    private static final String ROLE_MEMBER = "MEMBER";
    private static final String GROUP_CODE_PREFIX = "GRP-";
    private static final String GROUP_CODE_CHARS = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
    private static final int GROUP_CODE_RANDOM_LEN = 8;
    private static final int MAX_BATCH_SHARE_SIZE = 50;
    private static final TypeReference<List<Long>> LONG_LIST_TYPE = new TypeReference<List<Long>>() {
    };

    private final ResearchGroupMapper researchGroupMapper;
    private final GroupMemberMapper groupMemberMapper;
    private final GroupPaperMapper groupPaperMapper;
    private final PaperDocMapper paperDocMapper;
    private final UserPaperRelMapper userPaperRelMapper;
    private final SysUserMapper sysUserMapper;
    private final PaperService paperService;
    private final ObjectMapper objectMapper;
    private final SecureRandom secureRandom = new SecureRandom();

    public List<GroupSummaryResp> listMyGroups(Long userId) {
        List<GroupMember> myMemberships = groupMemberMapper.selectList(
                Wrappers.<GroupMember>lambdaQuery()
                        .eq(GroupMember::getUserId, userId)
                        .orderByDesc(GroupMember::getJoinedAt)
        );
        if (myMemberships == null || myMemberships.isEmpty()) {
            return Collections.emptyList();
        }

        List<Long> groupIds = myMemberships.stream()
                .map(GroupMember::getGroupId)
                .distinct()
                .collect(Collectors.toList());
        List<ResearchGroup> groups = researchGroupMapper.selectList(
                Wrappers.<ResearchGroup>lambdaQuery().in(ResearchGroup::getId, groupIds)
        );
        if (groups == null || groups.isEmpty()) {
            return Collections.emptyList();
        }

        Map<Long, ResearchGroup> groupMap = new HashMap<>();
        Set<Long> leaderIds = new HashSet<>();
        for (ResearchGroup g : groups) {
            groupMap.put(g.getId(), g);
            if (g.getLeaderUserId() != null) {
                leaderIds.add(g.getLeaderUserId());
            }
        }

        Map<Long, Integer> memberCounts = countMembersByGroupIds(groupIds);
        Map<Long, Integer> paperCounts = countPapersByGroupIds(groupIds);
        Map<Long, String> usernames = loadUsernameMap(leaderIds);

        List<GroupSummaryResp> result = new ArrayList<>();
        for (GroupMember membership : myMemberships) {
            ResearchGroup group = groupMap.get(membership.getGroupId());
            if (group == null) {
                continue;
            }
            result.add(buildSummary(
                    group,
                    membership.getRole(),
                    usernames.get(group.getLeaderUserId()),
                    memberCounts.getOrDefault(group.getId(), 0),
                    paperCounts.getOrDefault(group.getId(), 0),
                    false
            ));
        }
        return result;
    }

    @Transactional(rollbackFor = Exception.class)
    public GroupSummaryResp createGroup(Long userId, CreateGroupRequest request) {
        if (request == null || !StringUtils.hasText(request.getName())) {
            throw BizException.badRequest("小组名称不能为空");
        }

        String name = truncate(request.getName().trim(), 100);
        String description = StringUtils.hasText(request.getDescription())
                ? truncate(request.getDescription().trim(), 500)
                : null;
        String groupCode = generateUniqueGroupCode();
        LocalDateTime now = LocalDateTime.now();

        ResearchGroup group = new ResearchGroup();
        group.setGroupCode(groupCode);
        group.setName(name);
        group.setDescription(description);
        // 兼容既有表结构 NOT NULL 约束，占位写入空串
        group.setJoinPasswordHash("");
        group.setLeaderUserId(userId);
        group.setCreatedAt(now);
        group.setUpdatedAt(now);
        researchGroupMapper.insert(group);

        GroupMember leaderMember = new GroupMember();
        leaderMember.setGroupId(group.getId());
        leaderMember.setUserId(userId);
        leaderMember.setRole(ROLE_LEADER);
        leaderMember.setJoinedAt(now);
        groupMemberMapper.insert(leaderMember);

        Map<Long, String> usernames = loadUsernameMap(Collections.singletonList(userId));
        return buildSummary(group, ROLE_LEADER, usernames.get(userId), 1, 0, true);
    }

    @Transactional(rollbackFor = Exception.class)
    public GroupSummaryResp joinGroup(Long userId, JoinGroupRequest request) {
        if (request == null || !StringUtils.hasText(request.getGroupCode())) {
            throw BizException.badRequest("小组邀请码不能为空");
        }
        String normalizedCode = request.getGroupCode().trim().toUpperCase(Locale.ROOT);

        ResearchGroup group = researchGroupMapper.selectOne(
                Wrappers.<ResearchGroup>lambdaQuery().eq(ResearchGroup::getGroupCode, normalizedCode)
        );
        if (group == null) {
            throw BizException.notFound("未找到邀请码对应的科研小组: " + normalizedCode);
        }

        if (findMembership(group.getId(), userId) != null) {
            throw BizException.conflict("你已加入该科研小组，请勿重复加入");
        }

        GroupMember member = new GroupMember();
        member.setGroupId(group.getId());
        member.setUserId(userId);
        member.setRole(ROLE_MEMBER);
        member.setJoinedAt(LocalDateTime.now());
        groupMemberMapper.insert(member);

        List<GroupMember> members = listGroupMembers(group.getId());
        int paperCount = countGroupPapers(group.getId());
        Map<Long, String> usernames = loadUsernameMap(Collections.singletonList(group.getLeaderUserId()));
        return buildSummary(group, ROLE_MEMBER, usernames.get(group.getLeaderUserId()), members.size(), paperCount, false);
    }

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> resetGroupCode(Long userId, Long groupId) {
        ResearchGroup group = requireGroup(groupId);
        GroupMember me = requireMembership(groupId, userId);
        requireLeader(group, me, "仅组长可重置小组邀请码");

        String newCode = generateUniqueGroupCode();
        LocalDateTime now = LocalDateTime.now();
        LambdaUpdateWrapper<ResearchGroup> wrapper = Wrappers.<ResearchGroup>lambdaUpdate()
                .eq(ResearchGroup::getId, groupId)
                .set(ResearchGroup::getGroupCode, newCode)
                .set(ResearchGroup::getUpdatedAt, now);
        researchGroupMapper.update(null, wrapper);

        Map<String, Object> result = new HashMap<>();
        result.put("group_id", groupId);
        result.put("group_code", newCode);
        return result;
    }

    public GroupDetailResp getGroupDetail(Long userId, Long groupId) {
        ResearchGroup group = requireGroup(groupId);
        GroupMember me = requireMembership(groupId, userId);

        List<GroupMember> members = listGroupMembers(groupId);
        int paperCount = countGroupPapers(groupId);

        Set<Long> userIds = new HashSet<>();
        if (group.getLeaderUserId() != null) {
            userIds.add(group.getLeaderUserId());
        }
        for (GroupMember m : members) {
            userIds.add(m.getUserId());
        }
        Map<Long, String> usernames = loadUsernameMap(userIds);

        List<GroupMemberResp> memberResps = members.stream()
                .sorted(Comparator
                        .comparing((GroupMember m) -> !ROLE_LEADER.equalsIgnoreCase(m.getRole()))
                        .thenComparing(GroupMember::getJoinedAt, Comparator.nullsLast(Comparator.naturalOrder()))
                        .thenComparing(GroupMember::getUserId, Comparator.nullsLast(Comparator.naturalOrder())))
                .map(m -> GroupMemberResp.builder()
                        .userId(m.getUserId())
                        .username(resolveUsername(usernames, m.getUserId()))
                        .role(m.getRole())
                        .joinedAt(m.getJoinedAt())
                        .build())
                .collect(Collectors.toList());

        boolean isLeader = isLeaderMember(group, me);
        return GroupDetailResp.builder()
                .id(group.getId())
                .groupCode(isLeader ? group.getGroupCode() : null)
                .name(group.getName())
                .description(group.getDescription())
                .myRole(me.getRole())
                .leaderUserId(group.getLeaderUserId())
                .leaderUsername(resolveUsername(usernames, group.getLeaderUserId()))
                .memberCount(members.size())
                .paperCount(paperCount)
                .createdAt(group.getCreatedAt())
                .members(memberResps)
                .build();
    }

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> leaveGroup(Long userId, Long groupId) {
        requireGroup(groupId);
        GroupMember me = requireMembership(groupId, userId);
        if (ROLE_LEADER.equalsIgnoreCase(me.getRole())) {
            throw BizException.badRequest("组长不能直接退出小组，如需结束小组请使用解散小组");
        }
        groupMemberMapper.deleteById(me.getId());

        Map<String, Object> result = new HashMap<>();
        result.put("group_id", groupId);
        result.put("left", true);
        return result;
    }

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> deleteGroup(Long userId, Long groupId) {
        ResearchGroup group = requireGroup(groupId);
        GroupMember me = requireMembership(groupId, userId);
        requireLeader(group, me, "仅组长可解散小组");

        groupMemberMapper.delete(Wrappers.<GroupMember>lambdaQuery().eq(GroupMember::getGroupId, groupId));
        groupPaperMapper.delete(Wrappers.<GroupPaper>lambdaQuery().eq(GroupPaper::getGroupId, groupId));
        researchGroupMapper.deleteById(groupId);

        Map<String, Object> result = new HashMap<>();
        result.put("group_id", groupId);
        result.put("deleted", true);
        return result;
    }

    public List<GroupPaperResp> listGroupPapers(Long userId, Long groupId) {
        requireGroup(groupId);
        requireMembership(groupId, userId);

        List<GroupPaper> groupPapers = groupPaperMapper.selectList(
                Wrappers.<GroupPaper>lambdaQuery()
                        .eq(GroupPaper::getGroupId, groupId)
                        .orderByDesc(GroupPaper::getIsRecommended)
                        .orderByDesc(GroupPaper::getUpdatedAt)
                        .orderByDesc(GroupPaper::getId)
        );
        if (groupPapers == null || groupPapers.isEmpty()) {
            return Collections.emptyList();
        }

        List<GroupMember> members = listGroupMembers(groupId);
        return buildGroupPaperResponses(userId, groupPapers, members);
    }

    @Transactional(rollbackFor = Exception.class)
    public GroupPaperResp sharePaperToGroup(Long userId, Long groupId, ShareGroupPaperRequest request) {
        if (request == null || !StringUtils.hasText(request.getPaperId())) {
            throw BizException.badRequest("paper_id 不能为空");
        }
        ResearchGroup group = requireGroup(groupId);
        GroupMember me = requireMembership(groupId, userId);
        String paperId = request.getPaperId().trim();
        paperService.assertUserHasPaperDoc(userId, paperId);

        boolean wantsRecommendOrGuide = Boolean.TRUE.equals(request.getIsRecommended())
                || (request.getRecommendedUserIds() != null && !request.getRecommendedUserIds().isEmpty())
                || StringUtils.hasText(request.getGuideNote());
        boolean isLeader = isLeaderMember(group, me);
        if (wantsRecommendOrGuide && !isLeader) {
            throw BizException.forbidden("仅组长可设置推荐论文与导读笔记");
        }

        List<GroupMember> members = listGroupMembers(groupId);
        Set<Long> memberIds = members.stream().map(GroupMember::getUserId).collect(Collectors.toSet());

        GroupPaper existing = findGroupPaper(groupId, paperId);
        if (existing != null) {
            boolean leaderRequestedChange = isLeader && (request.getIsRecommended() != null
                    || request.getRecommendedUserIds() != null
                    || request.getGuideNote() != null);
            if (leaderRequestedChange) {
                existing = applyRecommendationPatch(
                        existing,
                        memberIds,
                        request.getIsRecommended(),
                        request.getRecommendedUserIds(),
                        request.getGuideNote()
                );
            }
            return buildSingleGroupPaperResp(userId, existing, members);
        }

        boolean recommended = isLeader && Boolean.TRUE.equals(request.getIsRecommended());
        String recJson = serializeRecommendedUserIds(recommended, request.getRecommendedUserIds(), memberIds);
        String guideNote = isLeader ? normalizeGuideNote(request.getGuideNote()) : null;
        LocalDateTime now = LocalDateTime.now();

        GroupPaper entity = new GroupPaper();
        entity.setGroupId(groupId);
        entity.setPaperId(paperId);
        entity.setSharedByUserId(userId);
        entity.setIsRecommended(recommended);
        entity.setRecommendedUserIdsJson(recJson);
        entity.setGuideNote(guideNote);
        entity.setCreatedAt(now);
        entity.setUpdatedAt(now);
        groupPaperMapper.insert(entity);

        return buildSingleGroupPaperResp(userId, entity, members);
    }

    /**
     * 批量幂等将个人书架多篇论文共享到指定科研小组。
     * <p>
     * 仅执行一次小组/成员/组长权限校验、一次批量论文归属 IN 校验以及一次已有共享记录 IN 查询；
     * 任一论文缺失或越权即整批事务回滚，已共享论文自动跳过（组长提交推荐/导读变更时按补丁更新）。
     */
    @Transactional(rollbackFor = Exception.class)
    public List<GroupPaperResp> sharePapersToGroupBatch(Long userId,
                                                        Long groupId,
                                                        BatchShareGroupPapersRequest request) {
        if (request == null || request.getPaperIds() == null || request.getPaperIds().isEmpty()) {
            throw BizException.badRequest("paper_ids 不能为空");
        }
        Set<String> uniquePaperIds = new LinkedHashSet<>();
        for (String rawId : request.getPaperIds()) {
            if (StringUtils.hasText(rawId)) {
                uniquePaperIds.add(rawId.trim());
            }
        }
        if (uniquePaperIds.isEmpty()) {
            throw BizException.badRequest("paper_ids 不能为空");
        }
        if (uniquePaperIds.size() > MAX_BATCH_SHARE_SIZE) {
            throw BizException.badRequest("单次最多批量共享 " + MAX_BATCH_SHARE_SIZE + " 篇论文");
        }

        ResearchGroup group = requireGroup(groupId);
        GroupMember me = requireMembership(groupId, userId);

        boolean wantsRecommendOrGuide = Boolean.TRUE.equals(request.getIsRecommended())
                || (request.getRecommendedUserIds() != null && !request.getRecommendedUserIds().isEmpty())
                || StringUtils.hasText(request.getGuideNote());
        boolean isLeader = isLeaderMember(group, me);
        if (wantsRecommendOrGuide && !isLeader) {
            throw BizException.forbidden("仅组长可设置推荐论文与导读笔记");
        }

        // 批量 IN 校验论文存在性与当前用户归属，避免循环查库；任一越权整批回滚
        paperService.assertUserHasPaperDocs(userId, uniquePaperIds);

        List<GroupMember> members = listGroupMembers(groupId);
        Set<Long> memberIds = members.stream().map(GroupMember::getUserId).collect(Collectors.toSet());

        // 一次 IN 查询本组已共享的对应记录，避免 N+1 查询
        List<GroupPaper> existingRows = groupPaperMapper.selectList(
                Wrappers.<GroupPaper>lambdaQuery()
                        .eq(GroupPaper::getGroupId, groupId)
                        .in(GroupPaper::getPaperId, uniquePaperIds)
        );
        Map<String, GroupPaper> existingMap = new HashMap<>();
        if (existingRows != null) {
            for (GroupPaper row : existingRows) {
                existingMap.put(row.getPaperId(), row);
            }
        }

        boolean leaderRequestedChange = isLeader && (request.getIsRecommended() != null
                || request.getRecommendedUserIds() != null
                || request.getGuideNote() != null);
        boolean hasNewPaper = uniquePaperIds.stream().anyMatch(pid -> !existingMap.containsKey(pid));
        boolean recommended = isLeader && Boolean.TRUE.equals(request.getIsRecommended());
        String recJson = hasNewPaper
                ? serializeRecommendedUserIds(recommended, request.getRecommendedUserIds(), memberIds)
                : null;
        String guideNote = (hasNewPaper && isLeader) ? normalizeGuideNote(request.getGuideNote()) : null;
        LocalDateTime now = LocalDateTime.now();

        List<GroupPaper> resultEntities = new ArrayList<>(uniquePaperIds.size());
        for (String paperId : uniquePaperIds) {
            GroupPaper existing = existingMap.get(paperId);
            if (existing != null) {
                if (leaderRequestedChange) {
                    existing = applyRecommendationPatch(
                            existing,
                            memberIds,
                            request.getIsRecommended(),
                            request.getRecommendedUserIds(),
                            request.getGuideNote()
                    );
                }
                resultEntities.add(existing);
                continue;
            }

            GroupPaper entity = new GroupPaper();
            entity.setGroupId(groupId);
            entity.setPaperId(paperId);
            entity.setSharedByUserId(userId);
            entity.setIsRecommended(recommended);
            entity.setRecommendedUserIdsJson(recJson);
            entity.setGuideNote(guideNote);
            entity.setCreatedAt(now);
            entity.setUpdatedAt(now);
            groupPaperMapper.insert(entity);
            resultEntities.add(entity);
        }

        return buildGroupPaperResponses(userId, resultEntities, members);
    }

    @Transactional(rollbackFor = Exception.class)
    public GroupPaperResp updateGroupPaperRecommend(Long userId,
                                                    Long groupId,
                                                    String paperId,
                                                    UpdateGroupPaperRecommendRequest request) {
        if (request == null) {
            throw BizException.badRequest("请求体不能为空");
        }
        ResearchGroup group = requireGroup(groupId);
        GroupMember me = requireMembership(groupId, userId);
        requireLeader(group, me, "仅组长可修改论文推荐范围与导读笔记");

        GroupPaper existing = requireGroupPaper(groupId, paperId);
        List<GroupMember> members = listGroupMembers(groupId);
        Set<Long> memberIds = members.stream().map(GroupMember::getUserId).collect(Collectors.toSet());

        GroupPaper updated = applyRecommendationPatch(
                existing,
                memberIds,
                request.getIsRecommended(),
                request.getRecommendedUserIds(),
                request.getGuideNote()
        );
        return buildSingleGroupPaperResp(userId, updated, members);
    }

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> removeGroupPaper(Long userId, Long groupId, String paperId) {
        ResearchGroup group = requireGroup(groupId);
        GroupMember me = requireMembership(groupId, userId);
        GroupPaper existing = requireGroupPaper(groupId, paperId);

        if (!isLeaderMember(group, me) && !Objects.equals(existing.getSharedByUserId(), userId)) {
            throw BizException.forbidden("仅组长或该论文共享者可移出小组论文库");
        }
        groupPaperMapper.deleteById(existing.getId());

        Map<String, Object> result = new HashMap<>();
        result.put("group_id", groupId);
        result.put("paper_id", paperId);
        result.put("removed", true);
        return result;
    }

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> openGroupPaper(Long userId, Long groupId, String paperId) {
        requireGroup(groupId);
        requireMembership(groupId, userId);
        requireGroupPaper(groupId, paperId);

        paperService.ensurePaperBoundToUser(userId, paperId);

        Map<String, Object> result = new HashMap<>();
        result.put("paper_id", paperId);
        return result;
    }

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> saveGroupPaperToShelf(Long userId, Long groupId, String paperId) {
        requireGroup(groupId);
        requireMembership(groupId, userId);
        requireGroupPaper(groupId, paperId);

        boolean alreadyInShelf = paperService.ensurePaperBoundToUser(
                userId, paperId, PaperService.SOURCE_GROUP_IMPORT);

        Map<String, Object> result = new HashMap<>();
        result.put("paper_id", paperId);
        result.put("in_my_shelf", true);
        result.put("already_in_shelf", alreadyInShelf);
        return result;
    }

    private GroupPaper applyRecommendationPatch(GroupPaper existing,
                                              Set<Long> memberIds,
                                              Boolean requestedRecommended,
                                              List<Long> requestedUserIds,
                                              String requestedGuideNote) {
        boolean nextRecommended = requestedRecommended != null
                ? requestedRecommended
                : Boolean.TRUE.equals(existing.getIsRecommended());

        String nextRecJson;
        if (!nextRecommended) {
            nextRecJson = null;
        } else if (requestedUserIds != null) {
            nextRecJson = serializeRecommendedUserIds(true, requestedUserIds, memberIds);
        } else {
            nextRecJson = existing.getRecommendedUserIdsJson();
        }

        String nextGuideNote = requestedGuideNote != null
                ? normalizeGuideNote(requestedGuideNote)
                : existing.getGuideNote();

        LocalDateTime now = LocalDateTime.now();
        LambdaUpdateWrapper<GroupPaper> wrapper = Wrappers.<GroupPaper>lambdaUpdate()
                .eq(GroupPaper::getId, existing.getId())
                .set(GroupPaper::getIsRecommended, nextRecommended)
                .set(GroupPaper::getRecommendedUserIdsJson, nextRecJson)
                .set(GroupPaper::getGuideNote, nextGuideNote)
                .set(GroupPaper::getUpdatedAt, now);
        groupPaperMapper.update(null, wrapper);

        existing.setIsRecommended(nextRecommended);
        existing.setRecommendedUserIdsJson(nextRecJson);
        existing.setGuideNote(nextGuideNote);
        existing.setUpdatedAt(now);
        return existing;
    }

    private GroupPaperResp buildSingleGroupPaperResp(Long currentUserId,
                                                     GroupPaper gp,
                                                     List<GroupMember> members) {
        List<GroupPaperResp> list = buildGroupPaperResponses(
                currentUserId, Collections.singletonList(gp), members);
        return list.get(0);
    }

    private List<GroupPaperResp> buildGroupPaperResponses(Long currentUserId,
                                                          List<GroupPaper> groupPapers,
                                                          List<GroupMember> members) {
        List<GroupPaper> sortedPapers = new ArrayList<>(groupPapers);
        sortedPapers.sort(Comparator
                .comparing((GroupPaper gp) -> Boolean.TRUE.equals(gp.getIsRecommended())).reversed()
                .thenComparing(GroupPaper::getUpdatedAt, Comparator.nullsLast(Comparator.reverseOrder()))
                .thenComparing(GroupPaper::getId, Comparator.nullsLast(Comparator.reverseOrder())));

        List<String> paperIds = sortedPapers.stream()
                .map(GroupPaper::getPaperId)
                .distinct()
                .collect(Collectors.toList());
        Map<String, PaperDoc> docMap = loadPaperDocMap(paperIds);

        Set<Long> memberIds = new LinkedHashSet<>();
        for (GroupMember m : members) {
            if (m.getUserId() != null) {
                memberIds.add(m.getUserId());
            }
        }

        Map<Long, List<Long>> parsedRecMap = new HashMap<>();
        Set<Long> allUserIds = new HashSet<>(memberIds);
        for (GroupPaper gp : sortedPapers) {
            if (gp.getSharedByUserId() != null) {
                allUserIds.add(gp.getSharedByUserId());
            }
            List<Long> recIds = parseRecommendedUserIds(gp.getRecommendedUserIdsJson());
            parsedRecMap.put(gp.getId(), recIds);
            allUserIds.addAll(recIds);
        }
        Map<Long, String> usernameMap = loadUsernameMap(allUserIds);

        Set<Long> queryRelUserIds = new HashSet<>(memberIds);
        if (currentUserId != null) {
            queryRelUserIds.add(currentUserId);
        }
        Map<String, List<UserPaperRel>> relsByPaper = loadMemberPaperRels(paperIds, queryRelUserIds);

        List<GroupPaperResp> result = new ArrayList<>();
        for (GroupPaper gp : sortedPapers) {
            PaperDoc doc = docMap.get(gp.getPaperId());
            boolean isRec = Boolean.TRUE.equals(gp.getIsRecommended());
            List<Long> recIds = isRec
                    ? parsedRecMap.getOrDefault(gp.getId(), Collections.emptyList())
                    : Collections.emptyList();

            String recommendScope;
            List<GroupSimpleUserResp> recommendedMembers;
            boolean recommendedToMe;
            if (!isRec) {
                recommendScope = null;
                recommendedMembers = Collections.emptyList();
                recommendedToMe = false;
            } else if (recIds.isEmpty()) {
                recommendScope = "ALL";
                recommendedMembers = Collections.emptyList();
                recommendedToMe = true;
            } else {
                recommendScope = "SPECIFIC";
                recommendedMembers = recIds.stream()
                        .map(uid -> GroupSimpleUserResp.builder()
                                .userId(uid)
                                .username(resolveUsername(usernameMap, uid))
                                .build())
                        .collect(Collectors.toList());
                recommendedToMe = recIds.contains(currentUserId);
            }

            List<UserPaperRel> paperRels = relsByPaper.getOrDefault(gp.getPaperId(), Collections.emptyList());
            List<GroupCompletedReaderResp> completedReaders = paperRels.stream()
                    .filter(rel -> memberIds.contains(rel.getUserId()) && Boolean.TRUE.equals(rel.getIsCompleted()))
                    .sorted(Comparator
                            .comparing(UserPaperRel::getCompletedAt, Comparator.nullsLast(Comparator.reverseOrder()))
                            .thenComparing(UserPaperRel::getUserId, Comparator.nullsLast(Comparator.naturalOrder())))
                    .map(rel -> GroupCompletedReaderResp.builder()
                            .userId(rel.getUserId())
                            .username(resolveUsername(usernameMap, rel.getUserId()))
                            .completedAt(rel.getCompletedAt())
                            .build())
                    .collect(Collectors.toList());

            boolean inMyShelf = paperRels.stream()
                    .anyMatch(rel -> Objects.equals(rel.getUserId(), currentUserId));
            boolean myCompleted = paperRels.stream()
                    .anyMatch(rel -> Objects.equals(rel.getUserId(), currentUserId)
                            && Boolean.TRUE.equals(rel.getIsCompleted()));

            String title = doc != null ? doc.getTitle() : gp.getPaperId();
            result.add(GroupPaperResp.builder()
                    .paperId(gp.getPaperId())
                    .title(title)
                    .originalTitle(title)
                    .fileName(doc != null ? doc.getFileName() : gp.getPaperId() + ".pdf")
                    .fileSizeBytes(doc != null && doc.getFileSizeBytes() != null ? doc.getFileSizeBytes() : 0L)
                    .totalPages(doc != null && doc.getTotalPages() != null ? doc.getTotalPages() : 0)
                    .parseStatus(doc != null ? doc.getParseStatus() : "READY")
                    .sharedByUserId(gp.getSharedByUserId())
                    .sharedByUsername(resolveUsername(usernameMap, gp.getSharedByUserId()))
                    .isRecommended(isRec)
                    .recommendScope(recommendScope)
                    .recommendedMembers(recommendedMembers)
                    .recommendedToMe(recommendedToMe)
                    .guideNote(gp.getGuideNote())
                    .createdAt(gp.getCreatedAt())
                    .updatedAt(gp.getUpdatedAt())
                    .completedReaders(completedReaders)
                    .myCompleted(myCompleted)
                    .inMyShelf(inMyShelf)
                    .build());
        }
        return result;
    }

    private ResearchGroup requireGroup(Long groupId) {
        ResearchGroup group = researchGroupMapper.selectById(groupId);
        if (group == null) {
            throw BizException.notFound("科研小组不存在: " + groupId);
        }
        return group;
    }

    private GroupMember findMembership(Long groupId, Long userId) {
        return groupMemberMapper.selectOne(
                Wrappers.<GroupMember>lambdaQuery()
                        .eq(GroupMember::getGroupId, groupId)
                        .eq(GroupMember::getUserId, userId)
        );
    }

    private GroupMember requireMembership(Long groupId, Long userId) {
        GroupMember member = findMembership(groupId, userId);
        if (member == null) {
            throw BizException.forbidden("你不是该科研小组成员，无权访问");
        }
        return member;
    }

    private boolean isLeaderMember(ResearchGroup group, GroupMember member) {
        return member != null && (ROLE_LEADER.equalsIgnoreCase(member.getRole())
                || (group != null && Objects.equals(group.getLeaderUserId(), member.getUserId())));
    }

    private void requireLeader(ResearchGroup group, GroupMember member, String message) {
        if (!isLeaderMember(group, member)) {
            throw BizException.forbidden(message);
        }
    }

    private GroupPaper findGroupPaper(Long groupId, String paperId) {
        return groupPaperMapper.selectOne(
                Wrappers.<GroupPaper>lambdaQuery()
                        .eq(GroupPaper::getGroupId, groupId)
                        .eq(GroupPaper::getPaperId, paperId)
        );
    }

    private GroupPaper requireGroupPaper(Long groupId, String paperId) {
        GroupPaper gp = findGroupPaper(groupId, paperId);
        if (gp == null) {
            throw BizException.notFound("小组共享库中未找到该论文: " + paperId);
        }
        return gp;
    }

    private List<GroupMember> listGroupMembers(Long groupId) {
        List<GroupMember> list = groupMemberMapper.selectList(
                Wrappers.<GroupMember>lambdaQuery().eq(GroupMember::getGroupId, groupId)
        );
        return list != null ? list : Collections.emptyList();
    }

    private int countGroupPapers(Long groupId) {
        Long count = groupPaperMapper.selectCount(
                Wrappers.<GroupPaper>lambdaQuery().eq(GroupPaper::getGroupId, groupId)
        );
        return count != null ? count.intValue() : 0;
    }

    private Map<Long, Integer> countMembersByGroupIds(List<Long> groupIds) {
        if (groupIds == null || groupIds.isEmpty()) {
            return Collections.emptyMap();
        }
        List<GroupMember> rows = groupMemberMapper.selectList(
                Wrappers.<GroupMember>lambdaQuery().in(GroupMember::getGroupId, groupIds)
        );
        Map<Long, Integer> counts = new HashMap<>();
        if (rows != null) {
            for (GroupMember row : rows) {
                counts.merge(row.getGroupId(), 1, Integer::sum);
            }
        }
        return counts;
    }

    private Map<Long, Integer> countPapersByGroupIds(List<Long> groupIds) {
        if (groupIds == null || groupIds.isEmpty()) {
            return Collections.emptyMap();
        }
        List<GroupPaper> rows = groupPaperMapper.selectList(
                Wrappers.<GroupPaper>lambdaQuery().in(GroupPaper::getGroupId, groupIds)
        );
        Map<Long, Integer> counts = new HashMap<>();
        if (rows != null) {
            for (GroupPaper row : rows) {
                counts.merge(row.getGroupId(), 1, Integer::sum);
            }
        }
        return counts;
    }

    private Map<String, PaperDoc> loadPaperDocMap(List<String> paperIds) {
        if (paperIds == null || paperIds.isEmpty()) {
            return Collections.emptyMap();
        }
        List<PaperDoc> docs = paperDocMapper.selectList(
                Wrappers.<PaperDoc>lambdaQuery().in(PaperDoc::getPaperId, paperIds)
        );
        Map<String, PaperDoc> map = new HashMap<>();
        if (docs != null) {
            for (PaperDoc doc : docs) {
                map.put(doc.getPaperId(), doc);
            }
        }
        return map;
    }

    private Map<Long, String> loadUsernameMap(Collection<Long> userIds) {
        if (userIds == null || userIds.isEmpty()) {
            return Collections.emptyMap();
        }
        List<Long> distinctIds = userIds.stream()
                .filter(Objects::nonNull)
                .distinct()
                .collect(Collectors.toList());
        if (distinctIds.isEmpty()) {
            return Collections.emptyMap();
        }
        List<SysUser> users = sysUserMapper.selectList(
                Wrappers.<SysUser>lambdaQuery().in(SysUser::getId, distinctIds)
        );
        Map<Long, String> map = new HashMap<>();
        if (users != null) {
            for (SysUser user : users) {
                map.put(user.getId(), user.getUsername());
            }
        }
        return map;
    }

    private Map<String, List<UserPaperRel>> loadMemberPaperRels(List<String> paperIds, Set<Long> memberIds) {
        if (paperIds == null || paperIds.isEmpty() || memberIds == null || memberIds.isEmpty()) {
            return Collections.emptyMap();
        }
        List<UserPaperRel> rels = userPaperRelMapper.selectList(
                Wrappers.<UserPaperRel>lambdaQuery()
                        .in(UserPaperRel::getPaperId, paperIds)
                        .in(UserPaperRel::getUserId, memberIds)
        );
        Map<String, List<UserPaperRel>> map = new HashMap<>();
        if (rels != null) {
            for (UserPaperRel rel : rels) {
                map.computeIfAbsent(rel.getPaperId(), ignored -> new ArrayList<>()).add(rel);
            }
        }
        return map;
    }

    private String serializeRecommendedUserIds(boolean isRecommended,
                                                List<Long> rawUserIds,
                                                Set<Long> memberIds) {
        if (!isRecommended || rawUserIds == null || rawUserIds.isEmpty()) {
            return null;
        }
        Set<Long> uniqueIds = new LinkedHashSet<>();
        for (Long uid : rawUserIds) {
            if (uid == null || uid <= 0) {
                throw BizException.badRequest("推荐成员 user_id 不合法");
            }
            if (!memberIds.contains(uid)) {
                throw BizException.badRequest("指定推荐成员中包含非本小组成员: " + uid);
            }
            uniqueIds.add(uid);
        }
        try {
            return objectMapper.writeValueAsString(new ArrayList<>(uniqueIds));
        } catch (JsonProcessingException ex) {
            throw new IllegalStateException("序列化 recommended_user_ids 失败: " + ex.getMessage(), ex);
        }
    }

    private List<Long> parseRecommendedUserIds(String json) {
        if (!StringUtils.hasText(json)) {
            return Collections.emptyList();
        }
        try {
            List<Long> raw = objectMapper.readValue(json, LONG_LIST_TYPE);
            if (raw == null || raw.isEmpty()) {
                return Collections.emptyList();
            }
            return raw.stream().filter(Objects::nonNull).distinct().collect(Collectors.toList());
        } catch (Exception ex) {
            return Collections.emptyList();
        }
    }

    private GroupSummaryResp buildSummary(ResearchGroup group,
                                          String myRole,
                                          String leaderUsername,
                                          int memberCount,
                                          int paperCount,
                                          boolean exposeGroupCode) {
        return GroupSummaryResp.builder()
                .id(group.getId())
                .groupCode(exposeGroupCode ? group.getGroupCode() : null)
                .name(group.getName())
                .description(group.getDescription())
                .myRole(myRole)
                .leaderUsername(StringUtils.hasText(leaderUsername)
                        ? leaderUsername
                        : "用户#" + group.getLeaderUserId())
                .memberCount(memberCount)
                .paperCount(paperCount)
                .createdAt(group.getCreatedAt())
                .build();
    }

    private String generateUniqueGroupCode() {
        for (int attempt = 0; attempt < 20; attempt++) {
            StringBuilder sb = new StringBuilder(GROUP_CODE_PREFIX.length() + GROUP_CODE_RANDOM_LEN);
            sb.append(GROUP_CODE_PREFIX);
            for (int i = 0; i < GROUP_CODE_RANDOM_LEN; i++) {
                sb.append(GROUP_CODE_CHARS.charAt(secureRandom.nextInt(GROUP_CODE_CHARS.length())));
            }
            String candidate = sb.toString();
            Long count = researchGroupMapper.selectCount(
                    Wrappers.<ResearchGroup>lambdaQuery().eq(ResearchGroup::getGroupCode, candidate)
            );
            if (count == null || count == 0L) {
                return candidate;
            }
        }
        throw new IllegalStateException("生成唯一小组邀请码失败，请重试");
    }

    private String normalizeGuideNote(String raw) {
        if (!StringUtils.hasText(raw)) {
            return null;
        }
        return truncate(raw.trim(), 5000);
    }

    private String resolveUsername(Map<Long, String> usernameMap, Long userId) {
        if (userId == null) {
            return "未知用户";
        }
        String name = usernameMap.get(userId);
        return StringUtils.hasText(name) ? name : "用户#" + userId;
    }

    private String truncate(String val, int maxLen) {
        if (val == null) {
            return null;
        }
        return val.length() <= maxLen ? val : val.substring(0, maxLen);
    }
}

package com.workbench.controller;

import com.workbench.common.ApiResult;
import com.workbench.config.SecurityUtils;
import com.workbench.dto.BatchShareGroupPapersRequest;
import com.workbench.dto.CreateGroupRequest;
import com.workbench.dto.GroupDetailResp;
import com.workbench.dto.GroupPaperResp;
import com.workbench.dto.GroupSummaryResp;
import com.workbench.dto.JoinGroupRequest;
import com.workbench.dto.ShareGroupPaperRequest;
import com.workbench.dto.UpdateGroupPaperRecommendRequest;
import com.workbench.service.GroupService;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import javax.validation.Valid;
import java.util.List;
import java.util.Map;

/**
 * 科研小组与共享论文库接口（Wave 5A）。
 */
@RestController
@RequestMapping("/api/v1/groups")
@RequiredArgsConstructor
public class GroupController {

    private final GroupService groupService;

    @GetMapping
    public ApiResult<List<GroupSummaryResp>> listMyGroups() {
        return ApiResult.ok(groupService.listMyGroups(SecurityUtils.currentUserId()));
    }

    @PostMapping
    public ApiResult<GroupSummaryResp> createGroup(@Valid @RequestBody CreateGroupRequest request) {
        return ApiResult.ok(groupService.createGroup(SecurityUtils.currentUserId(), request));
    }

    @PostMapping("/join")
    public ApiResult<GroupSummaryResp> joinGroup(@Valid @RequestBody JoinGroupRequest request) {
        return ApiResult.ok(groupService.joinGroup(SecurityUtils.currentUserId(), request));
    }

    @PostMapping("/{groupId}/reset-code")
    public ApiResult<Map<String, Object>> resetGroupCode(@PathVariable("groupId") Long groupId) {
        return ApiResult.ok(groupService.resetGroupCode(SecurityUtils.currentUserId(), groupId));
    }

    @GetMapping("/{groupId}")
    public ApiResult<GroupDetailResp> getGroupDetail(@PathVariable("groupId") Long groupId) {
        return ApiResult.ok(groupService.getGroupDetail(SecurityUtils.currentUserId(), groupId));
    }

    @DeleteMapping("/{groupId}/leave")
    public ApiResult<Map<String, Object>> leaveGroup(@PathVariable("groupId") Long groupId) {
        return ApiResult.ok(groupService.leaveGroup(SecurityUtils.currentUserId(), groupId));
    }

    @DeleteMapping("/{groupId}")
    public ApiResult<Map<String, Object>> deleteGroup(@PathVariable("groupId") Long groupId) {
        return ApiResult.ok(groupService.deleteGroup(SecurityUtils.currentUserId(), groupId));
    }

    @GetMapping("/{groupId}/papers")
    public ApiResult<List<GroupPaperResp>> listGroupPapers(@PathVariable("groupId") Long groupId) {
        return ApiResult.ok(groupService.listGroupPapers(SecurityUtils.currentUserId(), groupId));
    }

    @PostMapping("/{groupId}/papers")
    public ApiResult<GroupPaperResp> sharePaperToGroup(
            @PathVariable("groupId") Long groupId,
            @Valid @RequestBody ShareGroupPaperRequest request) {
        return ApiResult.ok(groupService.sharePaperToGroup(SecurityUtils.currentUserId(), groupId, request));
    }

    @PostMapping("/{groupId}/papers/batch")
    public ApiResult<List<GroupPaperResp>> sharePapersToGroupBatch(
            @PathVariable("groupId") Long groupId,
            @Valid @RequestBody BatchShareGroupPapersRequest request) {
        return ApiResult.ok(groupService.sharePapersToGroupBatch(SecurityUtils.currentUserId(), groupId, request));
    }

    @PatchMapping("/{groupId}/papers/{paperId}")
    public ApiResult<GroupPaperResp> updateGroupPaperRecommend(
            @PathVariable("groupId") Long groupId,
            @PathVariable("paperId") String paperId,
            @Valid @RequestBody UpdateGroupPaperRecommendRequest request) {
        return ApiResult.ok(groupService.updateGroupPaperRecommend(
                SecurityUtils.currentUserId(), groupId, paperId, request));
    }

    @DeleteMapping("/{groupId}/papers/{paperId}")
    public ApiResult<Map<String, Object>> removeGroupPaper(
            @PathVariable("groupId") Long groupId,
            @PathVariable("paperId") String paperId) {
        return ApiResult.ok(groupService.removeGroupPaper(SecurityUtils.currentUserId(), groupId, paperId));
    }

    @PostMapping("/{groupId}/papers/{paperId}/open")
    public ApiResult<Map<String, Object>> openGroupPaper(
            @PathVariable("groupId") Long groupId,
            @PathVariable("paperId") String paperId) {
        return ApiResult.ok(groupService.openGroupPaper(SecurityUtils.currentUserId(), groupId, paperId));
    }

    @PostMapping("/{groupId}/papers/{paperId}/save")
    public ApiResult<Map<String, Object>> saveGroupPaperToShelf(
            @PathVariable("groupId") Long groupId,
            @PathVariable("paperId") String paperId) {
        return ApiResult.ok(groupService.saveGroupPaperToShelf(SecurityUtils.currentUserId(), groupId, paperId));
    }
}

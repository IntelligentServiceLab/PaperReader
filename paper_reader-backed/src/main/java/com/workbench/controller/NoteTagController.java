package com.workbench.controller;

import com.workbench.common.ApiResult;
import com.workbench.config.SecurityUtils;
import com.workbench.dto.AppendNoteTagRequest;
import com.workbench.dto.CreateNoteTagRequest;
import com.workbench.dto.NoteTagResp;
import com.workbench.dto.OrganizeNotePreviewRequest;
import com.workbench.dto.UpdateNoteTagRequest;
import com.workbench.service.NoteTagService;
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
 * MySQL 原生「精读笔记」REST 接口（全套受 JWT 与用户 ACL 强隔离保护）。
 */
@RestController
@RequestMapping("/api/v1")
@RequiredArgsConstructor
public class NoteTagController {

    private final NoteTagService noteTagService;

    @GetMapping("/papers/{paperId}/note-tags")
    public ApiResult<List<NoteTagResp>> listNoteTags(@PathVariable("paperId") String paperId) {
        return ApiResult.ok(noteTagService.listNoteTags(SecurityUtils.currentUserId(), paperId));
    }

    @PostMapping("/papers/{paperId}/note-tags")
    public ApiResult<NoteTagResp> createNoteTag(
            @PathVariable("paperId") String paperId,
            @Valid @RequestBody CreateNoteTagRequest request) {
        return ApiResult.ok(noteTagService.createNoteTag(
                SecurityUtils.currentUserId(), paperId, request));
    }

    @PatchMapping("/note-tags/{id}")
    public ApiResult<NoteTagResp> updateNoteTag(
            @PathVariable("id") Long id,
            @Valid @RequestBody UpdateNoteTagRequest request) {
        return ApiResult.ok(noteTagService.updateNoteTag(
                SecurityUtils.currentUserId(), id, request));
    }

    @PostMapping("/note-tags/{id}/append")
    public ApiResult<NoteTagResp> appendNoteTag(
            @PathVariable("id") Long id,
            @Valid @RequestBody AppendNoteTagRequest request) {
        return ApiResult.ok(noteTagService.appendNoteTag(
                SecurityUtils.currentUserId(), id, request));
    }

    @DeleteMapping("/note-tags/{id}")
    public ApiResult<Map<String, Object>> deleteNoteTag(@PathVariable("id") Long id) {
        return ApiResult.ok(noteTagService.deleteNoteTag(SecurityUtils.currentUserId(), id));
    }

    @PostMapping("/papers/{paperId}/note-tags/organize-preview")
    public ApiResult<Map<String, Object>> organizeNotePreview(
            @PathVariable("paperId") String paperId,
            @Valid @RequestBody OrganizeNotePreviewRequest request) {
        return ApiResult.ok(noteTagService.organizeNotePreview(
                SecurityUtils.currentUserId(), paperId, request));
    }
}

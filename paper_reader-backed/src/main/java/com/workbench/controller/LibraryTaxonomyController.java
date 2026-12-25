package com.workbench.controller;

import com.workbench.common.ApiResult;
import com.workbench.config.SecurityUtils;
import com.workbench.dto.BatchOrganizePapersRequest;
import com.workbench.dto.BatchOrganizePapersResp;
import com.workbench.dto.CollectionResp;
import com.workbench.dto.CreateCollectionRequest;
import com.workbench.dto.CreateTagRequest;
import com.workbench.dto.SetPaperCollectionsRequest;
import com.workbench.dto.SetPaperTagsRequest;
import com.workbench.dto.TagResp;
import com.workbench.dto.UpdateCollectionRequest;
import com.workbench.dto.UpdateTagRequest;
import com.workbench.service.LibraryTaxonomyService;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import javax.validation.Valid;
import java.util.List;
import java.util.Map;

/**
 * 个人论文库合集/文件夹、彩色标签与单事务批量整理接口。
 */
@RestController
@RequestMapping("/api/v1")
@RequiredArgsConstructor
public class LibraryTaxonomyController {

    private final LibraryTaxonomyService libraryTaxonomyService;

    // ==================== 合集 ====================

    @GetMapping("/collections")
    public ApiResult<List<CollectionResp>> listCollections() {
        return ApiResult.ok(libraryTaxonomyService.listCollections(SecurityUtils.currentUserId()));
    }

    @PostMapping("/collections")
    public ApiResult<CollectionResp> createCollection(@Valid @RequestBody CreateCollectionRequest request) {
        return ApiResult.ok(libraryTaxonomyService.createCollection(SecurityUtils.currentUserId(), request));
    }

    @PatchMapping("/collections/{id}")
    public ApiResult<CollectionResp> updateCollection(
            @PathVariable("id") Long id,
            @Valid @RequestBody UpdateCollectionRequest request) {
        return ApiResult.ok(libraryTaxonomyService.updateCollection(SecurityUtils.currentUserId(), id, request));
    }

    @DeleteMapping("/collections/{id}")
    public ApiResult<Map<String, Object>> deleteCollection(@PathVariable("id") Long id) {
        return ApiResult.ok(libraryTaxonomyService.deleteCollection(SecurityUtils.currentUserId(), id));
    }

    // ==================== 标签 ====================

    @GetMapping("/tags")
    public ApiResult<List<TagResp>> listTags() {
        return ApiResult.ok(libraryTaxonomyService.listTags(SecurityUtils.currentUserId()));
    }

    @PostMapping("/tags")
    public ApiResult<TagResp> createTag(@Valid @RequestBody CreateTagRequest request) {
        return ApiResult.ok(libraryTaxonomyService.createTag(SecurityUtils.currentUserId(), request));
    }

    @PatchMapping("/tags/{id}")
    public ApiResult<TagResp> updateTag(
            @PathVariable("id") Long id,
            @Valid @RequestBody UpdateTagRequest request) {
        return ApiResult.ok(libraryTaxonomyService.updateTag(SecurityUtils.currentUserId(), id, request));
    }

    @DeleteMapping("/tags/{id}")
    public ApiResult<Map<String, Object>> deleteTag(@PathVariable("id") Long id) {
        return ApiResult.ok(libraryTaxonomyService.deleteTag(SecurityUtils.currentUserId(), id));
    }

    // ==================== 单篇覆盖设置 & 批量整理 ====================

    @PutMapping("/papers/{paperId}/collections")
    public ApiResult<Map<String, Object>> setPaperCollections(
            @PathVariable("paperId") String paperId,
            @RequestBody SetPaperCollectionsRequest request) {
        return ApiResult.ok(libraryTaxonomyService.setPaperCollections(
                SecurityUtils.currentUserId(),
                paperId,
                request != null ? request.getCollectionIds() : null));
    }

    @PutMapping("/papers/{paperId}/tags")
    public ApiResult<Map<String, Object>> setPaperTags(
            @PathVariable("paperId") String paperId,
            @RequestBody SetPaperTagsRequest request) {
        return ApiResult.ok(libraryTaxonomyService.setPaperTags(
                SecurityUtils.currentUserId(),
                paperId,
                request != null ? request.getTagIds() : null));
    }

    @PostMapping("/papers/batch-organize")
    public ApiResult<BatchOrganizePapersResp> batchOrganize(
            @Valid @RequestBody BatchOrganizePapersRequest request) {
        return ApiResult.ok(libraryTaxonomyService.batchOrganize(SecurityUtils.currentUserId(), request));
    }
}

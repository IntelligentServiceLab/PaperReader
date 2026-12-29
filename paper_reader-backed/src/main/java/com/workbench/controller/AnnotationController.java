package com.workbench.controller;

import com.workbench.common.ApiResult;
import com.workbench.config.SecurityUtils;
import com.workbench.dto.UpdateAnnotationRequest;
import com.workbench.dto.UpdateThreadPinRequest;
import com.workbench.dto.UpdateThreadRequest;
import com.workbench.service.AnnotationService;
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
import java.util.Map;

/**
 * 多用户文档标签与会话隔离接口（ACL 强校验）。
 */
@RestController
@RequestMapping("/api/v1")
@RequiredArgsConstructor
public class AnnotationController {

    private final AnnotationService annotationService;

    @GetMapping("/papers/{paperId}/annotations")
    public ApiResult<Map<String, Object>> listPaperAnnotations(@PathVariable("paperId") String paperId) {
        return ApiResult.ok(annotationService.listPaperAnnotations(SecurityUtils.currentUserId(), paperId));
    }

    @GetMapping("/annotations/{annotationId}")
    public ApiResult<Map<String, Object>> openAnnotation(@PathVariable("annotationId") String annotationId) {
        return ApiResult.ok(annotationService.openAnnotation(SecurityUtils.currentUserId(), annotationId));
    }

    @PatchMapping("/annotations/{annotationId}")
    public ApiResult<Map<String, Object>> updateAnnotation(
            @PathVariable("annotationId") String annotationId,
            @Valid @RequestBody UpdateAnnotationRequest request) {
        return ApiResult.ok(annotationService.updateAnnotation(
                SecurityUtils.currentUserId(), annotationId, request));
    }

    @DeleteMapping("/annotations/{annotationId}")
    public ApiResult<Map<String, Object>> deleteAnnotation(@PathVariable("annotationId") String annotationId) {
        return ApiResult.ok(annotationService.deleteAnnotation(SecurityUtils.currentUserId(), annotationId));
    }

    @GetMapping("/papers/{paperId}/threads")
    public ApiResult<Map<String, Object>> listPaperThreads(@PathVariable("paperId") String paperId) {
        return ApiResult.ok(annotationService.listPaperThreads(SecurityUtils.currentUserId(), paperId));
    }

    @GetMapping("/threads/{threadId}")
    public ApiResult<Map<String, Object>> openThread(@PathVariable("threadId") String threadId) {
        return ApiResult.ok(annotationService.openThread(SecurityUtils.currentUserId(), threadId));
    }

    @PatchMapping("/threads/{threadId}")
    public ApiResult<Map<String, Object>> renameThread(
            @PathVariable("threadId") String threadId,
            @Valid @RequestBody UpdateThreadRequest request) {
        return ApiResult.ok(annotationService.renameThread(
                SecurityUtils.currentUserId(), threadId, request));
    }

    @PatchMapping("/threads/{threadId}/pin")
    public ApiResult<Map<String, Object>> updateThreadPin(
            @PathVariable("threadId") String threadId,
            @RequestBody UpdateThreadPinRequest request) {
        return ApiResult.ok(annotationService.updateThreadPin(
                SecurityUtils.currentUserId(), threadId, request));
    }

    @DeleteMapping("/threads/{threadId}")
    public ApiResult<Map<String, Object>> deleteThread(@PathVariable("threadId") String threadId) {
        return ApiResult.ok(annotationService.deleteThread(SecurityUtils.currentUserId(), threadId));
    }

    @PostMapping("/threads/{threadId}/compact")
    public ApiResult<Map<String, Object>> compactThread(@PathVariable("threadId") String threadId) {
        return ApiResult.ok(annotationService.compactThread(SecurityUtils.currentUserId(), threadId));
    }
}

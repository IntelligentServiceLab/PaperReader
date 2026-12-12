package com.workbench.controller;

import com.workbench.common.ApiResult;
import com.workbench.config.SecurityUtils;
import com.workbench.dto.CreateHighlightRequest;
import com.workbench.dto.HighlightResp;
import com.workbench.dto.UpdateHighlightRequest;
import com.workbench.service.HighlightService;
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
 * Zotero 风格 5 色多行荧光高亮与批注接口（严格按用户隔离）。
 */
@RestController
@RequestMapping("/api/v1")
@RequiredArgsConstructor
public class HighlightController {

    private final HighlightService highlightService;

    @GetMapping("/papers/{paperId}/highlights")
    public ApiResult<List<HighlightResp>> listHighlights(@PathVariable("paperId") String paperId) {
        return ApiResult.ok(highlightService.listHighlights(SecurityUtils.currentUserId(), paperId));
    }

    @PostMapping("/papers/{paperId}/highlights")
    public ApiResult<HighlightResp> createHighlight(
            @PathVariable("paperId") String paperId,
            @Valid @RequestBody CreateHighlightRequest request) {
        return ApiResult.ok(highlightService.createHighlight(
                SecurityUtils.currentUserId(), paperId, request));
    }

    @PatchMapping("/highlights/{id}")
    public ApiResult<HighlightResp> updateHighlight(
            @PathVariable("id") Long id,
            @Valid @RequestBody UpdateHighlightRequest request) {
        return ApiResult.ok(highlightService.updateHighlight(
                SecurityUtils.currentUserId(), id, request));
    }

    @DeleteMapping("/highlights/{id}")
    public ApiResult<Map<String, Object>> deleteHighlight(@PathVariable("id") Long id) {
        return ApiResult.ok(highlightService.deleteHighlight(SecurityUtils.currentUserId(), id));
    }
}

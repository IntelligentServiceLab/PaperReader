package com.workbench.controller;

import com.workbench.common.ApiResult;
import com.workbench.config.SecurityUtils;
import com.workbench.dto.QuickTranslateRequest;
import com.workbench.dto.TranslateLangRequest;
import com.workbench.dto.TranslatePagesRequest;
import com.workbench.service.TranslationProxyService;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import javax.validation.Valid;
import java.util.Map;

/**
 * 论文全文翻译权限校验与代理透传接口（同时兼容 /api/papers 与 /api/v1/papers 前缀）。
 */
@RestController
@RequestMapping({"/api/papers", "/api/v1/papers"})
@RequiredArgsConstructor
public class TranslationController {

    private final TranslationProxyService translationProxyService;

    @GetMapping("/{paperId}/translation")
    public ApiResult<Map<String, Object>> getTranslation(
            @PathVariable("paperId") String paperId,
            @RequestParam(value = "lang", defaultValue = "zh-CN") String lang) {
        return ApiResult.ok(translationProxyService.getTranslation(
                SecurityUtils.currentUserId(), paperId, lang));
    }

    @PostMapping("/{paperId}/translation/pages")
    public SseEmitter translatePages(
            @PathVariable("paperId") String paperId,
            @Valid @RequestBody TranslatePagesRequest request) {
        return translationProxyService.streamPagesTranslation(
                SecurityUtils.currentUserId(), paperId, request);
    }

    @PostMapping("/{paperId}/translation/full")
    public SseEmitter translateFull(
            @PathVariable("paperId") String paperId,
            @RequestBody(required = false) TranslateLangRequest request) {
        return translationProxyService.streamFullTranslation(
                SecurityUtils.currentUserId(), paperId, request);
    }

    @PostMapping("/{paperId}/translation/cancel")
    public ApiResult<Map<String, Object>> cancelTranslation(
            @PathVariable("paperId") String paperId,
            @RequestBody(required = false) TranslateLangRequest request) {
        return ApiResult.ok(translationProxyService.cancelTranslation(
                SecurityUtils.currentUserId(), paperId, request));
    }

    @PostMapping("/{paperId}/translation/blocks/{blockId}/retry")
    public ApiResult<Map<String, Object>> retryBlock(
            @PathVariable("paperId") String paperId,
            @PathVariable("blockId") String blockId,
            @RequestBody(required = false) TranslateLangRequest request) {
        return ApiResult.ok(translationProxyService.retryBlock(
                SecurityUtils.currentUserId(), paperId, blockId, request));
    }

    @PostMapping("/{paperId}/quick-translate")
    public ApiResult<Map<String, Object>> quickTranslate(
            @PathVariable("paperId") String paperId,
            @Valid @RequestBody QuickTranslateRequest request) {
        return ApiResult.ok(translationProxyService.quickTranslate(
                SecurityUtils.currentUserId(), paperId, request));
    }
}

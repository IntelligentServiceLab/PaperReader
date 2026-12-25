package com.workbench.controller;

import com.workbench.common.ApiResult;
import com.workbench.config.SecurityUtils;
import com.workbench.dto.PaperShelfItemResp;
import com.workbench.dto.PaperStatusResp;
import com.workbench.dto.PaperUploadResp;
import com.workbench.dto.UpdatePaperAliasRequest;
import com.workbench.dto.UpdateProgressRequest;
import com.workbench.dto.UpdateReadingStatusRequest;
import com.workbench.service.PaperService;
import lombok.RequiredArgsConstructor;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

import javax.servlet.http.HttpServletResponse;
import javax.validation.Valid;
import java.util.List;
import java.util.Map;

/**
 * 论文书架、PDF 上传秒传、解析进度、阅读进度、移除及 PDF/TOC/裁图代理接口。
 */
@RestController
@RequestMapping("/api/v1/papers")
@RequiredArgsConstructor
public class PaperController {

    private final PaperService paperService;

    @GetMapping
    public ApiResult<List<PaperShelfItemResp>> listPapers() {
        return ApiResult.ok(paperService.listUserPapers(SecurityUtils.currentUserId()));
    }

    @PostMapping(value = "/upload", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ApiResult<PaperUploadResp> uploadPaper(
            @RequestParam("file") MultipartFile file,
            @RequestParam(value = "title", required = false) String title) {
        return ApiResult.ok(paperService.uploadPdf(SecurityUtils.currentUserId(), file, title));
    }

    @GetMapping("/{paperId}/status")
    public ApiResult<PaperStatusResp> getPaperStatus(@PathVariable("paperId") String paperId) {
        return ApiResult.ok(paperService.getPaperStatus(SecurityUtils.currentUserId(), paperId));
    }

    @PostMapping("/{paperId}/enable-ai")
    public ApiResult<PaperStatusResp> enablePaperAi(@PathVariable("paperId") String paperId) {
        return ApiResult.ok(paperService.enablePaperAi(SecurityUtils.currentUserId(), paperId));
    }

    @PatchMapping("/{paperId}")
    public ApiResult<PaperShelfItemResp> renamePaper(
            @PathVariable("paperId") String paperId,
            @Valid @RequestBody UpdatePaperAliasRequest request) {
        return ApiResult.ok(paperService.updatePaperMeta(
                SecurityUtils.currentUserId(), paperId, request));
    }

    @PatchMapping("/{paperId}/reading-status")
    public ApiResult<PaperShelfItemResp> updateReadingStatus(
            @PathVariable("paperId") String paperId,
            @Valid @RequestBody UpdateReadingStatusRequest request) {
        return ApiResult.ok(paperService.updateReadingStatus(
                SecurityUtils.currentUserId(), paperId, request.getReadingStatus()));
    }

    @DeleteMapping("/{paperId}")
    public ApiResult<Map<String, Object>> removePaper(@PathVariable("paperId") String paperId) {
        return ApiResult.ok(paperService.removePaperFromShelf(SecurityUtils.currentUserId(), paperId));
    }

    @PutMapping("/{paperId}/progress")
    public ApiResult<Map<String, Object>> updateProgress(
            @PathVariable("paperId") String paperId,
            @Valid @RequestBody UpdateProgressRequest request) {
        return ApiResult.ok(paperService.updateReadingProgress(
                SecurityUtils.currentUserId(), paperId, request.getLastPage(), request.getTotalPages()));
    }

    @GetMapping("/{paperId}/pdf")
    public void getPaperPdf(@PathVariable("paperId") String paperId, HttpServletResponse response) {
        paperService.streamPaperPdf(SecurityUtils.currentUserId(), paperId, response);
    }

    @GetMapping("/{paperId}/toc")
    public ApiResult<List<Map<String, Object>>> getPaperToc(@PathVariable("paperId") String paperId) {
        return ApiResult.ok(paperService.getPaperToc(SecurityUtils.currentUserId(), paperId));
    }

    @GetMapping("/{paperId}/crop")
    public void getPaperCrop(
            @PathVariable("paperId") String paperId,
            @RequestParam("path") String path,
            HttpServletResponse response) {
        paperService.streamPaperCrop(SecurityUtils.currentUserId(), paperId, path, response);
    }
}

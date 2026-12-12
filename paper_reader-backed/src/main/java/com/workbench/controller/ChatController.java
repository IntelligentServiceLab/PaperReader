package com.workbench.controller;

import com.workbench.common.ApiResult;
import com.workbench.config.SecurityUtils;
import com.workbench.dto.AskRequest;
import com.workbench.dto.InterruptRequest;
import com.workbench.service.ChatProxyService;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import javax.validation.Valid;
import java.util.Map;

/**
 * SSE 流式问答代理与运行中断接口。
 */
@RestController
@RequestMapping("/api/v1")
@RequiredArgsConstructor
public class ChatController {

    private final ChatProxyService chatProxyService;

    @PostMapping("/papers/{paperId}/ask/stream")
    public SseEmitter askStream(
            @PathVariable("paperId") String paperId,
            @Valid @RequestBody AskRequest request) {
        return chatProxyService.askStream(SecurityUtils.currentUserId(), paperId, request);
    }

    @PostMapping("/runs/{runId}/interrupt")
    public ApiResult<Map<String, Object>> interruptRun(
            @PathVariable("runId") String runId,
            @RequestBody(required = false) InterruptRequest request) {
        return ApiResult.ok(chatProxyService.interruptRun(SecurityUtils.currentUserId(), runId, request));
    }
}

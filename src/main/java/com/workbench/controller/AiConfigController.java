package com.workbench.controller;

import com.workbench.common.ApiResult;
import com.workbench.config.SecurityUtils;
import com.workbench.dto.AiConfigResp;
import com.workbench.dto.AiModelsResp;
import com.workbench.dto.TestAiConfigRequest;
import com.workbench.dto.TestAiConfigResp;
import com.workbench.dto.UpdateAiConfigRequest;
import com.workbench.service.UserAiConfigService;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import javax.validation.Valid;

/**
 * 用户个人 AI 模型与 MinerU 密钥配置接口（BYOK）。
 */
@RestController
@RequestMapping("/api/v1/ai-config")
@RequiredArgsConstructor
public class AiConfigController {

    private final UserAiConfigService userAiConfigService;

    @GetMapping
    public ApiResult<AiConfigResp> getConfig() {
        return ApiResult.ok(userAiConfigService.getConfig(SecurityUtils.currentUserId()));
    }

    @PutMapping
    public ApiResult<AiConfigResp> updateConfig(@Valid @RequestBody UpdateAiConfigRequest request) {
        return ApiResult.ok(userAiConfigService.updateConfig(SecurityUtils.currentUserId(), request));
    }

    @PostMapping("/test")
    public ApiResult<TestAiConfigResp> testConfig(@Valid @RequestBody(required = false) TestAiConfigRequest request) {
        return ApiResult.ok(userAiConfigService.testConfig(SecurityUtils.currentUserId(), request));
    }

    @PostMapping("/models")
    public ApiResult<AiModelsResp> listModels(@Valid @RequestBody(required = false) TestAiConfigRequest request) {
        return ApiResult.ok(userAiConfigService.listModels(SecurityUtils.currentUserId(), request));
    }

    @DeleteMapping
    public ApiResult<AiConfigResp> deleteConfig() {
        return ApiResult.ok(userAiConfigService.deleteConfig(SecurityUtils.currentUserId()));
    }
}

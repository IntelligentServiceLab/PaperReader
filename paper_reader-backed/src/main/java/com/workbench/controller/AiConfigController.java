package com.workbench.controller;

import com.workbench.common.ApiResult;
import com.workbench.config.SecurityUtils;
import com.workbench.dto.AiConfigResp;
import com.workbench.dto.AiModelsResp;
import com.workbench.dto.ProviderQuotaResp;
import com.workbench.dto.TestAiConfigRequest;
import com.workbench.dto.TestAiConfigResp;
import com.workbench.dto.UpdateAiConfigRequest;
import com.workbench.dto.UpsertLlmProfileRequest;
import com.workbench.service.UserAiConfigService;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import javax.validation.Valid;
import java.util.Map;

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

    @PostMapping("/profiles")
    public ApiResult<AiConfigResp> createProfile(@Valid @RequestBody UpsertLlmProfileRequest request) {
        return ApiResult.ok(userAiConfigService.createProfile(SecurityUtils.currentUserId(), request));
    }

    @PutMapping("/profiles/{profileId}")
    public ApiResult<AiConfigResp> updateProfile(@PathVariable Long profileId,
                                                 @Valid @RequestBody UpsertLlmProfileRequest request) {
        return ApiResult.ok(userAiConfigService.updateProfile(SecurityUtils.currentUserId(), profileId, request));
    }

    @PostMapping("/profiles/{profileId}/activate")
    public ApiResult<AiConfigResp> activateProfile(@PathVariable Long profileId,
                                                   @RequestBody(required = false) Map<String, String> body) {
        String activePaperId = body != null ? body.get("active_paper_id") : null;
        return ApiResult.ok(userAiConfigService.activateProfile(SecurityUtils.currentUserId(), profileId, activePaperId));
    }

    @PostMapping("/profiles/{profileId}/duplicate")
    public ApiResult<AiConfigResp> duplicateProfile(@PathVariable Long profileId) {
        return ApiResult.ok(userAiConfigService.duplicateProfile(SecurityUtils.currentUserId(), profileId));
    }

    @PostMapping("/profiles/{profileId}/test")
    public ApiResult<TestAiConfigResp> testProfile(@PathVariable Long profileId,
                                                   @Valid @RequestBody(required = false) TestAiConfigRequest request) {
        return ApiResult.ok(userAiConfigService.testProfile(SecurityUtils.currentUserId(), profileId, request));
    }

    @GetMapping("/profiles/{profileId}/quota")
    public ApiResult<ProviderQuotaResp> getProfileQuota(
            @PathVariable Long profileId,
            @RequestParam(value = "refresh", defaultValue = "false") boolean refresh) {
        return ApiResult.ok(userAiConfigService.queryProfileQuota(
                SecurityUtils.currentUserId(), profileId, refresh));
    }

    @DeleteMapping("/profiles/{profileId}")
    public ApiResult<AiConfigResp> deleteProfile(@PathVariable Long profileId) {
        return ApiResult.ok(userAiConfigService.deleteProfile(SecurityUtils.currentUserId(), profileId));
    }
}

package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import lombok.Data;

import javax.validation.constraints.Size;
import java.util.Map;

/**
 * 新增或编辑单条 LLM 供应商配置档案请求。
 */
@Data
public class UpsertLlmProfileRequest {

    @JsonAlias("display_name")
    @Size(max = 64, message = "供应商名称长度不能超过 64")
    private String displayName;

    @JsonAlias("provider_name")
    @Size(max = 64, message = "providerName 长度不能超过 64")
    private String providerName;

    @JsonAlias("base_url")
    @Size(max = 255, message = "baseUrl 长度不能超过 255")
    private String baseUrl;

    @JsonAlias("model_name")
    @Size(max = 128, message = "modelName 长度不能超过 128")
    private String modelName;

    @JsonAlias("api_key")
    @Size(max = 512, message = "apiKey 长度过长")
    private String apiKey;

    @JsonAlias("context_window_tokens")
    private Integer contextWindowTokens;

    @JsonAlias("clear_context_window")
    private Boolean clearContextWindow;

    @JsonAlias("custom_headers")
    private Map<String, String> customHeaders;

    @JsonAlias("activate_immediately")
    private Boolean activateImmediately;

    @JsonAlias("active_paper_id")
    @Size(max = 128, message = "activePaperId 长度不能超过 128")
    private String activePaperId;
}

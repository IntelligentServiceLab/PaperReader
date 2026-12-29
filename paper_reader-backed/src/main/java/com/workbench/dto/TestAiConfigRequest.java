package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import lombok.Data;

import javax.validation.constraints.Size;
import java.util.Map;

/**
 * 测试 LLM API 连通性请求（字段留空时回退使用当前已保存的加密配置）。
 */
@Data
public class TestAiConfigRequest {

    @JsonAlias("profile_id")
    private Long profileId;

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

    @JsonAlias("custom_headers")
    private Map<String, String> customHeaders;
}

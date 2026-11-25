package com.workbench.config;

import lombok.Data;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;

/**
 * 下游 Python FastAPI 服务配置属性。
 */
@Data
@Component
@ConfigurationProperties(prefix = "ai")
public class AiProperties {

    private String pythonBaseUrl = "http://127.0.0.1:8000";

    private long sseTimeoutMs = 600000L;

    private int connectTimeoutMs = 10000;

    private long responseTimeoutMs = 600000L;
}

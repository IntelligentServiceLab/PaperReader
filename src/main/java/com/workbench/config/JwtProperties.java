package com.workbench.config;

import lombok.Data;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;

/**
 * JWT 配置属性（Access Token 默认 30 分钟）。
 */
@Data
@Component
@ConfigurationProperties(prefix = "jwt")
public class JwtProperties {

    private String secret = "local-dev-placeholder-secret-override-via-env-var-32bytes";

    private long expirationMs = 1800000L;
}

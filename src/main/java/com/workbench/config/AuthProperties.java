package com.workbench.config;

import lombok.Data;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;

/**
 * 企业级认证安全配置（Refresh Token Cookie、图形验证码、防爆破锁定策略）。
 */
@Data
@Component
@ConfigurationProperties(prefix = "auth")
public class AuthProperties {

    private int refreshExpirationDays = 14;

    private String refreshCookieName = "workbench_refresh_token";

    private boolean refreshCookieSecure = false;

    private String refreshCookiePath = "/api/v1/auth";

    private int captchaExpireSeconds = 180;

    private int maxFailedLoginAttempts = 5;

    private int lockMinutes = 15;

    public long getRefreshExpirationSeconds() {
        return refreshExpirationDays * 86400L;
    }
}

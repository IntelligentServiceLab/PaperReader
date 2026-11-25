package com.workbench.config;

import com.workbench.common.BizException;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;

/**
 * Spring Security 上下文读取工具。
 */
public final class SecurityUtils {

    private SecurityUtils() {
    }

    public static AuthUserPrincipal currentUser() {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        if (auth == null || !(auth.getPrincipal() instanceof AuthUserPrincipal)) {
            throw BizException.unauthorized("用户未登录或认证信息已失效");
        }
        return (AuthUserPrincipal) auth.getPrincipal();
    }

    public static Long currentUserId() {
        return currentUser().getUserId();
    }
}

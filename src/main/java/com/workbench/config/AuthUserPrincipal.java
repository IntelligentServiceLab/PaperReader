package com.workbench.config;

import lombok.AllArgsConstructor;
import lombok.Data;
import lombok.NoArgsConstructor;

/**
 * 认证上下文中的当前登录用户信息。
 */
@Data
@NoArgsConstructor
@AllArgsConstructor
public class AuthUserPrincipal {

    private Long userId;
    private String username;
    private String role;
}

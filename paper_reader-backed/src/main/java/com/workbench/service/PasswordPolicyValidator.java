package com.workbench.service;

import com.workbench.common.BizException;
import org.springframework.stereotype.Component;

import java.util.regex.Pattern;

/**
 * 用户名与密码强度策略校验器。
 */
@Component
public class PasswordPolicyValidator {

    private static final Pattern USERNAME_PATTERN = Pattern.compile("^[A-Za-z0-9_-]{3,32}$");
    private static final int MIN_PASSWORD_LEN = 8;
    private static final int MAX_PASSWORD_LEN = 64;
    private static final int MIN_CHAR_CATEGORIES = 3;

    public String validateUsername(String rawUsername) {
        if (rawUsername == null) {
            throw BizException.badRequest("用户名不能为空");
        }
        String trimmed = rawUsername.trim();
        if (!USERNAME_PATTERN.matcher(trimmed).matches()) {
            throw BizException.badRequest("用户名需为 3~32 位，仅允许字母、数字、下划线或连字符");
        }
        return trimmed;
    }

    public void validatePassword(String password, String username) {
        if (password == null || password.length() < MIN_PASSWORD_LEN || password.length() > MAX_PASSWORD_LEN) {
            throw BizException.badRequest("密码长度需在 8~64 位之间");
        }
        if (username != null && password.equalsIgnoreCase(username.trim())) {
            throw BizException.badRequest("密码不能与用户名相同");
        }

        boolean hasUpper = false;
        boolean hasLower = false;
        boolean hasDigit = false;
        boolean hasSpecial = false;

        for (int i = 0; i < password.length(); i++) {
            char c = password.charAt(i);
            if (c >= 'A' && c <= 'Z') {
                hasUpper = true;
            } else if (c >= 'a' && c <= 'z') {
                hasLower = true;
            } else if (c >= '0' && c <= '9') {
                hasDigit = true;
            } else if (!Character.isWhitespace(c)) {
                hasSpecial = true;
            }
        }

        int categories = (hasUpper ? 1 : 0)
                + (hasLower ? 1 : 0)
                + (hasDigit ? 1 : 0)
                + (hasSpecial ? 1 : 0);

        if (categories < MIN_CHAR_CATEGORIES) {
            throw BizException.badRequest("密码至少需包含大写字母、小写字母、数字、特殊字符中的 3 类");
        }
    }
}

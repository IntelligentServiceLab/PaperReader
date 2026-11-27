package com.workbench.service;

import com.workbench.common.BizException;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

class PasswordPolicyValidatorTest {

    private final PasswordPolicyValidator validator = new PasswordPolicyValidator();

    @Test
    void validUsernameAndStrongPasswordPass() {
        assertEquals("alice_01-lab", validator.validateUsername(" alice_01-lab "));
        validator.validatePassword("Abc12345", "alice_01-lab");       // 大写 + 小写 + 数字 (3类)
        validator.validatePassword("abc123!@#", "alice_01-lab");      // 小写 + 数字 + 特殊字符 (3类)
        validator.validatePassword("StrongPass@2026", "alice_01-lab"); // 4类
    }

    @Test
    void invalidUsernamesAreRejected() {
        assertThrows(BizException.class, () -> validator.validateUsername("ab"));
        assertThrows(BizException.class, () -> validator.validateUsername("a_very_long_username_over_32_chars_1"));
        assertThrows(BizException.class, () -> validator.validateUsername("alice@example.com"));
        assertThrows(BizException.class, () -> validator.validateUsername("alice bob"));
    }

    @Test
    void weakOrUsernameMatchingPasswordsAreRejected() {
        // 少于 8 位
        assertThrows(BizException.class, () -> validator.validatePassword("Ab1!xyz", "alice"));
        // 仅包含 2 类字符（小写+数字）
        assertThrows(BizException.class, () -> validator.validatePassword("abcd1234", "alice"));
        // 仅包含 2 类字符（大写+小写）
        assertThrows(BizException.class, () -> validator.validatePassword("Abcdefgh", "alice"));
        // 与用户名相同（含大小写变体）
        assertThrows(BizException.class, () -> validator.validatePassword("Alice_01!", "Alice_01!"));
        assertThrows(BizException.class, () -> validator.validatePassword("alice_01!", "Alice_01!"));
    }
}

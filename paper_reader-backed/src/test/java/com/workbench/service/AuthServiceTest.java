package com.workbench.service;

import com.workbench.common.BizException;
import com.workbench.config.AuthProperties;
import com.workbench.config.JwtProperties;
import com.workbench.config.JwtTokenProvider;
import com.workbench.dto.ChangePasswordRequest;
import com.workbench.dto.IssuedTokenPair;
import com.workbench.dto.LoginRequest;
import com.workbench.dto.RegisterRequest;
import com.workbench.dto.UpdateEmailRequest;
import com.workbench.dto.UserProfileResp;
import com.workbench.entity.SysRefreshToken;
import com.workbench.entity.SysUser;
import com.workbench.mapper.SysRefreshTokenMapper;
import com.workbench.mapper.SysUserMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;

import java.time.Instant;
import java.time.LocalDateTime;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class AuthServiceTest {

    @Mock
    private SysUserMapper sysUserMapper;
    @Mock
    private SysRefreshTokenMapper sysRefreshTokenMapper;
    @Mock
    private AuthAuditService authAuditService;

    private PasswordEncoder passwordEncoder;
    private CaptchaServiceTest.MutableClock clock;
    private CaptchaService captchaService;
    private RefreshTokenService refreshTokenService;
    private AuthService authService;

    @BeforeEach
    void setUp() {
        passwordEncoder = new BCryptPasswordEncoder();
        clock = new CaptchaServiceTest.MutableClock(Instant.parse("2026-11-24T12:00:00Z"));
        AuthProperties authProperties = new AuthProperties();
        authProperties.setMaxFailedLoginAttempts(5);
        authProperties.setLockMinutes(15);

        JwtProperties jwtProperties = new JwtProperties();
        jwtProperties.setSecret("unit-test-jwt-secret-key-at-least-32-bytes-long");
        jwtProperties.setExpirationMs(1800_000L);
        JwtTokenProvider jwtProvider = new JwtTokenProvider(jwtProperties);

        captchaService = new CaptchaService(authProperties, clock);
        PasswordPolicyValidator validator = new PasswordPolicyValidator();
        refreshTokenService = new RefreshTokenService(
                sysRefreshTokenMapper, sysUserMapper, jwtProvider, authProperties, authAuditService, clock);

        authService = new AuthService(
                sysUserMapper,
                passwordEncoder,
                captchaService,
                validator,
                refreshTokenService,
                authAuditService,
                authProperties,
                clock
        );
    }

    private LoginRequest buildLoginReq(String identifier, String password) {
        CaptchaService.GeneratedCaptcha captcha = captchaService.generateInternal();
        LoginRequest req = new LoginRequest();
        req.setIdentifier(identifier);
        req.setPassword(password);
        req.setCaptchaId(captcha.resp.getCaptchaId());
        req.setCaptchaCode(captcha.rawCode);
        return req;
    }

    @Test
    void fiveFailedLoginsLockAccountFor15MinutesAndUnlockAfterExpiry() {
        SysUser user = new SysUser();
        user.setId(1L);
        user.setUsername("alice");
        user.setEmail("alice@lab.org");
        user.setPasswordHash(passwordEncoder.encode("StrongPass@1"));
        user.setRole("USER");
        user.setStatus(1);
        user.setFailedLoginAttempts(0);

        when(sysUserMapper.selectOne(any())).thenReturn(user);

        // 前 4 次失败返回 401
        for (int i = 1; i <= 4; i++) {
            BizException ex = assertThrows(BizException.class,
                    () -> authService.login(buildLoginReq("alice", "WrongPass!1"), "127.0.0.1", "UA"));
            assertEquals(401, ex.getCode());
            assertEquals(i, user.getFailedLoginAttempts());
            assertNull(user.getLockedUntil());
        }

        // 第 5 次失败触发 423 锁定 15 分钟
        BizException lockEx = assertThrows(BizException.class,
                () -> authService.login(buildLoginReq("alice", "WrongPass!1"), "127.0.0.1", "UA"));
        assertEquals(423, lockEx.getCode());
        assertEquals(5, user.getFailedLoginAttempts());
        assertNotNull(user.getLockedUntil());

        // 锁定期间即使输入正确密码也拒绝
        BizException stillLocked = assertThrows(BizException.class,
                () -> authService.login(buildLoginReq("alice@lab.org", "StrongPass@1"), "127.0.0.1", "UA"));
        assertEquals(423, stillLocked.getCode());

        // 推进 16 分钟后使用邮箱登录成功，失败计数清零并更新 last_login_at/ip
        clock.advanceSeconds(16 * 60L);
        IssuedTokenPair pair = authService.login(
                buildLoginReq("alice@lab.org", "StrongPass@1"), "192.168.1.50", "Chrome");
        assertNotNull(pair.getAuthResp().getToken());
        assertNotNull(pair.getRefreshToken());
        assertEquals(0, user.getFailedLoginAttempts());
        assertNull(user.getLockedUntil());
        assertEquals("192.168.1.50", user.getLastLoginIp());
        assertNotNull(user.getLastLoginAt());
    }

    @Test
    void changePasswordRevokesAllOldRefreshTokensAndIssuesNewPair() {
        SysUser user = new SysUser();
        user.setId(9L);
        user.setUsername("bob_01");
        user.setPasswordHash(passwordEncoder.encode("OldPass@2026"));
        user.setRole("USER");
        user.setStatus(1);

        when(sysUserMapper.selectById(9L)).thenReturn(user);

        ChangePasswordRequest req = new ChangePasswordRequest();
        req.setOldPassword("OldPass@2026");
        req.setNewPassword("NewPass#2027");

        IssuedTokenPair newPair = authService.changePassword(9L, req, "127.0.0.1", "Edge");
        assertNotNull(newPair.getAuthResp().getToken());
        assertNotNull(newPair.getRefreshToken());
        assertTrue(passwordEncoder.matches("NewPass#2027", user.getPasswordHash()));

        // 验证吊销全部旧 Refresh Token 且签发新令牌入库
        verify(sysRefreshTokenMapper).revokeAllByUserId(eq(9L), any(LocalDateTime.class));
        verify(sysRefreshTokenMapper).insert(any(SysRefreshToken.class));
        verify(authAuditService).record(
                eq(9L), eq("bob_01"), eq("PASSWORD_CHANGE"), eq(true), any(), eq("127.0.0.1"), eq("Edge"));
    }

    @Test
    void registerValidatesCaptchaAndPolicyAndIssuesTokens() {
        CaptchaService.GeneratedCaptcha captcha = captchaService.generateInternal();
        RegisterRequest req = new RegisterRequest();
        req.setUsername("new_user-1");
        req.setEmail("new@lab.org");
        req.setPassword("ValidPass@99");
        req.setCaptchaId(captcha.resp.getCaptchaId());
        req.setCaptchaCode(captcha.rawCode);

        when(sysUserMapper.selectOne(any())).thenReturn(null);

        IssuedTokenPair pair = authService.register(req, "127.0.0.1", "Firefox");
        assertNotNull(pair.getAuthResp().getToken());
        assertNotNull(pair.getRefreshToken());
        assertEquals("new_user-1", pair.getAuthResp().getUser().getUsername());
        verify(sysUserMapper, times(1)).insert(any(SysUser.class));
        verify(sysRefreshTokenMapper, times(1)).insert(any(SysRefreshToken.class));
        verify(authAuditService).record(
                any(), eq("new_user-1"), eq("REGISTER"), eq(true), any(), eq("127.0.0.1"), eq("Firefox"));
    }

    @Test
    void registerRejectsMissingEmail() {
        CaptchaService.GeneratedCaptcha captcha = captchaService.generateInternal();
        RegisterRequest req = new RegisterRequest();
        req.setUsername("no_email_user");
        req.setEmail("   ");
        req.setPassword("ValidPass@99");
        req.setCaptchaId(captcha.resp.getCaptchaId());
        req.setCaptchaCode(captcha.rawCode);

        when(sysUserMapper.selectOne(any())).thenReturn(null);

        BizException ex = assertThrows(BizException.class,
                () -> authService.register(req, "127.0.0.1", "Firefox"));
        assertEquals(400, ex.getCode());
    }

    @Test
    void updateEmailVerifiesPasswordChecksConflictAndNormalizesEmail() {
        SysUser user = new SysUser();
        user.setId(15L);
        user.setUsername("eve");
        user.setEmail("eve_old@lab.org");
        user.setPasswordHash(passwordEncoder.encode("StrongPass@1"));
        user.setRole("USER");
        user.setStatus(1);

        when(sysUserMapper.selectById(15L)).thenReturn(user);

        UpdateEmailRequest wrongPwdReq = new UpdateEmailRequest();
        wrongPwdReq.setCurrentPassword("WrongPass!1");
        wrongPwdReq.setNewEmail("Eve.New@Lab.org");

        BizException wrongPwdEx = assertThrows(BizException.class,
                () -> authService.updateEmail(15L, wrongPwdReq, "127.0.0.1", "Edge"));
        assertEquals(400, wrongPwdEx.getCode());

        UpdateEmailRequest validReq = new UpdateEmailRequest();
        validReq.setCurrentPassword("StrongPass@1");
        validReq.setNewEmail("  Eve.New@Lab.org  ");

        when(sysUserMapper.selectOne(any())).thenReturn(null);

        UserProfileResp updated = authService.updateEmail(15L, validReq, "127.0.0.1", "Edge");
        assertEquals("eve.new@lab.org", updated.getEmail());
        assertEquals("eve.new@lab.org", user.getEmail());
        verify(sysUserMapper).updateById(user);
        verify(authAuditService).record(
                eq(15L), eq("eve"), eq("EMAIL_UPDATE"), eq(true), any(), eq("127.0.0.1"), eq("Edge"));
    }
}

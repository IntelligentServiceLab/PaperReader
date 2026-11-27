package com.workbench.service;

import com.workbench.common.BizException;
import com.workbench.common.HashUtils;
import com.workbench.config.AuthProperties;
import com.workbench.config.JwtProperties;
import com.workbench.config.JwtTokenProvider;
import com.workbench.dto.ForgotPasswordSendCodeRequest;
import com.workbench.dto.ForgotPasswordSendCodeResp;
import com.workbench.dto.ResetPasswordRequest;
import com.workbench.entity.SysPasswordResetCode;
import com.workbench.entity.SysUser;
import com.workbench.mapper.SysPasswordResetCodeMapper;
import com.workbench.mapper.SysRefreshTokenMapper;
import com.workbench.mapper.SysUserMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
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
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class PasswordResetServiceTest {

    @Mock
    private SysUserMapper sysUserMapper;
    @Mock
    private SysPasswordResetCodeMapper sysPasswordResetCodeMapper;
    @Mock
    private SysRefreshTokenMapper sysRefreshTokenMapper;
    @Mock
    private AuthAuditService authAuditService;
    @Mock
    private PasswordResetMailService passwordResetMailService;

    private PasswordEncoder passwordEncoder;
    private CaptchaServiceTest.MutableClock clock;
    private CaptchaService captchaService;
    private PasswordResetService passwordResetService;

    @BeforeEach
    void setUp() {
        passwordEncoder = new BCryptPasswordEncoder();
        clock = new CaptchaServiceTest.MutableClock(Instant.parse("2026-11-25T10:00:00Z"));
        AuthProperties authProperties = new AuthProperties();
        authProperties.setPasswordResetCodeExpireSeconds(600);
        authProperties.setPasswordResetResendCooldownSeconds(60);
        authProperties.setPasswordResetMaxAttempts(5);

        JwtProperties jwtProperties = new JwtProperties();
        jwtProperties.setSecret("unit-test-jwt-secret-key-at-least-32-bytes-long");
        jwtProperties.setExpirationMs(1800_000L);
        JwtTokenProvider jwtProvider = new JwtTokenProvider(jwtProperties);

        captchaService = new CaptchaService(authProperties, clock);
        RefreshTokenService refreshTokenService = new RefreshTokenService(
                sysRefreshTokenMapper, sysUserMapper, jwtProvider, authProperties, authAuditService, clock);

        passwordResetService = new PasswordResetService(
                sysUserMapper,
                sysPasswordResetCodeMapper,
                captchaService,
                new PasswordPolicyValidator(),
                passwordEncoder,
                refreshTokenService,
                authAuditService,
                passwordResetMailService,
                authProperties,
                clock
        );
    }

    private ForgotPasswordSendCodeRequest buildSendReq(String identifier) {
        CaptchaService.GeneratedCaptcha captcha = captchaService.generateInternal();
        ForgotPasswordSendCodeRequest req = new ForgotPasswordSendCodeRequest();
        req.setIdentifier(identifier);
        req.setCaptchaId(captcha.resp.getCaptchaId());
        req.setCaptchaCode(captcha.rawCode);
        return req;
    }

    @Test
    void unknownUserReturnsGenericSuccessWithoutSendingMail() {
        when(sysUserMapper.selectOne(any())).thenReturn(null);

        ForgotPasswordSendCodeResp resp = passwordResetService.sendResetCode(
                buildSendReq("missing_user"), "127.0.0.1", "UA");

        assertNotNull(resp.getMessage());
        assertEquals(60, resp.getCooldownSeconds());
        verify(passwordResetMailService, never()).sendResetCode(anyString(), anyString(), anyString(), anyInt());
        verify(sysPasswordResetCodeMapper, never()).insert(any(SysPasswordResetCode.class));
    }

    @Test
    void sendCodeEnforcesCooldownAndPersistsHashedCode() {
        SysUser user = new SysUser();
        user.setId(5L);
        user.setUsername("alice");
        user.setEmail("alice@lab.org");
        user.setStatus(1);
        user.setPasswordHash(passwordEncoder.encode("OldPass@123"));

        when(sysUserMapper.selectOne(any())).thenReturn(user);
        when(sysPasswordResetCodeMapper.selectOne(any())).thenReturn(null);

        passwordResetService.sendResetCode(buildSendReq("alice"), "127.0.0.1", "Chrome");

        ArgumentCaptor<SysPasswordResetCode> codeEntityCaptor = ArgumentCaptor.forClass(SysPasswordResetCode.class);
        verify(sysPasswordResetCodeMapper).insert(codeEntityCaptor.capture());
        ArgumentCaptor<String> rawCodeCaptor = ArgumentCaptor.forClass(String.class);
        verify(passwordResetMailService).sendResetCode(
                eq("alice@lab.org"), eq("alice"), rawCodeCaptor.capture(), eq(600));

        String rawCode = rawCodeCaptor.getValue();
        assertEquals(6, rawCode.length());
        assertEquals(HashUtils.sha256Hex("5:" + rawCode), codeEntityCaptor.getValue().getCodeHash());

        // 冷却期内再次请求返回 429
        when(sysPasswordResetCodeMapper.selectOne(any())).thenReturn(codeEntityCaptor.getValue());
        BizException cooldownEx = assertThrows(BizException.class,
                () -> passwordResetService.sendResetCode(buildSendReq("alice"), "127.0.0.1", "Chrome"));
        assertEquals(429, cooldownEx.getCode());
    }

    @Test
    void wrongCodesIncrementAttemptsAndInvalidateAfterMaxAttempts() {
        SysUser user = new SysUser();
        user.setId(8L);
        user.setUsername("bob");
        user.setEmail("bob@lab.org");
        user.setStatus(1);
        user.setPasswordHash(passwordEncoder.encode("OldPass@123"));

        SysPasswordResetCode record = new SysPasswordResetCode();
        record.setId(100L);
        record.setUserId(8L);
        record.setEmail("bob@lab.org");
        record.setCodeHash(HashUtils.sha256Hex("8:123456"));
        record.setAttemptCount(0);
        record.setMaxAttempts(5);
        record.setExpiresAt(LocalDateTime.now(clock).plusMinutes(10));

        when(sysUserMapper.selectOne(any())).thenReturn(user);
        when(sysPasswordResetCodeMapper.selectOne(any())).thenReturn(record);

        for (int i = 1; i <= 4; i++) {
            ResetPasswordRequest req = new ResetPasswordRequest();
            req.setIdentifier("bob");
            req.setCode("000000");
            req.setNewPassword("NewPass@456");

            BizException ex = assertThrows(BizException.class,
                    () -> passwordResetService.resetPassword(req, "127.0.0.1", "UA"));
            assertEquals(400, ex.getCode());
            assertEquals(i, record.getAttemptCount());
            assertNull(record.getInvalidatedAt());
        }

        ResetPasswordRequest fifthReq = new ResetPasswordRequest();
        fifthReq.setIdentifier("bob");
        fifthReq.setCode("000000");
        fifthReq.setNewPassword("NewPass@456");

        BizException fifthEx = assertThrows(BizException.class,
                () -> passwordResetService.resetPassword(fifthReq, "127.0.0.1", "UA"));
        assertEquals(400, fifthEx.getCode());
        assertEquals(5, record.getAttemptCount());
        assertNotNull(record.getInvalidatedAt());
    }

    @Test
    void expiredCodeIsRejected() {
        SysUser user = new SysUser();
        user.setId(9L);
        user.setUsername("carol");
        user.setStatus(1);
        user.setPasswordHash(passwordEncoder.encode("OldPass@123"));

        SysPasswordResetCode record = new SysPasswordResetCode();
        record.setId(101L);
        record.setUserId(9L);
        record.setCodeHash(HashUtils.sha256Hex("9:654321"));
        record.setAttemptCount(0);
        record.setMaxAttempts(5);
        record.setExpiresAt(LocalDateTime.now(clock).plusSeconds(600));

        when(sysUserMapper.selectOne(any())).thenReturn(user);
        when(sysPasswordResetCodeMapper.selectOne(any())).thenReturn(record);

        clock.advanceSeconds(601);

        ResetPasswordRequest req = new ResetPasswordRequest();
        req.setIdentifier("carol");
        req.setCode("654321");
        req.setNewPassword("NewPass@456");

        BizException ex = assertThrows(BizException.class,
                () -> passwordResetService.resetPassword(req, "127.0.0.1", "UA"));
        assertEquals(400, ex.getCode());
    }

    @Test
    void validCodeResetsPasswordClearsLockAndRevokesAllTokens() {
        SysUser user = new SysUser();
        user.setId(12L);
        user.setUsername("dave");
        user.setEmail("dave@lab.org");
        user.setStatus(1);
        user.setFailedLoginAttempts(5);
        user.setLockedUntil(LocalDateTime.now(clock).plusMinutes(10));
        user.setPasswordHash(passwordEncoder.encode("OldPass@123"));

        SysPasswordResetCode record = new SysPasswordResetCode();
        record.setId(102L);
        record.setUserId(12L);
        record.setEmail("dave@lab.org");
        record.setCodeHash(HashUtils.sha256Hex("12:246810"));
        record.setAttemptCount(0);
        record.setMaxAttempts(5);
        record.setExpiresAt(LocalDateTime.now(clock).plusMinutes(10));

        when(sysUserMapper.selectOne(any())).thenReturn(user);
        when(sysPasswordResetCodeMapper.selectOne(any())).thenReturn(record);

        // 新密码不能与原密码相同
        ResetPasswordRequest samePwdReq = new ResetPasswordRequest();
        samePwdReq.setIdentifier("dave@lab.org");
        samePwdReq.setCode("246810");
        samePwdReq.setNewPassword("OldPass@123");
        assertThrows(BizException.class,
                () -> passwordResetService.resetPassword(samePwdReq, "127.0.0.1", "Chrome"));

        // 合法新密码重置成功
        ResetPasswordRequest validReq = new ResetPasswordRequest();
        validReq.setIdentifier("dave@lab.org");
        validReq.setCode("246810");
        validReq.setNewPassword("BrandNew@2027");

        passwordResetService.resetPassword(validReq, "127.0.0.1", "Chrome");

        assertTrue(passwordEncoder.matches("BrandNew@2027", user.getPasswordHash()));
        assertEquals(0, user.getFailedLoginAttempts());
        assertNull(user.getLockedUntil());
        assertNotNull(record.getUsedAt());
        verify(sysRefreshTokenMapper).revokeAllByUserId(eq(12L), any(LocalDateTime.class));
        verify(authAuditService).record(
                eq(12L), eq("dave"), eq("PASSWORD_RESET_SUCCESS"), eq(true), anyString(), eq("127.0.0.1"), eq("Chrome"));
    }
}

package com.workbench.service;

import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.workbench.common.BizException;
import com.workbench.common.HashUtils;
import com.workbench.config.AuthProperties;
import com.workbench.dto.ForgotPasswordSendCodeRequest;
import com.workbench.dto.ForgotPasswordSendCodeResp;
import com.workbench.dto.ResetPasswordRequest;
import com.workbench.entity.SysPasswordResetCode;
import com.workbench.entity.SysUser;
import com.workbench.mapper.SysPasswordResetCodeMapper;
import com.workbench.mapper.SysUserMapper;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.LocalDateTime;
import java.util.Locale;

/**
 * 忘记密码服务：图形验证码前置校验 + 6 位一次性邮箱验证码 + 尝试次数限制 + 全端令牌吊销。
 */
@Service
public class PasswordResetService {

    private static final String GENERIC_SEND_MESSAGE =
            "如果该账号存在且已绑定邮箱，6 位验证码已发送至对应邮箱";

    private final SysUserMapper sysUserMapper;
    private final SysPasswordResetCodeMapper sysPasswordResetCodeMapper;
    private final CaptchaService captchaService;
    private final PasswordPolicyValidator passwordPolicyValidator;
    private final PasswordEncoder passwordEncoder;
    private final RefreshTokenService refreshTokenService;
    private final AuthAuditService authAuditService;
    private final PasswordResetMailService passwordResetMailService;
    private final AuthProperties authProperties;
    private final Clock clock;
    private final SecureRandom secureRandom = new SecureRandom();

    @Autowired
    public PasswordResetService(SysUserMapper sysUserMapper,
                                SysPasswordResetCodeMapper sysPasswordResetCodeMapper,
                                CaptchaService captchaService,
                                PasswordPolicyValidator passwordPolicyValidator,
                                PasswordEncoder passwordEncoder,
                                RefreshTokenService refreshTokenService,
                                AuthAuditService authAuditService,
                                PasswordResetMailService passwordResetMailService,
                                AuthProperties authProperties) {
        this(
                sysUserMapper,
                sysPasswordResetCodeMapper,
                captchaService,
                passwordPolicyValidator,
                passwordEncoder,
                refreshTokenService,
                authAuditService,
                passwordResetMailService,
                authProperties,
                Clock.systemDefaultZone()
        );
    }

    PasswordResetService(SysUserMapper sysUserMapper,
                         SysPasswordResetCodeMapper sysPasswordResetCodeMapper,
                         CaptchaService captchaService,
                         PasswordPolicyValidator passwordPolicyValidator,
                         PasswordEncoder passwordEncoder,
                         RefreshTokenService refreshTokenService,
                         AuthAuditService authAuditService,
                         PasswordResetMailService passwordResetMailService,
                         AuthProperties authProperties,
                         Clock clock) {
        this.sysUserMapper = sysUserMapper;
        this.sysPasswordResetCodeMapper = sysPasswordResetCodeMapper;
        this.captchaService = captchaService;
        this.passwordPolicyValidator = passwordPolicyValidator;
        this.passwordEncoder = passwordEncoder;
        this.refreshTokenService = refreshTokenService;
        this.authAuditService = authAuditService;
        this.passwordResetMailService = passwordResetMailService;
        this.authProperties = authProperties;
        this.clock = clock;
    }

    @Transactional(rollbackFor = Exception.class)
    public ForgotPasswordSendCodeResp sendResetCode(ForgotPasswordSendCodeRequest request,
                                                    String clientIp,
                                                    String userAgent) {
        captchaService.verifyAndConsume(request.getCaptchaId(), request.getCaptchaCode());

        int cooldownSeconds = authProperties.getPasswordResetResendCooldownSeconds();
        int expireSeconds = authProperties.getPasswordResetCodeExpireSeconds();
        ForgotPasswordSendCodeResp genericResp = ForgotPasswordSendCodeResp.builder()
                .message(GENERIC_SEND_MESSAGE)
                .cooldownSeconds(cooldownSeconds)
                .expiresInSeconds(expireSeconds)
                .build();

        String identifier = request.getIdentifier().trim();
        SysUser user = findUserByIdentifier(identifier);
        if (user == null) {
            authAuditService.record(null, identifier, "PASSWORD_RESET_SEND", false,
                    "找回密码账号不存在（静默返回）", clientIp, userAgent);
            return genericResp;
        }
        if (user.getStatus() == null || user.getStatus() != 1) {
            authAuditService.record(user.getId(), identifier, "PASSWORD_RESET_SEND", false,
                    "账号已被禁用（静默返回）", clientIp, userAgent);
            return genericResp;
        }
        if (!StringUtils.hasText(user.getEmail())) {
            authAuditService.record(user.getId(), identifier, "PASSWORD_RESET_SEND", false,
                    "账号未绑定邮箱（静默返回）", clientIp, userAgent);
            return genericResp;
        }

        LocalDateTime now = LocalDateTime.now(clock);
        SysPasswordResetCode latest = sysPasswordResetCodeMapper.selectOne(
                Wrappers.<SysPasswordResetCode>lambdaQuery()
                        .eq(SysPasswordResetCode::getUserId, user.getId())
                        .orderByDesc(SysPasswordResetCode::getId)
                        .last("LIMIT 1")
        );
        if (latest != null && latest.getCreatedAt() != null) {
            LocalDateTime nextAllowedAt = latest.getCreatedAt().plusSeconds(cooldownSeconds);
            if (nextAllowedAt.isAfter(now)) {
                long waitSeconds = Math.max(1L, Duration.between(now, nextAllowedAt).getSeconds());
                throw new BizException(HttpStatus.TOO_MANY_REQUESTS,
                        "请求过于频繁，请 " + waitSeconds + " 秒后再试");
            }
        }

        sysPasswordResetCodeMapper.invalidateActiveByUserId(user.getId(), now);

        String rawCode = String.format(Locale.ROOT, "%06d", secureRandom.nextInt(1_000_000));
        String codeHash = HashUtils.sha256Hex(user.getId() + ":" + rawCode);
        String targetEmail = user.getEmail().trim().toLowerCase(Locale.ROOT);

        SysPasswordResetCode entity = new SysPasswordResetCode();
        entity.setUserId(user.getId());
        entity.setEmail(targetEmail);
        entity.setCodeHash(codeHash);
        entity.setAttemptCount(0);
        entity.setMaxAttempts(authProperties.getPasswordResetMaxAttempts());
        entity.setExpiresAt(now.plusSeconds(expireSeconds));
        entity.setClientIp(truncateIp(clientIp));
        entity.setCreatedAt(now);
        sysPasswordResetCodeMapper.insert(entity);

        passwordResetMailService.sendResetCode(targetEmail, user.getUsername(), rawCode, expireSeconds);
        authAuditService.record(user.getId(), identifier, "PASSWORD_RESET_SEND", true,
                "已发送密码重置验证码", clientIp, userAgent);
        return genericResp;
    }

    @Transactional(rollbackFor = Exception.class, noRollbackFor = BizException.class)
    public void resetPassword(ResetPasswordRequest request, String clientIp, String userAgent) {
        String identifier = request.getIdentifier().trim();
        SysUser user = findUserByIdentifier(identifier);
        if (user == null || user.getStatus() == null || user.getStatus() != 1) {
            authAuditService.record(user != null ? user.getId() : null, identifier,
                    "PASSWORD_RESET_FAIL", false, "账号不存在或已禁用", clientIp, userAgent);
            throw BizException.badRequest("验证码无效或已过期，请重新获取");
        }

        LocalDateTime now = LocalDateTime.now(clock);
        SysPasswordResetCode record = sysPasswordResetCodeMapper.selectOne(
                Wrappers.<SysPasswordResetCode>lambdaQuery()
                        .eq(SysPasswordResetCode::getUserId, user.getId())
                        .isNull(SysPasswordResetCode::getUsedAt)
                        .isNull(SysPasswordResetCode::getInvalidatedAt)
                        .orderByDesc(SysPasswordResetCode::getId)
                        .last("LIMIT 1")
        );
        if (record == null || record.getExpiresAt() == null || !record.getExpiresAt().isAfter(now)) {
            authAuditService.record(user.getId(), user.getUsername(), "PASSWORD_RESET_FAIL", false,
                    "重置验证码不存在或已过期", clientIp, userAgent);
            throw BizException.badRequest("验证码无效或已过期，请重新获取");
        }

        int maxAttempts = record.getMaxAttempts() != null
                ? record.getMaxAttempts()
                : authProperties.getPasswordResetMaxAttempts();
        int attempts = record.getAttemptCount() != null ? record.getAttemptCount() : 0;
        if (attempts >= maxAttempts) {
            record.setInvalidatedAt(now);
            sysPasswordResetCodeMapper.updateById(record);
            throw BizException.badRequest("验证码已失效，请重新获取");
        }

        String submittedHash = HashUtils.sha256Hex(user.getId() + ":" + request.getCode().trim());
        boolean matches = MessageDigest.isEqual(
                submittedHash.getBytes(StandardCharsets.UTF_8),
                record.getCodeHash().getBytes(StandardCharsets.UTF_8)
        );
        if (!matches) {
            int nextAttempts = attempts + 1;
            record.setAttemptCount(nextAttempts);
            if (nextAttempts >= maxAttempts) {
                record.setInvalidatedAt(now);
            }
            sysPasswordResetCodeMapper.updateById(record);
            authAuditService.record(user.getId(), user.getUsername(), "PASSWORD_RESET_FAIL", false,
                    "邮箱验证码错误(" + nextAttempts + "/" + maxAttempts + ")", clientIp, userAgent);
            if (nextAttempts >= maxAttempts) {
                throw BizException.badRequest("验证码错误次数过多已失效，请重新获取");
            }
            throw BizException.badRequest("邮箱验证码错误");
        }

        passwordPolicyValidator.validatePassword(request.getNewPassword(), user.getUsername());
        if (passwordEncoder.matches(request.getNewPassword(), user.getPasswordHash())) {
            throw BizException.badRequest("新密码不能与原密码相同");
        }

        user.setPasswordHash(passwordEncoder.encode(request.getNewPassword()));
        user.setFailedLoginAttempts(0);
        user.setLockedUntil(null);
        user.setUpdatedAt(now);
        sysUserMapper.updateById(user);

        record.setUsedAt(now);
        sysPasswordResetCodeMapper.updateById(record);
        sysPasswordResetCodeMapper.invalidateActiveByUserId(user.getId(), now);

        refreshTokenService.revokeAllForUser(user.getId());
        authAuditService.record(user.getId(), user.getUsername(), "PASSWORD_RESET_SUCCESS", true,
                "通过邮箱验证码重置密码并吊销全部旧令牌", clientIp, userAgent);
    }

    private SysUser findUserByIdentifier(String identifier) {
        String normalizedEmail = identifier.toLowerCase(Locale.ROOT);
        return sysUserMapper.selectOne(
                Wrappers.<SysUser>lambdaQuery()
                        .eq(SysUser::getUsername, identifier)
                        .or()
                        .eq(SysUser::getEmail, normalizedEmail)
        );
    }

    private String truncateIp(String clientIp) {
        if (clientIp == null) {
            return null;
        }
        String trimmed = clientIp.trim();
        return trimmed.length() <= 64 ? trimmed : trimmed.substring(0, 64);
    }
}

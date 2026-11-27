package com.workbench.service;

import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.workbench.common.BizException;
import com.workbench.config.AuthProperties;
import com.workbench.dto.ChangePasswordRequest;
import com.workbench.dto.IssuedTokenPair;
import com.workbench.dto.LoginRequest;
import com.workbench.dto.RegisterRequest;
import com.workbench.dto.UpdateEmailRequest;
import com.workbench.dto.UserProfileResp;
import com.workbench.entity.SysUser;
import com.workbench.mapper.SysUserMapper;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import java.time.Clock;
import java.time.LocalDateTime;
import java.util.Locale;

/**
 * 企业级用户认证服务：图形验证码、密码策略、用户名/邮箱登录、防爆破锁定、双令牌轮换与改密吊销。
 */
@Service
public class AuthService {

    private final SysUserMapper sysUserMapper;
    private final PasswordEncoder passwordEncoder;
    private final CaptchaService captchaService;
    private final PasswordPolicyValidator passwordPolicyValidator;
    private final RefreshTokenService refreshTokenService;
    private final AuthAuditService authAuditService;
    private final AuthProperties authProperties;
    private final Clock clock;

    @Autowired
    public AuthService(SysUserMapper sysUserMapper,
                       PasswordEncoder passwordEncoder,
                       CaptchaService captchaService,
                       PasswordPolicyValidator passwordPolicyValidator,
                       RefreshTokenService refreshTokenService,
                       AuthAuditService authAuditService,
                       AuthProperties authProperties) {
        this(
                sysUserMapper,
                passwordEncoder,
                captchaService,
                passwordPolicyValidator,
                refreshTokenService,
                authAuditService,
                authProperties,
                Clock.systemDefaultZone()
        );
    }

    AuthService(SysUserMapper sysUserMapper,
                PasswordEncoder passwordEncoder,
                CaptchaService captchaService,
                PasswordPolicyValidator passwordPolicyValidator,
                RefreshTokenService refreshTokenService,
                AuthAuditService authAuditService,
                AuthProperties authProperties,
                Clock clock) {
        this.sysUserMapper = sysUserMapper;
        this.passwordEncoder = passwordEncoder;
        this.captchaService = captchaService;
        this.passwordPolicyValidator = passwordPolicyValidator;
        this.refreshTokenService = refreshTokenService;
        this.authAuditService = authAuditService;
        this.authProperties = authProperties;
        this.clock = clock;
    }

    @Transactional(rollbackFor = Exception.class)
    public IssuedTokenPair register(RegisterRequest request, String clientIp, String userAgent) {
        captchaService.verifyAndConsume(request.getCaptchaId(), request.getCaptchaCode());

        String username = passwordPolicyValidator.validateUsername(request.getUsername());
        passwordPolicyValidator.validatePassword(request.getPassword(), username);

        SysUser existingByName = sysUserMapper.selectOne(
                Wrappers.<SysUser>lambdaQuery().eq(SysUser::getUsername, username)
        );
        if (existingByName != null) {
            throw BizException.conflict("用户名已存在: " + username);
        }

        String email = StringUtils.hasText(request.getEmail())
                ? request.getEmail().trim().toLowerCase(Locale.ROOT)
                : null;
        if (email == null) {
            throw BizException.badRequest("邮箱不能为空");
        }
        SysUser existingByEmail = sysUserMapper.selectOne(
                Wrappers.<SysUser>lambdaQuery().eq(SysUser::getEmail, email)
        );
        if (existingByEmail != null) {
            throw BizException.conflict("邮箱已被注册: " + email);
        }

        LocalDateTime now = LocalDateTime.now(clock);
        SysUser user = new SysUser();
        user.setUsername(username);
        user.setEmail(email);
        user.setPasswordHash(passwordEncoder.encode(request.getPassword()));
        user.setRole("USER");
        user.setStatus(1);
        user.setFailedLoginAttempts(0);
        user.setLockedUntil(null);
        user.setLastLoginAt(now);
        user.setLastLoginIp(truncateIp(clientIp));
        user.setCreatedAt(now);
        user.setUpdatedAt(now);
        sysUserMapper.insert(user);

        IssuedTokenPair pair = refreshTokenService.issueTokenPair(user, null, clientIp, userAgent);
        authAuditService.record(user.getId(), username, "REGISTER", true, "用户注册成功", clientIp, userAgent);
        return pair;
    }

    @Transactional(rollbackFor = Exception.class, noRollbackFor = BizException.class)
    public IssuedTokenPair login(LoginRequest request, String clientIp, String userAgent) {
        captchaService.verifyAndConsume(request.getCaptchaId(), request.getCaptchaCode());

        String identifier = request.getIdentifier().trim();
        LocalDateTime now = LocalDateTime.now(clock);

        SysUser user = sysUserMapper.selectOne(
                Wrappers.<SysUser>lambdaQuery()
                        .eq(SysUser::getUsername, identifier)
                        .or()
                        .eq(SysUser::getEmail, identifier.toLowerCase(Locale.ROOT))
        );

        if (user != null && user.getLockedUntil() != null && user.getLockedUntil().isAfter(now)) {
            authAuditService.record(user.getId(), identifier, "LOGIN_FAIL", false, "账号锁定期间尝试登录", clientIp, userAgent);
            throw new BizException(HttpStatus.LOCKED, "账号已临时锁定，请稍后再试");
        }

        if (user == null || !passwordEncoder.matches(request.getPassword(), user.getPasswordHash())) {
            handleFailedLogin(user, identifier, now, clientIp, userAgent);
            throw BizException.unauthorized("用户名或密码错误");
        }

        if (user.getStatus() == null || user.getStatus() != 1) {
            authAuditService.record(user.getId(), identifier, "LOGIN_FAIL", false, "账号已被禁用", clientIp, userAgent);
            throw BizException.forbidden("账号已被禁用");
        }

        user.setFailedLoginAttempts(0);
        user.setLockedUntil(null);
        user.setLastLoginAt(now);
        user.setLastLoginIp(truncateIp(clientIp));
        user.setUpdatedAt(now);
        sysUserMapper.updateById(user);

        IssuedTokenPair pair = refreshTokenService.issueTokenPair(user, null, clientIp, userAgent);
        authAuditService.record(user.getId(), identifier, "LOGIN_SUCCESS", true, "登录成功", clientIp, userAgent);
        return pair;
    }

    public IssuedTokenPair refresh(String rawRefreshToken, String clientIp, String userAgent) {
        return refreshTokenService.rotateRefreshToken(rawRefreshToken, clientIp, userAgent);
    }

    public void logout(String rawRefreshToken, String clientIp, String userAgent) {
        refreshTokenService.revokeByRawToken(rawRefreshToken, clientIp, userAgent);
    }

    @Transactional(rollbackFor = Exception.class)
    public void logoutAll(Long userId, String clientIp, String userAgent) {
        refreshTokenService.revokeAllForUser(userId);
        authAuditService.record(userId, "user:" + userId, "LOGOUT", true, "用户全端登出，吊销全部 Refresh Token", clientIp, userAgent);
    }

    @Transactional(rollbackFor = Exception.class, noRollbackFor = BizException.class)
    public IssuedTokenPair changePassword(Long userId,
                                          ChangePasswordRequest request,
                                          String clientIp,
                                          String userAgent) {
        SysUser user = sysUserMapper.selectById(userId);
        if (user == null) {
            throw BizException.notFound("用户不存在");
        }
        if (!passwordEncoder.matches(request.getOldPassword(), user.getPasswordHash())) {
            authAuditService.record(userId, user.getUsername(), "PASSWORD_CHANGE", false, "修改密码失败：原密码错误", clientIp, userAgent);
            throw BizException.badRequest("原密码错误");
        }

        passwordPolicyValidator.validatePassword(request.getNewPassword(), user.getUsername());
        if (passwordEncoder.matches(request.getNewPassword(), user.getPasswordHash())) {
            throw BizException.badRequest("新密码不能与原密码相同");
        }

        LocalDateTime now = LocalDateTime.now(clock);
        user.setPasswordHash(passwordEncoder.encode(request.getNewPassword()));
        user.setUpdatedAt(now);
        sysUserMapper.updateById(user);

        // 吊销该用户全部旧 Refresh Token，并签发新双令牌
        refreshTokenService.revokeAllForUser(userId);
        IssuedTokenPair pair = refreshTokenService.issueTokenPair(user, null, clientIp, userAgent);
        authAuditService.record(userId, user.getUsername(), "PASSWORD_CHANGE", true, "修改密码成功并吊销全部旧令牌", clientIp, userAgent);
        return pair;
    }

    @Transactional(rollbackFor = Exception.class, noRollbackFor = BizException.class)
    public UserProfileResp updateEmail(Long userId,
                                       UpdateEmailRequest request,
                                       String clientIp,
                                       String userAgent) {
        SysUser user = sysUserMapper.selectById(userId);
        if (user == null) {
            throw BizException.notFound("用户不存在");
        }
        if (!passwordEncoder.matches(request.getCurrentPassword(), user.getPasswordHash())) {
            authAuditService.record(userId, user.getUsername(), "EMAIL_UPDATE", false,
                    "修改邮箱失败：当前密码错误", clientIp, userAgent);
            throw BizException.badRequest("当前密码错误");
        }

        String newEmail = request.getNewEmail().trim().toLowerCase(Locale.ROOT);
        SysUser existingByEmail = sysUserMapper.selectOne(
                Wrappers.<SysUser>lambdaQuery()
                        .eq(SysUser::getEmail, newEmail)
                        .ne(SysUser::getId, userId)
        );
        if (existingByEmail != null) {
            throw BizException.conflict("邮箱已被其他账号使用: " + newEmail);
        }

        LocalDateTime now = LocalDateTime.now(clock);
        user.setEmail(newEmail);
        user.setUpdatedAt(now);
        sysUserMapper.updateById(user);

        authAuditService.record(userId, user.getUsername(), "EMAIL_UPDATE", true,
                "绑定/修改邮箱成功: " + newEmail, clientIp, userAgent);
        return toUserProfileResp(user);
    }

    public UserProfileResp getUserProfile(Long userId) {
        SysUser user = sysUserMapper.selectById(userId);
        if (user == null) {
            throw BizException.notFound("用户不存在");
        }
        return toUserProfileResp(user);
    }

    private UserProfileResp toUserProfileResp(SysUser user) {
        return UserProfileResp.builder()
                .id(user.getId())
                .username(user.getUsername())
                .email(user.getEmail())
                .role(user.getRole())
                .status(user.getStatus())
                .lastLoginAt(user.getLastLoginAt())
                .createdAt(user.getCreatedAt())
                .build();
    }

    private void handleFailedLogin(SysUser user,
                                   String identifier,
                                   LocalDateTime now,
                                   String clientIp,
                                   String userAgent) {
        if (user == null) {
            authAuditService.record(null, identifier, "LOGIN_FAIL", false, "账号不存在", clientIp, userAgent);
            return;
        }
        int baseAttempts = (user.getLockedUntil() != null && !user.getLockedUntil().isAfter(now))
                ? 0
                : (user.getFailedLoginAttempts() == null ? 0 : user.getFailedLoginAttempts());
        int attempts = baseAttempts + 1;
        user.setFailedLoginAttempts(attempts);
        user.setUpdatedAt(now);

        int maxAttempts = authProperties.getMaxFailedLoginAttempts();
        if (attempts >= maxAttempts) {
            int lockMinutes = authProperties.getLockMinutes();
            user.setLockedUntil(now.plusMinutes(lockMinutes));
            sysUserMapper.updateById(user);
            authAuditService.record(user.getId(), identifier, "LOGIN_FAIL", false,
                    "密码连续错误 " + attempts + " 次，账号已锁定 " + lockMinutes + " 分钟", clientIp, userAgent);
            throw new BizException(HttpStatus.LOCKED,
                    "密码连续错误 " + attempts + " 次，账号已锁定 " + lockMinutes + " 分钟");
        }

        user.setLockedUntil(null);
        sysUserMapper.updateById(user);
        authAuditService.record(user.getId(), identifier, "LOGIN_FAIL", false,
                "密码错误(" + attempts + "/" + maxAttempts + ")", clientIp, userAgent);
    }

    private String truncateIp(String clientIp) {
        if (clientIp == null) {
            return null;
        }
        String trimmed = clientIp.trim();
        return trimmed.length() <= 64 ? trimmed : trimmed.substring(0, 64);
    }
}

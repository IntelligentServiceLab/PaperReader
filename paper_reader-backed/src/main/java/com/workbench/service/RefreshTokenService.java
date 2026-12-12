package com.workbench.service;

import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.workbench.common.BizException;
import com.workbench.common.HashUtils;
import com.workbench.config.AuthProperties;
import com.workbench.config.JwtTokenProvider;
import com.workbench.dto.AuthLoginResp;
import com.workbench.dto.IssuedTokenPair;
import com.workbench.dto.UserProfileResp;
import com.workbench.entity.SysRefreshToken;
import com.workbench.entity.SysUser;
import com.workbench.mapper.SysRefreshTokenMapper;
import com.workbench.mapper.SysUserMapper;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.ResponseCookie;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import java.security.SecureRandom;
import java.time.Clock;
import java.time.LocalDateTime;
import java.util.Base64;
import java.util.UUID;

/**
 * 双令牌轮换与重放检测服务（Access JWT + HttpOnly Refresh Token）。
 */
@Service
public class RefreshTokenService {

    private static final int REFRESH_TOKEN_BYTES = 32;

    private final SysRefreshTokenMapper sysRefreshTokenMapper;
    private final SysUserMapper sysUserMapper;
    private final JwtTokenProvider jwtTokenProvider;
    private final AuthProperties authProperties;
    private final AuthAuditService authAuditService;
    private final Clock clock;
    private final SecureRandom secureRandom = new SecureRandom();

    @Autowired
    public RefreshTokenService(SysRefreshTokenMapper sysRefreshTokenMapper,
                               SysUserMapper sysUserMapper,
                               JwtTokenProvider jwtTokenProvider,
                               AuthProperties authProperties,
                               AuthAuditService authAuditService) {
        this(sysRefreshTokenMapper, sysUserMapper, jwtTokenProvider, authProperties, authAuditService, Clock.systemDefaultZone());
    }

    RefreshTokenService(SysRefreshTokenMapper sysRefreshTokenMapper,
                        SysUserMapper sysUserMapper,
                        JwtTokenProvider jwtTokenProvider,
                        AuthProperties authProperties,
                        AuthAuditService authAuditService,
                        Clock clock) {
        this.sysRefreshTokenMapper = sysRefreshTokenMapper;
        this.sysUserMapper = sysUserMapper;
        this.jwtTokenProvider = jwtTokenProvider;
        this.authProperties = authProperties;
        this.authAuditService = authAuditService;
        this.clock = clock;
    }

    @Transactional(rollbackFor = Exception.class)
    public IssuedTokenPair issueTokenPair(SysUser user, String familyId, String clientIp, String userAgent) {
        LocalDateTime now = LocalDateTime.now(clock);
        String resolvedFamilyId = StringUtils.hasText(familyId)
                ? familyId
                : UUID.randomUUID().toString().replace("-", "");

        String rawRefreshToken = generateOpaqueToken();
        String tokenHash = HashUtils.sha256Hex(rawRefreshToken);

        SysRefreshToken entity = new SysRefreshToken();
        entity.setUserId(user.getId());
        entity.setTokenHash(tokenHash);
        entity.setFamilyId(resolvedFamilyId);
        entity.setExpiresAt(now.plusSeconds(authProperties.getRefreshExpirationSeconds()));
        entity.setRevokedAt(null);
        entity.setReplacedByHash(null);
        entity.setClientIp(truncate(clientIp, 64));
        entity.setUserAgent(truncate(userAgent, 255));
        entity.setCreatedAt(now);
        sysRefreshTokenMapper.insert(entity);

        return new IssuedTokenPair(buildAuthResp(user), rawRefreshToken);
    }

    @Transactional(rollbackFor = Exception.class, noRollbackFor = BizException.class)
    public IssuedTokenPair rotateRefreshToken(String rawRefreshToken, String clientIp, String userAgent) {
        if (!StringUtils.hasText(rawRefreshToken)) {
            throw BizException.unauthorized("缺少刷新令牌，请重新登录");
        }

        LocalDateTime now = LocalDateTime.now(clock);
        String tokenHash = HashUtils.sha256Hex(rawRefreshToken.trim());
        SysRefreshToken existing = sysRefreshTokenMapper.selectOne(
                Wrappers.<SysRefreshToken>lambdaQuery().eq(SysRefreshToken::getTokenHash, tokenHash)
        );
        if (existing == null) {
            throw BizException.unauthorized("无效的刷新令牌，请重新登录");
        }

        // 重放检测：已作废/轮换的旧令牌被再次提交，立即吊销同族全部有效令牌
        if (existing.getRevokedAt() != null) {
            revokeFamily(existing.getFamilyId(), now);
            authAuditService.record(
                    existing.getUserId(),
                    "user:" + existing.getUserId(),
                    "REPLAY_DETECTED",
                    false,
                    "检测到 Refresh Token 重放攻击，已整族吊销 familyId=" + existing.getFamilyId(),
                    clientIp,
                    userAgent
            );
            throw BizException.unauthorized("检测到异常令牌重放，会话已安全注销，请重新登录");
        }

        if (!existing.getExpiresAt().isAfter(now)) {
            existing.setRevokedAt(now);
            sysRefreshTokenMapper.updateById(existing);
            throw BizException.unauthorized("刷新令牌已过期，请重新登录");
        }

        SysUser user = sysUserMapper.selectById(existing.getUserId());
        if (user == null || user.getStatus() == null || user.getStatus() != 1) {
            revokeFamily(existing.getFamilyId(), now);
            throw BizException.forbidden("账号不存在或已被禁用");
        }

        // 在同一 familyId 下轮换签发新令牌，并将旧令牌置为已轮换
        IssuedTokenPair nextPair = issueTokenPair(user, existing.getFamilyId(), clientIp, userAgent);
        existing.setRevokedAt(now);
        existing.setReplacedByHash(HashUtils.sha256Hex(nextPair.getRefreshToken()));
        sysRefreshTokenMapper.updateById(existing);

        authAuditService.record(
                user.getId(),
                user.getUsername(),
                "REFRESH",
                true,
                "刷新双令牌成功 familyId=" + existing.getFamilyId(),
                clientIp,
                userAgent
        );
        return nextPair;
    }

    @Transactional(rollbackFor = Exception.class)
    public void revokeByRawToken(String rawRefreshToken, String clientIp, String userAgent) {
        if (!StringUtils.hasText(rawRefreshToken)) {
            return;
        }
        String tokenHash = HashUtils.sha256Hex(rawRefreshToken.trim());
        SysRefreshToken existing = sysRefreshTokenMapper.selectOne(
                Wrappers.<SysRefreshToken>lambdaQuery().eq(SysRefreshToken::getTokenHash, tokenHash)
        );
        if (existing != null && existing.getRevokedAt() == null) {
            existing.setRevokedAt(LocalDateTime.now(clock));
            sysRefreshTokenMapper.updateById(existing);
            authAuditService.record(
                    existing.getUserId(),
                    "user:" + existing.getUserId(),
                    "LOGOUT",
                    true,
                    "用户单端登出，吊销当前 Refresh Token",
                    clientIp,
                    userAgent
            );
        }
    }

    @Transactional(rollbackFor = Exception.class)
    public void revokeAllForUser(Long userId) {
        LocalDateTime now = LocalDateTime.now(clock);
        sysRefreshTokenMapper.revokeAllByUserId(userId, now);
    }

    public ResponseCookie buildRefreshCookie(String rawRefreshToken) {
        return ResponseCookie.from(authProperties.getRefreshCookieName(), rawRefreshToken)
                .httpOnly(true)
                .secure(authProperties.isRefreshCookieSecure())
                .sameSite("Lax")
                .path(authProperties.getRefreshCookiePath())
                .maxAge(authProperties.getRefreshExpirationSeconds())
                .build();
    }

    public ResponseCookie buildClearRefreshCookie() {
        return ResponseCookie.from(authProperties.getRefreshCookieName(), "")
                .httpOnly(true)
                .secure(authProperties.isRefreshCookieSecure())
                .sameSite("Lax")
                .path(authProperties.getRefreshCookiePath())
                .maxAge(0)
                .build();
    }

    private void revokeFamily(String familyId, LocalDateTime revokedAt) {
        sysRefreshTokenMapper.revokeByFamilyId(familyId, revokedAt);
    }

    private String generateOpaqueToken() {
        byte[] bytes = new byte[REFRESH_TOKEN_BYTES];
        secureRandom.nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    private AuthLoginResp buildAuthResp(SysUser user) {
        String role = user.getRole() != null ? user.getRole() : "USER";
        String accessToken = jwtTokenProvider.generateToken(user.getId(), user.getUsername(), role);
        return AuthLoginResp.builder()
                .token(accessToken)
                .tokenType("Bearer")
                .expiresInMs(jwtTokenProvider.getExpirationMs())
                .user(UserProfileResp.builder()
                        .id(user.getId())
                        .username(user.getUsername())
                        .email(user.getEmail())
                        .role(user.getRole())
                        .status(user.getStatus())
                        .lastLoginAt(user.getLastLoginAt())
                        .createdAt(user.getCreatedAt())
                        .build())
                .build();
    }

    private String truncate(String val, int maxLen) {
        if (val == null) {
            return null;
        }
        String trimmed = val.trim();
        return trimmed.length() <= maxLen ? trimmed : trimmed.substring(0, maxLen);
    }
}

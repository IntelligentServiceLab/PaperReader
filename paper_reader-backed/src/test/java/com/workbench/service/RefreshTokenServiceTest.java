package com.workbench.service;

import com.workbench.common.BizException;
import com.workbench.common.HashUtils;
import com.workbench.config.AuthProperties;
import com.workbench.config.JwtProperties;
import com.workbench.config.JwtTokenProvider;
import com.workbench.dto.IssuedTokenPair;
import com.workbench.entity.SysRefreshToken;
import com.workbench.entity.SysUser;
import com.workbench.mapper.SysRefreshTokenMapper;
import com.workbench.mapper.SysUserMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneId;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class RefreshTokenServiceTest {

    @Mock
    private SysRefreshTokenMapper sysRefreshTokenMapper;
    @Mock
    private SysUserMapper sysUserMapper;
    @Mock
    private AuthAuditService authAuditService;

    private AuthProperties authProperties;
    private RefreshTokenService refreshTokenService;
    private Clock fixedClock;

    @BeforeEach
    void setUp() {
        JwtProperties jwtProps = new JwtProperties();
        jwtProps.setSecret("unit-test-jwt-secret-key-at-least-32-bytes-long");
        jwtProps.setExpirationMs(1800_000L);
        JwtTokenProvider jwtProvider = new JwtTokenProvider(jwtProps);

        authProperties = new AuthProperties();
        authProperties.setRefreshExpirationDays(14);

        fixedClock = Clock.fixed(Instant.parse("2026-11-24T12:00:00Z"), ZoneId.of("UTC"));
        refreshTokenService = new RefreshTokenService(
                sysRefreshTokenMapper,
                sysUserMapper,
                jwtProvider,
                authProperties,
                authAuditService,
                fixedClock
        );
    }

    private SysUser activeUser() {
        SysUser user = new SysUser();
        user.setId(101L);
        user.setUsername("alice");
        user.setRole("USER");
        user.setStatus(1);
        return user;
    }

    @Test
    void rotateRefreshTokenIssuesNewTokenInSameFamilyAndRevokesOld() {
        SysUser user = activeUser();
        String oldRawToken = "old-opaque-refresh-token";
        String oldHash = HashUtils.sha256Hex(oldRawToken);

        SysRefreshToken stored = new SysRefreshToken();
        stored.setId(1L);
        stored.setUserId(101L);
        stored.setTokenHash(oldHash);
        stored.setFamilyId("fam_123");
        stored.setExpiresAt(LocalDateTime.now(fixedClock).plusDays(7));
        stored.setRevokedAt(null);

        when(sysRefreshTokenMapper.selectOne(any())).thenReturn(stored);
        when(sysUserMapper.selectById(101L)).thenReturn(user);

        IssuedTokenPair nextPair = refreshTokenService.rotateRefreshToken(oldRawToken, "127.0.0.1", "JUnit");
        assertNotNull(nextPair.getAuthResp().getToken());
        assertNotNull(nextPair.getRefreshToken());
        assertNotEquals(oldRawToken, nextPair.getRefreshToken());

        ArgumentCaptor<SysRefreshToken> insertCaptor = ArgumentCaptor.forClass(SysRefreshToken.class);
        verify(sysRefreshTokenMapper).insert(insertCaptor.capture());
        SysRefreshToken newEntity = insertCaptor.getValue();
        assertEquals("fam_123", newEntity.getFamilyId());
        assertEquals(HashUtils.sha256Hex(nextPair.getRefreshToken()), newEntity.getTokenHash());

        verify(sysRefreshTokenMapper).updateById(stored);
        assertNotNull(stored.getRevokedAt());
        assertEquals(newEntity.getTokenHash(), stored.getReplacedByHash());
        verify(authAuditService).record(eq(101L), eq("alice"), eq("REFRESH"), eq(true), any(), eq("127.0.0.1"), eq("JUnit"));
    }

    @Test
    void replayOfRevokedTokenRevokesEntireFamilyAndAudits() {
        String replayedToken = "replayed-old-token";
        SysRefreshToken revoked = new SysRefreshToken();
        revoked.setId(10L);
        revoked.setUserId(101L);
        revoked.setTokenHash(HashUtils.sha256Hex(replayedToken));
        revoked.setFamilyId("fam_compromised");
        revoked.setExpiresAt(LocalDateTime.now(fixedClock).plusDays(10));
        revoked.setRevokedAt(LocalDateTime.now(fixedClock).minusMinutes(5));

        when(sysRefreshTokenMapper.selectOne(any())).thenReturn(revoked);

        BizException ex = assertThrows(BizException.class,
                () -> refreshTokenService.rotateRefreshToken(replayedToken, "10.0.0.9", "AttackerUA"));
        assertEquals(401, ex.getCode());

        verify(sysRefreshTokenMapper).revokeByFamilyId(eq("fam_compromised"), any(LocalDateTime.class));
        verify(authAuditService).record(
                eq(101L),
                eq("user:101"),
                eq("REPLAY_DETECTED"),
                eq(false),
                any(),
                eq("10.0.0.9"),
                eq("AttackerUA")
        );
    }

    @Test
    void logoutAllRevokesAllActiveTokensForUser() {
        refreshTokenService.revokeAllForUser(101L);
        verify(sysRefreshTokenMapper).revokeAllByUserId(eq(101L), any(LocalDateTime.class));
    }
}

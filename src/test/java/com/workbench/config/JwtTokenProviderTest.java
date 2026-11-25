package com.workbench.config;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class JwtTokenProviderTest {

    @Test
    void generateAndParseValidToken() {
        JwtProperties props = new JwtProperties();
        props.setSecret("test-secret-key-for-unit-tests-at-least-32-bytes");
        props.setExpirationMs(3600_000L);

        JwtTokenProvider provider = new JwtTokenProvider(props);
        String token = provider.generateToken(42L, "alice", "USER");

        assertTrue(provider.validateToken(token));
        AuthUserPrincipal principal = provider.parseToken(token);
        assertEquals(42L, principal.getUserId());
        assertEquals("alice", principal.getUsername());
        assertEquals("USER", principal.getRole());
    }

    @Test
    void rejectTamperedAndExpiredTokens() {
        JwtProperties props = new JwtProperties();
        props.setSecret("short-key");
        props.setExpirationMs(3600_000L);

        JwtTokenProvider provider = new JwtTokenProvider(props);
        String token = provider.generateToken(1L, "bob", "USER");
        String tampered = token + "x";

        assertFalse(provider.validateToken(tampered));
        assertFalse(provider.validateToken("not.a.jwt"));
        assertFalse(provider.validateToken(""));

        JwtProperties expiredProps = new JwtProperties();
        expiredProps.setSecret("short-key");
        expiredProps.setExpirationMs(-1000L);
        JwtTokenProvider expiredProvider = new JwtTokenProvider(expiredProps);
        String expiredToken = expiredProvider.generateToken(1L, "bob", "USER");

        assertFalse(provider.validateToken(expiredToken));
    }
}

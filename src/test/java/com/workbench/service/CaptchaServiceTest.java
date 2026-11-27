package com.workbench.service;

import com.workbench.common.BizException;
import com.workbench.config.AuthProperties;
import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;
import java.util.Base64;
import java.util.Locale;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class CaptchaServiceTest {

    static class MutableClock extends Clock {
        private Instant current;

        MutableClock(Instant initial) {
            this.current = initial;
        }

        void advanceSeconds(long seconds) {
            this.current = this.current.plusSeconds(seconds);
        }

        @Override
        public ZoneId getZone() {
            return ZoneId.of("UTC");
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return current;
        }
    }

    @Test
    void generateSvgAndVerifyCaseInsensitive() {
        AuthProperties props = new AuthProperties();
        props.setCaptchaExpireSeconds(180);
        CaptchaService service = new CaptchaService(props, new MutableClock(Instant.parse("2026-11-24T12:00:00Z")));

        CaptchaService.GeneratedCaptcha generated = service.generateInternal();
        assertNotNull(generated.resp.getCaptchaId());
        assertEquals(180, generated.resp.getExpiresInSeconds());
        assertTrue(generated.resp.getImageDataUrl().startsWith("data:image/svg+xml;base64,"));
        assertEquals(4, generated.rawCode.length());

        // 排除易混淆字符 0/O/o/1/I/i/l/L
        for (char c : generated.rawCode.toCharArray()) {
            assertFalse("0Oo1IilL".indexOf(c) >= 0, "Unexpected ambiguous char: " + c);
        }

        String b64 = generated.resp.getImageDataUrl().substring("data:image/svg+xml;base64,".length());
        String svg = new String(Base64.getDecoder().decode(b64), StandardCharsets.UTF_8);
        assertTrue(svg.contains("<svg") && svg.contains("</svg>"));

        // 不区分大小写校验成功
        service.verifyAndConsume(generated.resp.getCaptchaId(), generated.rawCode.toLowerCase(Locale.ROOT));

        // 同一 captchaId 不可二次使用（单次有效）
        assertThrows(BizException.class,
                () -> service.verifyAndConsume(generated.resp.getCaptchaId(), generated.rawCode));
    }

    @Test
    void wrongCodeConsumesCaptchaImmediately() {
        AuthProperties props = new AuthProperties();
        CaptchaService service = new CaptchaService(props, new MutableClock(Instant.parse("2026-11-24T12:00:00Z")));

        CaptchaService.GeneratedCaptcha generated = service.generateInternal();
        assertThrows(BizException.class,
                () -> service.verifyAndConsume(generated.resp.getCaptchaId(), "WRONG"));

        // 即使随后提供正确验证码也必须失败（已消费）
        assertThrows(BizException.class,
                () -> service.verifyAndConsume(generated.resp.getCaptchaId(), generated.rawCode));
    }

    @Test
    void expiredCaptchaShouldFail() {
        AuthProperties props = new AuthProperties();
        props.setCaptchaExpireSeconds(180);
        MutableClock clock = new MutableClock(Instant.parse("2026-11-24T12:00:00Z"));
        CaptchaService service = new CaptchaService(props, clock);

        CaptchaService.GeneratedCaptcha generated = service.generateInternal();
        clock.advanceSeconds(181);

        BizException ex = assertThrows(BizException.class,
                () -> service.verifyAndConsume(generated.resp.getCaptchaId(), generated.rawCode));
        assertEquals(400, ex.getCode());
    }
}

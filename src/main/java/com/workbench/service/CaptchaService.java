package com.workbench.service;

import com.workbench.common.BizException;
import com.workbench.common.HashUtils;
import com.workbench.config.AuthProperties;
import com.workbench.dto.CaptchaResp;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.util.StringUtils;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Clock;
import java.util.Base64;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 纯 Java 图形验证码服务：SecureRandom 生成 4 位易辨识字符，渲染带旋转/干扰线/噪点的 SVG，
 * 内存存 SHA-256 摘要，单次校验即消费防重放。
 */
@Service
public class CaptchaService {

    private static final String CHAR_POOL = "23456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz";
    private static final int CODE_LENGTH = 4;
    private static final String[] TEXT_COLORS = {
            "#1e293b", "#0f766e", "#1d4ed8", "#6d28d9", "#b45309", "#be123c"
    };
    private static final String[] NOISE_COLORS = {
            "#94a3b8", "#64748b", "#38bdf8", "#a78bfa", "#fbbf24", "#fb7185"
    };

    private final AuthProperties authProperties;
    private final Clock clock;
    private final SecureRandom secureRandom = new SecureRandom();
    private final ConcurrentHashMap<String, CaptchaEntry> store = new ConcurrentHashMap<>();

    @Autowired
    public CaptchaService(AuthProperties authProperties) {
        this(authProperties, Clock.systemUTC());
    }

    CaptchaService(AuthProperties authProperties, Clock clock) {
        this.authProperties = authProperties;
        this.clock = clock;
    }

    public CaptchaResp generateCaptcha() {
        return generateInternal().resp;
    }

    GeneratedCaptcha generateInternal() {
        long now = clock.millis();
        purgeExpired(now);

        StringBuilder codeBuilder = new StringBuilder(CODE_LENGTH);
        for (int i = 0; i < CODE_LENGTH; i++) {
            codeBuilder.append(CHAR_POOL.charAt(secureRandom.nextInt(CHAR_POOL.length())));
        }
        String rawCode = codeBuilder.toString();
        String normalizedHash = HashUtils.sha256Hex(rawCode.toLowerCase(Locale.ROOT));

        int ttlSeconds = authProperties.getCaptchaExpireSeconds();
        long expireAt = now + ttlSeconds * 1000L;
        String captchaId = UUID.randomUUID().toString().replace("-", "");
        store.put(captchaId, new CaptchaEntry(normalizedHash, expireAt));

        String svg = renderSvg(rawCode);
        String base64 = Base64.getEncoder().encodeToString(svg.getBytes(StandardCharsets.UTF_8));
        CaptchaResp resp = CaptchaResp.builder()
                .captchaId(captchaId)
                .imageDataUrl("data:image/svg+xml;base64," + base64)
                .expiresInSeconds(ttlSeconds)
                .build();
        return new GeneratedCaptcha(resp, rawCode);
    }

    public void verifyAndConsume(String captchaId, String captchaCode) {
        long now = clock.millis();
        purgeExpired(now);

        if (!StringUtils.hasText(captchaId) || !StringUtils.hasText(captchaCode)) {
            throw BizException.badRequest("请输入图形验证码");
        }

        // 无论校验对错立即移除，确保单次有效，防止重放攻击
        CaptchaEntry entry = store.remove(captchaId.trim());
        if (entry == null) {
            throw BizException.badRequest("图形验证码不存在或已失效，请刷新重试");
        }
        if (entry.expireAtMillis <= now) {
            throw BizException.badRequest("图形验证码已过期，请刷新重试");
        }

        String submittedHash = HashUtils.sha256Hex(captchaCode.trim().toLowerCase(Locale.ROOT));
        boolean matches = MessageDigest.isEqual(
                submittedHash.getBytes(StandardCharsets.UTF_8),
                entry.codeSha256.getBytes(StandardCharsets.UTF_8)
        );
        if (!matches) {
            throw BizException.badRequest("图形验证码错误");
        }
    }

    private void purgeExpired(long nowMillis) {
        store.entrySet().removeIf(e -> e.getValue().expireAtMillis <= nowMillis);
    }

    private String renderSvg(String code) {
        int width = 128;
        int height = 44;
        StringBuilder sb = new StringBuilder(1024);
        sb.append("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"").append(width)
                .append("\" height=\"").append(height)
                .append("\" viewBox=\"0 0 ").append(width).append(" ").append(height).append("\">");
        sb.append("<defs><linearGradient id=\"bg\" x1=\"0%\" y1=\"0%\" x2=\"100%\" y2=\"100%\">")
                .append("<stop offset=\"0%\" stop-color=\"#f8fafc\"/>")
                .append("<stop offset=\"100%\" stop-color=\"#e2e8f0\"/>")
                .append("</linearGradient></defs>");
        sb.append("<rect width=\"").append(width).append("\" height=\"").append(height)
                .append("\" rx=\"6\" fill=\"url(#bg)\"/>");

        // 干扰线
        for (int i = 0; i < 5; i++) {
            int x1 = secureRandom.nextInt(width / 3);
            int y1 = secureRandom.nextInt(height);
            int x2 = width * 2 / 3 + secureRandom.nextInt(width / 3);
            int y2 = secureRandom.nextInt(height);
            String color = NOISE_COLORS[secureRandom.nextInt(NOISE_COLORS.length)];
            sb.append("<line x1=\"").append(x1).append("\" y1=\"").append(y1)
                    .append("\" x2=\"").append(x2).append("\" y2=\"").append(y2)
                    .append("\" stroke=\"").append(color)
                    .append("\" stroke-width=\"1.4\" stroke-opacity=\"0.55\"/>");
        }

        // 噪点
        for (int i = 0; i < 24; i++) {
            int cx = secureRandom.nextInt(width);
            int cy = secureRandom.nextInt(height);
            double r = 0.8 + secureRandom.nextDouble() * 1.1;
            String color = NOISE_COLORS[secureRandom.nextInt(NOISE_COLORS.length)];
            sb.append("<circle cx=\"").append(cx).append("\" cy=\"").append(cy)
                    .append("\" r=\"").append(String.format(Locale.ROOT, "%.1f", r))
                    .append("\" fill=\"").append(color).append("\" fill-opacity=\"0.55\"/>");
        }

        // 字符旋转渲染
        for (int i = 0; i < code.length(); i++) {
            char ch = code.charAt(i);
            int x = 18 + i * 26 + secureRandom.nextInt(5);
            int y = 28 + secureRandom.nextInt(6);
            int angle = secureRandom.nextInt(37) - 18;
            int fontSize = 22 + secureRandom.nextInt(5);
            String color = TEXT_COLORS[secureRandom.nextInt(TEXT_COLORS.length)];
            sb.append("<text x=\"").append(x).append("\" y=\"").append(y)
                    .append("\" font-family=\"Consolas, Monaco, monospace\" font-size=\"").append(fontSize)
                    .append("\" font-weight=\"bold\" fill=\"").append(color)
                    .append("\" transform=\"rotate(").append(angle).append(" ").append(x).append(" ").append(y).append(")\">")
                    .append(ch)
                    .append("</text>");
        }

        sb.append("</svg>");
        return sb.toString();
    }

    static final class CaptchaEntry {
        final String codeSha256;
        final long expireAtMillis;

        CaptchaEntry(String codeSha256, long expireAtMillis) {
            this.codeSha256 = codeSha256;
            this.expireAtMillis = expireAtMillis;
        }
    }

    static final class GeneratedCaptcha {
        final CaptchaResp resp;
        final String rawCode;

        GeneratedCaptcha(CaptchaResp resp, String rawCode) {
            this.resp = resp;
            this.rawCode = rawCode;
        }
    }
}

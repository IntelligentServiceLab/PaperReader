package com.workbench.common;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.http.HttpHeaders;
import org.springframework.util.StringUtils;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Base64;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;

/**
 * 自定义上游 LLM 请求头纵深校验、JSON 编解码、内网 Base64 透传与动态模板变量渲染工具类。
 *
 * <p>安全规则与 Python 端 {@code llm_client_factory.py} 严格保持一致：
 * <ul>
 *   <li>最多 8 条请求头；</li>
 *   <li>Key 长度 1..64，仅允许 {@code ^[A-Za-z0-9-]+$}，同一集合内大小写不敏感去重；</li>
 *   <li>Value 长度 1..256，仅允许可见 ASCII（0x20..0x7E），严禁 CRLF/NUL 等控制字符；</li>
 *   <li>严格拦截精确黑名单与受保护前缀黑名单（如 Authorization、Cookie、Host、X-User-LLM-* 等）。</li>
 * </ul>
 * 日志中严禁打印自定义请求头的明文 Value。
 */
public final class CustomLlmHeadersHelper {

    public static final int MAX_HEADER_COUNT = 8;
    public static final int MAX_KEY_LENGTH = 64;
    public static final int MAX_VALUE_LENGTH = 256;

    private static final Pattern KEY_PATTERN = Pattern.compile("^[A-Za-z0-9-]+$");
    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final TypeReference<LinkedHashMap<String, String>> MAP_TYPE =
            new TypeReference<LinkedHashMap<String, String>>() {
            };

    private static final Set<String> FORBIDDEN_EXACT_KEYS = Collections.unmodifiableSet(
            new HashSet<>(Arrays.asList(
                    "authorization",
                    "proxy-authorization",
                    "cookie",
                    "set-cookie",
                    "host",
                    "content-length",
                    "content-type",
                    "transfer-encoding",
                    "connection",
                    "upgrade",
                    "accept-encoding",
                    "x-real-ip"
            ))
    );

    private static final List<String> FORBIDDEN_KEY_PREFIXES = Collections.unmodifiableList(
            Arrays.asList(
                    "x-forwarded-",
                    "x-user-llm-",
                    "x-user-mineru-",
                    "x-internal-"
            )
    );

    private CustomLlmHeadersHelper() {
    }

    /**
     * 校验并规范化自定义请求头集合；任一条不合法即抛出 HTTP 400 {@link BizException}。
     *
     * @param raw 原始键值对（可为 null 或空）
     * @return 规范化后的有序不可空 Map（无元素时返回空 LinkedHashMap）
     */
    public static Map<String, String> validateAndNormalize(Map<String, String> raw) {
        Map<String, String> normalized = new LinkedHashMap<>();
        if (raw == null || raw.isEmpty()) {
            return normalized;
        }
        if (raw.size() > MAX_HEADER_COUNT) {
            throw BizException.badRequest("自定义请求头最多支持 " + MAX_HEADER_COUNT + " 条");
        }
        Set<String> seenLower = new HashSet<>();
        for (Map.Entry<String, String> entry : raw.entrySet()) {
            String key = entry.getKey() != null ? entry.getKey().trim() : "";
            String val = entry.getValue() != null ? entry.getValue().trim() : "";
            validateKey(key);
            String lower = key.toLowerCase(Locale.ROOT);
            if (!seenLower.add(lower)) {
                throw BizException.badRequest("自定义请求头存在重复项（大小写不敏感）: " + key);
            }
            validateValue(key, val);
            normalized.put(key, val);
        }
        return normalized;
    }

    /**
     * 判断请求头名称是否命中强制精确黑名单或前缀黑名单（大小写不敏感）。
     */
    public static boolean isForbiddenHeaderKey(String key) {
        if (!StringUtils.hasText(key)) {
            return true;
        }
        String lower = key.trim().toLowerCase(Locale.ROOT);
        if (FORBIDDEN_EXACT_KEYS.contains(lower)) {
            return true;
        }
        for (String prefix : FORBIDDEN_KEY_PREFIXES) {
            if (lower.startsWith(prefix)) {
                return true;
            }
        }
        return false;
    }

    /**
     * 将自定义请求头 Map 序列化为 JSON 字符串（空集合返回 null 便于落库）。
     */
    public static String toJson(Map<String, String> headers) {
        if (headers == null || headers.isEmpty()) {
            return null;
        }
        try {
            return MAPPER.writeValueAsString(headers);
        } catch (Exception ex) {
            throw BizException.badRequest("自定义请求头序列化失败");
        }
    }

    /**
     * 容错解析数据库 JSON 字段为自定义请求头 Map，并执行二次非严格安全过滤（跳过非法/黑名单项）。
     */
    public static Map<String, String> fromJson(String json) {
        Map<String, String> result = new LinkedHashMap<>();
        if (!StringUtils.hasText(json)) {
            return result;
        }
        try {
            LinkedHashMap<String, String> parsed = MAPPER.readValue(json, MAP_TYPE);
            if (parsed == null || parsed.isEmpty()) {
                return result;
            }
            Set<String> seenLower = new HashSet<>();
            for (Map.Entry<String, String> entry : parsed.entrySet()) {
                if (result.size() >= MAX_HEADER_COUNT) {
                    break;
                }
                String key = entry.getKey() != null ? entry.getKey().trim() : "";
                String val = entry.getValue() != null ? entry.getValue().trim() : "";
                if (!isValidKeySafe(key) || !isValidValueSafe(val)) {
                    continue;
                }
                String lower = key.toLowerCase(Locale.ROOT);
                if (!seenLower.add(lower)) {
                    continue;
                }
                result.put(key, val);
            }
        } catch (Exception ignored) {
            return new LinkedHashMap<>();
        }
        return result;
    }

    /**
     * 将非空自定义请求头 Map 编码为 UTF-8 JSON 的标准 Base64 字符串（供内网头 {@code X-User-LLM-Custom-Headers} 透传）。
     */
    public static String encodeBase64Header(Map<String, String> headers) {
        Map<String, String> safe = sanitizeQuietly(headers);
        if (safe.isEmpty()) {
            return null;
        }
        String json = toJson(safe);
        if (!StringUtils.hasText(json)) {
            return null;
        }
        return Base64.getEncoder().encodeToString(json.getBytes(StandardCharsets.UTF_8));
    }

    /**
     * 对自定义请求头中的模板变量 {@code {{session_id}}} 与 {@code {{request_id}}} 做运行时渲染。
     */
    public static Map<String, String> renderForRequest(Map<String, String> headers, String sessionId) {
        Map<String, String> safe = sanitizeQuietly(headers);
        if (safe.isEmpty()) {
            return safe;
        }
        String effectiveSession = StringUtils.hasText(sessionId)
                ? sanitizeAsciiToken(sessionId.trim())
                : "sess-" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        String requestId = UUID.randomUUID().toString().replace("-", "");
        Map<String, String> rendered = new LinkedHashMap<>();
        for (Map.Entry<String, String> entry : safe.entrySet()) {
            String value = entry.getValue()
                    .replace("{{session_id}}", effectiveSession)
                    .replace("{{request_id}}", requestId);
            if (isValidValueSafe(value)) {
                rendered.put(entry.getKey(), value);
            }
        }
        return rendered;
    }

    /**
     * 渲染并安全追加自定义请求头到 Spring {@link HttpHeaders}（纵深防御：二次跳过黑名单与非法值）。
     */
    public static void applyToWebClientHeaders(HttpHeaders target,
                                               Map<String, String> headers,
                                               String sessionId) {
        if (target == null || headers == null || headers.isEmpty()) {
            return;
        }
        Map<String, String> rendered = renderForRequest(headers, sessionId);
        for (Map.Entry<String, String> entry : rendered.entrySet()) {
            if (!isForbiddenHeaderKey(entry.getKey())) {
                target.set(entry.getKey(), entry.getValue());
            }
        }
    }

    private static Map<String, String> sanitizeQuietly(Map<String, String> raw) {
        Map<String, String> clean = new LinkedHashMap<>();
        if (raw == null || raw.isEmpty()) {
            return clean;
        }
        Set<String> seenLower = new HashSet<>();
        for (Map.Entry<String, String> entry : raw.entrySet()) {
            if (clean.size() >= MAX_HEADER_COUNT) {
                break;
            }
            String key = entry.getKey() != null ? entry.getKey().trim() : "";
            String val = entry.getValue() != null ? entry.getValue().trim() : "";
            if (!isValidKeySafe(key) || !isValidValueSafe(val)) {
                continue;
            }
            if (!seenLower.add(key.toLowerCase(Locale.ROOT))) {
                continue;
            }
            clean.put(key, val);
        }
        return clean;
    }

    private static void validateKey(String key) {
        if (!StringUtils.hasText(key)) {
            throw BizException.badRequest("自定义请求头名称不能为空");
        }
        if (key.length() > MAX_KEY_LENGTH) {
            throw BizException.badRequest("自定义请求头名称长度不能超过 " + MAX_KEY_LENGTH + " 个字符");
        }
        if (!KEY_PATTERN.matcher(key).matches()) {
            throw BizException.badRequest("自定义请求头名称仅允许英文字母、数字和连字符(-): " + key);
        }
        if (isForbiddenHeaderKey(key)) {
            throw BizException.badRequest("不允许覆盖受保护的系统请求头: " + key);
        }
    }

    private static void validateValue(String key, String value) {
        if (!StringUtils.hasText(value)) {
            throw BizException.badRequest("自定义请求头值不能为空: " + key);
        }
        if (value.length() > MAX_VALUE_LENGTH) {
            throw BizException.badRequest("自定义请求头值长度不能超过 " + MAX_VALUE_LENGTH + " 个字符: " + key);
        }
        if (!isVisibleAscii(value)) {
            throw BizException.badRequest("自定义请求头值仅允许可见 ASCII 字符且禁止换行/控制字符: " + key);
        }
    }

    private static boolean isValidKeySafe(String key) {
        return StringUtils.hasText(key)
                && key.length() <= MAX_KEY_LENGTH
                && KEY_PATTERN.matcher(key).matches()
                && !isForbiddenHeaderKey(key);
    }

    private static boolean isValidValueSafe(String value) {
        return StringUtils.hasText(value)
                && value.length() <= MAX_VALUE_LENGTH
                && isVisibleAscii(value);
    }

    private static boolean isVisibleAscii(String s) {
        for (int i = 0; i < s.length(); i++) {
            char ch = s.charAt(i);
            if (ch < 0x20 || ch > 0x7E) {
                return false;
            }
        }
        return true;
    }

    private static String sanitizeAsciiToken(String raw) {
        StringBuilder sb = new StringBuilder(raw.length());
        for (int i = 0; i < raw.length(); i++) {
            char ch = raw.charAt(i);
            if (ch >= 0x21 && ch <= 0x7E) {
                sb.append(ch);
            }
        }
        return sb.length() > 0 ? sb.toString() : "sess-" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
    }
}

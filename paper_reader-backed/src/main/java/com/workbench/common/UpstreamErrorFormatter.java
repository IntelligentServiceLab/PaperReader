package com.workbench.common;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.http.HttpHeaders;
import org.springframework.util.StringUtils;

import javax.net.ssl.SSLException;
import java.net.ConnectException;
import java.net.URI;
import java.net.UnknownHostException;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;

/**
 * 上游模型与下游 HTTP 错误统一格式化工具（与 Python 端 {@code llm_errors.py} 语义对齐）。
 *
 * <p>职责：
 * <ul>
 *     <li>将 401/402/403/404/429（配额耗尽 vs 限流）/400/5xx 映射为面向用户的直观中文提示；</li>
 *     <li>拦截整页 HTML 错误响应与内部堆栈，避免裸 HTML 或底层类名直接透出给用户；</li>
 *     <li>脱敏 API Key / Bearer Token，防止密钥泄露到前端或提示文案。</li>
 * </ul>
 */
public final class UpstreamErrorFormatter {

    private static final int MAX_DETAIL_LEN = 160;
    public static final int LOG_BODY_MAX_LEN = 4096;
    private static final List<String> QUOTA_KEYWORDS = Arrays.asList(
            "quota", "balance", "credit", "insufficient", "余额", "欠费", "额度"
    );
    private static final Pattern BEARER_PATTERN =
            Pattern.compile("(?i)\\bbearer\\s+[a-z0-9._\\-]{6,}");
    private static final Pattern SK_KEY_PATTERN =
            Pattern.compile("\\bsk-[a-zA-Z0-9_\\-]{6,}");
    private static final Pattern HTML_TAG_PATTERN =
            Pattern.compile("(?is)<!doctype\\s+html|<html[\\s>]|<head[\\s>]|<body[\\s>]");

    private UpstreamErrorFormatter() {
    }

    /**
     * 将上游模型 HTTP 错误格式化为直观中文说明，同时保留脱敏截断后的原始摘要。
     */
    public static String formatHttpError(ObjectMapper mapper,
                                         int statusCode,
                                         String rawBody,
                                         String secretToMask,
                                         String maskedReplacement) {
        String detail = extractDetail(mapper, rawBody);
        String sanitized = maskSecrets(detail, secretToMask, maskedReplacement);
        String suffix = StringUtils.hasText(sanitized)
                ? "（HTTP " + statusCode + ": " + truncate(sanitized, MAX_DETAIL_LEN) + "）"
                : "（HTTP " + statusCode + "）";

        String lower = (detail == null ? "" : detail).toLowerCase(Locale.ROOT);
        if (statusCode == 429) {
            if (containsAny(lower, QUOTA_KEYWORDS)) {
                return "API 账户余额或配额已用尽，请充值或更换 API Key" + suffix;
            }
            return "上游接口触发频率或并发限流，请稍后重试或降低并发" + suffix;
        }
        if (statusCode == 401) {
            return "API Key 无效或已过期，请在「AI 配置」中核对" + suffix;
        }
        if (statusCode == 402) {
            return "API 账户余额不足，请充值或更换 API Key" + suffix;
        }
        if (statusCode == 403) {
            return "当前 API Key 无权访问该模型，请检查模型开通状态或权限" + suffix;
        }
        if (statusCode == 404) {
            return "模型名称或 Base URL 路径有误，请检查服务商地址与模型名" + suffix;
        }
        if (statusCode == 400 || statusCode == 422) {
            return "上游模型接口拒绝了请求参数，请检查模型名或参数配置" + suffix;
        }
        if (statusCode >= 500 && statusCode < 600) {
            return "上游模型服务暂时波动，请稍后重试" + suffix;
        }
        return "接口返回错误" + suffix;
    }

    /**
     * 将传输层异常（非超时）归一化为可读中文说明，避免暴露 Netty/JDK 英文类名。
     */
    public static String formatTransportError(Throwable ex,
                                              String secretToMask,
                                              String maskedReplacement) {
        Throwable cursor = ex;
        while (cursor != null) {
            if (cursor instanceof UnknownHostException) {
                return "无法解析目标域名，请检查 Base URL 是否拼写正确";
            }
            if (cursor instanceof SSLException) {
                return "HTTPS 安全证书校验失败，请检查 Base URL 或代理证书配置";
            }
            if (cursor instanceof ConnectException) {
                return "目标服务连接被拒绝，请确认 Base URL 与端口是否可访问";
            }
            String cls = cursor.getClass().getSimpleName().toLowerCase(Locale.ROOT);
            String msg = cursor.getMessage() == null ? "" : cursor.getMessage().toLowerCase(Locale.ROOT);
            if (cls.contains("ssl") || msg.contains("pkix") || msg.contains("certificate")) {
                return "HTTPS 安全证书校验失败，请检查 Base URL 或代理证书配置";
            }
            if (msg.contains("connection refused") || msg.contains("finishconnect")) {
                return "目标服务连接被拒绝，请确认 Base URL 与端口是否可访问";
            }
            if (msg.contains("unknown host") || msg.contains("name or service not known")) {
                return "无法解析目标域名，请检查 Base URL 是否拼写正确";
            }
            cursor = cursor.getCause();
        }
        String raw = ex != null ? ex.getMessage() : null;
        if (!StringUtils.hasText(raw)) {
            return "网络超时或连接被拒绝，请检查 Base URL 与网络状态";
        }
        String cleaned = maskSecrets(raw.trim(), secretToMask, maskedReplacement);
        return "无法连接目标服务（" + truncate(cleaned, MAX_DETAIL_LEN) + "）";
    }

    /**
     * 清理非 JSON 响应体（如反向代理返回的整页 HTML 502/504 错误页）。
     */
    public static String cleanRawBody(String rawBody, int statusCode) {
        if (!StringUtils.hasText(rawBody)) {
            return "AI 服务返回错误（HTTP " + statusCode + "）";
        }
        String trimmed = rawBody.trim();
        if (looksLikeHtml(trimmed)) {
            if (statusCode >= 500) {
                return "AI 分析服务暂时不可用或网关异常（HTTP " + statusCode + "），请稍后重试";
            }
            return "上游接口返回了非预期的网页响应（HTTP " + statusCode + "），请检查服务配置";
        }
        return truncate(maskSecrets(trimmed, null, null), MAX_DETAIL_LEN);
    }

    /**
     * 从 JSON 响应体中提取可读上游错误描述；若为 HTML 则返回空串交由外层显示状态语义。
     */
    public static String extractDetail(ObjectMapper mapper, String rawBody) {
        if (!StringUtils.hasText(rawBody)) {
            return "";
        }
        String trimmed = rawBody.trim();
        if (looksLikeHtml(trimmed)) {
            return "上游返回了 HTML 错误页";
        }
        if (mapper != null) {
            try {
                JsonNode root = mapper.readTree(trimmed);
                if (root != null && root.isObject()) {
                    if (root.has("error")) {
                        JsonNode errNode = root.get("error");
                        if (errNode.isObject() && errNode.hasNonNull("message")) {
                            return errNode.get("message").asText("").trim();
                        }
                        if (errNode.isTextual()) {
                            return errNode.asText("").trim();
                        }
                    }
                    if (root.hasNonNull("detail")) {
                        return root.get("detail").asText("").trim();
                    }
                    if (root.hasNonNull("message")) {
                        return root.get("message").asText("").trim();
                    }
                }
            } catch (Exception ignored) {
                // 非 JSON 纯文本错误体，落到下方安全截断
            }
        }
        return truncate(trimmed.replaceAll("\\s+", " "), MAX_DETAIL_LEN);
    }

    public static String maskSecrets(String text, String secretToMask, String maskedReplacement) {
        if (text == null) {
            return null;
        }
        String out = text;
        if (StringUtils.hasText(secretToMask)) {
            out = out.replace(secretToMask, StringUtils.hasText(maskedReplacement) ? maskedReplacement : "***");
        }
        out = BEARER_PATTERN.matcher(out).replaceAll("Bearer ***");
        out = SK_KEY_PATTERN.matcher(out).replaceAll("sk-***");
        return out;
    }

    public static boolean looksLikeHtml(String text) {
        return StringUtils.hasText(text) && HTML_TAG_PATTERN.matcher(text).find();
    }

    /**
     * 先脱敏 API Key / Bearer Token，再按 {@link #LOG_BODY_MAX_LEN}（4096 字符）截断，专供后台 WARN 诊断日志。
     */
    public static String formatBodyForLog(String rawBody, String secretToMask, String maskedReplacement) {
        if (!StringUtils.hasText(rawBody)) {
            return "-";
        }
        String redacted = maskSecrets(rawBody, secretToMask, maskedReplacement);
        String compacted = redacted.replaceAll("\\s+", " ").trim();
        return truncate(compacted, LOG_BODY_MAX_LEN);
    }

    /**
     * 提取 URL 主机名（绝不含路径、查询参数或凭据），供诊断日志定位中转站。
     */
    public static String extractHost(String url) {
        if (!StringUtils.hasText(url)) {
            return "-";
        }
        try {
            String host = URI.create(url.trim()).getHost();
            return StringUtils.hasText(host) ? host : "-";
        } catch (Exception ignored) {
            return "-";
        }
    }

    /**
     * 从 HTTP 响应头提取上游 request-id 便于对账。
     */
    public static String extractRequestId(HttpHeaders headers) {
        if (headers == null) {
            return "-";
        }
        for (String name : Arrays.asList("x-request-id", "request-id", "x-oneapi-request-id")) {
            String val = headers.getFirst(name);
            if (StringUtils.hasText(val)) {
                return truncate(val.trim().replaceAll("\\s+", " "), 128);
            }
        }
        return "-";
    }

    /**
     * 与 Python 端 {@code llm_errors.py} 对齐的错误码映射，供日志聚合筛选。
     */
    public static String classifyHttpCode(int statusCode, String rawBody) {
        if (statusCode == 429) {
            String lower = (rawBody == null ? "" : rawBody).toLowerCase(Locale.ROOT);
            return containsAny(lower, QUOTA_KEYWORDS) ? "quota_exhausted" : "rate_limited";
        }
        if (statusCode == 401) {
            return "auth_error";
        }
        if (statusCode == 402) {
            return "quota_exhausted";
        }
        if (statusCode == 403) {
            return "permission_denied";
        }
        if (statusCode == 404) {
            return "model_not_found";
        }
        if (statusCode == 400 || statusCode == 422) {
            return "bad_request";
        }
        if (statusCode >= 500 && statusCode < 600) {
            return "upstream_transient";
        }
        return "upstream_error";
    }

    private static boolean containsAny(String lower, List<String> keywords) {
        for (String kw : keywords) {
            if (lower.contains(kw)) {
                return true;
            }
        }
        return false;
    }

    private static String truncate(String val, int maxLen) {
        if (val == null) {
            return null;
        }
        return val.length() <= maxLen ? val : val.substring(0, maxLen - 1) + "…";
    }
}

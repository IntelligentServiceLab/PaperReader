package com.workbench.service.quota;

import org.springframework.http.HttpStatus;

import java.util.Locale;

/**
 * 额度查询适配器内部 HTTP 响应封装与脱敏错误格式化工具。
 */
final class QuotaHttpResult {
    final HttpStatus status;
    final String body;

    QuotaHttpResult(HttpStatus status, String body) {
        this.status = status;
        this.body = body != null ? body : "";
    }
}

final class QuotaHttpHelper {

    private QuotaHttpHelper() {
    }

    static String formatHttpError(String providerLabel, int statusCode) {
        if (statusCode == 401 || statusCode == 403) {
            return providerLabel + " Key 无效或无余额查询权限（HTTP " + statusCode + "）";
        }
        if (statusCode == 404 || statusCode == 405) {
            return providerLabel + " 暂未开放该余额查询接口（HTTP " + statusCode + "）";
        }
        if (statusCode == 429) {
            return providerLabel + " 查询过于频繁，请稍后再试（HTTP 429）";
        }
        return providerLabel + " 余额查询失败（HTTP " + statusCode + "）";
    }

    static String formatTransportError(String providerLabel, Throwable ex) {
        Throwable cur = ex;
        while (cur != null) {
            String cls = cur.getClass().getSimpleName().toLowerCase(Locale.ROOT);
            String msg = cur.getMessage() != null ? cur.getMessage().toLowerCase(Locale.ROOT) : "";
            if (cls.contains("timeout") || msg.contains("timeout")) {
                return providerLabel + " 余额查询超时（5s）";
            }
            cur = cur.getCause();
        }
        return providerLabel + " 余额查询连接失败";
    }
}

package com.workbench.common;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.mock.http.MockHttpInputMessage;
import org.springframework.web.bind.MissingServletRequestParameterException;

import javax.net.ssl.SSLHandshakeException;
import java.net.ConnectException;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class UpstreamErrorFormatterTest {

    private final ObjectMapper mapper = new ObjectMapper();

    @Test
    void formatHttpErrorMapsStatusesSplits429AndRedactsSecrets() {
        String quota = UpstreamErrorFormatter.formatHttpError(
                mapper, 429, "{\"error\":{\"message\":\"insufficient_quota balance exhausted\"}}",
                "sk-secret-raw-1", "sk-****1");
        assertTrue(quota.contains("余额或配额已用尽"));

        String rateLimit = UpstreamErrorFormatter.formatHttpError(
                mapper, 429, "{\"error\":{\"message\":\"Too many requests\"}}", null, null);
        assertTrue(rateLimit.contains("限流"));

        String auth = UpstreamErrorFormatter.formatHttpError(
                mapper, 401, "{\"error\":{\"message\":\"bad key sk-secret-raw-1\"}}",
                "sk-secret-raw-1", "sk-****1");
        assertTrue(auth.contains("API Key 无效"));
        assertFalse(auth.contains("sk-secret-raw-1"));

        String html = UpstreamErrorFormatter.formatHttpError(
                mapper, 502, "<!DOCTYPE html><html><body>502 Bad Gateway</body></html>", null, null);
        assertTrue(html.contains("暂时波动"));
        assertFalse(html.contains("<html>"));

        String cleanHtml = UpstreamErrorFormatter.cleanRawBody(
                "<html><head></head><body>Nginx 504</body></html>", 504);
        assertTrue(cleanHtml.contains("网关异常"));
        assertFalse(cleanHtml.contains("<body>"));
    }

    @Test
    void formatTransportErrorExplainsNetworkFailuresClearly() {
        assertTrue(UpstreamErrorFormatter.formatTransportError(
                new UnknownHostException("api.bad-domain.invalid"), null, null)
                .contains("域名"));
        assertTrue(UpstreamErrorFormatter.formatTransportError(
                new SSLHandshakeException("PKIX path building failed"), null, null)
                .contains("证书"));
        assertTrue(UpstreamErrorFormatter.formatTransportError(
                new ConnectException("Connection refused"), null, null)
                .contains("连接被拒绝"));
    }

    @Test
    void globalExceptionHandlerHidesJacksonInternals() {
        GlobalExceptionHandler handler = new GlobalExceptionHandler();
        HttpMessageNotReadableException badJson = new HttpMessageNotReadableException(
                "JSON parse error: Cannot deserialize value of type java.lang.Integer",
                new MockHttpInputMessage("{}".getBytes(StandardCharsets.UTF_8)));
        ResponseEntity<ApiResult<Void>> resp = handler.handleBadRequest(badJson);
        assertEquals(HttpStatus.BAD_REQUEST, resp.getStatusCode());
        assertNotNullMessageAndNoLeak(resp);

        MissingServletRequestParameterException missing =
                new MissingServletRequestParameterException("paperId", "String");
        ResponseEntity<ApiResult<Void>> missingResp = handler.handleBadRequest(missing);
        assertEquals(HttpStatus.BAD_REQUEST, missingResp.getStatusCode());
        assertTrue(missingResp.getBody().getMessage().contains("paperId"));
    }

    @Test
    void formatBodyForLogRedactsAndTruncatesTo4096AndExtractsContext() {
        StringBuilder sb = new StringBuilder();
        sb.append("error with sk-rawsecret987654321 and Bearer my_secret_token_999 and custom-key-abc ");
        for (int i = 0; i < 600; i++) {
            sb.append("payload123 ");
        }
        String logged = UpstreamErrorFormatter.formatBodyForLog(sb.toString(), "custom-key-abc", "cus***");
        assertTrue(logged.length() <= UpstreamErrorFormatter.LOG_BODY_MAX_LEN);
        assertFalse(logged.contains("sk-rawsecret987654321"));
        assertFalse(logged.contains("my_secret_token_999"));
        assertFalse(logged.contains("custom-key-abc"));
        assertTrue(logged.contains("sk-***"));
        assertTrue(logged.contains("Bearer ***"));
        assertTrue(logged.contains("cus***"));

        assertEquals("relay.example.com",
                UpstreamErrorFormatter.extractHost("https://relay.example.com/v1/chat/completions?key=sk-leak"));
        HttpHeaders headers = new HttpHeaders();
        headers.set("X-Request-Id", "req_java_789");
        assertEquals("req_java_789", UpstreamErrorFormatter.extractRequestId(headers));
        assertEquals("quota_exhausted",
                UpstreamErrorFormatter.classifyHttpCode(429, "{\"error\":{\"message\":\"insufficient_quota\"}}"));
        assertEquals("rate_limited",
                UpstreamErrorFormatter.classifyHttpCode(429, "{\"error\":{\"message\":\"too many requests\"}}"));
    }

    private void assertNotNullMessageAndNoLeak(ResponseEntity<ApiResult<Void>> resp) {
        String msg = resp.getBody().getMessage();
        assertTrue(msg.contains("请求体格式不正确"));
        assertFalse(msg.contains("java.lang.Integer"));
        assertFalse(msg.contains("Cannot deserialize"));
    }
}

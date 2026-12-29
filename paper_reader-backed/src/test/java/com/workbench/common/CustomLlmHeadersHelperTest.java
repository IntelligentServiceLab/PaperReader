package com.workbench.common;

import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class CustomLlmHeadersHelperTest {

    @Test
    void rejectsForbiddenHeadersAndPrefixes() {
        List<String> forbidden = Arrays.asList(
                "Authorization",
                "authorization",
                "Proxy-Authorization",
                "Cookie",
                "Set-Cookie",
                "Host",
                "Content-Length",
                "Content-Type",
                "Transfer-Encoding",
                "Connection",
                "Upgrade",
                "Accept-Encoding",
                "X-Real-IP",
                "X-Forwarded-For",
                "X-User-LLM-Api-Key",
                "X-User-LLM-Custom-Headers",
                "X-User-Mineru-Token",
                "X-Internal-Token"
        );
        for (String key : forbidden) {
            assertTrue(CustomLlmHeadersHelper.isForbiddenHeaderKey(key));
            Map<String, String> raw = new LinkedHashMap<>();
            raw.put(key, "evil");
            BizException ex = assertThrows(BizException.class,
                    () -> CustomLlmHeadersHelper.validateAndNormalize(raw));
            assertEquals(400, ex.getCode());
        }
    }

    @Test
    void rejectsInvalidKeysNonAsciiDuplicatesAndExcessCount() {
        Map<String, String> crlf = new LinkedHashMap<>();
        crlf.put("X-Test", "abc\r\nX-Injected: 1");
        assertEquals(400, assertThrows(BizException.class,
                () -> CustomLlmHeadersHelper.validateAndNormalize(crlf)).getCode());

        Map<String, String> nonAscii = new LinkedHashMap<>();
        nonAscii.put("X-Test", "中文");
        assertEquals(400, assertThrows(BizException.class,
                () -> CustomLlmHeadersHelper.validateAndNormalize(nonAscii)).getCode());

        Map<String, String> badKey = new LinkedHashMap<>();
        badKey.put("X_Bad_Key", "ok");
        assertEquals(400, assertThrows(BizException.class,
                () -> CustomLlmHeadersHelper.validateAndNormalize(badKey)).getCode());

        Map<String, String> dup = new LinkedHashMap<>();
        dup.put("X-Title", "A");
        dup.put("x-title", "B");
        assertEquals(400, assertThrows(BizException.class,
                () -> CustomLlmHeadersHelper.validateAndNormalize(dup)).getCode());

        Map<String, String> tooMany = new LinkedHashMap<>();
        for (int i = 0; i <= CustomLlmHeadersHelper.MAX_HEADER_COUNT; i++) {
            tooMany.put("X-H-" + i, "v" + i);
        }
        assertEquals(400, assertThrows(BizException.class,
                () -> CustomLlmHeadersHelper.validateAndNormalize(tooMany)).getCode());
    }

    @Test
    void encodesBase64AndRendersDynamicVariables() {
        Map<String, String> raw = new LinkedHashMap<>();
        raw.put("CommandCode-Session-Id", "{{session_id}}");
        raw.put("X-Req-Id", "{{request_id}}");
        raw.put("X-Title", "PaperReader");

        Map<String, String> normalized = CustomLlmHeadersHelper.validateAndNormalize(raw);
        String b64 = CustomLlmHeadersHelper.encodeBase64Header(normalized);
        assertNotNull(b64);
        String decoded = new String(Base64.getDecoder().decode(b64), StandardCharsets.UTF_8);
        assertTrue(decoded.contains("CommandCode-Session-Id"));
        assertTrue(decoded.contains("{{session_id}}"));

        Map<String, String> r1 = CustomLlmHeadersHelper.renderForRequest(normalized, "probe-1-abcd1234");
        Map<String, String> r2 = CustomLlmHeadersHelper.renderForRequest(normalized, "probe-1-abcd1234");
        assertEquals("probe-1-abcd1234", r1.get("CommandCode-Session-Id"));
        assertEquals("probe-1-abcd1234", r2.get("CommandCode-Session-Id"));
        assertEquals("PaperReader", r1.get("X-Title"));
        assertNotEquals(r1.get("X-Req-Id"), r2.get("X-Req-Id"));

        HttpHeaders target = new HttpHeaders();
        CustomLlmHeadersHelper.applyToWebClientHeaders(target, normalized, "probe-1-abcd1234");
        assertEquals("probe-1-abcd1234", target.getFirst("CommandCode-Session-Id"));
        assertEquals("PaperReader", target.getFirst("X-Title"));

        assertNull(CustomLlmHeadersHelper.encodeBase64Header(new LinkedHashMap<>()));
        assertFalse(CustomLlmHeadersHelper.fromJson("not-json").containsKey("Authorization"));
    }
}

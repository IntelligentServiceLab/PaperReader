package com.workbench.common;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.util.List;
import java.util.Map;

/**
 * 将 Python 返回的 /api/papers/{id}/crop?path=... 相对路径统一改写为 Spring Boot 网关路径 /api/v1/papers/{id}/crop?path=...
 */
public final class CropUrlRewriter {

    private static final String PYTHON_PREFIX = "/api/papers/";
    private static final String GATEWAY_PREFIX = "/api/v1/papers/";

    private CropUrlRewriter() {
    }

    public static String rewriteUrl(String url) {
        if (url != null && url.startsWith(PYTHON_PREFIX)) {
            return GATEWAY_PREFIX + url.substring(PYTHON_PREFIX.length());
        }
        return url;
    }

    @SuppressWarnings("unchecked")
    public static void rewriteSentImagesInMap(Map<String, Object> container) {
        if (container == null) {
            return;
        }
        Object latestRunObj = container.get("latest_run");
        if (latestRunObj instanceof Map) {
            rewriteSentImageList(((Map<String, Object>) latestRunObj).get("sent_images"));
        }
        rewriteSentImageList(container.get("sent_images"));
    }

    @SuppressWarnings("unchecked")
    private static void rewriteSentImageList(Object sentImagesObj) {
        if (!(sentImagesObj instanceof List)) {
            return;
        }
        for (Object item : (List<Object>) sentImagesObj) {
            if (item instanceof Map) {
                Map<String, Object> map = (Map<String, Object>) item;
                Object urlObj = map.get("url");
                if (urlObj instanceof String) {
                    map.put("url", rewriteUrl((String) urlObj));
                }
            }
        }
    }

    public static void rewriteSentImagesInJsonNode(JsonNode resultNode) {
        if (resultNode == null || !resultNode.isObject()) {
            return;
        }
        JsonNode sentImages = resultNode.get("sent_images");
        if (sentImages != null && sentImages.isArray()) {
            ArrayNode arr = (ArrayNode) sentImages;
            for (JsonNode item : arr) {
                if (item != null && item.isObject()) {
                    ObjectNode obj = (ObjectNode) item;
                    JsonNode urlNode = obj.get("url");
                    if (urlNode != null && urlNode.isTextual()) {
                        obj.put("url", rewriteUrl(urlNode.asText()));
                    }
                }
            }
        }
    }
}

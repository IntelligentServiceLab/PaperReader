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
        rewriteImageArrayNode(resultNode.get("sent_images"));
    }

    /**
     * 改写 SSE done 事件 result.user_images[].url 为网关前缀。
     */
    public static void rewriteUserImagesInJsonNode(JsonNode resultNode) {
        if (resultNode == null || !resultNode.isObject()) {
            return;
        }
        rewriteImageArrayNode(resultNode.get("user_images"));
    }

    /**
     * 改写 SSE done 事件 result.region_crops.{focus,context}.url 与 items[].url 为网关前缀。
     */
    public static void rewriteRegionCropsInJsonNode(JsonNode resultNode) {
        if (resultNode == null || !resultNode.isObject()) {
            return;
        }
        JsonNode cropsNode = resultNode.get("region_crops");
        if (cropsNode == null || !cropsNode.isObject()) {
            return;
        }
        for (String slot : new String[]{"focus", "context"}) {
            JsonNode item = cropsNode.get(slot);
            if (item != null && item.isObject()) {
                ObjectNode obj = (ObjectNode) item;
                JsonNode urlNode = obj.get("url");
                if (urlNode != null && urlNode.isTextual()) {
                    obj.put("url", rewriteUrl(urlNode.asText()));
                }
            }
        }
        rewriteImageArrayNode(cropsNode.get("items"));
    }

    /**
     * 改写会话/标签历史响应中 messages[].user_images[].url 与 messages[].region_crops.*.url 为网关前缀。
     */
    @SuppressWarnings("unchecked")
    public static void rewriteMessageUserImagesInMap(Map<String, Object> container) {
        if (container == null) {
            return;
        }
        Object messagesObj = container.get("messages");
        if (!(messagesObj instanceof List)) {
            return;
        }
        for (Object msgItem : (List<Object>) messagesObj) {
            if (msgItem instanceof Map) {
                Map<String, Object> msgMap = (Map<String, Object>) msgItem;
                rewriteSentImageList(msgMap.get("user_images"));
                rewriteRegionCropsMap(msgMap.get("region_crops"));
            }
        }
    }

    @SuppressWarnings("unchecked")
    private static void rewriteRegionCropsMap(Object regionCropsObj) {
        if (!(regionCropsObj instanceof Map)) {
            return;
        }
        Map<String, Object> cropsMap = (Map<String, Object>) regionCropsObj;
        for (String slot : new String[]{"focus", "context"}) {
            Object itemObj = cropsMap.get(slot);
            if (itemObj instanceof Map) {
                Map<String, Object> itemMap = (Map<String, Object>) itemObj;
                Object urlObj = itemMap.get("url");
                if (urlObj instanceof String) {
                    itemMap.put("url", rewriteUrl((String) urlObj));
                }
            }
        }
        rewriteSentImageList(cropsMap.get("items"));
    }

    private static void rewriteImageArrayNode(JsonNode imageArray) {
        if (imageArray != null && imageArray.isArray()) {
            ArrayNode arr = (ArrayNode) imageArray;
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

    /**
     * 改写翻译快照响应或单块重试响应中的 block.img_url（Map 结构）。
     */
    @SuppressWarnings("unchecked")
    public static void rewriteTranslationInMap(Map<String, Object> container) {
        if (container == null) {
            return;
        }
        Object blockObj = container.get("block");
        if (blockObj instanceof Map) {
            rewriteBlockImgUrlInMap((Map<String, Object>) blockObj);
        }
        Object pagesObj = container.get("pages");
        if (pagesObj instanceof List) {
            for (Object pageItem : (List<Object>) pagesObj) {
                if (!(pageItem instanceof Map)) {
                    continue;
                }
                Object blocksObj = ((Map<String, Object>) pageItem).get("blocks");
                if (!(blocksObj instanceof List)) {
                    continue;
                }
                for (Object blk : (List<Object>) blocksObj) {
                    if (blk instanceof Map) {
                        rewriteBlockImgUrlInMap((Map<String, Object>) blk);
                    }
                }
            }
        }
    }

    /**
     * 改写翻译 SSE 事件载荷中的 block.img_url（JsonNode 结构）。
     */
    public static void rewriteTranslationBlockInJsonNode(JsonNode rootNode) {
        if (rootNode == null || !rootNode.isObject()) {
            return;
        }
        rewriteBlockImgUrlInNode(rootNode.get("block"));
        JsonNode pages = rootNode.get("pages");
        if (pages != null && pages.isArray()) {
            for (JsonNode page : pages) {
                if (page != null && page.isObject()) {
                    JsonNode blocks = page.get("blocks");
                    if (blocks != null && blocks.isArray()) {
                        for (JsonNode blk : blocks) {
                            rewriteBlockImgUrlInNode(blk);
                        }
                    }
                }
            }
        }
    }

    private static void rewriteBlockImgUrlInMap(Map<String, Object> blockMap) {
        if (blockMap == null) {
            return;
        }
        Object imgUrlObj = blockMap.get("img_url");
        if (imgUrlObj instanceof String) {
            blockMap.put("img_url", rewriteUrl((String) imgUrlObj));
        }
    }

    private static void rewriteBlockImgUrlInNode(JsonNode blockNode) {
        if (blockNode == null || !blockNode.isObject()) {
            return;
        }
        ObjectNode obj = (ObjectNode) blockNode;
        JsonNode imgUrlNode = obj.get("img_url");
        if (imgUrlNode != null && imgUrlNode.isTextual()) {
            obj.put("img_url", rewriteUrl(imgUrlNode.asText()));
        }
    }
}

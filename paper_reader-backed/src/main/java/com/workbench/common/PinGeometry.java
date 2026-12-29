package com.workbench.common;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.util.StringUtils;

import java.util.List;

/**
 * 精读笔记与会话图钉共享的归一化坐标校验与编解码工具（0–1000 坐标空间）：
 * <ul>
 *   <li>常规选区矩形：{@code 0 <= x0 < x1 <= 1000} 且 {@code 0 <= y0 < y1 <= 1000}；</li>
 *   <li>Zotero 式图钉点坐标：允许零面积点锚框 {@code [x, y, x, y]}（{@code x0 <= x1 && y0 <= y1}）。</li>
 * </ul>
 */
public final class PinGeometry {

    public static final double PIN_POINT_EPSILON = 2.0;

    private static final TypeReference<List<Double>> BBOX_TYPE =
            new TypeReference<List<Double>>() {
            };

    private static final ObjectMapper DEFAULT_MAPPER = new ObjectMapper();

    private PinGeometry() {
    }

    /**
     * 校验 {@code (pdfPage, bbox)} 是否成对有效（均为空表示不绑定）。
     */
    public static void validateRegionOrPinPair(Integer pdfPage, List<Double> bbox) {
        if (pdfPage == null && bbox == null) {
            return;
        }
        if (pdfPage == null || pdfPage < 1) {
            throw BizException.badRequest("绑定位置时 pdf_page 必须大于等于 1 且与 bbox 成对提供");
        }
        if (!isValidPinOrRegionBbox(bbox)) {
            throw BizException.badRequest(
                    "bbox 需为 4 元数组且满足 0 <= x0 <= x1 <= 1000、0 <= y0 <= y1 <= 1000");
        }
    }

    /**
     * 判断 4 元坐标数组是否满足图钉点或常规矩形框约束。
     */
    public static boolean isValidPinOrRegionBbox(List<Double> bbox) {
        if (bbox == null || bbox.size() != 4) {
            return false;
        }
        Double x0 = bbox.get(0);
        Double y0 = bbox.get(1);
        Double x1 = bbox.get(2);
        Double y1 = bbox.get(3);
        if (!isFinite(x0) || !isFinite(y0) || !isFinite(x1) || !isFinite(y1)) {
            return false;
        }
        return x0 >= 0.0 && x0 <= x1 && x1 <= 1000.0 && y0 >= 0.0 && y0 <= y1 && y1 <= 1000.0;
    }

    /**
     * 判断有效坐标是否为纯图钉点锚框（宽高均不超过 {@link #PIN_POINT_EPSILON}）。
     */
    public static boolean isPinPointBbox(List<Double> bbox) {
        if (!isValidPinOrRegionBbox(bbox)) {
            return false;
        }
        return Math.abs(bbox.get(2) - bbox.get(0)) <= PIN_POINT_EPSILON
                && Math.abs(bbox.get(3) - bbox.get(1)) <= PIN_POINT_EPSILON;
    }

    public static String serializeBbox(ObjectMapper mapper, List<Double> bbox) {
        if (bbox == null || bbox.isEmpty()) {
            return null;
        }
        ObjectMapper eff = mapper != null ? mapper : DEFAULT_MAPPER;
        try {
            return eff.writeValueAsString(bbox);
        } catch (JsonProcessingException ex) {
            throw BizException.badRequest("序列化 bbox 失败: " + ex.getMessage());
        }
    }

    public static List<Double> deserializeBbox(ObjectMapper mapper, String bboxJson) {
        if (!StringUtils.hasText(bboxJson)) {
            return null;
        }
        ObjectMapper eff = mapper != null ? mapper : DEFAULT_MAPPER;
        try {
            List<Double> parsed = eff.readValue(bboxJson, BBOX_TYPE);
            return (parsed != null && parsed.size() == 4) ? parsed : null;
        } catch (JsonProcessingException ex) {
            return null;
        }
    }

    private static boolean isFinite(Double val) {
        return val != null && !val.isNaN() && !val.isInfinite();
    }
}

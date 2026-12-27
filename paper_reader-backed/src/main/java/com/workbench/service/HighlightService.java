package com.workbench.service;

import com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.workbench.common.BizException;
import com.workbench.dto.CreateHighlightRequest;
import com.workbench.dto.HighlightResp;
import com.workbench.dto.UpdateHighlightRequest;
import com.workbench.entity.UserPdfHighlight;
import com.workbench.mapper.UserPdfHighlightMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import java.time.LocalDateTime;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * Zotero 风格多色荧光高亮与 PDF 自由文字框批注持久化服务（按 user_id 严格隔离）。
 */
@Service
@RequiredArgsConstructor
public class HighlightService {

    private static final Set<String> ALLOWED_COLORS = Collections.unmodifiableSet(
            new HashSet<>(Arrays.asList("yellow", "green", "blue", "pink", "purple", "ink"))
    );
    private static final Set<String> ALLOWED_KINDS = Collections.unmodifiableSet(
            new HashSet<>(Arrays.asList("highlight", "textbox"))
    );
    private static final Set<String> ALLOWED_STYLE_BGS = Collections.unmodifiableSet(
            new HashSet<>(Arrays.asList("transparent", "white", "tinted"))
    );
    private static final int MAX_STYLE_JSON_LENGTH = 512;
    private static final int DEFAULT_FONT_SIZE = 14;
    private static final int MIN_FONT_SIZE = 8;
    private static final int MAX_FONT_SIZE = 72;
    private static final TypeReference<List<List<Double>>> RECTS_TYPE =
            new TypeReference<List<List<Double>>>() {
            };
    private static final TypeReference<Map<String, Object>> STYLE_TYPE =
            new TypeReference<Map<String, Object>>() {
            };

    private final UserPdfHighlightMapper userPdfHighlightMapper;
    private final PaperService paperService;
    private final ObjectMapper objectMapper;

    public List<HighlightResp> listHighlights(Long userId, String paperId) {
        paperService.assertUserHasPaper(userId, paperId);

        List<UserPdfHighlight> rows = userPdfHighlightMapper.selectList(
                Wrappers.<UserPdfHighlight>lambdaQuery()
                        .eq(UserPdfHighlight::getUserId, userId)
                        .eq(UserPdfHighlight::getPaperId, paperId)
                        .orderByAsc(UserPdfHighlight::getPdfPage)
                        .orderByAsc(UserPdfHighlight::getCreatedAt)
                        .orderByAsc(UserPdfHighlight::getId)
        );
        if (rows == null || rows.isEmpty()) {
            return Collections.emptyList();
        }
        return rows.stream().map(this::toResp).collect(Collectors.toList());
    }

    @Transactional(rollbackFor = Exception.class)
    public HighlightResp createHighlight(Long userId, String paperId, CreateHighlightRequest request) {
        paperService.assertUserHasPaper(userId, paperId);
        if (request == null) {
            throw BizException.badRequest("请求体不能为空");
        }
        if (request.getPdfPage() == null || request.getPdfPage() < 1) {
            throw BizException.badRequest("pdf_page 必须大于等于 1");
        }
        String normalizedKind = normalizeKind(request.getKind());
        int resolvedFontSize = normalizeFontSize(request.getFontSize());
        validateRects(request.getRects());
        if (!StringUtils.hasText(request.getSelectedText())) {
            throw BizException.badRequest("selected_text 不能为空");
        }

        String normalizedColor = normalizeColor(request.getColor(), true);
        String rectsJson = serializeRects(request.getRects());
        Map<String, Object> normalizedStyle = normalizeStyle(request.getStyle());
        String styleJson = serializeStyle(normalizedStyle);
        LocalDateTime now = LocalDateTime.now();

        UserPdfHighlight entity = new UserPdfHighlight();
        entity.setUserId(userId);
        entity.setPaperId(paperId);
        entity.setPdfPage(request.getPdfPage());
        entity.setKind(normalizedKind);
        entity.setRectsJson(rectsJson);
        entity.setColor(normalizedColor);
        entity.setFontSize(resolvedFontSize);
        entity.setStyleJson(styleJson);
        entity.setSelectedText(request.getSelectedText().trim());
        entity.setComment(request.getComment());
        entity.setCreatedAt(now);
        entity.setUpdatedAt(now);
        userPdfHighlightMapper.insert(entity);

        return toResp(entity, request.getRects(), normalizedStyle);
    }

    @Transactional(rollbackFor = Exception.class)
    public HighlightResp updateHighlight(Long userId, Long highlightId, UpdateHighlightRequest request) {
        UserPdfHighlight entity = requireOwnedHighlight(userId, highlightId);
        boolean hasColor = request != null && request.getColor() != null;
        boolean hasComment = request != null && request.getComment() != null;
        boolean hasSelectedText = request != null && request.getSelectedText() != null;
        boolean hasRects = request != null && request.getRects() != null;
        boolean hasFontSize = request != null && request.getFontSize() != null;
        boolean hasStyle = request != null && request.getStyle() != null;

        if (hasColor || hasComment || hasSelectedText || hasRects || hasFontSize || hasStyle) {
            LocalDateTime now = LocalDateTime.now();
            LambdaUpdateWrapper<UserPdfHighlight> wrapper = Wrappers.<UserPdfHighlight>lambdaUpdate()
                    .eq(UserPdfHighlight::getId, entity.getId());

            if (hasColor) {
                String normalizedColor = normalizeColor(request.getColor(), false);
                wrapper.set(UserPdfHighlight::getColor, normalizedColor);
                entity.setColor(normalizedColor);
            }
            if (hasComment) {
                String nextComment = request.getComment();
                wrapper.set(UserPdfHighlight::getComment, nextComment);
                entity.setComment(nextComment);
            }
            if (hasSelectedText) {
                if (!StringUtils.hasText(request.getSelectedText())) {
                    throw BizException.badRequest("selected_text 不能为空");
                }
                String trimmedText = request.getSelectedText().trim();
                wrapper.set(UserPdfHighlight::getSelectedText, trimmedText);
                entity.setSelectedText(trimmedText);
            }
            if (hasRects) {
                validateRects(request.getRects());
                String rectsJson = serializeRects(request.getRects());
                wrapper.set(UserPdfHighlight::getRectsJson, rectsJson);
                entity.setRectsJson(rectsJson);
            }
            if (hasFontSize) {
                int resolvedFontSize = normalizeFontSize(request.getFontSize());
                wrapper.set(UserPdfHighlight::getFontSize, resolvedFontSize);
                entity.setFontSize(resolvedFontSize);
            }
            if (hasStyle) {
                Map<String, Object> normalizedStyle = normalizeStyle(request.getStyle());
                String styleJson = serializeStyle(normalizedStyle);
                wrapper.set(UserPdfHighlight::getStyleJson, styleJson);
                entity.setStyleJson(styleJson);
            }
            wrapper.set(UserPdfHighlight::getUpdatedAt, now);
            userPdfHighlightMapper.update(null, wrapper);
            entity.setUpdatedAt(now);
        }

        return toResp(entity);
    }

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> deleteHighlight(Long userId, Long highlightId) {
        UserPdfHighlight entity = requireOwnedHighlight(userId, highlightId);
        userPdfHighlightMapper.deleteById(entity.getId());

        Map<String, Object> result = new HashMap<>();
        result.put("id", highlightId);
        result.put("deleted", true);
        return result;
    }

    private UserPdfHighlight requireOwnedHighlight(Long userId, Long highlightId) {
        UserPdfHighlight entity = userPdfHighlightMapper.selectById(highlightId);
        if (entity == null) {
            throw BizException.notFound("未找到高亮记录: " + highlightId);
        }
        if (!userId.equals(entity.getUserId())) {
            throw BizException.forbidden("无权操作其他用户的高亮批注");
        }
        return entity;
    }

    private void validateRects(List<List<Double>> rects) {
        if (rects == null || rects.isEmpty()) {
            throw BizException.badRequest("rects 不能为空");
        }
        for (List<Double> rect : rects) {
            if (rect == null || rect.size() != 4) {
                throw BizException.badRequest("rects 中每个矩形必须包含 4 个坐标值 [x0, y0, x1, y1]");
            }
            Double x0 = rect.get(0);
            Double y0 = rect.get(1);
            Double x1 = rect.get(2);
            Double y1 = rect.get(3);
            if (!isFinite(x0) || !isFinite(y0) || !isFinite(x1) || !isFinite(y1)) {
                throw BizException.badRequest("rects 坐标必须为有效数值");
            }
            if (x0 < 0.0 || x0 >= x1 || x1 > 1000.0 || y0 < 0.0 || y0 >= y1 || y1 > 1000.0) {
                throw BizException.badRequest("rects 坐标需满足 0 <= x0 < x1 <= 1000 且 0 <= y0 < y1 <= 1000");
            }
        }
    }

    private boolean isFinite(Double val) {
        return val != null && !val.isNaN() && !val.isInfinite();
    }

    private String normalizeKind(String rawKind) {
        if (!StringUtils.hasText(rawKind)) {
            return "highlight";
        }
        String normalized = rawKind.trim().toLowerCase(Locale.ROOT);
        if (!ALLOWED_KINDS.contains(normalized)) {
            throw BizException.badRequest("不支持的批注类型 kind: " + rawKind);
        }
        return normalized;
    }

    private int normalizeFontSize(Integer rawFontSize) {
        if (rawFontSize == null) {
            return DEFAULT_FONT_SIZE;
        }
        if (rawFontSize < MIN_FONT_SIZE || rawFontSize > MAX_FONT_SIZE) {
            throw BizException.badRequest("font_size 需在 8~72 px 之间");
        }
        return rawFontSize;
    }

    private String normalizeColor(String rawColor, boolean allowDefault) {
        if (!StringUtils.hasText(rawColor)) {
            if (allowDefault) {
                return "yellow";
            }
            throw BizException.badRequest("color 不能为空，支持: yellow, green, blue, pink, purple, ink");
        }
        String normalized = rawColor.trim().toLowerCase(Locale.ROOT);
        if (!ALLOWED_COLORS.contains(normalized)) {
            throw BizException.badRequest("不支持的高亮颜色: " + rawColor);
        }
        return normalized;
    }

    private String serializeRects(List<List<Double>> rects) {
        try {
            return objectMapper.writeValueAsString(rects);
        } catch (JsonProcessingException ex) {
            throw BizException.badRequest("序列化 rects 失败: " + ex.getMessage());
        }
    }

    private List<List<Double>> deserializeRects(String rectsJson) {
        if (!StringUtils.hasText(rectsJson)) {
            return Collections.emptyList();
        }
        try {
            return objectMapper.readValue(rectsJson, RECTS_TYPE);
        } catch (JsonProcessingException ex) {
            throw new IllegalStateException("反序列化 rects_json 失败", ex);
        }
    }

    /**
     * 可扩展展示样式白名单校验与归一化（拒绝非法键/类型并限制体积，兼容历史 null 记录）。
     */
    private Map<String, Object> normalizeStyle(Map<String, Object> rawStyle) {
        if (rawStyle == null || rawStyle.isEmpty()) {
            return null;
        }
        if (rawStyle.size() > 16) {
            throw BizException.badRequest("style 字段数量超出限制");
        }
        Map<String, Object> clean = new HashMap<>();
        for (Map.Entry<String, Object> entry : rawStyle.entrySet()) {
            String key = entry.getKey();
            Object value = entry.getValue();
            if (value == null) {
                continue;
            }
            if ("bg".equals(key)) {
                if (!(value instanceof String)) {
                    throw BizException.badRequest("style.bg 必须为字符串");
                }
                String bg = ((String) value).trim().toLowerCase(Locale.ROOT);
                if (!ALLOWED_STYLE_BGS.contains(bg)) {
                    throw BizException.badRequest("不支持的文字框背景样式 bg: " + value);
                }
                clean.put("bg", bg);
            } else if ("border".equals(key)) {
                if (!(value instanceof Boolean)) {
                    throw BizException.badRequest("style.border 必须为布尔值");
                }
                clean.put("border", value);
            } else {
                throw BizException.badRequest("不支持的样式键 style." + key);
            }
        }
        return clean.isEmpty() ? null : clean;
    }

    private String serializeStyle(Map<String, Object> style) {
        if (style == null || style.isEmpty()) {
            return null;
        }
        try {
            String json = objectMapper.writeValueAsString(style);
            if (json.length() > MAX_STYLE_JSON_LENGTH) {
                throw BizException.badRequest("style JSON 体积超出限制");
            }
            return json;
        } catch (JsonProcessingException ex) {
            throw BizException.badRequest("序列化 style 失败: " + ex.getMessage());
        }
    }

    private Map<String, Object> deserializeStyle(String styleJson) {
        if (!StringUtils.hasText(styleJson)) {
            return null;
        }
        try {
            Map<String, Object> parsed = objectMapper.readValue(styleJson, STYLE_TYPE);
            return (parsed == null || parsed.isEmpty()) ? null : parsed;
        } catch (JsonProcessingException ex) {
            return null;
        }
    }

    private HighlightResp toResp(UserPdfHighlight entity) {
        return toResp(
                entity,
                deserializeRects(entity.getRectsJson()),
                deserializeStyle(entity.getStyleJson())
        );
    }

    private HighlightResp toResp(
            UserPdfHighlight entity,
            List<List<Double>> rects,
            Map<String, Object> style
    ) {
        return HighlightResp.builder()
                .id(entity.getId())
                .paperId(entity.getPaperId())
                .pdfPage(entity.getPdfPage())
                .kind(StringUtils.hasText(entity.getKind()) ? entity.getKind() : "highlight")
                .rects(rects)
                .color(entity.getColor())
                .fontSize(entity.getFontSize() != null ? entity.getFontSize() : DEFAULT_FONT_SIZE)
                .style(style)
                .selectedText(entity.getSelectedText())
                .comment(entity.getComment())
                .createdAt(entity.getCreatedAt())
                .updatedAt(entity.getUpdatedAt())
                .build();
    }
}

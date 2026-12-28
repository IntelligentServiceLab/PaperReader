package com.workbench.common;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.util.StringUtils;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Locale;

/**
 * 模型上下文窗口上限 4 层瀑布流解析器（与 Python 端 `model_limits.py` 严格对齐）：
 * user（手动覆盖） -> api（/models 元数据探测） -> registry（内置模型目录） -> default（128k 兜底）。
 */
public final class ModelContextWindowResolver {

    public static final int DEFAULT_CONTEXT_WINDOW_TOKENS = 131_072;
    public static final int MIN_CONTEXT_WINDOW_TOKENS = 8_192;
    public static final int MAX_CONTEXT_WINDOW_TOKENS = 2_000_000;

    private static final List<String> META_WINDOW_KEYS = Collections.unmodifiableList(
            Arrays.asList(
                    "context_length",
                    "context_window",
                    "max_model_len",
                    "max_context_length",
                    "input_token_limit",
                    "max_input_tokens",
                    "n_ctx"
            )
    );

    private static final List<RegistryEntry> REGISTRY = Collections.unmodifiableList(
            Arrays.asList(
                    // OpenAI
                    new RegistryEntry("gpt-5", 400_000),
                    new RegistryEntry("gpt-4.1", 1_047_576),
                    new RegistryEntry("gpt-4o", 128_000),
                    new RegistryEntry("gpt-4-turbo", 128_000),
                    new RegistryEntry("gpt-4-32k", 32_768),
                    new RegistryEntry("gpt-3.5-turbo", 16_385),
                    new RegistryEntry("o4-mini", 200_000),
                    new RegistryEntry("o3-mini", 200_000),
                    new RegistryEntry("o3", 200_000),
                    new RegistryEntry("o1-mini", 128_000),
                    new RegistryEntry("o1", 200_000),
                    // Anthropic Claude
                    new RegistryEntry("claude-sonnet-4", 200_000),
                    new RegistryEntry("claude-opus-4", 200_000),
                    new RegistryEntry("claude-3-7-sonnet", 200_000),
                    new RegistryEntry("claude-3.7-sonnet", 200_000),
                    new RegistryEntry("claude-3-5-sonnet", 200_000),
                    new RegistryEntry("claude-3.5-sonnet", 200_000),
                    new RegistryEntry("claude-3-5-haiku", 200_000),
                    new RegistryEntry("claude-3.5-haiku", 200_000),
                    new RegistryEntry("claude-3", 200_000),
                    // Google Gemini
                    new RegistryEntry("gemini-2.5", 1_048_576),
                    new RegistryEntry("gemini-2.0", 1_048_576),
                    new RegistryEntry("gemini-1.5-pro", 2_097_152),
                    new RegistryEntry("gemini-1.5-flash", 1_048_576),
                    // 通义千问 Qwen
                    new RegistryEntry("qwen3-vl-plus", 262_144),
                    new RegistryEntry("qwen3-vl-flash", 262_144),
                    new RegistryEntry("qwen3-vl", 262_144),
                    new RegistryEntry("qwen3-max", 262_144),
                    new RegistryEntry("qwen3-plus", 131_072),
                    new RegistryEntry("qwen3", 131_072),
                    new RegistryEntry("qwen2.5-vl", 131_072),
                    new RegistryEntry("qwen-vl-max", 131_072),
                    new RegistryEntry("qwen-vl-plus", 131_072),
                    new RegistryEntry("qwen-long", 1_000_000),
                    new RegistryEntry("qwen-max", 131_072),
                    new RegistryEntry("qwen-plus", 131_072),
                    new RegistryEntry("qwen-turbo", 131_072),
                    new RegistryEntry("qvq", 131_072),
                    // DeepSeek
                    new RegistryEntry("deepseek-reasoner", 131_072),
                    new RegistryEntry("deepseek-chat", 131_072),
                    new RegistryEntry("deepseek-v3", 131_072),
                    new RegistryEntry("deepseek-r1", 131_072),
                    // 智谱 GLM
                    new RegistryEntry("glm-4.5v", 65_536),
                    new RegistryEntry("glm-4.5", 131_072),
                    new RegistryEntry("glm-4v", 65_536),
                    new RegistryEntry("glm-4", 131_072),
                    // Kimi / 豆包
                    new RegistryEntry("kimi-k2.5", 262_144),
                    new RegistryEntry("kimi-k2", 131_072),
                    new RegistryEntry("moonshot-v1-128k", 131_072),
                    new RegistryEntry("moonshot-v1-32k", 32_768),
                    new RegistryEntry("moonshot-v1-8k", 8_192),
                    new RegistryEntry("doubao-1-5", 131_072),
                    new RegistryEntry("doubao-seed", 262_144)
            )
    );

    private ModelContextWindowResolver() {
    }

    public static Integer normalize(Integer value) {
        if (value == null) {
            return null;
        }
        if (value < MIN_CONTEXT_WINDOW_TOKENS || value > MAX_CONTEXT_WINDOW_TOKENS) {
            return null;
        }
        return value;
    }

    public static ResolvedWindow resolveFromRegistry(String modelName) {
        if (StringUtils.hasText(modelName)) {
            String lower = modelName.trim().toLowerCase(Locale.ROOT);
            int slashIdx = lower.lastIndexOf('/');
            String tail = slashIdx >= 0 ? lower.substring(slashIdx + 1) : lower;
            for (String candidate : Arrays.asList(tail, lower)) {
                for (RegistryEntry entry : REGISTRY) {
                    if (candidate.equals(entry.prefix) || candidate.startsWith(entry.prefix)) {
                        return new ResolvedWindow(entry.tokens, "registry");
                    }
                }
            }
        }
        return new ResolvedWindow(DEFAULT_CONTEXT_WINDOW_TOKENS, "default");
    }

    public static ResolvedWindow resolveFromModelsResponse(String rawJson,
                                                           String targetModelName,
                                                           ObjectMapper objectMapper) {
        if (!StringUtils.hasText(rawJson) || !StringUtils.hasText(targetModelName) || objectMapper == null) {
            return null;
        }
        String target = targetModelName.trim().toLowerCase(Locale.ROOT);
        try {
            JsonNode root = objectMapper.readTree(rawJson);
            JsonNode listNode = null;
            if (root.has("data") && root.get("data").isArray()) {
                listNode = root.get("data");
            } else if (root.has("models") && root.get("models").isArray()) {
                listNode = root.get("models");
            } else if (root.isArray()) {
                listNode = root;
            }
            if (listNode == null) {
                return null;
            }
            for (JsonNode item : listNode) {
                if (!item.isObject()) {
                    continue;
                }
                String id = item.path("id").asText("").trim().toLowerCase(Locale.ROOT);
                if (!StringUtils.hasText(id)) {
                    id = item.path("name").asText("").trim().toLowerCase(Locale.ROOT);
                }
                if (!target.equals(id) && !id.endsWith("/" + target)) {
                    continue;
                }
                Integer extracted = extractWindowFromNode(item);
                if (extracted != null) {
                    return new ResolvedWindow(extracted, "api");
                }
            }
        } catch (Exception ignored) {
            return null;
        }
        return null;
    }

    private static Integer extractWindowFromNode(JsonNode node) {
        for (String key : META_WINDOW_KEYS) {
            JsonNode val = node.get(key);
            if (val != null && val.isNumber()) {
                Integer norm = normalize(val.intValue());
                if (norm != null) {
                    return norm;
                }
            }
        }
        JsonNode limits = node.get("top_provider");
        if (limits != null && limits.isObject()) {
            JsonNode val = limits.get("context_length");
            if (val != null && val.isNumber()) {
                return normalize(val.intValue());
            }
        }
        return null;
    }

    private static final class RegistryEntry {
        final String prefix;
        final int tokens;

        RegistryEntry(String prefix, int tokens) {
            this.prefix = prefix;
            this.tokens = tokens;
        }
    }

    public static final class ResolvedWindow {
        private final int tokens;
        private final String source;

        public ResolvedWindow(int tokens, String source) {
            this.tokens = tokens;
            this.source = source;
        }

        public int getTokens() {
            return tokens;
        }

        public String getSource() {
            return source;
        }
    }
}

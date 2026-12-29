package com.workbench.controller;

import com.workbench.common.GlobalExceptionHandler;
import com.workbench.config.AuthProperties;
import com.workbench.config.JwtAuthenticationFilter;
import com.workbench.config.JwtProperties;
import com.workbench.config.JwtTokenProvider;
import com.workbench.config.MyBatisConfig;
import com.workbench.config.SecurityConfig;
import com.workbench.dto.AiConfigResp;
import com.workbench.dto.AiModelsResp;
import com.workbench.dto.LlmProfileResp;
import com.workbench.dto.ProviderQuotaResp;
import com.workbench.dto.TestAiConfigResp;
import com.workbench.service.UserAiConfigService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.ComponentScan;
import org.springframework.context.annotation.FilterType;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

import java.util.Arrays;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(
        controllers = AiConfigController.class,
        excludeFilters = @ComponentScan.Filter(type = FilterType.ASSIGNABLE_TYPE, classes = MyBatisConfig.class)
)
@Import({SecurityConfig.class, JwtAuthenticationFilter.class, GlobalExceptionHandler.class,
        AiConfigControllerWebTest.TestSecurityBeans.class})
class AiConfigControllerWebTest {

    @TestConfiguration
    static class TestSecurityBeans {
        @Bean
        public JwtProperties jwtProperties() {
            JwtProperties props = new JwtProperties();
            props.setSecret("unit-test-jwt-secret-key-at-least-32-bytes-long");
            props.setExpirationMs(1800_000L);
            return props;
        }

        @Bean
        public AuthProperties authProperties() {
            return new AuthProperties();
        }

        @Bean
        public JwtTokenProvider jwtTokenProvider(JwtProperties props) {
            return new JwtTokenProvider(props);
        }
    }

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JwtTokenProvider jwtTokenProvider;

    @MockBean
    private UserAiConfigService userAiConfigService;

    @Test
    void aiConfigEndpointsRequireJwtAuthentication() throws Exception {
        mockMvc.perform(get("/api/v1/ai-config"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value(401));

        mockMvc.perform(put("/api/v1/ai-config")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"base_url\":\"https://api.openai.com/v1\"}"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value(401));
    }

    @Test
    void aiConfigEndpointsReturnSnakeCaseFieldsWithValidJwt() throws Exception {
        String token = jwtTokenProvider.generateToken(7L, "alice", "USER");

        AiConfigResp resp = AiConfigResp.builder()
                .llmConfigured(true)
                .providerName("openai")
                .baseUrl("https://api.openai.com/v1")
                .modelName("gpt-4o-mini")
                .apiKeyMasked("sk-****9f3a")
                .mineruConfigured(false)
                .mineruTokenMasked(null)
                .platformMineruUsed(2)
                .platformMineruLimit(3)
                .customHeaders(java.util.Collections.singletonMap("CommandCode-Session-Id", "{{session_id}}"))
                .build();

        when(userAiConfigService.getConfig(7L)).thenReturn(resp);
        when(userAiConfigService.updateConfig(eq(7L), any())).thenReturn(resp);
        when(userAiConfigService.testConfig(eq(7L), any())).thenReturn(
                TestAiConfigResp.builder()
                        .ok(true)
                        .latencyMs(42L)
                        .model("gpt-4o-mini")
                        .message("连通性测试成功")
                        .build()
        );
        when(userAiConfigService.deleteConfig(7L)).thenReturn(
                AiConfigResp.builder()
                        .llmConfigured(false)
                        .providerName("custom")
                        .mineruConfigured(false)
                        .platformMineruUsed(2)
                        .platformMineruLimit(3)
                        .build()
        );

        mockMvc.perform(get("/api/v1/ai-config")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.llm_configured").value(true))
                .andExpect(jsonPath("$.data.api_key_masked").value("sk-****9f3a"))
                .andExpect(jsonPath("$.data.platform_mineru_used").value(2))
                .andExpect(jsonPath("$.data.platform_mineru_limit").value(3))
                .andExpect(jsonPath("$.data.custom_headers.CommandCode-Session-Id").value("{{session_id}}"));

        mockMvc.perform(put("/api/v1/ai-config")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"provider_name\":\"openai\",\"base_url\":\"https://api.openai.com/v1\",\"model_name\":\"gpt-4o-mini\",\"api_key\":\"sk-1234569f3a\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.llm_configured").value(true));

        mockMvc.perform(post("/api/v1/ai-config/test")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.ok").value(true))
                .andExpect(jsonPath("$.data.latency_ms").value(42));

        when(userAiConfigService.listModels(eq(7L), any())).thenReturn(
                AiModelsResp.builder()
                        .models(Arrays.asList("gpt-4o", "deepseek-chat"))
                        .count(2)
                        .build()
        );
        mockMvc.perform(post("/api/v1/ai-config/models")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"base_url\":\"https://api.openai.com/v1\",\"api_key\":\"sk-demo\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.count").value(2))
                .andExpect(jsonPath("$.data.models[0]").value("gpt-4o"))
                .andExpect(jsonPath("$.data.models[1]").value("deepseek-chat"));

        mockMvc.perform(delete("/api/v1/ai-config")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.llm_configured").value(false));

        // 多供应商档案 CRUD、激活与额度查询端点
        AiConfigResp profileConfig = AiConfigResp.builder()
                .llmConfigured(true)
                .activeProfileId(11L)
                .activeProfileName("Command Code")
                .profiles(Arrays.asList(LlmProfileResp.builder()
                        .id(11L)
                        .displayName("Command Code")
                        .providerName("commandcode")
                        .baseUrl("https://api.commandcode.ai/provider/v1")
                        .modelName("claude-sonnet-4-5")
                        .active(true)
                        .quotaSupported(true)
                        .build()))
                .build();
        when(userAiConfigService.createProfile(eq(7L), any())).thenReturn(profileConfig);
        when(userAiConfigService.activateProfile(eq(7L), eq(11L), any())).thenReturn(profileConfig);
        when(userAiConfigService.duplicateProfile(7L, 11L)).thenReturn(profileConfig);
        when(userAiConfigService.queryProfileQuota(7L, 11L, true)).thenReturn(
                ProviderQuotaResp.builder()
                        .profileId(11L)
                        .providerName("commandcode")
                        .supported(true)
                        .status("ok")
                        .kind("windows")
                        .build()
        );

        mockMvc.perform(post("/api/v1/ai-config/profiles")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"display_name\":\"Command Code\",\"provider_name\":\"commandcode\",\"base_url\":\"https://api.commandcode.ai/provider/v1\",\"model_name\":\"claude-sonnet-4-5\",\"api_key\":\"sk-cc\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.active_profile_id").value(11))
                .andExpect(jsonPath("$.data.profiles[0].quota_supported").value(true));

        mockMvc.perform(post("/api/v1/ai-config/profiles/11/activate")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.active_profile_name").value("Command Code"));

        mockMvc.perform(post("/api/v1/ai-config/profiles/11/duplicate")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk());

        mockMvc.perform(get("/api/v1/ai-config/profiles/11/quota?refresh=true")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("ok"))
                .andExpect(jsonPath("$.data.kind").value("windows"));
    }
}

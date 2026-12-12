package com.workbench.controller;

import com.workbench.common.GlobalExceptionHandler;
import com.workbench.config.AuthProperties;
import com.workbench.config.JwtAuthenticationFilter;
import com.workbench.config.JwtProperties;
import com.workbench.config.JwtTokenProvider;
import com.workbench.config.MyBatisConfig;
import com.workbench.config.SecurityConfig;
import com.workbench.service.TranslationProxyService;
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
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.util.HashMap;
import java.util.Map;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.request;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(
        controllers = TranslationController.class,
        excludeFilters = @ComponentScan.Filter(type = FilterType.ASSIGNABLE_TYPE, classes = MyBatisConfig.class)
)
@Import({SecurityConfig.class, JwtAuthenticationFilter.class, GlobalExceptionHandler.class,
        TranslationControllerWebTest.TestSecurityBeans.class})
class TranslationControllerWebTest {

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
    private TranslationProxyService translationProxyService;

    @Test
    void translationEndpointsRequireJwtAuthentication() throws Exception {
        mockMvc.perform(get("/api/papers/paper-1/translation"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value(401));

        mockMvc.perform(post("/api/v1/papers/paper-1/translation/cancel")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value(401));
    }

    @Test
    void allFiveTranslationEndpointsRouteProperlyWithValidJwt() throws Exception {
        String token = jwtTokenProvider.generateToken(7L, "alice", "USER");

        Map<String, Object> snap = new HashMap<>();
        snap.put("paper_id", "paper-1");
        snap.put("status", "partial");
        when(translationProxyService.getTranslation(7L, "paper-1", "zh-CN")).thenReturn(snap);

        mockMvc.perform(get("/api/papers/paper-1/translation?lang=zh-CN")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.paper_id").value("paper-1"))
                .andExpect(jsonPath("$.data.status").value("partial"));

        mockMvc.perform(get("/api/v1/papers/paper-1/translation?lang=zh-CN")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.paper_id").value("paper-1"));

        SseEmitter pagesEmitter = new SseEmitter(5000L);
        pagesEmitter.send(SseEmitter.event().data("{\"type\":\"done\"}"));
        pagesEmitter.complete();
        when(translationProxyService.streamPagesTranslation(eq(7L), eq("paper-1"), any())).thenReturn(pagesEmitter);

        MvcResult pagesAsync = mockMvc.perform(post("/api/papers/paper-1/translation/pages")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"pages\":[1],\"lang\":\"zh-CN\"}"))
                .andExpect(request().asyncStarted())
                .andReturn();
        mockMvc.perform(asyncDispatch(pagesAsync)).andExpect(status().isOk());

        SseEmitter fullEmitter = new SseEmitter(5000L);
        fullEmitter.send(SseEmitter.event().data("{\"type\":\"done\"}"));
        fullEmitter.complete();
        when(translationProxyService.streamFullTranslation(eq(7L), eq("paper-1"), any())).thenReturn(fullEmitter);

        MvcResult fullAsync = mockMvc.perform(post("/api/papers/paper-1/translation/full")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"lang\":\"zh-CN\"}"))
                .andExpect(request().asyncStarted())
                .andReturn();
        mockMvc.perform(asyncDispatch(fullAsync)).andExpect(status().isOk());

        Map<String, Object> cancelResp = new HashMap<>();
        cancelResp.put("ok", true);
        cancelResp.put("cancelled", true);
        when(translationProxyService.cancelTranslation(eq(7L), eq("paper-1"), any())).thenReturn(cancelResp);

        mockMvc.perform(post("/api/papers/paper-1/translation/cancel")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"lang\":\"zh-CN\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.cancelled").value(true));

        Map<String, Object> retryResp = new HashMap<>();
        retryResp.put("ok", true);
        when(translationProxyService.retryBlock(eq(7L), eq("paper-1"), eq("blk_1"), any())).thenReturn(retryResp);

        mockMvc.perform(post("/api/papers/paper-1/translation/blocks/blk_1/retry")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"lang\":\"zh-CN\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.ok").value(true));
    }
}

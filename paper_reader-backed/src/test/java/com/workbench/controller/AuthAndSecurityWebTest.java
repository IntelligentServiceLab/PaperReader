package com.workbench.controller;

import com.workbench.common.BizException;
import com.workbench.common.GlobalExceptionHandler;
import com.workbench.config.AuthProperties;
import com.workbench.config.JwtAuthenticationFilter;
import com.workbench.config.JwtProperties;
import com.workbench.config.JwtTokenProvider;
import com.workbench.config.MyBatisConfig;
import com.workbench.config.SecurityConfig;
import com.workbench.dto.AuthLoginResp;
import com.workbench.dto.CaptchaResp;
import com.workbench.dto.ForgotPasswordSendCodeResp;
import com.workbench.dto.IssuedTokenPair;
import com.workbench.dto.UsageSummaryResp;
import com.workbench.dto.UserProfileResp;
import com.workbench.service.AuthService;
import com.workbench.service.CaptchaService;
import com.workbench.service.PasswordResetService;
import com.workbench.service.RefreshTokenService;
import com.workbench.service.UsageService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.ComponentScan;
import org.springframework.context.annotation.FilterType;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseCookie;
import org.springframework.test.web.servlet.MockMvc;

import javax.servlet.http.Cookie;

import static org.hamcrest.Matchers.containsString;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(
        controllers = {AuthController.class, UsageController.class},
        excludeFilters = @ComponentScan.Filter(type = FilterType.ASSIGNABLE_TYPE, classes = MyBatisConfig.class)
)
@Import({SecurityConfig.class, JwtAuthenticationFilter.class, GlobalExceptionHandler.class,
        AuthAndSecurityWebTest.TestSecurityBeans.class})
class AuthAndSecurityWebTest {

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
    private AuthService authService;

    @MockBean
    private CaptchaService captchaService;

    @MockBean
    private RefreshTokenService refreshTokenService;

    @MockBean
    private PasswordResetService passwordResetService;

    @MockBean
    private UsageService usageService;

    @Test
    void protectedEndpointsShouldReturn401WithoutJwt() throws Exception {
        mockMvc.perform(get("/api/v1/auth/me"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value(401));

        mockMvc.perform(post("/api/v1/auth/logout-all"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value(401));

        mockMvc.perform(post("/api/v1/auth/change-password")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"oldPassword\":\"OldPass@1\",\"newPassword\":\"NewPass@2\"}"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value(401));

        mockMvc.perform(post("/api/v1/auth/update-email")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"currentPassword\":\"OldPass@1\",\"newEmail\":\"new@lab.org\"}"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value(401));

        mockMvc.perform(get("/api/v1/usage/summary"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value(401));
    }

    @Test
    void invalidBearerTokenShouldReturn401() throws Exception {
        mockMvc.perform(get("/api/v1/auth/me")
                        .header("Authorization", "Bearer invalid.token.value"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value(401));
    }

    @Test
    void captchaAndLoginAndRefreshAndLogoutArePublic() throws Exception {
        when(captchaService.generateCaptcha()).thenReturn(
                CaptchaResp.builder()
                        .captchaId("cap_1")
                        .imageDataUrl("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=")
                        .expiresInSeconds(180)
                        .build()
        );
        mockMvc.perform(get("/api/v1/auth/captcha"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.captchaId").value("cap_1"))
                .andExpect(jsonPath("$.data.expiresInSeconds").value(180));

        UserProfileResp profile = UserProfileResp.builder()
                .id(10L)
                .username("researcher")
                .role("USER")
                .status(1)
                .build();
        AuthLoginResp resp = AuthLoginResp.builder()
                .token("jwt-abc")
                .tokenType("Bearer")
                .expiresInMs(1800_000L)
                .user(profile)
                .build();
        when(authService.login(any(), any(), any())).thenReturn(new IssuedTokenPair(resp, "raw-refresh-1"));
        when(refreshTokenService.buildRefreshCookie("raw-refresh-1")).thenReturn(
                ResponseCookie.from("workbench_refresh_token", "raw-refresh-1")
                        .httpOnly(true).sameSite("Lax").path("/api/v1/auth").maxAge(1209600).build()
        );

        mockMvc.perform(post("/api/v1/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"identifier\":\"researcher\",\"password\":\"StrongPass@1\",\"captchaId\":\"cap_1\",\"captchaCode\":\"Ab3d\"}"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.SET_COOKIE, containsString("workbench_refresh_token=raw-refresh-1")))
                .andExpect(header().string(HttpHeaders.SET_COOKIE, containsString("HttpOnly")))
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.token").value("jwt-abc"));

        when(authService.refresh(eq("raw-refresh-1"), any(), any()))
                .thenThrow(BizException.unauthorized("检测到异常令牌重放"));
        when(refreshTokenService.buildClearRefreshCookie()).thenReturn(
                ResponseCookie.from("workbench_refresh_token", "")
                        .httpOnly(true).sameSite("Lax").path("/api/v1/auth").maxAge(0).build()
        );

        mockMvc.perform(post("/api/v1/auth/refresh")
                        .cookie(new Cookie("workbench_refresh_token", "raw-refresh-1")))
                .andExpect(status().isUnauthorized())
                .andExpect(header().string(HttpHeaders.SET_COOKIE, containsString("Max-Age=0")));

        mockMvc.perform(post("/api/v1/auth/logout"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.SET_COOKIE, containsString("Max-Age=0")));

        when(passwordResetService.sendResetCode(any(), any(), any())).thenReturn(
                ForgotPasswordSendCodeResp.builder()
                        .message("如果该账号存在且已绑定邮箱，6 位验证码已发送至对应邮箱")
                        .cooldownSeconds(60)
                        .expiresInSeconds(600)
                        .build()
        );
        mockMvc.perform(post("/api/v1/auth/forgot-password/send-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"identifier\":\"researcher\",\"captchaId\":\"cap_1\",\"captchaCode\":\"Ab3d\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.cooldownSeconds").value(60));

        mockMvc.perform(post("/api/v1/auth/forgot-password/reset")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"identifier\":\"researcher\",\"code\":\"123456\",\"newPassword\":\"NewPass@2027\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0));
    }

    @Test
    void validJwtGrantsAccessToProtectedEndpoints() throws Exception {
        String token = jwtTokenProvider.generateToken(7L, "alice", "USER");

        when(authService.getUserProfile(7L)).thenReturn(
                UserProfileResp.builder().id(7L).username("alice").role("USER").status(1).build()
        );
        when(usageService.getUserUsageSummary(7L)).thenReturn(
                UsageSummaryResp.builder()
                        .totalCalls(5L)
                        .totalLlmCalls(12L)
                        .totalPromptTokens(10000L)
                        .totalCompletionTokens(2000L)
                        .totalTokens(12000L)
                        .totalCachedTokens(6000L)
                        .avgCacheHitRate(60.0)
                        .avgDurationMs(1540.5)
                        .build()
        );
        when(refreshTokenService.buildClearRefreshCookie()).thenReturn(
                ResponseCookie.from("workbench_refresh_token", "")
                        .httpOnly(true).sameSite("Lax").path("/api/v1/auth").maxAge(0).build()
        );

        mockMvc.perform(get("/api/v1/auth/me")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.id").value(7))
                .andExpect(jsonPath("$.data.username").value("alice"));

        mockMvc.perform(post("/api/v1/auth/logout-all")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.SET_COOKIE, containsString("Max-Age=0")));

        mockMvc.perform(get("/api/v1/usage/summary")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.total_calls").value(5))
                .andExpect(jsonPath("$.data.total_tokens").value(12000));

        when(authService.updateEmail(eq(7L), any(), any(), any())).thenReturn(
                UserProfileResp.builder().id(7L).username("alice").email("alice@lab.org").role("USER").status(1).build()
        );
        mockMvc.perform(post("/api/v1/auth/update-email")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"currentPassword\":\"StrongPass@1\",\"newEmail\":\"alice@lab.org\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.email").value("alice@lab.org"));
    }
}

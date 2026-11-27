package com.workbench.controller;

import com.workbench.common.ApiResult;
import com.workbench.common.BizException;
import com.workbench.config.AuthProperties;
import com.workbench.config.SecurityUtils;
import com.workbench.dto.AuthLoginResp;
import com.workbench.dto.CaptchaResp;
import com.workbench.dto.ChangePasswordRequest;
import com.workbench.dto.ForgotPasswordSendCodeRequest;
import com.workbench.dto.ForgotPasswordSendCodeResp;
import com.workbench.dto.IssuedTokenPair;
import com.workbench.dto.LoginRequest;
import com.workbench.dto.RegisterRequest;
import com.workbench.dto.ResetPasswordRequest;
import com.workbench.dto.UpdateEmailRequest;
import com.workbench.dto.UserProfileResp;
import com.workbench.service.AuthService;
import com.workbench.service.CaptchaService;
import com.workbench.service.PasswordResetService;
import com.workbench.service.RefreshTokenService;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpHeaders;
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import javax.servlet.http.Cookie;
import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;
import javax.validation.Valid;

/**
 * 企业级认证与用户资料接口（图形验证码、双令牌轮换、防爆破登录、改密、登出）。
 */
@RestController
@RequestMapping("/api/v1/auth")
@RequiredArgsConstructor
public class AuthController {

    private final AuthService authService;
    private final CaptchaService captchaService;
    private final RefreshTokenService refreshTokenService;
    private final PasswordResetService passwordResetService;
    private final AuthProperties authProperties;

    @GetMapping("/captcha")
    public ApiResult<CaptchaResp> captcha() {
        return ApiResult.ok(captchaService.generateCaptcha());
    }

    @PostMapping("/register")
    public ApiResult<AuthLoginResp> register(@Valid @RequestBody RegisterRequest request,
                                             HttpServletRequest httpRequest,
                                             HttpServletResponse httpResponse) {
        IssuedTokenPair pair = authService.register(
                request, extractClientIp(httpRequest), extractUserAgent(httpRequest));
        setRefreshCookie(httpResponse, pair.getRefreshToken());
        return ApiResult.ok(pair.getAuthResp());
    }

    @PostMapping("/login")
    public ApiResult<AuthLoginResp> login(@Valid @RequestBody LoginRequest request,
                                          HttpServletRequest httpRequest,
                                          HttpServletResponse httpResponse) {
        IssuedTokenPair pair = authService.login(
                request, extractClientIp(httpRequest), extractUserAgent(httpRequest));
        setRefreshCookie(httpResponse, pair.getRefreshToken());
        return ApiResult.ok(pair.getAuthResp());
    }

    @PostMapping("/refresh")
    public ApiResult<AuthLoginResp> refresh(HttpServletRequest httpRequest,
                                            HttpServletResponse httpResponse) {
        String rawRefreshToken = extractRefreshTokenCookie(httpRequest);
        try {
            IssuedTokenPair pair = authService.refresh(
                    rawRefreshToken, extractClientIp(httpRequest), extractUserAgent(httpRequest));
            setRefreshCookie(httpResponse, pair.getRefreshToken());
            return ApiResult.ok(pair.getAuthResp());
        } catch (BizException ex) {
            clearRefreshCookie(httpResponse);
            throw ex;
        }
    }

    @PostMapping("/logout")
    public ApiResult<Void> logout(HttpServletRequest httpRequest, HttpServletResponse httpResponse) {
        String rawRefreshToken = extractRefreshTokenCookie(httpRequest);
        authService.logout(rawRefreshToken, extractClientIp(httpRequest), extractUserAgent(httpRequest));
        clearRefreshCookie(httpResponse);
        return ApiResult.ok();
    }

    @PostMapping("/logout-all")
    public ApiResult<Void> logoutAll(HttpServletRequest httpRequest, HttpServletResponse httpResponse) {
        authService.logoutAll(
                SecurityUtils.currentUserId(), extractClientIp(httpRequest), extractUserAgent(httpRequest));
        clearRefreshCookie(httpResponse);
        return ApiResult.ok();
    }

    @PostMapping("/change-password")
    public ApiResult<AuthLoginResp> changePassword(@Valid @RequestBody ChangePasswordRequest request,
                                                   HttpServletRequest httpRequest,
                                                   HttpServletResponse httpResponse) {
        IssuedTokenPair pair = authService.changePassword(
                SecurityUtils.currentUserId(),
                request,
                extractClientIp(httpRequest),
                extractUserAgent(httpRequest));
        setRefreshCookie(httpResponse, pair.getRefreshToken());
        return ApiResult.ok(pair.getAuthResp());
    }

    @PostMapping("/forgot-password/send-code")
    public ApiResult<ForgotPasswordSendCodeResp> sendForgotPasswordCode(
            @Valid @RequestBody ForgotPasswordSendCodeRequest request,
            HttpServletRequest httpRequest) {
        return ApiResult.ok(passwordResetService.sendResetCode(
                request, extractClientIp(httpRequest), extractUserAgent(httpRequest)));
    }

    @PostMapping("/forgot-password/reset")
    public ApiResult<Void> resetPassword(@Valid @RequestBody ResetPasswordRequest request,
                                         HttpServletRequest httpRequest) {
        passwordResetService.resetPassword(
                request, extractClientIp(httpRequest), extractUserAgent(httpRequest));
        return ApiResult.ok();
    }

    @PostMapping("/update-email")
    public ApiResult<UserProfileResp> updateEmail(@Valid @RequestBody UpdateEmailRequest request,
                                                  HttpServletRequest httpRequest) {
        return ApiResult.ok(authService.updateEmail(
                SecurityUtils.currentUserId(),
                request,
                extractClientIp(httpRequest),
                extractUserAgent(httpRequest)));
    }

    @GetMapping("/me")
    public ApiResult<UserProfileResp> me() {
        return ApiResult.ok(authService.getUserProfile(SecurityUtils.currentUserId()));
    }

    private void setRefreshCookie(HttpServletResponse response, String rawRefreshToken) {
        response.addHeader(
                HttpHeaders.SET_COOKIE,
                refreshTokenService.buildRefreshCookie(rawRefreshToken).toString()
        );
    }

    private void clearRefreshCookie(HttpServletResponse response) {
        response.addHeader(
                HttpHeaders.SET_COOKIE,
                refreshTokenService.buildClearRefreshCookie().toString()
        );
    }

    private String extractRefreshTokenCookie(HttpServletRequest request) {
        Cookie[] cookies = request.getCookies();
        if (cookies == null) {
            return null;
        }
        String cookieName = authProperties.getRefreshCookieName();
        for (Cookie cookie : cookies) {
            if (cookieName.equals(cookie.getName())) {
                return cookie.getValue();
            }
        }
        return null;
    }

    private String extractClientIp(HttpServletRequest request) {
        String forwarded = request.getHeader("X-Forwarded-For");
        if (StringUtils.hasText(forwarded)) {
            int commaIdx = forwarded.indexOf(',');
            return (commaIdx > 0 ? forwarded.substring(0, commaIdx) : forwarded).trim();
        }
        return request.getRemoteAddr();
    }

    private String extractUserAgent(HttpServletRequest request) {
        return request.getHeader(HttpHeaders.USER_AGENT);
    }
}

package com.workbench.dto;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

/**
 * 图形验证码响应（SVG Base64 Data URL）。
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class CaptchaResp {

    private String captchaId;
    private String imageDataUrl;
    private int expiresInSeconds;
}

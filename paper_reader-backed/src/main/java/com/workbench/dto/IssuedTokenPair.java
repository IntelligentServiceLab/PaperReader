package com.workbench.dto;

import lombok.AllArgsConstructor;
import lombok.Data;

/**
 * 双令牌签发内部结果：包含响应体及写入 HttpOnly Cookie 的明文 Refresh Token。
 */
@Data
@AllArgsConstructor
public class IssuedTokenPair {

    private AuthLoginResp authResp;
    private String refreshToken;
}

package com.workbench.common;

import lombok.AllArgsConstructor;
import lombok.Data;
import lombok.NoArgsConstructor;

/**
 * 统一 REST API 响应封装。
 *
 * @param <T> 响应数据载体类型
 */
@Data
@NoArgsConstructor
@AllArgsConstructor
public class ApiResult<T> {

    private int code;
    private String message;
    private T data;
    private long timestamp;

    public static <T> ApiResult<T> ok(T data) {
        return new ApiResult<>(0, "ok", data, System.currentTimeMillis());
    }

    public static ApiResult<Void> ok() {
        return new ApiResult<>(0, "ok", null, System.currentTimeMillis());
    }

    public static <T> ApiResult<T> error(int code, String message) {
        return new ApiResult<>(code, message, null, System.currentTimeMillis());
    }
}

package com.workbench.common;

import lombok.Getter;
import org.springframework.http.HttpStatus;

/**
 * 业务异常基类，携带 HTTP 状态码与业务错误码。
 */
@Getter
public class BizException extends RuntimeException {

    private final int code;
    private final HttpStatus httpStatus;

    public BizException(HttpStatus httpStatus, String message) {
        super(message);
        this.code = httpStatus.value();
        this.httpStatus = httpStatus;
    }

    public BizException(int code, HttpStatus httpStatus, String message) {
        super(message);
        this.code = code;
        this.httpStatus = httpStatus;
    }

    public static BizException badRequest(String message) {
        return new BizException(HttpStatus.BAD_REQUEST, message);
    }

    public static BizException unauthorized(String message) {
        return new BizException(HttpStatus.UNAUTHORIZED, message);
    }

    public static BizException forbidden(String message) {
        return new BizException(HttpStatus.FORBIDDEN, message);
    }

    public static BizException notFound(String message) {
        return new BizException(HttpStatus.NOT_FOUND, message);
    }

    public static BizException conflict(String message) {
        return new BizException(HttpStatus.CONFLICT, message);
    }

    public static BizException badGateway(String message) {
        return new BizException(HttpStatus.BAD_GATEWAY, message);
    }
}

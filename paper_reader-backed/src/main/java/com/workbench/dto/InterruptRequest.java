package com.workbench.dto;

import lombok.Data;

/**
 * 运行中断请求体（与 Python InterruptRequest 对齐）。
 */
@Data
public class InterruptRequest {

    private String error;
}

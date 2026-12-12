package com.workbench.dto;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

/**
 * 论文异步解析进度响应。
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class PaperStatusResp {

    private String paperId;
    private String parseStatus;
    private String stage;
    private int progress;
    private String errorMessage;
}

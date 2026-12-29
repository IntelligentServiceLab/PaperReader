package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

import java.util.List;

/**
 * 更新会话 PDF 图钉位置请求 DTO（支持落钉/移动图钉，或显式传 {@code clear_pin=true} 取下图钉）。
 */
@Data
public class UpdateThreadPinRequest {

    @JsonProperty("pdf_page")
    @JsonAlias("pdfPage")
    private Integer pdfPage;

    private List<Double> bbox;

    /** 为 true 时显式取下会话图钉，将 user_annotation_acl.pdf_page 与 bbox_json 置空。 */
    @JsonProperty("clear_pin")
    @JsonAlias("clearPin")
    private Boolean clearPin;
}

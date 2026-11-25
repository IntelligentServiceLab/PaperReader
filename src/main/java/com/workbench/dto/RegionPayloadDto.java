package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

import javax.validation.constraints.Min;
import javax.validation.constraints.NotNull;
import javax.validation.constraints.Size;
import java.util.List;

/**
 * 0-1000 归一化选区坐标（与 Python RegionPayload 对齐）。
 */
@Data
public class RegionPayloadDto {

    @NotNull(message = "pdf_page 不能为空")
    @Min(value = 1, message = "pdf_page 必须大于等于 1")
    @JsonProperty("pdf_page")
    @JsonAlias("pdfPage")
    private Integer pdfPage;

    @NotNull(message = "bbox 不能为空")
    @Size(min = 4, max = 4, message = "bbox 必须包含 4 个坐标数值")
    private List<Double> bbox;
}

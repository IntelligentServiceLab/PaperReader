package com.workbench.dto;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.List;

/**
 * OpenAI 兼容服务商可用模型列表响应。
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class AiModelsResp {

    private List<String> models;
    private int count;
}

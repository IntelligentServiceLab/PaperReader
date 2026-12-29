package com.workbench.service.quota;

import com.workbench.dto.ProviderQuotaResp;
import com.workbench.entity.UserLlmProfile;

/**
 * 上游服务商余额 / 滚动窗口额度查询策略接口（Strategy 模式）。
 *
 * <p>每个实现类仅负责识别并请求自己支持的官方白名单接口，绝不对未知或不支持的域名发起外网探测。
 */
public interface ProviderQuotaAdapter {

    /**
     * 判断当前供应商档案是否支持通过本适配器查询余额/额度。
     */
    boolean supports(UserLlmProfile profile);

    /**
     * 使用用户解密后的 API Key 查询余额/额度并返回脱敏后的统一响应结构。
     */
    ProviderQuotaResp query(UserLlmProfile profile, String apiKey);
}

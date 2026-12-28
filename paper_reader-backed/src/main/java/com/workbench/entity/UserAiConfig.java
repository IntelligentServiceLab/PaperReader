package com.workbench.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/**
 * 用户个人 AI 模型与 MinerU 密钥配置表 user_ai_config 实体。
 */
@Data
@TableName("user_ai_config")
public class UserAiConfig {

    @TableId(type = IdType.AUTO)
    private Long id;

    private Long userId;

    private String providerName;

    private String baseUrl;

    private String modelName;

    private String apiKeyEncrypted;

    private String apiKeyMasked;

    private String mineruTokenEncrypted;

    private String mineruTokenMasked;

    /** 在读书架自动预热图表增强开关（默认 true 开启；false 时仅打开阅读按需增强）。 */
    private Boolean autoEnrichOnShelf;

    /** 生效的模型上下文窗口上限（tokens）。 */
    private Integer contextWindowTokens;

    /** 上下文窗口上限来源：user / api / registry / default。 */
    private String contextWindowSource;

    private LocalDateTime lastVerifiedAt;

    private LocalDateTime createdAt;

    private LocalDateTime updatedAt;
}

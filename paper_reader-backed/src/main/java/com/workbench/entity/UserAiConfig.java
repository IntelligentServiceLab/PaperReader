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

    private LocalDateTime lastVerifiedAt;

    private LocalDateTime createdAt;

    private LocalDateTime updatedAt;
}

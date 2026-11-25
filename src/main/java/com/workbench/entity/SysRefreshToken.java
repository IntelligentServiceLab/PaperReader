package com.workbench.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/**
 * Refresh Token 轮换与重放检测表 sys_refresh_token 实体。
 */
@Data
@TableName("sys_refresh_token")
public class SysRefreshToken {

    @TableId(type = IdType.AUTO)
    private Long id;

    private Long userId;

    private String tokenHash;

    private String familyId;

    private LocalDateTime expiresAt;

    private LocalDateTime revokedAt;

    private String replacedByHash;

    private String clientIp;

    private String userAgent;

    private LocalDateTime createdAt;
}

package com.workbench.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/**
 * 邮箱找回密码一次性验证码表 sys_password_reset_code 实体。
 */
@Data
@TableName("sys_password_reset_code")
public class SysPasswordResetCode {

    @TableId(type = IdType.AUTO)
    private Long id;

    private Long userId;

    private String email;

    private String codeHash;

    private Integer attemptCount;

    private Integer maxAttempts;

    private LocalDateTime expiresAt;

    private LocalDateTime usedAt;

    private LocalDateTime invalidatedAt;

    private String clientIp;

    private LocalDateTime createdAt;
}

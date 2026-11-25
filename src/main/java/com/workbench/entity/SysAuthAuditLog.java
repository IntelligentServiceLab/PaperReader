package com.workbench.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/**
 * 认证安全审计日志表 sys_auth_audit_log 实体。
 */
@Data
@TableName("sys_auth_audit_log")
public class SysAuthAuditLog {

    @TableId(type = IdType.AUTO)
    private Long id;

    private Long userId;

    private String identifier;

    private String eventType;

    private Integer success;

    private String detail;

    private String clientIp;

    private String userAgent;

    private LocalDateTime createdAt;
}

package com.workbench.service;

import com.workbench.entity.SysAuthAuditLog;
import com.workbench.mapper.SysAuthAuditLogMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

import java.time.LocalDateTime;

/**
 * 认证安全审计日志服务。
 */
@Service
@RequiredArgsConstructor
public class AuthAuditService {

    private final SysAuthAuditLogMapper sysAuthAuditLogMapper;

    public void record(Long userId,
                       String identifier,
                       String eventType,
                       boolean success,
                       String detail,
                       String clientIp,
                       String userAgent) {
        SysAuthAuditLog log = new SysAuthAuditLog();
        log.setUserId(userId);
        log.setIdentifier(truncate(identifier, 128, ""));
        log.setEventType(truncate(eventType, 32, ""));
        log.setSuccess(success ? 1 : 0);
        log.setDetail(truncate(detail, 255, ""));
        log.setClientIp(truncate(clientIp, 64, null));
        log.setUserAgent(truncate(userAgent, 255, null));
        log.setCreatedAt(LocalDateTime.now());
        sysAuthAuditLogMapper.insert(log);
    }

    private String truncate(String val, int maxLen, String fallback) {
        if (val == null) {
            return fallback;
        }
        String trimmed = val.trim();
        if (trimmed.length() <= maxLen) {
            return trimmed;
        }
        return trimmed.substring(0, maxLen);
    }
}

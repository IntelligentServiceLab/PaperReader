package com.workbench.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.workbench.entity.SysAuthAuditLog;
import org.apache.ibatis.annotations.Mapper;

/**
 * sys_auth_audit_log 表 Mapper。
 */
@Mapper
public interface SysAuthAuditLogMapper extends BaseMapper<SysAuthAuditLog> {
}

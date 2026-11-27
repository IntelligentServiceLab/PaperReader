package com.workbench.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.workbench.entity.SysPasswordResetCode;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Update;

import java.time.LocalDateTime;

/**
 * sys_password_reset_code 表 Mapper。
 */
@Mapper
public interface SysPasswordResetCodeMapper extends BaseMapper<SysPasswordResetCode> {

    @Update("UPDATE sys_password_reset_code SET invalidated_at = #{invalidatedAt} " +
            "WHERE user_id = #{userId} AND used_at IS NULL AND invalidated_at IS NULL")
    int invalidateActiveByUserId(@Param("userId") Long userId, @Param("invalidatedAt") LocalDateTime invalidatedAt);
}

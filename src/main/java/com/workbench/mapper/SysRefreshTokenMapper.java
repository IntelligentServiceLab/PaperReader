package com.workbench.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.workbench.entity.SysRefreshToken;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Update;

import java.time.LocalDateTime;

/**
 * sys_refresh_token 表 Mapper。
 */
@Mapper
public interface SysRefreshTokenMapper extends BaseMapper<SysRefreshToken> {

    @Update("UPDATE sys_refresh_token SET revoked_at = #{revokedAt} " +
            "WHERE family_id = #{familyId} AND revoked_at IS NULL")
    int revokeByFamilyId(@Param("familyId") String familyId, @Param("revokedAt") LocalDateTime revokedAt);

    @Update("UPDATE sys_refresh_token SET revoked_at = #{revokedAt} " +
            "WHERE user_id = #{userId} AND revoked_at IS NULL")
    int revokeAllByUserId(@Param("userId") Long userId, @Param("revokedAt") LocalDateTime revokedAt);
}

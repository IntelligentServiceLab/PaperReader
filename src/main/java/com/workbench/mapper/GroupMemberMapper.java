package com.workbench.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.workbench.entity.GroupMember;
import org.apache.ibatis.annotations.Mapper;

/**
 * group_member 表 Mapper。
 */
@Mapper
public interface GroupMemberMapper extends BaseMapper<GroupMember> {
}

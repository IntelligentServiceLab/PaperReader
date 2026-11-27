package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

import javax.validation.constraints.NotBlank;
import javax.validation.constraints.Size;

/**
 * 通过邀请码加入科研小组请求。
 */
@Data
public class JoinGroupRequest {

    @JsonProperty("group_code")
    @JsonAlias("groupCode")
    @NotBlank(message = "小组邀请码不能为空")
    @Size(max = 32, message = "小组邀请码长度不合法")
    private String groupCode;
}

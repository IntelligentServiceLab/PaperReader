package com.workbench.config;

import org.mybatis.spring.annotation.MapperScan;
import org.springframework.context.annotation.Configuration;

/**
 * MyBatis-Plus Mapper 扫描配置（与主启动类解耦，便于 @WebMvcTest 切片测试）。
 */
@Configuration
@MapperScan("com.workbench.mapper")
public class MyBatisConfig {
}

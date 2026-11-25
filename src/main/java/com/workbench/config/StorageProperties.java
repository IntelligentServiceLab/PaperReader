package com.workbench.config;

import lombok.Data;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;

/**
 * 本地文件存储配置属性。
 */
@Data
@Component
@ConfigurationProperties(prefix = "storage")
public class StorageProperties {

    private String pdfDir = "./data/pdfs";

    private long maxPdfBytes = 50L * 1024 * 1024;
}

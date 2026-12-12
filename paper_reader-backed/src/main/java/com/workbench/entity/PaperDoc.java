package com.workbench.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/**
 * 论文主表 paper_doc 实体。
 */
@Data
@TableName("paper_doc")
public class PaperDoc {

    @TableId(type = IdType.AUTO)
    private Long id;

    private String paperId;

    private String title;

    private String fileName;

    private String fileSha256;

    private Long fileSizeBytes;

    private String storagePath;

    private String mineruDir;

    private Integer totalPages;

    private String parseStatus;

    private String errorMessage;

    private String ingestJobId;

    private Boolean usedPlatformMineru;

    private Long createdBy;

    private LocalDateTime createdAt;

    private LocalDateTime updatedAt;
}

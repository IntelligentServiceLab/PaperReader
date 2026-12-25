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

    /** 视觉增强状态：PENDING / RUNNING / PARTIAL / DONE。 */
    private String enrichStatus;

    /** 最近一次视觉增强诊断提示（人类可读，不作为状态机依据）。 */
    private String enrichWarning;

    /** 当前运行中的后台视觉增强任务 ID。 */
    private String enrichJobId;

    private Boolean usedPlatformMineru;

    private Long createdBy;

    private LocalDateTime createdAt;

    private LocalDateTime updatedAt;
}

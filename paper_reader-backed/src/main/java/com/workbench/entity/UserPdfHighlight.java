package com.workbench.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/**
 * 用户私有 PDF 多色文字高亮与自由文字框批注表 user_pdf_highlight 实体。
 */
@Data
@TableName("user_pdf_highlight")
public class UserPdfHighlight {

    @TableId(type = IdType.AUTO)
    private Long id;

    private Long userId;

    private String paperId;

    private Integer pdfPage;

    private String kind;

    private String rectsJson;

    private String color;

    private Integer fontSize;

    private String styleJson;

    private String selectedText;

    private String comment;

    private LocalDateTime createdAt;

    private LocalDateTime updatedAt;
}

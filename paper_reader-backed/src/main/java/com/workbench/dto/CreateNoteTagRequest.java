package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

import javax.validation.Valid;
import javax.validation.constraints.NotBlank;
import javax.validation.constraints.Size;
import java.util.List;

/**
 * 新建精读笔记请求 DTO（支持绑定 PDF 区域或无区域全篇主题笔记）。
 */
@Data
public class CreateNoteTagRequest {

    @NotBlank(message = "精读笔记标题不能为空")
    @Size(max = 255, message = "标题长度不能超过 255 个字符")
    private String title;

    @JsonProperty("content_md")
    @JsonAlias({"contentMd", "note"})
    @Size(max = 50000, message = "精读笔记正文不能超过 50,000 个字符")
    private String contentMd = "";

    @JsonProperty("pdf_page")
    @JsonAlias("pdfPage")
    private Integer pdfPage;

    private List<Double> bbox;

    @JsonProperty("selected_text")
    @JsonAlias("selectedText")
    @Size(max = 10000, message = "关联原文摘录不能超过 10,000 个字符")
    private String selectedText;

    @Valid
    @JsonProperty("source_ref")
    @JsonAlias("sourceRef")
    private NoteTagSourceRefDto sourceRef;

    @Valid
    @JsonProperty("source_refs")
    @JsonAlias("sourceRefs")
    private List<NoteTagSourceRefDto> sourceRefs;
}

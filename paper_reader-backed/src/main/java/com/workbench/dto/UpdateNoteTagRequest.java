package com.workbench.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

import javax.validation.Valid;
import javax.validation.constraints.Size;
import java.util.List;

/**
 * 更新精读笔记请求 DTO（支持编辑标题/正文、后补/重选区域、显式清空区域及合并来源弱引用）。
 */
@Data
public class UpdateNoteTagRequest {

    @Size(max = 255, message = "标题长度不能超过 255 个字符")
    private String title;

    @JsonProperty("content_md")
    @JsonAlias({"contentMd", "note"})
    @Size(max = 50000, message = "精读笔记正文不能超过 50,000 个字符")
    private String contentMd;

    @JsonProperty("pdf_page")
    @JsonAlias("pdfPage")
    private Integer pdfPage;

    private List<Double> bbox;

    @JsonProperty("selected_text")
    @JsonAlias("selectedText")
    @Size(max = 10000, message = "关联原文摘录不能超过 10,000 个字符")
    private String selectedText;

    /** 为 true 时显式解除 PDF 区域绑定，转为全篇主题精读笔记。 */
    @JsonProperty("clear_region")
    @JsonAlias("clearRegion")
    private Boolean clearRegion;

    @Valid
    @JsonProperty("source_ref")
    @JsonAlias("sourceRef")
    private NoteTagSourceRefDto sourceRef;

    @Valid
    @JsonProperty("source_refs")
    @JsonAlias("sourceRefs")
    private List<NoteTagSourceRefDto> sourceRefs;
}

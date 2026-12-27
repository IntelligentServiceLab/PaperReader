package com.workbench.service;

import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.workbench.common.BizException;
import com.workbench.common.GlobalExceptionHandler;
import com.workbench.config.AuthUserPrincipal;
import com.workbench.controller.HighlightController;
import com.workbench.dto.CreateHighlightRequest;
import com.workbench.dto.HighlightResp;
import com.workbench.dto.UpdateHighlightRequest;
import com.workbench.entity.UserPaperRel;
import com.workbench.entity.UserPdfHighlight;
import com.workbench.mapper.UserPdfHighlightMapper;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.MediaType;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.time.LocalDateTime;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@ExtendWith(MockitoExtension.class)
class HighlightServiceTest {

    @Mock
    private UserPdfHighlightMapper userPdfHighlightMapper;
    @Mock
    private PaperService paperService;

    private ObjectMapper objectMapper;
    private HighlightService highlightService;
    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        TableInfoHelper.initTableInfo(
                new MapperBuilderAssistant(new MybatisConfiguration(), ""), UserPdfHighlight.class);
        objectMapper = new ObjectMapper();
        objectMapper.registerModule(new JavaTimeModule());
        highlightService = new HighlightService(userPdfHighlightMapper, paperService, objectMapper);
        mockMvc = MockMvcBuilders.standaloneSetup(new HighlightController(highlightService))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @AfterEach
    void tearDown() {
        SecurityContextHolder.clearContext();
    }

    @Test
    void createAndListHighlightsValidateRectsAndColors() {
        when(paperService.assertUserHasPaper(1L, "paper_1")).thenReturn(new UserPaperRel());
        doAnswer(invocation -> {
            UserPdfHighlight entity = invocation.getArgument(0);
            entity.setId(77L);
            return 1;
        }).when(userPdfHighlightMapper).insert(any(UserPdfHighlight.class));

        CreateHighlightRequest req = new CreateHighlightRequest();
        req.setPdfPage(2);
        req.setRects(Arrays.asList(
                Arrays.asList(100.0, 200.0, 880.0, 230.0),
                Arrays.asList(100.0, 235.0, 540.0, 265.0)
        ));
        req.setColor(null); // 默认 yellow
        req.setSelectedText("Multi-head attention allows the model to jointly attend.");
        req.setComment("核心机制");

        HighlightResp created = highlightService.createHighlight(1L, "paper_1", req);
        assertEquals(77L, created.getId());
        assertEquals("yellow", created.getColor());
        assertEquals(2, created.getRects().size());
        assertEquals("核心机制", created.getComment());

        ArgumentCaptor<UserPdfHighlight> captor = ArgumentCaptor.forClass(UserPdfHighlight.class);
        verify(userPdfHighlightMapper).insert(captor.capture());
        assertEquals(1L, captor.getValue().getUserId());
        assertEquals("[[100.0,200.0,880.0,230.0],[100.0,235.0,540.0,265.0]]", captor.getValue().getRectsJson());

        // 列表查询反序列化 rects_json
        when(userPdfHighlightMapper.selectList(any())).thenReturn(Collections.singletonList(captor.getValue()));
        List<HighlightResp> list = highlightService.listHighlights(1L, "paper_1");
        assertEquals(1, list.size());
        assertEquals(2, list.get(0).getRects().size());
        assertEquals("yellow", list.get(0).getColor());

        // 非法颜色与越界坐标校验
        CreateHighlightRequest badColor = new CreateHighlightRequest();
        badColor.setPdfPage(1);
        badColor.setRects(Collections.singletonList(Arrays.asList(10.0, 10.0, 50.0, 50.0)));
        badColor.setColor("orange");
        badColor.setSelectedText("text");
        assertEquals(400, assertThrows(BizException.class,
                () -> highlightService.createHighlight(1L, "paper_1", badColor)).getCode());

        CreateHighlightRequest badRect = new CreateHighlightRequest();
        badRect.setPdfPage(1);
        badRect.setRects(Collections.singletonList(Arrays.asList(500.0, 10.0, 400.0, 50.0)));
        badRect.setColor("green");
        badRect.setSelectedText("text");
        assertEquals(400, assertThrows(BizException.class,
                () -> highlightService.createHighlight(1L, "paper_1", badRect)).getCode());
    }

    @Test
    void updateAndDeleteHighlightEnforceOwnershipAndSupportClearingComment() {
        UserPdfHighlight owned = new UserPdfHighlight();
        owned.setId(15L);
        owned.setUserId(1L);
        owned.setPaperId("paper_1");
        owned.setPdfPage(3);
        owned.setRectsJson("[[50.0,100.0,300.0,130.0]]");
        owned.setColor("yellow");
        owned.setSelectedText("Test passage");
        owned.setComment("旧备注");
        owned.setCreatedAt(LocalDateTime.now());

        when(userPdfHighlightMapper.selectById(15L)).thenReturn(owned);

        // 越权修改/删除返回 403
        UpdateHighlightRequest crossReq = new UpdateHighlightRequest();
        crossReq.setColor("purple");
        assertEquals(403, assertThrows(BizException.class,
                () -> highlightService.updateHighlight(2L, 15L, crossReq)).getCode());
        assertEquals(403, assertThrows(BizException.class,
                () -> highlightService.deleteHighlight(2L, 15L)).getCode());
        verify(userPdfHighlightMapper, never()).deleteById(15L);

        // 本人修改颜色，保留原备注
        UpdateHighlightRequest colorOnly = new UpdateHighlightRequest();
        colorOnly.setColor("blue");
        HighlightResp afterColor = highlightService.updateHighlight(1L, 15L, colorOnly);
        assertEquals("blue", afterColor.getColor());
        assertEquals("旧备注", afterColor.getComment());

        // 本人清空备注
        UpdateHighlightRequest clearComment = new UpdateHighlightRequest();
        clearComment.setComment("");
        HighlightResp afterClear = highlightService.updateHighlight(1L, 15L, clearComment);
        assertEquals("blue", afterClear.getColor());
        assertEquals("", afterClear.getComment());

        verify(userPdfHighlightMapper, org.mockito.Mockito.times(2)).update(eq(null), any());

        // 本人删除成功
        Map<String, Object> deleted = highlightService.deleteHighlight(1L, 15L);
        assertEquals(15L, deleted.get("id"));
        assertEquals(true, deleted.get("deleted"));
        verify(userPdfHighlightMapper).deleteById(15L);
    }

    @Test
    void highlightControllerRoutesAndSnakeCaseJsonWork() throws Exception {
        AuthUserPrincipal principal = new AuthUserPrincipal(1L, "alice", "USER");
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, Collections.emptyList())
        );

        when(paperService.assertUserHasPaper(1L, "paper_1")).thenReturn(new UserPaperRel());
        doAnswer(invocation -> {
            UserPdfHighlight entity = invocation.getArgument(0);
            entity.setId(88L);
            return 1;
        }).when(userPdfHighlightMapper).insert(any(UserPdfHighlight.class));

        mockMvc.perform(post("/api/v1/papers/paper_1/highlights")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"pdf_page\":4,\"rects\":[[10,20,300,45]],\"color\":\"pink\",\"selected_text\":\"Key theorem\",\"comment\":\"笔记\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.id").value(88))
                .andExpect(jsonPath("$.data.paper_id").value("paper_1"))
                .andExpect(jsonPath("$.data.pdf_page").value(4))
                .andExpect(jsonPath("$.data.kind").value("highlight"))
                .andExpect(jsonPath("$.data.font_size").value(14))
                .andExpect(jsonPath("$.data.color").value("pink"))
                .andExpect(jsonPath("$.data.selected_text").value("Key theorem"));

        UserPdfHighlight otherUserHighlight = new UserPdfHighlight();
        otherUserHighlight.setId(99L);
        otherUserHighlight.setUserId(999L);
        when(userPdfHighlightMapper.selectById(99L)).thenReturn(otherUserHighlight);

        mockMvc.perform(patch("/api/v1/highlights/99")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"color\":\"green\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value(403));

        when(userPdfHighlightMapper.selectList(any())).thenReturn(Collections.emptyList());
        mockMvc.perform(get("/api/v1/papers/paper_1/highlights"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data").isArray());
    }

    @Test
    void textboxCreateUpdateAndValidationWork() throws Exception {
        when(paperService.assertUserHasPaper(1L, "paper_1")).thenReturn(new UserPaperRel());
        doAnswer(invocation -> {
            UserPdfHighlight entity = invocation.getArgument(0);
            entity.setId(120L);
            return 1;
        }).when(userPdfHighlightMapper).insert(any(UserPdfHighlight.class));

        CreateHighlightRequest req = new CreateHighlightRequest();
        req.setPdfPage(5);
        req.setKind("textbox");
        req.setRects(Collections.singletonList(Arrays.asList(120.0, 240.0, 420.0, 310.0)));
        req.setColor("ink");
        req.setFontSize(18);
        req.setSelectedText("这里推导使用了 Cauchy-Schwarz 不等式");
        Map<String, Object> initialStyle = new java.util.HashMap<>();
        initialStyle.put("bg", "white");
        initialStyle.put("border", true);
        req.setStyle(initialStyle);

        HighlightResp created = highlightService.createHighlight(1L, "paper_1", req);
        assertEquals(120L, created.getId());
        assertEquals("textbox", created.getKind());
        assertEquals("ink", created.getColor());
        assertEquals(18, created.getFontSize());
        assertEquals("white", created.getStyle().get("bg"));
        assertEquals(true, created.getStyle().get("border"));
        assertEquals("这里推导使用了 Cauchy-Schwarz 不等式", created.getSelectedText());

        ArgumentCaptor<UserPdfHighlight> insertCaptor = ArgumentCaptor.forClass(UserPdfHighlight.class);
        verify(userPdfHighlightMapper).insert(insertCaptor.capture());
        UserPdfHighlight stored = insertCaptor.getValue();
        when(userPdfHighlightMapper.selectById(120L)).thenReturn(stored);

        // 局部更新 selected_text / rects / font_size / ink 颜色（未传 style 时保留原 style）
        UpdateHighlightRequest patchReq = new UpdateHighlightRequest();
        patchReq.setSelectedText("  更新后的文字框批注内容  ");
        patchReq.setRects(Collections.singletonList(Arrays.asList(150.0, 260.0, 480.0, 350.0)));
        patchReq.setFontSize(22);
        patchReq.setColor("blue");

        HighlightResp updated = highlightService.updateHighlight(1L, 120L, patchReq);
        assertEquals("textbox", updated.getKind());
        assertEquals("更新后的文字框批注内容", updated.getSelectedText());
        assertEquals(Arrays.asList(150.0, 260.0, 480.0, 350.0), updated.getRects().get(0));
        assertEquals(22, updated.getFontSize());
        assertEquals("blue", updated.getColor());
        assertEquals("white", updated.getStyle().get("bg"));
        assertEquals(true, updated.getStyle().get("border"));

        // 更新 style 为 tinted 无边框
        UpdateHighlightRequest styleReq = new UpdateHighlightRequest();
        Map<String, Object> nextStyle = new java.util.HashMap<>();
        nextStyle.put("bg", "tinted");
        nextStyle.put("border", false);
        styleReq.setStyle(nextStyle);
        HighlightResp styleUpdated = highlightService.updateHighlight(1L, 120L, styleReq);
        assertEquals("tinted", styleUpdated.getStyle().get("bg"));
        assertEquals(false, styleUpdated.getStyle().get("border"));

        // 非法 style.bg / 非法键 / 非布尔 border 返回 400
        UpdateHighlightRequest badBgReq = new UpdateHighlightRequest();
        Map<String, Object> badBg = new java.util.HashMap<>();
        badBg.put("bg", "neon");
        badBgReq.setStyle(badBg);
        assertEquals(400, assertThrows(BizException.class,
                () -> highlightService.updateHighlight(1L, 120L, badBgReq)).getCode());

        UpdateHighlightRequest badKeyReq = new UpdateHighlightRequest();
        Map<String, Object> badKey = new java.util.HashMap<>();
        badKey.put("script", "alert(1)");
        badKeyReq.setStyle(badKey);
        assertEquals(400, assertThrows(BizException.class,
                () -> highlightService.updateHighlight(1L, 120L, badKeyReq)).getCode());

        UpdateHighlightRequest badBorderReq = new UpdateHighlightRequest();
        Map<String, Object> badBorder = new java.util.HashMap<>();
        badBorder.put("border", "yes");
        badBorderReq.setStyle(badBorder);
        assertEquals(400, assertThrows(BizException.class,
                () -> highlightService.updateHighlight(1L, 120L, badBorderReq)).getCode());

        // 切换回 ink 颜色，仅传 color 不覆盖其他字段
        UpdateHighlightRequest inkReq = new UpdateHighlightRequest();
        inkReq.setColor("ink");
        HighlightResp inkUpdated = highlightService.updateHighlight(1L, 120L, inkReq);
        assertEquals("ink", inkUpdated.getColor());
        assertEquals(22, inkUpdated.getFontSize());
        assertEquals("tinted", inkUpdated.getStyle().get("bg"));
        assertEquals("更新后的文字框批注内容", inkUpdated.getSelectedText());

        // 非法 kind 返回 400
        CreateHighlightRequest badKind = new CreateHighlightRequest();
        badKind.setPdfPage(1);
        badKind.setKind("sticky_note");
        badKind.setRects(Collections.singletonList(Arrays.asList(10.0, 10.0, 100.0, 50.0)));
        badKind.setSelectedText("abc");
        assertEquals(400, assertThrows(BizException.class,
                () -> highlightService.createHighlight(1L, "paper_1", badKind)).getCode());

        // 边界合法 font_size (8 和 72) 通过
        UpdateHighlightRequest minBoundaryFont = new UpdateHighlightRequest();
        minBoundaryFont.setFontSize(8);
        assertEquals(8, highlightService.updateHighlight(1L, 120L, minBoundaryFont).getFontSize());

        UpdateHighlightRequest maxBoundaryFont = new UpdateHighlightRequest();
        maxBoundaryFont.setFontSize(72);
        assertEquals(72, highlightService.updateHighlight(1L, 120L, maxBoundaryFont).getFontSize());

        // 越界 font_size (创建与更新: < 8 或 > 72) 返回 400
        CreateHighlightRequest tooSmallFont = new CreateHighlightRequest();
        tooSmallFont.setPdfPage(1);
        tooSmallFont.setKind("textbox");
        tooSmallFont.setFontSize(7);
        tooSmallFont.setRects(Collections.singletonList(Arrays.asList(10.0, 10.0, 100.0, 50.0)));
        tooSmallFont.setSelectedText("abc");
        assertEquals(400, assertThrows(BizException.class,
                () -> highlightService.createHighlight(1L, "paper_1", tooSmallFont)).getCode());

        UpdateHighlightRequest tooLargeFont = new UpdateHighlightRequest();
        tooLargeFont.setFontSize(73);
        assertEquals(400, assertThrows(BizException.class,
                () -> highlightService.updateHighlight(1L, 120L, tooLargeFont)).getCode());

        // 局部更新空 selected_text 返回 400
        UpdateHighlightRequest blankText = new UpdateHighlightRequest();
        blankText.setSelectedText("   ");
        assertEquals(400, assertThrows(BizException.class,
                () -> highlightService.updateHighlight(1L, 120L, blankText)).getCode());
    }
}

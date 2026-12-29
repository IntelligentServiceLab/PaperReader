package com.workbench.controller;

import com.workbench.common.GlobalExceptionHandler;
import com.workbench.config.AuthProperties;
import com.workbench.config.JwtAuthenticationFilter;
import com.workbench.config.JwtProperties;
import com.workbench.config.JwtTokenProvider;
import com.workbench.config.MyBatisConfig;
import com.workbench.config.SecurityConfig;
import com.workbench.dto.NoteTagResp;
import com.workbench.service.NoteTagService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.ComponentScan;
import org.springframework.context.annotation.FilterType;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(
        controllers = NoteTagController.class,
        excludeFilters = @ComponentScan.Filter(type = FilterType.ASSIGNABLE_TYPE, classes = MyBatisConfig.class)
)
@Import({SecurityConfig.class, JwtAuthenticationFilter.class, GlobalExceptionHandler.class,
        NoteTagControllerWebTest.TestSecurityBeans.class})
class NoteTagControllerWebTest {

    @TestConfiguration
    static class TestSecurityBeans {
        @Bean
        public JwtProperties jwtProperties() {
            JwtProperties props = new JwtProperties();
            props.setSecret("unit-test-jwt-secret-key-at-least-32-bytes-long");
            props.setExpirationMs(1800_000L);
            return props;
        }

        @Bean
        public AuthProperties authProperties() {
            return new AuthProperties();
        }

        @Bean
        public JwtTokenProvider jwtTokenProvider(JwtProperties props) {
            return new JwtTokenProvider(props);
        }
    }

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JwtTokenProvider jwtTokenProvider;

    @MockBean
    private NoteTagService noteTagService;

    @Test
    void noteTagEndpointsRequireJwtAuthentication() throws Exception {
        mockMvc.perform(get("/api/v1/papers/paper-1/note-tags"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value(401));

        mockMvc.perform(post("/api/v1/papers/paper-1/note-tags/organize-preview")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"incoming_content\":\"hi\"}"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value(401));
    }

    @Test
    void allSixNoteTagEndpointsRouteProperlyWithValidJwt() throws Exception {
        String token = jwtTokenProvider.generateToken(7L, "alice", "USER");

        NoteTagResp sample = NoteTagResp.builder()
                .id(11L)
                .paperId("paper-1")
                .title("精读要点")
                .contentMd("## 核心\n- A")
                .pdfPage(2)
                .build();

        when(noteTagService.listNoteTags(7L, "paper-1")).thenReturn(Collections.singletonList(sample));
        mockMvc.perform(get("/api/v1/papers/paper-1/note-tags")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].id").value(11))
                .andExpect(jsonPath("$.data[0].pdf_page").value(2));

        when(noteTagService.createNoteTag(eq(7L), eq("paper-1"), any())).thenReturn(sample);
        mockMvc.perform(post("/api/v1/papers/paper-1/note-tags")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"title\":\"精读要点\",\"content_md\":\"## 核心\",\"pdf_page\":2,\"bbox\":[10,20,300,400]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.title").value("精读要点"));

        when(noteTagService.updateNoteTag(eq(7L), eq(11L), any())).thenReturn(sample);
        mockMvc.perform(patch("/api/v1/note-tags/11")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"clear_region\":true}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.id").value(11));

        when(noteTagService.appendNoteTag(eq(7L), eq(11L), any())).thenReturn(sample);
        mockMvc.perform(post("/api/v1/note-tags/11/append")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"incoming_content\":\"追加一段\",\"source_ref\":{\"thread_id\":\"thr_1\"}}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.id").value(11));

        Map<String, Object> delResp = new HashMap<>();
        delResp.put("id", 11L);
        delResp.put("deleted", true);
        when(noteTagService.deleteNoteTag(7L, 11L)).thenReturn(delResp);
        mockMvc.perform(delete("/api/v1/note-tags/11")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.deleted").value(true));

        Map<String, Object> previewResp = new HashMap<>();
        previewResp.put("organized_md", "- 整理结果");
        when(noteTagService.organizeNotePreview(eq(7L), eq("paper-1"), any())).thenReturn(previewResp);
        mockMvc.perform(post("/api/v1/papers/paper-1/note-tags/organize-preview")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"note_tag_id\":11,\"incoming_content\":\"新内容\",\"mode\":\"merge_dedup\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.organized_md").value("- 整理结果"));
    }
}

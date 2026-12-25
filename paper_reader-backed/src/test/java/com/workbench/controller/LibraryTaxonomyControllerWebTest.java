package com.workbench.controller;

import com.workbench.common.GlobalExceptionHandler;
import com.workbench.config.AuthProperties;
import com.workbench.config.JwtAuthenticationFilter;
import com.workbench.config.JwtProperties;
import com.workbench.config.JwtTokenProvider;
import com.workbench.config.MyBatisConfig;
import com.workbench.config.SecurityConfig;
import com.workbench.dto.BatchOrganizePapersResp;
import com.workbench.dto.CollectionResp;
import com.workbench.dto.TagResp;
import com.workbench.service.LibraryTaxonomyService;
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

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(
        controllers = LibraryTaxonomyController.class,
        excludeFilters = @ComponentScan.Filter(type = FilterType.ASSIGNABLE_TYPE, classes = MyBatisConfig.class)
)
@Import({SecurityConfig.class, JwtAuthenticationFilter.class, GlobalExceptionHandler.class,
        LibraryTaxonomyControllerWebTest.TestSecurityBeans.class})
class LibraryTaxonomyControllerWebTest {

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
    private LibraryTaxonomyService libraryTaxonomyService;

    @Test
    void taxonomyEndpointsRequireJwtAndReturnSnakeCaseFields() throws Exception {
        mockMvc.perform(get("/api/v1/collections"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value(401));

        String token = jwtTokenProvider.generateToken(7L, "alice", "USER");

        when(libraryTaxonomyService.listCollections(7L)).thenReturn(Collections.singletonList(
                CollectionResp.builder().id(1L).parentId(null).name("多模态 RAG").sortOrder(0).paperCount(4L).build()
        ));
        mockMvc.perform(get("/api/v1/collections")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].name").value("多模态 RAG"))
                .andExpect(jsonPath("$.data[0].paper_count").value(4));

        when(libraryTaxonomyService.createTag(eq(7L), any())).thenReturn(
                TagResp.builder().id(3L).name("Baseline").color("blue").paperCount(0L).build()
        );
        mockMvc.perform(post("/api/v1/tags")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"Baseline\",\"color\":\"blue\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.color").value("blue"))
                .andExpect(jsonPath("$.data.paper_count").value(0));

        when(libraryTaxonomyService.setPaperCollections(eq(7L), eq("paper_1"), any()))
                .thenReturn(Collections.singletonMap("collection_ids", Collections.singletonList(1L)));
        mockMvc.perform(put("/api/v1/papers/paper_1/collections")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"collection_ids\":[1]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.collection_ids[0]").value(1));

        // 批量整理空数组触发 javax.validation 400
        mockMvc.perform(post("/api/v1/papers/batch-organize")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"paper_ids\":[]}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value(400));

        when(libraryTaxonomyService.batchOrganize(eq(7L), any())).thenReturn(
                BatchOrganizePapersResp.builder()
                        .updatedCount(2)
                        .readingCount(9)
                        .demotedPaperIds(Collections.singletonList("paper_old"))
                        .build()
        );
        mockMvc.perform(post("/api/v1/papers/batch-organize")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"paper_ids\":[\"p1\",\"p2\"],\"reading_status\":\"READING\",\"add_tag_ids\":[3]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.updated_count").value(2))
                .andExpect(jsonPath("$.data.reading_count").value(9))
                .andExpect(jsonPath("$.data.demoted_paper_ids[0]").value("paper_old"));
    }
}

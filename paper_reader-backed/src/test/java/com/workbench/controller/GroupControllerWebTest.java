package com.workbench.controller;

import com.workbench.common.GlobalExceptionHandler;
import com.workbench.config.AuthProperties;
import com.workbench.config.JwtAuthenticationFilter;
import com.workbench.config.JwtProperties;
import com.workbench.config.JwtTokenProvider;
import com.workbench.config.MyBatisConfig;
import com.workbench.config.SecurityConfig;
import com.workbench.dto.GroupCompletedReaderResp;
import com.workbench.dto.GroupPaperResp;
import com.workbench.dto.GroupSimpleUserResp;
import com.workbench.dto.GroupSummaryResp;
import com.workbench.service.GroupService;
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

import java.time.LocalDateTime;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(
        controllers = GroupController.class,
        excludeFilters = @ComponentScan.Filter(type = FilterType.ASSIGNABLE_TYPE, classes = MyBatisConfig.class)
)
@Import({SecurityConfig.class, JwtAuthenticationFilter.class, GlobalExceptionHandler.class,
        GroupControllerWebTest.TestSecurityBeans.class})
class GroupControllerWebTest {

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
    private GroupService groupService;

    @Test
    void groupEndpointsRequireJwtAndExposeExpectedSnakeCaseFields() throws Exception {
        mockMvc.perform(get("/api/v1/groups"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value(401));

        String token = jwtTokenProvider.generateToken(2L, "bob", "USER");

        GroupSummaryResp summary = GroupSummaryResp.builder()
                .id(11L)
                .groupCode("GRP-8X2K9A7B")
                .name("多模态论文组")
                .description("每周精读")
                .myRole("LEADER")
                .leaderUsername("bob")
                .memberCount(3)
                .paperCount(2)
                .createdAt(LocalDateTime.of(2026, 11, 25, 16, 0))
                .build();
        when(groupService.createGroup(eq(2L), any())).thenReturn(summary);
        when(groupService.listMyGroups(2L)).thenReturn(Collections.singletonList(summary));

        mockMvc.perform(post("/api/v1/groups")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"多模态论文组\",\"description\":\"每周精读\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.group_code").value("GRP-8X2K9A7B"))
                .andExpect(jsonPath("$.data.my_role").value("LEADER"))
                .andExpect(jsonPath("$.data.member_count").value(3));

        Map<String, Object> resetResp = new HashMap<>();
        resetResp.put("group_id", 11L);
        resetResp.put("group_code", "GRP-NEW8CODE");
        when(groupService.resetGroupCode(2L, 11L)).thenReturn(resetResp);

        mockMvc.perform(post("/api/v1/groups/11/reset-code")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.group_id").value(11))
                .andExpect(jsonPath("$.data.group_code").value("GRP-NEW8CODE"));

        GroupPaperResp paperResp = GroupPaperResp.builder()
                .paperId("paper_abc123")
                .title("Attention Is All You Need")
                .originalTitle("Attention Is All You Need")
                .fileName("attention.pdf")
                .fileSizeBytes(2048L)
                .totalPages(15)
                .parseStatus("READY")
                .sharedByUserId(1L)
                .sharedByUsername("alice")
                .isRecommended(true)
                .recommendScope("SPECIFIC")
                .recommendedMembers(Collections.singletonList(
                        GroupSimpleUserResp.builder().userId(2L).username("bob").build()))
                .recommendedToMe(true)
                .guideNote("重点精读第 3 节")
                .completedReaders(Collections.singletonList(
                        GroupCompletedReaderResp.builder().userId(1L).username("alice").build()))
                .myCompleted(false)
                .inMyShelf(true)
                .build();
        when(groupService.listGroupPapers(2L, 11L)).thenReturn(Collections.singletonList(paperResp));

        mockMvc.perform(get("/api/v1/groups/11/papers")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].paper_id").value("paper_abc123"))
                .andExpect(jsonPath("$.data[0].recommend_scope").value("SPECIFIC"))
                .andExpect(jsonPath("$.data[0].recommended_to_me").value(true))
                .andExpect(jsonPath("$.data[0].recommended_members[0].username").value("bob"))
                .andExpect(jsonPath("$.data[0].completed_readers[0].username").value("alice"))
                .andExpect(jsonPath("$.data[0].my_completed").value(false))
                .andExpect(jsonPath("$.data[0].in_my_shelf").value(true));

        Map<String, Object> openResp = new HashMap<>();
        openResp.put("paper_id", "paper_abc123");
        when(groupService.openGroupPaper(2L, 11L, "paper_abc123")).thenReturn(openResp);

        mockMvc.perform(post("/api/v1/groups/11/papers/paper_abc123/open")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.paper_id").value("paper_abc123"));

        Map<String, Object> saveResp = new HashMap<>();
        saveResp.put("paper_id", "paper_abc123");
        saveResp.put("in_my_shelf", true);
        saveResp.put("already_in_shelf", false);
        when(groupService.saveGroupPaperToShelf(2L, 11L, "paper_abc123")).thenReturn(saveResp);

        mockMvc.perform(post("/api/v1/groups/11/papers/paper_abc123/save")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.paper_id").value("paper_abc123"))
                .andExpect(jsonPath("$.data.in_my_shelf").value(true))
                .andExpect(jsonPath("$.data.already_in_shelf").value(false));

        when(groupService.sharePapersToGroupBatch(eq(2L), eq(11L), any()))
                .thenReturn(Collections.singletonList(paperResp));

        mockMvc.perform(post("/api/v1/groups/11/papers/batch")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"paper_ids\":[\"paper_abc123\"],\"is_recommended\":true}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].paper_id").value("paper_abc123"))
                .andExpect(jsonPath("$.data[0].is_recommended").value(true));

        // 空数组触发 @NotEmpty 参数校验 -> 400
        mockMvc.perform(post("/api/v1/groups/11/papers/batch")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"paper_ids\":[]}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value(400));
    }
}

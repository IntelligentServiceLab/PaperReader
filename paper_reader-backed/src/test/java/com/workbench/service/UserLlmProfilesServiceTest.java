package com.workbench.service;

import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.workbench.common.BizException;
import com.workbench.config.AiProperties;
import com.workbench.dto.AiConfigResp;
import com.workbench.dto.DecryptedLlmConfig;
import com.workbench.dto.UpsertLlmProfileRequest;
import com.workbench.entity.UserAiConfig;
import com.workbench.entity.UserLlmProfile;
import com.workbench.mapper.PaperDocMapper;
import com.workbench.mapper.UserAiConfigMapper;
import com.workbench.mapper.UserLlmProfileMapper;
import com.workbench.service.quota.ProviderQuotaService;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.web.reactive.function.client.ClientResponse;
import org.springframework.web.reactive.function.client.WebClient;
import reactor.core.publisher.Mono;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class UserLlmProfilesServiceTest {

    @Mock
    private UserAiConfigMapper userAiConfigMapper;
    @Mock
    private UserLlmProfileMapper userLlmProfileMapper;
    @Mock
    private PaperDocMapper paperDocMapper;

    private UserAiConfigService service;
    private AiKeyCryptoService cryptoService;
    private Map<Long, UserLlmProfile> store;
    private UserAiConfig userConfigRow;
    private AtomicLong seq;

    @BeforeEach
    void setUp() {
        MybatisConfiguration cfg = new MybatisConfiguration();
        TableInfoHelper.initTableInfo(new MapperBuilderAssistant(cfg, ""), UserAiConfig.class);
        TableInfoHelper.initTableInfo(new MapperBuilderAssistant(cfg, ""), UserLlmProfile.class);

        AiProperties aiProperties = new AiProperties();
        aiProperties.setKeyEncryptionSecret("unit-test-profile-secret-key-32-bytes");
        aiProperties.setPlatformMineruFreeLimit(3);
        cryptoService = new AiKeyCryptoService(aiProperties);
        ObjectMapper objectMapper = new ObjectMapper();

        WebClient probeClient = WebClient.builder()
                .exchangeFunction(req -> Mono.just(ClientResponse.create(HttpStatus.OK)
                        .header(HttpHeaders.CONTENT_TYPE, MediaType.APPLICATION_JSON_VALUE)
                        .body("{\"data\":[]}")
                        .build()))
                .build();

        ProviderQuotaService quotaService = new ProviderQuotaService(probeClient, objectMapper);
        service = new UserAiConfigService(userAiConfigMapper, paperDocMapper, cryptoService, aiProperties, objectMapper, probeClient);
        service.setUserLlmProfileMapper(userLlmProfileMapper);
        service.setProviderQuotaService(quotaService);

        store = new LinkedHashMap<>();
        seq = new AtomicLong(100L);
        userConfigRow = new UserAiConfig();
        userConfigRow.setId(1L);
        userConfigRow.setUserId(7L);
        userConfigRow.setAutoEnrichOnShelf(true);

        lenient().when(paperDocMapper.selectCount(any())).thenReturn(0L);
        lenient().when(userAiConfigMapper.selectOne(any())).thenAnswer(inv -> userConfigRow);
        lenient().when(userAiConfigMapper.update(any(), any())).thenAnswer(inv -> {
            // 简化提取 lambdaUpdate 中的 activeLlmProfileId
            com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper<?> wrapper = inv.getArgument(1);
            String sqlSet = wrapper.getSqlSet();
            if (sqlSet != null && sqlSet.contains("active_llm_profile_id")) {
                Object val = findParamForColumn(wrapper, "active_llm_profile_id");
                userConfigRow.setActiveLlmProfileId(val instanceof Long ? (Long) val : null);
            }
            return 1;
        });

        lenient().when(userLlmProfileMapper.insert(any(UserLlmProfile.class))).thenAnswer(inv -> {
            UserLlmProfile p = inv.getArgument(0);
            p.setId(seq.incrementAndGet());
            store.put(p.getId(), p);
            return 1;
        });
        lenient().when(userLlmProfileMapper.selectList(any())).thenAnswer(inv -> {
            List<UserLlmProfile> list = new ArrayList<>(store.values());
            list.sort(Comparator.comparing((UserLlmProfile p) -> p.getSortOrder() == null ? 0 : p.getSortOrder())
                    .thenComparing(UserLlmProfile::getId));
            return list;
        });
    }

    private Object findParamForColumn(com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper<?> wrapper,
                                      String columnName) {
        String sqlSet = wrapper.getSqlSet();
        if (sqlSet == null) return null;
        for (String part : sqlSet.split(",")) {
            String trimmed = part.trim();
            if (trimmed.startsWith(columnName + "=")) {
                String rhs = trimmed.substring(columnName.length() + 1).trim();
                if ("null".equalsIgnoreCase(rhs)) return null;
                int start = rhs.indexOf("paramNameValuePairs.");
                if (start >= 0) {
                    int end = rhs.indexOf("}", start);
                    String key = rhs.substring(start + "paramNameValuePairs.".length(), end);
                    return wrapper.getParamNameValuePairs().get(key);
                }
            }
        }
        return null;
    }

    @Test
    void createActivateDuplicateAndDeleteFallbackWorkEndToEnd() {
        // 1. 添加第一家：阿里云百炼（首条自动激活）
        UpsertLlmProfileRequest p1Req = new UpsertLlmProfileRequest();
        p1Req.setDisplayName("百炼主力");
        p1Req.setProviderName("aliyun-bailian");
        p1Req.setBaseUrl("https://dashscope.aliyuncs.com/compatible-mode/v1");
        p1Req.setModelName("qwen3-vl-plus");
        p1Req.setApiKey("sk-bailian-1111");

        AiConfigResp after1 = service.createProfile(7L, p1Req);
        assertEquals(1, after1.getProfiles().size());
        Long p1Id = after1.getProfiles().get(0).getId();
        assertEquals(p1Id, after1.getActiveProfileId());
        assertEquals("百炼主力", after1.getActiveProfileName());
        assertFalse(after1.getProfiles().get(0).isQuotaSupported());

        // 2. 添加第二家：Command Code（带自定义请求头，立即切换生效）
        UpsertLlmProfileRequest p2Req = new UpsertLlmProfileRequest();
        p2Req.setDisplayName("Command Code");
        p2Req.setProviderName("commandcode");
        p2Req.setBaseUrl("https://api.commandcode.ai/provider/v1");
        p2Req.setModelName("claude-sonnet-4-5");
        p2Req.setApiKey("sk-cc-2222");
        p2Req.setCustomHeaders(Collections.singletonMap("CommandCode-Session-Id", "{{session_id}}"));
        p2Req.setActivateImmediately(true);

        AiConfigResp after2 = service.createProfile(7L, p2Req);
        assertEquals(2, after2.getProfiles().size());
        Long p2Id = after2.getProfiles().get(1).getId();
        assertEquals(p2Id, after2.getActiveProfileId());
        assertTrue(after2.getProfiles().get(1).isQuotaSupported());
        assertEquals("{{session_id}}", after2.getCustomHeaders().get("CommandCode-Session-Id"));

        // 下游业务统一读取当前生效档案（Command Code）
        DecryptedLlmConfig activeDecrypted = service.requireDecryptedLlmConfig(7L);
        assertEquals("commandcode", activeDecrypted.getProviderName());
        assertEquals("sk-cc-2222", activeDecrypted.getApiKey());
        assertEquals("{{session_id}}", activeDecrypted.getCustomHeaders().get("CommandCode-Session-Id"));

        // 3. 切回百炼
        when(userLlmProfileMapper.selectOne(any())).thenAnswer(inv -> store.get(p1Id));
        AiConfigResp switched = service.activateProfile(7L, p1Id, null);
        assertEquals(p1Id, switched.getActiveProfileId());
        assertEquals("qwen3-vl-plus", switched.getModelName());
        assertTrue(switched.getCustomHeaders().isEmpty());

        // 4. 复制百炼档案（不自动切换激活）
        AiConfigResp duped = service.duplicateProfile(7L, p1Id);
        assertEquals(3, duped.getProfiles().size());
        assertEquals("百炼主力 副本", duped.getProfiles().get(2).getDisplayName());
        assertEquals(p1Id, duped.getActiveProfileId());

        // 5. 删除当前激活的百炼档案 -> 自动回退至剩余第一条（Command Code）
        when(userLlmProfileMapper.delete(any())).thenAnswer(inv -> {
            store.remove(p1Id);
            return 1;
        });
        AiConfigResp afterDelete = service.deleteProfile(7L, p1Id);
        assertEquals(2, afterDelete.getProfiles().size());
        assertEquals(p2Id, afterDelete.getActiveProfileId());
    }

    @Test
    void enforcesOwnershipIsolationOnProfileActions() {
        when(userLlmProfileMapper.selectOne(any())).thenReturn(null);
        BizException ex = assertThrows(BizException.class, () -> service.activateProfile(99L, 123L, null));
        assertEquals(404, ex.getCode());
        assertEquals(404, assertThrows(BizException.class, () -> service.deleteProfile(99L, 123L)).getCode());
        assertEquals(404, assertThrows(BizException.class, () -> service.duplicateProfile(99L, 123L)).getCode());
        assertEquals(404, assertThrows(BizException.class, () -> service.queryProfileQuota(99L, 123L, false)).getCode());
    }
}

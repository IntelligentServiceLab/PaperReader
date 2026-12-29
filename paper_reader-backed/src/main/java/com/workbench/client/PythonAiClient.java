package com.workbench.client;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.workbench.common.BizException;
import com.workbench.common.CustomLlmHeadersHelper;
import com.workbench.common.UpstreamErrorFormatter;
import com.workbench.dto.AskRequest;
import com.workbench.dto.DecryptedLlmConfig;
import com.workbench.dto.InterruptRequest;
import com.workbench.dto.OrganizeNotePreviewRequest;
import com.workbench.dto.PythonIngestResponse;
import com.workbench.dto.PythonJobStatusResponse;
import com.workbench.dto.QuickTranslateRequest;
import com.workbench.dto.TranslateLangRequest;
import com.workbench.dto.TranslatePagesRequest;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.core.io.buffer.DataBuffer;
import org.springframework.core.io.buffer.DataBufferUtils;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.codec.ServerSentEvent;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;
import org.springframework.web.reactive.function.client.ClientResponse;
import org.springframework.web.reactive.function.client.WebClient;
import org.springframework.web.reactive.function.client.WebClientRequestException;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;

import javax.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.io.OutputStream;
import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * 下游 Python FastAPI (:8000) 统一调用客户端。
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class PythonAiClient {

    private static final ParameterizedTypeReference<List<Map<String, Object>>> LIST_MAP_TYPE =
            new ParameterizedTypeReference<List<Map<String, Object>>>() {
            };
    private static final ParameterizedTypeReference<Map<String, Object>> MAP_TYPE =
            new ParameterizedTypeReference<Map<String, Object>>() {
            };
    private static final ParameterizedTypeReference<ServerSentEvent<String>> SSE_TYPE =
            new ParameterizedTypeReference<ServerSentEvent<String>>() {
            };

    public static final String HEADER_USER_LLM_API_KEY = "X-User-LLM-Api-Key";
    public static final String HEADER_USER_LLM_BASE_URL = "X-User-LLM-Base-Url";
    public static final String HEADER_USER_LLM_MODEL = "X-User-LLM-Model";
    public static final String HEADER_USER_LLM_CONTEXT_WINDOW = "X-User-LLM-Context-Window";
    public static final String HEADER_USER_LLM_CONTEXT_SOURCE = "X-User-LLM-Context-Source";
    public static final String HEADER_USER_LLM_CUSTOM_HEADERS = "X-User-LLM-Custom-Headers";
    public static final String HEADER_USER_MINERU_TOKEN = "X-User-Mineru-Token";

    private final WebClient pythonWebClient;
    private final ObjectMapper objectMapper;

    public PythonIngestResponse ingestPaper(String paperId, String pdfPath) {
        return ingestPaper(paperId, pdfPath, null);
    }

    public PythonIngestResponse ingestPaper(String paperId, String pdfPath, DecryptedLlmConfig llmConfig) {
        return ingestPaper(paperId, pdfPath, null, false, llmConfig);
    }

    public PythonIngestResponse ingestPaper(String paperId,
                                            String pdfPath,
                                            String mineruDir,
                                            boolean runEnrich,
                                            DecryptedLlmConfig llmConfig) {
        Map<String, Object> body = new HashMap<>();
        body.put("paper_id", paperId);
        if (StringUtils.hasText(pdfPath)) {
            body.put("pdf_path", pdfPath);
        }
        if (StringUtils.hasText(mineruDir)) {
            body.put("mineru_dir", mineruDir.trim());
        }
        body.put("run_enrich", runEnrich);
        body.put("use_vector", true);
        boolean includeMineruToken = !StringUtils.hasText(mineruDir);
        return executeMono(
                pythonWebClient.post()
                        .uri("/api/papers/ingest")
                        .contentType(MediaType.APPLICATION_JSON)
                        .accept(MediaType.APPLICATION_JSON)
                        .headers(headers -> applyByokHeaders(headers, llmConfig, includeMineruToken))
                        .bodyValue(body)
                        .exchangeToMono(resp -> handleJsonResponse(resp, PythonIngestResponse.class))
        );
    }

    public PythonIngestResponse retryEnrichPaper(String paperId, DecryptedLlmConfig llmConfig) {
        return executeMono(
                pythonWebClient.post()
                        .uri("/api/papers/{paperId}/enrich", paperId)
                        .accept(MediaType.APPLICATION_JSON)
                        .headers(headers -> applyByokHeaders(headers, llmConfig, false))
                        .exchangeToMono(resp -> handleJsonResponse(resp, PythonIngestResponse.class))
        );
    }

    public PythonJobStatusResponse getJobStatus(String jobId) {
        return executeMono(
                pythonWebClient.get()
                        .uri("/api/jobs/{jobId}", jobId)
                        .accept(MediaType.APPLICATION_JSON)
                        .exchangeToMono(resp -> handleJsonResponse(resp, PythonJobStatusResponse.class))
        );
    }

    public List<Map<String, Object>> getPaperToc(String paperId) {
        return executeMono(
                pythonWebClient.get()
                        .uri("/api/papers/{paperId}/toc", paperId)
                        .accept(MediaType.APPLICATION_JSON)
                        .exchangeToMono(resp -> handleJsonResponse(resp, LIST_MAP_TYPE))
        );
    }

    public void streamPaperPdf(String paperId, HttpServletResponse servletResponse) {
        streamBinary(
                pythonWebClient.get()
                        .uri("/api/papers/{paperId}/pdf", paperId),
                servletResponse,
                MediaType.APPLICATION_PDF_VALUE
        );
    }

    public void streamPaperCrop(String paperId, String path, HttpServletResponse servletResponse) {
        streamBinary(
                pythonWebClient.get()
                        .uri(uriBuilder -> uriBuilder
                                .path("/api/papers/{paperId}/crop")
                                .queryParam("path", path)
                                .build(paperId)),
                servletResponse,
                MediaType.APPLICATION_OCTET_STREAM_VALUE
        );
    }

    public Map<String, Object> getPaperAnnotations(String paperId) {
        return executeMono(
                pythonWebClient.get()
                        .uri("/api/papers/{paperId}/annotations", paperId)
                        .accept(MediaType.APPLICATION_JSON)
                        .exchangeToMono(resp -> handleJsonResponse(resp, MAP_TYPE))
        );
    }

    public Map<String, Object> openAnnotation(String annotationId) {
        return executeMono(
                pythonWebClient.get()
                        .uri("/api/annotations/{annotationId}", annotationId)
                        .accept(MediaType.APPLICATION_JSON)
                        .exchangeToMono(resp -> handleJsonResponse(resp, MAP_TYPE))
        );
    }

    public Map<String, Object> deleteAnnotation(String annotationId) {
        return executeMono(
                pythonWebClient.delete()
                        .uri("/api/annotations/{annotationId}", annotationId)
                        .accept(MediaType.APPLICATION_JSON)
                        .exchangeToMono(resp -> handleJsonResponse(resp, MAP_TYPE))
        );
    }

    public Map<String, Object> getPaperThreads(String paperId) {
        return executeMono(
                pythonWebClient.get()
                        .uri("/api/papers/{paperId}/threads", paperId)
                        .accept(MediaType.APPLICATION_JSON)
                        .exchangeToMono(resp -> handleJsonResponse(resp, MAP_TYPE))
        );
    }

    public Map<String, Object> openThread(String threadId) {
        return executeMono(
                pythonWebClient.get()
                        .uri("/api/threads/{threadId}", threadId)
                        .accept(MediaType.APPLICATION_JSON)
                        .exchangeToMono(resp -> handleJsonResponse(resp, MAP_TYPE))
        );
    }

    public Map<String, Object> renameThread(String threadId, String title) {
        Map<String, Object> body = new HashMap<>();
        body.put("title", title);
        return executeMono(
                pythonWebClient.patch()
                        .uri("/api/threads/{threadId}", threadId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .accept(MediaType.APPLICATION_JSON)
                        .bodyValue(body)
                        .exchangeToMono(resp -> handleJsonResponse(resp, MAP_TYPE))
        );
    }

    public Map<String, Object> deleteThread(String threadId) {
        return executeMono(
                pythonWebClient.delete()
                        .uri("/api/threads/{threadId}", threadId)
                        .accept(MediaType.APPLICATION_JSON)
                        .exchangeToMono(resp -> handleJsonResponse(resp, MAP_TYPE))
        );
    }

    public Map<String, Object> quickTranslate(QuickTranslateRequest request, DecryptedLlmConfig llmConfig) {
        return executeMono(
                pythonWebClient.post()
                        .uri("/api/translate/quick")
                        .contentType(MediaType.APPLICATION_JSON)
                        .accept(MediaType.APPLICATION_JSON)
                        .headers(headers -> applyByokHeaders(headers, llmConfig, false))
                        .bodyValue(request)
                        .exchangeToMono(resp -> handleJsonResponse(resp, MAP_TYPE))
        );
    }

    /**
     * 调用 Python 无锁无状态 /api/notes/organize 端点做精读笔记 AI 梳理预览（60s 超时保护）。
     */
    public Map<String, Object> organizeNote(OrganizeNotePreviewRequest request, DecryptedLlmConfig llmConfig) {
        return executeMono(
                pythonWebClient.post()
                        .uri("/api/notes/organize")
                        .contentType(MediaType.APPLICATION_JSON)
                        .accept(MediaType.APPLICATION_JSON)
                        .headers(headers -> applyByokHeaders(headers, llmConfig, false))
                        .bodyValue(request)
                        .exchangeToMono(resp -> handleJsonResponse(resp, MAP_TYPE))
                        .timeout(Duration.ofSeconds(60),
                                Mono.error(BizException.badGateway("AI 梳理笔记超时，请稍后重试或改用直接保存")))
        );
    }

    public Map<String, Object> compactThread(String threadId) {
        return compactThread(threadId, null);
    }

    public Map<String, Object> compactThread(String threadId, DecryptedLlmConfig llmConfig) {
        return executeMono(
                pythonWebClient.post()
                        .uri("/api/threads/{threadId}/compact", threadId)
                        .accept(MediaType.APPLICATION_JSON)
                        .headers(headers -> applyByokHeaders(headers, llmConfig, false))
                        .exchangeToMono(resp -> handleJsonResponse(resp, MAP_TYPE))
        );
    }

    public Flux<ServerSentEvent<String>> streamAsk(String paperId, AskRequest request) {
        return streamAsk(paperId, request, null);
    }

    public Flux<ServerSentEvent<String>> streamAsk(String paperId,
                                                   AskRequest request,
                                                   DecryptedLlmConfig llmConfig) {
        return streamSsePost("/api/papers/{paperId}/ask/stream", request, llmConfig, paperId);
    }

    public Map<String, Object> getPaperTranslation(String paperId, String lang) {
        return executeMono(
                pythonWebClient.get()
                        .uri(uriBuilder -> uriBuilder
                                .path("/api/papers/{paperId}/translation")
                                .queryParam("lang", lang)
                                .build(paperId))
                        .accept(MediaType.APPLICATION_JSON)
                        .exchangeToMono(resp -> handleJsonResponse(resp, MAP_TYPE))
        );
    }

    public Flux<ServerSentEvent<String>> streamTranslatePages(String paperId,
                                                              TranslatePagesRequest request,
                                                              DecryptedLlmConfig llmConfig) {
        return streamSsePost("/api/papers/{paperId}/translation/pages", request, llmConfig, paperId);
    }

    public Flux<ServerSentEvent<String>> streamTranslateFull(String paperId,
                                                             TranslateLangRequest request,
                                                             DecryptedLlmConfig llmConfig) {
        return streamSsePost("/api/papers/{paperId}/translation/full", request, llmConfig, paperId);
    }

    public Map<String, Object> cancelPaperTranslation(String paperId, TranslateLangRequest request) {
        return executeMono(
                pythonWebClient.post()
                        .uri("/api/papers/{paperId}/translation/cancel", paperId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .accept(MediaType.APPLICATION_JSON)
                        .bodyValue(request)
                        .exchangeToMono(resp -> handleJsonResponse(resp, MAP_TYPE))
        );
    }

    public Map<String, Object> retryTranslationBlock(String paperId,
                                                     String blockId,
                                                     TranslateLangRequest request,
                                                     DecryptedLlmConfig llmConfig) {
        return executeMono(
                pythonWebClient.post()
                        .uri("/api/papers/{paperId}/translation/blocks/{blockId}/retry", paperId, blockId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .accept(MediaType.APPLICATION_JSON)
                        .headers(headers -> applyByokHeaders(headers, llmConfig, false))
                        .bodyValue(request)
                        .exchangeToMono(resp -> handleJsonResponse(resp, MAP_TYPE))
        );
    }

    private Flux<ServerSentEvent<String>> streamSsePost(String uri,
                                                        Object body,
                                                        DecryptedLlmConfig llmConfig,
                                                        Object... uriVariables) {
        return pythonWebClient.post()
                .uri(uri, uriVariables)
                .contentType(MediaType.APPLICATION_JSON)
                .accept(MediaType.TEXT_EVENT_STREAM)
                .headers(headers -> applyByokHeaders(headers, llmConfig, false))
                .bodyValue(body)
                .exchangeToFlux(resp -> {
                    if (resp.statusCode().isError()) {
                        HttpHeaders respHeaders = resp.headers().asHttpHeaders();
                        return resp.bodyToMono(String.class)
                                .defaultIfEmpty("")
                                .flatMapMany(raw -> Flux.error(toBizException(resp.statusCode(), raw, respHeaders)));
                    }
                    return resp.bodyToFlux(SSE_TYPE);
                });
    }

    private void applyByokHeaders(HttpHeaders headers, DecryptedLlmConfig config, boolean includeMineruToken) {
        if (config == null) {
            return;
        }
        if (StringUtils.hasText(config.getApiKey())) {
            headers.set(HEADER_USER_LLM_API_KEY, config.getApiKey().trim());
        }
        if (StringUtils.hasText(config.getBaseUrl())) {
            headers.set(HEADER_USER_LLM_BASE_URL, config.getBaseUrl().trim());
        }
        if (StringUtils.hasText(config.getModelName())) {
            headers.set(HEADER_USER_LLM_MODEL, config.getModelName().trim());
        }
        if (config.getContextWindowTokens() != null && config.getContextWindowTokens() > 0) {
            headers.set(HEADER_USER_LLM_CONTEXT_WINDOW, String.valueOf(config.getContextWindowTokens()));
        }
        if (StringUtils.hasText(config.getContextWindowSource())) {
            headers.set(HEADER_USER_LLM_CONTEXT_SOURCE, config.getContextWindowSource().trim());
        }
        if (config.getCustomHeaders() != null && !config.getCustomHeaders().isEmpty()) {
            String encodedHeaders = CustomLlmHeadersHelper.encodeBase64Header(config.getCustomHeaders());
            if (StringUtils.hasText(encodedHeaders)) {
                headers.set(HEADER_USER_LLM_CUSTOM_HEADERS, encodedHeaders);
            }
        }
        if (includeMineruToken && StringUtils.hasText(config.getMineruToken())) {
            headers.set(HEADER_USER_MINERU_TOKEN, config.getMineruToken().trim());
        }
    }

    public Map<String, Object> interruptRun(String runId, InterruptRequest request) {
        WebClient.RequestBodySpec spec = pythonWebClient.post()
                .uri("/api/runs/{runId}/interrupt", runId)
                .contentType(MediaType.APPLICATION_JSON)
                .accept(MediaType.APPLICATION_JSON);
        WebClient.RequestHeadersSpec<?> headersSpec = request != null ? spec.bodyValue(request) : spec;
        return executeMono(headersSpec.exchangeToMono(resp -> handleJsonResponse(resp, MAP_TYPE)));
    }

    private void streamBinary(WebClient.RequestHeadersSpec<?> requestSpec,
                              HttpServletResponse servletResponse,
                              String fallbackContentType) {
        try {
            requestSpec.exchangeToMono(clientResponse -> {
                if (clientResponse.statusCode().isError()) {
                    HttpHeaders respHeaders = clientResponse.headers().asHttpHeaders();
                    return clientResponse.bodyToMono(String.class)
                            .defaultIfEmpty("")
                            .flatMap(body -> Mono.error(toBizException(clientResponse.statusCode(), body, respHeaders)));
                }
                copyStreamHeaders(clientResponse, servletResponse, fallbackContentType);
                try {
                    OutputStream os = servletResponse.getOutputStream();
                    return DataBufferUtils.write(clientResponse.bodyToFlux(DataBuffer.class), os)
                            .doOnNext(DataBufferUtils::release)
                            .then();
                } catch (IOException ex) {
                    return Mono.error(new BizException(HttpStatus.INTERNAL_SERVER_ERROR, "写入流式响应失败"));
                }
            }).block();
        } catch (WebClientRequestException ex) {
            log.error("Python AI service unreachable during binary stream", ex);
            throw BizException.badGateway("AI 分析服务暂未就绪，请稍后重试");
        }
    }

    private void copyStreamHeaders(ClientResponse clientResponse,
                                   HttpServletResponse servletResponse,
                                   String fallbackContentType) {
        HttpHeaders upstreamHeaders = clientResponse.headers().asHttpHeaders();
        MediaType contentType = upstreamHeaders.getContentType();
        servletResponse.setContentType(contentType != null ? contentType.toString() : fallbackContentType);

        String contentDisposition = upstreamHeaders.getFirst(HttpHeaders.CONTENT_DISPOSITION);
        if (StringUtils.hasText(contentDisposition)) {
            servletResponse.setHeader(HttpHeaders.CONTENT_DISPOSITION, contentDisposition);
        }
        long contentLength = upstreamHeaders.getContentLength();
        if (contentLength >= 0) {
            servletResponse.setContentLengthLong(contentLength);
        }
    }

    private <T> T executeMono(Mono<T> mono) {
        try {
            return mono.block();
        } catch (WebClientRequestException ex) {
            log.error("Python AI service unreachable", ex);
            throw BizException.badGateway("AI 分析服务暂未就绪，请稍后重试");
        }
    }

    private <T> Mono<T> handleJsonResponse(ClientResponse resp, Class<T> clazz) {
        if (resp.statusCode().isError()) {
            HttpHeaders respHeaders = resp.headers().asHttpHeaders();
            return resp.bodyToMono(String.class)
                    .defaultIfEmpty("")
                    .flatMap(body -> Mono.error(toBizException(resp.statusCode(), body, respHeaders)));
        }
        return resp.bodyToMono(clazz);
    }

    private <T> Mono<T> handleJsonResponse(ClientResponse resp, ParameterizedTypeReference<T> typeRef) {
        if (resp.statusCode().isError()) {
            HttpHeaders respHeaders = resp.headers().asHttpHeaders();
            return resp.bodyToMono(String.class)
                    .defaultIfEmpty("")
                    .flatMap(body -> Mono.error(toBizException(resp.statusCode(), body, respHeaders)));
        }
        return resp.bodyToMono(typeRef);
    }

    private BizException toBizException(HttpStatus status, String rawBody, HttpHeaders headers) {
        String message = "下游 AI 服务返回错误（HTTP " + status.value() + "）";
        String errorCode = UpstreamErrorFormatter.classifyHttpCode(status.value(), rawBody);
        if (StringUtils.hasText(rawBody)) {
            try {
                JsonNode node = objectMapper.readTree(rawBody);
                if (node.hasNonNull("error_code")) {
                    errorCode = node.get("error_code").asText(errorCode);
                }
                if (node.hasNonNull("detail")) {
                    message = node.get("detail").asText();
                } else if (node.hasNonNull("message")) {
                    message = node.get("message").asText();
                }
            } catch (Exception ignored) {
                message = UpstreamErrorFormatter.cleanRawBody(rawBody, status.value());
            }
        }
        log.warn(
                "upstream_error stage=python_proxy http_status={} error_code={} retry_after={} request_id={} body={}",
                status.value(),
                errorCode,
                headers != null && StringUtils.hasText(headers.getFirst(HttpHeaders.RETRY_AFTER))
                        ? headers.getFirst(HttpHeaders.RETRY_AFTER)
                        : "-",
                UpstreamErrorFormatter.extractRequestId(headers),
                UpstreamErrorFormatter.formatBodyForLog(rawBody, null, null)
        );
        return new BizException(status, message);
    }
}

package com.workbench.config;

import io.netty.channel.ChannelOption;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.client.reactive.ReactorClientHttpConnector;
import org.springframework.web.reactive.function.client.ExchangeStrategies;
import org.springframework.web.reactive.function.client.WebClient;
import reactor.netty.http.client.HttpClient;

import java.time.Duration;

/**
 * WebClient 配置，专用于消费 Python FastAPI 的 HTTP 与 SSE 流。
 */
@Configuration
public class WebClientConfig {

    @Bean
    public WebClient pythonWebClient(AiProperties aiProperties) {
        HttpClient httpClient = HttpClient.create()
                .option(ChannelOption.CONNECT_TIMEOUT_MILLIS, aiProperties.getConnectTimeoutMs())
                .responseTimeout(Duration.ofMillis(aiProperties.getResponseTimeoutMs()));

        ExchangeStrategies strategies = ExchangeStrategies.builder()
                .codecs(configurer -> configurer.defaultCodecs().maxInMemorySize(16 * 1024 * 1024))
                .build();

        WebClient.Builder builder = WebClient.builder()
                .baseUrl(aiProperties.getPythonBaseUrl())
                .clientConnector(new ReactorClientHttpConnector(httpClient))
                .exchangeStrategies(strategies);

        String internalToken = aiProperties.getInternalToken();
        if (internalToken != null && !internalToken.trim().isEmpty()) {
            builder.defaultHeader("X-Internal-Token", internalToken.trim());
        }

        return builder.build();
    }
}

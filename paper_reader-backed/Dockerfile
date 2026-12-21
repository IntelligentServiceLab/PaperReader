# ---------------------------------------------------------------------------
# Spring Boot 业务网关镜像（JDK 8 + Maven 3.9 + Spring Boot 2.7）
# 构建上下文：paper_reader-backed/
# ---------------------------------------------------------------------------
ARG MAVEN_IMAGE=maven:3.9-eclipse-temurin-8
ARG JRE_IMAGE=eclipse-temurin:8-jre

FROM ${MAVEN_IMAGE} AS build

WORKDIR /build

# 国内服务器可通过 --build-arg MAVEN_MIRROR_URL=https://maven.aliyun.com/repository/public
# 加速依赖下载；留空则使用 Maven Central。
ARG MAVEN_MIRROR_URL=
RUN if [ -n "$MAVEN_MIRROR_URL" ]; then \
        mkdir -p /root/.m2 && \
        printf '%s' \
          "<settings><mirrors><mirror><id>build-mirror</id><mirrorOf>central</mirrorOf><url>${MAVEN_MIRROR_URL}</url></mirror></mirrors></settings>" \
          > /root/.m2/settings.xml; \
    fi

# 先复制 pom.xml：源码变动时依赖下载层仍可复用
COPY pom.xml ./
COPY src ./src
RUN mvn -B -Dmaven.test.skip=true -Dfile.encoding=UTF-8 package


FROM ${JRE_IMAGE} AS runtime

ENV TZ=Asia/Shanghai \
    LANG=C.UTF-8

WORKDIR /app

COPY --from=build /build/target/*.jar /app/app.jar

# 运行期数据目录：上传的原始 PDF（与 Python 服务共享同一数据卷）
RUN mkdir -p /data/pdfs

EXPOSE 8080

ENTRYPOINT ["java", "-XX:+UseContainerSupport", "-XX:MaxRAMPercentage=35.0", "-Duser.timezone=Asia/Shanghai", "-jar", "/app/app.jar"]

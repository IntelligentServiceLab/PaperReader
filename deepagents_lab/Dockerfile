# ---------------------------------------------------------------------------
# Python AI/RAG 服务镜像（FastAPI + LangGraph + Zilliz/Milvus 客户端）
# 构建上下文：deepagents_lab/
#
# 说明：
#   - 使用 uv 官方镜像 + 仓库内 uv.lock，保证依赖版本可复现；
#   - 服务本身无用户态，业务数据在 MySQL，向量在 Zilliz Cloud，
#     容器内只需持久化 SQLite 元数据与 MinerU 解析产物。
# ---------------------------------------------------------------------------
ARG UV_IMAGE=ghcr.io/astral-sh/uv:python3.12-bookworm-slim
FROM ${UV_IMAGE}

ENV TZ=Asia/Shanghai \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    UV_HTTP_TIMEOUT=120

# 国内服务器可通过 --build-arg UV_DEFAULT_INDEX=https://mirrors.aliyun.com/pypi/simple/ 加速
ARG UV_DEFAULT_INDEX=https://pypi.org/simple
ENV UV_DEFAULT_INDEX=${UV_DEFAULT_INDEX}

WORKDIR /app/deepagents_lab

# 国内服务器可通过 --build-arg APT_MIRROR=mirrors.aliyun.com 替换 Debian 官方源（兼容 bookworm DEB822 与旧版 sources.list）
ARG APT_MIRROR=
# 让日志时间戳按东八区输出（slim 镜像默认不带时区库）
RUN if [ -n "$APT_MIRROR" ]; then \
        for f in /etc/apt/sources.list /etc/apt/sources.list.d/debian.sources; do \
            if [ -f "$f" ]; then \
                sed -i "s|deb.debian.org|${APT_MIRROR}|g; s|security.debian.org|${APT_MIRROR}|g" "$f"; \
            fi; \
        done; \
    fi \
    && apt-get update \
    && apt-get install -y --no-install-recommends tzdata \
    && rm -rf /var/lib/apt/lists/*

# 先装第三方依赖，源码变更时复用缓存
COPY pyproject.toml uv.lock README.md ./
RUN uv sync --frozen --no-dev --no-install-project

COPY src ./src
RUN uv sync --frozen --no-dev

# 运行期目录：
#   /data                        -> SQLite（kb_meta / agent_workbench）
#   /app/deepagents_lab/output   -> MinerU 解析产物与官方裁图
#   /data/pdfs                   -> 与 Spring 共享的上传 PDF 目录（只读）
RUN mkdir -p /app/deepagents_lab/output /data /data/pdfs

ENV PATH="/app/deepagents_lab/.venv/bin:${PATH}"

EXPOSE 8000

# 必须监听 0.0.0.0，否则仅容器内 127.0.0.1 可达；--env-file 指向挂载进容器的 .env
CMD ["python", "-m", "deepagents_lab.web.api", "--host", "0.0.0.0", "--port", "8000", "--env-file", "/app/deepagents_lab/.env", "--meta-db", "/data/kb_meta.sqlite3", "--db", "/data/agent_workbench.sqlite3"]

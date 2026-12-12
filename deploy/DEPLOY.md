# 科研阅读工作台 · Docker 部署指南

本文档面向“一台 Linux 云服务器 + 一个域名或公网 IP”的最小生产部署，全部组件由 Docker Compose 编排。

---

## 1. 部署架构

```text
                    浏览器
                      │  http://服务器IP:80
                      ▼
        ┌──────────────────────────────┐
        │ frontend（Nginx + React 静态）│  ← 唯一对外暴露的容器
        │  /api/* 反向代理              │
        └──────────────┬───────────────┘
                       │ 内网 app-net
                       ▼
        ┌──────────────────────────────┐
        │ backend（Spring Boot 2.7/JDK8）│  业务真相源：用户、论文、标注、小组
        └───────┬──────────────┬────────┘
                │              │ WebClient（JSON + SSE）
                ▼              ▼
        ┌──────────────┐  ┌────────────────────────────┐
        │ mysql:5.7    │  │ ai-engine（FastAPI/LangGraph）│
        │ 业务数据库    │  │ 解析 / 检索 / 多模态问答      │
        └──────────────┘  └──────────────┬─────────────┘
                                         │ 出网
                              Zilliz Cloud、模型 API、MinerU
```

| 服务 | 镜像 | 容器内端口 | 是否暴露到宿主机 | 持久化数据卷 |
| :--- | :--- | :--- | :--- | :--- |
| frontend | `nginx:1.27-alpine` + 前端构建产物 | 80 | **是**（`HTTP_PORT`） | — |
| backend | `eclipse-temurin:8-jre` | 8080 | 否 | `pdf-data`（上传的 PDF） |
| ai-engine | `python:3.12`（uv 安装） | 8000 | 否 | `ai-meta`（SQLite 元数据）、`ai-output`（MinerU 解析产物） |
| mysql | `mysql:5.7` | 3306 | 否 | `mysql-data` |

设计要点：

- **只有前端暴露端口**，数据库、Java、Python 都只在 Docker 内网互通，公网无法直连。
- 上传的 PDF 通过 `pdf-data` 卷同时挂给 backend（读写）与 ai-engine（只读），保证 Java 传给 Python 的绝对路径在两边一致。
- Python 服务无用户态：业务数据在 MySQL，向量在 Zilliz Cloud；容器内只持久化 SQLite 与解析产物。

---

## 2. 服务器要求

| 项目 | 最低 | 建议 |
| :--- | :--- | :--- |
| 操作系统 | Linux x86_64（`uname -m` 为 `x86_64`） | Ubuntu 22.04 / Debian 12 / Alibaba Cloud Linux 3 |
| CPU / 内存 | 2 核 4 GB | 4 核 8 GB |
| 磁盘 | 20 GB | 40 GB 以上（PDF、解析产物、镜像） |
| 软件 | Docker Engine 20.10+，Docker Compose v2 | 最新稳定版 |
| 网络 | 可访问 PyPI / npm / Maven Central（构建阶段） | 国内可配镜像加速 |

安装 Docker（官方脚本，二选一）：

```bash
# 通用
curl -fsSL https://get.docker.com | sh
systemctl enable --now docker

# 验证
docker version
docker compose version     # 必须是 v2，命令形如 docker compose（不是 docker-compose）
```

> **架构注意**：`mysql:5.7` 官方镜像只有 `linux/amd64`。如果 `uname -m` 返回 `aarch64`，请看 [第 10 节](#10-arm64-服务器说明)。

安全组 / 防火墙放行 `HTTP_PORT`（默认 80）：

```bash
# 以 ufw 为例
ufw allow 80/tcp
# 云服务器还需在控制台安全组放行 80 端口
```

---

## 3. 上传代码

在服务器上克隆仓库（或从本机 rsync）：

```bash
git clone <你的仓库地址> paper-workbench
cd paper-workbench
```

如果仓库里包含了本地开发产生的 `node_modules`、`.venv`、`output` 等目录，建议用 rsync 排除后上传，避免几个 GB 的无效传输：

```bash
rsync -avz --progress \
  --exclude 'node_modules' --exclude '.venv*' --exclude 'output' \
  --exclude 'dist' --exclude 'target' --exclude '.git' \
  ./paper-workbench/ user@服务器IP:/opt/paper-workbench/
```

目录中与部署相关的文件：

```text
paper-workbench/
├─ deploy/
│  ├─ docker-compose.yml      # 编排定义
│  ├─ .env.example            # 环境变量模板
│  ├─ init-env.sh             # 生成 .env 并填入随机密钥
│  ├─ nginx/default.conf      # 前端站点 + API 反代 + SSE 配置
│  └─ DEPLOY.md               # 本文档
├─ paper_reader-front/        # 前端（含 Dockerfile）
├─ paper_reader-backed/       # Spring Boot（含 Dockerfile 与 sql/schema.sql）
└─ deepagents_lab/            # Python AI/RAG（含 Dockerfile）
```

---

## 4. 配置环境变量

```bash
cd deploy
sh init-env.sh          # 生成 .env，并自动填入随机 JWT / 加密密钥 / MySQL 密码
vim .env                # 补齐下面标记为“必填”的项
```

`init-env.sh` 会做三件事：复制模板、生成 `JWT_SECRET`、`AI_KEY_ENCRYPTION_SECRET`、两个 MySQL 强密码、把 `.env` 权限设为 600。**已存在 `.env` 时不会覆盖。**

必须补齐的配置：

| 变量 | 是否必填 | 说明 |
| :--- | :--- | :--- |
| `OPENAI_API_KEY` / `OPENAI_BASE_URL` / `MODEL_ID` | **必填** | 对话 + 视觉模型，OpenAI 兼容接口；三项缺任意一项，`ai-engine` 启动即抛错退出（纯 BYOK 模式见下一行） |
| `REQUIRE_USER_BYOK` | 可选 | 设为 `true` 时不再回退平台模型 Key，可只靠用户在页面里自填；此时上面三项可留空 |
| `ZILLIZ_URI` / `ZILLIZ_TOKEN` | **必填** | Python 服务启动即校验，缺失会直接退出（日志：`启动纯 Zilliz Web 后端需要配置 ZILLIZ_URI`） |
| `MINERU_API_TOKEN` | 建议填 | 平台 MinerU 解析额度（每个新用户默认 3 篇免费额度）；用户也能在页面里填自己的 Token |
| `DASHSCOPE_API_KEY` / `DASHSCOPE_BASE_URL` | 可选 | 开启语义向量检索；不填则只用关键词（BM25）检索 |
| `HTTP_PORT` | 可选 | 默认 80；被占用时改 8080 等 |
| `AUTH_MAIL_ENABLED` 等 | 可选 | 邮件找回密码；不开启时验证码会打到后端日志 |

> **修改 `.env` 后必须执行 `docker compose up -d`**：环境变量是在创建容器时注入的，`docker compose restart` 不会重新读取 `.env`。只改了 Nginx 配置时，`docker compose restart frontend` 即可。

两个安全密钥的注意点：

- `JWT_SECRET`：**部署后不要改**，一改所有已登录用户立即失效。
- `AI_KEY_ENCRYPTION_SECRET`：用于 AES-256-GCM 加密用户填写的模型 Key / MinerU Token，**部署后不要改**，否则用户需要重新填写密钥。

国内服务器构建加速（同样是 `deploy/.env` 里改）：

```env
NPM_REGISTRY=https://registry.npmmirror.com
UV_DEFAULT_INDEX=https://mirrors.aliyun.com/pypi/simple/
MAVEN_MIRROR_URL=https://maven.aliyun.com/repository/public
```

> 本机 `deepagents_lab/.env` 里已跑通的模型/向量配置可以直接把值抄到 `deploy/.env`，但不要复制整个文件——`deploy/.env` 还承担 Compose 变量插值，字段名必须与模板一致。

---

## 5. 构建与启动

```bash
cd deploy

# 可选：先校验编排与变量插值是否正常
docker compose config >/dev/null && echo "compose OK"

# 构建并后台启动（首次 5~15 分钟，取决于网络）
docker compose up -d --build

# 查看状态（等 mysql 变为 healthy、其余为 running）
docker compose ps

# 跟踪日志
docker compose logs -f --tail=100 backend ai-engine
```

首次启动的预期过程：

1. `mysql` 初始化数据卷，执行 `sql/schema.sql` 建库建表（约 30~60 秒）；
2. `ai-engine` 读取 `.env`，校验模型配置与 Zilliz 连接并加载 SQLite；缺 `ZILLIZ_URI` 或缺少 `OPENAI_API_KEY / OPENAI_BASE_URL / MODEL_ID` 都会退出并反复重启（`docker compose logs ai-engine` 有明确报错）；
3. `backend` 等 MySQL healthy 后启动，并自动执行增量建表/补列（`PaperSchemaInitializer`）；
4. `frontend` 起 Nginx，`depends_on` 只保证顺序，后端未就绪时先返回 502 属正常。

---

## 6. 部署后验证

```bash
# 1) Nginx 健康检查
curl -fsS http://127.0.0.1/healthz        # 期望输出 ok

# 2) 后端 API 可达（验证码接口是公开的）
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1/api/v1/auth/captcha   # 期望 200

# 3) 数据表已建立
docker compose exec mysql sh -c \
  'mysql -u"$MYSQL_USER" -p"$MYSQL_PASSWORD" "$MYSQL_DATABASE" -e "show tables;"'

# 4) Python AI 服务健康（会真实查询一次 Zilliz）
docker compose exec ai-engine python -c \
  "import urllib.request;print(urllib.request.urlopen('http://127.0.0.1:8000/api/health').read().decode())"
```

浏览器打开 `http://服务器IP`，应跳转到 `/login`。**注册 → 登录 → 进入论文库** 即表示主链路打通。

功能自检（按顺序）：

1. **注册/登录**：验证 JWT 与 refresh cookie 是否正常（刷新页面不应掉登录）。
2. **AI 配置**：右上角「AI 配置」填入模型 Base URL / Key / 模型名；如需解析新 PDF，再填自己的 MinerU Token。
3. **上传论文**：
   - 未配置 AI 时，论文状态为 `LOCAL_ONLY`，PDF 可正常阅读，但不会进入 RAG 知识库；
   - 已配置 AI 时，状态为 `PROCESSING`，`ai-engine` 日志依次出现 parsing → enriching → indexing，最终 `READY`。
4. **问答流式输出**：打开论文 → 右侧问答，回答应逐字出现，而不是等待很久后一次性出现（后者说明 SSE 被缓冲）。

---

## 7. 日常运维

```bash
cd /opt/paper-workbench/deploy

# 查看日志
docker compose logs -f --tail=200 frontend backend ai-engine mysql

# 重启单个服务
docker compose restart backend

# 更新代码后重建（数据库表会自动增量迁移）
git -C .. pull
docker compose up -d --build
docker image prune -f

# 停止（保留数据）
docker compose down

# 停止并删除所有数据卷（危险！会清空数据库、PDF、解析产物）
docker compose down -v
```

### 备份

```bash
mkdir -p backup

# 1) MySQL 逻辑备份
docker compose exec -T mysql sh -c \
  'exec mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --single-transaction --databases paper_workbench' \
  > "backup/paper_workbench_$(date +%F).sql"

# 2) 上传的 PDF 数据卷
docker run --rm -v paper-workbench_pdf-data:/data:ro -v "$PWD/backup":/backup \
  alpine:3.20 tar czf "/backup/pdf-data-$(date +%F).tar.gz" -C /data .

# 3) AI 侧元数据与解析产物（可选，体积可能较大）
docker run --rm -v paper-workbench_ai-meta:/data:ro -v "$PWD/backup":/backup \
  alpine:3.20 tar czf "/backup/ai-meta-$(date +%F).tar.gz" -C /data .
docker run --rm -v paper-workbench_ai-output:/data:ro -v "$PWD/backup":/backup \
  alpine:3.20 tar czf "/backup/ai-output-$(date +%F).tar.gz" -C /data .
```

数据卷名前缀来自 Compose 项目名 `paper-workbench`，可用 `docker volume ls` 确认。

### 恢复

```bash
cat backup/paper_workbench_2026-11-25.sql | \
  docker compose exec -T mysql sh -c 'exec mysql -uroot -p"$MYSQL_ROOT_PASSWORD"'

docker run --rm -v paper-workbench_pdf-data:/data -v "$PWD/backup":/backup \
  alpine:3.20 sh -c 'tar xzf /backup/pdf-data-2026-11-25.tar.gz -C /data'
```

---

## 8. 首次使用流程

1. 打开站点，注册账号（用户名 + 密码，密码需满足强度规则）。
2. 进入「AI 配置」，填写：
   - 模型 Base URL（OpenAI 兼容，例如 `https://xxx/v1`）
   - API Key
   - 模型名（需支持视觉，图表问答依赖多模态）
   - MinerU Token（可选；不填则消耗平台额度）
3. 回到论文库上传 PDF。已解析过的同一文件会按 SHA-256 秒传命中。
4. 阅读页支持划选/框选提问、引用跳页高亮、高亮批注、多论文跨库检索。
5. 「小组」页可创建课题组、共享论文、设置推荐阅读。

> **注意（当前产品逻辑）**：平台 `.env` 里的模型 Key 只是后端兜底，**上传时是否自动解析取决于该用户是否已在「AI 配置」里保存了自己的模型配置**。没配置的用户上传后状态是 `LOCAL_ONLY`（PDF 可读、不进知识库），配好后再上传或在论文卡片上点「启用 AI」即可入库。

---

## 9. 后续启用 HTTPS（可选）

当前按 IP + 80 部署，登录态走 HTTP。若要上域名和证书，推荐两种方式：

**方式 A（推荐，改动最小）：证书放在宿主机，由宿主机 Nginx/Caddy 终结 TLS**

- 宿主机 Nginx 监听 443，`proxy_pass http://127.0.0.1:80;`（本项目 frontend 容器）；
- 把 `docker-compose.yml` 里 frontend 的 `ports` 改成 `- "127.0.0.1:${HTTP_PORT:-80}:80"`，只监听回环地址，避免公网绕过宿主机代理直连；
- 宿主机代理同样要关闭 SSE 缓冲：`proxy_buffering off; proxy_read_timeout 600s;`；
- 在 `deploy/.env` 里设置 `AUTH_REFRESH_COOKIE_SECURE=true` 和 `CORS_ALLOWED_ORIGIN_PATTERNS=https://你的域名`，然后 `docker compose up -d`。

**方式 B：证书直接挂进 frontend 容器**

1. 把证书放到服务器 `${PWD}/nginx/certs/`（`fullchain.pem`、`privkey.pem`）；
2. 在 `docker-compose.yml` 的 `frontend.volumes` 增加：
   ```yaml
         - ./nginx/certs:/etc/nginx/certs:ro
   ```
   并把 `ports` 改成：
   ```yaml
         ports:
           - "${HTTP_PORT:-80}:80"
           - "443:443"
   ```
3. 在 `deploy/nginx/default.conf` 里新增一个 443 server 块，**把 `/api/` 那段完整复制过去**（SSE 的 `proxy_buffering off` 不能漏），并加上：
   ```nginx
       listen 443 ssl;
       ssl_certificate     /etc/nginx/certs/fullchain.pem;
       ssl_certificate_key /etc/nginx/certs/privkey.pem;
   ```
4. `deploy/.env` 里 `AUTH_REFRESH_COOKIE_SECURE=true`，`docker compose up -d --force-recreate frontend`。

> 未启用 HTTPS 时请保持 `AUTH_REFRESH_COOKIE_SECURE=false`，否则浏览器不会回传 refresh cookie，表现为“刷新页面就掉登录”。

---

## 10. ARM64 服务器说明

`mysql:5.7` 没有 arm64 官方镜像，直接 `docker compose up` 会报 `no matching manifest for linux/arm64`。三种处理方式：

1. **推荐**：使用云厂商 MySQL 5.7/8.0（RDS），删掉 compose 里的 `mysql` 服务，把 `DB_HOST/DB_PORT` 指向云数据库。注意 `schema.sql` 需先手工导入云库。
2. 换用 `mariadb:10.6`（JSON 列在 MariaDB 中是 `LONGTEXT` 别名，当前 schema 可以建表），把 `image: mysql:5.7` 改为 `mariadb:10.6`、`command` 改为 MariaDB 对应参数、健康检查改为 `healthcheck.sh --connect`。
3. 用 `mysql:8.0`（支持 arm64），schema 兼容 MySQL 8；`pom.xml` 中连接器 8.0.33 可直接连。

其余镜像（nginx、node、python、temurin）都有 arm64 版本。

---

## 11. 迁移本机已有数据（可选）

只迁移业务数据与 PDF 即可，AI 解析产物建议在新环境重新解析。原因是 `kb_meta.sqlite3` 里记录的是**本机 Windows 绝对路径**（如 `C:\...\output\paper_xxx-mineru`），换到 Linux 容器后路径失效。

```bash
# 1) 本机导出 MySQL（Windows 下用 mysqldump.exe，或 Navicat 导出 SQL）
mysqldump -uroot -p --databases paper_workbench > paper_workbench.sql

# 2) 上传到服务器后导入
cat paper_workbench.sql | \
  docker compose exec -T mysql sh -c 'exec mysql -uroot -p"$MYSQL_ROOT_PASSWORD"'

# 3) 把本机 paper_reader-backed/data/pdfs/*.pdf 拷进数据卷
#    假设已上传到 /tmp/pdfs
docker run --rm \
  -v paper-workbench_pdf-data:/data \
  -v /tmp/pdfs:/src:ro \
  alpine:3.20 sh -c 'cp -n /src/*.pdf /data/'

# 4) 重启后端，让存储路径回退逻辑生效
docker compose restart backend
```

说明：`paper_doc.storage_path` 里存的是旧的 Windows 路径，找不到时后端会回退到 `STORAGE_PDF_DIR/<paperId>.pdf`，所以只要 PDF 文件名保持 `paper_xxx.pdf` 就能正常打开。旧的解析状态/向量数据不会随之迁移，需要重新上传解析或按第 3 步把 `ai-output`、`ai-meta` 一并迁移并修正 SQLite 内路径。

---

## 12. 故障排查

| 现象 | 常见原因 | 处理方式 |
| :--- | :--- | :--- |
| `docker compose up` 报 `请在 deploy/.env 中设置 ...` | 未生成 `.env`，或变量为空 | `cd deploy && sh init-env.sh`，检查 `.env` |
| `mysql` 反复重启，日志 `Access denied for user 'root'` | 数据卷里保留着旧密码，与 `.env` 新密码不一致 | 改回旧密码；或确认可清空后 `docker compose down -v` |
| 页面能打开，登录/接口全 502 | backend 未起来（多为连不上 MySQL 或 jar 启动失败） | `docker compose logs --tail=200 backend` |
| 访问 IP 显示 502 且 frontend 日志 `host not found in upstream` | 后端容器未创建 | 先 `docker compose up -d backend`，再 `restart frontend` |
| `ai-engine` 反复重启，日志 `需要配置 ZILLIZ_URI` | `.env` 未填 Zilliz | 填 `ZILLIZ_URI` / `ZILLIZ_TOKEN` 后 `docker compose up -d ai-engine` |
| 上传后状态一直是 `LOCAL_ONLY`、不解析 | 当前用户没有在「AI 配置」里保存模型配置 | 填好 Base URL / Key / 模型名后重新上传，或点论文卡片「启用 AI」 |
| 上传后一直「解析中」 | MinerU Token 无效/额度用尽、Zilliz 连接失败 | `docker compose logs -f ai-engine`；检查 Token 与额度 |
| 问答一次性返回、不流式 | 中间又加了一层会缓冲的代理，或 Nginx 配置被改回默认 | 确认 `/api/` 段保留了 `proxy_buffering off`，且客户端直连 frontend |
| 刷新页面就退出登录 | `AUTH_REFRESH_COOKIE_SECURE=true` 但站点是 HTTP | 改回 `false`（或先上 HTTPS） |
| 上传报 413 | 请求体超过 Nginx/Spring 上限 | 同步调大 `client_max_body_size` 与 `MAX_UPLOAD_FILE_SIZE` / `MAX_UPLOAD_REQUEST_SIZE` |
| `no matching manifest for linux/arm64` | ARM 服务器 + `mysql:5.7` | 见第 10 节 |
| 镜像构建卡在下载依赖 | 服务器访问 PyPI/npm/Maven 慢 | 在 `.env` 配 `NPM_REGISTRY` / `UV_DEFAULT_INDEX` / `MAVEN_MIRROR_URL`，或给 Docker 配镜像加速 |
| 磁盘持续增长 | `ai-output` 保留了解析产物，日志未限制 | 日志已限制 20MB×5；定期清理不再需要的论文与解析目录 |
| 80 端口被占用 | 宿主机已有 Nginx/Apache | `.env` 改 `HTTP_PORT=8080`，或用宿主机代理转发 |

查看某个容器的详细状态：

```bash
docker compose ps
docker inspect --format '{{.State.Health.Status}}' $(docker compose ps -q ai-engine)
docker compose exec backend sh -c 'env | grep -E "DB_|AI_PYTHON"'
```

---

## 13. 上线安全清单

- [ ] `deploy/.env` 权限 600，未提交到 Git（`deploy/.gitignore` 已忽略）。
- [ ] `JWT_SECRET`、`AI_KEY_ENCRYPTION_SECRET`、MySQL 密码均为随机值，非模板中的 `CHANGE_ME_*`。
- [ ] 只暴露 80/443；确认 `docker compose ps` 中 mysql、backend、ai-engine 没有 `0.0.0.0:3306` 之类的映射。
- [ ] `CORS_ALLOWED_ORIGIN_PATTERNS` 收紧到实际域名（默认 `*` 仅适合首次联调）。
- [ ] 启用 HTTPS 后把 `AUTH_REFRESH_COOKIE_SECURE` 改为 `true`。
- [ ] 已配置备份任务（MySQL + pdf-data 卷）。
- [ ] **已知风险**：仓库内 `paper_reader-backed/src/main/resources/application.yml` 保留着开发期的 SMTP 账号与授权码默认值（Docker 部署会用 `deploy/.env` 覆盖，但代码已外泄）。请到邮箱服务商后台**重置/吊销该授权码**，并把该默认值改为空。
- [ ] 定期执行 `docker compose up -d --build` 更新镜像，`docker image prune -f` 清理旧层。

---

## 14. 关键参数一览

| 参数 | 位置 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `HTTP_PORT` | `deploy/.env` | 80 | 宿主机映射端口 |
| `MAX_UPLOAD_FILE_SIZE` | `deploy/.env` | 50MB | Spring 单文件上限 |
| `client_max_body_size` | `deploy/nginx/default.conf` | 64m | Nginx 请求体上限，需大于上传上限 |
| `AI_SSE_TIMEOUT_MS` | `deploy/.env` | 600000 | AI 流式请求超时（10 分钟） |
| `proxy_read_timeout` | `deploy/nginx/default.conf` | 600s | SSE 读取超时，需不小于上一项 |
| `JWT_EXPIRATION_MS` | 后端默认 | 1800000 | Access Token 有效期（30 分钟） |
| `AUTH_REFRESH_EXPIRATION_DAYS` | 后端默认 | 14 | Refresh Token 有效期 |
| `AI_PLATFORM_MINERU_FREE_LIMIT` | 后端默认 | 3 | 每用户平台 MinerU 免费解析篇数 |

修改后端参数的方式：在 `docker-compose.yml` 的 `backend.environment` 中按同名变量追加即可（Spring 的 `${VAR:default}` 占位符全部支持环境变量覆盖）。

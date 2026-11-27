# ---------------------------------------------------------------------------
# 前端镜像：React 19 + Vite 8 + TypeScript，构建为纯静态资源，由 Nginx 托管
# 构建上下文：paper_reader-front/
# ---------------------------------------------------------------------------
FROM node:22-alpine AS build

WORKDIR /app

# 国内服务器可把 NPM_REGISTRY 换成 https://registry.npmmirror.com
ARG NPM_REGISTRY=https://registry.npmjs.org
ENV NPM_CONFIG_REGISTRY=${NPM_REGISTRY} \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_AUDIT=false

# 先复制依赖清单，命中缓存时无需重复安装
COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json tsconfig.app.json tsconfig.node.json vite.config.ts index.html ./
COPY public ./public
COPY src ./src

# package.json 的 build 脚本为：tsc -b && vite build
RUN npm run build


FROM nginx:1.27-alpine AS runtime

ENV TZ=Asia/Shanghai

# 让 Nginx 访问日志按东八区输出
RUN apk add --no-cache tzdata

# 站点配置由 docker-compose 挂载 deploy/nginx/default.conf 提供，
# 这里只负责把构建产物放进 Nginx 默认站点根目录。
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80

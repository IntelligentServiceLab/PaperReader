#!/usr/bin/env sh
# ---------------------------------------------------------------------------
# 首次部署辅助脚本：从 .env.example 生成 deploy/.env，并写入随机密钥。
# 仅做“生成随机串 + 占位符替换”，不会覆盖已存在的 .env。
#
# 用法：在 deploy 目录执行  sh init-env.sh
# ---------------------------------------------------------------------------
set -eu

cd "$(dirname "$0")"

if [ -f .env ]; then
    echo "deploy/.env 已存在，未做任何修改。"
    echo "如需重新生成，请先备份并删除：mv .env .env.bak && sh init-env.sh"
    exit 0
fi

# 生成 base64 随机串：优先 openssl，其次 /dev/urandom
gen_b64() {
    if command -v openssl >/dev/null 2>&1; then
        openssl rand -base64 "$1" | tr -d '\n'
    else
        head -c "$1" /dev/urandom | base64 | tr -d '\n'
    fi
}

# MySQL 密码只用字母数字，避免 DSN / shell / SQL 转义问题
gen_password() {
    gen_b64 32 | tr -dc 'A-Za-z0-9' | cut -c1-28
}

JWT_SECRET="$(gen_b64 48)"
AI_KEY_SECRET="$(gen_b64 32)"
MYSQL_ROOT_PASSWORD="$(gen_password)"
MYSQL_PASSWORD="$(gen_password)"

if [ -z "$JWT_SECRET" ] || [ -z "$AI_KEY_SECRET" ] || \
   [ -z "$MYSQL_ROOT_PASSWORD" ] || [ -z "$MYSQL_PASSWORD" ]; then
    echo "随机数生成失败，请确认系统存在 openssl 或 /dev/urandom。" >&2
    exit 1
fi

cp .env.example .env

# 用 | 作为分隔符，避免密码中的 / 影响替换
sed -i "s|^JWT_SECRET=.*|JWT_SECRET=${JWT_SECRET}|" .env
sed -i "s|^AI_KEY_ENCRYPTION_SECRET=.*|AI_KEY_ENCRYPTION_SECRET=${AI_KEY_SECRET}|" .env
sed -i "s|^MYSQL_ROOT_PASSWORD=.*|MYSQL_ROOT_PASSWORD=${MYSQL_ROOT_PASSWORD}|" .env
sed -i "s|^MYSQL_PASSWORD=.*|MYSQL_PASSWORD=${MYSQL_PASSWORD}|" .env

chmod 600 .env 2>/dev/null || true

echo "已生成 deploy/.env（已填入随机 JWT / 加密密钥 / MySQL 密码）。"
echo
echo "下一步请编辑 .env 补齐以下必填项："
echo "  OPENAI_API_KEY / OPENAI_BASE_URL / MODEL_ID   （对话与视觉模型）"
echo "  ZILLIZ_URI / ZILLIZ_TOKEN                     （Python 服务启动必需）"
echo "  MINERU_API_TOKEN                              （平台解析额度，可选）"
echo "  DASHSCOPE_API_KEY                             （语义向量检索，可选）"
echo
echo "然后执行：docker compose up -d --build"

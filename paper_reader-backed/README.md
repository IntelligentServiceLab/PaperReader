# paper_reader-backed — Spring Boot 业务网关

> 本文档原为旧版总览副本，已收敛为子项目入口；完整说明统一维护在 [docs/tech/](../docs/tech/README.md)。

- **定位**：PaperReader 唯一对外业务网关（鉴权/JWT、多用户 ACL、论文与书架、合集标签、科研小组、标注与高亮、SSE 代理、翻译代理、BYOK 配置加密、用量账本、后台视觉增强调度）。对浏览器暴露 `/api/v1/**`，对内通过 `PythonAiClient` 调用 Python AI 引擎。
- **技术栈**：Spring Boot 2.7.18 · JDK 8 · Maven 3.9 · MyBatis-Plus 3.5.7 · MySQL 5.7 · Spring Security + jjwt · WebFlux WebClient（仅出站）· SseEmitter · Lombok。

## 速查

```powershell
cd paper_reader-backed
$env:JWT_SECRET="<至少32字节随机串>"
$env:AI_KEY_ENCRYPTION_SECRET="<独立随机串>"
$env:AI_INTERNAL_TOKEN="<与 Python 一致的内部令牌>"
mvn spring-boot:run
```

- 默认端口 `8080`；数据库默认 `jdbc:mysql://127.0.0.1:3306/paper_workbench`（可用 `DB_HOST/DB_PORT/DB_NAME/DB_USERNAME/DB_PASSWORD` 覆盖）。
- 配置项、密钥要求与全部环境变量见 [docs/tech/09-local-development.md](../docs/tech/09-local-development.md)。
- 模块与接口细节： [02-java-backend.md](../docs/tech/02-java-backend.md)、[06-api-reference.md](../docs/tech/06-api-reference.md)、[07-security.md](../docs/tech/07-security.md)。

## 文档（统一入口）

| 文档 | 内容 |
|---|---|
| [docs/tech/README.md](../docs/tech/README.md) | 技术文档总入口 |
| [docs/tech/01-architecture.md](../docs/tech/01-architecture.md) | 总体架构与跨端契约 |
| [docs/tech/02-java-backend.md](../docs/tech/02-java-backend.md) | 本服务全部模块说明 |
| [docs/tech/05-database.md](../docs/tech/05-database.md) | MySQL 表结构与运行时迁移机制 |
| [docs/tech/06-api-reference.md](../docs/tech/06-api-reference.md) | REST/SSE API 与内部接口 |
| [docs/tech/07-security.md](../docs/tech/07-security.md) | 认证、ACL、BYOK 加密与安全短板 |

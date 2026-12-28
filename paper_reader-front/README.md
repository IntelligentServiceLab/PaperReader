# paper_reader-front — React 阅读工作台前端

> 本文档原为旧版总览副本，已收敛为子项目入口；完整说明统一维护在 [docs/tech/](../docs/tech/README.md)。

- **定位**：PaperReader 浏览器端单页应用——论文库（在读书架/未分类/已读完/合集/标签）、三栏阅读工作台（PDF 原文、中英对照、纯译文）、多模态 AI 对话（SSE）、批注与笔记、科研小组协作。仅经 Spring Boot 网关访问 `/api/v1/**`。
- **技术栈**：React 19 · React Router 7 · TypeScript ~7.0 · Vite 8 · Tailwind CSS v4 · pdfjs-dist 6 · marked + DOMPurify + KaTeX · lucide-react · oxlint。

## 速查

```powershell
cd paper_reader-front
npm install
npm run dev     # 默认 http://127.0.0.1:5173，/api 代理到 127.0.0.1:8080
npm run build   # tsc -b && vite build
npm run lint    # oxlint
```

- 主题（paper/sepia/night）、localStorage 键、快捷键、目录结构与交互机制见 [04-frontend.md](../docs/tech/04-frontend.md)。
- 前端 API 封装与后端端点对照见 [06-api-reference.md](../docs/tech/06-api-reference.md) §2.10。

## 文档（统一入口）

| 文档 | 内容 |
|---|---|
| [docs/tech/README.md](../docs/tech/README.md) | 技术文档总入口 |
| [docs/tech/04-frontend.md](../docs/tech/04-frontend.md) | 前端工程、路由、API 封装、PDF/翻译/论文库交互、主题 |
| [docs/tech/01-architecture.md](../docs/tech/01-architecture.md) | 总体架构与端到端流程 |
| [docs/tech/06-api-reference.md](../docs/tech/06-api-reference.md) | 浏览器 REST/SSE API 参考 |

"""静态入口与服务健康检查路由。"""

from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse, JSONResponse

from ..context import AppContext

_STATIC_DIR = Path(__file__).resolve().parent.parent / "static"


def build_health_router(ctx: AppContext) -> APIRouter:
    """构造静态工作台首页与健康检查路由。

    参数：
        ctx：应用共享上下文实例。
    """
    router = APIRouter(tags=["health"])

    @router.get("/")
    def index_page() -> FileResponse:
        """返回类 NeoRead 三栏式静态工作台页面。"""
        html_path = _STATIC_DIR / "index.html"
        if not html_path.is_file():
            raise HTTPException(status_code=404, detail="前端页面 index.html 不存在。")
        return FileResponse(html_path, media_type="text/html; charset=utf-8")

    @router.get("/api/health")
    def health() -> JSONResponse:
        """返回服务健康状态；知识库不可用时返回 503 降级状态而不是整体退出。"""
        kb_instance = ctx.kb
        if kb_instance is None:
            return JSONResponse(
                status_code=503,
                content={
                    "status": "degraded",
                    "paper_count": 0,
                    "kb_error": ctx.kb_error,
                },
            )
        # 不持有全局 ctx.lock，直接走轻量 SQLite 计数探针；兼容未实现 count_papers 的测试替身。
        if hasattr(kb_instance, "count_papers"):
            paper_count = int(kb_instance.count_papers())
        else:
            paper_count = len(kb_instance.list_papers())
        return JSONResponse(content={"status": "ok", "paper_count": paper_count})

    return router

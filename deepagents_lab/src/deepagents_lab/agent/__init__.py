"""科研阅读工作台 Agent 数据底座、SQLite 持久化、空间锚定、受控工具与编排服务子包。"""

from .graph import (
    GraphState,
    PlannerCaller,
    ReflectorCaller,
    build_paper_agent_graph,
    create_default_callers_from_env,
    make_vlm_planner,
    make_vlm_reflector,
    run_paper_agent,
)
from .spatial import build_citation_targets, resolve_selection
from .state import (
    COORD_SPACE,
    AgentState,
    CitationHighlight,
    CitationTarget,
    MessageRole,
    Region,
    RunBudget,
    RunStatus,
    SelectionAnchor,
    ToolTrace,
    validate_bbox,
    validate_pdf_page,
)
from .store import AgentStore
from .tools import PaperToolchain, evaluate_safe_expression

__all__ = [
    "COORD_SPACE",
    "AgentState",
    "AgentStore",
    "CitationHighlight",
    "CitationTarget",
    "GraphState",
    "MessageRole",
    "PaperAgentService",
    "PaperToolchain",
    "PlannerCaller",
    "ReflectorCaller",
    "Region",
    "RunBudget",
    "RunStatus",
    "SelectionAnchor",
    "ToolTrace",
    "build_citation_targets",
    "build_paper_agent_graph",
    "create_default_callers_from_env",
    "evaluate_safe_expression",
    "make_vlm_planner",
    "make_vlm_reflector",
    "parse_bbox_arg",
    "resolve_selection",
    "run_paper_agent",
    "validate_bbox",
    "validate_pdf_page",
]


def __getattr__(name: str):
    """按需懒加载 runner 导出项，避免 python -m deepagents_lab.agent.runner 触发 runpy 警告。

    参数：
        name：调用方请求的包属性名。
    """
    if name in ("PaperAgentService", "parse_bbox_arg"):
        from . import runner

        return getattr(runner, name)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")

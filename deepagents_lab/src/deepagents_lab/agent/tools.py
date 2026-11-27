"""面向单篇论文的受控工具集，实现渐进式按需读图、父块展开与安全计算。"""

import ast
import math
import operator
from typing import Any, Callable

from langchain_core.stores import InMemoryStore

from ..answer_context import build_answer_context
from ..mineru import MinerUDocument
from ..visual_search import VisualIndex
from .state import RunBudget, ToolTrace

_MAX_EXPRESSION_LENGTH = 500
_MAX_AST_DEPTH = 30
_MAX_POW_EXPONENT = 100.0
_MAX_RESULT_ABS = 1e100

_BINARY_OPS: dict[type[ast.operator], Callable[[float, float], float]] = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.FloorDiv: operator.floordiv,
    ast.Mod: operator.mod,
}

_UNARY_OPS: dict[type[ast.unaryop], Callable[[float], float]] = {
    ast.UAdd: operator.pos,
    ast.USub: operator.neg,
}


def _safe_round(*args: float) -> float:
    """对数值执行安全四舍五入，仅允许 1 或 2 个参数。

    参数：
        args：1 个参数时为 `(value,)`；2 个参数时为 `(value, ndigits)`，其中 `ndigits` 须为整数。
    """
    if len(args) == 1:
        return float(round(args[0]))
    if len(args) == 2:
        ndigits = args[1]
        if not float(ndigits).is_integer():
            raise ValueError("round 的小数位数参数必须为整数。")
        return float(round(args[0], int(ndigits)))
    raise ValueError("round 仅接受 1 或 2 个参数。")


def _safe_min(*args: float) -> float:
    """返回至少一个数值中的最小值。

    参数：
        args：一个或多个参与比较的实数。
    """
    if not args:
        raise ValueError("min 至少需要 1 个参数。")
    return float(min(args))


def _safe_max(*args: float) -> float:
    """返回至少一个数值中的最大值。

    参数：
        args：一个或多个参与比较的实数。
    """
    if not args:
        raise ValueError("max 至少需要 1 个参数。")
    return float(max(args))


def _safe_abs(*args: float) -> float:
    """返回单个实数的绝对值。

    参数：
        args：仅包含 1 个实数的参数元组。
    """
    if len(args) != 1:
        raise ValueError("abs 仅接受 1 个参数。")
    return float(abs(args[0]))


def _safe_sqrt(*args: float) -> float:
    """返回非负实数的平方根。

    参数：
        args：仅包含 1 个非负实数的参数元组。
    """
    if len(args) != 1:
        raise ValueError("sqrt 仅接受 1 个参数。")
    return float(math.sqrt(args[0]))


def _safe_log10(*args: float) -> float:
    """返回正实数的常用对数（以 10 为底）。

    参数：
        args：仅包含 1 个正实数的参数元组。
    """
    if len(args) != 1:
        raise ValueError("log10 仅接受 1 个参数。")
    return float(math.log10(args[0]))


_SAFE_FUNCS: dict[str, Callable[..., float]] = {
    "abs": _safe_abs,
    "round": _safe_round,
    "min": _safe_min,
    "max": _safe_max,
    "sqrt": _safe_sqrt,
    "log10": _safe_log10,
}


def _eval_ast_node(node: ast.AST, depth: int) -> float:
    """按严格白名单递归求值算术 AST 节点，严禁任意代码执行与属性访问。

    参数：
        node：当前待求值的 Python AST 节点。
        depth：当前递归深度（从 0 开始），超过上限时拒绝求值以防 DoS。

    返回：
        有限实数结果（float）。
    """
    if depth > _MAX_AST_DEPTH:
        raise ValueError(f"表达式嵌套深度超过上限 {_MAX_AST_DEPTH}。")

    if isinstance(node, ast.Expression):
        return _eval_ast_node(node.body, depth + 1)

    if isinstance(node, ast.Constant):
        value = node.value
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError(f"仅允许实数字面量，拒绝常量：{value!r}")
        num = float(value)
        if not math.isfinite(num):
            raise ValueError("常量必须为有限实数。")
        return num

    if isinstance(node, ast.UnaryOp):
        op_fn = _UNARY_OPS.get(type(node.op))
        if op_fn is None:
            raise ValueError(f"不支持的一元运算符：{type(node.op).__name__}")
        return float(op_fn(_eval_ast_node(node.operand, depth + 1)))

    if isinstance(node, ast.BinOp):
        left = _eval_ast_node(node.left, depth + 1)
        right = _eval_ast_node(node.right, depth + 1)
        if isinstance(node.op, ast.Pow):
            if abs(right) > _MAX_POW_EXPONENT:
                raise ValueError(f"幂运算指数绝对值超过安全上限 {_MAX_POW_EXPONENT:g}。")
            if left == 0 and right < 0:
                raise ZeroDivisionError("0 的负次幂无定义。")
            if left < 0 and not right.is_integer():
                raise ValueError("负数的非整数次幂不受支持。")
            result = float(math.pow(left, right))
        else:
            op_fn = _BINARY_OPS.get(type(node.op))
            if op_fn is None:
                raise ValueError(f"不支持的二元运算符：{type(node.op).__name__}")
            result = float(op_fn(left, right))
        if not math.isfinite(result) or abs(result) > _MAX_RESULT_ABS:
            raise OverflowError("计算结果超出安全数值范围。")
        return result

    if isinstance(node, ast.Call):
        if not isinstance(node.func, ast.Name):
            raise ValueError("仅允许直接调用白名单数学函数，禁止属性访问或动态调用。")
        if node.keywords:
            raise ValueError("计算器函数不支持关键字参数。")
        func = _SAFE_FUNCS.get(node.func.id)
        if func is None:
            raise ValueError(f"不允许调用函数：{node.func.id!r}")
        eval_args = [_eval_ast_node(arg, depth + 1) for arg in node.args]
        result = float(func(*eval_args))
        if not math.isfinite(result) or abs(result) > _MAX_RESULT_ABS:
            raise OverflowError("计算结果超出安全数值范围。")
        return result

    raise ValueError(f"不允许的表达式语法：{type(node).__name__}")


def evaluate_safe_expression(expression: str) -> float:
    """使用 AST 白名单安全计算数学表达式。

    支持四则运算（`+`、`-`、`*`、`/`、`//`）、取模（`%`）、受限幂运算（`**`）、
    一元正负号，以及 `abs`、`round`、`min`、`max`、`sqrt`、`log10`。

    参数：
        expression：待求值的数学表达式字符串。

    返回：
        有限实数结果（float）。
    """
    if not isinstance(expression, str) or not expression.strip():
        raise ValueError("计算表达式不能为空。")
    text = expression.strip()
    if len(text) > _MAX_EXPRESSION_LENGTH:
        raise ValueError(f"表达式长度超过上限 {_MAX_EXPRESSION_LENGTH}。")
    try:
        tree = ast.parse(text, mode="eval")
    except SyntaxError as exc:
        raise ValueError(f"表达式语法错误：{exc.msg}") from None
    return _eval_ast_node(tree, 0)


class PaperToolchain:
    """封装单篇论文的检索、渐进式读图、父块展开与安全计算工具，并受预算护栏约束。"""

    def __init__(
        self,
        document: MinerUDocument,
        visual_index: VisualIndex,
        parents: InMemoryStore | None = None,
        budget: RunBudget | None = None,
    ) -> None:
        """初始化单篇论文的受控工具链与预算计数器。

        参数：
            document：当前论文的 MinerU 文档对象。
            visual_index：同篇论文的统一混合/BM25 视觉与文本检索索引。
            parents：正文父块存储；省略时默认使用 `visual_index.parents`。
            budget：单轮执行预算配置；省略时使用默认 `RunBudget()`。
        """
        self.document = document
        self.visual_index = visual_index
        self.parents = parents if parents is not None else visual_index.parents
        self.budget = budget if budget is not None else RunBudget()
        self._traces: list[ToolTrace] = []
        self._tool_calls_used = 0
        self._images_used = 0
        self._inspected_images: dict[str, dict[str, Any]] = {}

    @property
    def traces(self) -> list[ToolTrace]:
        """返回当前工具链累计的工具调用轨迹副本。"""
        return list(self._traces)

    @property
    def tool_calls_used(self) -> int:
        """返回已消耗的工具调用次数。"""
        return self._tool_calls_used

    @property
    def remaining_tool_calls(self) -> int:
        """返回剩余可用的工具调用次数。"""
        return max(0, self.budget.max_tool_calls - self._tool_calls_used)

    @property
    def images_used(self) -> int:
        """返回本轮已实际加载的不同对象裁图数量。"""
        return self._images_used

    @property
    def remaining_images(self) -> int:
        """返回剩余可加载的对象裁图预算额度。"""
        return max(0, self.budget.max_images - self._images_used)

    def _consume_tool_call(self, tool_name: str, args: dict[str, Any]) -> str | None:
        """扣减一次工具调用额度；超限时记录失败轨迹并返回错误信息。

        参数：
            tool_name：本次调用的工具名称。
            args：本次调用的结构化参数摘要。
        """
        if self._tool_calls_used >= self.budget.max_tool_calls:
            error = f"工具调用次数已达预算上限（max_tool_calls={self.budget.max_tool_calls}）。"
            self._record_trace(tool_name, args, summary=error, ok=False, error=error)
            return error
        self._tool_calls_used += 1
        return None

    def _record_trace(
        self,
        tool_name: str,
        args: dict[str, Any],
        *,
        summary: str,
        ok: bool = True,
        error: str | None = None,
    ) -> ToolTrace:
        """记录单次工具调用的结构化摘要轨迹。

        参数：
            tool_name：工具名称。
            args：本次工具调用参数。
            summary：面向编排器与诊断输出的结果摘要。
            ok：本次调用是否成功。
            error：失败时的错误说明，成功时为 None。
        """
        trace = ToolTrace(
            tool_name=tool_name,
            args=args,
            summary=summary,
            ok=ok,
            error=error,
        )
        self._traces.append(trace)
        return trace

    def search_paper(
        self,
        query: str,
        *,
        k: int = 10,
        top_k: int = 6,
        bm25_query: str | None = None,
    ) -> dict[str, Any]:
        """检索论文正文与关联对象摘要，默认不加载任何裁图以实现渐进式按需读图。

        参数：
            query：自然语言检索查询。
            k：各召回通道的候选数量上限，必须为正整数，默认 10。
            top_k：全局入选证据数上限，必须为正整数，默认 6。
            bm25_query：可选的 BM25 专用关键词查询（如英文论文中的英文核心术语与图表编号）。

        返回：
            包含 `ok`、`query`、`evidence`、`parent_contexts`、`available_objects` 与
            `sent_images`（默认为空列表）的结构化结果字典。
        """
        cleaned_bm25 = bm25_query.strip() if isinstance(bm25_query, str) and bm25_query.strip() else None
        args: dict[str, Any] = {"query": query, "k": k, "top_k": top_k}
        if cleaned_bm25 is not None:
            args["bm25_query"] = cleaned_bm25
        budget_err = self._consume_tool_call("search_paper", args)
        if budget_err is not None:
            return {
                "ok": False,
                "error": budget_err,
                "query": query,
                "evidence": [],
                "parent_contexts": [],
                "available_objects": [],
                "sent_images": [],
            }
        if not isinstance(query, str) or not query.strip() or k < 1 or top_k < 1:
            error = "query 不能为空，且 k 与 top_k 必须为正整数。"
            self._record_trace("search_paper", args, summary=error, ok=False, error=error)
            return {
                "ok": False,
                "error": error,
                "query": query,
                "evidence": [],
                "parent_contexts": [],
                "available_objects": [],
                "sent_images": [],
            }

        hits = self.visual_index.search(query, k=k, bm25_query=cleaned_bm25)
        # 显式传入 image_kinds=() 与 max_images=0，确保检索阶段绝不无脑加载官方裁图。
        context = build_answer_context(
            hits,
            self.parents,
            expand_parent=self.parents is not None,
            visual_index=self.visual_index,
            image_kinds=(),
            top_k=top_k,
            max_parents=self.budget.max_parents,
            max_images=0,
        )

        available_objects: list[dict[str, Any]] = []
        seen_object_ids: set[str] = set()

        def _collect_object(obj: dict[str, Any], source_label: str) -> None:
            """收集可供按需看图的图/表/公式元数据摘要并去重。

            参数：
                obj：证据项或父块关联对象字典。
                source_label：来源标记（`"evidence"` 或 `"parent_related"`）。
            """
            oid = obj.get("object_id") or obj.get("child_id")
            kind = obj.get("kind")
            if not oid or kind not in ("figure", "table", "formula") or oid in seen_object_ids:
                return
            seen_object_ids.add(oid)
            available_objects.append({
                "object_id": oid,
                "kind": kind,
                "pdf_pages": list(obj.get("pdf_pages") or []),
                "source_block_id": obj.get("source_block_id"),
                "caption_text": obj.get("caption_text", ""),
                "source": source_label,
                "already_inspected": oid in self._inspected_images,
            })

        for item in context["evidence"]:
            _collect_object(item, "evidence")
        for parent in context["parent_contexts"]:
            for obj in parent.get("related_objects", []):
                _collect_object(obj, "parent_related")

        summary = (
            f"命中 {len(context['evidence'])} 条证据、"
            f"{len(context['parent_contexts'])} 个父块、"
            f"{len(available_objects)} 个可按需查看的对象（未加载裁图）。"
        )
        self._record_trace("search_paper", args, summary=summary, ok=True)
        return {
            "ok": True,
            "query": query,
            "evidence": context["evidence"],
            "parent_contexts": context["parent_contexts"],
            "available_objects": available_objects,
            "sent_images": [],
        }

    def inspect_visual(self, object_ids: list[str]) -> dict[str, Any]:
        """按需加载指定图/表/公式的官方裁图路径，严格受 max_images 预算约束且自动去重。

        参数：
            object_ids：待查看的对象 ID 列表（如 `paper:figure:p3-b12`）。

        返回：
            包含 `ok`、`inspected`、`reused_ids`、`skipped_budget`、`missing_ids`、
            `images_used` 和 `remaining_images` 的结构化字典。
        """
        args = {"object_ids": list(object_ids)}
        budget_err = self._consume_tool_call("inspect_visual", args)
        if budget_err is not None:
            return {
                "ok": False,
                "error": budget_err,
                "inspected": [],
                "reused_ids": [],
                "skipped_budget": list(object_ids),
                "missing_ids": [],
                "images_used": self._images_used,
                "remaining_images": self.remaining_images,
            }

        inspected: list[dict[str, Any]] = []
        reused_ids: list[str] = []
        skipped_budget: list[str] = []
        missing_ids: list[str] = []
        seen_in_call: set[str] = set()

        for oid in object_ids:
            if not isinstance(oid, str) or not oid.strip():
                continue
            if oid in seen_in_call:
                continue
            seen_in_call.add(oid)

            # 已查看过的对象直接复用缓存记录，不重复扣减图片预算。
            if oid in self._inspected_images:
                cached = dict(self._inspected_images[oid])
                cached["reused"] = True
                inspected.append(cached)
                reused_ids.append(oid)
                continue

            if self.remaining_images <= 0:
                skipped_budget.append(oid)
                continue

            try:
                resolved = self.visual_index.resolve(oid, include_image=True)
            except KeyError:
                missing_ids.append(oid)
                continue

            image_info = resolved.get("image")
            image_path = image_info.get("path") if isinstance(image_info, dict) else None
            record = {
                **resolved,
                "object_id": oid,
                "image_path": image_path,
                "reused": False,
            }
            if image_path:
                self._images_used += 1
                self._inspected_images[oid] = dict(record)
            inspected.append(record)

        summary = (
            f"本次返回 {len(inspected)} 个对象（复用 {len(reused_ids)} 个，"
            f"超预算跳过 {len(skipped_budget)} 个，缺失 {len(missing_ids)} 个），"
            f"剩余读图预算 {self.remaining_images}/{self.budget.max_images}。"
        )
        self._record_trace("inspect_visual", args, summary=summary, ok=True)
        return {
            "ok": True,
            "inspected": inspected,
            "reused_ids": reused_ids,
            "skipped_budget": skipped_budget,
            "missing_ids": missing_ids,
            "images_used": self._images_used,
            "remaining_images": self.remaining_images,
        }

    def read_parent_context(self, parent_ids: list[str]) -> dict[str, Any]:
        """按需展开指定父块的完整正文及其挂载的图表/公式对象 ID 列表。

        参数：
            parent_ids：待读取的父块 ID 列表（如 `paper:parent:1`）。

        返回：
            包含 `ok`、`parents`（父块详情列表）和 `missing_ids` 的结构化字典。
        """
        args = {"parent_ids": list(parent_ids)}
        budget_err = self._consume_tool_call("read_parent_context", args)
        if budget_err is not None:
            return {
                "ok": False,
                "error": budget_err,
                "parents": [],
                "missing_ids": list(parent_ids),
            }
        if self.parents is None:
            error = "当前工具链未配置父块存储。"
            self._record_trace("read_parent_context", args, summary=error, ok=False, error=error)
            return {
                "ok": False,
                "error": error,
                "parents": [],
                "missing_ids": list(parent_ids),
            }

        unique_ids: list[str] = []
        seen: set[str] = set()
        for pid in parent_ids:
            if isinstance(pid, str) and pid.strip() and pid not in seen:
                seen.add(pid)
                unique_ids.append(pid)

        docs = self.parents.mget(unique_ids) if unique_ids else []
        parents_out: list[dict[str, Any]] = []
        missing_ids: list[str] = []
        for pid, doc in zip(unique_ids, docs, strict=True):
            if doc is None:
                missing_ids.append(pid)
                continue
            parents_out.append({
                "parent_id": pid,
                "section": doc.metadata.get("section", ""),
                "pdf_pages": list(doc.metadata.get("pdf_pages", [])),
                "source_block_ids": list(doc.metadata.get("source_block_ids", [])),
                "object_child_ids": list(doc.metadata.get("object_child_ids", [])),
                "text": doc.page_content,
            })

        summary = f"展开 {len(parents_out)} 个父块，缺失 {len(missing_ids)} 个。"
        self._record_trace("read_parent_context", args, summary=summary, ok=True)
        return {
            "ok": True,
            "parents": parents_out,
            "missing_ids": missing_ids,
        }

    def safe_calculate(self, expression: str) -> dict[str, Any]:
        """使用 AST 白名单确定性计算数学表达式，拒绝任意代码执行与危险语法。

        参数：
            expression：待计算的数学表达式字符串（如 `"(92.4 - 88.1) / 88.1 * 100"`）。

        返回：
            包含 `ok`、`expression`、`result`（成功时为 float，失败时为 None）与 `error` 的字典。
        """
        args = {"expression": expression}
        budget_err = self._consume_tool_call("safe_calculate", args)
        if budget_err is not None:
            return {
                "ok": False,
                "expression": expression,
                "result": None,
                "error": budget_err,
            }
        try:
            value = evaluate_safe_expression(expression)
        except (ValueError, ZeroDivisionError, OverflowError, TypeError) as exc:
            error = str(exc)
            self._record_trace("safe_calculate", args, summary=f"计算被拦截或失败：{error}", ok=False, error=error)
            return {
                "ok": False,
                "expression": expression,
                "result": None,
                "error": error,
            }

        summary = f"{expression} = {value:g}"
        self._record_trace("safe_calculate", args, summary=summary, ok=True)
        return {
            "ok": True,
            "expression": expression,
            "result": value,
            "error": None,
        }

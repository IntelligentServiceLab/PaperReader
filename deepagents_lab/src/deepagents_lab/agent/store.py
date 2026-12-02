"""基于标准库 sqlite3 的文档标签、会话、消息与运行轨迹持久化存储。"""

from datetime import datetime, timezone
import json
from pathlib import Path
import sqlite3
from typing import Any, Literal
import uuid

from .state import COORD_SPACE, MessageRole, Region

_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS threads (
    thread_id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL,
    annotation_id TEXT UNIQUE,
    title TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS annotations (
    annotation_id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL,
    thread_id TEXT NOT NULL UNIQUE,
    pdf_page INTEGER NOT NULL CHECK(pdf_page >= 1),
    bbox_json TEXT NOT NULL,
    coord_space TEXT NOT NULL,
    selected_text TEXT NOT NULL DEFAULT '',
    anchor_block_ids_json TEXT NOT NULL DEFAULT '[]',
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    FOREIGN KEY (thread_id) REFERENCES threads(thread_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS runs (
    run_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('running', 'completed', 'failed', 'interrupted')),
    question TEXT NOT NULL,
    resolved_question TEXT NOT NULL DEFAULT '',
    trace_json TEXT NOT NULL DEFAULT '[]',
    sent_images_json TEXT NOT NULL DEFAULT '[]',
    usage_json TEXT NOT NULL DEFAULT '{}',
    error TEXT,
    created_at TEXT NOT NULL,
    finished_at TEXT,
    FOREIGN KEY (thread_id) REFERENCES threads(thread_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS messages (
    message_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    run_id TEXT,
    role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
    content TEXT NOT NULL,
    citation_targets_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    FOREIGN KEY (thread_id) REFERENCES threads(thread_id) ON DELETE CASCADE,
    FOREIGN KEY (run_id) REFERENCES runs(run_id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS thread_epochs (
    thread_id TEXT PRIMARY KEY,
    epoch_index INTEGER NOT NULL DEFAULT 1,
    state_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL,
    FOREIGN KEY (thread_id) REFERENCES threads(thread_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS ingest_jobs (
    job_id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'completed', 'failed')),
    stage TEXT NOT NULL DEFAULT 'queued',
    progress INTEGER NOT NULL DEFAULT 0,
    mineru_dir TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_annotations_paper_page
    ON annotations (paper_id, pdf_page, created_at);
CREATE INDEX IF NOT EXISTS idx_threads_paper_updated
    ON threads (paper_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_messages_thread
    ON messages (thread_id);
CREATE INDEX IF NOT EXISTS idx_runs_thread
    ON runs (thread_id);
CREATE INDEX IF NOT EXISTS idx_ingest_jobs_paper_updated
    ON ingest_jobs (paper_id, updated_at);
"""


def _utc_now() -> str:
    """生成 ISO-8601 UTC 时间戳字符串。"""
    return datetime.now(timezone.utc).isoformat()


def _new_id(prefix: str) -> str:
    """生成带语义前缀的唯一标识字符串。

    参数：
        prefix：标识前缀（如 `ann`、`thr`、`msg`、`run`）。
    """
    return f"{prefix}_{uuid.uuid4().hex[:12]}"


def _dump_json(value: Any) -> str:
    """将结构化对象序列化为 UTF-8 友好的 JSON 字符串。

    参数：
        value：待序列化的字典、列表或基础 JSON 值。
    """
    return json.dumps(value, ensure_ascii=False)


def _row_to_annotation(row: sqlite3.Row) -> dict[str, Any]:
    """将 annotations 表的一行转换为结构化字典。

    参数：
        row：sqlite3.Row 查询结果行。
    """
    bbox = json.loads(row["bbox_json"])
    return {
        "annotation_id": row["annotation_id"],
        "paper_id": row["paper_id"],
        "thread_id": row["thread_id"],
        "pdf_page": row["pdf_page"],
        "bbox": bbox,
        "coord_space": row["coord_space"],
        "selected_text": row["selected_text"],
        "anchor_block_ids": json.loads(row["anchor_block_ids_json"]),
        "note": row["note"],
        "created_at": row["created_at"],
    }


def _row_to_thread(row: sqlite3.Row) -> dict[str, Any]:
    """将 threads 表的一行转换为结构化字典。

    参数：
        row：sqlite3.Row 查询结果行。
    """
    return {
        "thread_id": row["thread_id"],
        "paper_id": row["paper_id"],
        "annotation_id": row["annotation_id"],
        "title": row["title"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _row_to_message(row: sqlite3.Row) -> dict[str, Any]:
    """将 messages 表的一行转换为结构化字典。

    参数：
        row：sqlite3.Row 查询结果行。
    """
    return {
        "message_id": row["message_id"],
        "thread_id": row["thread_id"],
        "run_id": row["run_id"],
        "role": row["role"],
        "content": row["content"],
        "citation_targets": json.loads(row["citation_targets_json"]),
        "created_at": row["created_at"],
    }


def _row_to_run(row: sqlite3.Row) -> dict[str, Any]:
    """将 runs 表的一行转换为结构化字典。

    参数：
        row：sqlite3.Row 查询结果行。
    """
    keys = row.keys()
    raw_usage = row["usage_json"] if "usage_json" in keys and row["usage_json"] else "{}"
    return {
        "run_id": row["run_id"],
        "thread_id": row["thread_id"],
        "status": row["status"],
        "question": row["question"],
        "resolved_question": row["resolved_question"],
        "trace": json.loads(row["trace_json"]),
        "sent_images": json.loads(row["sent_images_json"]),
        "usage": json.loads(raw_usage),
        "error": row["error"],
        "created_at": row["created_at"],
        "finished_at": row["finished_at"],
    }


class AgentStore:
    """负责文档标签、会话、消息与运行状态机的 SQLite 持久化存储。"""

    def __init__(self, db_path: Path | str) -> None:
        """打开或初始化 SQLite 数据库，开启外键约束与 WAL 日志模式。

        参数：
            db_path：SQLite 数据库文件路径，或 `":memory:"` 内存数据库标识；
                非内存路径时若父目录不存在会自动创建。
        """
        self.db_path = str(db_path)
        if self.db_path != ":memory:":
            path = Path(self.db_path).resolve()
            path.parent.mkdir(parents=True, exist_ok=True)
            self.db_path = str(path)
        self._conn = sqlite3.connect(self.db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA foreign_keys = ON")
        if self.db_path != ":memory:":
            self._conn.execute("PRAGMA journal_mode = WAL")
        self._conn.executescript(_SCHEMA_SQL)
        self._migrate_schema()
        self._conn.commit()

    def _migrate_schema(self) -> None:
        """检查并平滑迁移旧版 SQLite 表结构，补充缺失的扩展列。"""
        run_cols = {
            row["name"]
            for row in self._conn.execute("PRAGMA table_info(runs)").fetchall()
        }
        if "usage_json" not in run_cols:
            self._conn.execute(
                "ALTER TABLE runs ADD COLUMN usage_json TEXT NOT NULL DEFAULT '{}'"
            )

    def close(self) -> None:
        """关闭底层 SQLite 连接，释放文件句柄。"""
        self._conn.close()

    def __enter__(self) -> "AgentStore":
        """进入上下文管理器并返回当前存储实例。"""
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        """退出上下文管理器时自动关闭数据库连接；参数为标准异常三元组。"""
        self.close()

    def _require_thread(self, thread_id: str) -> sqlite3.Row:
        """校验会话是否存在并返回对应数据库行。

        参数：
            thread_id：目标会话 ID。
        """
        row = self._conn.execute(
            "SELECT * FROM threads WHERE thread_id = ?", (thread_id,)
        ).fetchone()
        if row is None:
            raise KeyError(f"未找到会话：{thread_id}")
        return row

    def create_annotation_thread(
        self,
        *,
        paper_id: str,
        region: Region,
        selected_text: str = "",
        anchor_block_ids: list[str] | None = None,
        note: str = "",
        title: str | None = None,
        annotation_id: str | None = None,
        thread_id: str | None = None,
    ) -> dict[str, Any]:
        """原子创建钉在文档指定选区上的标签及其 1:1 绑定的会话。

        参数：
            paper_id：所属论文标识，必须为非空字符串。
            region：选区归一化坐标对象，使用 1-based `pdf_page` 和 `norm_1000_top_left` 坐标系。
            selected_text：用户划选的原文摘录，默认空串。
            anchor_block_ids：选区空间解析命中的原始块 ID 列表，默认空列表。
            note：用户附加笔记，默认空串。
            title：可选会话标题；省略时基于选区文本或页码生成默认标题。
            annotation_id：可选自定义标签 ID；省略时自动生成唯一 ID。
            thread_id：可选自定义会话 ID；省略时自动生成唯一 ID。

        返回：
            包含 `annotation_id`、`thread_id`、`annotation` 和 `thread` 的字典。
        """
        if not isinstance(paper_id, str) or not paper_id.strip():
            raise ValueError("paper_id 必须为非空字符串。")
        if not isinstance(region, Region):
            raise TypeError("region 必须是 Region 实例。")
        if region.coord_space != COORD_SPACE:
            raise ValueError(f"region.coord_space 必须为 {COORD_SPACE!r}。")

        ann_id = annotation_id or _new_id("ann")
        thr_id = thread_id or _new_id("thr")
        now = _utc_now()
        block_ids = list(anchor_block_ids or [])
        resolved_title = (
            title.strip()
            if isinstance(title, str) and title.strip()
            else (selected_text.strip()[:40] or f"第 {region.pdf_page} 页选区")
        )

        with self._conn:
            self._conn.execute(
                """
                INSERT INTO threads (thread_id, paper_id, annotation_id, title, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (thr_id, paper_id, ann_id, resolved_title, now, now),
            )
            self._conn.execute(
                """
                INSERT INTO annotations (
                    annotation_id, paper_id, thread_id, pdf_page, bbox_json,
                    coord_space, selected_text, anchor_block_ids_json, note, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    ann_id,
                    paper_id,
                    thr_id,
                    region.pdf_page,
                    _dump_json(list(region.bbox)),
                    region.coord_space,
                    selected_text,
                    _dump_json(block_ids),
                    note,
                    now,
                ),
            )

        ann_row = self._conn.execute(
            "SELECT * FROM annotations WHERE annotation_id = ?", (ann_id,)
        ).fetchone()
        thr_row = self._conn.execute(
            "SELECT * FROM threads WHERE thread_id = ?", (thr_id,)
        ).fetchone()
        return {
            "annotation_id": ann_id,
            "thread_id": thr_id,
            "annotation": _row_to_annotation(ann_row),
            "thread": _row_to_thread(thr_row),
        }

    def create_thread(
        self,
        paper_id: str,
        title: str | None = None,
        *,
        thread_id: str | None = None,
    ) -> dict[str, Any]:
        """创建不绑定文档选区的全篇自由问答会话。

        参数：
            paper_id：所属论文标识，必须为非空字符串。
            title：可选会话标题；省略时默认使用空串。
            thread_id：可选自定义会话 ID；省略时自动生成唯一 ID。

        返回：
            新创建的会话字典。
        """
        if not isinstance(paper_id, str) or not paper_id.strip():
            raise ValueError("paper_id 必须为非空字符串。")
        thr_id = thread_id or _new_id("thr")
        now = _utc_now()
        resolved_title = title.strip() if isinstance(title, str) else ""
        with self._conn:
            self._conn.execute(
                """
                INSERT INTO threads (thread_id, paper_id, annotation_id, title, created_at, updated_at)
                VALUES (?, ?, NULL, ?, ?, ?)
                """,
                (thr_id, paper_id, resolved_title, now, now),
            )
        row = self._conn.execute(
            "SELECT * FROM threads WHERE thread_id = ?", (thr_id,)
        ).fetchone()
        return _row_to_thread(row)

    def list_annotations(self, paper_id: str) -> list[dict[str, Any]]:
        """按论文列出全部持久化标签（按页码升序、创建时间升序排列）。

        参数：
            paper_id：论文标识。
        """
        rows = self._conn.execute(
            """
            SELECT * FROM annotations
            WHERE paper_id = ?
            ORDER BY pdf_page ASC, created_at ASC, rowid ASC
            """,
            (paper_id,),
        ).fetchall()
        return [_row_to_annotation(row) for row in rows]

    def open_annotation(self, annotation_id: str) -> dict[str, Any]:
        """恢复指定标签、其绑定的唯一会话、完整有序历史消息及最近一次运行状态。

        本方法只做状态恢复，绝不新建会话，也不会自动重跑回答。

        参数：
            annotation_id：目标标签 ID。

        返回：
            包含 `annotation`、`thread_id`、`thread`、`messages` 和 `latest_run` 的字典。
        """
        ann_row = self._conn.execute(
            "SELECT * FROM annotations WHERE annotation_id = ?", (annotation_id,)
        ).fetchone()
        if ann_row is None:
            raise KeyError(f"未找到标签：{annotation_id}")
        annotation = _row_to_annotation(ann_row)
        thr_id = annotation["thread_id"]
        thr_row = self._require_thread(thr_id)
        messages = self.get_thread_history(thr_id)
        latest_run = self.get_latest_run(thr_id)
        return {
            "annotation": annotation,
            "thread_id": thr_id,
            "thread": _row_to_thread(thr_row),
            "messages": messages,
            "latest_run": latest_run,
        }

    def delete_annotation(self, annotation_id: str) -> dict[str, Any]:
        """删除指定标签及其 1:1 绑定的会话（级联清理消息、运行轨迹与纪元状态）。

        参数：
            annotation_id：目标标签 ID。

        返回：
            包含 `deleted`、`annotation_id`、`thread_id` 与 `paper_id` 的确认字典。
        """
        ann_row = self._conn.execute(
            "SELECT annotation_id, thread_id, paper_id FROM annotations WHERE annotation_id = ?",
            (annotation_id,),
        ).fetchone()
        if ann_row is None:
            raise KeyError(f"未找到标签：{annotation_id}")
        thr_id = str(ann_row["thread_id"])
        paper_id = str(ann_row["paper_id"])
        with self._conn:
            # threads 删除会通过 ON DELETE CASCADE 级联清理 annotations / messages / runs / thread_epochs。
            self._conn.execute("DELETE FROM threads WHERE thread_id = ?", (thr_id,))
        return {
            "deleted": True,
            "annotation_id": annotation_id,
            "thread_id": thr_id,
            "paper_id": paper_id,
        }

    def list_threads(self, paper_id: str | None = None) -> list[dict[str, Any]]:
        """列出全部会话或指定论文的会话，按最近更新时间倒序排列。

        参数：
            paper_id：可选论文标识；为 None 时返回库内全部会话。
        """
        if paper_id is None:
            rows = self._conn.execute(
                "SELECT * FROM threads ORDER BY updated_at DESC, rowid DESC"
            ).fetchall()
        else:
            rows = self._conn.execute(
                """
                SELECT * FROM threads
                WHERE paper_id = ?
                ORDER BY updated_at DESC, rowid DESC
                """,
                (paper_id,),
            ).fetchall()
        return [_row_to_thread(row) for row in rows]

    def get_thread_history(self, thread_id: str) -> list[dict[str, Any]]:
        """按写入顺序返回指定会话的完整历史消息（含每条消息的引用回指坐标）。

        参数：
            thread_id：目标会话 ID。
        """
        self._require_thread(thread_id)
        rows = self._conn.execute(
            """
            SELECT * FROM messages
            WHERE thread_id = ?
            ORDER BY rowid ASC
            """,
            (thread_id,),
        ).fetchall()
        return [_row_to_message(row) for row in rows]

    def append_message(
        self,
        thread_id: str,
        role: MessageRole,
        content: str,
        *,
        run_id: str | None = None,
        citation_targets: dict[str, Any] | None = None,
        message_id: str | None = None,
    ) -> dict[str, Any]:
        """向指定会话追加一条用户或助手消息，并同步更新会话的 updated_at。

        参数：
            thread_id：所属会话 ID。
            role：消息角色，仅允许 `"user"` 或 `"assistant"`。
            content：消息正文内容。
            run_id：可选关联的运行轮次 ID。
            citation_targets：可选引用回指高亮字典（键为 `E1`/`R1` 等引用编号），默认空字典。
            message_id：可选自定义消息 ID；省略时自动生成唯一 ID。

        返回：
            已落盘的消息字典。
        """
        if role not in ("user", "assistant"):
            raise ValueError(f"不支持的消息角色：{role!r}，仅允许 'user' 或 'assistant'。")
        self._require_thread(thread_id)
        msg_id = message_id or _new_id("msg")
        now = _utc_now()
        targets = dict(citation_targets or {})
        with self._conn:
            self._conn.execute(
                """
                INSERT INTO messages (
                    message_id, thread_id, run_id, role, content, citation_targets_json, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (msg_id, thread_id, run_id, role, content, _dump_json(targets), now),
            )
            self._conn.execute(
                "UPDATE threads SET updated_at = ? WHERE thread_id = ?",
                (now, thread_id),
            )
        row = self._conn.execute(
            "SELECT * FROM messages WHERE message_id = ?", (msg_id,)
        ).fetchone()
        return _row_to_message(row)

    def start_run(
        self,
        thread_id: str,
        question: str,
        *,
        resolved_question: str = "",
        run_id: str | None = None,
    ) -> dict[str, Any]:
        """创建一条状态为 `running` 的问答运行记录。

        参数：
            thread_id：所属会话 ID。
            question：用户原始提问文本。
            resolved_question：指代消解后的检索问题文本，默认空串（可在 finish_run 更新）。
            run_id：可选自定义运行 ID；省略时自动生成唯一 ID。

        返回：
            新创建的运行记录字典。
        """
        self._require_thread(thread_id)
        rid = run_id or _new_id("run")
        now = _utc_now()
        with self._conn:
            self._conn.execute(
                """
                INSERT INTO runs (
                    run_id, thread_id, status, question, resolved_question,
                    trace_json, sent_images_json, usage_json, error, created_at, finished_at
                )
                VALUES (?, ?, 'running', ?, ?, '[]', '[]', '{}', NULL, ?, NULL)
                """,
                (rid, thread_id, question, resolved_question, now),
            )
            self._conn.execute(
                "UPDATE threads SET updated_at = ? WHERE thread_id = ?",
                (now, thread_id),
            )
        row = self._conn.execute(
            "SELECT * FROM runs WHERE run_id = ?", (rid,)
        ).fetchone()
        return _row_to_run(row)

    def finish_run(
        self,
        run_id: str,
        *,
        status: Literal["completed", "failed"] = "completed",
        resolved_question: str | None = None,
        trace: list[dict[str, Any]] | None = None,
        sent_images: list[dict[str, Any]] | None = None,
        usage: dict[str, Any] | None = None,
        error: str | None = None,
    ) -> dict[str, Any]:
        """将运行记录标记为 `completed` 或 `failed`，并落盘执行轨迹、送图清单与用量统计。

        参数：
            run_id：待结束的运行 ID。
            status：终态，仅允许 `"completed"` 或 `"failed"`，默认 `"completed"`。
            resolved_question：可选指代消解后的问题；为 None 时保留原值。
            trace：可选工具调用轨迹列表；为 None 时保留原值。
            sent_images：可选实际发送给多模态模型的裁图清单；为 None 时保留原值。
            usage：可选单轮耗时与 Token/调用统计字典；为 None 时保留原值。
            error：失败时的错误摘要；为 None 时清空或保持 None。

        返回：
            更新后的运行记录字典。
        """
        if status not in ("completed", "failed"):
            raise ValueError(f"finish_run 仅支持 'completed' 或 'failed' 状态：{status!r}")
        existing = self._conn.execute(
            "SELECT * FROM runs WHERE run_id = ?", (run_id,)
        ).fetchone()
        if existing is None:
            raise KeyError(f"未找到运行记录：{run_id}")
        if existing["status"] != "running":
            raise ValueError(
                f"运行记录 {run_id} 当前状态为 {existing['status']!r}，无法再执行 finish_run。"
            )
        now = _utc_now()
        new_resolved = (
            resolved_question if resolved_question is not None else existing["resolved_question"]
        )
        new_trace_json = _dump_json(trace) if trace is not None else existing["trace_json"]
        new_images_json = (
            _dump_json(sent_images) if sent_images is not None else existing["sent_images_json"]
        )
        existing_usage = existing["usage_json"] if "usage_json" in existing.keys() else "{}"
        new_usage_json = _dump_json(usage) if usage is not None else existing_usage
        with self._conn:
            self._conn.execute(
                """
                UPDATE runs
                SET status = ?, resolved_question = ?, trace_json = ?,
                    sent_images_json = ?, usage_json = ?, error = ?, finished_at = ?
                WHERE run_id = ?
                """,
                (
                    status,
                    new_resolved,
                    new_trace_json,
                    new_images_json,
                    new_usage_json,
                    error,
                    now,
                    run_id,
                ),
            )
            self._conn.execute(
                "UPDATE threads SET updated_at = ? WHERE thread_id = ?",
                (now, existing["thread_id"]),
            )
        row = self._conn.execute(
            "SELECT * FROM runs WHERE run_id = ?", (run_id,)
        ).fetchone()
        return _row_to_run(row)

    def interrupt_run(self, run_id: str, *, error: str | None = None) -> dict[str, Any]:
        """显式将遗留的 `running` 轮次标记为 `interrupted`，不冒充完成也不自动重跑。

        参数：
            run_id：待标记中断的运行 ID。
            error：可选中断原因说明；省略时默认为 `"run interrupted"`。

        返回：
            更新后的运行记录字典。
        """
        existing = self._conn.execute(
            "SELECT * FROM runs WHERE run_id = ?", (run_id,)
        ).fetchone()
        if existing is None:
            raise KeyError(f"未找到运行记录：{run_id}")
        if existing["status"] != "running":
            raise ValueError(
                f"仅处于 'running' 状态的轮次可标记为 'interrupted'，当前状态：{existing['status']!r}"
            )
        now = _utc_now()
        reason = error if error is not None else "run interrupted"
        with self._conn:
            self._conn.execute(
                """
                UPDATE runs
                SET status = 'interrupted', error = ?, finished_at = ?
                WHERE run_id = ?
                """,
                (reason, now, run_id),
            )
            self._conn.execute(
                "UPDATE threads SET updated_at = ? WHERE thread_id = ?",
                (now, existing["thread_id"]),
            )
        row = self._conn.execute(
            "SELECT * FROM runs WHERE run_id = ?", (run_id,)
        ).fetchone()
        return _row_to_run(row)

    def get_run(self, run_id: str) -> dict[str, Any]:
        """按 ID 读取单条运行记录。

        参数：
            run_id：目标运行 ID。
        """
        row = self._conn.execute(
            "SELECT * FROM runs WHERE run_id = ?", (run_id,)
        ).fetchone()
        if row is None:
            raise KeyError(f"未找到运行记录：{run_id}")
        return _row_to_run(row)

    def get_latest_run(self, thread_id: str) -> dict[str, Any] | None:
        """读取指定会话最近一次运行记录；若尚无运行记录则返回 None。

        参数：
            thread_id：目标会话 ID。
        """
        self._require_thread(thread_id)
        row = self._conn.execute(
            """
            SELECT * FROM runs
            WHERE thread_id = ?
            ORDER BY rowid DESC
            LIMIT 1
            """,
            (thread_id,),
        ).fetchone()
        return _row_to_run(row) if row is not None else None

    def get_thread_epoch(self, thread_id: str) -> dict[str, Any] | None:
        """读取指定会话当前活跃的 Append-Only 上下文纪元状态；尚无记录时返回 None。

        参数：
            thread_id：目标会话 ID。
        """
        self._require_thread(thread_id)
        row = self._conn.execute(
            "SELECT epoch_index, state_json, updated_at FROM thread_epochs WHERE thread_id = ?",
            (thread_id,),
        ).fetchone()
        if row is None:
            return None
        parsed = json.loads(row["state_json"] or "{}")
        if not isinstance(parsed, dict):
            return None
        parsed.setdefault("epoch_index", int(row["epoch_index"] or 1))
        parsed["updated_at"] = row["updated_at"]
        return parsed

    def save_thread_epoch(
        self,
        thread_id: str,
        state: dict[str, Any],
        *,
        epoch_index: int | None = None,
    ) -> dict[str, Any]:
        """持久化指定会话的 Append-Only 上下文纪元状态（仅存裁图路径，不存 base64）。

        参数：
            thread_id：目标会话 ID。
            state：纪元状态字典（含消息记录、已见证据映射、单调引用计数与摘要等）。
            epoch_index：可选纪元序号覆盖；省略时取 `state.get("epoch_index", 1)`。

        返回：
            已写入并补充 `updated_at` 的纪元状态副本。
        """
        self._require_thread(thread_id)
        idx = int(epoch_index if epoch_index is not None else state.get("epoch_index", 1))
        now = _utc_now()
        payload = dict(state)
        payload["epoch_index"] = idx
        with self._conn:
            self._conn.execute(
                """
                INSERT INTO thread_epochs (thread_id, epoch_index, state_json, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(thread_id) DO UPDATE SET
                    epoch_index = excluded.epoch_index,
                    state_json = excluded.state_json,
                    updated_at = excluded.updated_at
                """,
                (thread_id, idx, _dump_json(payload), now),
            )
        payload["updated_at"] = now
        return payload

    def clear_thread_epoch(self, thread_id: str) -> None:
        """清除指定会话当前保存的上下文纪元状态。

        参数：
            thread_id：目标会话 ID。
        """
        self._require_thread(thread_id)
        with self._conn:
            self._conn.execute("DELETE FROM thread_epochs WHERE thread_id = ?", (thread_id,))

    # ------------------------------------------------------------------
    # 异步 PDF 解析入库任务表（持久化，服务重启后可追踪与自愈）
    # ------------------------------------------------------------------

    @staticmethod
    def _row_to_ingest_job(row: sqlite3.Row) -> dict[str, Any]:
        """将 `ingest_jobs` 表的一行转换为接口结构化字典。"""
        return {
            "job_id": row["job_id"],
            "paper_id": row["paper_id"],
            "status": row["status"],
            "stage": row["stage"],
            "progress": int(row["progress"] or 0),
            "mineru_dir": row["mineru_dir"],
            "error": row["error"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    def create_ingest_job(
        self,
        job_id: str,
        paper_id: str,
        *,
        mineru_dir: str | None = None,
        status: str = "queued",
        stage: str = "queued",
        progress: int = 0,
    ) -> dict[str, Any]:
        """创建并持久化一条异步解析入库任务记录。

        参数：
            job_id：任务唯一标识（如 `job_xxx`）。
            paper_id：所属论文标识。
            mineru_dir：可选已存在的 MinerU 目录路径。
            status：初始状态，默认 `queued`。
            stage：初始阶段，默认 `queued`。
            progress：初始进度百分比（0–100）。
        """
        now = _utc_now()
        with self._conn:
            self._conn.execute(
                """
                INSERT INTO ingest_jobs (
                    job_id, paper_id, status, stage, progress, mineru_dir, error, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)
                """,
                (job_id, paper_id, status, stage, int(progress), mineru_dir, now, now),
            )
        return {
            "job_id": job_id,
            "paper_id": paper_id,
            "status": status,
            "stage": stage,
            "progress": int(progress),
            "mineru_dir": mineru_dir,
            "error": None,
            "created_at": now,
            "updated_at": now,
        }

    def update_ingest_job(self, job_id: str, **fields: Any) -> dict[str, Any] | None:
        """按字段增量更新持久化任务状态并刷新 `updated_at`。

        参数：
            job_id：目标任务 ID。
            fields：允许更新的列（`status`、`stage`、`progress`、`mineru_dir`、`error`）。
        """
        allowed = {"status", "stage", "progress", "mineru_dir", "error"}
        updates = {k: v for k, v in fields.items() if k in allowed}
        if not updates:
            return self.get_ingest_job(job_id)
        now = _utc_now()
        set_clauses = [f"{col} = ?" for col in updates]
        set_clauses.append("updated_at = ?")
        params = list(updates.values()) + [now, job_id]
        with self._conn:
            cur = self._conn.execute(
                f"UPDATE ingest_jobs SET {', '.join(set_clauses)} WHERE job_id = ?",
                params,
            )
            if cur.rowcount == 0:
                return None
        return self.get_ingest_job(job_id)

    def get_ingest_job(self, job_id: str) -> dict[str, Any] | None:
        """按 `job_id` 查询持久化解析任务，不存在时返回 None。"""
        row = self._conn.execute(
            "SELECT * FROM ingest_jobs WHERE job_id = ?",
            (job_id,),
        ).fetchone()
        return self._row_to_ingest_job(row) if row is not None else None

    def fail_interrupted_ingest_jobs(
        self,
        error: str = "服务重启导致解析任务中断，请重新发起解析。",
    ) -> int:
        """服务启动时将上次进程残留的 `queued`/`running` 任务统一标为 `failed`，防止前端无限卡死。

        参数：
            error：写入中断任务 `error` 字段的中文提示信息。

        返回：
            本次被标记为失败的中断任务数量。
        """
        now = _utc_now()
        with self._conn:
            cur = self._conn.execute(
                """
                UPDATE ingest_jobs
                SET status = 'failed', stage = 'failed', error = ?, updated_at = ?
                WHERE status IN ('queued', 'running')
                """,
                (error, now),
            )
            return int(cur.rowcount or 0)

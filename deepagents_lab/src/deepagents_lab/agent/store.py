"""基于标准库 sqlite3 的文档标签、会话、消息与运行轨迹持久化存储。"""

from datetime import datetime, timezone
import json
from pathlib import Path
import sqlite3
import threading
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
    user_images_json TEXT NOT NULL DEFAULT '[]',
    region_crops_json TEXT NOT NULL DEFAULT '{}',
    region_json TEXT NOT NULL DEFAULT '{}',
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
    warning TEXT,
    abort_reason_code TEXT,
    pending_enrich_count INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ppt_runs (
    run_id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('running', 'completed', 'failed')),
    title TEXT NOT NULL DEFAULT '',
    audience TEXT NOT NULL DEFAULT '学术组会',
    scenes_json TEXT NOT NULL DEFAULT '["general"]',
    rule_version INTEGER NOT NULL DEFAULT 0,
    template_id TEXT,
    pptx_path TEXT,
    script_path TEXT,
    outline_json TEXT NOT NULL DEFAULT '{}',
    check_report_json TEXT NOT NULL DEFAULT '{}',
    user_feedback TEXT NOT NULL DEFAULT '',
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ppt_templates (
    template_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    file_path TEXT NOT NULL,
    slide_width_in REAL NOT NULL DEFAULT 13.333,
    slide_height_in REAL NOT NULL DEFAULT 7.5,
    layout_map_json TEXT NOT NULL DEFAULT '{}',
    theme_palette_json TEXT NOT NULL DEFAULT '{}',
    preview_summary TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ppt_rules (
    rule_id TEXT PRIMARY KEY,
    category TEXT NOT NULL CHECK(category IN ('layout', 'content', 'style', 'visual')),
    tier TEXT NOT NULL DEFAULT 'contextual' CHECK(tier IN ('pinned', 'contextual')),
    scene_tags_json TEXT NOT NULL DEFAULT '["general"]',
    condition TEXT NOT NULL DEFAULT '',
    instruction TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('candidate', 'active', 'rejected', 'deprecated')),
    source TEXT NOT NULL CHECK(source IN ('static_check', 'vlm_critique', 'user_feedback', 'manual')),
    evidence_count INTEGER NOT NULL DEFAULT 1,
    injected_count INTEGER NOT NULL DEFAULT 0,
    static_clean_count INTEGER NOT NULL DEFAULT 0,
    user_helpful_count INTEGER NOT NULL DEFAULT 0,
    user_harmful_count INTEGER NOT NULL DEFAULT 0,
    embedding_json TEXT NOT NULL DEFAULT '[]',
    merged_from_json TEXT NOT NULL DEFAULT '[]',
    source_run_id TEXT,
    supersedes_rule_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ppt_rule_versions (
    version INTEGER PRIMARY KEY AUTOINCREMENT,
    active_rule_ids_json TEXT NOT NULL DEFAULT '[]',
    snapshot_json TEXT NOT NULL DEFAULT '[]',
    change_summary TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ppt_run_injections (
    run_id TEXT NOT NULL,
    rule_id TEXT NOT NULL,
    tier TEXT NOT NULL CHECK(tier IN ('pinned', 'contextual')),
    category TEXT NOT NULL CHECK(category IN ('layout', 'content', 'style', 'visual')),
    injection_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    PRIMARY KEY (run_id, rule_id),
    FOREIGN KEY (run_id) REFERENCES ppt_runs(run_id) ON DELETE CASCADE,
    FOREIGN KEY (rule_id) REFERENCES ppt_rules(rule_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS ppt_rule_outcome_events (
    event_id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    rule_id TEXT NOT NULL,
    event_type TEXT NOT NULL CHECK(event_type IN ('static_clean', 'user_helpful', 'user_harmful')),
    delta INTEGER NOT NULL DEFAULT 1,
    reason TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    UNIQUE (run_id, rule_id, event_type),
    FOREIGN KEY (run_id) REFERENCES ppt_runs(run_id) ON DELETE CASCADE,
    FOREIGN KEY (rule_id) REFERENCES ppt_rules(rule_id) ON DELETE CASCADE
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
CREATE INDEX IF NOT EXISTS idx_ppt_runs_paper_created
    ON ppt_runs (paper_id, created_at);
CREATE INDEX IF NOT EXISTS idx_ppt_rules_status_updated
    ON ppt_rules (status, updated_at);
CREATE INDEX IF NOT EXISTS idx_ppt_run_injections_rule
    ON ppt_run_injections (rule_id);
CREATE INDEX IF NOT EXISTS idx_ppt_outcome_events_rule
    ON ppt_rule_outcome_events (rule_id);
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


def _parse_single_region_meta(item: Any) -> dict[str, Any] | None:
    """校验并规范化单条选区元数据字典；非法时返回 None。"""
    if not isinstance(item, dict) or not item:
        return None
    pdf_page = item.get("pdf_page")
    bbox = item.get("bbox")
    if (
        isinstance(pdf_page, bool)
        or not isinstance(pdf_page, (int, float))
        or int(pdf_page) < 1
        or not isinstance(bbox, (list, tuple))
        or len(bbox) != 4
    ):
        return None
    try:
        bbox_list = [round(float(v), 2) for v in bbox]
    except (TypeError, ValueError):
        return None
    if bbox_list[2] <= bbox_list[0] or bbox_list[3] <= bbox_list[1]:
        return None
    result: dict[str, Any] = {
        "pdf_page": int(pdf_page),
        "bbox": bbox_list,
    }
    raw_idx = item.get("region_index")
    if isinstance(raw_idx, int) and not isinstance(raw_idx, bool) and raw_idx >= 1:
        result["region_index"] = raw_idx
    selected_text = item.get("selected_text")
    if isinstance(selected_text, str) and selected_text.strip():
        result["selected_text"] = selected_text.strip()[:500]
    return result


def _parse_region_meta_list(raw: Any) -> list[dict[str, Any]]:
    """零 DDL 兼容解析 `messages.region_json` 的单对象与多选区数组两种历史格式。"""
    if not raw:
        return []
    try:
        parsed = json.loads(raw) if isinstance(raw, str) else raw
    except (ValueError, TypeError):
        return []
    if isinstance(parsed, dict):
        single = _parse_single_region_meta(parsed)
        return [single] if single is not None else []
    if isinstance(parsed, list):
        items: list[dict[str, Any]] = []
        for entry in parsed:
            single = _parse_single_region_meta(entry)
            if single is not None:
                items.append(single)
        return items
    return []


def _parse_region_meta(raw: Any) -> dict[str, Any] | None:
    """安全解析消息中持久化的选区元数据（返回首项，保持单选区向后兼容）。"""
    items = _parse_region_meta_list(raw)
    return items[0] if items else None


def _row_to_message(row: sqlite3.Row) -> dict[str, Any]:
    """将 messages 表的一行转换为结构化字典。

    参数：
        row：sqlite3.Row 查询结果行。
    """
    keys = row.keys()
    raw_user_images = (
        row["user_images_json"]
        if "user_images_json" in keys and row["user_images_json"]
        else "[]"
    )
    try:
        user_images = json.loads(raw_user_images)
        if not isinstance(user_images, list):
            user_images = []
    except (ValueError, TypeError):
        user_images = []
    raw_region_crops = (
        row["region_crops_json"]
        if "region_crops_json" in keys and row["region_crops_json"]
        else "{}"
    )
    try:
        region_crops = json.loads(raw_region_crops)
        if not isinstance(region_crops, dict):
            region_crops = {}
    except (ValueError, TypeError):
        region_crops = {}
    raw_region_meta = (
        row["region_json"]
        if "region_json" in keys and row["region_json"]
        else "{}"
    )
    regions_meta = _parse_region_meta_list(raw_region_meta)
    region_meta = regions_meta[0] if regions_meta else None
    return {
        "message_id": row["message_id"],
        "thread_id": row["thread_id"],
        "run_id": row["run_id"],
        "role": row["role"],
        "content": row["content"],
        "citation_targets": json.loads(row["citation_targets_json"]),
        "user_images": user_images,
        "region_crops": region_crops,
        "region_meta": region_meta,
        "regions_meta": regions_meta,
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
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(self.db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA foreign_keys = ON")
        self._conn.execute("PRAGMA busy_timeout = 5000")
        if self.db_path != ":memory:":
            self._conn.execute("PRAGMA journal_mode = WAL")
        self._conn.executescript(_SCHEMA_SQL)
        self._migrate_schema()
        self._conn.commit()

    def _migrate_schema(self) -> None:
        """检查并平滑迁移旧版 SQLite 表结构，补充 v3.2 缺失列并兼容旧事件枚举。"""
        run_cols = {
            row["name"]
            for row in self._conn.execute("PRAGMA table_info(runs)").fetchall()
        }
        if "usage_json" not in run_cols:
            self._conn.execute(
                "ALTER TABLE runs ADD COLUMN usage_json TEXT NOT NULL DEFAULT '{}'"
            )
        msg_cols = {
            row["name"]
            for row in self._conn.execute("PRAGMA table_info(messages)").fetchall()
        }
        if "user_images_json" not in msg_cols:
            self._conn.execute(
                "ALTER TABLE messages ADD COLUMN user_images_json TEXT NOT NULL DEFAULT '[]'"
            )
        if "region_crops_json" not in msg_cols:
            self._conn.execute(
                "ALTER TABLE messages ADD COLUMN region_crops_json TEXT NOT NULL DEFAULT '{}'"
            )
        if "region_json" not in msg_cols:
            self._conn.execute(
                "ALTER TABLE messages ADD COLUMN region_json TEXT NOT NULL DEFAULT '{}'"
            )
        ingest_cols = {
            row["name"]
            for row in self._conn.execute("PRAGMA table_info(ingest_jobs)").fetchall()
        }
        if "warning" not in ingest_cols:
            self._conn.execute("ALTER TABLE ingest_jobs ADD COLUMN warning TEXT")
        if "abort_reason_code" not in ingest_cols:
            self._conn.execute("ALTER TABLE ingest_jobs ADD COLUMN abort_reason_code TEXT")
        if "pending_enrich_count" not in ingest_cols:
            self._conn.execute("ALTER TABLE ingest_jobs ADD COLUMN pending_enrich_count INTEGER")
        ppt_run_cols = {
            row["name"]
            for row in self._conn.execute("PRAGMA table_info(ppt_runs)").fetchall()
        }
        if "scenes_json" not in ppt_run_cols:
            self._conn.execute(
                "ALTER TABLE ppt_runs ADD COLUMN scenes_json TEXT NOT NULL DEFAULT '[\"general\"]'"
            )
            if "scene_tag" in ppt_run_cols:
                rows = self._conn.execute("SELECT run_id, scene_tag FROM ppt_runs").fetchall()
                for r in rows:
                    tag = str(r["scene_tag"] or "general").strip() or "general"
                    self._conn.execute(
                        "UPDATE ppt_runs SET scenes_json = ? WHERE run_id = ?",
                        (_dump_json([tag]), r["run_id"]),
                    )
        if "template_id" not in ppt_run_cols:
            self._conn.execute(
                "ALTER TABLE ppt_runs ADD COLUMN template_id TEXT"
            )
        ppt_rule_cols = {
            row["name"]
            for row in self._conn.execute("PRAGMA table_info(ppt_rules)").fetchall()
        }
        if "tier" not in ppt_rule_cols:
            self._conn.execute(
                "ALTER TABLE ppt_rules ADD COLUMN tier TEXT NOT NULL DEFAULT 'contextual'"
            )
        if "scene_tags_json" not in ppt_rule_cols:
            self._conn.execute(
                "ALTER TABLE ppt_rules ADD COLUMN scene_tags_json TEXT NOT NULL DEFAULT '[\"general\"]'"
            )
        if "injected_count" not in ppt_rule_cols:
            self._conn.execute(
                "ALTER TABLE ppt_rules ADD COLUMN injected_count INTEGER NOT NULL DEFAULT 0"
            )
        if "static_clean_count" not in ppt_rule_cols:
            self._conn.execute(
                "ALTER TABLE ppt_rules ADD COLUMN static_clean_count INTEGER NOT NULL DEFAULT 0"
            )
        if "user_helpful_count" not in ppt_rule_cols:
            self._conn.execute(
                "ALTER TABLE ppt_rules ADD COLUMN user_helpful_count INTEGER NOT NULL DEFAULT 0"
            )
        if "user_harmful_count" not in ppt_rule_cols:
            self._conn.execute(
                "ALTER TABLE ppt_rules ADD COLUMN user_harmful_count INTEGER NOT NULL DEFAULT 0"
            )
        if "embedding_json" not in ppt_rule_cols:
            self._conn.execute(
                "ALTER TABLE ppt_rules ADD COLUMN embedding_json TEXT NOT NULL DEFAULT '[]'"
            )
        if "merged_from_json" not in ppt_rule_cols:
            self._conn.execute(
                "ALTER TABLE ppt_rules ADD COLUMN merged_from_json TEXT NOT NULL DEFAULT '[]'"
            )
        ppt_ver_cols = {
            row["name"]
            for row in self._conn.execute("PRAGMA table_info(ppt_rule_versions)").fetchall()
        }
        if "snapshot_json" not in ppt_ver_cols:
            self._conn.execute(
                "ALTER TABLE ppt_rule_versions ADD COLUMN snapshot_json TEXT NOT NULL DEFAULT '[]'"
            )
        # 若旧库存在 v3 的 static_helpful CHECK 约束，则平滑迁移为 v3.2 的 static_clean
        evt_meta = self._conn.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='ppt_rule_outcome_events'"
        ).fetchone()
        if evt_meta is not None and "static_helpful" in str(evt_meta["sql"] or ""):
            self._conn.executescript(
                """
                ALTER TABLE ppt_rule_outcome_events RENAME TO _ppt_rule_outcome_events_v3;
                CREATE TABLE ppt_rule_outcome_events (
                    event_id TEXT PRIMARY KEY,
                    run_id TEXT NOT NULL,
                    rule_id TEXT NOT NULL,
                    event_type TEXT NOT NULL CHECK(event_type IN ('static_clean', 'user_helpful', 'user_harmful')),
                    delta INTEGER NOT NULL DEFAULT 1,
                    reason TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    UNIQUE (run_id, rule_id, event_type),
                    FOREIGN KEY (run_id) REFERENCES ppt_runs(run_id) ON DELETE CASCADE,
                    FOREIGN KEY (rule_id) REFERENCES ppt_rules(rule_id) ON DELETE CASCADE
                );
                INSERT OR IGNORE INTO ppt_rule_outcome_events (
                    event_id, run_id, rule_id, event_type, delta, reason, created_at
                )
                SELECT
                    event_id, run_id, rule_id,
                    CASE WHEN event_type = 'static_helpful' THEN 'static_clean' ELSE event_type END,
                    1, reason, created_at
                FROM _ppt_rule_outcome_events_v3;
                DROP TABLE _ppt_rule_outcome_events_v3;
                CREATE INDEX IF NOT EXISTS idx_ppt_outcome_events_rule
                    ON ppt_rule_outcome_events (rule_id);
                """
            )

    def close(self) -> None:
        """关闭底层 SQLite 连接，释放文件句柄。"""
        with self._lock:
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
        with self._lock:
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

        with self._lock:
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
        with self._lock:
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
        with self._lock:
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
        with self._lock:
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
        with self._lock:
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

    def rename_thread(self, thread_id: str, title: str) -> dict[str, Any]:
        """重命名指定会话并刷新 updated_at（清洗首尾空白并限制最长 120 字符）。

        参数：
            thread_id：目标会话 ID。
            title：新会话标题。
        """
        cleaned = (title or "").strip()[:120]
        if not cleaned:
            raise ValueError("会话标题不能为空。")
        now = _utc_now()
        with self._lock:
            self._require_thread(thread_id)
            with self._conn:
                self._conn.execute(
                    "UPDATE threads SET title = ?, updated_at = ? WHERE thread_id = ?",
                    (cleaned, now, thread_id),
                )
            row = self._require_thread(thread_id)
        return _row_to_thread(row)

    def delete_thread(self, thread_id: str) -> dict[str, Any]:
        """删除指定会话（级联清理消息、运行记录、纪元状态及历史 1:1 绑定的旧标签）。

        参数：
            thread_id：目标会话 ID。

        返回：
            包含 `deleted`、`thread_id`、`paper_id` 与 `annotation_id` 的确认字典。
        """
        with self._lock:
            row = self._require_thread(thread_id)
            paper_id = str(row["paper_id"])
            ann_id = row["annotation_id"]
            with self._conn:
                self._conn.execute("DELETE FROM threads WHERE thread_id = ?", (thread_id,))
        return {
            "deleted": True,
            "thread_id": thread_id,
            "paper_id": paper_id,
            "annotation_id": ann_id,
        }

    def list_threads(self, paper_id: str | None = None) -> list[dict[str, Any]]:
        """列出全部会话或指定论文的会话，按最近更新时间倒序排列。

        参数：
            paper_id：可选论文标识；为 None 时返回库内全部会话。
        """
        with self._lock:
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
        with self._lock:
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
        user_images: list[dict[str, Any]] | None = None,
        region_crops: dict[str, Any] | None = None,
        region_meta: dict[str, Any] | list[dict[str, Any]] | None = None,
        message_id: str | None = None,
    ) -> dict[str, Any]:
        """向指定会话追加一条用户或助手消息，并同步更新会话的 updated_at。

        参数：
            thread_id：所属会话 ID。
            role：消息角色，仅允许 `"user"` 或 `"assistant"`。
            content：消息正文内容。
            run_id：可选关联的运行轮次 ID。
            citation_targets：可选引用回指高亮字典（键为 `E1`/`R1` 等引用编号），默认空字典。
            user_images：可选用户附图轻量元数据列表（仅存相对路径 `path` 与文件名 `name`）。
            region_crops：可选前端选区裁图元数据字典（键为 `focus` / `context`）。
            region_meta：可选持久化选区上下文元数据 `{pdf_page, bbox, selected_text?}`。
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
        safe_user_images = [
            {
                "path": str(item.get("path") or ""),
                "name": str(item.get("name") or ""),
            }
            for item in (user_images or [])
            if isinstance(item, dict) and str(item.get("path") or "").strip()
        ]
        safe_region_crops: dict[str, Any] = {}
        if isinstance(region_crops, dict):
            for key in ("focus", "context"):
                slot = region_crops.get(key)
                if isinstance(slot, dict) and str(slot.get("path") or "").strip():
                    safe_region_crops[key] = {
                        "path": str(slot.get("path") or ""),
                        "name": str(slot.get("name") or ""),
                    }
            raw_items = region_crops.get("items")
            if isinstance(raw_items, list):
                safe_items: list[dict[str, Any]] = []
                for idx, entry in enumerate(raw_items, start=1):
                    if not isinstance(entry, dict) or not str(entry.get("path") or "").strip():
                        continue
                    raw_ridx = entry.get("region_index")
                    ridx = (
                        raw_ridx
                        if isinstance(raw_ridx, int) and not isinstance(raw_ridx, bool) and raw_ridx >= 1
                        else idx
                    )
                    safe_items.append(
                        {
                            "region_index": ridx,
                            "path": str(entry.get("path") or ""),
                            "name": str(entry.get("name") or ""),
                        }
                    )
                if safe_items:
                    safe_region_crops["items"] = safe_items
        parsed_regions = _parse_region_meta_list(region_meta) if region_meta is not None else []
        if len(parsed_regions) >= 2:
            persisted_region_json: dict[str, Any] | list[dict[str, Any]] = parsed_regions
        elif len(parsed_regions) == 1:
            persisted_region_json = parsed_regions[0]
        else:
            persisted_region_json = {}
        with self._lock:
            self._require_thread(thread_id)
            with self._conn:
                self._conn.execute(
                    """
                    INSERT INTO messages (
                        message_id, thread_id, run_id, role, content,
                        citation_targets_json, user_images_json, region_crops_json, region_json, created_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        msg_id,
                        thread_id,
                        run_id,
                        role,
                        content,
                        _dump_json(targets),
                        _dump_json(safe_user_images),
                        _dump_json(safe_region_crops),
                        _dump_json(persisted_region_json),
                        now,
                    ),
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
        rid = run_id or _new_id("run")
        now = _utc_now()
        with self._lock:
            self._require_thread(thread_id)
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
        with self._lock:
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
        with self._lock:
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
        with self._lock:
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
        with self._lock:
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
        with self._lock:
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
        idx = int(epoch_index if epoch_index is not None else state.get("epoch_index", 1))
        now = _utc_now()
        payload = dict(state)
        payload["epoch_index"] = idx
        with self._lock:
            self._require_thread(thread_id)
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
        with self._lock:
            self._require_thread(thread_id)
            with self._conn:
                self._conn.execute("DELETE FROM thread_epochs WHERE thread_id = ?", (thread_id,))

    # ------------------------------------------------------------------
    # 异步 PDF 解析入库任务表（持久化，服务重启后可追踪与自愈）
    # ------------------------------------------------------------------

    @staticmethod
    def _row_to_ingest_job(row: sqlite3.Row) -> dict[str, Any]:
        """将 `ingest_jobs` 表的一行转换为接口结构化字典。"""
        keys = row.keys()
        pending_raw = row["pending_enrich_count"] if "pending_enrich_count" in keys else None
        return {
            "job_id": row["job_id"],
            "paper_id": row["paper_id"],
            "status": row["status"],
            "stage": row["stage"],
            "progress": int(row["progress"] or 0),
            "mineru_dir": row["mineru_dir"],
            "error": row["error"],
            "warning": row["warning"] if "warning" in keys else None,
            "abort_reason_code": row["abort_reason_code"] if "abort_reason_code" in keys else None,
            "pending_enrich_count": int(pending_raw) if pending_raw is not None else None,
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
        warning: str | None = None,
        abort_reason_code: str | None = None,
        pending_enrich_count: int | None = None,
    ) -> dict[str, Any]:
        """创建并持久化一条异步解析入库任务记录。

        参数：
            job_id：任务唯一标识（如 `job_xxx`）。
            paper_id：所属论文标识。
            mineru_dir：可选已存在的 MinerU 目录路径。
            status：初始状态，默认 `queued`。
            stage：初始阶段，默认 `queued`。
            progress：初始进度百分比（0–100）。
            warning：可选非致命告警提示。
            abort_reason_code：可选增强熔断原因码。
            pending_enrich_count：可选尚未增强的视觉对象数量。
        """
        now = _utc_now()
        with self._lock, self._conn:
            self._conn.execute(
                """
                INSERT INTO ingest_jobs (
                    job_id, paper_id, status, stage, progress, mineru_dir, error,
                    warning, abort_reason_code, pending_enrich_count, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)
                """,
                (
                    job_id,
                    paper_id,
                    status,
                    stage,
                    int(progress),
                    mineru_dir,
                    warning,
                    abort_reason_code,
                    pending_enrich_count,
                    now,
                    now,
                ),
            )
        return {
            "job_id": job_id,
            "paper_id": paper_id,
            "status": status,
            "stage": stage,
            "progress": int(progress),
            "mineru_dir": mineru_dir,
            "error": None,
            "warning": warning,
            "abort_reason_code": abort_reason_code,
            "pending_enrich_count": pending_enrich_count,
            "created_at": now,
            "updated_at": now,
        }

    def update_ingest_job(self, job_id: str, **fields: Any) -> dict[str, Any] | None:
        """按字段增量更新持久化任务状态并刷新 `updated_at`。

        参数：
            job_id：目标任务 ID。
            fields：允许更新的列（`status`、`stage`、`progress`、`mineru_dir`、`error`、`warning`、`abort_reason_code`、`pending_enrich_count`）。
        """
        allowed = {
            "status",
            "stage",
            "progress",
            "mineru_dir",
            "error",
            "warning",
            "abort_reason_code",
            "pending_enrich_count",
        }
        updates = {k: v for k, v in fields.items() if k in allowed}
        if not updates:
            return self.get_ingest_job(job_id)
        now = _utc_now()
        set_clauses = [f"{col} = ?" for col in updates]
        set_clauses.append("updated_at = ?")
        params = list(updates.values()) + [now, job_id]
        with self._lock, self._conn:
            cur = self._conn.execute(
                f"UPDATE ingest_jobs SET {', '.join(set_clauses)} WHERE job_id = ?",
                params,
            )
            if cur.rowcount == 0:
                return None
        return self.get_ingest_job(job_id)

    def get_ingest_job(self, job_id: str) -> dict[str, Any] | None:
        """按 `job_id` 查询持久化解析任务，不存在时返回 None。"""
        with self._lock:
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
        with self._lock, self._conn:
            cur = self._conn.execute(
                """
                UPDATE ingest_jobs
                SET status = 'failed', stage = 'failed', error = ?, updated_at = ?
                WHERE status IN ('queued', 'running')
                """,
                (error, now),
            )
            return int(cur.rowcount or 0)

    # ------------------------------------------------------------------
    # PPT 生成记录与半自动自进化规则库（规则、版本快照与回滚）
    # ------------------------------------------------------------------

    @staticmethod
    def _row_to_ppt_run(row: sqlite3.Row) -> dict[str, Any]:
        """将 `ppt_runs` 表的一行转换为结构化字典。"""
        keys = row.keys()
        raw_scenes = row["scenes_json"] if "scenes_json" in keys and row["scenes_json"] else '["general"]'
        scenes = json.loads(raw_scenes)
        if not isinstance(scenes, list) or not scenes:
            scenes = ["general"]
        return {
            "run_id": row["run_id"],
            "paper_id": row["paper_id"],
            "status": row["status"],
            "title": row["title"],
            "audience": row["audience"],
            "scenes": scenes,
            "rule_version": int(row["rule_version"] or 0),
            "template_id": row["template_id"] if "template_id" in keys else None,
            "pptx_path": row["pptx_path"],
            "script_path": row["script_path"],
            "outline": json.loads(row["outline_json"] or "{}"),
            "check_report": json.loads(row["check_report_json"] or "{}"),
            "user_feedback": row["user_feedback"] or "",
            "error": row["error"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    @staticmethod
    def _row_to_ppt_rule(row: sqlite3.Row) -> dict[str, Any]:
        """将 `ppt_rules` 表的一行转换为结构化字典（按证据源物理拆分的纯整型计数，无打分/伪概率字段）。"""
        keys = row.keys()
        tier = row["tier"] if "tier" in keys and row["tier"] in ("pinned", "contextual") else "contextual"
        raw_tags = row["scene_tags_json"] if "scene_tags_json" in keys and row["scene_tags_json"] else '["general"]'
        raw_emb = row["embedding_json"] if "embedding_json" in keys and row["embedding_json"] else "[]"
        raw_merged = row["merged_from_json"] if "merged_from_json" in keys and row["merged_from_json"] else "[]"
        return {
            "rule_id": row["rule_id"],
            "category": row["category"],
            "tier": tier,
            "scene_tags": json.loads(raw_tags),
            "condition": row["condition"] or "",
            "instruction": row["instruction"],
            "status": row["status"],
            "source": row["source"],
            "evidence_count": int(row["evidence_count"] or 1),
            "injected_count": int(row["injected_count"] or 0) if "injected_count" in keys else 0,
            "static_clean_count": int(row["static_clean_count"] or 0) if "static_clean_count" in keys else 0,
            "user_helpful_count": int(row["user_helpful_count"] or 0) if "user_helpful_count" in keys else 0,
            "user_harmful_count": int(row["user_harmful_count"] or 0) if "user_harmful_count" in keys else 0,
            "embedding": json.loads(raw_emb),
            "merged_from": json.loads(raw_merged),
            "source_run_id": row["source_run_id"],
            "supersedes_rule_id": row["supersedes_rule_id"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    @staticmethod
    def _row_to_ppt_rule_version(row: sqlite3.Row) -> dict[str, Any]:
        """将 `ppt_rule_versions` 表的一行转换为结构化字典（含全量快照字段）。"""
        keys = row.keys()
        raw_snap = row["snapshot_json"] if "snapshot_json" in keys and row["snapshot_json"] else "[]"
        return {
            "version": int(row["version"]),
            "active_rule_ids": json.loads(row["active_rule_ids_json"] or "[]"),
            "snapshot": json.loads(raw_snap),
            "change_summary": row["change_summary"] or "",
            "created_at": row["created_at"],
        }

    def create_ppt_run(
        self,
        paper_id: str,
        *,
        title: str = "",
        audience: str = "学术组会",
        scenes: list[str] | None = None,
        rule_version: int = 0,
        template_id: str | None = None,
        run_id: str | None = None,
    ) -> dict[str, Any]:
        """登记一次 PPT 生成任务，记录多选场景列表、模板 ID 与规则集版本号以便后续追溯。"""
        cleaned_paper = paper_id.strip()
        if not cleaned_paper:
            raise ValueError("paper_id 不能为空。")
        rid = (run_id or _new_id("ppt")).strip()
        scene_list = list(dict.fromkeys(str(s).strip() for s in (scenes or ["general"]) if str(s).strip()))
        if not scene_list:
            scene_list = ["general"]
        tpl_id = str(template_id).strip() if template_id else None
        now = _utc_now()
        with self._lock, self._conn:
            self._conn.execute(
                """
                INSERT INTO ppt_runs (
                    run_id, paper_id, status, title, audience, scenes_json, rule_version, template_id,
                    pptx_path, script_path, outline_json, check_report_json,
                    user_feedback, error, created_at, updated_at
                ) VALUES (?, ?, 'running', ?, ?, ?, ?, ?, NULL, NULL, '{}', '{}', '', NULL, ?, ?)
                """,
                (
                    rid,
                    cleaned_paper,
                    title.strip(),
                    audience.strip() or "学术组会",
                    _dump_json(scene_list),
                    int(rule_version),
                    tpl_id,
                    now,
                    now,
                ),
            )
            row = self._conn.execute("SELECT * FROM ppt_runs WHERE run_id = ?", (rid,)).fetchone()
        assert row is not None
        return self._row_to_ppt_run(row)

    def update_ppt_run(self, run_id: str, **fields: Any) -> dict[str, Any]:
        """增量更新 PPT 生成任务的产物路径、大纲、质检报告或用户反馈。"""
        col_map: dict[str, tuple[str, bool]] = {
            "status": ("status", False),
            "title": ("title", False),
            "audience": ("audience", False),
            "scenes": ("scenes_json", True),
            "rule_version": ("rule_version", False),
            "template_id": ("template_id", False),
            "pptx_path": ("pptx_path", False),
            "script_path": ("script_path", False),
            "outline": ("outline_json", True),
            "check_report": ("check_report_json", True),
            "user_feedback": ("user_feedback", False),
            "error": ("error", False),
        }
        set_clauses: list[str] = []
        params: list[Any] = []
        for key, value in fields.items():
            if key not in col_map:
                continue
            col_name, is_json = col_map[key]
            set_clauses.append(f"{col_name} = ?")
            params.append(_dump_json(value) if is_json else value)
        if not set_clauses:
            return self.get_ppt_run(run_id)
        now = _utc_now()
        set_clauses.append("updated_at = ?")
        params.extend([now, run_id])
        with self._lock, self._conn:
            cur = self._conn.execute(
                f"UPDATE ppt_runs SET {', '.join(set_clauses)} WHERE run_id = ?",
                params,
            )
            if cur.rowcount == 0:
                raise KeyError(f"PPT 生成任务不存在：{run_id}")
        return self.get_ppt_run(run_id)

    def get_ppt_run(self, run_id: str) -> dict[str, Any]:
        """按 `run_id` 查询 PPT 生成记录，不存在时抛出 KeyError。"""
        with self._lock:
            row = self._conn.execute("SELECT * FROM ppt_runs WHERE run_id = ?", (run_id,)).fetchone()
        if row is None:
            raise KeyError(f"PPT 生成任务不存在：{run_id}")
        return self._row_to_ppt_run(row)

    def list_ppt_runs(self, *, paper_id: str | None = None, limit: int = 20) -> list[dict[str, Any]]:
        """按时间倒序列出历史 PPT 生成任务，可按 `paper_id` 过滤。"""
        safe_limit = max(1, min(int(limit), 100))
        with self._lock:
            if paper_id:
                rows = self._conn.execute(
                    "SELECT * FROM ppt_runs WHERE paper_id = ? ORDER BY created_at DESC LIMIT ?",
                    (paper_id.strip(), safe_limit),
                ).fetchall()
            else:
                rows = self._conn.execute(
                    "SELECT * FROM ppt_runs ORDER BY created_at DESC LIMIT ?",
                    (safe_limit,),
                ).fetchall()
        return [self._row_to_ppt_run(r) for r in rows]

    def _record_ppt_rule_version(self, change_summary: str) -> dict[str, Any]:
        """在事务内为当前所有 `active` 规则写入一条不可变全量字段快照。"""
        active_rows = self._conn.execute(
            "SELECT * FROM ppt_rules WHERE status = 'active' ORDER BY created_at ASC, rule_id ASC"
        ).fetchall()
        snapshot = [self._row_to_ppt_rule(r) for r in active_rows]
        active_ids = [item["rule_id"] for item in snapshot]
        now = _utc_now()
        cur = self._conn.execute(
            """
            INSERT INTO ppt_rule_versions (active_rule_ids_json, snapshot_json, change_summary, created_at)
            VALUES (?, ?, ?, ?)
            """,
            (_dump_json(active_ids), _dump_json(snapshot), change_summary.strip(), now),
        )
        ver_id = int(cur.lastrowid or 0)
        return {
            "version": ver_id,
            "active_rule_ids": active_ids,
            "snapshot": snapshot,
            "change_summary": change_summary.strip(),
            "created_at": now,
        }

    def create_ppt_rule(
        self,
        *,
        category: Literal["layout", "content", "style", "visual"],
        instruction: str,
        condition: str = "",
        tier: Literal["pinned", "contextual"] = "contextual",
        scene_tags: list[str] | None = None,
        source: Literal["static_check", "vlm_critique", "user_feedback", "manual"] = "user_feedback",
        status: Literal["candidate", "active", "rejected", "deprecated"] = "candidate",
        source_run_id: str | None = None,
        supersedes_rule_id: str | None = None,
        merged_from: list[str] | None = None,
        rule_id: str | None = None,
    ) -> dict[str, Any]:
        """创建一条结构化 PPT 进化规则（默认 `contextual`、`["general"]`、`candidate`）。"""
        cleaned_inst = instruction.strip()
        if not cleaned_inst:
            raise ValueError("规则 instruction 不能为空。")
        if tier not in ("pinned", "contextual"):
            raise ValueError(f"非法 tier：{tier!r}，仅允许 'pinned' 或 'contextual'。")
        tags = list(dict.fromkeys(str(t).strip() for t in (scene_tags or ["general"]) if str(t).strip()))
        if not tags:
            tags = ["general"]
        merged = [str(m).strip() for m in (merged_from or []) if str(m).strip()]
        rid = (rule_id or _new_id("rule")).strip()
        now = _utc_now()
        with self._lock, self._conn:
            self._conn.execute(
                """
                INSERT INTO ppt_rules (
                    rule_id, category, tier, scene_tags_json, condition, instruction,
                    status, source, evidence_count, injected_count,
                    static_clean_count, user_helpful_count, user_harmful_count,
                    embedding_json, merged_from_json, source_run_id, supersedes_rule_id,
                    created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 0, 0, 0, '[]', ?, ?, ?, ?, ?)
                """,
                (
                    rid,
                    category,
                    tier,
                    _dump_json(tags),
                    condition.strip(),
                    cleaned_inst,
                    status,
                    source,
                    _dump_json(merged),
                    source_run_id,
                    supersedes_rule_id,
                    now,
                    now,
                ),
            )
            if status == "active":
                self._record_ppt_rule_version(f"直接启用规则 {rid}")
        return self.get_ppt_rule(rid)

    def bump_ppt_rule_evidence(self, rule_id: str, *, delta: int = 1) -> dict[str, Any]:
        """累加该规则的 `evidence_count`（不改动 `updated_at`，保持 Prompt Prefix Cache 稳定）。"""
        with self._lock, self._conn:
            cur = self._conn.execute(
                """
                UPDATE ppt_rules
                SET evidence_count = evidence_count + ?
                WHERE rule_id = ?
                """,
                (max(1, int(delta)), rule_id),
            )
            if cur.rowcount == 0:
                raise KeyError(f"PPT 规则不存在：{rule_id}")
        return self.get_ppt_rule(rule_id)

    def set_ppt_rule_tier(
        self,
        rule_id: str,
        tier: Literal["pinned", "contextual"],
        *,
        note: str = "",
    ) -> dict[str, Any]:
        """将规则在 `pinned` 与 `contextual` 之间升降级；若规则已生效则写入全量版本快照。"""
        if tier not in ("pinned", "contextual"):
            raise ValueError(f"非法 tier：{tier!r}")
        with self._lock:
            rule = self.get_ppt_rule(rule_id)
            if rule["tier"] == tier:
                return {"rule": rule, "version": self.get_latest_ppt_rule_version()}
            now = _utc_now()
            with self._conn:
                self._conn.execute(
                    "UPDATE ppt_rules SET tier = ?, updated_at = ? WHERE rule_id = ?",
                    (tier, now, rule_id),
                )
                version = (
                    self._record_ppt_rule_version(note.strip() or f"调整规则 {rule_id} 层级为 {tier}")
                    if rule["status"] == "active"
                    else self.get_latest_ppt_rule_version()
                )
            return {"rule": self.get_ppt_rule(rule_id), "version": version}

    def get_ppt_rule(self, rule_id: str) -> dict[str, Any]:
        """按 `rule_id` 查询单条 PPT 规则，不存在时抛出 KeyError。"""
        with self._lock:
            row = self._conn.execute("SELECT * FROM ppt_rules WHERE rule_id = ?", (rule_id,)).fetchone()
        if row is None:
            raise KeyError(f"PPT 规则不存在：{rule_id}")
        return self._row_to_ppt_rule(row)

    def list_ppt_rules(
        self,
        *,
        status: str | None = None,
        category: str | None = None,
        tier: str | None = None,
    ) -> list[dict[str, Any]]:
        """按状态、分类或层级查询 PPT 规则，默认按 `(created_at ASC, rule_id ASC)` 确定性排列。"""
        clauses: list[str] = []
        params: list[Any] = []
        if status:
            clauses.append("status = ?")
            params.append(status)
        if category:
            clauses.append("category = ?")
            params.append(category)
        if tier:
            clauses.append("tier = ?")
            params.append(tier)
        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        with self._lock:
            rows = self._conn.execute(
                f"SELECT * FROM ppt_rules {where_sql} ORDER BY created_at ASC, rule_id ASC",
                params,
            ).fetchall()
        return [self._row_to_ppt_rule(r) for r in rows]

    def approve_ppt_rule(
        self,
        rule_id: str,
        *,
        tier: Literal["pinned", "contextual"] | None = None,
        note: str = "",
    ) -> dict[str, Any]:
        """半自动采纳一条候选规则：设为 `active`、自动淘汰冲突旧规则，并写入全量版本快照。"""
        with self._lock:
            rule = self.get_ppt_rule(rule_id)
            if rule["status"] == "active":
                return {"rule": rule, "version": self.get_latest_ppt_rule_version()}
            if tier is not None and tier not in ("pinned", "contextual"):
                raise ValueError(f"非法 tier：{tier!r}")
            now = _utc_now()
            supersedes = rule.get("supersedes_rule_id")
            target_tier = tier or rule["tier"]
            with self._conn:
                self._conn.execute(
                    "UPDATE ppt_rules SET status = 'active', tier = ?, updated_at = ? WHERE rule_id = ?",
                    (target_tier, now, rule_id),
                )
                replaced_note = ""
                if supersedes:
                    cur = self._conn.execute(
                        "UPDATE ppt_rules SET status = 'deprecated', updated_at = ? WHERE rule_id = ? AND status = 'active'",
                        (now, supersedes),
                    )
                    if cur.rowcount > 0:
                        replaced_note = f"（替换旧规则 {supersedes}）"
                summary = note.strip() or f"采纳规则 {rule_id}{replaced_note}"
                version = self._record_ppt_rule_version(summary)
            return {"rule": self.get_ppt_rule(rule_id), "version": version}

    def reject_ppt_rule(self, rule_id: str) -> dict[str, Any]:
        """拒绝一条候选规则，将其标记为 `rejected`（不产生新版本快照）。"""
        with self._lock:
            rule = self.get_ppt_rule(rule_id)
            if rule["status"] == "active":
                raise ValueError("已生效规则请使用 deprecate_ppt_rule 停用，而非 reject。")
            now = _utc_now()
            with self._conn:
                self._conn.execute(
                    "UPDATE ppt_rules SET status = 'rejected', updated_at = ? WHERE rule_id = ?",
                    (now, rule_id),
                )
            return self.get_ppt_rule(rule_id)

    def deprecate_ppt_rule(self, rule_id: str, *, note: str = "") -> dict[str, Any]:
        """停用一条已生效的规则并写入全量版本快照，便于随时回滚。"""
        with self._lock:
            rule = self.get_ppt_rule(rule_id)
            if rule["status"] != "active":
                return {"rule": rule, "version": self.get_latest_ppt_rule_version()}
            now = _utc_now()
            with self._conn:
                self._conn.execute(
                    "UPDATE ppt_rules SET status = 'deprecated', updated_at = ? WHERE rule_id = ?",
                    (now, rule_id),
                )
                summary = note.strip() or f"停用规则 {rule_id}"
                version = self._record_ppt_rule_version(summary)
            return {"rule": self.get_ppt_rule(rule_id), "version": version}

    def get_latest_ppt_rule_version(self) -> dict[str, Any]:
        """获取最新的 PPT 规则集版本快照；尚无版本时返回 version=0 空快照。"""
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM ppt_rule_versions ORDER BY version DESC LIMIT 1"
            ).fetchone()
        if row is None:
            return {
                "version": 0,
                "active_rule_ids": [],
                "snapshot": [],
                "change_summary": "初始空规则集",
                "created_at": None,
            }
        return self._row_to_ppt_rule_version(row)

    def list_ppt_rule_versions(self, *, limit: int = 20) -> list[dict[str, Any]]:
        """按版本号倒序列出 PPT 规则集历史快照。"""
        safe_limit = max(1, min(int(limit), 100))
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM ppt_rule_versions ORDER BY version DESC LIMIT ?",
                (safe_limit,),
            ).fetchall()
        return [self._row_to_ppt_rule_version(r) for r in rows]

    def get_ppt_rule_version(self, version: int) -> dict[str, Any]:
        """按版本号查询指定的规则快照；version=0 时返回空快照，不存在时抛出 KeyError。"""
        ver = int(version)
        if ver == 0:
            return {
                "version": 0,
                "active_rule_ids": [],
                "snapshot": [],
                "change_summary": "初始空规则集",
                "created_at": None,
            }
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM ppt_rule_versions WHERE version = ?",
                (ver,),
            ).fetchone()
        if row is None:
            raise KeyError(f"PPT 规则版本不存在：v{ver}")
        return self._row_to_ppt_rule_version(row)

    def rollback_ppt_rules(self, target_version: int) -> dict[str, Any]:
        """全量内容快照回滚 + 保留持续活跃规则的实时计数（复活规则还原历史计数，空快照兼容旧版）。"""
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM ppt_rule_versions WHERE version = ?",
                (int(target_version),),
            ).fetchone()
            if row is None:
                raise KeyError(f"PPT 规则版本不存在：v{target_version}")
            parsed = self._row_to_ppt_rule_version(row)
            snapshot: list[dict[str, Any]] = list(parsed.get("snapshot") or [])
            legacy_ids: list[str] = list(parsed.get("active_rule_ids") or [])
            now = _utc_now()

            with self._conn:
                if snapshot:
                    target_ids = {str(item["rule_id"]) for item in snapshot}
                    current_active_rows = self._conn.execute(
                        "SELECT rule_id FROM ppt_rules WHERE status = 'active'"
                    ).fetchall()
                    currently_active_ids = {str(r["rule_id"]) for r in current_active_rows}

                    # 1. 当前 active 但不在目标快照中的规则 → 置为 deprecated
                    for rid in currently_active_ids:
                        if rid not in target_ids:
                            self._conn.execute(
                                "UPDATE ppt_rules SET status = 'deprecated', updated_at = ? WHERE rule_id = ?",
                                (now, rid),
                            )

                    for item in snapshot:
                        rid = str(item["rule_id"])
                        exists = self._conn.execute(
                            "SELECT status FROM ppt_rules WHERE rule_id = ?", (rid,)
                        ).fetchone()
                        tags_json = _dump_json(item.get("scene_tags") or ["general"])
                        emb_json = _dump_json(item.get("embedding") or [])
                        merged_json = _dump_json(item.get("merged_from") or [])
                        tier_val = item.get("tier") if item.get("tier") in ("pinned", "contextual") else "contextual"

                        if exists is not None and exists["status"] == "active":
                            # 2. 持续活跃规则：仅恢复内容与配置列，保留当前实时计数列不被覆盖
                            self._conn.execute(
                                """
                                UPDATE ppt_rules SET
                                    category = ?, tier = ?, scene_tags_json = ?, condition = ?,
                                    instruction = ?, source = ?,
                                    embedding_json = ?, merged_from_json = ?,
                                    source_run_id = ?, supersedes_rule_id = ?,
                                    created_at = ?, updated_at = ?
                                WHERE rule_id = ?
                                """,
                                (
                                    item.get("category", "content"),
                                    tier_val,
                                    tags_json,
                                    item.get("condition", ""),
                                    item.get("instruction", ""),
                                    item.get("source", "manual"),
                                    emb_json,
                                    merged_json,
                                    item.get("source_run_id"),
                                    item.get("supersedes_rule_id"),
                                    item.get("created_at") or now,
                                    item.get("updated_at") or now,
                                    rid,
                                ),
                            )
                        elif exists is not None:
                            # 3. 复活规则（当前非 active，目标快照为 active）：恢复内容、status='active' 与历史计数
                            self._conn.execute(
                                """
                                UPDATE ppt_rules SET
                                    category = ?, tier = ?, scene_tags_json = ?, condition = ?,
                                    instruction = ?, status = 'active', source = ?,
                                    evidence_count = ?, injected_count = ?,
                                    static_clean_count = ?, user_helpful_count = ?, user_harmful_count = ?,
                                    embedding_json = ?, merged_from_json = ?,
                                    source_run_id = ?, supersedes_rule_id = ?,
                                    created_at = ?, updated_at = ?
                                WHERE rule_id = ?
                                """,
                                (
                                    item.get("category", "content"),
                                    tier_val,
                                    tags_json,
                                    item.get("condition", ""),
                                    item.get("instruction", ""),
                                    item.get("source", "manual"),
                                    int(item.get("evidence_count") or 1),
                                    int(item.get("injected_count") or 0),
                                    int(item.get("static_clean_count") or 0),
                                    int(item.get("user_helpful_count") or 0),
                                    int(item.get("user_harmful_count") or 0),
                                    emb_json,
                                    merged_json,
                                    item.get("source_run_id"),
                                    item.get("supersedes_rule_id"),
                                    item.get("created_at") or now,
                                    item.get("updated_at") or now,
                                    rid,
                                ),
                            )
                        else:
                            # 表内缺失时按全量快照 INSERT 重建
                            self._conn.execute(
                                """
                                INSERT INTO ppt_rules (
                                    rule_id, category, tier, scene_tags_json, condition, instruction,
                                    status, source, evidence_count, injected_count,
                                    static_clean_count, user_helpful_count, user_harmful_count,
                                    embedding_json, merged_from_json, source_run_id, supersedes_rule_id,
                                    created_at, updated_at
                                ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                                """,
                                (
                                    rid,
                                    item.get("category", "content"),
                                    tier_val,
                                    tags_json,
                                    item.get("condition", ""),
                                    item.get("instruction", ""),
                                    item.get("source", "manual"),
                                    int(item.get("evidence_count") or 1),
                                    int(item.get("injected_count") or 0),
                                    int(item.get("static_clean_count") or 0),
                                    int(item.get("user_helpful_count") or 0),
                                    int(item.get("user_harmful_count") or 0),
                                    emb_json,
                                    merged_json,
                                    item.get("source_run_id"),
                                    item.get("supersedes_rule_id"),
                                    item.get("created_at") or now,
                                    item.get("updated_at") or now,
                                ),
                            )
                else:
                    # 4. 兼容旧版仅存 active_rule_ids_json 的快照
                    target_ids = set(legacy_ids)
                    current_active = self._conn.execute(
                        "SELECT rule_id FROM ppt_rules WHERE status = 'active'"
                    ).fetchall()
                    for cur_row in current_active:
                        rid = str(cur_row["rule_id"])
                        if rid not in target_ids:
                            self._conn.execute(
                                "UPDATE ppt_rules SET status = 'deprecated', updated_at = ? WHERE rule_id = ?",
                                (now, rid),
                            )
                    for rid in target_ids:
                        self._conn.execute(
                            "UPDATE ppt_rules SET status = 'active', updated_at = ? WHERE rule_id = ?",
                            (now, rid),
                        )
                new_ver = self._record_ppt_rule_version(f"回滚到规则版本 v{target_version}")

        return {
            "version": new_ver,
            "restored_from_version": int(target_version),
            "used_full_snapshot": bool(snapshot),
            "active_rules": self.list_ppt_rules(status="active"),
        }

    def record_ppt_run_injections(
        self,
        run_id: str,
        injected_rules: list[dict[str, Any]],
    ) -> list[dict[str, Any]]:
        """并发安全、幂等落盘某次运行实际注入的规则并累加 `injected_count`（严禁改动 `updated_at`）。"""
        now = _utc_now()
        with self._lock:
            self.get_ppt_run(run_id)  # 校验 run 存在
            with self._conn:
                for idx, rule in enumerate(injected_rules):
                    rid = str(rule["rule_id"]).strip()
                    tier = rule.get("tier") if rule.get("tier") in ("pinned", "contextual") else "contextual"
                    cat = str(rule.get("category") or "content")
                    cur = self._conn.execute(
                        """
                        INSERT OR IGNORE INTO ppt_run_injections (
                            run_id, rule_id, tier, category, injection_order, created_at
                        ) VALUES (?, ?, ?, ?, ?, ?)
                        """,
                        (run_id, rid, tier, cat, idx, now),
                    )
                    if cur.rowcount == 1:
                        self._conn.execute(
                            "UPDATE ppt_rules SET injected_count = injected_count + 1 WHERE rule_id = ?",
                            (rid,),
                        )
            return self.list_ppt_run_injections(run_id)

    def list_ppt_run_injections(self, run_id: str) -> list[dict[str, Any]]:
        """按注入顺序列出指定 `run_id` 实际注入的规则记录。"""
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT run_id, rule_id, tier, category, injection_order, created_at
                FROM ppt_run_injections
                WHERE run_id = ?
                ORDER BY injection_order ASC, rule_id ASC
                """,
                (run_id,),
            ).fetchall()
        return [
            {
                "run_id": r["run_id"],
                "rule_id": r["rule_id"],
                "tier": r["tier"],
                "category": r["category"],
                "injection_order": int(r["injection_order"]),
                "created_at": r["created_at"],
            }
            for r in rows
        ]

    def record_ppt_rule_outcome_event(
        self,
        *,
        run_id: str,
        rule_id: str,
        event_type: Literal["static_clean", "user_helpful", "user_harmful"],
        delta: int = 1,
        reason: str = "",
    ) -> dict[str, Any]:
        """并发安全、按源物理拆分的幂等归因事件写入（`INSERT OR IGNORE` + `rowcount == 1`，严禁改动 `updated_at`）。"""
        col_by_event = {
            "static_clean": "static_clean_count",
            "user_helpful": "user_helpful_count",
            "user_harmful": "user_harmful_count",
        }
        if event_type not in col_by_event:
            raise ValueError(f"非法 event_type：{event_type!r}，仅允许 'static_clean' / 'user_helpful' / 'user_harmful'。")
        eid = _new_id("evt")
        now = _utc_now()
        delta_int = max(1, int(delta))
        with self._lock, self._conn:
            cur = self._conn.execute(
                """
                INSERT OR IGNORE INTO ppt_rule_outcome_events (
                    event_id, run_id, rule_id, event_type, delta, reason, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (eid, run_id, rule_id, event_type, delta_int, reason.strip(), now),
            )
            recorded = cur.rowcount == 1
            if recorded:
                target_col = col_by_event[event_type]
                self._conn.execute(
                    f"UPDATE ppt_rules SET {target_col} = {target_col} + ? WHERE rule_id = ?",
                    (delta_int, rule_id),
                )
        return {
            "recorded": recorded,
            "event_id": eid if recorded else None,
            "run_id": run_id,
            "rule_id": rule_id,
            "event_type": event_type,
            "delta": delta_int,
            "reason": reason.strip(),
        }

    def list_ppt_rule_outcome_events(
        self,
        *,
        run_id: str | None = None,
        rule_id: str | None = None,
    ) -> list[dict[str, Any]]:
        """查询幂等归因事件日志。"""
        clauses: list[str] = []
        params: list[Any] = []
        if run_id:
            clauses.append("run_id = ?")
            params.append(run_id)
        if rule_id:
            clauses.append("rule_id = ?")
            params.append(rule_id)
        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        with self._lock:
            rows = self._conn.execute(
                f"SELECT * FROM ppt_rule_outcome_events {where_sql} ORDER BY created_at ASC, event_id ASC",
                params,
            ).fetchall()
        return [
            {
                "event_id": r["event_id"],
                "run_id": r["run_id"],
                "rule_id": r["rule_id"],
                "event_type": r["event_type"],
                "delta": int(r["delta"]),
                "reason": r["reason"] or "",
                "created_at": r["created_at"],
            }
            for r in rows
        ]

    def set_ppt_rule_embedding(self, rule_id: str, vector: list[float]) -> None:
        """缓存规则文本的向量表示（不改动 `updated_at`，保障 Prefix Cache 稳定）。"""
        with self._lock, self._conn:
            self._conn.execute(
                "UPDATE ppt_rules SET embedding_json = ? WHERE rule_id = ?",
                (_dump_json([float(v) for v in vector]), rule_id),
            )

    def apply_ppt_rule_consolidation(
        self,
        *,
        retire_rule_ids: list[str],
        merge_groups: list[dict[str, Any]],
        demote_rule_ids: list[str] | None = None,
        change_summary: str = "规则库睡眠整理与压缩控容",
    ) -> dict[str, Any]:
        """Phase 2 原子落库睡眠整理：淘汰低效规则、降级 pinned、合并源规则并保留血缘与纯整型折算统计。"""
        now = _utc_now()
        created_rules: list[dict[str, Any]] = []
        demoted_ids = [str(rid).strip() for rid in (demote_rule_ids or []) if str(rid).strip()]
        retired_all: list[str] = [str(rid).strip() for rid in retire_rule_ids if str(rid).strip()]
        merged_source_all: list[str] = []

        with self._lock, self._conn:
            for old_id in retired_all:
                self._conn.execute(
                    "UPDATE ppt_rules SET status = 'deprecated', updated_at = ? WHERE rule_id = ? AND status = 'active'",
                    (now, old_id),
                )
            for did in demoted_ids:
                self._conn.execute(
                    "UPDATE ppt_rules SET tier = 'contextual', updated_at = ? WHERE rule_id = ? AND status = 'active'",
                    (now, did),
                )
            for group in merge_groups:
                src_ids = [str(sid).strip() for sid in (group.get("source_rule_ids") or []) if str(sid).strip()]
                for sid in src_ids:
                    merged_source_all.append(sid)
                    self._conn.execute(
                        "UPDATE ppt_rules SET status = 'deprecated', updated_at = ? WHERE rule_id = ? AND status = 'active'",
                        (now, sid),
                    )
                inst = str(group.get("instruction") or "").strip()
                if not inst:
                    continue
                cat = str(group.get("category") or "content").strip().lower()
                if cat not in ("layout", "content", "style", "visual"):
                    cat = "content"
                tier_val = group.get("tier") if group.get("tier") in ("pinned", "contextual") else "contextual"
                tags = list(dict.fromkeys(str(t).strip() for t in (group.get("scene_tags") or ["general"]) if str(t).strip()))
                if not tags:
                    tags = ["general"]
                src_val = group.get("source") if group.get("source") in ("user_feedback", "manual") else "manual"
                rid = _new_id("rule")
                self._conn.execute(
                    """
                    INSERT INTO ppt_rules (
                        rule_id, category, tier, scene_tags_json, condition, instruction,
                        status, source, evidence_count, injected_count,
                        static_clean_count, user_helpful_count, user_harmful_count,
                        embedding_json, merged_from_json, source_run_id, supersedes_rule_id,
                        created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, '[]', ?, NULL, NULL, ?, ?)
                    """,
                    (
                        rid,
                        cat,
                        tier_val,
                        _dump_json(tags),
                        str(group.get("condition") or "").strip(),
                        inst,
                        src_val,
                        max(1, int(group.get("evidence_count") or 1)),
                        max(0, int(group.get("injected_count") or 0)),
                        max(0, int(group.get("static_clean_count") or 0)),
                        max(0, int(group.get("user_helpful_count") or 0)),
                        max(0, int(group.get("user_harmful_count") or 0)),
                        _dump_json(src_ids),
                        now,
                        now,
                    ),
                )
                created_rules.append(self.get_ppt_rule(rid))
            new_ver = self._record_ppt_rule_version(change_summary)

        return {
            "version": new_ver,
            "retired_rule_ids": retired_all,
            "merged_source_rule_ids": merged_source_all,
            "demoted_rule_ids": demoted_ids,
            "created_rules": created_rules,
            "active_rules": self.list_ppt_rules(status="active"),
        }

    # ------------------------------------------------------------------
    # 自定义 PPT 模板管理（上传母版元信息、列表、查询与删除）
    # ------------------------------------------------------------------

    @staticmethod
    def _row_to_ppt_template(row: sqlite3.Row) -> dict[str, Any]:
        """将 `ppt_templates` 表的一行转换为结构化字典。"""
        return {
            "template_id": row["template_id"],
            "name": row["name"],
            "file_path": row["file_path"],
            "slide_width_in": float(row["slide_width_in"] or 13.333),
            "slide_height_in": float(row["slide_height_in"] or 7.5),
            "layout_map": json.loads(row["layout_map_json"] or "{}"),
            "theme_palette": json.loads(row["theme_palette_json"] or "{}"),
            "preview_summary": row["preview_summary"] or "",
            "created_at": row["created_at"],
        }

    def create_ppt_template(
        self,
        *,
        name: str,
        file_path: str,
        slide_width_in: float = 13.333,
        slide_height_in: float = 7.5,
        layout_map: dict[str, Any] | None = None,
        theme_palette: dict[str, Any] | None = None,
        preview_summary: str = "",
        template_id: str | None = None,
    ) -> dict[str, Any]:
        """保存一条用户上传的 `.pptx` 模板记录。"""
        cleaned_name = name.strip() or "自定义模板"
        cleaned_path = str(file_path).strip()
        if not cleaned_path:
            raise ValueError("模板文件路径不能为空。")
        tid = (template_id or _new_id("tpl")).strip()
        now = _utc_now()
        with self._lock, self._conn:
            self._conn.execute(
                """
                INSERT INTO ppt_templates (
                    template_id, name, file_path, slide_width_in, slide_height_in,
                    layout_map_json, theme_palette_json, preview_summary, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    tid,
                    cleaned_name,
                    cleaned_path,
                    float(slide_width_in),
                    float(slide_height_in),
                    _dump_json(layout_map or {}),
                    _dump_json(theme_palette or {}),
                    preview_summary.strip(),
                    now,
                ),
            )
            row = self._conn.execute(
                "SELECT * FROM ppt_templates WHERE template_id = ?",
                (tid,),
            ).fetchone()
        assert row is not None
        return self._row_to_ppt_template(row)

    def list_ppt_templates(self) -> list[dict[str, Any]]:
        """按上传时间倒序返回所有已保存的 `.pptx` 模板。"""
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM ppt_templates ORDER BY created_at DESC"
            ).fetchall()
        return [self._row_to_ppt_template(r) for r in rows]

    def get_ppt_template(self, template_id: str) -> dict[str, Any]:
        """按 `template_id` 查询自定义模板，不存在时抛出 KeyError。"""
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM ppt_templates WHERE template_id = ?",
                (template_id,),
            ).fetchone()
        if row is None:
            raise KeyError(f"PPT 模板不存在：{template_id}")
        return self._row_to_ppt_template(row)

    def delete_ppt_template(self, template_id: str) -> dict[str, Any]:
        """删除指定 `template_id` 的模板记录并返回被删除前的记录。"""
        with self._lock, self._conn:
            row = self._conn.execute(
                "SELECT * FROM ppt_templates WHERE template_id = ?",
                (template_id,),
            ).fetchone()
            if row is None:
                raise KeyError(f"PPT 模板不存在：{template_id}")
            self._conn.execute("DELETE FROM ppt_templates WHERE template_id = ?", (template_id,))
        return self._row_to_ppt_template(row)

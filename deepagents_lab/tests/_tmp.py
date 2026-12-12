"""离线单元测试专用临时目录封装，兼容 Windows 下 SQLite/文件句柄清理延迟。"""

from __future__ import annotations

import shutil
import tempfile
from typing import Any


class TempDir:
    """与 `tempfile.TemporaryDirectory` 接口一致的上下文管理器，退出时宽容清理避免 Windows 句柄抖动报错。"""

    def __init__(self, prefix: str = "deepagents_test_") -> None:
        """初始化临时目录封装。

        参数：
            prefix：临时目录名称前缀，默认 `deepagents_test_`。
        """
        self._prefix = prefix
        self.name: str = tempfile.mkdtemp(prefix=prefix)

    def __enter__(self) -> str:
        """进入上下文并返回临时目录的字符串路径。"""
        return self.name

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        """退出上下文时清理临时目录，忽略 Windows 文件占用导致的清理异常。"""
        self.cleanup()

    def cleanup(self) -> None:
        """递归删除临时目录，忽略清理阶段的文件系统权限/占用错误。"""
        shutil.rmtree(self.name, ignore_errors=True)

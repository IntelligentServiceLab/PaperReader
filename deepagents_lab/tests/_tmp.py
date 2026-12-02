"""Windows 安全的测试临时目录工具，避免受限环境下污染仓库根目录或清理报 PermissionError。"""

import os
import shutil
import stat
import time
import uuid
from pathlib import Path

# 统一落在项目内 .tmp/unittest/，避免 Windows 沙盒下 %TEMP% 不可写时回退到仓库根目录。
_TEST_TMP_ROOT = Path(__file__).resolve().parent.parent / ".tmp" / "unittest"


def _force_remove_readonly(func, path: str, exc: BaseException) -> None:
    """在 Windows 删除遇到只读位或权限限制时尝试解除只读属性后重试一次。

    参数：
        func：shutil.rmtree 正在执行的删除函数（如 os.unlink 或 os.rmdir）。
        path：触发异常的文件或目录路径。
        exc：本次删除抛出的异常对象。
    """
    try:
        os.chmod(path, stat.S_IWRITE | stat.S_IREAD)
        func(path)
    except OSError:
        pass


def remove_tree_safely(path: Path, *, retries: int = 3, delay: float = 0.05) -> None:
    """带重试与只读属性解除的目录清理函数，适配 Windows 瞬时句柄占用。

    参数：
        path：待清理的临时目录路径。
        retries：遇到瞬时文件锁时的最大重试次数，默认 3。
        delay：每次重试前等待秒数，默认 0.05。
    """
    if not path.exists():
        return
    for attempt in range(retries):
        try:
            shutil.rmtree(path, onexc=_force_remove_readonly)
            return
        except OSError:
            if attempt + 1 < retries:
                time.sleep(delay)
    shutil.rmtree(path, ignore_errors=True)


class TempDir:
    """兼容 TemporaryDirectory 用法的 Windows 安全临时目录上下文管理器。"""

    def __init__(self, prefix: str = "case-") -> None:
        """在 .tmp/unittest/ 下使用默认继承 ACL 创建唯一临时目录。

        参数：
            prefix：临时目录名称前缀，默认 'case-'。
        """
        _TEST_TMP_ROOT.mkdir(parents=True, exist_ok=True)
        self.path = _TEST_TMP_ROOT / f"{prefix}{uuid.uuid4().hex[:10]}"
        self.path.mkdir(parents=True, exist_ok=True)
        self.name = str(self.path)

    def cleanup(self) -> None:
        """安全删除当前临时目录及其内容。"""
        remove_tree_safely(self.path)

    def __enter__(self) -> str:
        """进入上下文时返回临时目录的字符串路径。"""
        return self.name

    def __exit__(self, exc_type, exc_val, exc_tb) -> None:
        """退出上下文时自动清理临时目录；参数为标准异常三元组。"""
        self.cleanup()

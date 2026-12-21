"""Sandboxes: where a trial actually runs.

Both implementations expose the same interface so agent adapters and graders
never care whether they run in Docker or in a throwaway local directory.

  sb.start()                       create a fresh environment seeded with task.setup_dir
  sb.exec(cmd, timeout) -> ExecResult
  sb.put_dir(local_dir, dest)      copy a host directory into the workspace (dest="" means root)
  sb.export(dest_dir)              copy the final workspace back to the host for grading
  sb.cleanup()                     destroy everything
"""
from __future__ import annotations

import posixpath
import shutil
import subprocess
import tempfile
import uuid
from pathlib import Path

from .models import ExecResult


def _run(cmd: list[str], timeout: int | None = None, cwd: Path | None = None) -> ExecResult:
    try:
        p = subprocess.run(
            cmd, cwd=cwd, capture_output=True, text=True, encoding="utf-8",
            errors="replace", timeout=timeout,
        )
        return ExecResult(p.returncode, p.stdout, p.stderr)
    except subprocess.TimeoutExpired as e:
        out = (e.stdout or "") if isinstance(e.stdout, str) else ""
        err = (e.stderr or "") if isinstance(e.stderr, str) else ""
        return ExecResult(124, out, err + f"\n[timeout after {timeout}s]")


class LocalSandbox:
    """Runs commands directly on the host in a temp directory.

    Not isolated: the agent process can touch anything the current user can.
    Use for local development and for `verify` (checking graders), not for
    evaluating untrusted agents.
    """

    def __init__(self, setup_dir: Path | None = None):
        self.setup_dir = setup_dir
        self.root: Path | None = None
        self.workspace: Path | None = None

    def start(self) -> None:
        self.root = Path(tempfile.mkdtemp(prefix="eval-sbx-"))
        self.workspace = self.root / "workspace"
        self.workspace.mkdir()
        if self.setup_dir:
            shutil.copytree(self.setup_dir, self.workspace, dirs_exist_ok=True)

    def exec(self, cmd: str | list[str], timeout: int = 60) -> ExecResult:
        assert self.workspace is not None
        if isinstance(cmd, str):
            return self._shell(cmd, timeout)
        return _run(list(cmd), timeout=timeout, cwd=self.workspace)

    def _shell(self, cmd: str, timeout: int) -> ExecResult:
        try:
            p = subprocess.run(
                cmd, shell=True, cwd=self.workspace, capture_output=True, text=True,
                encoding="utf-8", errors="replace", timeout=timeout,
            )
            return ExecResult(p.returncode, p.stdout, p.stderr)
        except subprocess.TimeoutExpired:
            return ExecResult(124, "", f"[timeout after {timeout}s]")

    def put_dir(self, local: Path, dest: str = "") -> None:
        assert self.workspace is not None
        target = self.workspace / dest if dest else self.workspace
        shutil.copytree(local, target, dirs_exist_ok=True)

    def export(self, dest: Path) -> None:
        assert self.workspace is not None
        shutil.copytree(self.workspace, dest, dirs_exist_ok=True)

    def cleanup(self) -> None:
        if self.root:
            shutil.rmtree(self.root, ignore_errors=True)


class DockerSandbox:
    """One fresh container per trial. Requires a local Docker daemon."""

    def __init__(self, image: str, setup_dir: Path | None = None,
                 network: str = "none", workdir: str = "/workspace"):
        self.image = image
        self.setup_dir = setup_dir
        self.network = network
        self.workdir = workdir
        self.name = f"eval-sbx-{uuid.uuid4().hex[:10]}"

    def _docker(self, args: list[str], timeout: int = 120) -> ExecResult:
        return _run(["docker", *args], timeout=timeout)

    def start(self) -> None:
        r = self._docker(["run", "-d", "--name", self.name, "--network", self.network,
                          "-w", self.workdir, self.image, "sleep", "infinity"])
        if r.returncode != 0:
            raise RuntimeError(f"docker run failed: {r.output.strip()[-800:]}")
        self._docker(["exec", self.name, "mkdir", "-p", self.workdir])
        if self.setup_dir:
            r = self._docker(["cp", f"{self.setup_dir}/.", f"{self.name}:{self.workdir}/"])
            if r.returncode != 0:
                raise RuntimeError(f"docker cp setup failed: {r.output.strip()[-800:]}")

    def exec(self, cmd: str | list[str], timeout: int = 60) -> ExecResult:
        if isinstance(cmd, str):
            args = ["exec", "-w", self.workdir, self.name, "sh", "-c", cmd]
        else:
            args = ["exec", "-w", self.workdir, self.name, *cmd]
        return self._docker(args, timeout=timeout)

    def put_dir(self, local: Path, dest: str = "") -> None:
        dest_path = posixpath.join(self.workdir, dest) if dest else self.workdir
        parent = posixpath.dirname(dest_path)
        if parent:
            self._docker(["exec", self.name, "mkdir", "-p", parent])
        r = self._docker(["cp", f"{local}/.", f"{self.name}:{dest_path}"])
        if r.returncode != 0:
            raise RuntimeError(f"docker cp failed: {r.output.strip()[-800:]}")

    def export(self, dest: Path) -> None:
        dest.mkdir(parents=True, exist_ok=True)
        r = self._docker(["cp", f"{self.name}:{self.workdir}/.", str(dest)])
        if r.returncode != 0:
            raise RuntimeError(f"docker cp export failed: {r.output.strip()[-800:]}")

    def cleanup(self) -> None:
        self._docker(["rm", "-f", self.name], timeout=60)


def make_sandbox(task, kind: str = "docker"):
    if kind == "local":
        return LocalSandbox(task.setup_dir)
    return DockerSandbox(task.image, task.setup_dir, network=task.network)

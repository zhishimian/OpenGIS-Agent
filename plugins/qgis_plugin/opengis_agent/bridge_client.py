"""QGIS 插件与本地 OpenGIS Ring 2 HTTP/SSE 服务的无头桥接客户端（纯 Python，不直接操作 Qt UI）。"""
from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys
import time
from typing import Any
import urllib.error
import urllib.request

from gis_agent.adapters.stubs import ExecutionPolicy, WorkspaceContext


def build_qgis_workspace_context(
    *,
    selected_sources: list[str] | tuple[str, ...] = (),
    visible_sources: list[str] | tuple[str, ...] = (),
    extent_wgs84: tuple[float, float, float, float] | None = None,
    active_crs: str | None = None,
    project_path: str | None = None,
    execution_policy: ExecutionPolicy = "auto",
) -> dict[str, Any]:
    """将 QGIS 当前选中图层/视口范围/CRS 整理为标准 WorkspaceContext 负载。"""
    clean_sel = tuple(str(s).strip() for s in selected_sources if str(s).strip())
    clean_vis = tuple(str(s).strip() for s in visible_sources if str(s).strip())
    ctx = WorkspaceContext(
        selected_layers=clean_sel,
        visible_layers=clean_vis,
        drawn_bbox_wgs84=extent_wgs84,
        active_crs=active_crs,
        project_path=project_path,
        execution_policy=execution_policy,
    )
    return ctx.to_dict()


def parse_sse_lines(lines: list[str]) -> list[dict[str, Any]]:
    """解析 SSE 事件流片段，提取标准 OpenGIS AgentEvent。"""
    events: list[dict[str, Any]] = []
    cur_event = "message"
    data_buf: list[str] = []
    for raw in lines:
        line = raw.rstrip("\r\n")
        if not line:
            if data_buf:
                text = "\n".join(data_buf)
                try:
                    payload = json.loads(text)
                except Exception:
                    payload = {"raw": text}
                events.append({"event": cur_event, "data": payload})
                cur_event = "message"
                data_buf = []
            continue
        if line.startswith("event:"):
            cur_event = line[6:].strip()
        elif line.startswith("data:"):
            data_buf.append(line[5:].strip())
    if data_buf:
        text = "\n".join(data_buf)
        try:
            payload = json.loads(text)
        except Exception:
            payload = {"raw": text}
        events.append({"event": cur_event, "data": payload})
    return events


def extract_result_artifacts(event_record: dict[str, Any]) -> list[str]:
    """仅从 role=='result' 或 finish_task 的 artifact_published 事件中提取待自动入图成果路径。"""
    if event_record.get("event") != "artifact_published":
        return []
    data = event_record.get("data") or {}
    if data.get("role") != "result" and not data.get("is_finish"):
        return []
    paths = data.get("paths") or data.get("artifacts") or []
    return [str(p) for p in paths if isinstance(p, str) and p.strip()]


class Ring2BridgeClient:
    """管理与 Ring 2 `gis_agent.server.app` 的连接、心跳拉起、会话发送及停止指令。"""

    def __init__(self, repo_root: Path, project_dir: Path, *, python_exe: Path | None = None) -> None:
        self.repo_root = repo_root.expanduser().resolve()
        self.project_dir = project_dir.expanduser().resolve()
        self.python_exe = (python_exe or Path(sys.executable)).expanduser().resolve()
        self.base_url: str | None = None
        self.token: str | None = None
        self._proc: subprocess.Popen[str] | None = None

    def ensure_started(self, *, port: int = 8766, timeout_sec: float = 12.0) -> tuple[str, str]:
        if self.base_url and self.token:
            return self.base_url, self.token
        env = {**os.environ, "PYTHONUTF8": "1"}
        env["PYTHONPATH"] = str(self.repo_root) + (os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
        self._proc = subprocess.Popen(
            [
                str(self.python_exe),
                "-m",
                "gis_agent.server.app",
                "--project",
                str(self.project_dir),
                "--host",
                "127.0.0.1",
                "--port",
                str(port),
                "--parent-pid",
                str(os.getpid()),
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            env=env,
            creationflags=(subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0),
        )
        deadline = time.monotonic() + timeout_sec
        assert self._proc.stdout is not None
        while time.monotonic() < deadline:
            line = self._proc.stdout.readline()
            if not line:
                time.sleep(0.05)
                continue
            stripped = line.strip()
            if stripped.startswith("{"):
                info = json.loads(stripped)
                self.base_url = info["url"]
                self.token = info["token"]
                return self.base_url, self.token
        raise TimeoutError("未能在限定时间内连接到 OpenGIS Ring 2 服务。")

    def _request(self, method: str, path: str, body: dict[str, Any] | None = None) -> dict[str, Any]:
        if not self.base_url or not self.token:
            raise RuntimeError("Ring 2 服务尚未启动。")
        data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
        req = urllib.request.Request(
            f"{self.base_url}{path}",
            data=data,
            method=method,
            headers={
                "Authorization": f"Bearer {self.token}",
                **({"Content-Type": "application/json"} if data is not None else {}),
            },
        )
        with urllib.request.urlopen(req, timeout=15) as resp:
            return json.loads(resp.read().decode("utf-8"))

    def send_prompt(self, session_id: str, text: str, workspace_context: dict[str, Any]) -> dict[str, Any]:
        return self._request(
            "POST",
            f"/api/sessions/{session_id}/messages",
            {"text": text, "workspace_context": workspace_context},
        )

    def stop_session(self, session_id: str) -> dict[str, Any]:
        return self._request("POST", f"/api/sessions/{session_id}/stop")

    def shutdown(self) -> None:
        if self._proc is not None and self._proc.poll() is None:
            self._proc.terminate()
            self._proc = None

"""隔离执行本机 ArcGIS Pro (`propy.bat`) 的安全子进程客户端。"""
from __future__ import annotations

from dataclasses import dataclass
import json
import os
from pathlib import Path
import subprocess
import tempfile
from threading import Event
from time import perf_counter
from typing import Any

from gis_agent.runtime.runner import snapshot_files, terminate_process_tree

_RESULT_MARKER = "__OPENGIS_ARCPY_RESULT__:"

_PROBE_SCRIPT = """
import json
import arcpy
info = arcpy.GetInstallInfo()
exts = {}
for name in ("Spatial", "Network", "3D", "GeoStats"):
    try:
        exts[name] = str(arcpy.CheckExtension(name))
    except Exception as exc:
        exts[name] = f"Error: {exc}"
payload = {
    "ok": True,
    "version": info.get("Version"),
    "product": info.get("ProductName"),
    "install_dir": info.get("InstallDir"),
    "extensions": exts,
}
print("__OPENGIS_ARCPY_RESULT__:" + json.dumps(payload, ensure_ascii=False))
"""

_RUN_SCRIPT = """
import json
import os
import sys
from pathlib import Path
import traceback
import arcpy

cfg = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
tool_name = cfg["tool_name"]
params = cfg.get("parameters") or {}
workspace = cfg.get("workspace")
extension = cfg.get("extension")
overwrite = bool(cfg.get("overwrite", False))
out_path = cfg.get("save_raster_to")

arcpy.env.overwriteOutput = overwrite
if workspace:
    arcpy.env.workspace = workspace

checked_out = False
try:
    if extension:
        status = str(arcpy.CheckExtension(extension))
        if status != "Available":
            payload = {
                "ok": False,
                "status": "extension_unavailable",
                "error_code": "EXTENSION_UNAVAILABLE",
                "tool_name": tool_name,
                "extension": extension,
                "extension_status": status,
                "error": f"ArcGIS Pro 扩展许可 {extension} 不可用（状态: {status}），请改用 QGIS/GRASS 或 GeoPython 回退方案。",
            }
            print("__OPENGIS_ARCPY_RESULT__:" + json.dumps(payload, ensure_ascii=False))
            sys.exit(0)
        arcpy.CheckOutExtension(extension)
        checked_out = True

    parts = tool_name.split(".")
    if parts[0] == "arcpy":
        parts = parts[1:]
    fn = arcpy
    for p in parts:
        fn = getattr(fn, p)

    res = fn(**params)
    if out_path and hasattr(res, "save"):
        Path(out_path).parent.mkdir(parents=True, exist_ok=True)
        res.save(out_path)

    outputs = []
    if out_path:
        outputs.append(str(out_path))
    if res is not None and hasattr(res, "outputCount"):
        try:
            for idx in range(int(res.outputCount)):
                val = res.getOutput(idx)
                if isinstance(val, str) and val.strip():
                    outputs.append(val.strip())
        except Exception:
            pass
    for key in ("out_feature_class", "out_dataset", "out_raster", "out_table", "out_features", "out_polygon_features", "out_text_file"):
        val = params.get(key)
        if isinstance(val, str) and val.strip() and val.strip() not in outputs:
            outputs.append(val.strip())

    described = {}
    for op in outputs[:4]:
        try:
            if arcpy.Exists(op):
                d = arcpy.Describe(op)
                item = {"exists": True, "data_type": getattr(d, "dataType", None)}
                sr = getattr(d, "spatialReference", None)
                if sr is not None:
                    item["crs_name"] = getattr(sr, "name", None)
                    item["epsg"] = getattr(sr, "factoryCode", None)
                ext_obj = getattr(d, "extent", None)
                if ext_obj is not None:
                    item["extent"] = [ext_obj.XMin, ext_obj.YMin, ext_obj.XMax, ext_obj.YMax]
                try:
                    if item["data_type"] in {"FeatureClass", "ShapeFile", "Table", "FeatureLayer"}:
                        item["row_count"] = int(arcpy.management.GetCount(op).getOutput(0))
                except Exception:
                    pass
                described[op] = item
        except Exception:
            pass

    msgs = str(arcpy.GetMessages() or "")[-2500:]
    payload = {
        "ok": True,
        "status": "completed",
        "tool_name": tool_name,
        "outputs": outputs,
        "described": described,
        "messages": msgs,
    }
except Exception as exc:
    msgs = ""
    try:
        msgs = str(arcpy.GetMessages() or "")[-2500:]
    except Exception:
        pass
    payload = {
        "ok": False,
        "status": "failed",
        "tool_name": tool_name,
        "error": f"{type(exc).__name__}: {exc}",
        "messages": msgs,
        "traceback": traceback.format_exc()[-1500:],
    }

# Each propy.bat invocation runs in a short-lived isolated subprocess whose exit automatically releases extensions;
# explicit CheckInExtension after GP/arcpy.na calls can trigger 0xC0000005 in ArcGIS Pro 3.1.x.
print("__OPENGIS_ARCPY_RESULT__:" + json.dumps(payload, ensure_ascii=False), flush=True)
"""

_RUN_USER_SCRIPT = """
import json
import runpy
import sys
from pathlib import Path
import traceback
import arcpy

cfg = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
script_path = Path(cfg["script_path"])
arguments = [str(a) for a in (cfg.get("arguments") or [])]
extensions = [str(e) for e in (cfg.get("extensions") or []) if str(e).strip()]
workspace = cfg.get("workspace")
overwrite = bool(cfg.get("overwrite", True))

arcpy.env.overwriteOutput = overwrite
if workspace:
    arcpy.env.workspace = workspace

checked_out = []
payload = None
try:
    for ext in extensions:
        status = str(arcpy.CheckExtension(ext))
        if status != "Available":
            payload = {
                "ok": False,
                "status": "extension_unavailable",
                "error_code": "EXTENSION_UNAVAILABLE",
                "script_path": str(script_path),
                "extension": ext,
                "extension_status": status,
                "error": f"ArcGIS Pro 扩展许可 {ext} 不可用（状态: {status}），请改用 QGIS/GRASS 或 GeoPython 回退方案。",
            }
            break
        arcpy.CheckOutExtension(ext)
        checked_out.append(ext)

    if payload is None:
        script_dir = str(script_path.parent)
        if script_dir not in sys.path:
            sys.path.insert(0, script_dir)
        sys.argv = [str(script_path), *arguments]
        # Avoid ArcGIS Pro 3.1.x standalone 0xC0000005 crash on manual CheckInExtension; subprocess exit releases licenses.
        arcpy.CheckInExtension = lambda *a, **k: "CheckedIn"
        try:
            runpy.run_path(str(script_path), run_name="__main__")
            msgs = str(arcpy.GetMessages() or "")[-2500:]
            payload = {
                "ok": True,
                "status": "completed",
                "script_path": str(script_path),
                "extensions": checked_out,
                "messages": msgs,
            }
        except SystemExit as exit_exc:
            code = exit_exc.code
            msgs = str(arcpy.GetMessages() or "")[-2500:]
            if code in (None, 0):
                payload = {
                    "ok": True,
                    "status": "completed",
                    "script_path": str(script_path),
                    "extensions": checked_out,
                    "messages": msgs,
                }
            else:
                payload = {
                    "ok": False,
                    "status": "failed",
                    "returncode": code,
                    "script_path": str(script_path),
                    "error": f"ArcPy script exited with status {code}",
                    "messages": msgs,
                }
except Exception as exc:
    msgs = ""
    try:
        msgs = str(arcpy.GetMessages() or "")[-2500:]
    except Exception:
        pass
    payload = {
        "ok": False,
        "status": "failed",
        "script_path": str(script_path),
        "error": f"{type(exc).__name__}: {exc}",
        "messages": msgs,
        "traceback": traceback.format_exc()[-2000:],
    }

print("__OPENGIS_ARCPY_RESULT__:" + json.dumps(payload, ensure_ascii=False), flush=True)
"""


def _extract_result(stdout: str) -> dict[str, Any] | None:
    for line in reversed(stdout.splitlines()):
        stripped = line.strip()
        if stripped.startswith(_RESULT_MARKER):
            raw = stripped[len(_RESULT_MARKER):].strip()
            return json.loads(raw)
    return None


@dataclass(frozen=True)
class ArcGISProClient:
    propy_launcher: Path
    timeout: int = 300
    cancel_event: Event | None = None

    def _run_propy_script(
        self,
        script_text: str,
        payload_json: dict[str, Any] | None = None,
        *,
        timeout: int | None = None,
        include_stdout: bool = False,
    ) -> dict[str, Any]:
        effective_timeout = timeout or self.timeout
        started = perf_counter()
        flags = (subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP) if os.name == "nt" else 0
        with tempfile.TemporaryDirectory(prefix="opengis_arcpy_") as tmp:
            tmp_dir = Path(tmp)
            script_path = tmp_dir / "runner.py"
            script_path.write_text(script_text, encoding="utf-8")
            args = [str(self.propy_launcher), str(script_path)]
            if payload_json is not None:
                cfg_path = tmp_dir / "payload.json"
                cfg_path.write_text(json.dumps(payload_json, ensure_ascii=False), encoding="utf-8")
                args.append(str(cfg_path))
            out_path, err_path = tmp_dir / "stdout.txt", tmp_dir / "stderr.txt"
            env = {
                k: v
                for k, v in os.environ.items()
                if k not in (
                    "PYTHONPATH",
                    "PYTHONHOME",
                    "PYTHONUSERBASE",
                    "VIRTUAL_ENV",
                    "CONDA_PREFIX",
                    "CONDA_DEFAULT_ENV",
                    "PROJ_LIB",
                    "PROJ_DATA",
                    "GDAL_DATA",
                )
            }
            env["PYTHONNOUSERSITE"] = "1"
            env["PYTHONUTF8"] = "1"
            env["PYTHONIOENCODING"] = "utf-8"
            with (
                open(os.devnull, "rb") as stdin_f,
                out_path.open("wb") as stdout_f,
                err_path.open("wb") as stderr_f,
            ):
                proc = subprocess.Popen(
                    args,
                    stdin=stdin_f,
                    stdout=stdout_f,
                    stderr=stderr_f,
                    env=env,
                    creationflags=flags,
                    start_new_session=(os.name != "nt"),
                )
                deadline = perf_counter() + effective_timeout
                while True:
                    if self.cancel_event is not None and self.cancel_event.is_set():
                        terminate_process_tree(proc)
                        return {
                            "ok": False,
                            "status": "cancelled",
                            "cancelled": True,
                            "error": "ArcGIS Pro 工具执行已被主动中止，子进程树已清理。",
                        }
                    remaining = deadline - perf_counter()
                    if remaining <= 0:
                        terminate_process_tree(proc)
                        return {
                            "ok": False,
                            "status": "timed_out",
                            "timed_out": True,
                            "error": f"ArcGIS Pro 工具执行超时（>{effective_timeout}s），已强杀进程树。",
                        }
                    try:
                        returncode = proc.wait(timeout=min(0.2, remaining))
                        break
                    except subprocess.TimeoutExpired:
                        continue
            stdout = out_path.read_text(encoding="utf-8", errors="replace")
            stderr = err_path.read_text(encoding="utf-8", errors="replace")
        elapsed_ms = round((perf_counter() - started) * 1000, 1)
        parsed = _extract_result(stdout)
        user_stdout = "\n".join(
            line for line in stdout.splitlines() if not line.strip().startswith(_RESULT_MARKER)
        ).strip()
        if parsed is not None:
            parsed["elapsed_ms"] = elapsed_ms
            if include_stdout and user_stdout:
                parsed["stdout"] = user_stdout[-4000:]
            if stderr.strip() and (include_stdout or not parsed.get("ok")):
                parsed["stderr"] = stderr[-2000:]
            return parsed
        return {
            "ok": False,
            "status": "failed",
            "returncode": returncode,
            "elapsed_ms": elapsed_ms,
            "error": (stderr or stdout)[-1000:] or f"propy.bat exited with code {returncode}",
        }

    def probe_environment(self, *, timeout_sec: int = 30) -> dict[str, Any]:
        return self._run_propy_script(_PROBE_SCRIPT, timeout=timeout_sec)

    def run_tool(
        self,
        tool_name: str,
        parameters: dict[str, Any],
        *,
        workspace: str | None = None,
        extension: str | None = None,
        overwrite: bool = False,
        save_raster_to: str | None = None,
        timeout_sec: int = 300,
    ) -> dict[str, Any]:
        return self._run_propy_script(
            _RUN_SCRIPT,
            {
                "tool_name": tool_name,
                "parameters": parameters,
                "workspace": workspace,
                "extension": extension,
                "overwrite": overwrite,
                "save_raster_to": save_raster_to,
            },
            timeout=timeout_sec,
        )

    def run_script(
        self,
        script_path: Path,
        *,
        arguments: list[str] | None = None,
        extensions: list[str] | None = None,
        workspace: str | None = None,
        overwrite: bool = True,
        timeout_sec: int = 600,
        protected_paths: tuple[Path, ...] = (),
    ) -> dict[str, Any]:
        resolved_script = Path(script_path).expanduser().resolve()
        before_protected = snapshot_files(protected_paths) if protected_paths else {}
        result = self._run_propy_script(
            _RUN_USER_SCRIPT,
            {
                "script_path": str(resolved_script),
                "arguments": [str(a) for a in (arguments or [])],
                "extensions": [str(e) for e in (extensions or []) if str(e).strip()],
                "workspace": workspace,
                "overwrite": overwrite,
            },
            timeout=timeout_sec,
            include_stdout=True,
        )
        if protected_paths:
            after_protected = snapshot_files(protected_paths)
            changed = sorted(
                path
                for path in set(before_protected) | set(after_protected)
                if before_protected.get(path) != after_protected.get(path)
            )
            if changed:
                result["ok"] = False
                result["status"] = "protected_input_modified"
                result["tampered_inputs"] = changed
                result["error"] = f"ArcPy 脚本执行期间修改了受保护输入路径：{', '.join(changed[:5])}"
        return result

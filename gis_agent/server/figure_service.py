"""Cartographic figure gallery, manifest hygiene parsing, layout persistence, zero-LLM rerendering, and SVG layer inspection."""
from __future__ import annotations

from datetime import datetime, timezone
from functools import lru_cache
import json
import os
from pathlib import Path
import re
import sys
from threading import RLock
from time import perf_counter
from uuid import uuid4
import shutil
from tempfile import NamedTemporaryFile, TemporaryDirectory
from typing import Any, Callable
import xml.etree.ElementTree as ET

from gis_agent.integrations.plotting.layout_spec import (
    LAYOUT_SPEC_ENV_VAR,
    LAYOUT_SPEC_FILENAME,
    LAYOUT_SPEC_VERSION,
    RENDER_SOURCE_FILENAME,
    SAVED_LAYOUTS_DIRNAME,
    SAVED_LAYOUT_SUFFIX,
    load_layout_spec,
    save_layout_spec,
    validate_layout_spec,
)
from gis_agent.persistence.json import truncate_log
from gis_agent.runtime.paths import import_root, package_resource
from gis_agent.runtime.runner import run_process

_MPL_GENERIC_ID = re.compile(
    r"^(figure|axes|patch|line2d|text|PathCollection|LineCollection|PolyCollection|QuadMesh|xtick|ytick|matplotlib)_?\d*$",
    re.IGNORECASE,
)
_ALLOWED_RENDER_FORMATS = {"png", "svg", "pdf", "tiff"}
_SAFE_NAME_RE = re.compile(r"[^A-Za-z0-9\u4e00-\u9fff_.-]+")


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _sanitize_layout_name(raw_name: str | None, fallback: str = "layout") -> str:
    text = (raw_name or "").strip()
    if text.lower().endswith(SAVED_LAYOUT_SUFFIX):
        text = text[: -len(SAVED_LAYOUT_SUFFIX)]
    elif text.lower().endswith(".json"):
        text = text[:-5]
    text = text.replace("/", "_").replace("\\", "_").replace("..", "_")
    cleaned = _SAFE_NAME_RE.sub("_", text).strip("._- ")
    return cleaned or fallback


def _find_preview_path(fig_dir: Path | None) -> str | None:
    if fig_dir is None or not fig_dir.is_dir():
        return None
    for candidate in ("preview.png", "map.png", "map.svg"):
        p = fig_dir / candidate
        if p.is_file():
            return str(p.resolve())
    return None


def _check_missing_inputs(inputs: list[str] | tuple[str, ...]) -> list[str]:
    missing: list[str] = []
    for raw in inputs:
        if not raw:
            continue
        p = Path(raw).expanduser()
        if not p.exists():
            missing.append(str(raw))
    return missing


def _atomic_write_json(target: Path, payload: dict[str, Any]) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(mode="w", encoding="utf-8", dir=target.parent, delete=False, suffix=".tmp") as stream:
        json.dump(payload, stream, ensure_ascii=False, indent=2)
    Path(stream.name).replace(target)


def list_svg_layers(svg_path: Path) -> list[dict[str, Any]]:
    try:
        stat = svg_path.stat()
        return _svg_index(svg_path, stat.st_mtime_ns, stat.st_size)
    except (OSError, ET.ParseError):
        return []


@lru_cache(maxsize=48)
def _svg_index(svg_path: Path, mtime_ns: int, size: int) -> list[dict[str, Any]]:
    """Cache the small layer index, never the full SVG tree, across gallery refreshes."""
    seen: set[str] = set()
    layers: list[dict[str, Any]] = []
    for _, elem in ET.iterparse(svg_path, events=("end",)):
        tag = elem.tag.split("}")[-1]
        gid = (elem.attrib.get("id") or "").strip()
        child_count = len(elem)
        elem.clear()
        if tag != "g":
            continue
        if not gid or gid in seen:
            continue
        seen.add(gid)
        is_semantic = not bool(_MPL_GENERIC_ID.match(gid))
        if is_semantic or gid.startswith("axes_"):
            layers.append({
                "id": gid,
                "semantic": is_semantic,
                "child_count": child_count,
            })
    layers.sort(key=lambda item: (not item["semantic"], item["id"]))
    return layers[:80]


def _read_manifest(manifest_path: Path) -> dict[str, Any]:
    if not manifest_path.is_file():
        return {}
    try:
        data = json.loads(manifest_path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


_RENDER_LOCKS = [RLock() for _ in range(32)]


def _read_revisions(fig_dir: Path, authorize_path: Any = None) -> list[dict[str, Any]]:
    path = fig_dir / "layout_history.json"
    if authorize_path is not None:
        try:
            path = authorize_path(str(path))
        except PermissionError:
            return []
    data = _read_manifest(path).get("revisions")
    if not isinstance(data, list):
        return []
    result = []
    for item in data[:10]:
        if not isinstance(item, dict) or not isinstance(item.get("saved_at"), str):
            continue
        try:
            spec = validate_layout_spec({"version": LAYOUT_SPEC_VERSION, "canvas": item.get("canvas"),
                                         "elements": item.get("elements")})
        except (ValueError, TypeError, OverflowError):
            continue
        result.append({"saved_at": item["saved_at"], "canvas": spec["canvas"], "elements": spec["elements"]})
    return result


class FigureService:
    """Discovers generated PNG/SVG figures paired with layout diagnostics and SVG layer trees."""

    def __init__(self) -> None:
        self._pending_sheets: set[Path] = set()

    def list_figures(self, output_dir: Path) -> list[dict[str, Any]]:
        if not output_dir.is_dir():
            return []

        groups: dict[tuple[Path, str], dict[str, Any]] = {}
        candidates = sorted(
            (p for p in output_dir.rglob("*") if p.suffix.lower() in {".png", ".svg"}
             and (not self._pending_sheets or p.parent.resolve() not in self._pending_sheets) and p.is_file()),
            key=lambda p: p.stat().st_mtime_ns,
        )
        for path in candidates:
            if path.name == "preview.png" and any((path.parent / name).exists() for name in ("map.png", "map.svg")):
                continue
            key = (path.parent.resolve(), path.stem)
            entry = groups.setdefault(
                key,
                {
                    "id": f"{path.parent.name}_{path.stem}",
                    "name": path.stem,
                    "directory": str(path.parent.resolve()),
                    "png_path": None,
                    "svg_path": None,
                    "preview_path": None,
                    "manifest_path": None,
                    "mtime_ns": path.stat().st_mtime_ns,
                    "bytes": 0,
                },
            )
            ext = path.suffix.lower()
            if ext == ".png":
                entry["png_path"] = str(path.resolve())
                entry["bytes"] = max(entry["bytes"], path.stat().st_size)
            elif ext == ".svg":
                entry["svg_path"] = str(path.resolve())
                if entry["bytes"] == 0:
                    entry["bytes"] = path.stat().st_size
            entry["mtime_ns"] = max(entry["mtime_ns"], path.stat().st_mtime_ns)

        items = sorted(groups.values(), key=lambda x: x["mtime_ns"])
        for idx, item in enumerate(items, 1):
            dir_path = Path(item["directory"])
            preview = dir_path / "preview.png"
            if preview.is_file():
                item["preview_path"] = str(preview.resolve())
            manifest_file = dir_path / "manifest.json"
            manifest = _read_manifest(manifest_file)
            if manifest:
                item["manifest_path"] = str(manifest_file.resolve())
                item["layout_diagnostics"] = manifest.get("layout_diagnostics")
                item["warnings"] = manifest.get("warnings", [])
                item["figure_meta"] = manifest.get("figure")
                # Earlier exports may still exist on disk after a PNG-only or PDF-only pass.
                if item["name"] == "map" and isinstance(manifest.get("files"), dict) and manifest["files"]:
                    item["current_formats"] = list(manifest["files"])
            layout_file = dir_path / LAYOUT_SPEC_FILENAME
            if item["name"] == "map" and (review := _read_manifest(dir_path / "layout_review.json")):
                item["layout_review"] = review
            item["has_layout_spec"] = layout_file.is_file()
            item["layout_spec_path"] = str(layout_file.resolve()) if layout_file.is_file() else None
            if item["svg_path"] and "svg" in item.get("current_formats", ["svg"]):
                item["svg_layers"] = list_svg_layers(Path(item["svg_path"]))
            else:
                item["svg_layers"] = []
            item["version"] = idx
        return items

    @staticmethod
    def resolve_layout_path(figure_dir: Path | None = None, path: Path | None = None) -> tuple[Path, Path]:
        """解析图件目录与其对应的 `layout_spec.json` 路径。"""
        if path is not None:
            resolved = path.expanduser().resolve()
            if resolved.is_dir():
                return resolved, resolved / LAYOUT_SPEC_FILENAME
            if resolved.suffix.lower() == ".json" and resolved.name != "manifest.json":
                return resolved.parent, resolved
            return resolved.parent, resolved.parent / LAYOUT_SPEC_FILENAME
        if figure_dir is not None:
            resolved_dir = figure_dir.expanduser().resolve()
            return resolved_dir, resolved_dir / LAYOUT_SPEC_FILENAME
        raise ValueError("必须提供 figure_dir 或 path 参数。")

    def get_layout(self, *, figure_dir: Path | None = None, path: Path | None = None) -> dict[str, Any]:
        fig_dir, layout_file = self.resolve_layout_path(figure_dir=figure_dir, path=path)
        if not layout_file.is_file():
            raise FileNotFoundError(f"未找到布局文件：{layout_file}")
        spec = load_layout_spec(layout_file)
        inputs = spec.get("source", {}).get("inputs", [])
        script_path = spec.get("source", {}).get("script_path") or str(fig_dir / RENDER_SOURCE_FILENAME)
        script_exists = Path(script_path).is_file() if script_path else False
        return {
            "ok": True,
            "figure_dir": str(fig_dir),
            "layout_spec_path": str(layout_file.resolve()),
            "layout_spec": spec,
            "revisions": _read_revisions(fig_dir),
            "preview_path": _find_preview_path(fig_dir),
            "script_path": script_path if script_exists else spec.get("source", {}).get("script_path"),
            "script_missing": not script_exists,
            "missing_inputs": _check_missing_inputs(inputs),
        }

    @staticmethod
    def _run_renderer(script_file: Path, layout_file: Path | None, norm_formats: list[str], timeout_sec: int):
        entry = package_resource("integrations", "qgis", "script_entry.py")
        sub_env = dict(os.environ)
        for var in ("PROJ_LIB", "PROJ_DATA", "GDAL_DATA"):
            sub_env.pop(var, None)
        extra_env: dict[str, str] = {
            "PYTHONIOENCODING": "utf-8",
            "PYTHONDONTWRITEBYTECODE": "1",
            "QT_QPA_PLATFORM": "offscreen",
            "MPLBACKEND": "Agg",
            "GIS_AGENT_PROJECT_ROOT": str(import_root()),
        }
        sub_env.pop(LAYOUT_SPEC_ENV_VAR, None)
        sub_env.pop("OPENGIS_LAYOUT_FORMATS", None)
        if layout_file is not None:
            extra_env[LAYOUT_SPEC_ENV_VAR] = str(layout_file.resolve())
        if norm_formats:
            extra_env["OPENGIS_LAYOUT_FORMATS"] = ",".join(norm_formats)

        with TemporaryDirectory(prefix="opengis_rerender_") as tmp_dir:
            tmp_path = Path(tmp_dir)
            req_path = tmp_path / "request.json"
            res_path = tmp_path / "result.json"
            stdout_path = tmp_path / "stdout.txt"
            stderr_path = tmp_path / "stderr.txt"
            req_path.write_text(
                json.dumps({"script": str(script_file), "arguments": []}, ensure_ascii=False),
                encoding="utf-8",
            )
            extra_env["GIS_AGENT_SCRIPT_REQUEST"] = str(req_path)
            extra_env["GIS_AGENT_RESULT_PATH"] = str(res_path)

            outcome = run_process(
                [sys.executable, "-B", str(entry)],
                cwd=script_file.parent,
                env=sub_env | extra_env,
                stdout_path=stdout_path,
                stderr_path=stderr_path,
                timeout_sec=timeout_sec,
            )
            stderr_raw = stderr_path.read_text(encoding="utf-8", errors="replace") if stderr_path.is_file() else ""
            if outcome["timed_out"]:
                raise RuntimeError(f"布局重绘超时（>{timeout_sec}s），进程树已终止。")
            if outcome["status"] != "succeeded":
                raise RuntimeError(f"布局重绘失败（exit={outcome['returncode']}）：{truncate_log(stderr_raw, 1500)}")

        return outcome

    def render_thematic(
        self, output_dir: Path, recipe: dict[str, Any], *,
        review: Callable[[Path, dict, dict], tuple[dict | None, dict]] | None = None,
    ) -> dict[str, Any]:
        """Store data as JSON. Only the fixed template becomes executable code."""
        started = perf_counter()
        fig_dir = (output_dir / ("thematic_" + uuid4().hex[:12])).resolve()
        fig_dir.mkdir(parents=True, exist_ok=False)
        # Keep partially rendered files out of the gallery. A restart cannot leave a hidden marker.
        self._pending_sheets.add(fig_dir)
        try:
            result = self._render_new_sheet(fig_dir, recipe, review)
            result["elapsed_ms"] = round((perf_counter() - started) * 1000, 2)
            return result
        finally:
            self._pending_sheets.discard(fig_dir)

    def _render_new_sheet(self, fig_dir: Path, recipe: dict,
                          review: Callable[[Path, dict, dict], tuple[dict | None, dict]] | None) -> dict:
        script = fig_dir / RENDER_SOURCE_FILENAME
        try:
            _atomic_write_json(fig_dir / "map_recipe.json", recipe)
            script.write_text(
                "from pathlib import Path\n"
                "from gis_agent.integrations.plotting.guided import render_sheet\n"
                "render_sheet(Path(__file__).resolve().parent)\n", encoding="utf-8",
            )
            self._run_renderer(script, None, [], 120)
            info = self.get_layout(figure_dir=fig_dir)
        except Exception:
            shutil.rmtree(fig_dir, ignore_errors=True)
            raise
        result = {"figure_dir": info["figure_dir"]}
        if review:
            try:
                before = _read_manifest(fig_dir / "manifest.json")
                candidate, report = review(fig_dir, info["layout_spec"], before)
                if candidate is not None:
                    try:
                        report["status"] = self._try_reviewed_layout(fig_dir, candidate, before)
                    except Exception:
                        report["status"] = "failed"
                    if report["status"] != "applied":
                        report.pop("changed", None)
                        report.pop("note", None)
            except Exception:
                report = {"status": "failed"}
            result["layout_review"] = report
            _atomic_write_json(fig_dir / "layout_review.json", report)
        return result

    def _try_reviewed_layout(self, folder: Path, candidate: dict, before: dict) -> str:
        from gis_agent.server.layout_review import component_conflicts, quality_regressed

        # Only for a fresh sheet. Keep the draft available for rollback without copying large files.
        folder = folder.resolve()
        with _RENDER_LOCKS[hash(folder) % len(_RENDER_LOCKS)], TemporaryDirectory(dir=folder) as temp:
            backup = Path(temp)
            accepted = False
            shutil.copyfile(folder / LAYOUT_SPEC_FILENAME, backup / LAYOUT_SPEC_FILENAME)
            prior_conflicts = component_conflicts(load_layout_spec(backup / LAYOUT_SPEC_FILENAME))
            try:
                for name in ("map.png", "map.svg", "preview.png", "manifest.json"):
                    (folder / name).replace(backup / (name + ".bak"))
                rendered = self.rerender_layout(figure_dir=folder, layout_spec=candidate, formats=["png", "svg"])
                if quality_regressed(before, rendered["manifest"]):
                    return "rejected"
                conflicts = component_conflicts(rendered["layout_spec"])
                if any(area > prior_conflicts.get(pair, 0) for pair, area in conflicts.items()):
                    return "rejected"
                accepted = True
                return "applied"
            finally:
                if not accepted:
                    for path in backup.iterdir():
                        path.replace(folder / path.name.removesuffix(".bak"))
                    (folder / "layout_history.json").unlink(missing_ok=True)

    def rerender_layout(
        self, *, figure_dir: Path | None = None, layout_path: Path | None = None,
        layout_spec: dict[str, Any], formats: list[str] | tuple[str, ...] | None = None,
        timeout_sec: int = 120, authorize_path: Any = None,
    ) -> dict[str, Any]:
        fig_dir, layout_file = self.resolve_layout_path(figure_dir=figure_dir, path=layout_path)
        with _RENDER_LOCKS[hash(fig_dir) % len(_RENDER_LOCKS)]:
            original = layout_file.read_bytes() if layout_file.is_file() else None
            previous = validate_layout_spec(json.loads(original)) if original is not None else None
            try:
                result = self._render_layout(figure_dir=fig_dir, layout_path=layout_file, layout_spec=layout_spec,
                                             formats=formats, timeout_sec=timeout_sec, authorize_path=authorize_path)
            except Exception:
                if previous is not None and (not layout_file.is_file() or layout_file.read_bytes() != original):
                    save_layout_spec(previous, layout_file)
                raise
            revisions = _read_revisions(fig_dir)
            if previous and layout_file.name == LAYOUT_SPEC_FILENAME:
                snapshot = {"saved_at": previous["source"]["saved_at"] or _utc_now_iso(),
                            "canvas": previous["canvas"], "elements": previous["elements"]}
                if any(snapshot[k] != result["layout_spec"][k] for k in ("canvas", "elements")):
                    revisions = [snapshot, *revisions[:9]]
                    _atomic_write_json(fig_dir / "layout_history.json", {"revisions": revisions})
            result["revisions"] = revisions
            return result

    def _render_layout(
        self,
        *,
        figure_dir: Path | None = None,
        layout_path: Path | None = None,
        layout_spec: dict[str, Any],
        formats: list[str] | tuple[str, ...] | None = None,
        timeout_sec: int = 120,
        authorize_path: Any = None,
    ) -> dict[str, Any]:
        """校验并写回 `layout_spec.json`，零 LLM 直接子进程执行 `render_source.py` 完成重绘。"""
        if not isinstance(timeout_sec, int) or not 5 <= timeout_sec <= 300:
            raise ValueError("timeout_sec 必须在 5 到 300 秒之间。")
        norm_formats: list[str] = []
        if formats is not None:
            if not isinstance(formats, (list, tuple)) or not formats:
                raise ValueError("formats 必须是非空数组，仅支持 png、svg、pdf。")
            for fmt in formats:
                f_low = str(fmt).strip().lower()
                if f_low not in _ALLOWED_RENDER_FORMATS:
                    raise ValueError(f"不支持的导出格式 '{fmt}'，仅支持 png、svg、pdf。")
                if f_low not in norm_formats:
                    norm_formats.append(f_low)

        fig_dir, layout_file = self.resolve_layout_path(figure_dir=figure_dir, path=layout_path)
        validated = validate_layout_spec(layout_spec)
        if not validated["source"].get("output_dir"):
            validated["source"]["output_dir"] = str(fig_dir)
        validated["source"]["saved_at"] = _utc_now_iso()

        script_raw = validated["source"].get("script_path")
        script_file = Path(script_raw).expanduser().resolve() if script_raw else (fig_dir / RENDER_SOURCE_FILENAME).resolve()
        if not script_file.is_file():
            fallback = (fig_dir / RENDER_SOURCE_FILENAME).resolve()
            if fallback.is_file():
                script_file = fallback
                validated["source"]["script_path"] = str(fallback)
            else:
                raise FileNotFoundError(f"未找到可重绘脚本 render_source.py：{script_file}")
        if authorize_path is not None:
            script_file = authorize_path(str(script_file))
        if script_file.suffix.lower() != ".py":
            raise ValueError(f"重绘脚本必须是 .py 文件：{script_file}")

        validated["source"]["script_path"] = str(script_file)
        # The current spec remains readable until export_figure publishes the new one.
        override = layout_file.with_name(f".layout-{uuid4().hex}.json")
        try:
            save_layout_spec(validated, override)
            outcome = self._run_renderer(script_file, override, norm_formats, timeout_sec)
        finally:
            override.unlink(missing_ok=True)
        if layout_file.name != LAYOUT_SPEC_FILENAME or not layout_file.is_file():
            save_layout_spec(validated, layout_file)
        updated_spec = load_layout_spec(layout_file)
        manifest_path = fig_dir / "manifest.json"
        updated_manifest = _read_manifest(manifest_path)
        preview_path = fig_dir / "preview.png"
        files_map: dict[str, str] = {}
        manifest_files = updated_manifest.get("files")
        if isinstance(manifest_files, dict):
            files_map = {str(k): str(v) for k, v in manifest_files.items()}
        for ext in ("png", "svg", "pdf", "tiff"):
            cand = fig_dir / f"map.{ext}"
            if ext not in files_map and cand.is_file() and (not norm_formats or ext in norm_formats):
                files_map[ext] = str(cand.resolve())

        return {
            "ok": True,
            "figure_dir": str(fig_dir),
            "layout_spec_path": str(layout_file.resolve()),
            "layout_spec": updated_spec,
            "manifest": updated_manifest,
            "manifest_path": str(manifest_path.resolve()) if manifest_path.is_file() else None,
            "files": files_map,
            "svg_layers": list_svg_layers(fig_dir / "map.svg") if "svg" in files_map else [],
            "preview_path": str(preview_path.resolve()) if preview_path.is_file() else _find_preview_path(fig_dir),
            "elapsed_ms": round(float(outcome["elapsed_ms"]), 2),
        }

    def save_layout_project(
        self,
        *,
        project_dir: Path,
        name: str | None = None,
        figure_dir: Path | None = None,
        layout_path: Path | None = None,
        layout_spec: dict[str, Any] | None = None,
        save_path: Path | None = None,
    ) -> dict[str, Any]:
        """将当前图件布局保存为可跨次打开的 `.ogis-layout.json` 工程文件。"""
        fig_dir: Path | None = None
        src_layout_file: Path | None = None
        if figure_dir is not None or layout_path is not None:
            fig_dir, src_layout_file = self.resolve_layout_path(figure_dir=figure_dir, path=layout_path)

        if layout_spec is not None:
            spec = validate_layout_spec(layout_spec)
        elif src_layout_file is not None and src_layout_file.is_file():
            spec = load_layout_spec(src_layout_file)
        else:
            raise FileNotFoundError("未提供有效的 layout_spec，且未找到源 layout_spec.json。")

        if fig_dir is None and spec["source"].get("output_dir"):
            fig_dir = Path(spec["source"]["output_dir"]).expanduser().resolve()
        if fig_dir is not None:
            spec["source"]["output_dir"] = str(fig_dir)
            render_src = fig_dir / RENDER_SOURCE_FILENAME
            if render_src.is_file():
                spec["source"]["script_path"] = str(render_src.resolve())

        saved_at = _utc_now_iso()
        spec["source"]["saved_at"] = saved_at
        fallback_name = fig_dir.name if fig_dir is not None else "layout"
        safe_name = _sanitize_layout_name(name, fallback=fallback_name)

        if save_path is not None:
            target = save_path.expanduser().resolve()
            if not target.name.lower().endswith(".json"):
                target = target.with_name(target.name + SAVED_LAYOUT_SUFFIX)
        else:
            layouts_dir = project_dir.expanduser().resolve() / SAVED_LAYOUTS_DIRNAME
            target = layouts_dir / f"{safe_name}{SAVED_LAYOUT_SUFFIX}"

        script_path = spec["source"].get("script_path")
        script_missing = not (bool(script_path) and Path(script_path).is_file())
        missing_inputs = _check_missing_inputs(spec["source"].get("inputs", []))
        preview_path = _find_preview_path(fig_dir)

        project_payload: dict[str, Any] = {
            "format": "opengis-layout-project",
            "version": LAYOUT_SPEC_VERSION,
            "name": safe_name,
            "saved_at": saved_at,
            "figure_dir": str(fig_dir) if fig_dir is not None else None,
            "layout_spec_path": str(src_layout_file.resolve()) if (src_layout_file is not None and src_layout_file.is_file()) else None,
            "preview_path": preview_path,
            "script_path": script_path,
            "layout_spec": spec,
        }
        _atomic_write_json(target, project_payload)
        return {
            "ok": True,
            "name": safe_name,
            "path": str(target.resolve()),
            "saved_at": saved_at,
            "figure_dir": project_payload["figure_dir"],
            "layout_spec_path": project_payload["layout_spec_path"],
            "preview_path": preview_path,
            "script_path": script_path,
            "script_missing": script_missing,
            "missing_inputs": missing_inputs,
            "layout_spec": spec,
        }

    def list_saved_layouts(self, project_dir: Path) -> list[dict[str, Any]]:
        """列出工作区 `.opengis_layouts/` 下所有已保存的 `.ogis-layout.json` 布局工程。"""
        layouts_dir = project_dir.expanduser().resolve() / SAVED_LAYOUTS_DIRNAME
        if not layouts_dir.is_dir():
            return []
        entries: list[dict[str, Any]] = []
        for file_path in sorted(layouts_dir.glob(f"*{SAVED_LAYOUT_SUFFIX}"), key=lambda p: p.stat().st_mtime_ns, reverse=True):
            try:
                raw = json.loads(file_path.read_text(encoding="utf-8"))
                if not isinstance(raw, dict):
                    continue
                spec = validate_layout_spec(raw.get("layout_spec") if "layout_spec" in raw else raw)
            except Exception:
                continue
            fig_dir_raw = raw.get("figure_dir") or spec["source"].get("output_dir")
            fig_dir = Path(fig_dir_raw) if fig_dir_raw else None
            preview_raw = raw.get("preview_path")
            preview_path = str(preview_raw) if (preview_raw and Path(preview_raw).is_file()) else _find_preview_path(fig_dir)
            script_path = raw.get("script_path") or spec["source"].get("script_path")
            inputs = spec["source"].get("inputs", [])
            entries.append({
                "name": str(raw.get("name") or file_path.name[: -len(SAVED_LAYOUT_SUFFIX)]),
                "saved_at": str(raw.get("saved_at") or spec["source"].get("saved_at") or ""),
                "path": str(file_path.resolve()),
                "figure_dir": str(fig_dir) if fig_dir is not None else None,
                "preview_path": preview_path,
                "script_path": script_path,
                "script_missing": not (bool(script_path) and Path(script_path).is_file()),
                "inputs_count": len(inputs),
                "missing_inputs": _check_missing_inputs(inputs),
            })
        return entries

    def open_layout_project(self, path: Path, *, authorize_path: Any = None) -> dict[str, Any]:
        """按 `.ogis-layout.json` 路径加载布局工程详情（也兼容直接打开 `layout_spec.json`）。"""
        target = path.expanduser().resolve()
        if not target.is_file():
            raise FileNotFoundError(f"未找到布局工程文件：{target}")
        raw = json.loads(target.read_text(encoding="utf-8"))
        if not isinstance(raw, dict):
            raise ValueError("布局工程文件必须是 JSON 对象。")
        is_wrapper = isinstance(raw.get("layout_spec"), dict)
        spec = validate_layout_spec(raw["layout_spec"] if is_wrapper else raw)
        fig_dir_raw = raw.get("figure_dir") if is_wrapper else spec["source"].get("output_dir")
        fig_dir = Path(fig_dir_raw).expanduser().resolve() if fig_dir_raw else (target.parent if not is_wrapper else None)
        preview_raw = raw.get("preview_path") if is_wrapper else None
        preview_path = str(preview_raw) if (preview_raw and Path(preview_raw).is_file()) else _find_preview_path(fig_dir)
        script_path = (raw.get("script_path") if is_wrapper else None) or spec["source"].get("script_path")
        if fig_dir is not None and (not script_path or not Path(script_path).is_file()):
            cand_script = fig_dir / RENDER_SOURCE_FILENAME
            if cand_script.is_file():
                script_path = str(cand_script.resolve())
                spec["source"]["script_path"] = script_path
        inputs = spec["source"].get("inputs", [])
        name = str(raw.get("name") or _sanitize_layout_name(target.name))
        saved_at = str(raw.get("saved_at") or spec["source"].get("saved_at") or "")
        return {
            "ok": True,
            "name": name,
            "path": str(target),
            "saved_at": saved_at,
            "figure_dir": str(fig_dir) if fig_dir is not None else None,
            "layout_spec_path": (
                raw.get("layout_spec_path")
                if is_wrapper
                else str(target)
            ),
            "preview_path": preview_path,
            "script_path": script_path,
            "script_missing": not (bool(script_path) and Path(script_path).is_file()),
            "missing_inputs": _check_missing_inputs(inputs),
            "revisions": _read_revisions(fig_dir, authorize_path) if fig_dir else [],
            "layout_spec": spec,
        }

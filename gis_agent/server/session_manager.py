"""Session management, worker execution queue, SSE broadcast bus, and HIL WorkspaceContext binding."""
from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass, field
import json
import math
import os
from pathlib import Path
import queue
import re
from tempfile import NamedTemporaryFile
from threading import Event, RLock, Thread
import time
from typing import Any, Callable
from uuid import uuid4

from gis_agent.adapters.stubs import ExecutionPolicy, WorkspaceContext
from gis_agent.application import open_conversation
from gis_agent.config import AppConfig
from gis_agent.core.events import AgentEvent
from gis_agent.core.planning import Plan
from gis_agent.persistence.evidence import tool_result
from gis_agent.persistence.executions import ExecutionHistory
from gis_agent.persistence.interaction import latest_outcome
from gis_agent.persistence.sessions import SessionStore, folder_sessions
from gis_agent.server.figure_service import FigureService
from gis_agent.server.workspace_service import WorkspaceService

AOI_INLINE_LIMIT_BYTES = 2048


def _finite_number(value: Any) -> bool:
    if type(value) not in (int, float):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


def _layer_symbol_options(item: dict[str, Any], kind: str) -> dict[str, Any]:
    if kind == "raster":
        center = item.get("vcenter")
        return {"vcenter": center} if _finite_number(center) else {}
    options = {}
    if item.get("pointShape") in ("circle", "square", "triangle", "diamond", "star", "cross"):
        options["pointShape"] = item["pointShape"]
    color = item.get("pointStrokeColor")
    if isinstance(color, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", color):
        options["pointStrokeColor"] = color
    for key, low, high in (("pointSize", 2, 18), ("pointStrokeWidth", 0, 3)):
        value = item.get(key)
        if _finite_number(value) and low <= value <= high:
            options[key] = value
    return options


def _clean_breaks(raw: Any) -> list[float] | None:
    if not isinstance(raw, list) or not 2 <= len(raw) <= 11:
        return None
    values: list[float] = []
    for value in raw:
        if not _finite_number(value):
            return None
        values.append(float(value))
    # Interior boundaries are strictly increasing. A final singleton can equal the maximum.
    if any(left >= right for left, right in zip(values, values[1:-1])) or values[-2] > values[-1]:
        return None
    return values


def _vector_range(raw: Any) -> list[float] | None:
    if not isinstance(raw, list) or len(raw) != 2 or not all(_finite_number(x) for x in raw):
        return None
    return [float(raw[0]), float(raw[1])] if raw[0] <= raw[1] else None


def _calls_path(store: SessionStore) -> Path:
    return store.root / f"{store.session_id}.calls.jsonl"


def _session_layers_path(output_dir: Path) -> Path:
    return output_dir / "session_layers.json"


def _normalize_layer_uri(raw: str) -> tuple[str, str]:
    """Return (clean_file_path_str, normalized_full_uri) supporting |layername=..."""
    raw_path, sep, layer_part = raw.partition("|layername=")
    clean_resolved = str(Path(raw_path).expanduser().resolve())
    if sep:
        return clean_resolved, f"{clean_resolved}|layername={layer_part.split('|', 1)[0]}"
    return clean_resolved, clean_resolved


def _read_session_layers_doc(output_dir: Path) -> tuple[list[dict[str, Any]], str | None]:
    path = _session_layers_path(output_dir)
    if not path.is_file():
        return [], None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return [], None
    active_crs: str | None = None
    if isinstance(data, dict):
        items = data.get("layers")
        raw_crs = data.get("active_crs")
        if isinstance(raw_crs, str) and raw_crs.strip():
            active_crs = raw_crs.strip()
    elif isinstance(data, list):
        items = data
    else:
        return [], None
    if not isinstance(items, list):
        return [], active_crs
    return [item for item in items if isinstance(item, dict) and isinstance(item.get("path"), str) and item["path"].strip()], active_crs


def _write_session_layers(output_dir: Path, layers: list[dict[str, Any]], *, active_crs: str | None = None) -> Path:
    output_dir.mkdir(parents=True, exist_ok=True)
    target = _session_layers_path(output_dir)
    payload: dict[str, Any] = {"version": 1, "layers": layers}
    if active_crs:
        payload["active_crs"] = active_crs
    with NamedTemporaryFile(mode="w", encoding="utf-8", dir=output_dir, delete=False, suffix=".tmp") as stream:
        json.dump(payload, stream, ensure_ascii=False, indent=2)
    Path(stream.name).replace(target)
    return target


def _norm_layer_key(raw: str) -> str:
    if not raw or not isinstance(raw, str):
        return ""
    raw_path, sep, layer_part = raw.partition("|layername=")
    norm = os.path.normcase(str(Path(raw_path).expanduser().resolve()))
    if sep:
        return f"{norm}|layername={layer_part.split('|', 1)[0]}"
    return norm


def _collect_finish_result_paths(store: SessionStore, messages: list[dict[str, Any]]) -> tuple[set[str], list[str]]:
    """Return (normalized result keys, raw result paths in declaration order) from accepted finish_task calls."""
    call_artifacts: dict[str, list[str]] = {}
    for msg in messages:
        if msg.get("role") != "assistant":
            continue
        for tc in msg.get("tool_calls") or ():
            fn = tc.get("function") or {}
            if fn.get("name") != "finish_task":
                continue
            call_id = str(tc.get("id") or "")
            raw_args = fn.get("arguments")
            parsed_args: dict[str, Any] = {}
            if isinstance(raw_args, str):
                try:
                    parsed_args = json.loads(raw_args)
                except Exception:
                    parsed_args = {}
            elif isinstance(raw_args, dict):
                parsed_args = raw_args
            arts = [str(p) for p in (parsed_args.get("artifacts") or []) if isinstance(p, str)]
            if call_id:
                call_artifacts[call_id] = arts

    result_keys: set[str] = set()
    ordered_paths: list[str] = []
    seen_keys: set[str] = set()
    for msg in messages:
        if msg.get("role") != "tool":
            continue
        cid = str(msg.get("tool_call_id") or "")
        if cid not in call_artifacts:
            continue
        try:
            res = tool_result(store, msg)
        except Exception:
            try:
                res = json.loads(str(msg.get("content") or "{}"))
            except Exception:
                res = {}
        if not isinstance(res, dict) or res.get("ok") is not True:
            continue
        paths = [str(p) for p in (res.get("artifacts") or call_artifacts[cid]) if isinstance(p, str)]
        for p in paths:
            key = _norm_layer_key(p)
            if key and key not in seen_keys:
                seen_keys.add(key)
                result_keys.add(key)
                ordered_paths.append(p)
    return result_keys, ordered_paths


def _extract_row_output_paths(row: dict[str, Any]) -> list[str]:
    paths: list[str] = []
    candidates = [
        row.get("outputs"),
        (row.get("result") or {}).get("outputs") if isinstance(row.get("result"), dict) else None,
        (row.get("links") or {}).get("outputs") if isinstance(row.get("links"), dict) else None,
        (row.get("facts") or {}).get("outputs") if isinstance(row.get("facts"), dict) else None,
    ]
    for container in candidates:
        if isinstance(container, list):
            for item in container:
                if isinstance(item, dict):
                    p = item.get("path") or item.get("source")
                    if isinstance(p, str):
                        paths.append(p)
                elif isinstance(item, str):
                    paths.append(item)
        elif isinstance(container, dict):
            for val in container.values():
                if isinstance(val, str):
                    paths.append(val)
    return paths


def _read_record_safe(store: SessionStore) -> list[dict[str, Any]]:
    """Read session messages safely across concurrent Windows atomic file replacements."""
    for delay in (0.02, 0.04, 0.08, 0.12, 0.16, 0.0):
        try:
            return store.read_record()
        except (PermissionError, FileNotFoundError, json.JSONDecodeError):
            if delay == 0.0:
                raise
            time.sleep(delay)
    return []


def _estimate_usage_from_calls(calls_path: Path) -> dict[str, Any]:
    if not calls_path.is_file():
        return {
            "calls": 0,
            "prompt_tokens": 0,
            "cached_tokens": 0,
            "completion_tokens": 0,
            "cache_hit_ratio": 0.0,
            "estimated_cny": 0.0,
        }
    prompt_total = 0
    cached_total = 0
    completion_total = 0
    calls = 0
    for line in calls_path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        try:
            row = json.loads(line)
        except Exception:
            continue
        calls += 1
        usage = row.get("usage") or {}
        pt = int(usage.get("prompt_tokens") or 0)
        ct = int(usage.get("completion_tokens") or 0)
        ch = usage.get("prompt_cache_hit_tokens")
        if ch is None:
            ch = (usage.get("prompt_tokens_details") or {}).get("cached_tokens") or 0
        prompt_total += pt
        cached_total += int(ch or 0)
        completion_total += ct
    uncached = max(0, prompt_total - cached_total)
    # Standard DeepSeek off-peak baseline estimate (0.02 hit / 1.00 miss / 4.00 out CNY per 1M)
    est_cny = (cached_total * 0.02 + uncached * 1.0 + completion_total * 4.0) / 1_000_000.0
    ratio = (cached_total / prompt_total) if prompt_total > 0 else 0.0
    return {
        "calls": calls,
        "prompt_tokens": prompt_total,
        "cached_tokens": cached_total,
        "completion_tokens": completion_total,
        "cache_hit_ratio": round(ratio, 4),
        "estimated_cny": round(est_cny, 4),
    }


@dataclass
class _SessionRuntime:
    session_id: str
    lock: RLock = field(default_factory=RLock)
    busy: bool = False
    reviewing: bool = False
    cancel_event: Event | None = None
    subscribers: set[queue.Queue[dict[str, Any]]] = field(default_factory=set)
    event_seq: int = 0


class SessionManager:
    """Thread-safe coordinator binding Ring 2 headless Conversations to Ring 3 HTTP/SSE clients."""

    def __init__(
        self,
        workspace: WorkspaceService,
        figures: FigureService,
        *,
        conversation_factory: Callable[..., Any] = open_conversation,
    ) -> None:
        self.workspace = workspace
        self.figures = figures
        self.conversation_factory = conversation_factory
        self._lock = RLock()
        self._sessions: dict[str, _SessionRuntime] = {}

    def _runtime(self, session_id: str) -> _SessionRuntime:
        with self._lock:
            rt = self._sessions.get(session_id)
            if rt is None:
                rt = _SessionRuntime(session_id=session_id)
                self._sessions[session_id] = rt
            return rt

    def _publish_sse(self, session_id: str, event_type: str, payload: dict[str, Any]) -> None:
        rt = self._runtime(session_id)
        with rt.lock:
            rt.event_seq += 1
            msg = {"id": rt.event_seq, "type": event_type, "session_id": session_id, "payload": payload}
            dead: list[queue.Queue[dict[str, Any]]] = []
            for q in rt.subscribers:
                try:
                    q.put_nowait(msg)
                except queue.Full:
                    dead.append(q)
            for q in dead:
                rt.subscribers.discard(q)

    def subscribe(self, session_id: str) -> tuple[_SessionRuntime, queue.Queue[dict[str, Any]]]:
        rt = self._runtime(session_id)
        q: queue.Queue[dict[str, Any]] = queue.Queue(maxsize=500)
        with rt.lock:
            rt.subscribers.add(q)
        return rt, q

    def unsubscribe(self, session_id: str, q: queue.Queue[dict[str, Any]]) -> None:
        rt = self._runtime(session_id)
        with rt.lock:
            rt.subscribers.discard(q)

    def list_sessions(self) -> list[dict[str, Any]]:
        cfg = self.workspace.load_config()
        cfg.session_root.mkdir(parents=True, exist_ok=True)
        items: list[dict[str, Any]] = []
        for sid in folder_sessions(cfg.session_root):
            store = SessionStore(cfg.session_root, sid)
            rt = self._runtime(sid)
            messages = _read_record_safe(store)
            outcome = latest_outcome(store, messages) if messages else None
            usage = _estimate_usage_from_calls(_calls_path(store))
            items.append({
                "session_id": sid,
                "title": next((
                    msg["content"].strip()[:36] for msg in messages
                    if msg.get("role") == "user" and msg.get("origin") != "program"
                    and isinstance(msg.get("content"), str) and msg["content"].strip()
                ), ""),
                "busy": rt.busy,
                "waiting": bool(outcome and outcome.get("status") == "needs_input"),
                "status": outcome.get("status") if outcome else ("empty" if not messages else "idle"),
                "message_count": len(messages),
                "usage": usage,
                "mtime_ns": store.path.stat().st_mtime_ns if store.path.exists() else 0,
            })
        return items

    def create_session(self, session_id: str | None = None) -> dict[str, Any]:
        cfg = self.workspace.load_config()
        cfg.session_root.mkdir(parents=True, exist_ok=True)
        sid = (session_id or uuid4().hex[:12]).strip()
        store = SessionStore(cfg.session_root, sid)
        store.create()
        (cfg.output_root / sid).mkdir(parents=True, exist_ok=True)
        return {"session_id": sid, "output_dir": str((cfg.output_root / sid).resolve())}

    def get_session_detail(self, session_id: str) -> dict[str, Any]:
        cfg = self.workspace.load_config()
        store = SessionStore(cfg.session_root, session_id)
        messages = _read_record_safe(store)
        plan = Plan.from_messages(messages)
        waiting = latest_outcome(store, messages) if messages else None
        if waiting and waiting.get("status") != "needs_input":
            waiting = None
        output_dir = cfg.output_root / session_id
        history_rows = ExecutionHistory(store, output_dir).rows() if messages else []
        rt = self._runtime(session_id)
        usage = _estimate_usage_from_calls(_calls_path(store))
        figures = self.figures.list_figures(output_dir)

        result_keys, result_paths = _collect_finish_result_paths(store, messages)
        cfg_roots = (self.workspace.project_dir.resolve(), cfg.output_root.resolve(), cfg.session_root.resolve())

        persisted_raw, persisted_crs = _read_session_layers_doc(output_dir)
        persisted_raw.sort(key=lambda item: int(item.get("order", 0)) if isinstance(item.get("order"), (int, float)) else 0)
        persisted_layers: list[dict[str, Any]] = []
        seen_keys: set[str] = set()
        for item in persisted_raw:
            raw_p = str(item.get("path") or "").strip()
            if not raw_p:
                continue
            try:
                clean_file, norm_uri = _normalize_layer_uri(raw_p)
            except OSError:
                continue
            clean_path = Path(clean_file)
            if not clean_path.exists():
                continue
            if not any(clean_path.is_relative_to(root) for root in cfg_roots):
                try:
                    self.workspace.attach_file(str(clean_path))
                except Exception:
                    continue
            key = _norm_layer_key(norm_uri)
            if not key or key in seen_keys:
                continue
            seen_keys.add(key)
            classified = self.workspace._classify_path(clean_path)
            raw_kind = str(item.get("kind") or "")
            kind = raw_kind if raw_kind in {"vector", "raster"} else (classified if classified in {"vector", "raster"} else "vector")
            raw_role = str(item.get("role") or "")
            role = raw_role if raw_role in {"input", "intermediate", "result"} else ("result" if key in result_keys else "input")
            entry: dict[str, Any] = {
                "path": norm_uri,
                "name": clean_path.name,
                "kind": kind,
                "role": role,
                "order": int(item.get("order", len(persisted_layers))) if isinstance(item.get("order"), (int, float)) else len(persisted_layers),
            }
            if isinstance(item.get("visible"), bool):
                entry["visible"] = item["visible"]
            if isinstance(item.get("opacity"), (int, float)) and not isinstance(item.get("opacity"), bool):
                entry["opacity"] = max(0.0, min(1.0, float(item["opacity"])))
            if isinstance(item.get("color"), str) and item["color"]:
                entry["color"] = item["color"]
            if isinstance(item.get("band"), int) and not isinstance(item.get("band"), bool):
                entry["band"] = item["band"]
            if isinstance(item.get("colormap"), str) and item["colormap"]:
                entry["colormap"] = item["colormap"]
            if "styleField" in item:
                sf = item.get("styleField")
                entry["styleField"] = str(sf) if isinstance(sf, str) and sf else None
            if isinstance(item.get("useColormapForExport"), bool):
                entry["useColormapForExport"] = item["useColormapForExport"]
            if isinstance(item.get("classifyMethod"), str) and item["classifyMethod"]:
                entry["classifyMethod"] = item["classifyMethod"]
            if isinstance(item.get("numClasses"), int) and not isinstance(item.get("numClasses"), bool):
                entry["numClasses"] = max(2, min(12, item["numClasses"]))
            if isinstance(item.get("vectorStyleMode"), str) and item["vectorStyleMode"] in {"single", "unique", "graduated", "continuous", "proportional"}:
                entry["vectorStyleMode"] = item["vectorStyleMode"]
            if isinstance(item.get("vectorClassifyMethod"), str) and item["vectorClassifyMethod"] in {"jenks", "quantile", "equal_interval", "stddev", "geometric"}:
                entry["vectorClassifyMethod"] = item["vectorClassifyMethod"]
            if isinstance(item.get("vectorNumClasses"), int) and not isinstance(item.get("vectorNumClasses"), bool):
                entry["vectorNumClasses"] = max(3, min(10, item["vectorNumClasses"]))
            entry.update(_layer_symbol_options(item, kind))
            clean_breaks = _clean_breaks(item.get("breaks")) if kind == "vector" else None
            if clean_breaks is not None:
                entry["breaks"] = clean_breaks
            if isinstance(item.get("vectorCategories"), list):
                entry["vectorCategories"] = [str(c) for c in item["vectorCategories"][:64]]
            if (vector_range := _vector_range(item.get("vectorRange"))) is not None:
                entry["vectorRange"] = vector_range
            if isinstance(item.get("vectorColormap"), str) and item["vectorColormap"]:
                entry["vectorColormap"] = item["vectorColormap"]
            if isinstance(item.get("useStyleForExport"), bool):
                entry["useStyleForExport"] = item["useStyleForExport"]
            persisted_layers.append(entry)

        discovered_layers: list[dict[str, Any]] = []
        for row in history_rows:
            for p in _extract_row_output_paths(row):
                clean_file = p.split("|layername=", 1)[0]
                key = _norm_layer_key(p)
                if key and key not in seen_keys and Path(clean_file).exists():
                    kind = self.workspace._classify_path(Path(clean_file))
                    if kind in {"vector", "raster"}:
                        seen_keys.add(key)
                        discovered_layers.append({
                            "path": p,
                            "name": Path(clean_file).name,
                            "kind": kind,
                            "role": "result" if key in result_keys else "intermediate",
                        })
        for p in result_paths:
            clean_file = p.split("|layername=", 1)[0]
            key = _norm_layer_key(p)
            if key and key not in seen_keys and Path(clean_file).exists():
                kind = self.workspace._classify_path(Path(clean_file))
                if kind in {"vector", "raster"}:
                    seen_keys.add(key)
                    discovered_layers.append({
                        "path": p,
                        "name": Path(clean_file).name,
                        "kind": kind,
                        "role": "result",
                    })

        merged_layers = [*persisted_layers, *discovered_layers]

        return {
            "session_id": session_id,
            "busy": rt.busy,
            "output_dir": str(output_dir.resolve()),
            "plan": plan.snapshot(),
            "waiting": waiting,
            "messages": messages,
            "executions": history_rows,
            "figures": figures,
            "layers": merged_layers,
            "active_crs": persisted_crs,
            "usage": usage,
        }

    def save_session_layers(
        self,
        session_id: str,
        layers: list[dict[str, Any]],
        *,
        active_crs: str | None = None,
    ) -> dict[str, Any]:
        cfg = self.workspace.load_config()
        output_dir = cfg.output_root / session_id
        saved: list[dict[str, Any]] = []
        skipped = 0
        seen: set[str] = set()
        for idx, item in enumerate(layers):
            if not isinstance(item, dict):
                skipped += 1
                continue
            raw_p = str(item.get("path") or "").strip()
            if not raw_p:
                skipped += 1
                continue
            try:
                authorized = self.workspace.authorize_path(raw_p)
                _, sep, layer_part = raw_p.partition("|layername=")
                norm_uri = f"{authorized}|layername={layer_part.split('|', 1)[0]}" if sep else str(authorized)
            except (PermissionError, ValueError, OSError):
                skipped += 1
                continue
            key = _norm_layer_key(norm_uri)
            if not key or key in seen:
                continue
            seen.add(key)
            classified = self.workspace._classify_path(authorized)
            raw_kind = str(item.get("kind") or "")
            kind = raw_kind if raw_kind in {"vector", "raster"} else (classified if classified in {"vector", "raster"} else "vector")
            raw_role = str(item.get("role") or "")
            role = raw_role if raw_role in {"input", "intermediate", "result"} else "input"
            order_val = item.get("order")
            order_int = int(order_val) if isinstance(order_val, (int, float)) and not isinstance(order_val, bool) else idx
            record: dict[str, Any] = {
                "path": norm_uri,
                "kind": kind,
                "role": role,
                "visible": bool(item.get("visible", True)),
                "opacity": max(0.0, min(1.0, float(item.get("opacity", 1.0)))) if isinstance(item.get("opacity"), (int, float)) and not isinstance(item.get("opacity"), bool) else 1.0,
                "color": str(item.get("color") or "#0f766e"),
                "band": int(item.get("band", 1)) if isinstance(item.get("band"), int) and not isinstance(item.get("band"), bool) else 1,
                "colormap": str(item.get("colormap") or "viridis"),
                "styleField": str(item["styleField"]) if isinstance(item.get("styleField"), str) and item["styleField"] else None,
                "order": order_int,
                "useColormapForExport": bool(item.get("useColormapForExport", False)),
                "classifyMethod": str(item["classifyMethod"]) if isinstance(item.get("classifyMethod"), str) and item["classifyMethod"] else None,
                "numClasses": max(2, min(12, int(item["numClasses"]))) if isinstance(item.get("numClasses"), int) and not isinstance(item.get("numClasses"), bool) else None,
                "vectorStyleMode": str(item["vectorStyleMode"]) if isinstance(item.get("vectorStyleMode"), str) and item["vectorStyleMode"] in {"single", "unique", "graduated", "continuous", "proportional"} else None,
                "vectorClassifyMethod": str(item["vectorClassifyMethod"]) if isinstance(item.get("vectorClassifyMethod"), str) and item["vectorClassifyMethod"] in {"jenks", "quantile", "equal_interval", "stddev", "geometric"} else None,
                "vectorNumClasses": max(3, min(10, int(item["vectorNumClasses"]))) if isinstance(item.get("vectorNumClasses"), int) and not isinstance(item.get("vectorNumClasses"), bool) else None,
                "vectorCategories": [str(c) for c in item["vectorCategories"][:64]] if isinstance(item.get("vectorCategories"), list) else None,
                "vectorRange": _vector_range(item.get("vectorRange")),
                "vectorColormap": str(item["vectorColormap"]) if isinstance(item.get("vectorColormap"), str) and item["vectorColormap"] else None,
                "useStyleForExport": bool(item.get("useStyleForExport", False)),
            }
            record.update(_layer_symbol_options(item, kind))
            clean_breaks = _clean_breaks(item.get("breaks")) if kind == "vector" else None
            if clean_breaks is not None:
                record["breaks"] = clean_breaks
            saved.append(record)
        saved.sort(key=lambda x: x["order"])
        clean_crs = (active_crs or "").strip() or None
        _write_session_layers(output_dir, saved, active_crs=clean_crs)
        return {"ok": True, "session_id": session_id, "layers": saved, "active_crs": clean_crs, "skipped": skipped}

    def get_executions(self, session_id: str, execution_id: str | None = None, section: str = "summary", cursor: int = 0) -> dict[str, Any]:
        cfg = self.workspace.load_config()
        store = SessionStore(cfg.session_root, session_id)
        output_dir = cfg.output_root / session_id
        history = ExecutionHistory(store, output_dir)
        if execution_id:
            return history.query(execution_id=execution_id, section=section, cursor=cursor, max_characters=8000)
        return {"ok": True, "items": history.rows()}

    def _build_workspace_context(
        self,
        raw: dict[str, Any] | None,
        output_dir: Path,
    ) -> WorkspaceContext | None:
        preferences = self.workspace.preferences()
        if not raw and not preferences:
            return None
        raw = raw or {}
        drawn_geom = raw.get("drawn_geometry_geojson")
        drawn_bbox = raw.get("drawn_bbox_wgs84")
        if isinstance(drawn_geom, dict):
            serialized = json.dumps(drawn_geom, ensure_ascii=False)
            if len(serialized.encode("utf-8")) > AOI_INLINE_LIMIT_BYTES:
                output_dir.mkdir(parents=True, exist_ok=True)
                aoi_path = (output_dir / "_user_aoi.geojson").resolve()
                fc = (
                    drawn_geom
                    if drawn_geom.get("type") == "FeatureCollection"
                    else {"type": "FeatureCollection", "features": [{"type": "Feature", "properties": {}, "geometry": drawn_geom}]}
                )
                aoi_path.write_text(json.dumps(fc, ensure_ascii=False, indent=2), encoding="utf-8")
                coords = drawn_geom.get("coordinates")
                vcount = str(coords).count("[")
                drawn_geom = {
                    "aoi_file": str(aoi_path),
                    "bbox_wgs84": drawn_bbox,
                    "geometry_type": drawn_geom.get("type", "Polygon"),
                    "vertex_count_approx": vcount,
                }

        clicked = raw.get("clicked_point_wgs84")
        policy = raw.get("execution_policy", (preferences or {}).get("execution_policy", "auto"))
        if policy not in {"auto", "plan_first", "step_review"}:
            policy = "auto"

        raw_layer_cmaps = raw.get("layer_colormaps") or ()
        layer_colormaps: list[dict[str, Any]] = []
        if isinstance(raw_layer_cmaps, (list, tuple)):
            for item in raw_layer_cmaps:
                if not isinstance(item, dict) or not item.get("path") or not item.get("colormap"):
                    continue
                entry_cmap: dict[str, Any] = {
                    "path": str(item["path"]),
                    "name": str(item.get("name") or Path(str(item["path"]).split("|layername=", 1)[0]).name),
                    "band": int(item.get("band", 1)) if isinstance(item.get("band"), int) and not isinstance(item.get("band"), bool) else 1,
                    "colormap": str(item["colormap"]),
                    "discrete": bool(item.get("discrete", False)),
                }
                if isinstance(item.get("classify_method"), str) and item["classify_method"]:
                    entry_cmap["classify_method"] = item["classify_method"]
                if isinstance(item.get("num_classes"), int) and not isinstance(item.get("num_classes"), bool):
                    entry_cmap["num_classes"] = max(2, min(12, item["num_classes"]))
                entry_cmap.update(_layer_symbol_options(item, "raster"))
                layer_colormaps.append(entry_cmap)

        raw_layer_styles = raw.get("layer_styles") or ()
        layer_styles: list[dict[str, Any]] = []
        if isinstance(raw_layer_styles, (list, tuple)):
            for item in raw_layer_styles:
                if not isinstance(item, dict) or not item.get("path"):
                    continue
                st_entry: dict[str, Any] = {
                    "path": str(item["path"]),
                    "name": str(item.get("name") or Path(str(item["path"]).split("|layername=", 1)[0]).name),
                    "style_mode": str(item.get("style_mode") or "single"),
                }
                for key in ("field", "classify_method", "colormap", "color"):
                    if isinstance(item.get(key), str) and item[key]:
                        st_entry[key] = item[key]
                if isinstance(item.get("num_classes"), int) and not isinstance(item.get("num_classes"), bool):
                    st_entry["num_classes"] = max(3, min(10, item["num_classes"]))
                clean_breaks = _clean_breaks(item.get("breaks"))
                if clean_breaks is not None:
                    st_entry["breaks"] = clean_breaks
                    st_entry["num_classes"] = len(clean_breaks) - 1
                if item.get("marker") in ("o", "s", "^", "D", "*", "P"):
                    st_entry["marker"] = item["marker"]
                layer_styles.append(st_entry)

        inherit_layout_spec_path: str | None = None
        raw_inherit = raw.get("inherit_layout_spec_path")
        if isinstance(raw_inherit, str) and raw_inherit.strip():
            try:
                auth_spec = self.workspace.authorize_path(raw_inherit.strip())
                if auth_spec.is_file():
                    inherit_layout_spec_path = str(auth_spec)
            except Exception:
                inherit_layout_spec_path = None

        return WorkspaceContext(
            selected_layers=tuple(str(x) for x in (raw.get("selected_layers") or ())),
            drawn_bbox_wgs84=tuple(float(x) for x in drawn_bbox) if isinstance(drawn_bbox, (list, tuple)) and len(drawn_bbox) == 4 else None,
            selected_feature_ids=tuple(raw.get("selected_feature_ids") or ()),
            selected_feature_layer=str(raw["selected_feature_layer"]) if raw.get("selected_feature_layer") else None,
            active_crs=str(raw["active_crs"]) if raw.get("active_crs") else None,
            project_path=str(raw.get("project_path") or self.workspace.project_dir),
            visible_layers=tuple(str(x) for x in (raw.get("visible_layers") or ())),
            clicked_point_wgs84=tuple(float(x) for x in clicked) if isinstance(clicked, (list, tuple)) and len(clicked) == 2 else None,
            drawn_geometry_geojson=drawn_geom if isinstance(drawn_geom, dict) else None,
            figure_annotations=tuple(dict(a) for a in (raw.get("figure_annotations") or ()) if isinstance(a, dict)),
            execution_policy=policy,
            cartography_preferences={
                k: v
                for k, v in (preferences or {}).items()
                if k in {"north_style", "scale_style", "label_language", "show_title", "show_graticule"}
            },
            layer_colormaps=tuple(layer_colormaps),
            layer_styles=tuple(layer_styles),
            inherit_layout_spec_path=inherit_layout_spec_path,
        )

    def review_thematic(self, cfg: AppConfig, store: SessionStore, recipe: dict, *, preview: bool) -> dict:
        from gis_agent.server.layout_review import review_layout

        if preview and not cfg.model.supports_images:
            raise ValueError("当前模型未启用图像输入，请取消附带缩略图。")
        key = self.workspace.resolve_api_key(cfg)
        if not key:
            raise ValueError("请在设置中连接模型，或选择本地出图。")
        rt = self._runtime(store.session_id)
        with rt.lock:
            if rt.busy or rt.reviewing:
                raise RuntimeError("当前会话正在处理其他任务，请等待完成。")
            rt.reviewing = True
        try:
            result = self.figures.render_thematic(
                cfg.output_root / store.session_id, recipe,
                review=lambda folder, spec, manifest: review_layout(
                    cfg, key, store, spec, manifest, folder / "preview.png" if preview else None),
            )
            result["usage"] = _estimate_usage_from_calls(_calls_path(store))
            self._publish_sse(store.session_id, "usage_updated", result["usage"])
            return result
        finally:
            with rt.lock:
                rt.reviewing = False

    def _run_turn_async(
        self,
        session_id: str,
        mode: str,
        *,
        text: str = "",
        request_id: str | None = None,
        raw_context: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        cfg = self.workspace.load_config()
        api_key = self.workspace.resolve_api_key(cfg)
        if not api_key:
            raise ValueError(f"尚未配置模型 API Key（环境变量 {cfg.api_key_env} 或系统凭据库）。请先在设置中填写。")

        rt = self._runtime(session_id)
        with rt.lock:
            if rt.busy or rt.reviewing:
                raise RuntimeError("当前会话正在执行任务，请等待完成或先点击停止。")
            rt.busy = True
            cancel_event = Event()
            rt.cancel_event = cancel_event

        try:
            output_dir = cfg.output_root / session_id
            ws_ctx = self._build_workspace_context(raw_context, output_dir)
            store = SessionStore(cfg.session_root, session_id)
            if not store.path.exists():
                store.create()

            def on_event(ev: AgentEvent) -> None:
                self._publish_sse(session_id, ev.type, ev.payload)
                if ev.type == "model_replied":
                    usage = _estimate_usage_from_calls(_calls_path(store))
                    self._publish_sse(session_id, "usage_updated", usage)

            def worker() -> None:
                try:
                    with self.conversation_factory(
                        cfg,
                        session_id,
                        api_key=api_key,
                        on_event=on_event,
                        workspace_context=ws_ctx,
                        cancel_event=cancel_event,
                    ) as conv:
                        if mode == "send":
                            outcome = conv.send(text)
                        elif mode == "reply":
                            outcome = conv.reply(text, request_id=request_id)
                        else:
                            outcome = conv.resume()
                    self._publish_sse(
                        session_id,
                        "session_settled",
                        {"outcome": outcome, "usage": _estimate_usage_from_calls(_calls_path(store))},
                    )
                except Exception as error:
                    self._publish_sse(session_id, "error", {"error": str(error)})
                finally:
                    with rt.lock:
                        rt.busy = False
                        rt.cancel_event = None

            Thread(target=worker, daemon=True, name=f"opengis-worker-{session_id}").start()
            return {"ok": True, "session_id": session_id, "accepted": True}
        except Exception:
            with rt.lock:
                rt.busy = False
                rt.cancel_event = None
            raise

    def send_message(self, session_id: str, text: str, workspace_context: dict[str, Any] | None = None) -> dict[str, Any]:
        if not isinstance(text, str) or not text.strip():
            raise ValueError("消息内容不能为空。")
        return self._run_turn_async(session_id, "send", text=text.strip(), raw_context=workspace_context)

    def reply_checkpoint(
        self,
        session_id: str,
        *,
        text: str,
        request_id: str | None = None,
        option_id: str | None = None,
        workspace_context: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        composed = text.strip() if text else ""
        if option_id and not composed:
            composed = f"选择方案：{option_id}"
        elif option_id:
            composed = f"[所选选项: {option_id}] {composed}"
        if not composed:
            raise ValueError("回复或所选选项不能为空。")
        return self._run_turn_async(
            session_id, "reply", text=composed, request_id=request_id, raw_context=workspace_context,
        )

    def stop_session(self, session_id: str) -> dict[str, Any]:
        rt = self._runtime(session_id)
        with rt.lock:
            if not rt.busy or rt.cancel_event is None:
                return {"ok": True, "session_id": session_id, "stopping": False}
            rt.cancel_event.set()
            return {"ok": True, "session_id": session_id, "stopping": True}

    def cancel_checkpoint(self, session_id: str) -> dict[str, Any]:
        cfg = self.workspace.load_config()
        api_key = self.workspace.resolve_api_key(cfg) or "cancel-only"
        with self.conversation_factory(cfg, session_id, api_key=api_key) as conv:
            res = conv.cancel()
        self._publish_sse(session_id, "session_settled", {"outcome": res})
        return res

    def shutdown(self) -> None:
        with self._lock:
            runtimes = list(self._sessions.values())
        for rt in runtimes:
            with rt.lock:
                if rt.cancel_event is not None:
                    rt.cancel_event.set()

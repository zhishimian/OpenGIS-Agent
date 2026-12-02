"""ArcGIS Pro (`arcpy`) 静态双工具契约：search_arcpy_tools 与 run_arcpy_tool。"""
from __future__ import annotations

from pathlib import Path
from threading import Event
from typing import Any

from gis_agent.integrations.arcgis.catalog import ARCPY_CATALOG, search_catalog
from gis_agent.integrations.arcgis.client import ArcGISProClient
from gis_agent.tools.base import Tool

_OUTPUT_PARAM_KEYS = (
    "out_feature_class",
    "out_dataset",
    "out_raster",
    "out_table",
    "out_features",
    "out_polygon_features",
    "out_text_file",
    "save_raster_to",
)


def _is_protected(target_raw: str, resolved_protected: list[Path]) -> Path | None:
    clean = target_raw.split("|layername=", 1)[0]
    p = Path(clean).expanduser().resolve()
    for root in resolved_protected:
        if p == root or p.is_relative_to(root):
            return p
    return None


def run_arcpy_tool(
    client: ArcGISProClient,
    protected_paths: tuple[Path, ...],
    tool_name: str,
    parameters: dict[str, Any],
    *,
    workspace: str | None = None,
    extension: str | None = None,
    overwrite: bool = False,
    save_raster_to: str | None = None,
    timeout_sec: int = 300,
) -> dict[str, Any]:
    if not isinstance(tool_name, str) or not tool_name.strip():
        return {"ok": False, "status": "failed", "error": "必须提供非空 tool_name（如 arcpy.analysis.Buffer）。"}
    clean_tool = tool_name.strip()
    if not isinstance(parameters, dict):
        return {"ok": False, "status": "failed", "tool_name": clean_tool, "error": "parameters 必须是 JSON 对象。"}
    if not isinstance(timeout_sec, int) or not 10 <= timeout_sec <= 900:
        return {"ok": False, "status": "failed", "tool_name": clean_tool, "error": "timeout_sec 必须在 10 到 900 秒之间。"}

    resolved_protected = [p.expanduser().resolve() for p in protected_paths] if protected_paths else []
    if resolved_protected:
        for key in _OUTPUT_PARAM_KEYS:
            val = save_raster_to if key == "save_raster_to" else parameters.get(key)
            if isinstance(val, str) and val.strip():
                hit = _is_protected(val.strip(), resolved_protected)
                if hit is not None:
                    return {
                        "ok": False,
                        "status": "failed",
                        "tool_name": clean_tool,
                        "error": f"禁止将输出写入受保护输入路径：{hit}",
                    }
        # Also block mutating in_features-only tools (e.g. RepairGeometry / Near / BuildNetwork) if input is protected
        spec = next((s for s in ARCPY_CATALOG if s.tool_name.lower() == clean_tool.lower()), None)
        if spec and not any(k in _OUTPUT_PARAM_KEYS for k in spec.required_params):
            for k in ("in_features", "in_network_dataset", "in_dataset"):
                val = parameters.get(k)
                if isinstance(val, str) and val.strip():
                    hit = _is_protected(val.strip(), resolved_protected)
                    if hit is not None:
                        return {
                            "ok": False,
                            "status": "failed",
                            "tool_name": clean_tool,
                            "error": f"原地修改类工具禁止直接作用于受保护输入路径，请先复制到输出目录：{hit}",
                        }

    if extension is None:
        spec = next((s for s in ARCPY_CATALOG if s.tool_name.lower() == clean_tool.lower()), None)
        if spec is not None:
            extension = spec.extension

    # Ensure parent directory exists for explicit file outputs outside .gdb
    for key in _OUTPUT_PARAM_KEYS:
        val = save_raster_to if key == "save_raster_to" else parameters.get(key)
        if isinstance(val, str) and val.strip() and ".gdb" not in val.lower():
            parent = Path(val.strip()).expanduser().parent
            if str(parent) not in {"", "."}:
                parent.mkdir(parents=True, exist_ok=True)

    return client.run_tool(
        clean_tool,
        dict(parameters),
        workspace=workspace,
        extension=extension,
        overwrite=overwrite,
        save_raster_to=save_raster_to,
        timeout_sec=timeout_sec,
    )


def make_arcgis_tools(
    client: ArcGISProClient,
    *,
    protected_paths: tuple[Path, ...] = (),
    cancel_event: Event | None = None,
) -> list[Tool]:
    effective_client = (
        ArcGISProClient(client.propy_launcher, timeout=client.timeout, cancel_event=cancel_event)
        if cancel_event is not None and cancel_event is not client.cancel_event
        else client
    )
    search_tool = Tool(
        name="search_arcpy_tools",
        description=(
            "按关键词检索本机 ArcGIS Pro (arcpy) 高频工具目录，返回准确 tool_name、所需扩展许可与参数列表。"
            "适用于 Network Analyst 路网分析、TopoToRaster、FileGDB 原生拓扑与 3D 分析。"
        ),
        parameters={
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "搜索关键词，如 'service area'、'topo'、'buffer'、'watershed'。"},
                "toolbox": {"type": "string", "description": "可选工具箱过滤：analysis / management / sa / na / 3d / conversion。"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 30, "description": "最多返回条数，默认 12。"},
            },
            "required": ["query"],
            "additionalProperties": False,
        },
        function=lambda query, toolbox=None, limit=12: {
            "ok": True,
            "matches": search_catalog(query, toolbox=toolbox, limit=limit),
        },
    )
    run_tool = Tool(
        name="run_arcpy_tool",
        description=(
            "通过本机 ArcGIS Pro propy.bat 隔离执行单个 arcpy 工具。"
            "调用前先用 search_arcpy_tools 确认 tool_name、参数名与所需扩展许可。"
            "Spatial Analyst 返回 Raster 对象类工具（如 Fill/Slope/Watershed）需传 save_raster_to 落盘。"
        ),
        parameters={
            "type": "object",
            "properties": {
                "tool_name": {"type": "string", "description": "完整工具名，如 'arcpy.analysis.Buffer' 或 'arcpy.sa.TopoToRaster'。"},
                "parameters": {"type": "object", "additionalProperties": True, "description": "传给 arcpy 工具的参数字典。"},
                "workspace": {"type": "string", "description": "可选 arcpy.env.workspace 路径（文件夹或 .gdb）。"},
                "extension": {"type": "string", "description": "可选扩展许可：Spatial / Network / 3D；留空按目录自动识别。"},
                "overwrite": {"type": "boolean", "description": "是否允许覆盖已有输出（默认 false）。"},
                "save_raster_to": {"type": "string", "description": "对返回 Raster 对象的 sa 工具（如 Fill/Watershed/Slope）指定保存文件路径。"},
                "timeout_sec": {"type": "integer", "minimum": 10, "maximum": 900, "description": "超时秒数（10–900，默认 300）。"},
            },
            "required": ["tool_name", "parameters"],
            "additionalProperties": False,
        },
        function=lambda tool_name, parameters, workspace=None, extension=None, overwrite=False, save_raster_to=None, timeout_sec=300: run_arcpy_tool(
            effective_client,
            protected_paths,
            tool_name,
            parameters,
            workspace=workspace,
            extension=extension,
            overwrite=overwrite,
            save_raster_to=save_raster_to,
            timeout_sec=timeout_sec,
        ),
    )
    return [search_tool, run_tool]

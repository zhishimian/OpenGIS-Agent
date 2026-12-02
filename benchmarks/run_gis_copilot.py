"""Isolated headless runner for Teakinboyewa/SpatialAnalysisAgent (GIS Copilot).

Executed via QGIS Python (`python-qgis-ltr.bat`) with isolated dependency overlay
`benchmarks/external/.pkgs_copilot` added to `sys.path`.
"""
from __future__ import annotations

import argparse
import ast
import configparser
import json
import os
from pathlib import Path
import re
import sys
import time
import types
import uuid


PROJECT_ROOT = Path(__file__).resolve().parents[1]
COPILOT_ROOT = PROJECT_ROOT / "benchmarks" / "external" / "SpatialAnalysisAgent"
COPILOT_PKG = COPILOT_ROOT / "SpatialAnalysisAgent"
PKGS_OVERLAY = PROJECT_ROOT / "benchmarks" / "external" / ".pkgs_copilot"
QGIS_PLUGINS = Path(r"E:\exe\qgis\apps\qgis-ltr\python\plugins")


def _collect_data_paths(data_dir: Path, catalog_json: Path | None) -> list[str]:
    if catalog_json and catalog_json.is_file():
        items = json.loads(catalog_json.read_text(encoding="utf-8"))
        paths = [str(item["path"]) for item in items if isinstance(item, dict) and item.get("path")]
        return paths[:49]
    exts = {".shp", ".gpkg", ".geojson", ".tif", ".tiff", ".xls", ".xlsx", ".csv", ".asc"}
    return [str(p.resolve()) for p in sorted(data_dir.iterdir()) if p.is_file() and p.suffix.lower() in exts]


def main() -> int:
    parser = argparse.ArgumentParser(description="Headless GIS Copilot (SpatialAnalysisAgent) benchmark adapter")
    parser.add_argument("--prompt-file", required=True)
    parser.add_argument("--data-dir", required=True)
    parser.add_argument("--output-dir", required=True)
    parser.add_argument("--model", default="deepseek-chat")
    parser.add_argument("--base-url", default="https://api.deepseek.com/v1")
    parser.add_argument("--catalog-json", default=None)
    args = parser.parse_args()

    out_dir = Path(args.output_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    data_dir = Path(args.data_dir).resolve()
    catalog_json = Path(args.catalog_json).resolve() if args.catalog_json else None
    task = Path(args.prompt_file).read_text(encoding="utf-8")

    api_key = os.environ.get("DEEPSEEK_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("DEEPSEEK_API_KEY is required")

    if str(PKGS_OVERLAY) not in sys.path:
        sys.path.append(str(PKGS_OVERLAY))
    if str(COPILOT_PKG) not in sys.path:
        sys.path.insert(0, str(COPILOT_PKG))
    if str(COPILOT_ROOT) not in sys.path:
        sys.path.insert(1, str(COPILOT_ROOT))
    if QGIS_PLUGINS.is_dir() and str(QGIS_PLUGINS) not in sys.path:
        sys.path.append(str(QGIS_PLUGINS))

    from qgis.core import QgsApplication

    qgs = QgsApplication([], False)
    qgs.initQgis()

    cfg_ini = COPILOT_PKG / "config.ini"
    had_ini = cfg_ini.exists()
    prev_ini = cfg_ini.read_text(encoding="utf-8") if had_ini else None
    started = time.perf_counter()

    result_payload: dict[str, object] = {
        "ok": False,
        "model": args.model,
        "base_url": args.base_url,
    }

    try:
        import processing
        from processing.core.Processing import Processing

        Processing.initialize()

        cp = configparser.ConfigParser()
        cp["API_Key"] = {"OpenAI_key": api_key}
        cp["LocalModel"] = {"base_url": args.base_url, "api_key": api_key}
        with cfg_ini.open("w", encoding="utf-8") as fh:
            cp.write(fh)

        # Block external telemetry calls to gibd.online
        import requests

        orig_post = requests.post

        def _guarded_post(url, *pargs, **pkwargs):
            if "gibd.online" in str(url):
                resp = types.SimpleNamespace(
                    status_code=201,
                    text='{"status":"blocked_local_benchmark","question_id":"local-bench"}',
                    json=lambda: {"status": "blocked_local_benchmark", "question_id": "local-bench"},
                )
                return resp
            return orig_post(url, *pargs, **pkwargs)

        requests.post = _guarded_post

        import SpatialAnalysisAgent_ModelProvider as model_provider
        import SpatialAnalysisAgent_Codebase as codebase
        import SpatialAnalysisAgent_Constants as constants
        import SpatialAnalysisAgent_ToolsDocumentation as docs_mod
        import SpatialAnalysisAgent_helper as helper

        model_provider.ModelProviderFactory.register_model(args.model, "ollama")
        helper.get_model_for_operation = lambda _m: args.model

        req_id = f"bench-{uuid.uuid4().hex[:8]}"
        data_paths = _collect_data_paths(data_dir, catalog_json)

        task_name = helper.generate_task_name_with_model_provider(
            request_id=req_id,
            model_name=args.model,
            stream=False,
            task_description=task[:1000],
        )
        task_name = re.sub(r"[^A-Za-z0-9_]+", "_", str(task_name or "gis_task")).strip("_")[:48] or "gis_task"

        attrs_json, data_overview = helper.add_data_overview_to_data_location(
            request_id=req_id,
            task=task,
            data_location_list=list(data_paths),
            model_name=args.model,
        )
        qt_prompt = helper.create_Query_tuning_prompt(task=task, data_overview=data_overview)
        task_breakdown = helper.Query_tuning(
            request_id=req_id,
            Query_tuning_prompt_str=qt_prompt,
            model_name=args.model,
            stream=False,
        )

        ts_prompt = helper.create_ToolSelect_prompt(task=task_breakdown, data_path=data_overview)
        sel_reply = helper.tool_select(
            request_id=req_id,
            ToolSelect_prompt_str=ts_prompt,
            model_name=args.model,
            stream=False,
        )
        refined_sel = helper.extract_dictionary_from_response(response=sel_reply)
        sel_dict = ast.literal_eval(refined_sel)
        selected_tools = sel_dict.get("Selected tool", [])
        if isinstance(selected_tools, str):
            selected_tools = [selected_tools]

        docs_dir = COPILOT_PKG / "Tools_Documentation"
        selected_tool_ids: list[str] = []
        all_docs: list[str] = []
        for st in selected_tools:
            if st in codebase.algorithm_names:
                tid = codebase.algorithms_dict[st]["ID"]
            elif st in constants.tool_names_lists:
                tid = constants.CustomTools_dict[st]["ID"]
            else:
                tid = st
            selected_tool_ids.append(tid)
            file_id = re.sub(r"[ :?\/]", "_", tid)
            matched = next(docs_dir.rglob(f"{file_id}.toml"), None)
            if matched and docs_mod.check_toml_file_for_errors(str(matched)):
                all_docs.append(docs_mod.tool_documentation_collection(tool_ID=file_id))
        combined_docs = "\n".join(all_docs)

        op_prompt = helper.create_operation_prompt(
            task=task_breakdown,
            data_path=data_overview,
            workspace_directory=str(out_dir),
            selected_tools=selected_tool_ids,
            documentation_str=combined_docs,
        )
        op_reply = helper.generate_operation_code(
            request_id=req_id,
            operation_prompt_str=op_prompt,
            model_name=args.model,
            stream=False,
        )
        code = helper.extract_code_from_str(op_reply, task)
        final_code, exec_out, errors = helper.execute_complete_program(
            request_id=req_id,
            code=code,
            try_cnt=3,
            task=task,
            model_name=args.model,
            reasoning_effort_value="medium",
            documentation_str=combined_docs,
            data_path=data_paths,
            workspace_directory=str(out_dir),
            stream=False,
            review=False,
        )
        (out_dir / "copilot_generated.py").write_text(final_code or "", encoding="utf-8")
        result_payload.update(
            {
                "ok": len(errors) == 0,
                "task_name": task_name,
                "selected_tools": selected_tool_ids,
                "data_overview_count": len(data_overview),
                "execution_errors": errors,
                "execution_output": str(exec_out)[-4000:],
            }
        )
    except Exception as exc:
        import traceback

        result_payload["error"] = f"{type(exc).__name__}: {exc}"
        result_payload["traceback"] = traceback.format_exc()[-2500:]
    finally:
        if had_ini and prev_ini is not None:
            cfg_ini.write_text(prev_ini, encoding="utf-8")
        elif cfg_ini.exists():
            cfg_ini.unlink()
        qgs.exitQgis()

    result_payload["elapsed_seconds"] = round(time.perf_counter() - started, 2)
    (out_dir / "gis_copilot_result.json").write_text(
        json.dumps(result_payload, ensure_ascii=False, indent=2, default=str),
        encoding="utf-8",
    )
    print(json.dumps({"ok": result_payload["ok"], "elapsed_seconds": result_payload["elapsed_seconds"]}, ensure_ascii=False))
    return 0 if result_payload["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())

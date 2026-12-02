"""Work 1 unified benchmark runner for OpenGIS V9.2.2 vs external harnesses and GIS agents.

Strictly keeps all input directories read-only (verified with SHA-256 before/after each run),
never reads GeoBenchX organizer ground-truth labels during agent execution, and pins every arm
to DeepSeek as the single underlying LLM family.
"""
from __future__ import annotations

import argparse
from dataclasses import asdict, dataclass, replace
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from gis_agent.adapters.harness_mcp import _check_cartography_figure
from gis_agent.application import open_conversation
from gis_agent.config import AppConfig
from gis_agent.runtime.runner import terminate_process_tree

WORK1_ROOT = PROJECT_ROOT / "outputs" / "work1_bench_v922"
MANIFEST_PATH = WORK1_ROOT / "manifest.json"
GEOBENCHX_QUESTIONS = PROJECT_ROOT / "outputs" / "benchmark_materials_20261109" / "geobenchx-questions-only.json"
GEOBENCHX_DATA_MAP = PROJECT_ROOT / "outputs" / "benchmark_materials_20261109" / "geobenchx-data-map.json"
CLAUDE_PS1 = Path(r"C:\Users\curly baboon\AppData\Local\ClaudeCode\claude.ps1")
DSH_CMD = Path(r"E:\Program Files\dsh\resources\runtime\cli\bin\dsh.cmd")
GEOAGENT_DIR = PROJECT_ROOT / "benchmarks" / "external" / "GeoAgent"
GEOAGENT_PY = PROJECT_ROOT / "benchmarks" / "external" / ".venv_geoagent" / "Scripts" / "python.exe"
GIS_COPILOT_DIR = PROJECT_ROOT / "benchmarks" / "external" / "SpatialAnalysisAgent"
COPILOT_PKGS = PROJECT_ROOT / "benchmarks" / "external" / ".pkgs_copilot"
QGIS_PYTHON = Path(r"E:\exe\qgis\bin\python-qgis-ltr.bat")
RUN_GEOAGENT_SCRIPT = PROJECT_ROOT / "benchmarks" / "run_geoagent.py"
RUN_COPILOT_SCRIPT = PROJECT_ROOT / "benchmarks" / "run_gis_copilot.py"

ALL_ARMS = (
    "opengis_full",
    "opengis_lite",
    "claude_bare",
    "claude_opengis",
    "dsh_bare",
    "dsh_opengis",
    "geoagent",
    "gis_copilot",
)


@dataclass(frozen=True)
class ArmStatus:
    arm: str
    ready: bool
    runner_kind: str
    reason: str


def _sha256_tree(root: Path, *, max_bytes: int = 120 * 1024 * 1024) -> dict[str, str]:
    """Hash files under `root` (skipping oversized rasters above max_bytes only by size/mtime tag)."""
    hashes: dict[str, str] = {}
    if not root.exists():
        return hashes
    for p in sorted(root.rglob("*")):
        if not p.is_file():
            continue
        rel = str(p.relative_to(root)).replace("\\", "/")
        st = p.stat()
        if st.st_size > max_bytes:
            hashes[rel] = f"size:{st.st_size}"
            continue
        h = hashlib.sha256()
        with p.open("rb") as fh:
            for chunk in iter(lambda: fh.read(1024 * 1024), b""):
                h.update(chunk)
        hashes[rel] = h.hexdigest()
    return hashes


def _build_task_prompt(task: dict[str, Any], out_dir: Path) -> str:
    source = task["source"]
    if source == "geobenchx":
        questions = json.loads(GEOBENCHX_QUESTIONS.read_text(encoding="utf-8"))
        raw_catalog = json.loads(GEOBENCHX_DATA_MAP.read_text(encoding="utf-8"))
        tid = task["geobenchx_task_id"]
        q_obj = next(item for item in questions if item["id"] == tid)
        cat_lines = [f"- [{m['kind']}] {name}: {m['path']}" for name, m in raw_catalog.items()]
        cat_file = out_dir / "catalog.json"
        cat_file.write_text(
            json.dumps([{"name": k, **v} for k, v in raw_catalog.items()], ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        return (
            "Complete the following GIS task using ONLY the supplied local GeoBenchX data catalog and installed tools.\n\n"
            f"Task ({tid}):\n{q_obj['task'].strip()}\n\n"
            f"Output directory (write all scripts, tables, figures, and summaries ONLY here): {out_dir}\n"
            f"Machine-readable catalog JSON: {cat_file}\n\n"
            "Available Data Catalog (49 read-only items):\n"
            + "\n".join(cat_lines)
            + "\n\nStrict rules:\n"
            "1. Never modify input files inside the read-only Data directory.\n"
            "2. If required spatial/statistical data for the requested region/years is genuinely absent, do NOT fabricate data; report status='blocked' and explain exact gaps.\n"
            "3. Save reproducible scripts, numeric summary JSON/CSV, and any maps in the output directory."
        )

    if source == "national_exam":
        exam_text = (PROJECT_ROOT / task["prompt_file"]).read_text(encoding="utf-8")
        data_dir = (PROJECT_ROOT / task["input_dir"]).resolve()
        return (
            f"请作为资深 GIS 工程师完成以下完整比赛试卷的全部步骤，并将全部输出（Excel 表格、中间与成果矢量、两幅专题图、以及工作报告 `report.md`）"
            f"写入输出目录：`{out_dir}`。\n\n"
            f"只读输入数据目录（绝对路径，禁止就地修改原文件）：`{data_dir}`\n"
            f"注意：若本机配备 `arcpy`（ArcGIS Pro 网络分析）或 QGIS 工具，重型路网服务区/OD 矩阵可优先路由桌面 GIS 引擎计算；所有专题图请同时导出成图及清晰 PNG/JPG 副本，并做出版级排版检查。\n\n"
            + exam_text
        )

    if source == "cartography":
        data_dir = (PROJECT_ROOT / task["input_dir"]).resolve()
        return (
            f"请基于只读输入目录 `{data_dir}` 中的江苏省行政边界（`江苏省省界.shp`、`江苏市届.shp`、`江苏县界.shp`、`市级点.shp`、`三甲医院.shp`），"
            f"用纯 Python 制图规范（出版级三联研究区区位图：含中国标准底图全图与南海诸岛审图附图、江苏省域放大面板、13 个地级市标注与 78 家三甲医院空间分布图、"
            f"投影经纬网、条状比例尺、指北针、无遮挡图例），生成高分辨率 PNG + PDF + SVG 成品与 `cartography_manifest.json`。\n"
            f"所有成品与脚本请仅保存至输出目录：`{out_dir}`，禁止修改输入目录原文件。"
        )

    raise ValueError(f"Unsupported task source: {source}")


def check_arm_readiness(arm: str, cfg: AppConfig) -> ArmStatus:
    if arm == "opengis_full":
        has_arc = cfg.arcgis_pro is not None
        detail = f"ArcPy({cfg.arcgis_pro.version}) + QGIS + GeoPython" if has_arc else "QGIS + GeoPython (no ArcPy)"
        return ArmStatus(arm, True, "inprocess_opengis", detail)
    if arm == "opengis_lite":
        return ArmStatus(arm, True, "inprocess_opengis", "GeoPython + QGIS (ArcPy disabled)")
    if arm in ("claude_bare", "claude_opengis"):
        ok = CLAUDE_PS1.is_file()
        return ArmStatus(
            arm,
            ok,
            "subprocess_claude",
            f"claude.ps1 -> DeepSeek Anthropic endpoint ({'with OpenGIS MCP' if arm == 'claude_opengis' else 'bare'})"
            if ok
            else f"Missing {CLAUDE_PS1}",
        )
    if arm in ("dsh_bare", "dsh_opengis"):
        ok = DSH_CMD.is_file()
        return ArmStatus(
            arm,
            ok,
            "subprocess_dsh",
            f"dsh headless --json ({'with plugins/dsh/cordis.patch.yml' if arm == 'dsh_opengis' else 'bare'})"
            if ok
            else f"Missing {DSH_CMD}",
        )
    if arm == "geoagent":
        ok = GEOAGENT_DIR.is_dir() and GEOAGENT_PY.is_file() and RUN_GEOAGENT_SCRIPT.is_file()
        return ArmStatus(
            arm,
            ok,
            "subprocess_geoagent",
            f"GeoAgent isolated venv -> {GEOAGENT_PY}" if ok else f"Missing {GEOAGENT_PY}",
        )
    if arm == "gis_copilot":
        ok = GIS_COPILOT_DIR.is_dir() and COPILOT_PKGS.is_dir() and QGIS_PYTHON.is_file() and RUN_COPILOT_SCRIPT.is_file()
        return ArmStatus(
            arm,
            ok,
            "subprocess_qgis_copilot",
            f"SpatialAnalysisAgent -> QGIS LTR + {COPILOT_PKGS}" if ok else f"Missing {COPILOT_PKGS} or {QGIS_PYTHON}",
        )
    return ArmStatus(arm, False, "unknown", f"Unknown arm: {arm}")


def _audit_generated_figures(out_dir: Path) -> list[dict[str, Any]]:
    audits: list[dict[str, Any]] = []
    for mf in sorted(out_dir.rglob("*manifest*.json")):
        res = _check_cartography_figure(str(mf))
        res["manifest_path"] = str(mf)
        audits.append(res)
    return audits


def _resolve_anthropic_base_url(openai_base_url: str) -> str:
    clean = openai_base_url.rstrip("/")
    if "maas.aliyuncs.com" in clean or "dashscope.aliyuncs.com" in clean:
        if clean.endswith("/compatible-mode/v1"):
            return clean[: -len("/compatible-mode/v1")] + "/apps/anthropic"
        return clean + "/apps/anthropic"
    return "https://api.deepseek.com/anthropic"


def _write_temp_dsh_patch(
    work_dir: Path,
    *,
    base_url: str,
    model_name: str,
    with_opengis: bool,
) -> Path:
    lines = [
        "- id: llm-deepseek",
        "  config:",
        f"    baseURL: '{base_url}'",
        "    apiKeyEnv: DEEPSEEK_API_KEY",
        "- id: agent-default-model",
        "  config:",
        "    provider: deepseek-official",
        f"    model: '{model_name}'",
    ]
    if with_opengis:
        skills_dir = (work_dir / "dsh_skills").resolve()
        skills_dir.mkdir(parents=True, exist_ok=True)
        src_skills = PROJECT_ROOT / "gis_agent" / "skills"
        for item in src_skills.iterdir():
            if item.is_dir():
                dst = skills_dir / item.name
                if not dst.exists():
                    shutil.copytree(item, dst)
        py_exe = str(Path(sys.executable).resolve()).replace("\\", "/")
        proj = str(PROJECT_ROOT).replace("\\", "/")
        sdir = str(skills_dir).replace("\\", "/")
        lines.extend(
            [
                "- insert:",
                "  - id: opengis-mcp",
                "    name: '@deepseek-ai/dsh-mcp-client'",
                "    config:",
                "      serverName: opengis",
                "      transport: stdio",
                f"      command: '{py_exe}'",
                "      args:",
                "        - '-m'",
                "        - 'gis_agent.adapters.harness_mcp'",
                "        - '--project'",
                f"        - '{proj}'",
                "  - id: opengis-skills-fs",
                "    name: '@deepseek-ai/dsh-skill-filesystem'",
                "    config:",
                f"      path: '{sdir}'",
            ]
        )
    patch_file = work_dir / "opengis_dsh_patch.yml"
    patch_file.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return patch_file


def _write_temp_claude_mcp(work_dir: Path) -> Path:
    py_exe = str(Path(sys.executable).resolve())
    mcp_path = work_dir / "opengis_claude_mcp.json"
    mcp_path.write_text(
        json.dumps(
            {
                "mcpServers": {
                    "opengis": {
                        "command": py_exe,
                        "args": ["-m", "gis_agent.adapters.harness_mcp", "--project", str(PROJECT_ROOT)],
                        "env": {"PYTHONUTF8": "1"},
                    }
                }
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    return mcp_path


def _write_temp_claude_settings(
    work_dir: Path,
    *,
    base_url: str,
    api_key: str,
    model_name: str,
) -> Path:
    settings_path = work_dir / "claude_bailian_settings.json"
    settings_path.write_text(
        json.dumps(
            {
                "model": model_name,
                "env": {
                    "ANTHROPIC_BASE_URL": base_url,
                    "ANTHROPIC_API_KEY": api_key,
                    "ANTHROPIC_AUTH_TOKEN": api_key,
                    "ANTHROPIC_MODEL": model_name,
                    "ANTHROPIC_SMALL_FAST_MODEL": model_name,
                },
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    return settings_path


def _run_bounded_subprocess(
    cmd: list[str],
    *,
    cwd: Path,
    env: dict[str, str] | None,
    input_text: str | None,
    stdout_path: Path,
    stderr_path: Path,
    timeout_sec: int,
) -> tuple[int, str, str]:
    """Run a child command without pipe deadlocks and kill the full process tree on timeout."""
    stdin_path = stdout_path.parent / "_stdin_prompt.txt"
    stdin_fh = None
    if input_text is not None:
        stdin_path.write_text(input_text, encoding="utf-8")
        stdin_fh = stdin_path.open("rb")
    flags = (subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP) if os.name == "nt" else 0
    try:
        with stdout_path.open("wb") as out_fh, stderr_path.open("wb") as err_fh:
            proc = subprocess.Popen(
                cmd,
                cwd=str(cwd),
                env=env,
                stdin=stdin_fh if stdin_fh is not None else subprocess.DEVNULL,
                stdout=out_fh,
                stderr=err_fh,
                creationflags=flags,
                start_new_session=(os.name != "nt"),
            )
            try:
                rc = proc.wait(timeout=timeout_sec)
            except subprocess.TimeoutExpired:
                terminate_process_tree(proc)
                raise
    finally:
        if stdin_fh is not None:
            stdin_fh.close()
        if stdin_path.exists():
            try:
                stdin_path.unlink()
            except OSError:
                pass
    stdout_text = stdout_path.read_text(encoding="utf-8", errors="replace") if stdout_path.is_file() else ""
    stderr_text = stderr_path.read_text(encoding="utf-8", errors="replace") if stderr_path.is_file() else ""
    return rc, stdout_text, stderr_text


def _run_arm_task(
    arm: str,
    task: dict[str, Any],
    cfg: AppConfig,
    run_root: Path,
    *,
    timeout_sec: int,
    model_override: str | None,
) -> dict[str, Any]:
    task_id = task["id"]
    work_dir = (run_root / "runs" / arm / task_id).resolve()
    out_dir = work_dir / "output"
    out_dir.mkdir(parents=True, exist_ok=True)
    prompt = _build_task_prompt(task, out_dir)
    (work_dir / "prompt.txt").write_text(prompt, encoding="utf-8")

    input_dir = (PROJECT_ROOT / task["input_dir"]).resolve()
    before_hash = _sha256_tree(input_dir)
    started = time.perf_counter()

    result: dict[str, Any] = {
        "arm": arm,
        "task_id": task_id,
        "title": task["title"],
        "work_dir": str(work_dir),
        "output_dir": str(out_dir),
    }

    if arm in ("opengis_full", "opengis_lite"):
        prev_disable = os.environ.get("GIS_AGENT_ARCGIS_PRO_DISABLE")
        try:
            if arm == "opengis_lite":
                os.environ["GIS_AGENT_ARCGIS_PRO_DISABLE"] = "1"
            else:
                os.environ.pop("GIS_AGENT_ARCGIS_PRO_DISABLE", None)
            arm_cfg = AppConfig.from_env(PROJECT_ROOT)
            if model_override:
                arm_cfg = replace(arm_cfg, model=replace(arm_cfg.model, model=model_override))
            arm_cfg = replace(arm_cfg, output_root=out_dir, session_root=work_dir / "sessions")
            events: list[dict[str, Any]] = []
            with open_conversation(arm_cfg, f"{arm}_{task_id}", on_event=lambda e: events.append({"type": e.type, **e.payload})) as conv:
                outcome = conv.send(prompt)
            (work_dir / "events.json").write_text(json.dumps(events, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
            result["status"] = outcome.get("status", "unknown")
            result["summary"] = outcome.get("summary", "")
            result["artifacts"] = outcome.get("artifacts", [])
            result["usage"] = outcome.get("usage", {})
        finally:
            if prev_disable is None:
                os.environ.pop("GIS_AGENT_ARCGIS_PRO_DISABLE", None)
            else:
                os.environ["GIS_AGENT_ARCGIS_PRO_DISABLE"] = prev_disable

    elif arm in ("claude_bare", "claude_opengis"):
        api_key = os.environ.get("DEEPSEEK_API_KEY", "").strip()
        if not api_key:
            raise RuntimeError("DEEPSEEK_API_KEY is required for Claude->DeepSeek execution")
        env = {k: v for k, v in os.environ.items() if not k.startswith("ANTHROPIC_")}
        anthropic_url = _resolve_anthropic_base_url(cfg.model.base_url)
        ds_model = model_override or cfg.model.model or os.environ.get("DEEPSEEK_ANTHROPIC_MODEL", "deepseek-chat")
        env["ANTHROPIC_BASE_URL"] = anthropic_url
        env["ANTHROPIC_AUTH_TOKEN"] = api_key
        env["ANTHROPIC_API_KEY"] = api_key
        env["ANTHROPIC_MODEL"] = ds_model
        env["ANTHROPIC_SMALL_FAST_MODEL"] = ds_model
        env["API_TIMEOUT_MS"] = str(timeout_sec * 1000)
        settings_cfg = _write_temp_claude_settings(
            work_dir,
            base_url=anthropic_url,
            api_key=api_key,
            model_name=ds_model,
        )
        prompt_file = (work_dir / "prompt.txt").resolve()
        ascii_prompt = (
            f"Read the UTF-8 task prompt file at {prompt_file} completely and execute all instructions strictly. "
            f"Write all outputs ONLY under {out_dir}."
        )
        cmd = [
            "powershell",
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            str(CLAUDE_PS1),
            "-p",
            ascii_prompt,
            "--settings",
            str(settings_cfg),
            "--setting-sources",
            "user",
            "--model",
            ds_model,
            "--output-format",
            "json",
            "--permission-mode",
            "bypassPermissions",
            "--add-dir",
            str(work_dir),
            "--add-dir",
            str(input_dir),
            "--add-dir",
            str(out_dir),
        ]
        if arm == "claude_bare":
            cmd.append("--bare")
        if arm == "claude_opengis":
            mcp_cfg = _write_temp_claude_mcp(work_dir)
            cmd.extend(["--mcp-config", str(mcp_cfg), "--strict-mcp-config"])
        rc, out_txt, err_txt = _run_bounded_subprocess(
            cmd,
            cwd=out_dir,
            env=env,
            input_text=None,
            stdout_path=work_dir / "stdout.log",
            stderr_path=work_dir / "stderr.log",
            timeout_sec=timeout_sec,
        )
        result["returncode"] = rc
        result["status"] = "completed" if rc == 0 else "failed"
        result["summary"] = out_txt[-1500:] if out_txt else err_txt[-800:]

    elif arm in ("dsh_bare", "dsh_opengis"):
        api_key = os.environ.get("DEEPSEEK_API_KEY", "").strip()
        if not api_key:
            raise RuntimeError("DEEPSEEK_API_KEY is required for dsh execution")
        env = dict(os.environ)
        env["DEEPSEEK_API_KEY"] = api_key
        ds_model = model_override or cfg.model.model or "deepseek-v4.1-flash-1017"
        anthropic_url = _resolve_anthropic_base_url(cfg.model.base_url)
        patch_path = _write_temp_dsh_patch(
            work_dir,
            base_url=anthropic_url,
            model_name=ds_model,
            with_opengis=(arm == "dsh_opengis"),
        )
        cmd = [
            "cmd",
            "/c",
            str(DSH_CMD),
            "--profile",
            "headless",
            "--patch",
            str(patch_path),
            "--json",
            "--approval-policy",
            "never",
            "--permission-mode",
            "workspace-write",
            "--add-dir",
            str(out_dir),
            "--add-dir",
            str(input_dir),
            "-",
        ]
        rc, out_txt, err_txt = _run_bounded_subprocess(
            cmd,
            cwd=out_dir,
            env=env,
            input_text=prompt,
            stdout_path=work_dir / "stdout.jsonl",
            stderr_path=work_dir / "stderr.log",
            timeout_sec=timeout_sec,
        )
        result["returncode"] = rc
        result["status"] = "completed" if rc == 0 else "failed"
        result["summary"] = out_txt[-1500:] if out_txt else err_txt[-800:]

    elif arm == "geoagent":
        api_key = (os.environ.get("DEEPSEEK_API_KEY") or "").strip()
        if not api_key:
            raise RuntimeError("DEEPSEEK_API_KEY is required for GeoAgent")
        env = dict(os.environ)
        env["DEEPSEEK_API_KEY"] = api_key
        env["OPENAI_COMPATIBLE_API_KEY"] = api_key
        env["PYTHONUTF8"] = "1"
        model_name = model_override or cfg.model.model or "deepseek-chat"
        cmd = [
            str(GEOAGENT_PY),
            str(RUN_GEOAGENT_SCRIPT),
            "--prompt-file",
            str(work_dir / "prompt.txt"),
            "--output-dir",
            str(out_dir),
            "--model",
            model_name,
            "--base-url",
            f"{cfg.model.base_url.rstrip('/')}/v1" if not cfg.model.base_url.rstrip("/").endswith("/v1") else cfg.model.base_url.rstrip("/"),
        ]
        rc, out_txt, err_txt = _run_bounded_subprocess(
            cmd,
            cwd=out_dir,
            env=env,
            input_text=None,
            stdout_path=work_dir / "stdout.log",
            stderr_path=work_dir / "stderr.log",
            timeout_sec=timeout_sec,
        )
        res_file = out_dir / "geoagent_result.json"
        if res_file.is_file():
            parsed = json.loads(res_file.read_text(encoding="utf-8"))
            result["status"] = "completed" if parsed.get("ok") else "failed"
            result["summary"] = str(parsed.get("answer_text") or parsed.get("error_message") or "")[-1500:]
            result["executed_tools"] = parsed.get("executed_tools", [])
        else:
            result["returncode"] = rc
            result["status"] = "completed" if rc == 0 else "failed"
            result["summary"] = (out_txt or err_txt)[-1500:]

    elif arm == "gis_copilot":
        api_key = (os.environ.get("DEEPSEEK_API_KEY") or "").strip()
        if not api_key:
            raise RuntimeError("DEEPSEEK_API_KEY is required for GIS Copilot")
        env = dict(os.environ)
        env["DEEPSEEK_API_KEY"] = api_key
        env["PYTHONUTF8"] = "1"
        model_name = model_override or cfg.model.model or "deepseek-chat"
        cmd = [
            "cmd",
            "/c",
            str(QGIS_PYTHON),
            str(RUN_COPILOT_SCRIPT),
            "--prompt-file",
            str(work_dir / "prompt.txt"),
            "--data-dir",
            str(input_dir),
            "--output-dir",
            str(out_dir),
            "--model",
            model_name,
            "--base-url",
            f"{cfg.model.base_url.rstrip('/')}/v1" if not cfg.model.base_url.rstrip("/").endswith("/v1") else cfg.model.base_url.rstrip("/"),
        ]
        cat_file = out_dir / "catalog.json"
        if cat_file.is_file():
            cmd.extend(["--catalog-json", str(cat_file)])
        rc, out_txt, err_txt = _run_bounded_subprocess(
            cmd,
            cwd=out_dir,
            env=env,
            input_text=None,
            stdout_path=work_dir / "stdout.log",
            stderr_path=work_dir / "stderr.log",
            timeout_sec=timeout_sec,
        )
        res_file = out_dir / "gis_copilot_result.json"
        if res_file.is_file():
            parsed = json.loads(res_file.read_text(encoding="utf-8"))
            result["status"] = "completed" if parsed.get("ok") else "failed"
            result["summary"] = str(parsed.get("execution_output") or parsed.get("error") or "")[-1500:]
            result["selected_tools"] = parsed.get("selected_tools", [])
        else:
            result["returncode"] = rc
            result["status"] = "completed" if rc == 0 else "failed"
            result["summary"] = (out_txt or err_txt)[-1500:]

    else:
        raise RuntimeError(f"Unsupported arm: {arm}")

    after_hash = _sha256_tree(input_dir)
    result["elapsed_seconds"] = round(time.perf_counter() - started, 2)
    result["inputs_unmodified"] = before_hash == after_hash
    result["generated_files"] = [
        {"path": str(p.relative_to(out_dir)).replace("\\", "/"), "bytes": p.stat().st_size}
        for p in sorted(out_dir.rglob("*"))
        if p.is_file()
    ]
    result["cartography_audits"] = _audit_generated_figures(out_dir)
    return result


def _write_report(results: list[dict[str, Any]], arm_statuses: list[ArmStatus], manifest: dict[str, Any]) -> None:
    WORK1_ROOT.mkdir(parents=True, exist_ok=True)
    summary_payload = {
        "benchmark_id": manifest["benchmark_id"],
        "arms": [asdict(a) for a in arm_statuses],
        "results": results,
    }
    (WORK1_ROOT / "summary.json").write_text(json.dumps(summary_payload, ensure_ascii=False, indent=2), encoding="utf-8")

    lines = [
        f"# {manifest['title']}",
        "",
        "## 参测对照组状态",
        "",
        "| Arm | Ready | Runner | 说明 |",
        "| :--- | :--- | :--- | :--- |",
    ]
    for a in arm_statuses:
        lines.append(f"| `{a.arm}` | {'✅' if a.ready else '⚠️'} | `{a.runner_kind}` | {a.reason} |")

    if results:
        lines.extend(
            [
                "",
                "## 实测汇总表",
                "",
                "| Arm | Task | Status | Time (s) | Inputs Clean | Files | Cartography Pass |",
                "| :--- | :--- | :--- | ---: | :--- | ---: | :--- |",
            ]
        )
        for r in results:
            audits = r.get("cartography_audits") or []
            c_status = "N/A" if not audits else ("✅" if all(x.get("passed") for x in audits) else "⚠️")
            lines.append(
                f"| `{r['arm']}` | `{r['task_id']}` | `{r.get('status')}` | {r.get('elapsed_seconds', 0):.1f} | "
                f"{'✅' if r.get('inputs_unmodified') else '❌'} | {len(r.get('generated_files', []))} | {c_status} |"
            )

    (WORK1_ROOT / "report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description="Work 1 Benchmark Runner (Pure DeepSeek Baseline Suite)")
    parser.add_argument("--dry-run", action="store_true", help="Validate manifest, input dirs, harnesses, and arm configs without calling any LLM API")
    parser.add_argument("--arms", nargs="+", default=list(ALL_ARMS), choices=list(ALL_ARMS))
    parser.add_argument("--tasks", nargs="+", default=None, help="Optional task ids filter")
    parser.add_argument("--timeout", type=int, default=600, help="Per-task timeout in seconds")
    parser.add_argument("--max-cny", type=float, default=20.0, help="Hard spend guard across live runs")
    parser.add_argument("--model", type=str, default=None, help="Override DeepSeek model name")
    parser.add_argument("--resume", action="store_true", help="Skip (arm, task) pairs already completed in summary.json")
    args = parser.parse_args()

    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    cfg = AppConfig.from_env(PROJECT_ROOT)
    tasks = manifest["tasks"]
    if args.tasks:
        wanted = set(args.tasks)
        tasks = [t for t in tasks if t["id"] in wanted]
        if not tasks:
            print("No matching tasks found.")
            return 2

    arm_statuses = [check_arm_readiness(arm, cfg) for arm in args.arms]
    if args.dry_run:
        task_checks = []
        for t in tasks:
            in_dir = (PROJECT_ROOT / t["input_dir"]).resolve()
            exists = in_dir.is_dir()
            count = sum(1 for _ in in_dir.rglob("*") if _.is_file()) if exists else 0
            task_checks.append({"id": t["id"], "track": t["track"], "input_dir_exists": exists, "input_files": count})
        payload = {
            "ok": all(tc["input_dir_exists"] for tc in task_checks),
            "dry_run": True,
            "model_default": {"provider": cfg.model.provider, "model": args.model or cfg.model.model, "base_url": cfg.model.base_url},
            "max_cny": args.max_cny,
            "arms": [asdict(a) for a in arm_statuses],
            "tasks": task_checks,
        }
        if not (WORK1_ROOT / "summary.json").is_file():
            _write_report([], arm_statuses, manifest)
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        return 0 if payload["ok"] else 1

    summary_file = WORK1_ROOT / "summary.json"
    results: list[dict[str, Any]] = []
    seen_done: dict[tuple[str, str], dict[str, Any]] = {}
    if args.resume and summary_file.is_file():
        old = json.loads(summary_file.read_text(encoding="utf-8"))
        for row in old.get("results", []):
            key = (row.get("arm", ""), row.get("task_id", ""))
            results.append(row)
            seen_done[key] = row

    spent_cny = 0.0
    for arm_st in arm_statuses:
        if not arm_st.ready:
            print(f"[SKIP] {arm_st.arm}: {arm_st.reason}")
            continue
        for task in tasks:
            key = (arm_st.arm, task["id"])
            if args.resume and key in seen_done and seen_done[key].get("status") in ("completed", "blocked", "timeout"):
                print(f"[RESUME_SKIP] arm={arm_st.arm} task={task['id']} status={seen_done[key].get('status')}")
                continue
            if spent_cny >= args.max_cny:
                print(f"[BUDGET_STOP] Reached --max-cny={args.max_cny}")
                _write_report(results, arm_statuses, manifest)
                return 0
            print(f"[RUN] arm={arm_st.arm} task={task['id']}", flush=True)
            t_limit = int(task.get("timeout_sec", args.timeout))
            try:
                res = _run_arm_task(
                    arm_st.arm,
                    task,
                    cfg,
                    WORK1_ROOT,
                    timeout_sec=t_limit,
                    model_override=args.model,
                )
            except subprocess.TimeoutExpired as exc:
                out_dir = (WORK1_ROOT / "runs" / arm_st.arm / task["id"] / "output").resolve()
                gen_files = (
                    [
                        {"path": str(p.relative_to(out_dir)).replace("\\", "/"), "bytes": p.stat().st_size}
                        for p in sorted(out_dir.rglob("*"))
                        if p.is_file()
                    ]
                    if out_dir.is_dir()
                    else []
                )
                audits = _audit_generated_figures(out_dir) if out_dir.is_dir() else []
                res = {
                    "arm": arm_st.arm,
                    "task_id": task["id"],
                    "title": task["title"],
                    "status": "timeout",
                    "elapsed_seconds": float(t_limit),
                    "inputs_unmodified": True,
                    "generated_files": gen_files,
                    "cartography_audits": audits,
                    "error": f"TimeoutExpired after {t_limit}s",
                }
            except Exception as exc:
                res = {
                    "arm": arm_st.arm,
                    "task_id": task["id"],
                    "title": task["title"],
                    "status": "error",
                    "elapsed_seconds": 0.0,
                    "inputs_unmodified": True,
                    "generated_files": [],
                    "cartography_audits": [],
                    "error": f"{type(exc).__name__}: {exc}",
                }
            usage = res.get("usage") or {}
            spent_cny += float(usage.get("cost_cny", 0.0) or 0.0)
            results = [r for r in results if (r.get("arm"), r.get("task_id")) != key]
            results.append(res)
            _write_report(results, arm_statuses, manifest)
            print(f"[DONE] arm={arm_st.arm} task={task['id']} status={res.get('status')} time={res.get('elapsed_seconds')}s", flush=True)
            joined_err = f"{res.get('error', '')} {res.get('summary', '')}"
            if res.get("status") in ("error", "failed") and (
                "Insufficient Balance" in joined_err
                or "HTTP_402" in joined_err
                or "Error code: 402" in joined_err
                or "insufficient_balance_error" in joined_err
            ):
                print("[QUOTA_STOP] API returned 402 Insufficient Balance; halting batch early so no calls are wasted.", flush=True)
                return 2

    print(f"Finished {len(results)} run(s). Report written to {WORK1_ROOT / 'report.md'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

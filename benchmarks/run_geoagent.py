"""Isolated runner for opengeos/GeoAgent using DeepSeek (OpenAI-compatible endpoint).

Executed inside `benchmarks/external/.venv_geoagent`.
"""
from __future__ import annotations

import argparse
from dataclasses import dataclass
import json
import os
from pathlib import Path
import sys
import time
from typing import Any


@dataclass
class _HeadlessProject:
    output_dir: str

    def homePath(self) -> str:
        return self.output_dir

    def absolutePath(self) -> str:
        return self.output_dir

    def mapLayers(self) -> dict[str, Any]:
        return {}


class _HeadlessIface:
    def __init__(self, project: _HeadlessProject) -> None:
        self._project = project

    def project(self) -> _HeadlessProject:
        return self._project

    def activeLayer(self) -> Any:
        return None


def main() -> int:
    parser = argparse.ArgumentParser(description="Headless GeoAgent benchmark adapter")
    parser.add_argument("--prompt-file", required=True)
    parser.add_argument("--output-dir", required=True)
    parser.add_argument("--model", default="deepseek-chat")
    parser.add_argument("--base-url", default="https://api.deepseek.com/v1")
    args = parser.parse_args()

    out_dir = Path(args.output_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    prompt = Path(args.prompt_file).read_text(encoding="utf-8")

    api_key = os.environ.get("OPENAI_COMPATIBLE_API_KEY") or os.environ.get("DEEPSEEK_API_KEY", "")
    if not api_key:
        raise RuntimeError("DEEPSEEK_API_KEY or OPENAI_COMPATIBLE_API_KEY is required")

    os.environ["OPENAI_COMPATIBLE_BASE_URL"] = args.base_url
    os.environ["OPENAI_COMPATIBLE_MODEL"] = args.model
    os.environ["OPENAI_COMPATIBLE_API_KEY"] = api_key

    from geoagent import GeoAgentConfig, auto_approve_all, for_whitebox

    started = time.perf_counter()
    cfg = GeoAgentConfig(
        provider="openai-compatible",
        model=args.model,
        openai_compatible_base_url=args.base_url,
        temperature=0.0,
        max_tokens=8192,
    )
    proj = _HeadlessProject(str(out_dir))
    iface = _HeadlessIface(proj)

    agent = for_whitebox(
        iface=iface,
        project=proj,
        config=cfg,
        provider="openai-compatible",
        model_id=args.model,
        confirm=auto_approve_all,
        include_qgis=False,
    )
    resp = agent.chat(prompt)
    elapsed = round(time.perf_counter() - started, 2)

    payload = {
        "ok": bool(getattr(resp, "success", False)),
        "elapsed_seconds": elapsed,
        "answer_text": getattr(resp, "answer_text", None),
        "error_message": getattr(resp, "error_message", None),
        "executed_tools": getattr(resp, "executed_tools", []),
        "tool_calls": getattr(resp, "tool_calls", []),
        "images": [str(x) for x in (getattr(resp, "images", None) or [])],
    }
    (out_dir / "geoagent_result.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
    print(json.dumps({"ok": payload["ok"], "elapsed_seconds": elapsed, "tools": payload["executed_tools"]}, ensure_ascii=False))
    return 0 if payload["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())

"""将 OpenGIS-Agent 的统一 MCP 与 Skills 本地挂载至 Claude Code / Codex / DeepSeek Harness (`dsh`)。"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from typing import Any


def _repo_root() -> Path:
    return Path(__file__).resolve().parents[2]


def _link_or_copy_dir(src: Path, dst: Path, *, dry_run: bool) -> str:
    if dry_run:
        return f"DRY-RUN link/copy {src} -> {dst}"
    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.exists() or dst.is_symlink():
        return f"EXISTS {dst}"
    if os.name == "nt":
        proc = subprocess.run(
            ["cmd", "/c", "mklink", "/J", str(dst), str(src)],
            capture_output=True,
            text=True,
        )
        if proc.returncode == 0:
            return f"JUNCTION {dst} -> {src}"
    else:
        try:
            dst.symlink_to(src, target_is_directory=True)
            return f"SYMLINK {dst} -> {src}"
        except OSError:
            pass
    shutil.copytree(src, dst)
    return f"COPIED {src} -> {dst}"


def _sync_skill_dirs(skills_src: Path, skills_dst: Path, *, dry_run: bool) -> list[str]:
    return [
        _link_or_copy_dir(sub, skills_dst / sub.name, dry_run=dry_run)
        for sub in sorted(skills_src.iterdir())
        if sub.is_dir() and (sub / "SKILL.md").is_file()
    ]


def install_for_host(
    host: str,
    *,
    repo_root: Path | None = None,
    target_dir: Path | None = None,
    python_exe: Path | None = None,
    dry_run: bool = False,
    skills_only: bool = False,
) -> dict[str, Any]:
    root = (repo_root or _repo_root()).resolve()
    py = str((python_exe or Path(sys.executable).absolute()))
    skills_src = root / "gis_agent" / "skills"
    home = Path.home()
    actions: list[str] = []

    if skills_only:
        default_roots = {"claude": home / ".claude", "codex": home / ".codex", "dsh": home / ".dsh"}
        if host not in default_roots:
            raise ValueError(f"不支持的宿主：{host}（可选：claude / codex / dsh）")
        base = (target_dir or default_roots[host]).resolve()
        skills_dst = base / "skills"
        actions.extend(_sync_skill_dirs(skills_src, skills_dst, dry_run=dry_run))
        return {"ok": True, "host": host, "skills_only": True, "skills_dir": str(skills_dst), "actions": actions, "dry_run": dry_run}

    if host == "claude":
        base = (target_dir or (home / ".claude")).resolve()
        plugin_root = base / "plugins" / "opengis-agent"
        mcp_payload = {
            "mcpServers": {
                "opengis": {
                    "command": py,
                    "args": ["-m", "gis_agent.adapters.harness_mcp", "--project", str(root)],
                }
            }
        }
        plugin_meta = {
            "name": "opengis-agent",
            "version": "9.2.2",
            "description": "OpenGIS-Agent GIS skills + ArcGIS Pro / QGIS / GeoPython MCP",
            "skills": "./skills",
            "mcpServers": "./.mcp.json",
        }
        if not dry_run:
            (plugin_root / ".claude-plugin").mkdir(parents=True, exist_ok=True)
            (plugin_root / ".claude-plugin" / "plugin.json").write_text(
                json.dumps(plugin_meta, ensure_ascii=False, indent=2), encoding="utf-8"
            )
            (plugin_root / ".mcp.json").write_text(
                json.dumps(mcp_payload, ensure_ascii=False, indent=2), encoding="utf-8"
            )
        actions.append(f"WRITE {plugin_root / '.claude-plugin' / 'plugin.json'}")
        actions.append(f"WRITE {plugin_root / '.mcp.json'}")
        actions.append(_link_or_copy_dir(skills_src, plugin_root / "skills", dry_run=dry_run))
        return {"ok": True, "host": host, "plugin_root": str(plugin_root), "actions": actions, "dry_run": dry_run}

    if host == "codex":
        base = (target_dir or (home / ".codex")).resolve()
        skills_dst = base / "skills"
        actions.extend(_sync_skill_dirs(skills_src, skills_dst, dry_run=dry_run))
        snippet = (
            "[mcp_servers.opengis]\n"
            f'command = {json.dumps(py)}\n'
            f'args = ["-m", "gis_agent.adapters.harness_mcp", "--project", {json.dumps(str(root))}]\n'
        )
        cfg_file = base / "opengis.mcp.toml"
        if not dry_run:
            base.mkdir(parents=True, exist_ok=True)
            cfg_file.write_text(snippet, encoding="utf-8")
        actions.append(f"WRITE {cfg_file}")
        return {"ok": True, "host": host, "config_snippet": snippet, "actions": actions, "dry_run": dry_run}

    if host == "dsh":
        base = (target_dir or (home / ".dsh")).resolve()
        skills_dst = base / "skills"
        actions.extend(_sync_skill_dirs(skills_src, skills_dst, dry_run=dry_run))
        patch_text = "\n".join([
            "- id: skill-filesystem",
            "  name: '@deepseek-ai/dsh-skill-filesystem'",
            "  config:",
            "    customSkillDirs:",
            f"      - {json.dumps(str(skills_dst))}",
            "- insert:",
            "  - id: opengis-mcp",
            "    name: '@deepseek-ai/dsh-mcp-client'",
            "    config:",
            "      serverName: opengis",
            "      transport: stdio",
            f"      command: {json.dumps(py)}",
            "      args:",
            "        - '-m'",
            "        - 'gis_agent.adapters.harness_mcp'",
            "        - '--project'",
            f"        - {json.dumps(str(root))}",
            "",
        ])
        patch_file = base / "opengis.cordis.patch.yml"
        if not dry_run:
            base.mkdir(parents=True, exist_ok=True)
            patch_file.write_text(patch_text, encoding="utf-8")
        actions.append(f"WRITE {patch_file}")
        return {"ok": True, "host": host, "patch_file": str(patch_file), "patch": patch_text, "actions": actions, "dry_run": dry_run}

    raise ValueError(f"不支持的宿主：{host}（可选：claude / codex / dsh）")


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Mount OpenGIS-Agent MCP & Skills to Claude Code, Codex, or DeepSeek Harness (dsh).")
    parser.add_argument("--host", required=True, choices=["claude", "codex", "dsh", "all"])
    parser.add_argument("--target-dir", type=Path, default=None)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--skills-only", action="store_true", help="Only install standalone SKILL.md folders without MCP config.")
    args = parser.parse_args(argv)
    hosts = ["claude", "codex", "dsh"] if args.host == "all" else [args.host]
    results = [
        install_for_host(
            h,
            target_dir=(args.target_dir if len(hosts) == 1 else None),
            dry_run=args.dry_run,
            skills_only=args.skills_only,
        )
        for h in hosts
    ]
    print(json.dumps(results, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()

#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const bundledSkillsDir = path.resolve(__dirname, "..", "skills");

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run") || !args.includes("--write");
const profileIdx = args.indexOf("--profile");
const profile = profileIdx >= 0 && args[profileIdx + 1] ? args[profileIdx + 1] : "desktop";
const projIdx = args.indexOf("--project");
const projectDir = path.resolve(projIdx >= 0 && args[projIdx + 1] ? args[projIdx + 1] : process.cwd());

const pyCandidates = process.platform === "win32"
  ? [
      path.join(projectDir, ".venv", "Scripts", "python.exe"),
      path.join(projectDir, "runtime", "python.exe"),
      "python",
    ]
  : [
      path.join(projectDir, ".venv", "bin", "python"),
      "python3",
      "python",
    ];

function probePython(cmd) {
  if (path.isAbsolute(cmd) && !fs.existsSync(cmd)) {
    return null;
  }
  const code = [
    "import importlib.util, json, sys",
    "mods = ['gis_agent', 'geopandas', 'rasterio', 'shapely', 'cartopy', 'matplotlib']",
    "avail = {m: bool(importlib.util.find_spec(m)) for m in mods}",
    "extra = {}",
    "if avail['gis_agent']:",
    "    from pathlib import Path",
    "    from gis_agent.config import detect_arcgis_pro, detect_qgis",
    "    q = detect_qgis(Path('.'))",
    "    a = detect_arcgis_pro(Path('.'))",
    "    extra = {'qgis': str(q.process_launcher) if q else None, 'arcgis_pro': str(a.propy_launcher) if a else None}",
    "print(json.dumps({'executable': sys.executable, 'modules': avail, 'engines': extra}))",
  ].join("\n");

  const res = spawnSync(cmd, ["-c", code], { encoding: "utf8", cwd: projectDir, timeout: 15000 });
  if (res.status !== 0 || !res.stdout?.trim()) {
    return null;
  }
  try {
    return JSON.parse(res.stdout.trim().split(/\r?\n/).pop());
  } catch {
    return null;
  }
}

let detected = null;
for (const cand of pyCandidates) {
  const info = probePython(cand);
  if (info?.modules?.gis_agent) {
    detected = info;
    break;
  }
  if (!detected && info) {
    detected = info;
  }
}

const dshHome = path.join(os.homedir(), ".dsh");
const skillsDir = path.join(dshHome, "skills");
const patchOut = path.join(dshHome, "opengis.cordis.patch.yml");
const pyExe = detected?.executable ?? (process.platform === "win32" ? "python" : "python3");

function probeUvx() {
  const res = spawnSync("uvx", ["--version"], { encoding: "utf8", timeout: 8000 });
  return res.status === 0;
}

const hasLocalGis = Boolean(detected?.modules?.gis_agent);
const hasUvx = !hasLocalGis && probeUvx();

console.log("=== OpenGIS-Agent for DeepSeek Harness (dsh) Setup ===");
console.log(`Mode       : ${dryRun ? "dry-run (preview only; pass --write to apply)" : "write"}`);
console.log(`Project    : ${projectDir}`);
console.log(`DSH Home   : ${dshHome} (profile: ${profile})`);

if (!detected) {
  console.log("Python     : NOT FOUND");
} else {
  console.log(`Python     : ${detected.executable}`);
  console.log(`Modules    : ${JSON.stringify(detected.modules)}`);
  console.log(`Engines    : ${JSON.stringify(detected.engines)}`);
}
if (!hasLocalGis) {
  console.log(`uvx        : ${hasUvx ? "AVAILABLE (zero-clone MCP fallback enabled)" : "NOT FOUND (falling back to skills-only patch)"}`);
}

if (!detected?.modules?.gis_agent || !detected?.modules?.geopandas || !detected?.modules?.cartopy) {
  console.log("\n[Guided Remediation]");
  console.log("1. Install OpenGIS-Agent & full spatial Python environment (recommended for analysis + cartography):");
  console.log("   git clone https://github.com/zhishimian/OpenGIS-Agent.git && cd OpenGIS-Agent");
  console.log("   uv sync --extra cli --extra geo");
  console.log("2. Or on Windows, unpack OpenGIS-Studio-*-x64-portable.zip and run setup from that folder.");
  console.log("3. Optional desktop GIS: install QGIS or ArcGIS Pro (set GIS_AGENT_QGIS_DIR / GIS_AGENT_ARCGIS_PRO_DIR if custom).");
}

const patchLines = [
  "# OpenGIS-Agent Cordis Patch for DeepSeek Harness (dsh)",
  "- id: skill-filesystem",
  "  name: '@deepseek-ai/dsh-skill-filesystem'",
  "  config:",
  "    customSkillDirs:",
  `      - ${JSON.stringify(skillsDir)}`,
];

if (hasLocalGis) {
  patchLines.push(
    "- insert:",
    "  - id: opengis-mcp",
    "    name: '@deepseek-ai/dsh-mcp-client'",
    "    config:",
    "      serverName: opengis",
    "      transport: stdio",
    `      command: ${JSON.stringify(pyExe)}`,
    "      args:",
    "        - '-m'",
    "        - 'gis_agent.adapters.harness_mcp'",
    "        - '--project'",
    `        - ${JSON.stringify(projectDir)}`,
  );
} else if (hasUvx) {
  patchLines.push(
    "- insert:",
    "  - id: opengis-mcp",
    "    name: '@deepseek-ai/dsh-mcp-client'",
    "    config:",
    "      serverName: opengis",
    "      transport: stdio",
    "      command: 'uvx'",
    "      args:",
    "        - '--from'",
    "        - 'git+https://github.com/zhishimian/OpenGIS-Agent.git[geo]'",
    "        - 'gis-agent-mcp'",
    "        - '--project'",
    `        - ${JSON.stringify(projectDir)}`,
  );
} else {
  patchLines.push("# Skills-only mode: install uv + OpenGIS-Agent and re-run setup to enable MCP tools.");
}

patchLines.push("");
const patchYaml = patchLines.join("\n");

if (dryRun) {
  console.log(`\n[Preview Patch -> ${patchOut}]\n${patchYaml}`);
} else if (detected?.modules?.gis_agent) {
  const runInstall = spawnSync(
    pyExe,
    ["-m", "gis_agent.adapters.plugin_installer", "--host", "dsh"],
    { encoding: "utf8", cwd: projectDir },
  );
  if (runInstall.status !== 0) {
    console.error(runInstall.stderr || runInstall.stdout);
    process.exit(runInstall.status ?? 1);
  }
  console.log(`\nInstalled skills & patch cleanly via gis_agent.adapters.plugin_installer --host dsh`);
  console.log(runInstall.stdout);
} else {
  fs.mkdirSync(dshHome, { recursive: true });
  if (fs.existsSync(bundledSkillsDir)) {
    fs.mkdirSync(skillsDir, { recursive: true });
    let synced = 0;
    for (const entry of fs.readdirSync(bundledSkillsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith("__")) {
        continue;
      }
      const src = path.join(bundledSkillsDir, entry.name);
      if (!fs.existsSync(path.join(src, "SKILL.md"))) {
        continue;
      }
      fs.cpSync(src, path.join(skillsDir, entry.name), { recursive: true, force: true });
      synced += 1;
    }
    console.log(`\nSynced ${synced} bundled GIS skills -> ${skillsDir}`);
  }
  fs.writeFileSync(patchOut, patchYaml, "utf8");
  console.log(`Wrote Cordis patch to ${patchOut}`);
  console.log(`Launch with: dsh tui --patch "${patchOut}"`);
}

# OpenGIS Environment Setup Commands

Use these commands only when guiding a user through fixing a missing Python spatial stack, desktop GIS engine detection, or external host plugin mounting.

## 1. Install OpenGIS GeoPython & Cartography Stack

Clone and sync full spatial dependencies (`geopandas`, `rasterio`, `pyogrio`, `cartopy`, `scipy`, `matplotlib`):

```bash
git clone https://github.com/zhishimian/OpenGIS-Agent.git
cd OpenGIS-Agent
uv sync --extra cli --extra geo --extra studio
```

Alternative on Windows without cloning source: download `OpenGIS-Studio-*-x64-portable.zip` from GitHub Releases and point host MCP configs to `<unpacked>/runtime/python.exe`.

## 2. Connect Local QGIS or ArcGIS Pro

OpenGIS auto-detects QGIS (`PATH`, all mounted Windows drives, macOS `/Applications/QGIS*.app`, Linux `/usr`) and ArcGIS Pro (Windows Registry `HKLM\SOFTWARE\ESRI\ArcGISPro` and mounted drives). Set explicit overrides in `.env` only when installed in a custom path:

```env
# Optional custom overrides
GIS_AGENT_QGIS_DIR=E:/exe/qgis
GIS_AGENT_ARCGIS_PRO_DIR=C:/Program Files/ArcGIS/Pro
```

Verify detection in one command:

```bash
uv run --no-sync python -c "from pathlib import Path; from gis_agent.config import AppConfig; c = AppConfig.from_env(Path('.')); print('QGIS:', c.qgis); print('ArcGIS:', c.arcgis_pro)"
```

## 3. Mount OpenGIS Into External AI Harnesses

```bash
# DeepSeek Harness (dsh)
uv run --no-sync python -m gis_agent.adapters.plugin_installer --host dsh

# Claude Code / Codex CLI / All hosts
uv run --no-sync python -m gis_agent.adapters.plugin_installer --host claude
uv run --no-sync python -m gis_agent.adapters.plugin_installer --host codex
```

For `dsh`, attach the generated patch when launching `desktop`, `tui`, or `headless`:

```powershell
dsh tui --patch "$env:USERPROFILE\.dsh\opengis.cordis.patch.yml"
```

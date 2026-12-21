# dsh-plugin-opengis

DeepSeek Harness (`dsh`) companion package for **OpenGIS-Agent** — adds deterministic geospatial MCP tools (`fetch_gis_data`, GeoPython, QGIS, ArcGIS Pro), publication-grade cartography layout verification, and 10 domain GIS skills including auto data fetching (`gis-data-fetching`) and guided environment diagnostics (`gis-environment-setup`).

## One-Command Install via GitHub (No npm Needed)

```bash
# 1. Install directly from the standalone `dsh-plugin` branch (ships all 10 GIS skills)
dsh plugin --profile desktop add "github:zhishimian/OpenGIS-Agent#dsh-plugin"

# 2. Preview local GIS environment & Cordis patch (auto-detects local .venv / uvx / skills-only)
npx dsh-plugin-opengis --dry-run

# 3. Sync all 10 bundled skills & write ~/.dsh/opengis.cordis.patch.yml
npx dsh-plugin-opengis --write

# 4. Boot dsh with OpenGIS patch attached
dsh tui --patch ~/.dsh/opengis.cordis.patch.yml
```

## Optional Local Runtime (Full MCP + QGIS / ArcGIS Pro)

If you want deterministic local tools (`fetch_gis_data`, `inspect_data`, `check_cartography_figure`, QGIS/ArcGIS Pro bridge) without `uvx` cold start:

```bash
git clone https://github.com/zhishimian/OpenGIS-Agent.git
cd OpenGIS-Agent
uv sync --extra cli --extra geo
```

Optional desktop GIS engines (auto-detected when installed; custom paths via `GIS_AGENT_QGIS_DIR` or `GIS_AGENT_ARCGIS_PRO_DIR`):
- **QGIS 3.x** (`qgis_process`)
- **ArcGIS Pro** (`propy.bat` on Windows)

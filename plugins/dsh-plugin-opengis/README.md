# dsh-plugin-opengis

DeepSeek Harness (`dsh`) companion package for **OpenGIS-Agent** — adds deterministic geospatial MCP tools (`fetch_gis_data`, GeoPython, QGIS, ArcGIS Pro), publication-grade cartography layout verification, and 10 domain GIS skills including auto data fetching (`gis-data-fetching`) and guided environment diagnostics (`gis-environment-setup`).

## Prerequisites

Install OpenGIS spatial runtime first (recommended via [uv](https://docs.astral.sh/uv/)):

```bash
git clone https://github.com/zhishimian/OpenGIS-Agent.git
cd OpenGIS-Agent
uv sync --extra cli --extra geo
```

Optional desktop GIS engines (auto-detected when installed; custom paths via `GIS_AGENT_QGIS_DIR` or `GIS_AGENT_ARCGIS_PRO_DIR`):
- **QGIS 3.x** (`qgis_process`)
- **ArcGIS Pro** (`propy.bat` on Windows)

## Quick Setup for DeepSeek Harness (`dsh`)

```bash
# 1. Add package to a dsh profile (when published to npm)
dsh plugin --profile desktop add dsh-plugin-opengis

# 2. Preview local GIS environment & Cordis patch
npx dsh-plugin-opengis --dry-run

# 3. Sync skills & write ~/.dsh/opengis.cordis.patch.yml
npx dsh-plugin-opengis --write

# 4. Boot dsh with OpenGIS patch attached
dsh tui --patch ~/.dsh/opengis.cordis.patch.yml
```

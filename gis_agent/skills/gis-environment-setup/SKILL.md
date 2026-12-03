---
name: gis-environment-setup
description: Diagnose missing GeoPython spatial libraries, QGIS, or ArcGIS Pro integrations and run a concise, guided 1-round setup discussion before heavy spatial analysis or cartography. Skip silently when probe_gis_environment confirms all required engines and packages are already available.
compatibility: Designed for OpenGIS CLI/Studio and external hosts (DeepSeek Harness, Claude Code, Codex, Cursor) via MCP.
---

# Guided GIS Environment Setup & Engine Routing

Keep setup friction low: probe silently first, explain gaps plainly, and ask at most one focused round of options when dependencies are missing.

## When to Run vs. Skip

1. **Always run a silent probe first**: Call `probe_gis_environment` (or inspect `runtime_capabilities` and `outputs` capabilities) before asking the user any setup questions.
2. **Skip silently when ready**: If `geopandas`, `rasterio`, `shapely`, `pyproj`, `matplotlib`, and `cartopy` are available (plus `qgis` or `arcgis_pro` when the task needs native desktop engines), start work immediately without interrupting the user.
3. **Trigger 1 guided round only when gaps exist**: If spatial Tier B packages are missing, an external host MCP fails to probe desktop GIS engines, or the user explicitly asks to configure their GIS environment, present a short diagnostic summary and 2-3 concrete next steps.

## Guided Discussion Rules (1 Round Maximum)

When a gap is found, report exact observed status (never guess) and guide the user with clear recommendations:

1. **Recommend pairing GeoPython + Desktop GIS when available**:
   - **Analysis engines (`ArcPy > QGIS > GeoPython`)**: Heavy network analysis (`ServiceArea`, `ODCostMatrix`), FileGDB topology, and DEM hydrology run best when local ArcGIS Pro (`propy.bat`) or QGIS (`qgis_process`) is detected.
   - **Publication cartography (`gis-cartography`)**: High-precision thematic maps, Chinese/Latin font pairing, layout hygiene checks (`check_cartography_figure`), and editable SVG/PDF export run on OpenGIS's pure Python cartography stack (`matplotlib`, `cartopy`, `geopandas`) rather than desktop print layouts.
2. **Offer 2-3 actionable options** tailored to the detected gap:
   - **Option A (Full Environment - Recommended)**: Install the OpenGIS spatial runtime (`uv sync --extra cli --extra geo`, or point the MCP config to OpenGIS Studio portable `runtime/python.exe`) so both GeoPython analysis and `gis-cartography` work end-to-end.
   - **Option B (Connect Local QGIS / ArcGIS Pro)**: Pass `GIS_AGENT_QGIS_DIR` / `GIS_AGENT_ARCGIS_PRO_DIR` (or ensure QGIS/ArcGIS Pro is in standard install directories / `PATH`) when native desktop operators are needed.
   - **Option C (Lightweight / Blocked Fallback)**: Continue with currently available tools (Tier A `shapely` / `scipy` / `matplotlib` if installed) with explicit limitation disclosure, or stop if core spatial dependencies are absent.

## Ready-to-Run Setup Commands

Load [setup-commands](references/setup-commands.md) only when presenting installation, host mounting, or environment variable instructions to the user.

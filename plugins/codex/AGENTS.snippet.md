## OpenGIS-Agent Spatial & Cartography Routing

- For GIS analysis or mapping tasks, inspect `mcp__opengis__probe_gis_environment` and read the relevant skill via `mcp__opengis__list_gis_skills`.
- Use `gis-cartography` pure-Python plotting primitives (`export_figure` with `layout_diagnostics` + `mcp__opengis__check_cartography_figure`) for all publication maps — never delegate cartographic layout to QGIS/ArcPy UI templates.
- Route heavy Network Analyst / TopoToRaster / FileGDB topology to `run_arcpy_tool` when ArcGIS Pro is available, or `run_qgis_algorithm` when QGIS is available; run spatial statistics, cleaning, and verification in `run_gis_python`.

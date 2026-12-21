"""Phase 1 tests: standardized layout_spec.json protocol, OPENGIS_LAYOUT_SPEC overrides, render_source.py snapshot, and zero-LLM rerender APIs."""
from __future__ import annotations

import copy
import json
from pathlib import Path
import sys
import textwrap

import gis_agent.server  # Sanitize host PROJ/GDAL env vars before importing spatial wheels.
from fastapi.testclient import TestClient
import geopandas as gpd
import matplotlib.pyplot as plt
import pytest
from shapely.geometry import Polygon

from gis_agent.integrations.plotting import (
    LAYOUT_SPEC_ENV_VAR,
    LAYOUT_SPEC_FILENAME,
    LAYOUT_SPEC_ORIGIN,
    LAYOUT_SPEC_VERSION,
    RENDER_SOURCE_FILENAME,
    SAVED_LAYOUTS_DIRNAME,
    SAVED_LAYOUT_SUFFIX,
    MapPanel,
    configure_plotting,
    create_composite_layout,
    create_study_area_layout,
    create_thematic_layout,
    default_layout_spec,
    export_figure,
    finalize_map_panel,
    load_layout_spec,
    save_layout_spec,
    validate_bbox,
    validate_layout_spec,
)
from gis_agent.server.app import create_app
from gis_agent.server.figure_service import FigureService
from gis_agent.server.session_manager import SessionManager
from gis_agent.server.spatial_service import SpatialService
from gis_agent.server.workspace_service import WorkspaceService
from gis_agent.tools.qgis_python import run_python_script


def _assert_norm_bbox(bbox: list[float] | None, *, allow_none: bool = False) -> None:
    if bbox is None:
        assert allow_none
        return
    assert isinstance(bbox, list) and len(bbox) == 4
    x0, y0, x1, y1 = bbox
    assert 0.0 <= x0 <= x1 <= 1.0
    assert 0.0 <= y0 <= y1 <= 1.0


def _write_sample_geojson(path: Path) -> Path:
    gdf = gpd.GeoDataFrame(
        {"name": ["A", "B"], "val": [10.0, 25.0]},
        geometry=[
            Polygon([(118.0, 31.0), (118.5, 31.0), (118.5, 31.5), (118.0, 31.5)]),
            Polygon([(118.5, 31.0), (119.0, 31.0), (119.0, 31.5), (118.5, 31.5)]),
        ],
        crs="EPSG:4326",
    )
    gdf.to_file(path, driver="GeoJSON")
    return path


def test_layout_spec_validation_and_roundtrip(tmp_path: Path) -> None:
    spec = default_layout_spec(width_mm=220.0, height_mm=160.0, dpi=300, inputs=["a.geojson"])
    assert spec["version"] == LAYOUT_SPEC_VERSION
    assert spec["origin"] == LAYOUT_SPEC_ORIGIN
    assert spec["elements"] == spec["initial_elements"]
    assert set(spec["elements"].keys()) >= {"title", "legend", "scale_bar", "north_arrow", "map_panels"}

    target = tmp_path / LAYOUT_SPEC_FILENAME
    save_layout_spec(spec, target)
    loaded = load_layout_spec(target)
    assert loaded["canvas"]["width_mm"] == 220.0
    assert loaded["source"]["inputs"] == ["a.geojson"]

    # Validation failures
    with pytest.raises(ValueError):
        validate_bbox([0.1, 0.2, 1.2, 0.5])
    with pytest.raises(ValueError):
        validate_bbox([0.6, 0.2, 0.4, 0.5])
    with pytest.raises(ValueError):
        bad_ver = copy.deepcopy(spec)
        bad_ver["version"] = 99
        validate_layout_spec(bad_ver)
    with pytest.raises(ValueError):
        bad_origin = copy.deepcopy(spec)
        bad_origin["origin"] = "top-left"
        validate_layout_spec(bad_origin)
    with pytest.raises(ValueError):
        bad_style = copy.deepcopy(spec)
        bad_style["elements"]["north_arrow"]["style"] = "invalid_arrow"
        validate_layout_spec(bad_style)


def test_export_figure_generates_normalized_layout_spec(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(LAYOUT_SPEC_ENV_VAR, raising=False)
    configure_plotting()
    src = _write_sample_geojson(tmp_path / "sample.geojson")
    out_dir = tmp_path / "fig_out"

    lay = create_thematic_layout(n_panels=1, fig_width=8.0, fig_height=6.0, legend_pos="bottom", dpi=150)
    try:
        ax = lay.axes[0]
        gdf = gpd.read_file(src)
        gdf.plot(ax=ax, column="val", edgecolor="#333333", linewidth=0.8)
        lay.fig.suptitle("Initial Study Map", fontsize=16)
        finalize_map_panel(ax, crs="EPSG:4326", crs_units="degree", graticule=False, loc="lower left", north_loc="upper right")
        if lay.ax_legend is not None:
            lay.ax_legend.legend(handles=[], title="Legend Title", loc="center")
        result = export_figure(
            lay.fig,
            out_dir,
            formats=("png", "svg"),
            dpi=150,
            inputs=(src,),
            map_panels=(MapPanel("main", ax, "EPSG:4326"),),
        )
    finally:
        plt.close(lay.fig)

    spec_path = out_dir / LAYOUT_SPEC_FILENAME
    assert spec_path.is_file()
    assert result["layout_spec"] == str(spec_path.resolve())
    manifest = json.loads((out_dir / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["layout_spec"] == str(spec_path.resolve())

    spec = load_layout_spec(spec_path)
    assert spec["version"] == 1
    assert spec["origin"] == "bottom-left"
    assert spec["source"]["output_dir"] == str(out_dir.resolve())
    assert str(src.resolve()) in spec["source"]["inputs"]
    assert spec["elements"] == spec["initial_elements"]

    elems = spec["elements"]
    assert elems["title"]["text"] == "Initial Study Map"
    assert elems["title"]["visible"] is True
    _assert_norm_bbox(elems["title"]["bbox"])
    assert elems["scale_bar"]["visible"] is True
    _assert_norm_bbox(elems["scale_bar"]["bbox"])
    assert elems["north_arrow"]["visible"] is True
    _assert_norm_bbox(elems["north_arrow"]["bbox"])
    assert elems["legend"]["visible"] is True
    _assert_norm_bbox(elems["legend"]["bbox"])
    assert len(elems["map_panels"]) == 1
    panel = elems["map_panels"][0]
    assert panel["name"] == "main"
    assert panel["crs"] == "EPSG:4326"
    assert panel["visible"] is True
    _assert_norm_bbox(panel["bbox"])


def test_recipes_apply_opengis_layout_spec_overrides(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    configure_plotting()
    spec = default_layout_spec(width_mm=223.52, height_mm=156.46, dpi=150)
    spec["elements"]["title"] = {
        "bbox": [0.10, 0.90, 0.55, 0.96],
        "text": "Overridden Recipe Title",
        "fontsize": 18.0,
        "ha": "left",
        "visible": True,
    }
    spec["elements"]["scale_bar"]["visible"] = False
    spec["elements"]["north_arrow"]["style"] = "sleek_needle"
    spec["elements"]["map_panels"] = [
        {
            "id": "main",
            "name": "main",
            "bbox": [0.38, 0.12, 0.92, 0.84],
            "crs": "EPSG:4326",
            "extent": [117.0, 30.0, 120.0, 33.0],
            "visible": True,
        }
    ]
    spec_file = tmp_path / "override.json"
    save_layout_spec(spec, spec_file)
    monkeypatch.setenv(LAYOUT_SPEC_ENV_VAR, str(spec_file))

    study = create_study_area_layout("3panel_left", fig_width=8.8, dpi=150)
    try:
        pos = study.ax_main.get_position()
        assert abs(pos.x0 - 0.38) < 0.01
        assert abs(pos.x1 - 0.92) < 0.01
        assert study.fig._suptitle is not None
        assert study.fig._suptitle.get_text() == "Overridden Recipe Title"
    finally:
        plt.close(study.fig)

    comp = create_composite_layout("map_left_stats_right", n_stats=1, fig_width=10.0, dpi=150)
    try:
        pos = comp.ax_map.get_position()
        assert abs(pos.x0 - 0.38) < 0.01
        comp.ax_map.plot([117.5, 119.5], [30.5, 32.5])
        meta = finalize_map_panel(comp.ax_map, crs="EPSG:4326", crs_units="degree", graticule=False, scalebar=True, north=True)
        assert meta["chrome"]["backend"] == "north_only"
        assert meta["chrome"]["north_style"] == "sleek_needle"
    finally:
        plt.close(comp.fig)


def test_full_pipeline_snapshot_override_and_server_apis(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(LAYOUT_SPEC_ENV_VAR, raising=False)

    project = tmp_path / "workspace"
    project.mkdir()
    data_file = _write_sample_geojson(project / "areas.geojson")
    out_dir = project / "outputs" / "sess1" / "fig_01"
    log_dir = tmp_path / "logs"

    render_script = project / "draw_map.py"
    render_script.write_text(
        textwrap.dedent(
            f"""
            import geopandas as gpd
            import matplotlib.pyplot as plt
            from gis_agent.integrations.plotting import (
                MapPanel,
                configure_plotting,
                create_thematic_layout,
                export_figure,
                finalize_map_panel,
            )

            configure_plotting()
            gdf = gpd.read_file(r"{data_file}")
            lay = create_thematic_layout(n_panels=1, fig_width=8.0, fig_height=6.0, legend_pos="bottom", dpi=120)
            try:
                ax = lay.axes[0]
                gdf.plot(ax=ax, column="val", edgecolor="#333333", linewidth=0.8)
                lay.fig.suptitle("Original Title", fontsize=14)
                finalize_map_panel(ax, crs="EPSG:4326", crs_units="degree", graticule=False, loc="lower left", north_loc="upper right")
                export_figure(
                    lay.fig,
                    r"{out_dir}",
                    formats=("png",),
                    dpi=120,
                    inputs=(r"{data_file}",),
                    map_panels=(MapPanel("main", ax, "EPSG:4326"),),
                )
            finally:
                plt.close(lay.fig)
            """
        ).strip()
        + "\n",
        encoding="utf-8",
    )

    # 1. Initial run via run_python_script -> snapshots render_source.py and records source.script_path
    run_res = run_python_script(
        Path(sys.executable),
        log_dir,
        script_path=str(render_script),
        watch_roots=(project,),
    )
    assert run_res["ok"] is True, run_res.get("stderr")

    render_source = out_dir / RENDER_SOURCE_FILENAME
    layout_file = out_dir / LAYOUT_SPEC_FILENAME
    assert render_source.is_file()
    assert render_source.read_text(encoding="utf-8") == render_script.read_text(encoding="utf-8")
    assert layout_file.is_file()

    initial_spec = load_layout_spec(layout_file)
    assert initial_spec["source"]["script_path"] == str(render_source.resolve())
    saved_initial_elements = copy.deepcopy(initial_spec["initial_elements"])
    assert saved_initial_elements["title"]["text"] == "Original Title"

    # 2. Spin up FastAPI app
    settings_file = tmp_path / "settings.json"
    workspace = WorkspaceService(project, settings_path=settings_file)
    figures = FigureService()
    app = create_app(workspace, SessionManager(workspace, figures), SpatialService(), figures, token="tok")
    client = TestClient(app)
    headers = {"X-OpenGIS-Token": "tok"}

    # 3. list_figures includes layout_spec_path & has_layout_spec
    listed = client.get("/api/figures/sess1", headers=headers)
    assert listed.status_code == 200
    figs = listed.json()["figures"]
    assert len(figs) == 1
    assert figs[0]["has_layout_spec"] is True
    assert figs[0]["layout_spec_path"] == str(layout_file.resolve())

    # 4. GET /api/figures/layout (both figure_dir and path, plus 404 case)
    get_res = client.get("/api/figures/layout", params={"figure_dir": str(out_dir)}, headers=headers)
    assert get_res.status_code == 200
    assert get_res.json()["layout_spec"]["elements"]["title"]["text"] == "Original Title"

    get_by_path = client.get("/api/figures/layout", params={"path": figs[0]["png_path"]}, headers=headers)
    assert get_by_path.status_code == 200
    assert get_by_path.json()["layout_spec_path"] == str(layout_file.resolve())

    empty_dir = project / "outputs" / "sess1" / "empty_fig"
    empty_dir.mkdir(parents=True)
    missing_res = client.get("/api/figures/layout", params={"figure_dir": str(empty_dir)}, headers=headers)
    assert missing_res.status_code == 404

    # 5. POST /api/figures/layout/render with modified title, north_arrow, and scale_bar (zero LLM)
    edited_spec = copy.deepcopy(initial_spec)
    edited_spec["elements"]["title"]["text"] = "Updated Layout Title"
    edited_spec["elements"]["title"]["fontsize"] = 18.0
    edited_spec["elements"]["title"]["ha"] = "left"
    edited_spec["elements"]["title"]["bbox"] = [0.10, 0.90, 0.60, 0.96]

    orig_na = edited_spec["elements"]["north_arrow"]["bbox"]
    assert orig_na is not None
    na_w = max(0.05, orig_na[2] - orig_na[0])
    na_h = max(0.08, orig_na[3] - orig_na[1])
    new_na = [0.12, 0.72, round(min(0.95, 0.12 + na_w), 4), round(min(0.95, 0.72 + na_h), 4)]
    edited_spec["elements"]["north_arrow"]["bbox"] = new_na
    edited_spec["elements"]["north_arrow"]["style"] = "chevron"

    orig_sb = edited_spec["elements"]["scale_bar"]["bbox"]
    assert orig_sb is not None
    sb_w = max(0.10, orig_sb[2] - orig_sb[0])
    sb_h = max(0.04, orig_sb[3] - orig_sb[1])
    new_sb = [0.55, 0.25, round(min(0.95, 0.55 + sb_w), 4), round(min(0.95, 0.25 + sb_h), 4)]
    edited_spec["elements"]["scale_bar"]["bbox"] = new_sb

    render_res = client.post(
        "/api/figures/layout/render",
        json={"figure_dir": str(out_dir), "layout_spec": edited_spec, "formats": ["png", "svg"]},
        headers=headers,
    )
    assert render_res.status_code == 200, render_res.text
    r_data = render_res.json()
    assert r_data["ok"] is True
    assert r_data["elapsed_ms"] > 0
    assert "png" in r_data["files"] and "svg" in r_data["files"]
    assert Path(r_data["files"]["svg"]).is_file()
    assert Path(r_data["preview_path"]).is_file()

    updated_spec = r_data["layout_spec"]
    assert updated_spec["elements"]["title"]["text"] == "Updated Layout Title"
    assert updated_spec["elements"]["title"]["fontsize"] == 18.0
    assert updated_spec["elements"]["title"]["ha"] == "left"
    assert updated_spec["elements"]["north_arrow"]["style"] == "chevron"
    # Verify north arrow & scale bar moved close to requested centers
    got_na = updated_spec["elements"]["north_arrow"]["bbox"]
    assert abs(0.5 * (got_na[0] + got_na[2]) - 0.5 * (new_na[0] + new_na[2])) < 0.04
    assert abs(0.5 * (got_na[1] + got_na[3]) - 0.5 * (new_na[1] + new_na[3])) < 0.04
    got_sb = updated_spec["elements"]["scale_bar"]["bbox"]
    assert abs(0.5 * (got_sb[0] + got_sb[2]) - 0.5 * (new_sb[0] + new_sb[2])) < 0.04
    assert abs(0.5 * (got_sb[1] + got_sb[3]) - 0.5 * (new_sb[1] + new_sb[3])) < 0.04

    # initial_elements and source.script_path MUST be preserved
    assert updated_spec["initial_elements"] == saved_initial_elements
    assert updated_spec["source"]["script_path"] == str(render_source.resolve())

    # 6. POST /api/layouts/save -> default .opengis_layouts/<name>.ogis-layout.json
    save_res = client.post(
        "/api/layouts/save",
        json={"name": "my_study_map", "figure_dir": str(out_dir)},
        headers=headers,
    )
    assert save_res.status_code == 200, save_res.text
    s_data = save_res.json()
    expected_saved = project / SAVED_LAYOUTS_DIRNAME / f"my_study_map{SAVED_LAYOUT_SUFFIX}"
    assert Path(s_data["path"]) == expected_saved.resolve()
    assert expected_saved.is_file()
    assert s_data["missing_inputs"] == []
    assert s_data["script_missing"] is False
    assert s_data["script_path"] == str(render_source.resolve())

    # Also save to custom user-specified path
    custom_path = project / "custom_dir" / "paper_fig.ogis-layout.json"
    save_custom = client.post(
        "/api/layouts/save",
        json={"name": "paper_fig", "figure_dir": str(out_dir), "save_path": str(custom_path)},
        headers=headers,
    )
    assert save_custom.status_code == 200
    assert custom_path.is_file()

    # 7. GET /api/layouts lists saved layout
    list_layouts_res = client.get("/api/layouts", headers=headers)
    assert list_layouts_res.status_code == 200
    layouts = list_layouts_res.json()["layouts"]
    assert len(layouts) == 1
    assert layouts[0]["name"] == "my_study_map"
    assert layouts[0]["path"] == str(expected_saved.resolve())
    assert layouts[0]["preview_path"] is not None
    assert layouts[0]["missing_inputs"] == []

    # 8. POST /api/layouts/open reloads project and detects missing_inputs if data is removed
    open_res = client.post("/api/layouts/open", json={"path": str(expected_saved)}, headers=headers)
    assert open_res.status_code == 200
    opened = open_res.json()
    assert opened["layout_spec"]["elements"]["title"]["text"] == "Updated Layout Title"
    assert opened["layout_spec"]["initial_elements"] == saved_initial_elements
    assert opened["missing_inputs"] == []

    data_file.unlink()
    open_after_delete = client.post("/api/layouts/open", json={"path": str(expected_saved)}, headers=headers)
    assert open_after_delete.status_code == 200
    assert str(data_file.resolve()) in open_after_delete.json()["missing_inputs"]
    listed_after_delete = client.get("/api/layouts", headers=headers).json()["layouts"]
    assert str(data_file.resolve()) in listed_after_delete[0]["missing_inputs"]


def test_two_panel_independent_instances_and_colorbar_override(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify 2-panel figures collect separate per-panel bboxes (no giant cross-panel union),
    and hiding panel1's legend + resizing colorbar + editing panel title all take effect cleanly."""
    import numpy as np
    from gis_agent.integrations.plotting.chrome import add_clean_legend, add_continuous_colorbar

    monkeypatch.delenv(LAYOUT_SPEC_ENV_VAR, raising=False)
    configure_plotting()

    def _build_and_export(out_dir: Path) -> dict:
        fig, (ax0, ax1) = plt.subplots(1, 2, figsize=(10.0, 5.0), dpi=120)
        fig.subplots_adjust(left=0.06, right=0.94, top=0.84, bottom=0.22, wspace=0.20)
        try:
            fig.suptitle("InSAR Comparison", fontsize=14)
            im0 = ax0.imshow(np.linspace(0, 1, 16).reshape(4, 4), cmap="viridis")
            ax0.set_title("形变速率", fontsize=12)
            finalize_map_panel(ax0, crs="EPSG:4326", crs_units="degree", graticule=False, loc="lower left", north_loc="upper right")
            add_clean_legend(ax0, [("Fault", "#b52a24", None)], title="图例 A", loc="upper left")
            add_continuous_colorbar(fig, im0, bounds=[0.08, 0.08, 0.36, 0.05], orientation="horizontal", label="mm/yr")

            im1 = ax1.imshow(np.linspace(1, 2, 16).reshape(4, 4), cmap="magma")
            ax1.set_title("散射振幅", fontsize=12)
            finalize_map_panel(ax1, crs="EPSG:4326", crs_units="degree", graticule=False, loc="lower left", north_loc="upper right")
            add_clean_legend(ax1, [("Station", "#1d4ed8", None)], title="图例 B", loc="upper left")
            add_continuous_colorbar(fig, im1, bounds=[0.56, 0.08, 0.36, 0.05], orientation="horizontal", label="dB")

            return export_figure(
                fig,
                out_dir,
                formats=("png",),
                dpi=120,
                map_panels=(MapPanel("panel0", ax0, "EPSG:4326"), MapPanel("panel1", ax1, "EPSG:4326")),
            )
        finally:
            plt.close(fig)

    out_dir = tmp_path / "two_panel"
    _build_and_export(out_dir)
    spec_path = out_dir / LAYOUT_SPEC_FILENAME
    spec = load_layout_spec(spec_path)
    elems = spec["elements"]

    # Must have 2 independent instances for each type
    assert len(elems["scale_bars"]) == 2
    assert len(elems["north_arrows"]) == 2
    assert len(elems["legends"]) == 2
    assert len(elems["colorbars"]) == 2
    assert len(elems["panel_titles"]) == 2

    # Ensure NO cross-panel giant union bbox: left panel instances stay in left half, right panel in right half
    sb0 = next(x for x in elems["scale_bars"] if x["panel_id"] == "panel0")
    sb1 = next(x for x in elems["scale_bars"] if x["panel_id"] == "panel1")
    assert sb0["bbox"][2] < 0.50
    assert sb1["bbox"][0] > 0.50

    na0 = next(x for x in elems["north_arrows"] if x["panel_id"] == "panel0")
    na1 = next(x for x in elems["north_arrows"] if x["panel_id"] == "panel1")
    assert na0["bbox"][2] < 0.55
    assert na1["bbox"][0] > 0.55

    lg0 = next(x for x in elems["legends"] if x["panel_id"] == "panel0")
    lg1 = next(x for x in elems["legends"] if x["panel_id"] == "panel1")
    assert lg0["bbox"][2] < 0.50
    assert lg1["bbox"][0] > 0.50

    cb0 = next(x for x in elems["colorbars"] if x["panel_id"] == "panel0")
    cb1 = next(x for x in elems["colorbars"] if x["panel_id"] == "panel1")
    assert cb0["label_text"] == "mm/yr"
    assert cb1["label_text"] == "dB"

    pt0 = next(x for x in elems["panel_titles"] if x["panel_id"] == "panel0")
    pt1 = next(x for x in elems["panel_titles"] if x["panel_id"] == "panel1")
    assert pt0["text"] == "形变速率"
    assert pt1["text"] == "散射振幅"

    # Now hide panel1 legend, make panel0 colorbar taller, and rename/move panel0 title
    edited = copy.deepcopy(spec)
    for lg in edited["elements"]["legends"]:
        if lg["panel_id"] == "panel1":
            lg["visible"] = False
    for cb in edited["elements"]["colorbars"]:
        if cb["panel_id"] == "panel0":
            cb["bbox"] = [0.08, 0.05, 0.36, 0.14]  # height 0.09 (was 0.05)
            cb["label_text"] = "速率 (mm/yr)"
            cb["fontsize"] = 13.0
    for pt in edited["elements"]["panel_titles"]:
        if pt["panel_id"] == "panel0":
            pt["text"] = "主区形变速率"
            pt["fontsize"] = 15.0

    override_file = tmp_path / "two_panel_override.json"
    save_layout_spec(edited, override_file)
    monkeypatch.setenv(LAYOUT_SPEC_ENV_VAR, str(override_file))

    out_dir_2 = tmp_path / "two_panel_rerender"
    _build_and_export(out_dir_2)
    spec2 = load_layout_spec(out_dir_2 / LAYOUT_SPEC_FILENAME)
    e2 = spec2["elements"]

    lg0_2 = next(x for x in e2["legends"] if x["panel_id"] == "panel0")
    lg1_2 = next(x for x in e2["legends"] if x["panel_id"] == "panel1")
    assert lg0_2["visible"] is True
    assert lg1_2["visible"] is False

    cb0_2 = next(x for x in e2["colorbars"] if x["panel_id"] == "panel0")
    assert abs((cb0_2["bbox"][3] - cb0_2["bbox"][1]) - 0.09) < 0.01
    assert cb0_2["label_text"] == "速率 (mm/yr)"
    assert cb0_2["fontsize"] == 13.0

    pt0_2 = next(x for x in e2["panel_titles"] if x["panel_id"] == "panel0")
    assert pt0_2["text"] == "主区形变速率"
    assert pt0_2["fontsize"] == 15.0


def test_add_clean_legend_accepts_matplotlib_artists() -> None:
    """add_clean_legend must auto-convert Patch and Line2D Artist objects without raising ValueError."""
    from matplotlib.lines import Line2D
    from matplotlib.patches import Patch
    from gis_agent.integrations.plotting.chrome import add_clean_legend

    fig, ax = plt.subplots(figsize=(5, 4), dpi=100)
    try:
        items = [
            Patch(facecolor="#2f6f5e", edgecolor="#1e3a34", linewidth=0.8, label="Forest"),
            Line2D([0], [0], color="#b52a24", linewidth=2.0, linestyle="--", label="Fault"),
            Line2D([0], [0], color="none", marker="^", markerfacecolor="#1d4ed8", markeredgecolor="#ffffff", label="Station"),
            ("Water", "#3b82f6"),
            {"label": "Urban", "color": "#a05c1c", "kind": "patch"},
        ]
        leg = add_clean_legend(ax, items, title="Mixed Legend")
        assert leg is not None
        labels = [t.get_text() for t in leg.get_texts()]
        assert labels == ["Forest", "Fault", "Station", "Water", "Urban"]
    finally:
        plt.close(fig)

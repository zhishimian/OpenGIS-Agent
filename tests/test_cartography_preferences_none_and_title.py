"""Tests for research-paper cartography preferences: show_title, show_graticule, north_style='none', scale_style='none'."""
from __future__ import annotations

import json
from pathlib import Path

import matplotlib.pyplot as plt

from gis_agent.adapters.stubs import WorkspaceContext
from gis_agent.integrations.plotting.chrome import add_scalebar_and_north
from gis_agent.integrations.plotting.layout_spec import default_layout_spec, validate_layout_spec
from gis_agent.integrations.plotting.recipes import finalize_map_panel
from gis_agent.server.figure_service import FigureService
from gis_agent.server.session_manager import SessionManager
from gis_agent.server.workspace_service import StudioPreferences, WorkspaceService


def test_studio_preferences_none_styles_and_show_title_graticule_persistence(tmp_path: Path) -> None:
    settings = tmp_path / "settings.json"
    ws = WorkspaceService(tmp_path, settings_path=settings)

    prefs = StudioPreferences(
        north_style="none",
        scale_style="none",
        basemap="offline",
        execution_policy="auto",
        label_language="英文",
        show_title=False,
        show_graticule=False,
    )
    saved = ws.save_preferences(prefs)
    assert saved["north_style"] == "none"
    assert saved["scale_style"] == "none"
    assert saved["show_title"] is False
    assert saved["show_graticule"] is False

    # Reload in a fresh WorkspaceService instance
    ws2 = WorkspaceService(tmp_path, settings_path=settings)
    loaded = ws2.preferences()
    assert loaded is not None
    assert loaded["north_style"] == "none"
    assert loaded["scale_style"] == "none"
    assert loaded["show_title"] is False
    assert loaded["show_graticule"] is False

    # WorkspaceContext passthrough
    mgr = SessionManager(ws2, FigureService())
    ctx = mgr._build_workspace_context({}, tmp_path / "out")
    assert isinstance(ctx, WorkspaceContext)
    cp = ctx.to_dict()["cartography_preferences"]
    assert cp["north_style"] == "none"
    assert cp["scale_style"] == "none"
    assert cp["show_title"] is False
    assert cp["show_graticule"] is False


def test_legacy_settings_without_show_title_defaults_true(tmp_path: Path) -> None:
    settings = tmp_path / "settings.json"
    settings.write_text(
        json.dumps(
            {
                "preferences": {
                    "north_style": "compass_star",
                    "scale_style": "cartographic",
                    "basemap": "offline",
                    "execution_policy": "auto",
                    "label_language": "随任务",
                }
            }
        ),
        encoding="utf-8",
    )
    ws = WorkspaceService(tmp_path, settings_path=settings)
    loaded = ws.preferences()
    assert loaded is not None
    assert loaded["show_title"] is True
    assert loaded["show_graticule"] is True


def test_plotting_chrome_recipes_and_layout_spec_accept_none_styles() -> None:
    fig, ax = plt.subplots(figsize=(5, 4), dpi=100)
    try:
        ax.plot([118.0, 119.0], [31.0, 32.0])
        res = add_scalebar_and_north(ax, crs_units="degree", scale_style="none", north_style="none")
        assert res["backend"] == "none"
        assert res["scale_style"] == "none"
        assert res["north_style"] == "none"
        assert res["scale_artist"] is None
        assert res["north_artists"] == []
        assert not any(getattr(ch, "get_gid", lambda: None)() in {"scalebar", "north_arrow"} for ch in ax.get_children())

        meta = finalize_map_panel(ax, crs="EPSG:4326", crs_units="degree", graticule=False, scale_style="none", north_style="none")
        assert meta["chrome"] is None
        assert meta["graticule"] is None
    finally:
        plt.close(fig)

    spec = default_layout_spec()
    spec["elements"]["scale_bar"]["style"] = "none"
    spec["elements"]["north_arrow"]["style"] = "none"
    validated = validate_layout_spec(spec)
    assert validated["elements"]["scale_bar"]["style"] == "none"
    assert validated["elements"]["north_arrow"]["style"] == "none"

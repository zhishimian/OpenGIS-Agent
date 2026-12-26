import copy
import json
from pathlib import Path

import gis_agent.server
from fastapi.testclient import TestClient
import pytest
from gis_agent.server.app import create_app
from gis_agent.server.figure_service import FigureService
from gis_agent.server.session_manager import SessionManager
from gis_agent.server.spatial_service import SpatialService
from gis_agent.server.workspace_service import WorkspaceService


def test_cursor_and_full_csv_stats(tmp_path):
    spatial = SpatialService()
    pt = spatial.project_cursor("EPSG:32650", 117, 0)
    assert pt["x"] == pytest.approx(500000) and pt["unit"] == "metre"
    assert spatial.project_cursor("EPSG:4326", -70, -25) == {"x": -70, "y": -25, "unit": "degree"}
    with pytest.raises(ValueError):
        spatial.project_cursor("EPSG:3857", 20, 100)
    csv = tmp_path / "large.csv"
    csv.write_text("lon,lat,n\n" + "1,2,1\n" * 50_000 + "1,2,999\n")
    stats = spatial.get_attributes(str(csv), stats_only=True, stats_field="n", classify_method="equal_interval")["stats"]
    assert stats["max"] == 999 and stats["count"] == 50_001 and stats["breaks"][-1] == 999
    table = spatial.get_attributes(str(csv), page_size=10)
    assert table["truncated"] and table["total"] == 50_000


def test_local_sheet_and_replay(tmp_path):
    ws = WorkspaceService(tmp_path, settings_path=tmp_path / "settings.json")
    figures = FigureService()
    manager = SessionManager(ws, figures)
    sid = manager.create_session()["session_id"]
    spatial = SpatialService()
    app = create_app(ws, manager, spatial, figures, token="test")
    client = TestClient(app, headers={"X-OpenGIS-Token": "test"})
    csv = tmp_path / "sample.csv"
    csv.write_text("lon,lat,score\n117.1,32.5,0\n117.2,32.8,20\n118.2,32.6,40\n117.8,32.7,80\n")
    layer = dict(name="Sample", path=str(csv), kind="vector", mode="graduated", field="score",
                 breaks=[0, 20, 40, 80], palette=["#225533", "#22cc99", "#ffaa00"], fids=[0, 1, 2])
    ctx = manager._build_workspace_context({"selected_feature_ids": [1], "selected_feature_layer": str(csv)}, tmp_path)
    assert ctx.to_dict()["selected_feature_layer"] == str(csv)
    body = dict(session_id=sid, layers=[layer], crs="EPSG:32650", title="Original")
    assert client.post("/api/figures/thematic", json={**body, "layers": [{**layer, "path": str(tmp_path.parent / 'other.csv')}]}).status_code == 403
    response = client.post("/api/figures/thematic", json=body)
    assert response.status_code == 200, response.text
    directory = Path(response.json()["figure_dir"])
    assert all((directory / file).is_file() for file in ("map.png", "map.svg", "preview.png", "render_source.py", "map_recipe.json"))
    info = figures.get_layout(figure_dir=directory)
    spec = copy.deepcopy(info["layout_spec"])
    assert spec["elements"]["title"]["text"] == "Original"
    assert spec["elements"]["map_panels"][0]["crs"] == "EPSG:32650"
    assert not info["script_missing"]
    spec["elements"]["title"]["text"] = "Updated"
    spec["elements"]["map_panels"][0]["colormap"] = "viridis"
    spec["elements"]["text_annotations"] = [{"id": "label", "text": "Study area", "bbox": [.4, .3, .6, .35]}]
    spec["elements"]["shape_annotations"] = [{"id": "box", "shape": "rect", "bbox": [.2, .4, .3, .5]}]
    spec["canvas"]["preset"] = "nature_double"
    replay = client.post("/api/figures/layout/render", json={"figure_dir": str(directory), "layout_spec": spec})
    assert replay.status_code == 200, replay.text
    assert replay.json()["layout_spec"]["elements"]["title"]["text"] == "Updated"
    assert figures.get_layout(figure_dir=directory)["revisions"][0]["elements"]["title"]["text"] == "Original"
    revised = replay.json()["layout_spec"]
    assert revised["elements"]["text_annotations"][0]["text"] == "Study area"
    assert revised["elements"]["shape_annotations"][0]["shape"] == "rect"
    assert revised["elements"]["map_panels"][0]["colormap"] == "viridis"
    assert "#440154" in (directory / "map.svg").read_text()
    assert revised["canvas"]["preset"] == "nature_double"
    revised["canvas"]["dpi"] = 150
    next_version = figures.rerender_layout(figure_dir=directory, layout_spec=revised, formats=["png"])
    assert next_version["layout_spec"]["elements"]["text_annotations"] == revised["elements"]["text_annotations"]
    assert set(next_version["files"]) == {"png"}
    gallery = figures.list_figures(directory)
    assert len(gallery) == 1 and gallery[0]["current_formats"] == ["png"]
    assert (directory / "map.svg").exists() and gallery[0]["svg_layers"] == []
    assert len(next_version["revisions"]) == 2
    csv.unlink()
    with pytest.raises(RuntimeError):
        figures.rerender_layout(figure_dir=directory, layout_spec=info["layout_spec"])
    assert figures.get_layout(figure_dir=directory)["layout_spec"]["elements"]["title"]["text"] == "Updated"
    assert not list(directory.glob(".layout-*.json"))


def test_layout_history_is_bounded_and_readable_after_restart(tmp_path, monkeypatch):
    from gis_agent.integrations.plotting.layout_spec import default_elements, save_layout_spec

    service = FigureService()
    path = tmp_path / "layout_spec.json"
    spec = {"version": 1, "canvas": {}, "elements": default_elements()}
    save_layout_spec(spec, path)

    def render(*, layout_spec, **kwargs):
        save_layout_spec(layout_spec, path)
        return {"layout_spec": layout_spec}

    monkeypatch.setattr(service, "_render_layout", render)
    for i in range(12):
        spec = service.get_layout(figure_dir=tmp_path)["layout_spec"]
        spec["elements"]["title"]["text"] = str(i)
        service.rerender_layout(figure_dir=tmp_path, layout_spec=spec)
    history = FigureService().get_layout(figure_dir=tmp_path)["revisions"]
    assert [rev["elements"]["title"]["text"] for rev in history] == [str(i) for i in range(10, 0, -1)]
    assert all(set(rev) == {"saved_at", "canvas", "elements"} for rev in history)


@pytest.mark.parametrize("mode", ["single", "continuous", "unique", "raster"])
def test_local_map_types(tmp_path, mode):
    from gis_agent.server.app import ThematicLayer
    import rasterio
    import numpy as np

    if mode == "raster":
        path = tmp_path / "grid.tif"
        with rasterio.open(path, "w", driver="GTiff", width=32, height=32, count=1,
                           dtype="float32", crs="EPSG:4326", nodata=-999,
                           transform=rasterio.transform.from_origin(110, 40, .1, .1)) as dst:
            dst.write(np.arange(1024, dtype="float32").reshape((32, 32)), 1)
        layer = ThematicLayer(path=str(path), kind="raster", name="Elevation", vcenter=500)
    else:
        path = tmp_path / "points.geojson"
        path.write_text(json.dumps({"type": "FeatureCollection", "features": [
            {"type": "Feature", "geometry": {"type": "Point", "coordinates": [110 + n, 30 + n]},
             "properties": {"value": n}} for n in (1, 2, 3)
        ]}))
        layer = ThematicLayer(path=str(path), kind="vector", mode=mode, name="Test", field=None if mode == "single" else "value",
                              value_range=(0, 10) if mode == "continuous" else None,
                              palette=["#220088", "#3399ff", "#44ffff"], categories=["1", "2", "3"])
    figures = FigureService()
    crs = "EPSG:4326" if mode == "single" else "EPSG:3857"
    out = figures.render_thematic(tmp_path, dict(layers=[layer.model_dump()], width_mm=150, crs=crs,
                                                north="none", scale="none", title="", graticule=False))
    directory = Path(out["figure_dir"])
    spec = figures.get_layout(figure_dir=directory)["layout_spec"]
    if mode in ("single", "unique"):
        assert spec["elements"]["legends"]
        assert not figures.list_figures(directory)[0]["layout_diagnostics"]["hygiene"]["duplicate_legend_warning"]
    else:
        assert spec["elements"]["colorbars"]
    assert not spec["elements"]["title"]["text"]

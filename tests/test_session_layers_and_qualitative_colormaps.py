"""Tests for session layer persistence (across restart) and qualitative/discrete raster colormaps."""
from __future__ import annotations

import json
from pathlib import Path

import gis_agent.server  # Sanitize host PROJ/GDAL env vars before importing spatial wheels.
from fastapi.testclient import TestClient
import geopandas as gpd
from matplotlib import colors as mcolors
import numpy as np
from PIL import Image
import pytest
import rasterio
from rasterio.transform import from_origin
from shapely.geometry import Polygon

from gis_agent.adapters.stubs import WorkspaceContext
from gis_agent.integrations.plotting.palettes import QUALITATIVE_PALETTES
from gis_agent.persistence.sessions import SessionStore
from gis_agent.server.app import create_app
from gis_agent.server.figure_service import FigureService
from gis_agent.server.session_manager import SessionManager
from gis_agent.server.spatial_service import SpatialService
from gis_agent.server.workspace_service import WorkspaceService


def _write_raster(path: Path, data: np.ndarray, *, dtype: str = "float32") -> Path:
    h, w = data.shape
    with rasterio.open(
        path,
        "w",
        driver="GTiff",
        height=h,
        width=w,
        count=1,
        dtype=dtype,
        crs="EPSG:4326",
        transform=from_origin(118.0, 32.0, 0.01, 0.01),
    ) as dst:
        dst.write(data.astype(dtype), 1)
    return path


def _write_vector(path: Path) -> Path:
    gdf = gpd.GeoDataFrame(
        {"name": ["A"], "val": [1.5]},
        geometry=[Polygon([(118.0, 31.8), (118.2, 31.8), (118.2, 32.0), (118.0, 32.0)])],
        crs="EPSG:4326",
    )
    gdf.to_file(path, driver="GeoJSON")
    return path


def test_session_layers_and_attached_files_persist_across_restart(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("gis_agent.config.load_dotenv", lambda _: None)
    project = tmp_path / "project"
    project.mkdir()
    outside = tmp_path / "external_data"
    outside.mkdir()
    settings_file = tmp_path / "settings.json"

    ext_raster = _write_raster(outside / "lulc.tif", np.array([[1, 2], [3, 1]], dtype=np.uint8), dtype="uint8")
    ext_vector = _write_vector(outside / "boundary.geojson")
    unauth_vector = _write_vector(outside / "unauthorized.geojson")

    # Phase 1: attach external files, create session, save layers (including an unauthorized entry)
    ws1 = WorkspaceService(project, settings_path=settings_file)
    fig1 = FigureService()
    mgr1 = SessionManager(ws1, fig1)
    app1 = create_app(ws1, mgr1, SpatialService(), fig1, token="tok")
    c1 = TestClient(app1)
    headers = {"X-OpenGIS-Token": "tok"}

    sid = c1.post("/api/sessions", json={}, headers=headers).json()["session_id"]
    assert c1.post("/api/workspace/attach", json={"path": str(ext_raster)}, headers=headers).status_code == 200
    assert c1.post("/api/workspace/attach", json={"path": str(ext_vector)}, headers=headers).status_code == 200

    put_res = c1.put(
        f"/api/sessions/{sid}/layers",
        json={
            "layers": [
                {
                    "path": str(ext_vector),
                    "kind": "vector",
                    "role": "input",
                    "visible": False,
                    "opacity": 0.6,
                    "color": "#dc2626",
                    "styleField": "val",
                    "order": 0,
                },
                {
                    "path": str(ext_raster),
                    "kind": "raster",
                    "role": "input",
                    "visible": True,
                    "opacity": 0.85,
                    "band": 1,
                    "colormap": "pub_lulc",
                    "vcenter": 0,
                    "order": 1,
                    "useColormapForExport": True,
                },
                {
                    "path": str(unauth_vector),
                    "kind": "vector",
                    "role": "input",
                    "order": 2,
                },
            ]
        },
        headers=headers,
    )
    assert put_res.status_code == 200
    body = put_res.json()
    assert body["ok"] is True
    assert len(body["layers"]) == 2
    assert body["skipped"] == 1

    # Phase 2: simulate full software restart with fresh WorkspaceService + SessionManager instances
    ws2 = WorkspaceService(project, settings_path=settings_file)
    fig2 = FigureService()
    mgr2 = SessionManager(ws2, fig2)
    app2 = create_app(ws2, mgr2, SpatialService(), fig2, token="tok")
    c2 = TestClient(app2)

    # Attached files list restored
    files_res = c2.get("/api/workspace/files", headers=headers).json()
    attached_paths = {item["path"] for item in files_res["attached"]}
    assert str(ext_raster.resolve()) in attached_paths
    assert str(ext_vector.resolve()) in attached_paths

    # Session detail restores input raster + vector with exact styles and order
    det = c2.get(f"/api/sessions/{sid}", headers=headers).json()
    layers = det["layers"]
    assert len(layers) == 2
    assert layers[0]["path"] == str(ext_vector.resolve())
    assert layers[0]["role"] == "input"
    assert layers[0]["visible"] is False
    assert layers[0]["opacity"] == 0.6
    assert layers[0]["color"] == "#dc2626"
    assert layers[0]["styleField"] == "val"
    assert layers[1]["path"] == str(ext_raster.resolve())
    assert layers[1]["role"] == "input"
    assert layers[1]["colormap"] == "pub_lulc"
    assert layers[1]["vcenter"] == 0
    assert layers[1]["useColormapForExport"] is True

    # Re-authorized external raster can be queried with zero 403
    meta_res = c2.get("/api/spatial/layer-meta", params={"path": str(ext_raster)}, headers=headers)
    assert meta_res.status_code == 200
    preview_res = c2.get(
        "/api/spatial/raster/preview",
        params={"path": str(ext_raster), "colormap": "pub_lulc"},
        headers=headers,
    )
    assert preview_res.status_code == 200

    # Phase 3: delete the vector file -> get_session_detail silently skips it without crashing
    ext_vector.unlink()
    det_after_delete = c2.get(f"/api/sessions/{sid}", headers=headers).json()
    assert len(det_after_delete["layers"]) == 1
    assert det_after_delete["layers"][0]["path"] == str(ext_raster.resolve())


def test_qualitative_raster_colormap_rendering_discrete_and_binned(tmp_path: Path) -> None:
    import io

    spatial = SpatialService()

    # 1. Integer/categorical raster with pub_lulc -> exact discrete palette RGB values (no blending)
    cat_path = _write_raster(
        tmp_path / "lulc_cat.tif",
        np.array([[10, 20, 30], [20, 30, 10]], dtype=np.uint8),
        dtype="uint8",
    )
    res_cat = spatial.get_raster_preview(str(cat_path), width=64, height=64, colormap="pub_lulc")
    assert res_cat["stats"]["mode"] == "discrete"
    assert res_cat["stats"]["classes"] == [10, 20, 30]
    img_cat = np.asarray(Image.open(io.BytesIO(res_cat["png_bytes"])).convert("RGBA"))
    visible_rgb = set(map(tuple, img_cat[img_cat[:, :, 3] > 0][:, :3].tolist()))
    expected_palette = {
        tuple(int(round(c * 255)) for c in mcolors.to_rgb(hex_c))
        for hex_c in QUALITATIVE_PALETTES["pub_lulc"][:3]
    }
    assert visible_rgb == expected_palette

    # 2. Continuous float raster with okabe_ito -> discrete binned steps (only exact palette colors)
    float_data = np.linspace(0.0, 100.0, 100, dtype=np.float32).reshape(10, 10) + 0.123
    float_path = _write_raster(tmp_path / "cont.tif", float_data, dtype="float32")
    res_bin = spatial.get_raster_preview(str(float_path), width=64, height=64, colormap="okabe_ito")
    assert res_bin["stats"]["mode"] == "discrete_binned"
    img_bin = np.asarray(Image.open(io.BytesIO(res_bin["png_bytes"])).convert("RGBA"))
    visible_bin_rgb = set(map(tuple, img_bin[img_bin[:, :, 3] > 0][:, :3].tolist()))
    okabe_rgb = {
        tuple(int(round(c * 255)) for c in mcolors.to_rgb(hex_c))
        for hex_c in QUALITATIVE_PALETTES["okabe_ito"]
    }
    assert visible_bin_rgb.issubset(okabe_rgb)

    # 3. Existing continuous colormap still uses mode="single"
    res_cont = spatial.get_raster_preview(str(float_path), width=64, height=64, colormap="batlow")
    assert res_cont["stats"]["mode"] == "single"

    # 4. ArcGIS-style classification methods on continuous/diverging/value rasters
    for method in ("jenks", "quantile", "equal_interval", "stddev"):
        res_cls = spatial.get_raster_preview(
            str(float_path),
            width=64,
            height=64,
            colormap="vik",
            classify_method=method,
            num_classes=5,
        )
        assert res_cls["stats"]["mode"] == "classified"
        assert res_cls["stats"]["classify_method"] == method
        assert res_cls["stats"]["class_count"] == 5
        assert len(res_cls["stats"]["breaks"]) == 6

    # 5. New Nature Skills / ArcGIS palettes render cleanly
    for new_qual in ("nature_semantic", "nmi_pastel", "arcgis_pastel"):
        res_q = spatial.get_raster_preview(str(cat_path), width=64, height=64, colormap=new_qual)
        assert res_q["stats"]["mode"] == "discrete"
    for new_cont in ("mono_indigo", "mono_slate", "elevation_arcgis", "ocean_depth"):
        res_c = spatial.get_raster_preview(str(float_path), width=64, height=64, colormap=new_cont)
        assert res_c["stats"]["mode"] == "single"


def test_workspace_context_layer_colormaps_passthrough(tmp_path: Path) -> None:
    ws = WorkspaceService(tmp_path, settings_path=tmp_path / "settings.json")
    mgr = SessionManager(ws, FigureService())
    raw_ctx = {
        "selected_layers": ["/tmp/lulc.tif"],
        "layer_colormaps": [
            {"path": "/tmp/lulc.tif", "name": "lulc.tif", "band": 1, "colormap": "pub_lulc", "discrete": True},
        ],
    }
    ctx = mgr._build_workspace_context(raw_ctx, tmp_path / "out")
    assert isinstance(ctx, WorkspaceContext)
    payload = ctx.to_dict()
    assert payload["layer_colormaps"] == [
        {"path": "/tmp/lulc.tif", "name": "lulc.tif", "band": 1, "colormap": "pub_lulc", "discrete": True},
    ]

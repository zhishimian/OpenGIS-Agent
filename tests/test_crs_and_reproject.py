"""Tests for CRS validation, auto_utm, vector/raster reprojection, and active_crs session persistence."""
from __future__ import annotations

from pathlib import Path

import gis_agent.server  # Sanitize host PROJ/GDAL env vars before importing spatial wheels.
from fastapi.testclient import TestClient
import geopandas as gpd
import numpy as np
from pyproj import CRS
import rasterio
from rasterio.transform import from_bounds
from shapely.geometry import Polygon

from gis_agent.server.app import create_app
from gis_agent.server.figure_service import FigureService
from gis_agent.server.session_manager import SessionManager
from gis_agent.server.spatial_service import SpatialService
from gis_agent.server.workspace_service import WorkspaceService


def _write_sample_vector(path: Path) -> Path:
    gdf = gpd.GeoDataFrame(
        {"name": ["A"]},
        geometry=[Polygon([(121.0, 31.0), (122.0, 31.0), (122.0, 31.5), (121.0, 31.5)])],
        crs="EPSG:4326",
    )
    gdf.to_file(path, driver="GeoJSON")
    return path


def _write_sample_raster(path: Path) -> Path:
    data = np.arange(100, dtype=np.float32).reshape((10, 10))
    transform = from_bounds(121.0, 31.0, 122.0, 32.0, 10, 10)
    with rasterio.open(
        path,
        "w",
        driver="GTiff",
        height=10,
        width=10,
        count=1,
        dtype="float32",
        crs="EPSG:4326",
        transform=transform,
    ) as dst:
        dst.write(data, 1)
    return path


def test_crs_validate_endpoint(tmp_path: Path) -> None:
    project = tmp_path / "workspace"
    project.mkdir()
    ws = WorkspaceService(project, settings_path=tmp_path / "settings.json")
    figures = FigureService()
    app = create_app(ws, SessionManager(ws, figures), SpatialService(), figures, token="tok")
    client = TestClient(app)
    headers = {"X-OpenGIS-Token": "tok"}

    # EPSG:4326
    r1 = client.post("/api/spatial/crs/validate", json={"crs": "EPSG:4326"}, headers=headers)
    assert r1.status_code == 200
    assert r1.json()["resolved_crs"] == "EPSG:4326"
    assert r1.json()["is_geographic"] is True

    # China Albers PROJ string
    albers = "+proj=aea +lat_1=25 +lat_2=47 +lon_0=105 +datum=WGS84 +units=m"
    r2 = client.post("/api/spatial/crs/validate", json={"crs": albers}, headers=headers)
    assert r2.status_code == 200
    assert r2.json()["ok"] is True
    assert r2.json()["is_projected"] is True

    # auto_utm with Shanghai coordinates -> EPSG:32651
    r3 = client.post(
        "/api/spatial/crs/validate",
        json={"crs": "auto_utm", "lon": 121.5, "lat": 31.2},
        headers=headers,
    )
    assert r3.status_code == 200
    assert r3.json()["resolved_crs"] == "EPSG:32651"
    assert r3.json()["is_projected"] is True

    # auto_utm without coords stays symbolic
    r4 = client.post("/api/spatial/crs/validate", json={"crs": "auto_utm"}, headers=headers)
    assert r4.status_code == 200
    assert r4.json()["resolved_crs"] == "auto_utm"

    # Invalid CRS -> 400
    r5 = client.post("/api/spatial/crs/validate", json={"crs": "NOT_A_REAL_CRS_XYZ"}, headers=headers)
    assert r5.status_code == 400


def test_reproject_vector_and_raster_non_overwrite(tmp_path: Path) -> None:
    project = tmp_path / "workspace"
    project.mkdir()
    vec = _write_sample_vector(project / "zone.geojson")
    ras = _write_sample_raster(project / "dem.tif")
    vec_orig_bytes = vec.read_bytes()
    ras_orig_bytes = ras.read_bytes()

    ws = WorkspaceService(project, settings_path=tmp_path / "settings.json")
    figures = FigureService()
    mgr = SessionManager(ws, figures)
    sid = mgr.create_session()["session_id"]
    app = create_app(ws, mgr, SpatialService(), figures, token="tok")
    client = TestClient(app)
    headers = {"X-OpenGIS-Token": "tok"}

    # Reproject vector to EPSG:3857
    rv = client.post(
        "/api/spatial/reproject",
        json={"path": str(vec), "target_crs": "EPSG:3857", "session_id": sid},
        headers=headers,
    )
    assert rv.status_code == 200, rv.text
    out_v = Path(rv.json()["output_path"])
    assert out_v.is_file()
    assert out_v.resolve() != vec.resolve()
    assert rv.json()["target_crs"] == "EPSG:3857"
    assert CRS.from_user_input(gpd.read_file(out_v).crs).to_epsg() == 3857
    assert vec.read_bytes() == vec_orig_bytes

    # Reproject raster using auto_utm (Shanghai center -> EPSG:32651)
    rr = client.post(
        "/api/spatial/reproject",
        json={"path": str(ras), "target_crs": "auto_utm", "session_id": sid},
        headers=headers,
    )
    assert rr.status_code == 200, rr.text
    out_r = Path(rr.json()["output_path"])
    assert out_r.is_file()
    assert out_r.resolve() != ras.resolve()
    assert rr.json()["target_crs"] == "EPSG:32651"
    with rasterio.open(out_r) as src:
        assert CRS.from_user_input(src.crs).to_epsg() == 32651
    assert ras.read_bytes() == ras_orig_bytes


def test_active_crs_persists_across_session_manager_restart(tmp_path: Path) -> None:
    project = tmp_path / "workspace"
    project.mkdir()
    vec = _write_sample_vector(project / "pts.geojson")
    settings = tmp_path / "settings.json"

    ws1 = WorkspaceService(project, settings_path=settings)
    figures1 = FigureService()
    mgr1 = SessionManager(ws1, figures1)
    sid = mgr1.create_session()["session_id"]

    app = create_app(ws1, mgr1, SpatialService(), figures1, token="tok")
    client = TestClient(app)
    headers = {"X-OpenGIS-Token": "tok"}

    res = client.put(
        f"/api/sessions/{sid}/layers",
        json={
            "layers": [{"path": str(vec), "kind": "vector", "role": "input", "order": 0}],
            "active_crs": "EPSG:3857",
        },
        headers=headers,
    )
    assert res.status_code == 200, res.text

    # Simulate restart with fresh service instances
    ws2 = WorkspaceService(project, settings_path=settings)
    mgr2 = SessionManager(ws2, FigureService())
    det = mgr2.get_session_detail(sid)
    assert det["active_crs"] == "EPSG:3857"
    assert len(det["layers"]) == 1
    assert det["layers"][0]["path"] == str(vec.resolve())


def test_crs_preview_endpoint_wgs84_china_albers_and_polar(tmp_path: Path) -> None:
    project = tmp_path / "workspace"
    project.mkdir()
    ws = WorkspaceService(project, settings_path=tmp_path / "settings.json")
    figures = FigureService()
    app = create_app(ws, SessionManager(ws, figures), SpatialService(), figures, token="tok")
    client = TestClient(app)
    headers = {"X-OpenGIS-Token": "tok"}

    albers = "+proj=aea +lat_1=25 +lat_2=47 +lon_0=105 +datum=WGS84 +units=m"
    for crs, expect_hint in (
        ("EPSG:4326", "地理经纬度"),
        (albers, "等积"),
        ("EPSG:3413", "正形"),
    ):
        res = client.post(
            "/api/spatial/crs/preview",
            json={"crs": crs, "study_bbox_wgs84": [110.0, 28.0, 122.0, 35.0]},
            headers=headers,
        )
        assert res.status_code == 200, res.text
        data = res.json()
        assert data["ok"] is True
        assert data["width"] == 240
        assert data["height"] == 150
        assert len(data["graticules"]) > 0
        assert len(data["outline"]) > 0
        assert data["study_box"] is not None
        assert expect_hint in data["distortion_hint"]


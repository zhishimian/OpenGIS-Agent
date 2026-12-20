"""Tests for unified GIS auto-discovery & data fetching (`fetch_gis_data`)."""
from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

import geopandas as gpd
import numpy as np
import pytest
import rasterio
from rasterio.transform import from_bounds as transform_from_bounds

from gis_agent.adapters.harness_mcp import build_harness_tools
from gis_agent.skills import skill_index
from gis_agent.tools import data_fetcher
from gis_agent.tools.data_fetcher import fetch_gis_data, make_data_fetcher_tool


def _sample_datav_geojson() -> dict:
    return {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {"adcode": 320100, "name": "南京市", "level": "city"},
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [[[118.4, 31.2], [119.2, 31.2], [119.2, 32.6], [118.4, 32.6], [118.4, 31.2]]],
                },
            },
            {
                "type": "Feature",
                "properties": {"adcode": 320500, "name": "苏州市", "level": "city"},
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [[[119.9, 30.8], [121.2, 30.8], [121.2, 32.0], [119.9, 32.0], [119.9, 30.8]]],
                },
            },
        ],
    }


def test_offline_china_standard_and_province_outline(tmp_path: Path) -> None:
    res = fetch_gis_data("中国", dataset="china_full", output_dir=str(tmp_path / "out"), cache_dir=tmp_path / "cache")
    assert res["ok"] is True
    assert res["china_compliant"] is True
    assert res["source"] == "bundled_china_standard"
    layers = {f["layer"] for f in res["files"]}
    assert {"provinces", "ten_dash_line", "national_boundary"} <= layers
    assert Path(res["files"][0]["path"]).parent == (tmp_path / "out").resolve()

    prov = fetch_gis_data("江苏省", dataset="boundary", subdivisions=False, output_dir=str(tmp_path / "js_out"), cache_dir=tmp_path / "cache")
    assert prov["ok"] is True
    assert prov["china_compliant"] is True
    assert prov["source"] == "bundled_china_standard"
    assert prov["files"][0]["feature_count"] == 1


def test_china_compliance_never_falls_back_to_natural_earth(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    def _fail_get(*args, **kwargs):
        raise OSError("simulated offline")

    monkeypatch.setattr(data_fetcher.requests, "get", _fail_get)
    monkeypatch.setattr(data_fetcher, "_try_cnmaps_fallback", lambda *a, **kw: (None, ""))

    res = fetch_gis_data("江苏省", dataset="boundary", subdivisions=True, cache_dir=tmp_path / "cache")
    assert res["ok"] is False
    assert res["error_type"] == "network_unavailable"
    assert res["china_compliant"] is True
    assert any(a["source"] == "datav_aliyun" for a in res["attempts"])


def test_datav_fetch_and_cache_hit(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    calls = {"count": 0}

    def _mock_get(url, *args, **kwargs):
        calls["count"] += 1
        return SimpleNamespace(status_code=200, json=_sample_datav_geojson)

    monkeypatch.setattr(data_fetcher.requests, "get", _mock_get)
    cache = tmp_path / "cache"
    out1 = tmp_path / "run1"
    out2 = tmp_path / "run2"

    r1 = fetch_gis_data("江苏省", dataset="boundary", subdivisions=True, output_dir=str(out1), cache_dir=cache)
    assert r1["ok"] is True
    assert r1["source"] == "datav_aliyun"
    assert r1["cache_hit"] is False
    assert r1["files"][0]["feature_count"] == 2
    assert calls["count"] == 1

    r2 = fetch_gis_data("江苏省", dataset="boundary", subdivisions=True, output_dir=str(out2), cache_dir=cache)
    assert r2["ok"] is True
    assert r2["cache_hit"] is True
    assert calls["count"] == 1
    assert Path(r2["files"][0]["path"]).is_file()


def test_world_country_coastline_and_suggestions(tmp_path: Path) -> None:
    world = fetch_gis_data("世界", dataset="world_admin0", cache_dir=tmp_path / "cache")
    assert world["ok"] is True
    assert world["files"][0]["feature_count"] == 242

    br = fetch_gis_data("巴西", dataset="boundary", output_dir=str(tmp_path / "br"), cache_dir=tmp_path / "cache")
    assert br["ok"] is True
    assert br["region"] == "Brazil"
    assert br["files"][0]["feature_count"] == 1

    coast = fetch_gis_data("Brazil", dataset="coastline", output_dir=str(tmp_path / "coast"), cache_dir=tmp_path / "cache")
    assert coast["ok"] is True
    assert len(coast["files"]) == 2

    bad = fetch_gis_data("Brazill", dataset="boundary", cache_dir=tmp_path / "cache")
    assert bad["ok"] is False
    assert bad["error_type"] == "region_not_found"
    assert "Brazil" in bad["suggestions"]


def test_osm_roads_and_poi_mirror_fallback_and_bbox_guard(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    huge = fetch_gis_data("江苏省", dataset="osm_roads", cache_dir=tmp_path / "cache")
    assert huge["ok"] is False
    assert huge["error_type"] == "bbox_too_large"

    seen_urls: list[str] = []

    def _mock_post(url, *args, **kwargs):
        seen_urls.append(url)
        if len(seen_urls) == 1:
            return SimpleNamespace(status_code=502, json=lambda: {})
        if "highway" in (kwargs.get("data") or {}).get("data", ""):
            payload = {
                "elements": [
                    {"type": "node", "id": 1, "lon": 118.78, "lat": 32.04},
                    {"type": "node", "id": 2, "lon": 118.80, "lat": 32.06},
                    {"type": "way", "id": 10, "nodes": [1, 2], "tags": {"name": "中山东路", "highway": "primary"}},
                ]
            }
        else:
            payload = {
                "elements": [
                    {"type": "node", "id": 101, "lon": 118.79, "lat": 32.05, "tags": {"name": "南京鼓楼医院", "amenity": "hospital"}},
                    {"type": "way", "id": 102, "center": {"lon": 118.77, "lat": 32.04}, "tags": {"name": "江苏省人民医院", "amenity": "hospital"}},
                ]
            }
        return SimpleNamespace(status_code=200, json=lambda: payload)

    monkeypatch.setattr(data_fetcher.requests, "post", _mock_post)
    bbox_region = "bbox:118.75,32.02,118.85,32.10"

    roads = fetch_gis_data(bbox_region, dataset="osm_roads", output_dir=str(tmp_path / "osm"), cache_dir=tmp_path / "cache")
    assert roads["ok"] is True
    assert len(seen_urls) == 2
    assert roads["files"][0]["feature_count"] == 1
    assert gpd.read_file(roads["files"][0]["path"]).geometry.iloc[0].geom_type == "LineString"

    poi = fetch_gis_data(bbox_region, dataset="osm_poi", query_tag="amenity=hospital", output_dir=str(tmp_path / "osm"), cache_dir=tmp_path / "cache")
    assert poi["ok"] is True
    assert poi["files"][0]["feature_count"] == 2


def test_dem_planetary_computer_clip_and_bbox_guard(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    huge = fetch_gis_data("Brazil", dataset="dem", cache_dir=tmp_path / "cache")
    assert huge["ok"] is False
    assert huge["error_type"] == "bbox_too_large"

    synth_tif = tmp_path / "synth_dem.tif"
    arr = np.linspace(10.0, 420.0, 20 * 20, dtype="float32").reshape(1, 20, 20)
    transform = transform_from_bounds(118.70, 32.00, 119.00, 32.20, 20, 20)
    with rasterio.Env(PROJ_DATA=data_fetcher._ensure_proj_data()):
        with rasterio.open(
            synth_tif,
            "w",
            driver="GTiff",
            height=20,
            width=20,
            count=1,
            dtype="float32",
            crs="EPSG:4326",
            transform=transform,
            nodata=-9999.0,
        ) as dst:
            dst.write(arr)

    monkeypatch.setattr(
        data_fetcher.requests,
        "post",
        lambda *a, **kw: SimpleNamespace(
            status_code=200,
            json=lambda: {"features": [{"assets": {"data": {"href": str(synth_tif)}}}]},
        ),
    )
    monkeypatch.setattr(
        data_fetcher.requests,
        "get",
        lambda *a, **kw: SimpleNamespace(status_code=200, json=lambda: {"token": ""}),
    )

    dem = fetch_gis_data(
        "bbox:118.78,32.04,118.90,32.12",
        dataset="dem",
        output_dir=str(tmp_path / "dem_out"),
        cache_dir=tmp_path / "cache",
    )
    assert dem["ok"] is True
    assert dem["source"] == "planetary_computer_cop_dem_30"
    meta = dem["files"][0]
    assert Path(meta["path"]).is_file()
    assert meta["elevation_stats_m"]["max"] > meta["elevation_stats_m"]["min"]


def test_mcp_tool_native_tool_and_skill_exposed(tmp_path: Path) -> None:
    tool = make_data_fetcher_tool(tmp_path / "cache")
    assert tool.name == "fetch_gis_data"

    harness_tools = build_harness_tools(tmp_path)
    assert "fetch_gis_data" in harness_tools

    skills = {s["name"]: s for s in skill_index()}
    assert "gis-data-fetching" in skills

    carto_skill = Path(skills["gis-cartography"]["path"]).read_text(encoding="utf-8")
    assert "20.4M affected" in carto_skill

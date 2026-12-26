"""Tests for ArcGIS/QGIS-style vector attribute classification, unique values, persistence, and AI context."""
from __future__ import annotations

from pathlib import Path

import gis_agent.server  # Sanitize host PROJ/GDAL env vars before importing spatial wheels.
import geopandas as gpd
from shapely.geometry import Point

from gis_agent.adapters.stubs import WorkspaceContext
from gis_agent.server.figure_service import FigureService
from gis_agent.server.session_manager import SessionManager
from gis_agent.server.spatial_service import SpatialService
from gis_agent.server.workspace_service import WorkspaceService


def _write_test_points(path: Path) -> Path:
    n = 40
    gdf = gpd.GeoDataFrame(
        {
            # Includes negative, zero, and skewed positive values to test geometric offset
            "score": [float((i - 5) * 2.5) if i < 20 else float(i * i) for i in range(n)],
            "cat": [f"type_{i:02d}" for i in range(n)],  # 40 unique (>32 triggers other_count)
            "group": ["A", "B", "C", "D"] * 10,
        },
        geometry=[Point(118.0 + i * 0.01, 31.0 + (i % 5) * 0.01) for i in range(n)],
        crs="EPSG:4326",
    )
    gdf.to_file(path, driver="GeoJSON")
    return path


def test_vector_attributes_five_classification_methods_and_unique(tmp_path: Path) -> None:
    shp = _write_test_points(tmp_path / "pts.geojson")
    spatial = SpatialService()

    for method in ("jenks", "quantile", "equal_interval", "stddev", "geometric"):
        res = spatial.get_attributes(
            str(shp),
            stats_field="score",
            classify_method=method,
            num_classes=5,
        )
        st = res["stats"]
        assert st is not None
        assert st["field_type"] == "numeric"
        assert st["classify_method"] == method
        assert st["num_classes"] == 5
        assert len(st["breaks"]) == 6
        assert st["breaks"] == sorted(st["breaks"])
        assert st["min"] <= st["max"]
        assert spatial.get_attributes(str(shp), stats_only=True, stats_field="score", classify_method=method, num_classes=5) == {"stats": st}

    # Unique values on small categorical field
    u_small = spatial.get_attributes(str(shp), stats_field="group", classify_method="unique")
    st_s = u_small["stats"]
    assert st_s["field_type"] == "categorical"
    assert st_s["classify_method"] == "unique"
    assert st_s["categories"] == ["A", "B", "C", "D"]
    assert st_s["other_count"] == 0
    assert spatial.get_attributes(str(shp), stats_only=True, stats_field="group", classify_method="unique") == {"stats": st_s}

    # Unique values on >32 unique field caps at 32 and computes other_count
    u_large = spatial.get_attributes(str(shp), stats_field="cat", classify_method="unique")
    st_l = u_large["stats"]
    assert len(st_l["categories"]) == 32
    assert st_l["other_count"] == 8
    assert st_l["total_unique"] == 40


def test_csv_field_statistics_skip_geometry_and_ignore_non_finite_values(tmp_path: Path) -> None:
    csv = tmp_path / "points.csv"
    csv.write_text("lon,lat,value\n0,0,1\n1,1,inf\n2,2,3\n", encoding="utf-8")
    spatial = SpatialService()
    quick = spatial.get_attributes(str(csv), stats_field="value", stats_only=True)
    table = spatial.get_attributes(str(csv), stats_field="value")
    assert quick == {"stats": table["stats"]}
    assert quick["stats"]["count"] == 2
    assert len(table["rows"]) == 3


def test_vector_styles_persist_and_passthrough_workspace_context(tmp_path: Path) -> None:
    shp = _write_test_points(tmp_path / "pts.geojson")
    settings = tmp_path / "settings.json"
    ws = WorkspaceService(tmp_path, settings_path=settings)
    mgr = SessionManager(ws, FigureService())
    sid = mgr.create_session()["session_id"]

    saved = mgr.save_session_layers(
        sid,
        [
            {
                "path": str(shp),
                "kind": "vector",
                "role": "input",
                "styleField": "score",
                "vectorStyleMode": "graduated",
                "vectorClassifyMethod": "geometric",
                "vectorNumClasses": 6,
                "vectorColormap": "vik",
                "vectorRange": [-12.5, 1521.0],
                "breaks": [-12.5, 5, 1521.0, 1521.0],
                "pointShape": "diamond",
                "pointSize": 6.5,
                "pointStrokeColor": "#aabbcc",
                "pointStrokeWidth": 0,
                "vectorCategories": ["A", "B"],
                "useStyleForExport": True,
                "order": 0,
            }
        ],
    )
    assert saved["ok"] is True

    mgr2 = SessionManager(WorkspaceService(tmp_path, settings_path=settings), FigureService())
    det = mgr2.get_session_detail(sid)
    lyr = det["layers"][0]
    assert lyr["vectorStyleMode"] == "graduated"
    assert lyr["vectorClassifyMethod"] == "geometric"
    assert lyr["vectorNumClasses"] == 6
    assert lyr["vectorColormap"] == "vik"
    assert lyr["vectorRange"] == [-12.5, 1521.0]
    assert lyr["breaks"] == [-12.5, 5, 1521.0, 1521.0]
    assert lyr["pointShape"] == "diamond"
    assert lyr["pointSize"] == 6.5
    assert lyr["pointStrokeColor"] == "#aabbcc"
    assert lyr["pointStrokeWidth"] == 0
    assert lyr["useStyleForExport"] is True

    ctx = mgr2._build_workspace_context(
        {
            "layer_styles": [
                {
                    "path": str(shp),
                    "name": "pts.geojson",
                    "style_mode": "graduated",
                    "field": "score",
                    "classify_method": "geometric",
                    "num_classes": 6,
                    "breaks": lyr["breaks"],
                    "marker": "D",
                    "colormap": "vik",
                    "color": "#0f766e",
                }
            ],
            "layer_colormaps": [{"path": "elev.tif", "colormap": "vik", "vcenter": 0}],
        },
        tmp_path / "out",
    )
    assert isinstance(ctx, WorkspaceContext)
    assert ctx.to_dict()["layer_styles"][0]["classify_method"] == "geometric"
    assert ctx.to_dict()["layer_styles"][0]["num_classes"] == 3
    assert ctx.to_dict()["layer_styles"][0]["breaks"] == lyr["breaks"]
    assert ctx.to_dict()["layer_styles"][0]["marker"] == "D"
    assert ctx.to_dict()["layer_colormaps"][0]["vcenter"] == 0

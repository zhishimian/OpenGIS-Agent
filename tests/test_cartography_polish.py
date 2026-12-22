"""Tests for diverging colormap vcenter (TwoSlopeNorm), font_family overrides, and text halo path_effects."""
from __future__ import annotations

from pathlib import Path

import matplotlib.pyplot as plt
from matplotlib.colors import TwoSlopeNorm
import numpy as np
import rasterio
from rasterio.transform import from_bounds

from gis_agent.integrations.plotting import MapPanel
from gis_agent.integrations.plotting.layout_spec import (
    apply_layout_overrides_to_figure,
    default_layout_spec,
    validate_layout_spec,
)
from gis_agent.server.spatial_service import SpatialService


def test_raster_preview_vcenter_changes_output_and_stats(tmp_path: Path) -> None:
    tif = tmp_path / "anomaly.tif"
    data = np.linspace(-10.0, 30.0, 100, dtype=np.float32).reshape((10, 10))
    with rasterio.open(
        tif,
        "w",
        driver="GTiff",
        height=10,
        width=10,
        count=1,
        dtype="float32",
        crs="EPSG:4326",
        transform=from_bounds(110.0, 30.0, 111.0, 31.0, 10, 10),
    ) as dst:
        dst.write(data, 1)

    svc = SpatialService()
    r_auto = svc.get_raster_preview(str(tif), colormap="vik", vcenter=None)
    r_zero = svc.get_raster_preview(str(tif), colormap="vik", vcenter=0.0)
    r_ten = svc.get_raster_preview(str(tif), colormap="vik", vcenter=10.0)
    assert r_auto["stats"]["vcenter"] == 0.0
    assert r_zero["stats"]["vcenter"] == 0.0
    assert r_auto["png_bytes"] == r_zero["png_bytes"]
    assert r_ten["stats"]["vcenter"] == 10.0
    assert r_auto["png_bytes"] != r_ten["png_bytes"]


def test_layout_vcenter_font_family_and_text_halo() -> None:
    fig, ax = plt.subplots(figsize=(6, 4))
    try:
        im = ax.imshow(np.linspace(-20.0, 10.0, 16).reshape((4, 4)), cmap="coolwarm")
        cb = fig.colorbar(im, ax=ax)
        cb.set_label("Temp")
        fig.suptitle("Main Title")
        ax.set_title("Sub Title")

        spec = default_layout_spec(width_mm=152.4, height_mm=101.6)
        spec["elements"]["title"].update({
            "text": "Main Title",
            "font_family": "times",
            "halo": True,
            "halo_color": "#ffffff",
            "halo_width": 3.0,
        })
        spec["elements"]["panel_titles"] = [
            {
                "id": "panel_title:main",
                "panel_id": "main",
                "label": "子图标题 · main",
                "bbox": [0.2, 0.85, 0.6, 0.92],
                "text": "Sub Title",
                "fontsize": 11.0,
                "visible": True,
                "font_family": "mono",
                "halo": True,
                "halo_color": "#ffff00",
                "halo_width": 2.0,
            }
        ]
        spec["elements"]["colorbars"] = [
            {
                "id": "colorbar:main",
                "panel_id": "main",
                "label": "色条 · main",
                "bbox": [0.8, 0.15, 0.85, 0.85],
                "label_text": "Temp",
                "fontsize": 9.0,
                "visible": True,
                "font_family": "arial",
                "vcenter": 0.0,
            }
        ]
        spec["elements"]["text_annotations"] = [
            {
                "id": "h1",
                "text": "Halo Note",
                "bbox": [0.2, 0.3, 0.5, 0.4],
                "visible": True,
                "fontsize": 12.0,
                "font_family": "kai",
                "halo": True,
                "halo_color": "#ffffff",
                "halo_width": 2.4,
            }
        ]

        apply_layout_overrides_to_figure(
            fig,
            validate_layout_spec(spec),
            map_panels=(MapPanel(axes=ax, name="main", crs="EPSG:4326"),),
        )
        # Symmetric normalization around 0 for [-20, 10] -> [-20, 20]
        assert abs(im.norm.vmin - (-20.0)) < 1e-6
        assert abs(im.norm.vmax - 20.0) < 1e-6
        assert len(fig._suptitle.get_path_effects()) == 2
        ann = next(t for t in fig.texts if t.get_gid() == "text_annotation:h1")
        assert len(ann.get_path_effects()) == 2
    finally:
        plt.close(fig)


def test_diverging_auto_zero_explicit_zero_and_reverse_vik(tmp_path: Path) -> None:
    from PIL import Image
    import io

    svc = SpatialService()

    # 1. [-20, 10] without explicit vcenter auto-anchors at 0
    tif_neg = tmp_path / "neg20_pos10.tif"
    arr_neg = np.array([[-20.0, 0.0, 10.0]], dtype=np.float32)
    with rasterio.open(
        tif_neg, "w", driver="GTiff", height=1, width=3, count=1, dtype="float32",
        crs="EPSG:4326", transform=from_bounds(110.0, 30.0, 113.0, 31.0, 3, 1),
    ) as dst:
        dst.write(arr_neg, 1)

    r_auto = svc.get_raster_preview(str(tif_neg), colormap="vik", vcenter=None, p_low=0.0, p_high=100.0)
    assert r_auto["stats"]["vcenter"] == 0.0
    px_auto = np.array(Image.open(io.BytesIO(r_auto["png_bytes"])))
    # Reverse vik_r produces different pixel colors at -20 and 10
    r_rev = svc.get_raster_preview(str(tif_neg), colormap="vik_r", vcenter=0.0, p_low=0.0, p_high=100.0)
    assert r_rev["stats"]["vcenter"] == 0.0
    px_rev = np.array(Image.open(io.BytesIO(r_rev["png_bytes"])))
    assert r_auto["png_bytes"] != r_rev["png_bytes"]
    assert px_auto.shape[0] >= 1 and px_rev.shape[0] >= 1

    # 2. [0, 10] with explicit vcenter=0 keeps vcenter=0
    tif_pos = tmp_path / "pos0_pos10.tif"
    arr_pos = np.array([[0.0, 5.0, 10.0]], dtype=np.float32)
    with rasterio.open(
        tif_pos, "w", driver="GTiff", height=1, width=3, count=1, dtype="float32",
        crs="EPSG:4326", transform=from_bounds(110.0, 30.0, 113.0, 31.0, 3, 1),
    ) as dst:
        dst.write(arr_pos, 1)

    r_pos_zero = svc.get_raster_preview(str(tif_pos), colormap="vik", vcenter=0.0, p_low=0.0, p_high=100.0)
    assert r_pos_zero["stats"]["vcenter"] == 0.0
    r_pos_auto = svc.get_raster_preview(str(tif_pos), colormap="vik", vcenter=None, p_low=0.0, p_high=100.0)
    assert r_pos_auto["stats"]["vcenter"] is None
    assert r_pos_zero["png_bytes"] != r_pos_auto["png_bytes"]

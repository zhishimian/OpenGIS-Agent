"""Tests for pro layout editor features: Page Setup/PDF+TIFF export, legend/colorbar tweaks, shape_annotations, and panel graticule/ticks."""
from __future__ import annotations

from pathlib import Path

import matplotlib.pyplot as plt

from gis_agent.integrations.plotting import MapPanel, export_figure
from gis_agent.integrations.plotting.layout_spec import (
    apply_layout_overrides_to_figure,
    default_layout_spec,
    validate_layout_spec,
)


def test_canvas_resize_pdf_and_tiff_export(tmp_path: Path) -> None:
    fig, ax = plt.subplots(figsize=(6, 4), dpi=150)
    try:
        ax.plot([0, 1], [0, 1], label="Series A")
        spec = default_layout_spec(width_mm=89.0, height_mm=60.0, dpi=150)
        spec["canvas"]["preset"] = "nature_single"
        spec["canvas"]["dpi"] = 150
        validated = validate_layout_spec(spec)
        assert validated["canvas"]["preset"] == "nature_single"
        for preset in ("elsevier_single", "elsevier_1_5", "elsevier_double", "science_single", "science_double", "cn_journal", "a4_landscape", "ppt_16_9"):
            sp = default_layout_spec(width_mm=150.0, height_mm=100.0)
            sp["canvas"]["preset"] = preset
            assert validate_layout_spec(sp)["canvas"]["preset"] == preset

        apply_layout_overrides_to_figure(fig, validated, map_panels=(MapPanel(axes=ax, name="main", crs="EPSG:4326"),))
        w_in, h_in = fig.get_size_inches()
        assert abs(w_in - 89.0 / 25.4) < 0.05
        assert abs(h_in - 60.0 / 25.4) < 0.05

        out = export_figure(
            fig,
            tmp_path / "out_tiff",
            formats=("png", "pdf", "tiff"),
            dpi=150,
            map_panels=(MapPanel(axes=ax, name="main", crs="EPSG:4326"),),
        )
        assert (tmp_path / "out_tiff" / "map.png").is_file()
        assert (tmp_path / "out_tiff" / "map.pdf").is_file()
        assert (tmp_path / "out_tiff" / "map.tiff").is_file()
        assert "tiff" in out["files"]
    finally:
        plt.close(fig)


def test_legend_ncol_labels_shapes_idempotent_and_panel_ticks() -> None:
    fig, ax = plt.subplots(figsize=(8, 6))
    try:
        ax.plot([0, 1], [0, 1], label="OldA")
        ax.plot([0, 1], [1, 0], label="OldB")
        ax.legend(loc="upper right")

        spec = default_layout_spec(width_mm=203.2, height_mm=152.4)
        spec["elements"]["map_panels"] = [
            {
                "id": "main",
                "name": "main",
                "bbox": [0.1, 0.1, 0.9, 0.9],
                "crs": "EPSG:4326",
                "extent": None,
                "visible": True,
                "show_graticule": True,
                "tick_sides": "all",
                "tick_fontsize": 9.5,
                "frame_linewidth": 1.6,
            }
        ]
        spec["elements"]["legends"] = [
            {
                "id": "legend:main",
                "panel_id": "main",
                "label": "图例 · main",
                "bbox": [0.6, 0.6, 0.9, 0.9],
                "title": "Legend",
                "title_text": "New Title",
                "fontsize": 10.0,
                "visible": True,
                "ncol": 2,
                "frameon": False,
                "label_overrides": {"OldA": "RenamedA"},
            }
        ]
        spec["elements"]["shape_annotations"] = [
            {
                "id": "box1",
                "shape": "rect",
                "bbox": [0.2, 0.2, 0.4, 0.4],
                "visible": True,
                "stroke_color": "#d64541",
                "line_width": 2.0,
                "line_style": "dashed",
                "fill_color": "none",
            },
            {
                "id": "arr1",
                "shape": "arrow",
                "bbox": [0.4, 0.4, 0.6, 0.6],
                "visible": True,
                "stroke_color": "#0f766e",
                "line_width": 1.4,
                "line_style": "solid",
                "fill_color": "none",
                "arrow_direction": "tl",
                "arrow_head_style": "double",
                "arrow_head_size": 10,
            },
        ]

        checked = validate_layout_spec(spec)
        assert len(checked["elements"]["shape_annotations"]) == 2
        assert checked["elements"]["shape_annotations"][1]["arrow_head_style"] == "double"
        assert checked["elements"]["shape_annotations"][1]["arrow_head_size"] == 10.0

        apply_layout_overrides_to_figure(fig, checked, map_panels=(MapPanel(axes=ax, name="main", crs="EPSG:4326"),))
        # Panel spine width
        assert abs(ax.spines["bottom"].get_linewidth() - 1.6) < 0.01

        # Legend rebuilt with ncol=2, frameon=False, title_text & label override
        leg = ax.get_legend()
        assert leg is not None
        assert int(getattr(leg, "_ncols", 1)) == 2
        assert leg.get_frame_on() is False
        assert leg.get_title().get_text() == "New Title"
        assert [t.get_text() for t in leg.get_texts()] == ["RenamedA", "OldB"]

        # Shape annotations present & idempotent
        shapes_1 = [p for p in fig.patches if (p.get_gid() or "").startswith("shape_annotation:")]
        assert len(shapes_1) == 2

        fig._opengis_layout_meta["overrides_applied"] = False
        apply_layout_overrides_to_figure(fig, checked, map_panels=(MapPanel(axes=ax, name="main", crs="EPSG:4326"),))
        shapes_2 = [p for p in fig.patches if (p.get_gid() or "").startswith("shape_annotation:")]
        assert len(shapes_2) == 2
    finally:
        plt.close(fig)


def test_panel_colormap_override_updates_imshow_and_colorbar() -> None:
    import numpy as np

    fig, ax = plt.subplots(figsize=(6, 4))
    try:
        im = ax.imshow(np.arange(16, dtype=float).reshape((4, 4)), cmap="viridis")
        cb = fig.colorbar(im, ax=ax)

        spec = default_layout_spec(width_mm=152.4, height_mm=101.6)
        spec["elements"]["map_panels"] = [
            {
                "id": "main",
                "name": "main",
                "bbox": [0.1, 0.1, 0.8, 0.9],
                "crs": "EPSG:4326",
                "extent": None,
                "visible": True,
                "colormap": "vik",
            }
        ]
        apply_layout_overrides_to_figure(fig, validate_layout_spec(spec), map_panels=(MapPanel(axes=ax, name="main", crs="EPSG:4326"),))
        assert im.get_cmap().name == "vik"
        assert cb.cmap.name == "vik"

        # Switch to qualitative ListedColormap
        spec["elements"]["map_panels"][0]["colormap"] = "pub_lulc"
        fig._opengis_layout_meta["overrides_applied"] = False
        apply_layout_overrides_to_figure(fig, validate_layout_spec(spec), map_panels=(MapPanel(axes=ax, name="main", crs="EPSG:4326"),))
        assert im.get_cmap().name == "pub_lulc"
        assert cb.cmap.name == "pub_lulc"
    finally:
        plt.close(fig)


def test_dual_mappable_colorbar_independent_colormap_override() -> None:
    import numpy as np

    fig, ax = plt.subplots(figsize=(7, 5))
    try:
        im1 = ax.imshow(np.arange(16, dtype=float).reshape((4, 4)), cmap="viridis")
        im2 = ax.imshow(np.arange(16, dtype=float).reshape((4, 4)) * 2.0, cmap="plasma", alpha=0.5)
        cb1 = fig.colorbar(im1, ax=ax, pad=0.02)
        cb2 = fig.colorbar(im2, ax=ax, pad=0.08)

        spec = default_layout_spec(width_mm=177.8, height_mm=127.0)
        spec["elements"]["map_panels"] = [
            {
                "id": "main",
                "name": "main",
                "bbox": [0.1, 0.1, 0.72, 0.9],
                "crs": "EPSG:4326",
                "extent": None,
                "visible": True,
                # Panel-level override should be SKIPPED when >1 numeric mappables exist
                "colormap": "cividis",
            }
        ]
        spec["elements"]["colorbars"] = [
            {
                "id": "colorbar:main",
                "panel_id": "main",
                "label": "色条 1",
                "bbox": [0.74, 0.15, 0.78, 0.85],
                "label_text": "Layer 1",
                "fontsize": 9.0,
                "visible": True,
                "colormap": "vik",
            },
            {
                "id": "colorbar:main_2",
                "panel_id": "main",
                "label": "色条 2",
                "bbox": [0.84, 0.15, 0.88, 0.85],
                "label_text": "Layer 2",
                "fontsize": 9.0,
                "visible": True,
                "colormap": "pub_lulc",
            },
        ]
        apply_layout_overrides_to_figure(fig, validate_layout_spec(spec), map_panels=(MapPanel(axes=ax, name="main", crs="EPSG:4326"),))
        assert im1.get_cmap().name == "vik"
        assert cb1.cmap.name == "vik"
        assert im2.get_cmap().name == "pub_lulc"
        assert cb2.cmap.name == "pub_lulc"
    finally:
        plt.close(fig)


"""Single-sheet renderer shared by initial local export and layout replay."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import geopandas as gpd
import matplotlib.pyplot as plt
from matplotlib import colors
from matplotlib.lines import Line2D
from matplotlib.patches import Patch
import numpy as np
import pandas as pd
from pyproj import CRS

from gis_agent.integrations.plotting import (
    MapPanel, configure_plotting, create_thematic_layout, export_figure,
    finalize_map_panel, get_scientific_cmap, load_active_layout_spec,
)
from gis_agent.integrations.plotting.palettes import DIVERGING_PALETTES
from gis_agent.server.spatial_service import _detect_csv_lon_lat, _read_csv_df, _split_uri


def _vector(layer: dict, crs: CRS) -> gpd.GeoDataFrame:
    path, sublayer = _split_uri(layer["path"])
    field = layer.get("field")
    if path.suffix.lower() == ".csv":
        lon, lat = _detect_csv_lon_lat(list(_read_csv_df(path, nrows=0).columns))
        if not lon or not lat:
            raise ValueError(f"{path.name} 缺少经纬度字段。")
        data = _read_csv_df(path, columns=list(dict.fromkeys([lon, lat] + ([field] if field else []))))
        x, y = (pd.to_numeric(data[k], errors="coerce") for k in (lon, lat))
        valid = x.between(-180, 180) & y.between(-90, 90)
        frame = gpd.GeoDataFrame(data[valid], geometry=gpd.points_from_xy(x[valid], y[valid]), crs=4326)
    else:
        import pyogrio
        frame = pyogrio.read_dataframe(path, layer=sublayer, columns=[field] if field else [], fid_as_index=True)
    if frame.crs is None:
        raise ValueError(f"{path.name} 缺少坐标系，请先定义源 CRS。")
    if layer.get("fids"):
        frame = frame.loc[frame.index.isin(layer["fids"])]
        if len(frame) != len(set(layer["fids"])):
            raise ValueError(f"{path.name} 的选中要素已变化，请重新选择。")
    frame = frame.loc[frame.geometry.notna() & ~frame.geometry.is_empty].to_crs(crs)
    if frame.empty or not np.isfinite(frame.bounds.to_numpy()).all():
        raise ValueError(f"{path.name} 没有可绘制的几何或超出目标投影范围。")
    return frame


def _draw_vector(ax, layer: dict, crs: CRS, order: int, handles: list):
    frame = _vector(layer, crs)
    field, mode = layer.get("field"), layer["mode"]
    palette = layer["palette"]
    symbol = layer["color"]
    is_point = frame.geom_type.str.contains("Point").all()
    is_line = frame.geom_type.str.contains("Line").all()
    marker = layer["marker"]
    alpha = layer["opacity"]
    def key(label, color):
        if is_point or is_line:
            handles.append(Line2D([], [], label=label, color=color, alpha=alpha, marker=marker if is_point else None,
                                  linestyle="none" if is_point else "-", markersize=5))
        else:
            handles.append(Patch(label=label, facecolor=color, alpha=alpha))

    extra = {}
    scalar = None
    if mode == "single":
        key(layer["name"], symbol)
    elif mode == "unique":
        def category(value):
            if pd.api.types.is_numeric_dtype(frame[field]) and not pd.isna(value):
                number = float(value)
                return str(int(number)) if number.is_integer() else str(number)
            return str(value)
        lookup = {category(v): palette[i % len(palette)] for i, v in enumerate(layer["categories"])}
        values = frame[field].map(category)
        mapped = values.map(lookup)
        symbol = mapped.fillna("#94a3b8").to_numpy()
        for label, color in lookup.items():
            key(label, color)
        if mapped.isna().any():
            key("…", "#94a3b8")
    else:
        values = pd.to_numeric(frame[field], errors="coerce").to_numpy(dtype=float)
        finite = np.isfinite(values)
        if not finite.any():
            raise ValueError(f"字段 {field} 没有有效数值。")
        if mode == "graduated":
            edges = layer["breaks"]
            bins = np.searchsorted(edges[1:-1], values, side="right")
            symbol = np.where(finite, np.asarray(palette)[bins], "#94a3b8")
            for i, (lo, hi) in enumerate(zip(edges, edges[1:])):
                end = "]" if i == len(edges) - 2 else ")"
                lower, upper = (str(float(v)).removesuffix(".0") for v in (lo, hi))
                key(f"[{lower}, {upper}{end}", palette[i])
            if not finite.all():
                key("NoData", "#94a3b8")
        else:
            cmap = colors.LinearSegmentedColormap.from_list(layer["colormap"] or "sheet", palette)
            # A feature selection must retain the color scale of the original layer.
            bounds = layer.get("value_range") or (values[finite].min(), values[finite].max())
            norm = colors.Normalize(*bounds)
            # Bind the colorbar directly to the artists so later recoloring updates both.
            extra.update(column=values, cmap=cmap, norm=norm)
            symbol = None
    if is_point:
        extra.update(marker=marker, markersize=(layer["size"] * 1.5)**2,
                     edgecolor=layer["stroke"], linewidth=layer["stroke_width"] * .75)
    elif not is_line:
        extra.update(edgecolor="#ffffff", linewidth=.35)
    before = len(ax.collections)
    frame.plot(ax=ax, color=symbol, alpha=alpha, zorder=order, aspect=None, **extra)
    if mode == "continuous":
        scalar = next(collection for collection in ax.collections[before:] if collection.get_array() is not None)
    return (scalar, field) if scalar else None


def _draw_raster(ax, layer: dict, crs: CRS, order: int, pixels: int):
    import rasterio
    from rasterio.vrt import WarpedVRT
    from rasterio.enums import Resampling

    band = layer["band"]
    with rasterio.open(layer["path"]) as src:
        if not src.crs or band > src.count:
            raise ValueError(f"{layer['name']} 缺少投影或所选波段。")
        with WarpedVRT(src, crs=crs, resampling=Resampling.bilinear, dtype="float32", nodata=np.nan) as vrt:
            scale = min(1, pixels / max(vrt.width, vrt.height))
            shape = (max(1, round(vrt.height * scale)), max(1, round(vrt.width * scale)))
            values = vrt.read(band, out_shape=shape, masked=True, resampling=Resampling.bilinear)
            values = np.ma.masked_invalid(values * src.scales[band-1] + src.offsets[band-1])
            w, s, e, n = vrt.bounds
    if not values.count():
        raise ValueError(f"{layer['name']} 没有有效像元。")
    cmap = get_scientific_cmap(name=layer["colormap"], nodata_color=None).with_extremes(bad=(0, 0, 0, 0))
    center = layer.get("vcenter")
    low, high = np.percentile(values.compressed(), (2, 98))
    if low >= high:
        low, high = float(values.min()), float(values.max())
    if center is None and layer["colormap"].removesuffix("_r") in DIVERGING_PALETTES and low < 0 < high:
        center = 0
    if center is not None:
        radius = max(abs(low - center), abs(high - center), 1e-12)
        low, high = center - radius, center + radius
    norm = colors.Normalize(low, high)
    image = ax.imshow(values, extent=(w, e, s, n), cmap=cmap, norm=norm, alpha=layer["opacity"], zorder=order)
    return image, layer["name"]


def render_sheet(directory: Path) -> dict[str, Any]:
    recipe = json.loads((directory / "map_recipe.json").read_text(encoding="utf-8"))
    configure_plotting()
    crs = CRS.from_user_input(recipe["crs"])
    active = load_active_layout_spec()
    canvas = (active or {}).get("canvas") or recipe
    width = canvas["width_mm"] / 25.4
    height = (canvas.get("height_mm") or max(75, canvas["width_mm"] * .76)) / 25.4
    layout = create_thematic_layout(fig_width=width, fig_height=height, legend_pos="none", dpi=150)
    fig, ax = layout.fig, layout.axes[0]
    handles, scalar = [], None
    try:
        layers = recipe["layers"]
        panels = (active or {}).get("elements", {}).get("map_panels", [])
        overrides = panels[0] if panels else {}
        for order, layer in enumerate(reversed(layers), 1):
            if layer["kind"] == "vector":
                if overrides.get("colormap") and layer["mode"] in ("graduated", "unique"):
                    count = len(layer["breaks"]) - 1 if layer["mode"] == "graduated" else len(layer["categories"])
                    palette = get_scientific_cmap(name=overrides["colormap"], n=count)
                    layer = {**layer, "palette": [colors.to_hex(palette(i)) for i in range(count)]}
                item = _draw_vector(ax, layer, crs, order, handles)
            else:
                item = _draw_raster(ax, layer, crs, order, min(5000, int(max(width, height) * canvas.get("dpi", 300))))
            if item:
                scalar = item
        ax.autoscale_view()
        ax.set_xticks([])
        ax.set_yticks([])
        font = 10 if width >= 5.5 else 8 if width >= 3.8 else 6
        if recipe["title"] and not active:
            fig.suptitle(recipe["title"], y=.966, fontsize=font + 4)
        columns = max(1, min(len(handles), int(width / 1.35)))
        rows = (len(handles) + columns - 1) // columns
        legend_h = (rows * 1.65 + 1.4) * font / (72 * height) if handles else 0
        bottom = .12 + legend_h + (.13 if scalar else 0)
        top = .865 if recipe["title"] else .94
        if bottom > top - .3:
            raise ValueError("图例项过多，请增大画布或改用 Agent 排版。")
        if not active:
            ax.set_position([.13, bottom, .81, top - bottom])
        if handles:
            fig.legend(handles=handles, ncol=columns, loc="lower center", bbox_to_anchor=(.5, .015),
                       fontsize=font, frameon=False, columnspacing=1.1, handlelength=1.2)
        if scalar:
            cax = fig.add_axes([.2, legend_h + .085, .6, .023])
            colorbar = fig.colorbar(scalar[0], cax=cax, orientation="horizontal")
            colorbar.set_label(scalar[1], fontsize=font)
            colorbar.ax.tick_params(labelsize=font)
        ax.set_aspect("equal", adjustable="datalim")
        ax.apply_aspect()
        finalize_map_panel(ax, crs=crs, crs_units="degree" if crs.is_geographic else "metre",
                           graticule=overrides.get("show_graticule", recipe["graticule"]),
                           north_style=recipe["north"], scale_style=recipe["scale"])
        inputs = tuple(_split_uri(layer["path"])[0] for layer in layers)
        return export_figure(fig, directory, formats=("png", "svg"), inputs=inputs,
                             map_panels=(MapPanel("panel_1", ax, crs.to_string()),))
    finally:
        plt.close(fig)

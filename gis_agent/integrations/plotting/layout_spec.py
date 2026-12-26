"""标准化地图布局工程协议 `layout_spec.json`（version: 1）读写、校验与画布应用工具。

所有元素边界框统一采用画布归一化坐标 `[x0, y0, x1, y1]`（`origin: "bottom-left"`，范围 `0.0~1.0`）。
支持多联图按实例拆分的数组字段：
- `scale_bars`
- `north_arrows`
- `legends`
- `colorbars`
- `panel_titles`
- `map_panels`
同时保留 `title`、`legend`、`scale_bar`、`north_arrow` 单例字段以保持向后兼容。
"""
from __future__ import annotations

import copy
from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
import re
import sys
from tempfile import NamedTemporaryFile
from typing import Any

from matplotlib.axes import Axes
from matplotlib.figure import Figure
from matplotlib.legend import Legend
from matplotlib.lines import Line2D
from matplotlib.patches import Ellipse, FancyArrowPatch, Polygon as MplPolygon, Rectangle
from matplotlib.text import Text
from matplotlib.transforms import Bbox

LAYOUT_SPEC_VERSION = 1
LAYOUT_SPEC_ORIGIN = "bottom-left"
LAYOUT_SPEC_FILENAME = "layout_spec.json"
RENDER_SOURCE_FILENAME = "render_source.py"
LAYOUT_SPEC_ENV_VAR = "OPENGIS_LAYOUT_SPEC"
SAVED_LAYOUTS_DIRNAME = ".opengis_layouts"
SAVED_LAYOUT_SUFFIX = ".ogis-layout.json"

_VALID_HA = {"left", "center", "right"}
_VALID_SCALE_STYLES = {"cartographic", "ticked", "double_box", "none"}
_VALID_NORTH_STYLES = {"compass_star", "sleek_needle", "chevron", "line_arrow", "none"}
KNOWN_CANVAS_PRESETS = {
    "auto",
    "custom",
    "nature_single",
    "nature_double",
    "elsevier_single",
    "elsevier_1_5",
    "elsevier_double",
    "science_single",
    "science_double",
    "cn_journal",
    "a4_landscape",
    "a4_portrait",
    "ppt_16_9",
}
_COLORBAR_AXES_GIDS = {"colorbar", "<colorbar>"}
_LEGEND_AXES_GIDS = {"legend", "composite_sidebar_legend", "bivariate_legend", "size_legend"}


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _clamp01(value: float) -> float:
    return max(0.0, min(1.0, float(value)))


def _apply_text_font_and_halo(text_obj: Any, spec_dict: dict[str, Any]) -> None:
    """Apply optional font_family fallback list and halo stroke path_effects to a Matplotlib Text artist."""
    fam_key = spec_dict.get("font_family")
    if isinstance(fam_key, str) and fam_key.strip():
        fam_list = _FONT_FAMILY_FALLBACKS.get(fam_key.strip().lower(), _FONT_FAMILY_FALLBACKS["auto"])
        try:
            text_obj.set_fontfamily(fam_list)
        except Exception:
            pass
    if "halo" in spec_dict:
        if bool(spec_dict.get("halo")):
            from matplotlib import patheffects as _pe

            hc = str(spec_dict.get("halo_color") or "#ffffff").strip() or "#ffffff"
            hw_raw = spec_dict.get("halo_width", 2.4)
            hw = max(0.5, min(6.0, float(hw_raw))) if isinstance(hw_raw, (int, float)) and not isinstance(hw_raw, bool) else 2.4
            text_obj.set_path_effects([_pe.withStroke(linewidth=hw, foreground=hc), _pe.Normal()])
        else:
            text_obj.set_path_effects([])


def _apply_vcenter_norm(mappable: Any, vcenter: Any) -> bool:
    """Apply symmetric Normalize(eff_vc - R, eff_vc + R) to a mappable around vcenter (or auto 0 if spanning 0)."""
    from matplotlib.colors import Normalize

    vmin, vmax = mappable.get_clim()
    if vmin is None or vmax is None:
        return False
    vmin_f, vmax_f = float(vmin), float(vmax)
    if not (math.isfinite(vmin_f) and math.isfinite(vmax_f)):
        return False

    if isinstance(vcenter, (int, float)) and not isinstance(vcenter, bool) and math.isfinite(float(vcenter)):
        eff_vc = float(vcenter)
    elif vmin_f < 0.0 < vmax_f:
        eff_vc = 0.0
    else:
        return False

    radius = max(abs(vmin_f - eff_vc), abs(vmax_f - eff_vc), 1e-12)
    mappable.set_norm(Normalize(vmin=eff_vc - radius, vmax=eff_vc + radius))
    return True


def _resolve_layout_cmap(name: str) -> Any | None:
    """Resolve a colormap name across qualitative, sequential, diverging, and matplotlib colormaps."""
    raw = (name or "").strip()
    if not raw:
        return None
    reverse = False
    base = raw
    if raw.endswith("_r") and len(raw) > 2:
        reverse = True
        base = raw[:-2]

    import matplotlib
    from matplotlib.colors import LinearSegmentedColormap, ListedColormap
    from gis_agent.integrations.plotting import palettes as _pal

    cmap = None
    custom = _pal.parse_custom_colormap(raw)
    if custom is not None:
        colors, reversed_id = custom
        if reversed_id:
            colors = list(reversed(colors))
        cmap = LinearSegmentedColormap.from_list(raw, colors)
    elif base in _pal.QUALITATIVE_PALETTES:
        colors = list(_pal.QUALITATIVE_PALETTES[base])
        if reverse:
            colors = list(reversed(colors))
        cmap = ListedColormap(colors, name=raw)
    elif base in _pal.SEQUENTIAL_PALETTES:
        colors = list(_pal.SEQUENTIAL_PALETTES[base])
        if reverse:
            colors = list(reversed(colors))
        cmap = LinearSegmentedColormap.from_list(raw, colors)
    elif base in _pal.DIVERGING_PALETTES:
        colors = list(_pal.DIVERGING_PALETTES[base])
        if reverse:
            colors = list(reversed(colors))
        cmap = LinearSegmentedColormap.from_list(raw, colors)
    else:
        for cand in (raw, base):
            try:
                c = matplotlib.colormaps.get_cmap(cand)
                if cand == base and reverse and hasattr(c, "reversed"):
                    c = c.reversed()
                cmap = c
                break
            except Exception:
                continue
    return cmap


def _round4(value: float) -> float:
    return round(float(value), 4)


def _slug(value: str, fallback: str = "item") -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_.-]+", "_", str(value)).strip("_")
    return cleaned or fallback


def _unique_id(seen: dict[str, int], base: str) -> str:
    count = seen.get(base, 0) + 1
    seen[base] = count
    return base if count == 1 else f"{base}_{count}"


def _norm_bbox_from_window(win_bbox: Bbox | None, fig_bbox: Bbox) -> list[float] | None:
    if win_bbox is None:
        return None
    fw = float(fig_bbox.width)
    fh = float(fig_bbox.height)
    if fw <= 0 or fh <= 0 or not math.isfinite(fw) or not math.isfinite(fh):
        return None
    vals = (
        (float(win_bbox.x0) - float(fig_bbox.x0)) / fw,
        (float(win_bbox.y0) - float(fig_bbox.y0)) / fh,
        (float(win_bbox.x1) - float(fig_bbox.x0)) / fw,
        (float(win_bbox.y1) - float(fig_bbox.y0)) / fh,
    )
    if any(not math.isfinite(v) for v in vals):
        return None
    x0, y0, x1, y1 = (_clamp01(v) for v in vals)
    if x1 < x0:
        x0, x1 = x1, x0
    if y1 < y0:
        y0, y1 = y1, y0
    return [_round4(x0), _round4(y0), _round4(x1), _round4(y1)]


def _axes_norm_bbox(ax: Axes) -> list[float]:
    pos = ax.get_position()
    x0, y0, x1, y1 = (_clamp01(pos.x0), _clamp01(pos.y0), _clamp01(pos.x1), _clamp01(pos.y1))
    if x1 < x0:
        x0, x1 = x1, x0
    if y1 < y0:
        y0, y1 = y1, y0
    return [_round4(x0), _round4(y0), _round4(x1), _round4(y1)]


def _bbox_center(bbox: list[float] | tuple[float, ...] | None) -> tuple[float, float] | None:
    if not bbox or len(bbox) != 4:
        return None
    return 0.5 * (float(bbox[0]) + float(bbox[2])), 0.5 * (float(bbox[1]) + float(bbox[3]))


def _bbox_diff_gt(a: list[float] | None, b: list[float] | None, tol: float = 0.003) -> bool:
    if a is None or b is None:
        return False
    return any(abs(float(x) - float(y)) > tol for x, y in zip(a, b))


def validate_bbox(bbox: Any, *, field_name: str = "bbox", allow_none: bool = True) -> list[float] | None:
    """校验画布归一化边界框 `[x0, y0, x1, y1]`（bottom-left，0.0~1.0）。"""
    if bbox is None:
        if allow_none:
            return None
        raise ValueError(f"{field_name} 不能为空。")
    if not isinstance(bbox, (list, tuple)) or len(bbox) != 4:
        raise ValueError(f"{field_name} 必须是长度为 4 的数组 [x0, y0, x1, y1]。")
    out: list[float] = []
    for item in bbox:
        if isinstance(item, bool) or not isinstance(item, (int, float)):
            raise ValueError(f"{field_name} 元素必须是有限数值。")
        val = float(item)
        if not math.isfinite(val):
            raise ValueError(f"{field_name} 包含非有限数值。")
        if val < 0.0 or val > 1.0:
            raise ValueError(f"{field_name} 坐标必须位于 [0.0, 1.0] 归一化范围内，当前值为 {val}。")
        out.append(_round4(val))
    if out[0] > out[2] or out[1] > out[3]:
        raise ValueError(f"{field_name} 需满足 x0 <= x1 且 y0 <= y1，当前为 {out}。")
    return out


def default_elements() -> dict[str, Any]:
    """返回标准元素字典的默认值骨架（含多实例数组字段与向后兼容单例字段）。"""
    return {
        "title": {
            "bbox": None,
            "text": "",
            "fontsize": 14.0,
            "ha": "center",
            "visible": True,
        },
        "legend": {
            "bbox": None,
            "title": "",
            "fontsize": 10.0,
            "visible": True,
        },
        "scale_bar": {
            "bbox": None,
            "style": "cartographic",
            "visible": True,
        },
        "north_arrow": {
            "bbox": None,
            "style": "compass_star",
            "visible": True,
        },
        "scale_bars": [],
        "north_arrows": [],
        "legends": [],
        "colorbars": [],
        "panel_titles": [],
        "text_annotations": [],
        "shape_annotations": [],
        "map_panels": [],
    }


def default_layout_spec(
    *,
    width_mm: float = 223.52,
    height_mm: float = 156.46,
    dpi: int = 300,
    facecolor: str = "#ffffff",
    script_path: str | None = None,
    inputs: list[str] | tuple[str, ...] = (),
    output_dir: str | None = None,
    elements: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """创建带默认值的 `layout_spec.json`（version: 1）字典。"""
    elems = copy.deepcopy(elements) if elements is not None else default_elements()
    spec: dict[str, Any] = {
        "version": LAYOUT_SPEC_VERSION,
        "origin": LAYOUT_SPEC_ORIGIN,
        "canvas": {
            "width_mm": round(float(width_mm), 2),
            "height_mm": round(float(height_mm), 2),
            "dpi": int(dpi),
            "facecolor": str(facecolor or "#ffffff"),
        },
        "source": {
            "script_path": str(script_path) if script_path else None,
            "inputs": [str(p) for p in inputs if p],
            "output_dir": str(output_dir) if output_dir else None,
            "saved_at": _utc_now_iso(),
        },
        "elements": elems,
        "initial_elements": copy.deepcopy(elems),
    }
    return validate_layout_spec(spec)


def _validate_positive_float(val: Any, field_name: str) -> float:
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        raise ValueError(f"{field_name} 必须是正数。")
    fval = float(val)
    if not math.isfinite(fval) or fval <= 0:
        raise ValueError(f"{field_name} 必须有限且大于 0。")
    return fval


def _validate_instance_array(
    raw_list: Any,
    *,
    field_name: str,
    prefix: str,
    kind: str,
) -> list[dict[str, Any]]:
    if raw_list is None:
        return []
    if not isinstance(raw_list, list):
        raise ValueError(f"{field_name} 必须是数组。")
    out: list[dict[str, Any]] = []
    for idx, item in enumerate(raw_list):
        if not isinstance(item, dict):
            raise ValueError(f"{field_name}[{idx}] 必须是对象。")
        panel_id = str(item.get("panel_id") or "figure")
        inst_id = str(item.get("id") or f"{prefix}:{panel_id}_{idx + 1}")
        label = str(item.get("label") or f"{prefix} · {panel_id}")
        bbox = validate_bbox(item.get("bbox"), field_name=f"{field_name}[{idx}].bbox", allow_none=True)
        visible = bool(item.get("visible", True))
        base: dict[str, Any] = {
            **{
                k: v
                for k, v in item.items()
                if k not in {"id", "panel_id", "label", "bbox", "visible", "style", "title", "fontsize", "label_text", "text"}
            },
            "id": inst_id,
            "panel_id": panel_id,
            "label": label,
            "bbox": bbox,
            "visible": visible,
        }
        if kind == "scale_bar":
            st = str(item.get("style", "cartographic")).strip().lower()
            if st not in _VALID_SCALE_STYLES:
                raise ValueError(f"{field_name}[{idx}].style 仅支持 {sorted(_VALID_SCALE_STYLES)}。")
            base["style"] = st
        elif kind == "north_arrow":
            st = str(item.get("style", "compass_star")).strip().lower()
            if st not in _VALID_NORTH_STYLES:
                raise ValueError(f"{field_name}[{idx}].style 仅支持 {sorted(_VALID_NORTH_STYLES)}。")
            base["style"] = st
        elif kind == "legend":
            base["title"] = str(item.get("title", ""))
            base["fontsize"] = round(_validate_positive_float(item.get("fontsize", 10.0), f"{field_name}[{idx}].fontsize"), 2)
        elif kind == "colorbar":
            base["label_text"] = str(item.get("label_text", ""))
            base["fontsize"] = round(_validate_positive_float(item.get("fontsize", 10.0), f"{field_name}[{idx}].fontsize"), 2)
        elif kind == "panel_title":
            base["text"] = str(item.get("text", ""))
            base["fontsize"] = round(_validate_positive_float(item.get("fontsize", 12.0), f"{field_name}[{idx}].fontsize"), 2)
        out.append(base)
    return out


_TEXT_ANNOTATION_GID_PREFIX = "text_annotation:"
_VALID_FONT_FAMILIES = {"auto", "times", "arial", "song", "hei", "kai", "mono"}
_VALID_BG_MODES = {"none", "white_soft"}
_FONT_FAMILY_FALLBACKS: dict[str, list[str]] = {
    "auto": ["DejaVu Sans", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", "Arial"],
    "times": ["Times New Roman", "Liberation Serif", "Songti SC", "SimSun", "DejaVu Serif"],
    "arial": ["Arial", "Helvetica", "Liberation Sans", "PingFang SC", "Microsoft YaHei", "DejaVu Sans"],
    "song": ["Songti SC", "STSong", "SimSun", "Noto Serif CJK SC", "Times New Roman"],
    "hei": ["PingFang SC", "Heiti SC", "Microsoft YaHei", "SimHei", "Noto Sans CJK SC"],
    "kai": ["Kaiti SC", "STKaiti", "KaiTi", "LXGW WenKai", "Noto Serif CJK SC"],
    "mono": ["Menlo", "Consolas", "Monaco", "Liberation Mono", "DejaVu Sans Mono"],
}


def _validate_text_annotations(raw_list: Any, *, field_name: str = "elements.text_annotations") -> list[dict[str, Any]]:
    if raw_list is None:
        return []
    if not isinstance(raw_list, list):
        raise ValueError(f"{field_name} 必须是数组。")
    out: list[dict[str, Any]] = []
    seen: dict[str, int] = {}
    for idx, item in enumerate(raw_list):
        if not isinstance(item, dict):
            raise ValueError(f"{field_name}[{idx}] 必须是对象。")
        raw_id = str(item.get("id") or f"text_{idx + 1}")
        tid = _unique_id(seen, _slug(raw_id, f"text_{idx + 1}"))
        font_family = str(item.get("font_family") or "auto").strip().lower()
        if font_family not in _VALID_FONT_FAMILIES:
            font_family = "auto"
        align = str(item.get("align") or "center").strip().lower()
        if align not in _VALID_HA:
            align = "center"
        bg_mode = str(item.get("bg_mode") or "none").strip().lower()
        if bg_mode not in _VALID_BG_MODES:
            bg_mode = "none"
        fs_raw = item.get("fontsize", 12.0)
        fontsize = float(fs_raw) if isinstance(fs_raw, (int, float)) and not isinstance(fs_raw, bool) and math.isfinite(float(fs_raw)) and float(fs_raw) > 0 else 12.0
        bbox = validate_bbox(item.get("bbox"), field_name=f"{field_name}[{idx}].bbox", allow_none=False)
        out.append({
            "id": tid,
            "text": str(item.get("text") or ""),
            "bbox": bbox,
            "visible": bool(item.get("visible", True)),
            "fontsize": round(fontsize, 2),
            "font_family": font_family,
            "color": str(item.get("color") or "#1f2328").strip() or "#1f2328",
            "bold": bool(item.get("bold", False)),
            "italic": bool(item.get("italic", False)),
            "align": align,
            "bg_mode": bg_mode,
            "halo": bool(item.get("halo", False)),
            "halo_color": str(item.get("halo_color") or "#ffffff").strip() or "#ffffff",
            "halo_width": round(
                max(0.5, min(6.0, float(item.get("halo_width", 2.4))))
                if isinstance(item.get("halo_width"), (int, float)) and not isinstance(item.get("halo_width"), bool)
                else 2.4,
                2,
            ),
        })
    return out


_SHAPE_ANNOTATION_GID_PREFIX = "shape_annotation:"
_VALID_SHAPES = {"rect", "arrow"}
_VALID_LINE_STYLES = {"solid", "dashed"}
_VALID_ARROW_DIRS = {"tr", "tl", "br", "bl"}
_VALID_ARROW_HEAD_STYLES = {"triangle", "open", "double"}
_VALID_TICK_SIDES = {"bl", "all", "none"}


def _validate_shape_annotations(raw_list: Any, *, field_name: str = "elements.shape_annotations") -> list[dict[str, Any]]:
    if raw_list is None:
        return []
    if not isinstance(raw_list, list):
        raise ValueError(f"{field_name} 必须是数组。")
    out: list[dict[str, Any]] = []
    seen: dict[str, int] = {}
    for idx, item in enumerate(raw_list):
        if not isinstance(item, dict):
            raise ValueError(f"{field_name}[{idx}] 必须是对象。")
        raw_id = str(item.get("id") or f"shape_{idx + 1}")
        sid = _unique_id(seen, _slug(raw_id, f"shape_{idx + 1}"))
        shape = str(item.get("shape") or "rect").strip().lower()
        if shape not in _VALID_SHAPES:
            shape = "rect"
        line_style = str(item.get("line_style") or "solid").strip().lower()
        if line_style not in _VALID_LINE_STYLES:
            line_style = "solid"
        default_lw = 1.4 if shape == "arrow" else 1.8
        lw_raw = item.get("line_width", default_lw)
        line_width = (
            float(lw_raw)
            if isinstance(lw_raw, (int, float)) and not isinstance(lw_raw, bool) and math.isfinite(float(lw_raw)) and float(lw_raw) > 0
            else default_lw
        )
        arrow_dir = str(item.get("arrow_direction") or "tr").strip().lower()
        if arrow_dir not in _VALID_ARROW_DIRS:
            arrow_dir = "tr"
        head_style = str(item.get("arrow_head_style") or "triangle").strip().lower()
        if head_style not in _VALID_ARROW_HEAD_STYLES:
            head_style = "triangle"
        hs_raw = item.get("arrow_head_size", 8.0)
        head_size = (
            max(4.0, min(24.0, float(hs_raw)))
            if isinstance(hs_raw, (int, float)) and not isinstance(hs_raw, bool) and math.isfinite(float(hs_raw))
            else 8.0
        )
        bbox = validate_bbox(item.get("bbox"), field_name=f"{field_name}[{idx}].bbox", allow_none=False)
        entry: dict[str, Any] = {
            "id": sid,
            "shape": shape,
            "bbox": bbox,
            "visible": bool(item.get("visible", True)),
            "stroke_color": str(item.get("stroke_color") or "#d64541").strip() or "#d64541",
            "line_width": round(line_width, 2),
            "line_style": line_style,
            "fill_color": str(item.get("fill_color") or "none").strip() or "none",
        }
        if shape == "arrow":
            entry["arrow_direction"] = arrow_dir
            entry["arrow_head_style"] = head_style
            entry["arrow_head_size"] = round(head_size, 1)
        out.append(entry)
    return out


def _validate_elements(raw: Any, *, field_name: str = "elements") -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise ValueError(f"{field_name} 必须是对象。")
    defaults = default_elements()
    result: dict[str, Any] = {}

    # title
    t_raw = raw.get("title")
    if t_raw is None:
        result["title"] = copy.deepcopy(defaults["title"])
    elif isinstance(t_raw, dict):
        ha = str(t_raw.get("ha", "center")).strip().lower()
        if ha not in _VALID_HA:
            raise ValueError(f"{field_name}.title.ha 仅支持 {sorted(_VALID_HA)}。")
        result["title"] = {
            **{k: v for k, v in t_raw.items() if k not in {"bbox", "text", "fontsize", "ha", "visible"}},
            "bbox": validate_bbox(t_raw.get("bbox"), field_name=f"{field_name}.title.bbox"),
            "text": str(t_raw.get("text", "")),
            "fontsize": round(_validate_positive_float(t_raw.get("fontsize", 14.0), f"{field_name}.title.fontsize"), 2),
            "ha": ha,
            "visible": bool(t_raw.get("visible", True)),
        }
    else:
        raise ValueError(f"{field_name}.title 必须是对象。")

    # legacy singleton legend
    l_raw = raw.get("legend")
    if l_raw is None:
        result["legend"] = copy.deepcopy(defaults["legend"])
    elif isinstance(l_raw, dict):
        result["legend"] = {
            **{k: v for k, v in l_raw.items() if k not in {"bbox", "title", "fontsize", "visible"}},
            "bbox": validate_bbox(l_raw.get("bbox"), field_name=f"{field_name}.legend.bbox"),
            "title": str(l_raw.get("title", "")),
            "fontsize": round(_validate_positive_float(l_raw.get("fontsize", 10.0), f"{field_name}.legend.fontsize"), 2),
            "visible": bool(l_raw.get("visible", True)),
        }
    else:
        raise ValueError(f"{field_name}.legend 必须是对象。")

    # legacy singleton scale_bar
    sb_raw = raw.get("scale_bar")
    if sb_raw is None:
        result["scale_bar"] = copy.deepcopy(defaults["scale_bar"])
    elif isinstance(sb_raw, dict):
        sb_style = str(sb_raw.get("style", "cartographic")).strip().lower()
        if sb_style not in _VALID_SCALE_STYLES:
            raise ValueError(f"{field_name}.scale_bar.style 仅支持 {sorted(_VALID_SCALE_STYLES)}。")
        result["scale_bar"] = {
            **{k: v for k, v in sb_raw.items() if k not in {"bbox", "style", "visible"}},
            "bbox": validate_bbox(sb_raw.get("bbox"), field_name=f"{field_name}.scale_bar.bbox"),
            "style": sb_style,
            "visible": bool(sb_raw.get("visible", True)),
        }
    else:
        raise ValueError(f"{field_name}.scale_bar 必须是对象。")

    # legacy singleton north_arrow
    na_raw = raw.get("north_arrow")
    if na_raw is None:
        result["north_arrow"] = copy.deepcopy(defaults["north_arrow"])
    elif isinstance(na_raw, dict):
        na_style = str(na_raw.get("style", "compass_star")).strip().lower()
        if na_style not in _VALID_NORTH_STYLES:
            raise ValueError(f"{field_name}.north_arrow.style 仅支持 {sorted(_VALID_NORTH_STYLES)}。")
        result["north_arrow"] = {
            **{k: v for k, v in na_raw.items() if k not in {"bbox", "style", "visible"}},
            "bbox": validate_bbox(na_raw.get("bbox"), field_name=f"{field_name}.north_arrow.bbox"),
            "style": na_style,
            "visible": bool(na_raw.get("visible", True)),
        }
    else:
        raise ValueError(f"{field_name}.north_arrow 必须是对象。")

    # multi-instance arrays
    result["scale_bars"] = _validate_instance_array(
        raw.get("scale_bars"), field_name=f"{field_name}.scale_bars", prefix="scale_bar", kind="scale_bar"
    )
    result["north_arrows"] = _validate_instance_array(
        raw.get("north_arrows"), field_name=f"{field_name}.north_arrows", prefix="north_arrow", kind="north_arrow"
    )
    result["legends"] = _validate_instance_array(
        raw.get("legends"), field_name=f"{field_name}.legends", prefix="legend", kind="legend"
    )
    result["colorbars"] = _validate_instance_array(
        raw.get("colorbars"), field_name=f"{field_name}.colorbars", prefix="colorbar", kind="colorbar"
    )
    result["panel_titles"] = _validate_instance_array(
        raw.get("panel_titles"), field_name=f"{field_name}.panel_titles", prefix="panel_title", kind="panel_title"
    )
    result["text_annotations"] = _validate_text_annotations(
        raw.get("text_annotations"), field_name=f"{field_name}.text_annotations"
    )
    result["shape_annotations"] = _validate_shape_annotations(
        raw.get("shape_annotations"), field_name=f"{field_name}.shape_annotations"
    )

    # map_panels
    panels_raw = raw.get("map_panels")
    if panels_raw is None:
        result["map_panels"] = []
    elif isinstance(panels_raw, list):
        panels: list[dict[str, Any]] = []
        for idx, item in enumerate(panels_raw):
            if not isinstance(item, dict):
                raise ValueError(f"{field_name}.map_panels[{idx}] 必须是对象。")
            panel_name = str(item.get("name") or item.get("id") or f"panel_{idx + 1}")
            panel_id = str(item.get("id") or panel_name)
            ext_raw = item.get("extent")
            extent: list[float] | None = None
            if ext_raw is not None:
                if not isinstance(ext_raw, (list, tuple)) or len(ext_raw) != 4:
                    raise ValueError(f"{field_name}.map_panels[{idx}].extent 必须是 4 元数组。")
                extent = []
                for v in ext_raw:
                    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(float(v)):
                        raise ValueError(f"{field_name}.map_panels[{idx}].extent 包含无效数值。")
                    extent.append(float(v))
            panels.append({
                **{k: v for k, v in item.items() if k not in {"id", "name", "bbox", "crs", "extent", "visible"}},
                "id": panel_id,
                "name": panel_name,
                "bbox": validate_bbox(item.get("bbox"), field_name=f"{field_name}.map_panels[{idx}].bbox", allow_none=False),
                "crs": str(item.get("crs") or ""),
                "extent": extent,
                "visible": bool(item.get("visible", True)),
            })
        result["map_panels"] = panels
    else:
        raise ValueError(f"{field_name}.map_panels 必须是数组。")

    # Retain any additional custom element keys without failing validation
    for k, v in raw.items():
        if k not in result:
            result[k] = copy.deepcopy(v)
    return result


def validate_layout_spec(data: Any) -> dict[str, Any]:
    """校验并规范化 `layout_spec.json`（version: 1）对象，失败时抛出 `ValueError`。"""
    if not isinstance(data, dict):
        raise ValueError("layout_spec 必须是 JSON 对象。")
    version = data.get("version")
    if isinstance(version, bool) or version != LAYOUT_SPEC_VERSION:
        raise ValueError(f"不支持的 layout_spec version: {version!r}，当前仅支持 {LAYOUT_SPEC_VERSION}。")
    origin = str(data.get("origin", LAYOUT_SPEC_ORIGIN))
    if origin != LAYOUT_SPEC_ORIGIN:
        raise ValueError(f"layout_spec.origin 必须为 {LAYOUT_SPEC_ORIGIN!r}，当前为 {origin!r}。")

    canvas_raw = data.get("canvas")
    if not isinstance(canvas_raw, dict):
        raise ValueError("layout_spec.canvas 必须是对象。")
    dpi_raw = canvas_raw.get("dpi", 300)
    if isinstance(dpi_raw, bool) or not isinstance(dpi_raw, (int, float)) or not math.isfinite(float(dpi_raw)) or float(dpi_raw) <= 0:
        raise ValueError("layout_spec.canvas.dpi 必须是正数。")
    canvas = {
        "width_mm": round(_validate_positive_float(canvas_raw.get("width_mm", 223.52), "canvas.width_mm"), 2),
        "height_mm": round(_validate_positive_float(canvas_raw.get("height_mm", 156.46), "canvas.height_mm"), 2),
        "dpi": int(round(float(dpi_raw))),
        "facecolor": str(canvas_raw.get("facecolor") or "#ffffff"),
        **({"preset": str(canvas_raw["preset"])} if canvas_raw.get("preset") else {}),
    }

    source_raw = data.get("source")
    if source_raw is None:
        source_raw = {}
    if not isinstance(source_raw, dict):
        raise ValueError("layout_spec.source 必须是对象。")
    inputs_raw = source_raw.get("inputs")
    if inputs_raw is None:
        inputs_list: list[str] = []
    elif isinstance(inputs_raw, list) and all(isinstance(item, (str, Path)) for item in inputs_raw):
        inputs_list = [str(item) for item in inputs_raw]
    else:
        raise ValueError("layout_spec.source.inputs 必须是字符串数组。")
    source = {
        "script_path": str(source_raw["script_path"]) if source_raw.get("script_path") else None,
        "inputs": inputs_list,
        "output_dir": str(source_raw["output_dir"]) if source_raw.get("output_dir") else None,
        "saved_at": str(source_raw["saved_at"]) if source_raw.get("saved_at") else None,
    }

    elements = _validate_elements(data.get("elements"), field_name="elements")
    if "initial_elements" in data and data["initial_elements"] is not None:
        initial_elements = _validate_elements(data["initial_elements"], field_name="initial_elements")
    else:
        initial_elements = copy.deepcopy(elements)

    return {
        "version": LAYOUT_SPEC_VERSION,
        "origin": LAYOUT_SPEC_ORIGIN,
        "canvas": canvas,
        "source": source,
        "elements": elements,
        "initial_elements": initial_elements,
    }


def load_layout_spec(path: str | Path) -> dict[str, Any]:
    """从文件读取并校验 `layout_spec.json`。"""
    target = Path(path).expanduser().resolve()
    if not target.is_file():
        raise FileNotFoundError(f"未找到布局文件：{target}")
    data = json.loads(target.read_text(encoding="utf-8"))
    return validate_layout_spec(data)


def save_layout_spec(spec: dict[str, Any], path: str | Path) -> Path:
    """校验并原子写入 `layout_spec.json` 文件。"""
    validated = validate_layout_spec(spec)
    target = Path(path).expanduser().resolve()
    target.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(mode="w", encoding="utf-8", dir=target.parent, delete=False, suffix=".tmp") as stream:
        json.dump(validated, stream, ensure_ascii=False, indent=2)
    Path(stream.name).replace(target)
    return target


def load_active_layout_spec() -> dict[str, Any] | None:
    """读取环境变量 `OPENGIS_LAYOUT_SPEC` 指向的有效布局配置；未设置或无效时返回 `None`。"""
    raw = os.environ.get(LAYOUT_SPEC_ENV_VAR, "").strip()
    if not raw:
        return None
    target = Path(raw).expanduser()
    if not target.is_file():
        return None
    try:
        return load_layout_spec(target)
    except Exception as exc:
        print(f"[layout_spec] 忽略无效的 {LAYOUT_SPEC_ENV_VAR} ({target}): {exc}", file=sys.stderr)
        return None


def _get_figure_meta(figure: Figure) -> dict[str, Any]:
    meta = getattr(figure, "_opengis_layout_meta", None)
    if not isinstance(meta, dict):
        meta = {}
        setattr(figure, "_opengis_layout_meta", meta)
    return meta


def _facecolor_hex(figure: Figure) -> str:
    try:
        from matplotlib import colors as mcolors

        return mcolors.to_hex(figure.get_facecolor(), keep_alpha=False)
    except Exception:
        return "#ffffff"


def _assign_panel_ids(map_panels: tuple[Any, ...]) -> list[tuple[str, Any]]:
    seen: dict[str, int] = {}
    out: list[tuple[str, Any]] = []
    for panel in map_panels:
        pid = _unique_id(seen, _slug(str(panel.name), "panel"))
        out.append((pid, panel))
    return out


def _nearest_panel_id(bbox: list[float] | None, panel_infos: list[tuple[str, list[float]]]) -> str:
    if not panel_infos:
        return "figure"
    c = _bbox_center(bbox)
    if c is None:
        return panel_infos[0][0]
    cx, cy = c
    best_id = panel_infos[0][0]
    best_dist = float("inf")
    for pid, pbox in panel_infos:
        pc = _bbox_center(pbox)
        if pc is None:
            continue
        dist = math.hypot(cx - pc[0], cy - pc[1])
        if dist < best_dist:
            best_dist = dist
            best_id = pid
    return best_id


def _find_title_artist(figure: Figure, map_panels: tuple[Any, ...] = ()) -> Text | None:
    sup = getattr(figure, "_suptitle", None)
    if sup is not None:
        return sup
    inv_fig = figure.transFigure.inverted()
    candidates: list[tuple[float, Text]] = []
    for txt in figure.texts:
        gid = txt.get_gid() or ""
        if gid == "figure_title":
            return txt
        if gid.startswith("panel_title_override:"):
            continue
        content = txt.get_text().strip()
        if not content:
            continue
        try:
            _, fy = inv_fig.transform(txt.get_transform().transform(txt.get_position()))
        except Exception:
            continue
        if fy >= 0.78:
            candidates.append((float(fy), txt))
    if candidates:
        candidates.sort(key=lambda item: item[0], reverse=True)
        return candidates[0][1]
    return None


def _collect_gid_groups_by_axes(
    figure: Figure,
    gid: str,
    panel_id_by_ax: dict[int, str],
) -> list[tuple[str, Axes, list[Any]]]:
    """按所属 Axes 独立收集具有指定 `gid` 的图元分组，严禁跨面板求并集。"""
    groups: list[tuple[str, Axes, list[Any]]] = []
    for idx, ax in enumerate(figure.axes):
        matched = [ch for ch in ax.get_children() if getattr(ch, "get_gid", lambda: None)() == gid]
        if matched:
            pid = panel_id_by_ax.get(id(ax)) or _slug(str(ax.get_gid() or f"axes_{idx}"))
            groups.append((pid, ax, matched))
    return groups


def _collect_legend_instances(
    figure: Figure,
    panel_id_by_ax: dict[int, str],
    panel_infos: list[tuple[str, list[float]]],
    renderer: Any,
) -> list[tuple[str, str, Legend | None, Axes | None]]:
    """收集画布上每个独立的 Legend（或专用空图例 Axes），返回 `(id, panel_id, legend, owner_ax)`。"""
    seen_ids: dict[str, int] = {}
    seen_leg_obj: set[int] = set()
    instances: list[tuple[str, str, Legend | None, Axes | None]] = []

    for lg in getattr(figure, "legends", ()):
        if lg is None or id(lg) in seen_leg_obj:
            continue
        seen_leg_obj.add(id(lg))
        bbox = None
        if renderer is not None:
            try:
                bbox = _norm_bbox_from_window(lg.get_window_extent(renderer), figure.bbox)
            except Exception:
                bbox = None
        pid = _nearest_panel_id(bbox, panel_infos)
        inst_id = _unique_id(seen_ids, f"legend:{pid}")
        instances.append((inst_id, pid, lg, None))

    for ax in figure.axes:
        found = [lg for lg in ax.findobj(Legend) if getattr(lg, "axes", None) is ax]
        if found:
            for lg in found:
                if id(lg) in seen_leg_obj:
                    continue
                seen_leg_obj.add(id(lg))
                if id(ax) in panel_id_by_ax:
                    pid = panel_id_by_ax[id(ax)]
                else:
                    bbox = None
                    if renderer is not None:
                        try:
                            bbox = _norm_bbox_from_window(lg.get_window_extent(renderer), figure.bbox)
                        except Exception:
                            bbox = None
                    pid = _nearest_panel_id(bbox or _axes_norm_bbox(ax), panel_infos)
                inst_id = _unique_id(seen_ids, f"legend:{pid}")
                instances.append((inst_id, pid, lg, ax))
        elif ax.get_gid() in _LEGEND_AXES_GIDS:
            pid = panel_id_by_ax.get(id(ax)) or _nearest_panel_id(_axes_norm_bbox(ax), panel_infos)
            inst_id = _unique_id(seen_ids, f"legend:{pid}")
            instances.append((inst_id, pid, None, ax))

    return instances


def _collect_colorbar_axes(
    figure: Figure,
    panel_id_by_ax: dict[int, str],
    panel_infos: list[tuple[str, list[float]]],
) -> list[tuple[str, str, Axes]]:
    """收集每个 colorbar Axes，返回 `(id, panel_id, cax)`。"""
    seen_ids: dict[str, int] = {}
    items: list[tuple[str, str, Axes]] = []
    for ax in figure.axes:
        gid = ax.get_gid() or ""
        lbl = ax.get_label() or ""
        cb_obj = getattr(ax, "_colorbar", None)
        if gid in _COLORBAR_AXES_GIDS or lbl == "<colorbar>" or cb_obj is not None:
            pid = panel_id_by_ax.get(id(ax))
            if not pid and cb_obj is not None:
                mappable_ax = getattr(getattr(cb_obj, "mappable", None), "axes", None)
                if mappable_ax is not None:
                    pid = panel_id_by_ax.get(id(mappable_ax))
            if not pid:
                pid = _nearest_panel_id(_axes_norm_bbox(ax), panel_infos)
            inst_id = _unique_id(seen_ids, f"colorbar:{pid}")
            items.append((inst_id, pid, ax))
    return items


def _find_colorbar_label_artist(cax: Axes) -> Text | None:
    # Native fig.colorbar label
    for axis_lbl in (cax.xaxis.label, cax.yaxis.label):
        if axis_lbl is not None and axis_lbl.get_text().strip():
            return axis_lbl
    # add_continuous_colorbar places bold label text with gid="colorbar"
    bold_texts = [
        t for t in cax.texts
        if t.get_text().strip() and str(t.get_fontweight()).lower() in {"bold", "heavy", "700", "800", "900"}
    ]
    if bold_texts:
        return bold_texts[-1]
    return None


def _get_panel_title_override(figure: Figure, panel_id: str) -> Text | None:
    target_gid = f"panel_title_override:{panel_id}"
    for txt in figure.texts:
        if txt.get_gid() == target_gid:
            return txt
    return None


def _get_panel_title_artist(figure: Figure, panel_id: str, ax: Axes) -> tuple[Text | None, bool]:
    override = _get_panel_title_override(figure, panel_id)
    if override is not None:
        return override, True
    for candidate in (ax.title, getattr(ax, "_left_title", None), getattr(ax, "_right_title", None)):
        if candidate is not None and candidate.get_text().strip():
            return candidate, False
    return None, False


def _union_artist_win_bbox(artists: list[Any], renderer: Any, *, include_hidden: bool = False) -> Bbox | None:
    bbs: list[Bbox] = []
    for artist in artists:
        if not include_hidden and not artist.get_visible():
            continue
        try:
            bb = artist.get_window_extent(renderer)
        except Exception:
            continue
        if bb is not None and bb.width >= 0 and bb.height >= 0 and math.isfinite(bb.x0) and math.isfinite(bb.y0):
            bbs.append(bb)
    return Bbox.union(bbs) if bbs else None


def _transform_axes_artists(
    ax: Axes,
    artists: list[Any],
    *,
    src_center: tuple[float, float],
    dst_center: tuple[float, float],
    scale_x: float = 1.0,
    scale_y: float = 1.0,
) -> None:
    """将使用 `ax.transAxes` 的一组图元按 Axes 归一化中心做平移与可选缩放。"""
    sx0, sy0 = src_center
    dx0, dy0 = dst_center
    if abs(dx0 - sx0) < 1e-6 and abs(dy0 - sy0) < 1e-6 and abs(scale_x - 1.0) < 1e-3 and abs(scale_y - 1.0) < 1e-3:
        return

    def _map_pt(x: float, y: float) -> tuple[float, float]:
        return dx0 + (x - sx0) * scale_x, dy0 + (y - sy0) * scale_y

    for artist in artists:
        try:
            if isinstance(artist, Text):
                px, py = artist.get_position()
                artist.set_position(_map_pt(float(px), float(py)))
            elif isinstance(artist, Line2D):
                xdata = artist.get_xdata()
                ydata = artist.get_ydata()
                mapped = [_map_pt(float(x), float(y)) for x, y in zip(xdata, ydata)]
                artist.set_xdata([p[0] for p in mapped])
                artist.set_ydata([p[1] for p in mapped])
            elif isinstance(artist, Rectangle):
                rx, ry = artist.get_xy()
                mx, my = _map_pt(float(rx), float(ry))
                artist.set_xy((mx, my))
                artist.set_width(float(artist.get_width()) * scale_x)
                artist.set_height(float(artist.get_height()) * scale_y)
            elif isinstance(artist, Ellipse):
                cx, cy = artist.get_center()
                artist.set_center(_map_pt(float(cx), float(cy)))
                artist.set_width(float(artist.get_width()) * scale_x)
                artist.set_height(float(artist.get_height()) * scale_y)
            elif isinstance(artist, MplPolygon):
                xy = artist.get_xy()
                artist.set_xy([list(_map_pt(float(pt[0]), float(pt[1]))) for pt in xy])
        except Exception:
            continue


def _reposition_axes_gid_group(
    figure: Figure,
    ax: Axes,
    artists: list[Any],
    target_bbox: list[float] | None,
    *,
    visible: bool,
) -> None:
    if not artists:
        return
    for artist in artists:
        artist.set_visible(visible)
    if not visible or target_bbox is None:
        return
    try:
        figure.canvas.draw()
        renderer = figure.canvas.get_renderer()
        fig_bbox = figure.bbox
    except Exception:
        return

    cur_win = _union_artist_win_bbox(artists, renderer)
    cur_norm = _norm_bbox_from_window(cur_win, fig_bbox)
    if cur_norm is None or not _bbox_diff_gt(cur_norm, target_bbox):
        return

    pos = ax.get_position()
    pw = max(float(pos.width), 1e-6)
    ph = max(float(pos.height), 1e-6)

    cur_cx = 0.5 * (cur_norm[0] + cur_norm[2])
    cur_cy = 0.5 * (cur_norm[1] + cur_norm[3])
    tgt_cx = 0.5 * (target_bbox[0] + target_bbox[2])
    tgt_cy = 0.5 * (target_bbox[1] + target_bbox[3])

    cur_w = max(cur_norm[2] - cur_norm[0], 1e-4)
    cur_h = max(cur_norm[3] - cur_norm[1], 1e-4)
    tgt_w = max(target_bbox[2] - target_bbox[0], 1e-4)
    tgt_h = max(target_bbox[3] - target_bbox[1], 1e-4)
    scale_x = tgt_w / cur_w if abs(tgt_w / cur_w - 1.0) > 0.15 else 1.0
    scale_y = tgt_h / cur_h if abs(tgt_h / cur_h - 1.0) > 0.15 else 1.0
    scale_x = max(0.35, min(3.0, scale_x))
    scale_y = max(0.35, min(3.0, scale_y))

    src_ax_center = ((cur_cx - float(pos.x0)) / pw, (cur_cy - float(pos.y0)) / ph)
    dst_ax_center = ((tgt_cx - float(pos.x0)) / pw, (tgt_cy - float(pos.y0)) / ph)
    _transform_axes_artists(
        ax,
        artists,
        src_center=src_ax_center,
        dst_center=dst_ax_center,
        scale_x=scale_x,
        scale_y=scale_y,
    )


def _match_instance_spec(
    specs: list[dict[str, Any]],
    *,
    inst_id: str,
    panel_id: str,
    idx: int,
    total_actual: int,
) -> dict[str, Any] | None:
    if not specs:
        return None
    for s in specs:
        if s.get("id") == inst_id:
            return s
    panel_matches = [s for s in specs if s.get("panel_id") == panel_id]
    if len(panel_matches) == 1:
        return panel_matches[0]
    if idx < len(specs) and len(specs) == total_actual:
        return specs[idx]
    return None


def _apply_reposition_panel_title(
    figure: Figure,
    ax: Axes,
    panel_id: str,
    title_artist: Text,
    is_override: bool,
    t_spec: dict[str, Any],
    t_init: dict[str, Any],
) -> None:
    t_vis = bool(t_spec.get("visible", True))
    t_text = str(t_spec.get("text", ""))
    t_fs = float(t_spec.get("fontsize", title_artist.get_fontsize() or 12.0))
    t_bbox = t_spec.get("bbox")
    init_bbox = t_init.get("bbox")

    # Detect if user explicitly moved bbox (compare against init bbox if available, else current window extent)
    moved = _bbox_diff_gt(init_bbox, t_bbox) if (init_bbox and t_bbox) else False
    if not moved and t_bbox and not is_override:
        try:
            figure.canvas.draw()
            cur_norm = _norm_bbox_from_window(title_artist.get_window_extent(figure.canvas.get_renderer()), figure.bbox)
            moved = _bbox_diff_gt(cur_norm, t_bbox, tol=0.015)
        except Exception:
            moved = False

    if moved and t_bbox:
        cx = 0.5 * (float(t_bbox[0]) + float(t_bbox[2]))
        cy = 0.5 * (float(t_bbox[1]) + float(t_bbox[3]))
        if is_override:
            title_artist.set_text(t_text)
            title_artist.set_fontsize(t_fs)
            title_artist.set_position((cx, cy))
            title_artist.set_visible(t_vis)
            _apply_text_font_and_halo(title_artist, t_spec)
        else:
            title_artist.set_visible(False)
            new_txt = figure.text(
                cx,
                cy,
                t_text,
                fontsize=t_fs,
                fontweight=title_artist.get_fontweight(),
                color=title_artist.get_color(),
                fontfamily=title_artist.get_fontfamily(),
                ha="center",
                va="center",
                visible=t_vis,
                gid=f"panel_title_override:{panel_id}",
            )
            new_txt.set_transform(figure.transFigure)
            _apply_text_font_and_halo(new_txt, t_spec)
    else:
        title_artist.set_visible(t_vis)
        if t_text != "" or t_init.get("text"):
            title_artist.set_text(t_text)
        title_artist.set_fontsize(t_fs)
        if is_override and t_bbox:
            cx = 0.5 * (float(t_bbox[0]) + float(t_bbox[2]))
            cy = 0.5 * (float(t_bbox[1]) + float(t_bbox[3]))
            title_artist.set_position((cx, cy))
        _apply_text_font_and_halo(title_artist, t_spec)


def apply_layout_overrides_to_figure(
    figure: Figure,
    spec: dict[str, Any] | None = None,
    *,
    map_panels: tuple[Any, ...] = (),
) -> dict[str, Any] | None:
    """将 `layout_spec` 中的元素覆盖项（支持多联图按实例覆盖）应用到 `Figure`。"""
    active = spec if spec is not None else load_active_layout_spec()
    if active is None:
        return None
    meta = _get_figure_meta(figure)
    if meta.get("overrides_applied"):
        return active

    elems = active.get("elements") or {}
    init_elems = active.get("initial_elements") or elems

    # 0. Apply canvas physical size (width_mm / height_mm) if provided and changed
    canvas_spec = active.get("canvas") or {}
    cw_mm = canvas_spec.get("width_mm")
    ch_mm = canvas_spec.get("height_mm")
    if isinstance(cw_mm, (int, float)) and isinstance(ch_mm, (int, float)) and cw_mm > 0 and ch_mm > 0:
        target_w_in = float(cw_mm) / 25.4
        target_h_in = float(ch_mm) / 25.4
        cur_w_in, cur_h_in = map(float, figure.get_size_inches())
        if abs(target_w_in - cur_w_in) > 0.02 or abs(target_h_in - cur_h_in) > 0.02:
            figure.set_size_inches(target_w_in, target_h_in, forward=False)

    assigned_panels = _assign_panel_ids(map_panels)
    panel_id_by_ax = {id(panel.axes): pid for pid, panel in assigned_panels}

    # 1. map_panels overrides
    panel_overrides = elems.get("map_panels") or []
    by_id = {str(p.get("id") or p.get("name")): p for p in panel_overrides if isinstance(p, dict)}
    by_name = {str(p.get("name") or p.get("id")): p for p in panel_overrides if isinstance(p, dict)}
    for pid, panel in assigned_panels:
        p_spec = by_id.get(pid) or by_name.get(panel.name)
        if p_spec is None and len(assigned_panels) == 1 and len(panel_overrides) == 1:
            p_spec = panel_overrides[0]
        if p_spec is None:
            continue
        ax = panel.axes
        if "visible" in p_spec:
            ax.set_visible(bool(p_spec["visible"]))
        pb = p_spec.get("bbox")
        if pb and len(pb) == 4:
            cur_norm = _axes_norm_bbox(ax)
            if _bbox_diff_gt(cur_norm, pb):
                w = max(float(pb[2]) - float(pb[0]), 0.01)
                h = max(float(pb[3]) - float(pb[1]), 0.01)
                ax.set_axes_locator(None)
                ax.set_position([float(pb[0]), float(pb[1]), w, h])
        if "show_graticule" in p_spec and p_spec["show_graticule"] is not None:
            if p_spec["show_graticule"]:
                ax.grid(True, linestyle="--", linewidth=0.5, alpha=0.45)
            else:
                ax.grid(False)
        tick_sides = str(p_spec.get("tick_sides") or "").strip().lower()
        if tick_sides in _VALID_TICK_SIDES:
            if tick_sides == "none":
                ax.tick_params(top=False, right=False, bottom=False, left=False, labeltop=False, labelright=False, labelbottom=False, labelleft=False)
            elif tick_sides == "all":
                ax.tick_params(top=True, right=True, bottom=True, left=True, labeltop=True, labelright=True, labelbottom=True, labelleft=True)
            else:
                ax.tick_params(top=False, right=False, bottom=True, left=True, labeltop=False, labelright=False, labelbottom=True, labelleft=True)
        tfs = p_spec.get("tick_fontsize")
        if isinstance(tfs, (int, float)) and not isinstance(tfs, bool) and float(tfs) > 0:
            ax.tick_params(labelsize=float(tfs))
        flw = p_spec.get("frame_linewidth")
        if isinstance(flw, (int, float)) and not isinstance(flw, bool) and float(flw) >= 0:
            for spine in ax.spines.values():
                spine.set_linewidth(float(flw))
        panel_cmap_name = p_spec.get("colormap")
        if isinstance(panel_cmap_name, str) and panel_cmap_name.strip():
            numeric_mappables: list[Any] = list(ax.images)
            for coll in ax.collections:
                try:
                    if coll.get_array() is not None:
                        numeric_mappables.append(coll)
                except Exception:
                    pass
            # Only apply panel-level colormap when there is exactly 1 numeric mappable;
            # multi-layer overlays should be recolored independently via each colorbar.
            if len(numeric_mappables) == 1:
                new_cmap = _resolve_layout_cmap(panel_cmap_name.strip())
                if new_cmap is not None:
                    mp = numeric_mappables[0]
                    try:
                        mp.set_cmap(new_cmap)
                        cb_obj = getattr(mp, "colorbar", None)
                        if cb_obj is not None:
                            cb_obj.update_normal(mp)
                    except Exception:
                        pass

    panel_infos = [(pid, _axes_norm_bbox(panel.axes)) for pid, panel in assigned_panels]

    # 2. main title override
    t_spec = elems.get("title") or {}
    t_init = init_elems.get("title") or {}
    if t_spec:
        t_visible = bool(t_spec.get("visible", True))
        t_text = str(t_spec.get("text", ""))
        t_fontsize = float(t_spec.get("fontsize", 14.0))
        t_ha = str(t_spec.get("ha", "center")).strip().lower()
        t_bbox = t_spec.get("bbox")
        title_artist = _find_title_artist(figure, map_panels)

        if title_artist is None and t_text.strip() and t_visible:
            cx = 0.5 * (t_bbox[0] + t_bbox[2]) if t_bbox else 0.5
            cy = 0.5 * (t_bbox[1] + t_bbox[3]) if t_bbox else 0.96
            tx = t_bbox[0] if (t_bbox and t_ha == "left") else (t_bbox[2] if (t_bbox and t_ha == "right") else cx)
            title_artist = figure.suptitle(
                t_text,
                x=tx,
                y=cy,
                fontsize=t_fontsize,
                ha=t_ha,
                va="center",
            )
            title_artist.set_gid("figure_title")
        elif title_artist is not None:
            title_artist.set_visible(t_visible)
            if t_text != "" and (t_text != t_init.get("text") or t_text != title_artist.get_text()):
                title_artist.set_text(t_text)
            elif t_text == "" and t_init.get("text"):
                title_artist.set_text("")
            if "fontsize" in t_spec:
                title_artist.set_fontsize(t_fontsize)
            if t_ha in _VALID_HA:
                title_artist.set_ha(t_ha)
            if t_bbox and len(t_bbox) == 4:
                tx = t_bbox[0] if t_ha == "left" else (t_bbox[2] if t_ha == "right" else 0.5 * (t_bbox[0] + t_bbox[2]))
                ty = 0.5 * (t_bbox[1] + t_bbox[3])
                title_artist.set_transform(figure.transFigure)
                title_artist.set_position((tx, ty))
                title_artist.set_va("center")
            _apply_text_font_and_halo(title_artist, t_spec)

    # 3. panel_titles overrides
    pt_specs = elems.get("panel_titles") or []
    pt_inits = {str(x.get("id")): x for x in (init_elems.get("panel_titles") or []) if isinstance(x, dict)}
    if pt_specs:
        for idx, (pid, panel) in enumerate(assigned_panels):
            title_artist, is_override = _get_panel_title_artist(figure, pid, panel.axes)
            if title_artist is None:
                continue
            pt_spec = _match_instance_spec(
                pt_specs, inst_id=f"panel_title:{pid}", panel_id=pid, idx=idx, total_actual=len(assigned_panels)
            )
            if pt_spec is None:
                continue
            _apply_reposition_panel_title(
                figure,
                panel.axes,
                pid,
                title_artist,
                is_override,
                pt_spec,
                pt_inits.get(str(pt_spec.get("id")), {}),
            )

    # 4. colorbars overrides
    cb_specs = elems.get("colorbars") or []
    if cb_specs:
        cb_axes = _collect_colorbar_axes(figure, panel_id_by_ax, panel_infos)
        for idx, (inst_id, pid, cax) in enumerate(cb_axes):
            c_spec = _match_instance_spec(cb_specs, inst_id=inst_id, panel_id=pid, idx=idx, total_actual=len(cb_axes))
            if c_spec is None:
                continue
            c_vis = bool(c_spec.get("visible", True))
            cax.set_visible(c_vis)
            cb = c_spec.get("bbox")
            if cb and len(cb) == 4:
                cur_norm = _axes_norm_bbox(cax)
                if _bbox_diff_gt(cur_norm, cb):
                    w = max(float(cb[2]) - float(cb[0]), 0.008)
                    h = max(float(cb[3]) - float(cb[1]), 0.008)
                    cax.set_axes_locator(None)
                    cax.set_position([float(cb[0]), float(cb[1]), w, h])
            lbl_artist = _find_colorbar_label_artist(cax)
            if lbl_artist is not None:
                if "label_text" in c_spec and c_spec["label_text"] is not None:
                    new_lbl = str(c_spec["label_text"])
                    if new_lbl != lbl_artist.get_text():
                        lbl_artist.set_text(new_lbl)
                if "fontsize" in c_spec:
                    lbl_artist.set_fontsize(float(c_spec["fontsize"]))
                _apply_text_font_and_halo(lbl_artist, c_spec)
            elif "fontsize" in c_spec:
                for txt in cax.texts:
                    txt.set_fontsize(float(c_spec["fontsize"]))
            if isinstance(c_spec.get("font_family"), str) and c_spec["font_family"].strip():
                fam_list = _FONT_FAMILY_FALLBACKS.get(c_spec["font_family"].strip().lower(), _FONT_FAMILY_FALLBACKS["auto"])
                for t in list(cax.get_xticklabels()) + list(cax.get_yticklabels()):
                    try:
                        t.set_fontfamily(fam_list)
                    except Exception:
                        pass
            cb_tfs = c_spec.get("tick_fontsize")
            if isinstance(cb_tfs, (int, float)) and not isinstance(cb_tfs, bool) and float(cb_tfs) > 0:
                cax.tick_params(labelsize=float(cb_tfs))
            cb_cmap_name = c_spec.get("colormap")
            cb_vc = c_spec.get("vcenter")
            if (isinstance(cb_cmap_name, str) and cb_cmap_name.strip()) or isinstance(cb_vc, (int, float)):
                cb_obj = getattr(cax, "_colorbar", None)
                if cb_obj is None:
                    for _, p_obj in assigned_panels:
                        for mp in list(p_obj.axes.images) + list(p_obj.axes.collections):
                            candidate_cb = getattr(mp, "colorbar", None)
                            if candidate_cb is not None and getattr(candidate_cb, "ax", None) is cax:
                                cb_obj = candidate_cb
                                break
                        if cb_obj is not None:
                            break
                if cb_obj is not None and getattr(cb_obj, "mappable", None) is not None:
                    if isinstance(cb_cmap_name, str) and cb_cmap_name.strip():
                        new_cb_cmap = _resolve_layout_cmap(cb_cmap_name.strip())
                        if new_cb_cmap is not None:
                            try:
                                cb_obj.mappable.set_cmap(new_cb_cmap)
                            except Exception:
                                pass
                    if isinstance(cb_vc, (int, float)) and not isinstance(cb_vc, bool):
                        try:
                            _apply_vcenter_norm(cb_obj.mappable, cb_vc)
                        except Exception:
                            pass
                    try:
                        cb_obj.update_normal(cb_obj.mappable)
                    except Exception:
                        pass

    # 5. legends overrides (per-instance array preferred; fallback to legacy singleton if edited or array empty)
    try:
        figure.canvas.draw()
        renderer = figure.canvas.get_renderer()
    except Exception:
        renderer = None

    def _prefer_singleton_override(arr_key: str, single_key: str) -> bool:
        arr = elems.get(arr_key) or []
        if not arr:
            return True
        if len(arr) == 1:
            init_arr = init_elems.get(arr_key) or []
            single = elems.get(single_key)
            init_single = init_elems.get(single_key)
            if bool(init_arr) and arr[0] == init_arr[0] and isinstance(single, dict) and isinstance(init_single, dict) and single != init_single:
                return True
        return False

    def _apply_legend_details(leg_obj: Legend, owner_ax: Axes | None, l_spec_dict: dict[str, Any]) -> Legend:
        l_vis = bool(l_spec_dict.get("visible", True))
        l_title = str(l_spec_dict.get("title_text") if l_spec_dict.get("title_text") is not None else l_spec_dict.get("title", ""))
        l_fs = float(l_spec_dict.get("fontsize", 10.0))
        l_frameon = l_spec_dict.get("frameon")
        l_ncol_raw = l_spec_dict.get("ncol")
        l_overrides = l_spec_dict.get("label_overrides") if isinstance(l_spec_dict.get("label_overrides"), dict) else {}

        # If ncol differs, rebuild legend preserving handles, labels, anchor, and style
        target_leg = leg_obj
        if isinstance(l_ncol_raw, (int, float)) and not isinstance(l_ncol_raw, bool):
            target_ncol = max(1, min(4, int(l_ncol_raw)))
            cur_ncol = int(getattr(leg_obj, "_ncols", getattr(leg_obj, "_ncol", 1)) or 1)
            if target_ncol != cur_ncol and owner_ax is not None:
                handles = list(getattr(leg_obj, "legend_handles", []) or getattr(leg_obj, "legendHandles", []))
                labels = [t.get_text() for t in leg_obj.get_texts()]
                labels = [str(l_overrides.get(lbl, lbl)) for lbl in labels]
                orig_title = l_title or (leg_obj.get_title().get_text() if leg_obj.get_title() else "")
                orig_frameon = bool(l_frameon) if l_frameon is not None else bool(leg_obj.get_frame_on())
                orig_anchor = leg_obj.get_bbox_to_anchor()
                orig_loc = getattr(leg_obj, "_loc", "best")
                leg_obj.remove()
                target_leg = owner_ax.legend(
                    handles,
                    labels,
                    title=orig_title or None,
                    ncol=target_ncol,
                    frameon=orig_frameon,
                    fontsize=l_fs,
                    loc=orig_loc if isinstance(orig_loc, int) else "best",
                )
                if orig_anchor is not None:
                    try:
                        target_leg.set_bbox_to_anchor(orig_anchor)
                    except Exception:
                        pass

        target_leg.set_visible(l_vis)
        if l_title != "":
            target_leg.set_title(l_title)
        if l_frameon is not None:
            target_leg.set_frame_on(bool(l_frameon))
        if l_overrides:
            for txt in target_leg.get_texts():
                orig_t = txt.get_text()
                if orig_t in l_overrides:
                    txt.set_text(str(l_overrides[orig_t]))
        if "fontsize" in l_spec_dict:
            for txt in target_leg.get_texts():
                txt.set_fontsize(l_fs)
        return target_leg

    leg_specs = elems.get("legends") or []
    leg_instances = _collect_legend_instances(figure, panel_id_by_ax, panel_infos, renderer)
    if leg_specs and not _prefer_singleton_override("legends", "legend"):
        for idx, (inst_id, pid, leg, leg_ax) in enumerate(leg_instances):
            l_spec = _match_instance_spec(
                leg_specs, inst_id=inst_id, panel_id=pid, idx=idx, total_actual=len(leg_instances)
            )
            if l_spec is None:
                continue
            l_vis = bool(l_spec.get("visible", True))
            l_bbox = l_spec.get("bbox")
            if leg is not None:
                leg = _apply_legend_details(leg, leg_ax, l_spec)
                if l_bbox and len(l_bbox) == 4 and l_vis:
                    cur_norm = None
                    if renderer is not None:
                        try:
                            cur_norm = _norm_bbox_from_window(leg.get_window_extent(renderer), figure.bbox)
                        except Exception:
                            cur_norm = None
                    if _bbox_diff_gt(cur_norm, l_bbox):
                        cx = 0.5 * (float(l_bbox[0]) + float(l_bbox[2]))
                        cy = 0.5 * (float(l_bbox[1]) + float(l_bbox[3]))
                        leg.set_bbox_to_anchor((cx, cy), transform=figure.transFigure)
                        leg._loc = 10  # center
            elif leg_ax is not None:
                leg_ax.set_visible(l_vis)
                if l_bbox and len(l_bbox) == 4:
                    cur_norm = _axes_norm_bbox(leg_ax)
                    if _bbox_diff_gt(cur_norm, l_bbox):
                        leg_ax.set_axes_locator(None)
                        leg_ax.set_position([
                            float(l_bbox[0]),
                            float(l_bbox[1]),
                            max(float(l_bbox[2]) - float(l_bbox[0]), 0.01),
                            max(float(l_bbox[3]) - float(l_bbox[1]), 0.01),
                        ])
    else:
        # Backward compatibility for old single-panel specs
        l_spec = elems.get("legend") or {}
        if l_spec and leg_instances:
            _, _, leg, leg_ax = leg_instances[0]
            l_vis = bool(l_spec.get("visible", True))
            l_title = str(l_spec.get("title", ""))
            l_fs = float(l_spec.get("fontsize", 10.0))
            l_bbox = l_spec.get("bbox")
            if leg is not None:
                leg.set_visible(l_vis)
                if l_title != "":
                    leg.set_title(l_title)
                if "fontsize" in l_spec:
                    for txt in leg.get_texts():
                        txt.set_fontsize(l_fs)
                if l_bbox and len(l_bbox) == 4 and l_vis:
                    cur_norm = None
                    if renderer is not None:
                        try:
                            cur_norm = _norm_bbox_from_window(leg.get_window_extent(renderer), figure.bbox)
                        except Exception:
                            cur_norm = None
                    if _bbox_diff_gt(cur_norm, l_bbox):
                        cx = 0.5 * (float(l_bbox[0]) + float(l_bbox[2]))
                        cy = 0.5 * (float(l_bbox[1]) + float(l_bbox[3]))
                        leg.set_bbox_to_anchor((cx, cy), transform=figure.transFigure)
                        leg._loc = 10
            elif leg_ax is not None:
                leg_ax.set_visible(l_vis)
                if l_bbox and len(l_bbox) == 4:
                    cur_norm = _axes_norm_bbox(leg_ax)
                    if _bbox_diff_gt(cur_norm, l_bbox):
                        leg_ax.set_axes_locator(None)
                        leg_ax.set_position([
                            float(l_bbox[0]),
                            float(l_bbox[1]),
                            max(float(l_bbox[2]) - float(l_bbox[0]), 0.01),
                            max(float(l_bbox[3]) - float(l_bbox[1]), 0.01),
                        ])

    # 6. scale_bars overrides (per-panel instance)
    sb_specs = elems.get("scale_bars") or []
    sb_groups = _collect_gid_groups_by_axes(figure, "scalebar", panel_id_by_ax)
    if sb_specs and not _prefer_singleton_override("scale_bars", "scale_bar"):
        seen_sb: dict[str, int] = {}
        for idx, (pid, ax, artists) in enumerate(sb_groups):
            inst_id = _unique_id(seen_sb, f"scale_bar:{pid}")
            sb_spec = _match_instance_spec(sb_specs, inst_id=inst_id, panel_id=pid, idx=idx, total_actual=len(sb_groups))
            if sb_spec is None:
                continue
            if sb_spec.get("style"):
                meta.setdefault("panel_scale_styles", {})[pid] = sb_spec["style"]
                meta.setdefault("panel_scale_styles_by_ax", {})[id(ax)] = sb_spec["style"]
            _reposition_axes_gid_group(
                figure,
                ax,
                artists,
                sb_spec.get("bbox"),
                visible=bool(sb_spec.get("visible", True)) and str(sb_spec.get("style", "")).lower() != "none",
            )
    else:
        # Backward compatibility for old single-panel specs
        sb_spec = elems.get("scale_bar") or {}
        if sb_spec and sb_groups:
            _, ax, artists = sb_groups[0]
            if sb_spec.get("style"):
                meta["scale_style"] = sb_spec["style"]
                meta.setdefault("panel_scale_styles_by_ax", {})[id(ax)] = sb_spec["style"]
            _reposition_axes_gid_group(
                figure,
                ax,
                artists,
                sb_spec.get("bbox"),
                visible=bool(sb_spec.get("visible", True)) and str(sb_spec.get("style", "")).lower() != "none",
            )

    # 7. north_arrows overrides (per-panel instance)
    na_specs = elems.get("north_arrows") or []
    na_groups = _collect_gid_groups_by_axes(figure, "north_arrow", panel_id_by_ax)
    if na_specs and not _prefer_singleton_override("north_arrows", "north_arrow"):
        seen_na: dict[str, int] = {}
        for idx, (pid, ax, artists) in enumerate(na_groups):
            inst_id = _unique_id(seen_na, f"north_arrow:{pid}")
            na_spec = _match_instance_spec(na_specs, inst_id=inst_id, panel_id=pid, idx=idx, total_actual=len(na_groups))
            if na_spec is None:
                continue
            if na_spec.get("style"):
                meta.setdefault("panel_north_styles", {})[pid] = na_spec["style"]
                meta.setdefault("panel_north_styles_by_ax", {})[id(ax)] = na_spec["style"]
            _reposition_axes_gid_group(
                figure,
                ax,
                artists,
                na_spec.get("bbox"),
                visible=bool(na_spec.get("visible", True)) and str(na_spec.get("style", "")).lower() != "none",
            )
    else:
        na_spec = elems.get("north_arrow") or {}
        if na_spec and na_groups:
            _, ax, artists = na_groups[0]
            if na_spec.get("style"):
                meta["north_style"] = na_spec["style"]
                meta.setdefault("panel_north_styles_by_ax", {})[id(ax)] = na_spec["style"]
            _reposition_axes_gid_group(
                figure,
                ax,
                artists,
                na_spec.get("bbox"),
                visible=bool(na_spec.get("visible", True)) and str(na_spec.get("style", "")).lower() != "none",
            )

    # Render manual text_annotations idempotently (clear prior gid prefix first)
    for t in list(figure.texts):
        gid = t.get_gid()
        if isinstance(gid, str) and gid.startswith(_TEXT_ANNOTATION_GID_PREFIX):
            t.remove()

    for ann in (elems.get("text_annotations") or []):
        if not isinstance(ann, dict):
            continue
        if ann.get("visible") is False:
            continue
        txt = str(ann.get("text") or "")
        bbox = ann.get("bbox")
        if not txt.strip() or not isinstance(bbox, (list, tuple)) or len(bbox) != 4:
            continue
        x0, y0, x1, y1 = (float(bbox[0]), float(bbox[1]), float(bbox[2]), float(bbox[3]))
        align = str(ann.get("align") or "center").strip().lower()
        if align not in _VALID_HA:
            align = "center"
        tx = x0 if align == "left" else (x1 if align == "right" else 0.5 * (x0 + x1))
        ty = 0.5 * (y0 + y1)
        fam_key = str(ann.get("font_family") or "auto").strip().lower()
        fam_list = _FONT_FAMILY_FALLBACKS.get(fam_key, _FONT_FAMILY_FALLBACKS["auto"])
        bbox_kw = (
            {"facecolor": "white", "alpha": 0.85, "edgecolor": "none", "pad": 2.5}
            if ann.get("bg_mode") == "white_soft"
            else None
        )
        txt_obj = figure.text(
            tx,
            ty,
            txt,
            ha=align,
            va="center",
            fontsize=float(ann.get("fontsize") or 12.0),
            color=str(ann.get("color") or "#1f2328"),
            fontweight="bold" if ann.get("bold") else "normal",
            fontstyle="italic" if ann.get("italic") else "normal",
            fontfamily=fam_list,
            zorder=25,
            gid=f"{_TEXT_ANNOTATION_GID_PREFIX}{ann.get('id', 'text')}",
            bbox=bbox_kw,
        )
        _apply_text_font_and_halo(txt_obj, ann)

    # Render manual shape_annotations idempotently (clear prior gid prefix first)
    for p in list(figure.patches):
        gid = p.get_gid()
        if isinstance(gid, str) and gid.startswith(_SHAPE_ANNOTATION_GID_PREFIX):
            figure.patches.remove(p)

    for sh in (elems.get("shape_annotations") or []):
        if not isinstance(sh, dict):
            continue
        if sh.get("visible") is False:
            continue
        bbox = sh.get("bbox")
        if not isinstance(bbox, (list, tuple)) or len(bbox) != 4:
            continue
        x0, y0, x1, y1 = (float(bbox[0]), float(bbox[1]), float(bbox[2]), float(bbox[3]))
        shape_kind = str(sh.get("shape") or "rect").strip().lower()
        stroke_color = str(sh.get("stroke_color") or "#d64541")
        line_width = float(sh.get("line_width") or 1.8)
        line_style = "--" if str(sh.get("line_style") or "solid").lower() == "dashed" else "-"
        fill_raw = str(sh.get("fill_color") or "none").strip()
        gid = f"{_SHAPE_ANNOTATION_GID_PREFIX}{sh.get('id', 'shape')}"

        if shape_kind == "arrow":
            direction = str(sh.get("arrow_direction") or "tr").lower()
            if direction == "tl":
                posA, posB = (x1, y0), (x0, y1)
            elif direction == "br":
                posA, posB = (x0, y1), (x1, y0)
            elif direction == "bl":
                posA, posB = (x1, y1), (x0, y0)
            else:  # tr
                posA, posB = (x0, y0), (x1, y1)
            hs = str(sh.get("arrow_head_style") or "triangle").lower()
            mpl_arrowstyle = "->" if hs == "open" else ("<|-|>" if hs == "double" else "-|>")
            mut_scale = max(4.0, min(24.0, float(sh.get("arrow_head_size") or 8.0)))
            patch = FancyArrowPatch(
                posA,
                posB,
                transform=figure.transFigure,
                arrowstyle=mpl_arrowstyle,
                mutation_scale=mut_scale,
                color=stroke_color,
                linewidth=line_width,
                linestyle=line_style,
                zorder=24,
                gid=gid,
            )
            figure.patches.append(patch)
        else:
            fill_none = not fill_raw or fill_raw.lower() == "none"
            rect = Rectangle(
                (x0, y0),
                max(x1 - x0, 0.005),
                max(y1 - y0, 0.005),
                transform=figure.transFigure,
                facecolor="none" if fill_none else fill_raw,
                edgecolor=stroke_color,
                linewidth=line_width,
                linestyle=line_style,
                zorder=24,
                gid=gid,
            )
            figure.patches.append(rect)

    meta["overrides_applied"] = True
    return active


def _merge_hidden_instances(
    collected: list[dict[str, Any]],
    prev_list: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """当某些实例因 `visible=False` 在重绘脚本中被跳过未生成时，从 `existing_spec` 保留其元数据与位置。"""
    existing_ids = {item["id"] for item in collected}
    merged = list(collected)
    for prev in prev_list:
        if not isinstance(prev, dict):
            continue
        pid = str(prev.get("id") or "")
        if pid and pid not in existing_ids and prev.get("visible") is False:
            merged.append(copy.deepcopy(prev))
            existing_ids.add(pid)
    return merged


def extract_layout_spec_from_figure(
    figure: Figure,
    *,
    dpi: int = 300,
    inputs: tuple[str | Path, ...] | list[str] = (),
    map_panels: tuple[Any, ...] = (),
    output_dir: str | Path | None = None,
    script_path: str | Path | None = None,
    existing_spec: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """从已完成 `draw()` 的 Matplotlib `Figure` 采集归一化元素边界框（多实例独立采集，严禁跨面板求并集）。"""
    width_in, height_in = map(float, figure.get_size_inches())
    fig_bbox = figure.bbox
    try:
        renderer = figure.canvas.get_renderer()
    except Exception:
        renderer = None

    meta = _get_figure_meta(figure)
    prev_elems = (existing_spec or {}).get("elements") or {}
    prev_source = (existing_spec or {}).get("source") or {}

    assigned_panels = _assign_panel_ids(map_panels)
    panel_id_by_ax = {id(panel.axes): pid for pid, panel in assigned_panels}

    # 1. map_panels
    panel_entries: list[dict[str, Any]] = []
    panel_infos: list[tuple[str, list[float]]] = []
    for pid, panel in assigned_panels:
        ax = panel.axes
        bbox = _axes_norm_bbox(ax)
        xlim = ax.get_xlim()
        ylim = ax.get_ylim()
        extent = [float(xlim[0]), float(ylim[0]), float(xlim[1]), float(ylim[1])]
        panel_entries.append({
            "id": pid,
            "name": str(panel.name),
            "bbox": bbox,
            "crs": str(panel.crs or ""),
            "extent": extent,
            "visible": bool(ax.get_visible()),
        })
        panel_infos.append((pid, bbox))

    # 2. main title
    prev_title = prev_elems.get("title") or {}
    title_artist = _find_title_artist(figure, map_panels)
    if title_artist is not None:
        t_vis = bool(title_artist.get_visible())
        t_win = None
        if renderer is not None:
            try:
                t_win = title_artist.get_window_extent(renderer)
            except Exception:
                t_win = None
        t_bbox = _norm_bbox_from_window(t_win, fig_bbox) if t_vis else (prev_title.get("bbox") or _norm_bbox_from_window(t_win, fig_bbox))
        ha = str(title_artist.get_ha() or "center").strip().lower()
        title_entry = {
            "bbox": t_bbox,
            "text": str(title_artist.get_text() or ""),
            "fontsize": round(float(title_artist.get_fontsize() or 14.0), 2),
            "ha": ha if ha in _VALID_HA else "center",
            "visible": t_vis,
        }
    else:
        title_entry = copy.deepcopy(prev_title) if prev_title else copy.deepcopy(default_elements()["title"])

    # 3. panel_titles (one per panel with non-empty title or override)
    prev_pt_map = {str(x.get("id")): x for x in (prev_elems.get("panel_titles") or []) if isinstance(x, dict)}
    panel_titles: list[dict[str, Any]] = []
    for pid, panel in assigned_panels:
        artist, _ = _get_panel_title_artist(figure, pid, panel.axes)
        inst_id = f"panel_title:{pid}"
        prev_pt = prev_pt_map.get(inst_id) or {}
        if artist is None:
            continue
        vis = bool(artist.get_visible())
        win = None
        if renderer is not None:
            try:
                win = artist.get_window_extent(renderer)
            except Exception:
                win = None
        bbox = _norm_bbox_from_window(win, fig_bbox) if vis else (prev_pt.get("bbox") or _norm_bbox_from_window(win, fig_bbox))
        panel_titles.append({
            "id": inst_id,
            "panel_id": pid,
            "label": f"子图标题 · {pid}",
            "bbox": bbox,
            "text": str(artist.get_text() or ""),
            "fontsize": round(float(artist.get_fontsize() or 12.0), 2),
            "visible": vis,
        })
    panel_titles = _merge_hidden_instances(panel_titles, prev_elems.get("panel_titles") or [])

    # 4. colorbars (independent colorbar axes)
    prev_cb_map = {str(x.get("id")): x for x in (prev_elems.get("colorbars") or []) if isinstance(x, dict)}
    colorbars: list[dict[str, Any]] = []
    for inst_id, pid, cax in _collect_colorbar_axes(figure, panel_id_by_ax, panel_infos):
        prev_cb = prev_cb_map.get(inst_id) or {}
        vis = bool(cax.get_visible())
        bbox = _axes_norm_bbox(cax) if vis else (prev_cb.get("bbox") or _axes_norm_bbox(cax))
        lbl_artist = _find_colorbar_label_artist(cax)
        label_text = str(lbl_artist.get_text()) if lbl_artist is not None else str(prev_cb.get("label_text", ""))
        fontsize = round(
            float(lbl_artist.get_fontsize()) if lbl_artist is not None else float(prev_cb.get("fontsize", 10.0)),
            2,
        )
        colorbars.append({
            "id": inst_id,
            "panel_id": pid,
            "label": f"色条 · {pid}",
            "bbox": bbox,
            "label_text": label_text,
            "fontsize": fontsize,
            "visible": vis,
        })
    colorbars = _merge_hidden_instances(colorbars, prev_elems.get("colorbars") or [])

    # 5. legends (independent per Legend / dedicated legend axes)
    prev_leg_map = {str(x.get("id")): x for x in (prev_elems.get("legends") or []) if isinstance(x, dict)}
    legends: list[dict[str, Any]] = []
    for inst_id, pid, leg, leg_ax in _collect_legend_instances(figure, panel_id_by_ax, panel_infos, renderer):
        prev_lg = prev_leg_map.get(inst_id) or {}
        if leg is not None:
            vis = bool(leg.get_visible())
            win = None
            if renderer is not None:
                try:
                    win = leg.get_window_extent(renderer)
                except Exception:
                    win = None
            bbox = _norm_bbox_from_window(win, fig_bbox) if vis else (prev_lg.get("bbox") or _norm_bbox_from_window(win, fig_bbox))
            l_title = leg.get_title().get_text() if leg.get_title() else ""
            l_texts = leg.get_texts()
            l_fs = float(l_texts[0].get_fontsize()) if l_texts else float(prev_lg.get("fontsize", 10.0))
        else:
            assert leg_ax is not None
            vis = bool(leg_ax.get_visible())
            bbox = _axes_norm_bbox(leg_ax) if vis else (prev_lg.get("bbox") or _axes_norm_bbox(leg_ax))
            l_title = str(prev_lg.get("title", ""))
            l_fs = float(prev_lg.get("fontsize", 10.0))
        legends.append({
            "id": inst_id,
            "panel_id": pid,
            "label": f"图例 · {pid}",
            "bbox": bbox,
            "title": str(l_title or ""),
            "fontsize": round(l_fs, 2),
            "visible": vis,
        })
    legends = _merge_hidden_instances(legends, prev_elems.get("legends") or [])

    # 6. scale_bars (per panel/axes — NEVER union across panels!)
    prev_sb_map = {str(x.get("id")): x for x in (prev_elems.get("scale_bars") or []) if isinstance(x, dict)}
    panel_scale_styles = meta.get("panel_scale_styles") or {}
    panel_scale_styles_by_ax = meta.get("panel_scale_styles_by_ax") or {}
    default_sb_style = str(meta.get("scale_style") or (prev_elems.get("scale_bar") or {}).get("style") or "cartographic").strip().lower()
    if default_sb_style not in _VALID_SCALE_STYLES:
        default_sb_style = "cartographic"
    scale_bars: list[dict[str, Any]] = []
    seen_sb_ids: dict[str, int] = {}
    for pid, ax_obj, artists in _collect_gid_groups_by_axes(figure, "scalebar", panel_id_by_ax):
        inst_id = _unique_id(seen_sb_ids, f"scale_bar:{pid}")
        prev_sb = prev_sb_map.get(inst_id) or {}
        vis = any(a.get_visible() for a in artists)
        win = _union_artist_win_bbox(artists, renderer, include_hidden=not vis) if renderer is not None else None
        bbox = _norm_bbox_from_window(win, fig_bbox) if vis else (prev_sb.get("bbox") or _norm_bbox_from_window(win, fig_bbox))
        st = str(panel_scale_styles_by_ax.get(id(ax_obj)) or panel_scale_styles.get(pid) or prev_sb.get("style") or default_sb_style).strip().lower()
        if st not in _VALID_SCALE_STYLES:
            st = "cartographic"
        scale_bars.append({
            "id": inst_id,
            "panel_id": pid,
            "label": f"比例尺 · {pid}",
            "bbox": bbox,
            "style": st,
            "visible": vis,
        })
    scale_bars = _merge_hidden_instances(scale_bars, prev_elems.get("scale_bars") or [])

    # 7. north_arrows (per panel/axes — NEVER union across panels!)
    prev_na_map = {str(x.get("id")): x for x in (prev_elems.get("north_arrows") or []) if isinstance(x, dict)}
    panel_north_styles = meta.get("panel_north_styles") or {}
    panel_north_styles_by_ax = meta.get("panel_north_styles_by_ax") or {}
    default_na_style = str(meta.get("north_style") or (prev_elems.get("north_arrow") or {}).get("style") or "compass_star").strip().lower()
    if default_na_style not in _VALID_NORTH_STYLES:
        default_na_style = "compass_star"
    north_arrows: list[dict[str, Any]] = []
    seen_na_ids: dict[str, int] = {}
    for pid, ax_obj, artists in _collect_gid_groups_by_axes(figure, "north_arrow", panel_id_by_ax):
        inst_id = _unique_id(seen_na_ids, f"north_arrow:{pid}")
        prev_na = prev_na_map.get(inst_id) or {}
        vis = any(a.get_visible() for a in artists)
        win = _union_artist_win_bbox(artists, renderer, include_hidden=not vis) if renderer is not None else None
        bbox = _norm_bbox_from_window(win, fig_bbox) if vis else (prev_na.get("bbox") or _norm_bbox_from_window(win, fig_bbox))
        st = str(panel_north_styles_by_ax.get(id(ax_obj)) or panel_north_styles.get(pid) or prev_na.get("style") or default_na_style).strip().lower()
        if st not in _VALID_NORTH_STYLES:
            st = "compass_star"
        north_arrows.append({
            "id": inst_id,
            "panel_id": pid,
            "label": f"指北针 · {pid}",
            "bbox": bbox,
            "style": st,
            "visible": vis,
        })
    north_arrows = _merge_hidden_instances(north_arrows, prev_elems.get("north_arrows") or [])

    # Backward-compatible singleton summaries mirrored from first instance
    if legends:
        first_l = legends[0]
        legend_entry = {
            "bbox": first_l["bbox"],
            "title": first_l["title"],
            "fontsize": first_l["fontsize"],
            "visible": first_l["visible"],
        }
    else:
        prev_leg_singleton = prev_elems.get("legend") or {}
        legend_entry = copy.deepcopy(prev_leg_singleton) if prev_leg_singleton else copy.deepcopy(default_elements()["legend"])

    if scale_bars:
        first_sb = scale_bars[0]
        sb_entry = {
            "bbox": first_sb["bbox"],
            "style": first_sb["style"],
            "visible": first_sb["visible"],
        }
    else:
        prev_sb_singleton = prev_elems.get("scale_bar") or {}
        sb_entry = {
            "bbox": prev_sb_singleton.get("bbox"),
            "style": default_sb_style,
            "visible": bool(prev_sb_singleton.get("visible", False)),
        }

    if north_arrows:
        first_na = north_arrows[0]
        na_entry = {
            "bbox": first_na["bbox"],
            "style": first_na["style"],
            "visible": first_na["visible"],
        }
    else:
        prev_na_singleton = prev_elems.get("north_arrow") or {}
        na_entry = {
            "bbox": prev_na_singleton.get("bbox"),
            "style": default_na_style,
            "visible": bool(prev_na_singleton.get("visible", False)),
        }

    elements: dict[str, Any] = {
        "title": title_entry,
        "legend": legend_entry,
        "scale_bar": sb_entry,
        "north_arrow": na_entry,
        "scale_bars": scale_bars,
        "north_arrows": north_arrows,
        "legends": legends,
        "colorbars": colorbars,
        "panel_titles": panel_titles,
        "map_panels": panel_entries,
    }

    if existing_spec is not None:
        # The artist tree only exposes measured geometry and some text attributes.
        # Retain editor-only overrides across consecutive exports and history restores.
        for key in ("text_annotations", "shape_annotations"):
            elements[key] = copy.deepcopy(prev_elems.get(key) or [])
        for key in ("title", "legend", "scale_bar", "north_arrow"):
            elements[key] = {**copy.deepcopy(prev_elems.get(key) or {}), **elements[key]}
        for key in ("map_panels", "legends", "colorbars", "panel_titles", "scale_bars", "north_arrows"):
            previous = {item["id"]: item for item in (prev_elems.get(key) or []) if item.get("id")}
            elements[key] = [{**copy.deepcopy(previous.get(item["id"], {})), **item} for item in elements[key]]
        initial_elements = copy.deepcopy(existing_spec.get("initial_elements") or existing_spec.get("elements") or elements)
    else:
        initial_elements = copy.deepcopy(elements)

    out_dir_str = str(Path(output_dir).expanduser().resolve()) if output_dir else prev_source.get("output_dir")
    resolved_script = str(script_path) if script_path else prev_source.get("script_path")
    if not resolved_script and out_dir_str:
        candidate = Path(out_dir_str) / RENDER_SOURCE_FILENAME
        if candidate.is_file():
            resolved_script = str(candidate.resolve())
    input_strs = [str(Path(p).expanduser().resolve()) for p in inputs if p]
    if not input_strs and prev_source.get("inputs"):
        input_strs = list(prev_source["inputs"])

    spec: dict[str, Any] = {
        "version": LAYOUT_SPEC_VERSION,
        "origin": LAYOUT_SPEC_ORIGIN,
        "canvas": {
            **copy.deepcopy((existing_spec or {}).get("canvas") or {}),
            "width_mm": round(width_in * 25.4, 2),
            "height_mm": round(height_in * 25.4, 2),
            "dpi": int(dpi),
            "facecolor": _facecolor_hex(figure),
        },
        "source": {
            "script_path": resolved_script,
            "inputs": input_strs,
            "output_dir": out_dir_str,
            "saved_at": _utc_now_iso(),
        },
        "elements": elements,
        "initial_elements": initial_elements,
    }
    return validate_layout_spec(spec)


__all__ = [
    "LAYOUT_SPEC_ENV_VAR",
    "LAYOUT_SPEC_FILENAME",
    "LAYOUT_SPEC_ORIGIN",
    "LAYOUT_SPEC_VERSION",
    "RENDER_SOURCE_FILENAME",
    "SAVED_LAYOUTS_DIRNAME",
    "SAVED_LAYOUT_SUFFIX",
    "apply_layout_overrides_to_figure",
    "default_elements",
    "default_layout_spec",
    "extract_layout_spec_from_figure",
    "load_active_layout_spec",
    "load_layout_spec",
    "save_layout_spec",
    "validate_bbox",
    "validate_layout_spec",
]

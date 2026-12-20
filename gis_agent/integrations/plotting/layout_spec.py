"""标准化地图布局工程协议 `layout_spec.json`（version: 1）读写、校验与画布应用工具。

所有元素边界框统一采用画布归一化坐标 `[x0, y0, x1, y1]`（`origin: "bottom-left"`，范围 `0.0~1.0`）。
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
from matplotlib.patches import Ellipse, Polygon as MplPolygon, Rectangle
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
_VALID_SCALE_STYLES = {"cartographic", "ticked", "double_box"}
_VALID_NORTH_STYLES = {"compass_star", "sleek_needle", "chevron", "line_arrow"}
_LEGEND_AXES_GIDS = {"legend", "colorbar", "composite_sidebar_legend", "bivariate_legend", "size_legend"}


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _clamp01(value: float) -> float:
    return max(0.0, min(1.0, float(value)))


def _round4(value: float) -> float:
    return round(float(value), 4)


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
    """返回标准元素字典的默认值骨架。"""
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

    # legend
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

    # scale_bar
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

    # north_arrow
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


def _find_title_artist(figure: Figure, map_panels: tuple[Any, ...] = ()) -> Text | None:
    sup = getattr(figure, "_suptitle", None)
    if sup is not None:
        return sup
    inv_fig = figure.transFigure.inverted()
    candidates: list[tuple[float, Text]] = []
    for txt in figure.texts:
        if txt.get_gid() == "figure_title":
            return txt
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
    if len(map_panels) == 1:
        ax = map_panels[0].axes
        if ax.title is not None and ax.title.get_text().strip():
            return ax.title
    return None


def _find_legend_target(figure: Figure) -> tuple[Legend | None, Axes | None]:
    for lg in getattr(figure, "legends", ()):
        if lg is not None:
            return lg, None
    for ax in figure.axes:
        if ax.get_gid() in _LEGEND_AXES_GIDS:
            for lg in ax.findobj(Legend):
                return lg, ax
    for ax in figure.axes:
        for lg in ax.findobj(Legend):
            return lg, ax
    for ax in figure.axes:
        if ax.get_gid() in _LEGEND_AXES_GIDS:
            return None, ax
    return None, None


def _collect_gid_artists(figure: Figure, gid: str) -> list[Any]:
    artists: list[Any] = []
    for ax in figure.axes:
        for child in ax.get_children():
            if getattr(child, "get_gid", lambda: None)() == gid:
                artists.append(child)
    return artists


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


def _translate_axes_artists(ax: Axes, artists: list[Any], dx_ax: float, dy_ax: float) -> None:
    """将使用 `ax.transAxes` 的一组图元按 Axes 归一化增量平移。"""
    if abs(dx_ax) < 1e-6 and abs(dy_ax) < 1e-6:
        return
    for artist in artists:
        try:
            if isinstance(artist, Text):
                px, py = artist.get_position()
                artist.set_position((float(px) + dx_ax, float(py) + dy_ax))
            elif isinstance(artist, Line2D):
                xdata = artist.get_xdata()
                ydata = artist.get_ydata()
                artist.set_xdata([float(v) + dx_ax for v in xdata])
                artist.set_ydata([float(v) + dy_ax for v in ydata])
            elif isinstance(artist, Rectangle):
                rx, ry = artist.get_xy()
                artist.set_xy((float(rx) + dx_ax, float(ry) + dy_ax))
            elif isinstance(artist, Ellipse):
                cx, cy = artist.get_center()
                artist.set_center((float(cx) + dx_ax, float(cy) + dy_ax))
            elif isinstance(artist, MplPolygon):
                xy = artist.get_xy()
                artist.set_xy([[float(pt[0]) + dx_ax, float(pt[1]) + dy_ax] for pt in xy])
        except Exception:
            continue


def _reposition_gid_group(
    figure: Figure,
    gid: str,
    target_bbox: list[float] | None,
    *,
    visible: bool,
    initial_bbox: list[float] | None = None,
) -> None:
    artists = _collect_gid_artists(figure, gid)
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
    if cur_norm is None:
        return
    if not _bbox_diff_gt(cur_norm, target_bbox):
        return

    cur_cx = 0.5 * (cur_norm[0] + cur_norm[2])
    cur_cy = 0.5 * (cur_norm[1] + cur_norm[3])
    tgt_cx = 0.5 * (target_bbox[0] + target_bbox[2])
    tgt_cy = 0.5 * (target_bbox[1] + target_bbox[3])
    dx_fig = tgt_cx - cur_cx
    dy_fig = tgt_cy - cur_cy

    by_ax: dict[int, tuple[Axes, list[Any]]] = {}
    for artist in artists:
        ax = getattr(artist, "axes", None)
        if ax is None:
            continue
        key = id(ax)
        if key not in by_ax:
            by_ax[key] = (ax, [])
        by_ax[key][1].append(artist)

    for ax, group in by_ax.values():
        pos = ax.get_position()
        pw = max(float(pos.width), 1e-6)
        ph = max(float(pos.height), 1e-6)
        _translate_axes_artists(ax, group, dx_fig / pw, dy_fig / ph)


def apply_layout_overrides_to_figure(
    figure: Figure,
    spec: dict[str, Any] | None = None,
    *,
    map_panels: tuple[Any, ...] = (),
) -> dict[str, Any] | None:
    """将 `layout_spec` 中的元素覆盖项（位置、文本、字号、可见性）应用到 `Figure`。"""
    active = spec if spec is not None else load_active_layout_spec()
    if active is None:
        return None
    meta = _get_figure_meta(figure)
    if meta.get("overrides_applied"):
        return active

    elems = active.get("elements") or {}
    init_elems = active.get("initial_elements") or elems

    # 1. map_panels overrides
    panel_overrides = elems.get("map_panels") or []
    init_panels = {
        str(p.get("id") or p.get("name")): p for p in (init_elems.get("map_panels") or []) if isinstance(p, dict)
    }
    by_id = {str(p.get("id") or p.get("name")): p for p in panel_overrides if isinstance(p, dict)}
    by_name = {str(p.get("name") or p.get("id")): p for p in panel_overrides if isinstance(p, dict)}
    for idx, panel in enumerate(map_panels):
        p_spec = by_id.get(panel.name) or by_name.get(panel.name)
        if p_spec is None and len(map_panels) == 1 and len(panel_overrides) == 1:
            p_spec = panel_overrides[0]
        if p_spec is None:
            continue
        p_init = init_panels.get(str(p_spec.get("id") or p_spec.get("name"))) or {}
        ax = panel.axes
        if "visible" in p_spec:
            ax.set_visible(bool(p_spec["visible"]))
        pb = p_spec.get("bbox")
        if pb and len(pb) == 4:
            cur_pos = ax.get_position()
            cur_norm = [_round4(cur_pos.x0), _round4(cur_pos.y0), _round4(cur_pos.x1), _round4(cur_pos.y1)]
            if _bbox_diff_gt(cur_norm, pb):
                w = max(float(pb[2]) - float(pb[0]), 0.01)
                h = max(float(pb[3]) - float(pb[1]), 0.01)
                ax.set_position([float(pb[0]), float(pb[1]), w, h])

    # 2. title overrides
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
                is_fig_text = title_artist in figure.texts or title_artist is getattr(figure, "_suptitle", None)
                if is_fig_text:
                    tx = t_bbox[0] if t_ha == "left" else (t_bbox[2] if t_ha == "right" else 0.5 * (t_bbox[0] + t_bbox[2]))
                    ty = 0.5 * (t_bbox[1] + t_bbox[3])
                    title_artist.set_transform(figure.transFigure)
                    title_artist.set_position((tx, ty))
                    title_artist.set_va("center")
                else:
                    # Single-panel axes title: move relative to axes if bbox explicitly moved
                    if _bbox_diff_gt(t_init.get("bbox"), t_bbox):
                        ax = getattr(title_artist, "axes", None)
                        if ax is not None:
                            pos = ax.get_position()
                            tx = t_bbox[0] if t_ha == "left" else (t_bbox[2] if t_ha == "right" else 0.5 * (t_bbox[0] + t_bbox[2]))
                            ty = 0.5 * (t_bbox[1] + t_bbox[3])
                            rel_x = (tx - float(pos.x0)) / max(float(pos.width), 1e-6)
                            rel_y = (ty - float(pos.y0)) / max(float(pos.height), 1e-6)
                            title_artist.set_position((rel_x, rel_y))
                            title_artist.set_va("center")

    # 3. legend overrides
    l_spec = elems.get("legend") or {}
    l_init = init_elems.get("legend") or {}
    if l_spec:
        l_visible = bool(l_spec.get("visible", True))
        l_title = str(l_spec.get("title", ""))
        l_fontsize = float(l_spec.get("fontsize", 10.0))
        l_bbox = l_spec.get("bbox")
        leg, leg_ax = _find_legend_target(figure)
        if leg is not None:
            leg.set_visible(l_visible)
            if l_title != "" and (l_title != l_init.get("title") or (leg.get_title() and l_title != leg.get_title().get_text())):
                leg.set_title(l_title)
            if "fontsize" in l_spec:
                for txt in leg.get_texts():
                    txt.set_fontsize(l_fontsize)
            if l_bbox and len(l_bbox) == 4 and l_visible:
                try:
                    figure.canvas.draw()
                    cur_norm = _norm_bbox_from_window(leg.get_window_extent(figure.canvas.get_renderer()), figure.bbox)
                except Exception:
                    cur_norm = None
                if _bbox_diff_gt(cur_norm, l_bbox):
                    cx = 0.5 * (float(l_bbox[0]) + float(l_bbox[2]))
                    cy = 0.5 * (float(l_bbox[1]) + float(l_bbox[3]))
                    leg.set_bbox_to_anchor((cx, cy), transform=figure.transFigure)
                    leg._loc = 10  # center
        elif leg_ax is not None:
            leg_ax.set_visible(l_visible)
            if l_bbox and len(l_bbox) == 4:
                cur_pos = leg_ax.get_position()
                cur_norm = [_round4(cur_pos.x0), _round4(cur_pos.y0), _round4(cur_pos.x1), _round4(cur_pos.y1)]
                if _bbox_diff_gt(cur_norm, l_bbox):
                    w = max(float(l_bbox[2]) - float(l_bbox[0]), 0.01)
                    h = max(float(l_bbox[3]) - float(l_bbox[1]), 0.01)
                    leg_ax.set_position([float(l_bbox[0]), float(l_bbox[1]), w, h])

    # 4. scale_bar & north_arrow overrides
    sb_spec = elems.get("scale_bar") or {}
    sb_init = init_elems.get("scale_bar") or {}
    if sb_spec:
        if sb_spec.get("style"):
            meta["scale_style"] = sb_spec["style"]
        _reposition_gid_group(
            figure,
            "scalebar",
            sb_spec.get("bbox"),
            visible=bool(sb_spec.get("visible", True)),
            initial_bbox=sb_init.get("bbox"),
        )

    na_spec = elems.get("north_arrow") or {}
    na_init = init_elems.get("north_arrow") or {}
    if na_spec:
        if na_spec.get("style"):
            meta["north_style"] = na_spec["style"]
        _reposition_gid_group(
            figure,
            "north_arrow",
            na_spec.get("bbox"),
            visible=bool(na_spec.get("visible", True)),
            initial_bbox=na_init.get("bbox"),
        )

    meta["overrides_applied"] = True
    return active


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
    """从已完成 `draw()` 的 Matplotlib `Figure` 采集归一化元素边界框并构造 `layout_spec` 字典。"""
    width_in, height_in = map(float, figure.get_size_inches())
    fig_bbox = figure.bbox
    try:
        renderer = figure.canvas.get_renderer()
    except Exception:
        renderer = None

    meta = _get_figure_meta(figure)
    prev_elems = (existing_spec or {}).get("elements") or {}
    prev_source = (existing_spec or {}).get("source") or {}

    # 1. title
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

    # 2. legend
    prev_legend = prev_elems.get("legend") or {}
    leg, leg_ax = _find_legend_target(figure)
    if leg is not None:
        l_vis = bool(leg.get_visible())
        l_win = None
        if renderer is not None:
            try:
                l_win = leg.get_window_extent(renderer)
            except Exception:
                l_win = None
        l_bbox = _norm_bbox_from_window(l_win, fig_bbox) if l_vis else (prev_legend.get("bbox") or _norm_bbox_from_window(l_win, fig_bbox))
        l_title = leg.get_title().get_text() if leg.get_title() else ""
        l_texts = leg.get_texts()
        l_fs = float(l_texts[0].get_fontsize()) if l_texts else float(prev_legend.get("fontsize", 10.0))
        legend_entry = {
            "bbox": l_bbox,
            "title": str(l_title or ""),
            "fontsize": round(l_fs, 2),
            "visible": l_vis,
        }
    elif leg_ax is not None:
        l_vis = bool(leg_ax.get_visible())
        pos = leg_ax.get_position()
        l_bbox = [_round4(_clamp01(pos.x0)), _round4(_clamp01(pos.y0)), _round4(_clamp01(pos.x1)), _round4(_clamp01(pos.y1))]
        if not l_vis and prev_legend.get("bbox"):
            l_bbox = prev_legend["bbox"]
        legend_entry = {
            "bbox": l_bbox,
            "title": str(prev_legend.get("title", "")),
            "fontsize": round(float(prev_legend.get("fontsize", 10.0)), 2),
            "visible": l_vis,
        }
    else:
        legend_entry = copy.deepcopy(prev_legend) if prev_legend else copy.deepcopy(default_elements()["legend"])

    # 3. scale_bar
    prev_sb = prev_elems.get("scale_bar") or {}
    sb_artists = _collect_gid_artists(figure, "scalebar")
    sb_style = str(meta.get("scale_style") or prev_sb.get("style") or "cartographic").strip().lower()
    if sb_style not in _VALID_SCALE_STYLES:
        sb_style = "cartographic"
    if sb_artists:
        sb_vis = any(a.get_visible() for a in sb_artists)
        sb_win = _union_artist_win_bbox(sb_artists, renderer, include_hidden=not sb_vis) if renderer is not None else None
        sb_bbox = _norm_bbox_from_window(sb_win, fig_bbox) if sb_vis else (prev_sb.get("bbox") or _norm_bbox_from_window(sb_win, fig_bbox))
        sb_entry = {"bbox": sb_bbox, "style": sb_style, "visible": sb_vis}
    else:
        sb_entry = {
            "bbox": prev_sb.get("bbox"),
            "style": sb_style,
            "visible": bool(prev_sb.get("visible", False)),
        }

    # 4. north_arrow
    prev_na = prev_elems.get("north_arrow") or {}
    na_artists = _collect_gid_artists(figure, "north_arrow")
    na_style = str(meta.get("north_style") or prev_na.get("style") or "compass_star").strip().lower()
    if na_style not in _VALID_NORTH_STYLES:
        na_style = "compass_star"
    if na_artists:
        na_vis = any(a.get_visible() for a in na_artists)
        na_win = _union_artist_win_bbox(na_artists, renderer, include_hidden=not na_vis) if renderer is not None else None
        na_bbox = _norm_bbox_from_window(na_win, fig_bbox) if na_vis else (prev_na.get("bbox") or _norm_bbox_from_window(na_win, fig_bbox))
        na_entry = {"bbox": na_bbox, "style": na_style, "visible": na_vis}
    else:
        na_entry = {
            "bbox": prev_na.get("bbox"),
            "style": na_style,
            "visible": bool(prev_na.get("visible", False)),
        }

    # 5. map_panels
    seen_ids: dict[str, int] = {}
    panel_entries: list[dict[str, Any]] = []
    for panel in map_panels:
        ax = panel.axes
        base_id = re.sub(r"[^A-Za-z0-9_.-]+", "_", str(panel.name)).strip("_") or "panel"
        count = seen_ids.get(base_id, 0) + 1
        seen_ids[base_id] = count
        pid = base_id if count == 1 else f"{base_id}_{count}"
        pos = ax.get_position()
        bbox = [
            _round4(_clamp01(pos.x0)),
            _round4(_clamp01(pos.y0)),
            _round4(_clamp01(pos.x1)),
            _round4(_clamp01(pos.y1)),
        ]
        if bbox[0] > bbox[2]:
            bbox[0], bbox[2] = bbox[2], bbox[0]
        if bbox[1] > bbox[3]:
            bbox[1], bbox[3] = bbox[3], bbox[1]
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

    elements: dict[str, Any] = {
        "title": title_entry,
        "legend": legend_entry,
        "scale_bar": sb_entry,
        "north_arrow": na_entry,
        "map_panels": panel_entries,
    }

    if existing_spec is not None:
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

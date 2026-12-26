"""Viewport-adaptive vector GeoJSON, WarpedVRT raster PNG preview, spatial Identify & attribute paging."""
from __future__ import annotations

from collections import OrderedDict
from collections.abc import Iterator
from contextlib import contextmanager
from functools import lru_cache
import hashlib
import io
import math
from pathlib import Path
from threading import Lock, RLock
from typing import Any

from gis_agent.runtime.inspect_fast import _clean_scalar, _inspect_raster_rasterio, _inspect_vector_pyogrio

RASTER_DATA_CACHE_MAX_BYTES = 64 * 1024 * 1024
RASTER_CACHE_MAX_BYTES = 64 * 1024 * 1024


@lru_cache(maxsize=32)
def _cursor_transform(crs: str):
    from pyproj import CRS, Transformer

    target = CRS.from_user_input(crs)
    if not (target.is_projected or target.is_geographic):
        raise ValueError("请选择平面投影或地理坐标系。")
    unit = target.axis_info[0].unit_name if target.axis_info else ""
    return Transformer.from_crs("EPSG:4326", target, always_xy=True), unit


def _split_uri(raw_path: str) -> tuple[Path, str | None]:
    if "|layername=" in raw_path:
        raw, layer = raw_path.split("|layername=", 1)
        return Path(raw).expanduser().resolve(), layer.split("|", 1)[0]
    return Path(raw_path).expanduser().resolve(), None


def _is_valid_wgs84_bounds(bounds: list[float] | None) -> bool:
    if not bounds or len(bounds) != 4:
        return False
    try:
        w, s, e, n = (float(v) for v in bounds)
    except (TypeError, ValueError):
        return False
    if not all(math.isfinite(v) for v in (w, s, e, n)):
        return False
    if w == 0.0 and s == 0.0 and e == 0.0 and n == 0.0:
        return False
    return -180.5 <= w <= e <= 180.5 and -90.5 <= s <= n <= 90.5


def _to_wgs84_bounds(crs_str: str | None, extent: list[float]) -> list[float] | None:
    if not extent or len(extent) != 4 or any(not math.isfinite(v) for v in extent):
        return None
    if not crs_str or crs_str.upper() in {"EPSG:4326", "OGC:CRS84", "CRS:84"}:
        cand = [float(v) for v in extent]
        return cand if _is_valid_wgs84_bounds(cand) else None
    from pyproj import CRS, Transformer

    try:
        src = CRS.from_user_input(crs_str)
        if src.is_geographic and src.to_epsg() == 4326:
            cand = [float(v) for v in extent]
            return cand if _is_valid_wgs84_bounds(cand) else None
        transformer = Transformer.from_crs(src, "EPSG:4326", always_xy=True)
        w, s, e, n = transformer.transform_bounds(*extent, densify_pts=21)
        if all(math.isfinite(v) for v in (w, s, e, n)):
            cand = [round(float(w), 6), round(float(s), 6), round(float(e), 6), round(float(n), 6)]
            return cand if _is_valid_wgs84_bounds(cand) else None
    except Exception:
        return None
    return None


CSV_LON_CANDIDATES = ("lon", "lng", "longitude", "long", "x", "jd", "经度")
CSV_LAT_CANDIDATES = ("lat", "latitude", "y", "wd", "纬度")
MAX_CSV_PREVIEW_ROWS = 50_000


def _compute_jenks_breaks(sample: Any, k: int) -> list[float]:
    """Fast Fisher-Jenks natural breaks implementation (pure NumPy/Python, bounded sample)."""
    import numpy as np

    vals = np.sort(np.asarray(sample, dtype=np.float64))
    n = int(vals.size)
    if n == 0:
        return [0.0, 1.0]
    k = max(2, min(int(k), n))
    if vals[0] == vals[-1]:
        return [float(vals[0]), float(vals[-1])]
    # Subsample deterministically to <= 250 values so DP stays < 10ms
    if n > 250:
        idx = np.linspace(0, n - 1, 250, dtype=int)
        vals = vals[idx]
        n = int(vals.size)
    # Prefix sums for O(1) segment variance
    cs = np.concatenate(([0.0], np.cumsum(vals)))
    cs2 = np.concatenate(([0.0], np.cumsum(vals * vals)))

    def _ssd(lo: int, hi: int) -> float:
        cnt = hi - lo
        s = cs[hi] - cs[lo]
        s2 = cs2[hi] - cs2[lo]
        return max(0.0, float(s2 - (s * s) / cnt))

    lower = np.zeros((k + 1, n + 1), dtype=np.int32)
    var_mat = np.full((k + 1, n + 1), np.inf, dtype=np.float64)
    for j in range(1, n + 1):
        var_mat[1, j] = _ssd(0, j)
        lower[1, j] = 1

    for c in range(2, k + 1):
        for j in range(c, n + 1):
            best_v = np.inf
            best_m = c
            for m in range(c - 1, j):
                cand = var_mat[c - 1, m] + _ssd(m, j)
                if cand < best_v:
                    best_v = cand
                    best_m = m
            var_mat[c, j] = best_v
            lower[c, j] = best_m + 1

    breaks = [0.0] * (k + 1)
    breaks[0] = float(vals[0])
    breaks[k] = float(vals[-1])
    pos = n
    for c in range(k, 1, -1):
        split_idx = max(1, min(n - 1, int(lower[c, pos]) - 1))
        breaks[c - 1] = float(vals[split_idx])
        pos = split_idx
    return breaks


def _compute_classification_breaks(raw_vals: Any, method: str, n_classes: int) -> list[float]:
    """Compute sorted break edges `[e0, e1, ..., ek]` for ArcGIS-style raster classification."""
    import numpy as np

    k = max(2, min(int(n_classes), 12))
    vmin = float(np.min(raw_vals))
    vmax = float(np.max(raw_vals))
    if not math.isfinite(vmax - vmin) or vmax <= vmin:
        return [vmin, vmin + 1.0]

    # Jenks samples the sorted distribution internally. Other methods use all values.
    sample = raw_vals
    m = method.strip().lower()
    if m == "equal_interval":
        return [float(x) for x in np.linspace(vmin, vmax, k + 1)]
    if m == "geometric":
        shift = (abs(vmin) + 1.0) if vmin <= 0.0 else 0.0
        lo_g = vmin + shift
        hi_g = vmax + shift
        edges = [float(x - shift) for x in np.geomspace(lo_g, hi_g, k + 1)]
        edges[0] = vmin
        edges[-1] = vmax
        return edges
    if m == "quantile":
        qs = np.linspace(0.0, 100.0, k + 1)
        edges = [float(x) for x in np.percentile(sample, qs)]
        edges[0] = vmin
        edges[-1] = vmax
        return edges
    if m == "jenks":
        return _compute_jenks_breaks(sample, k)
    if m == "stddev":
        mean = float(np.mean(sample))
        std = float(np.std(sample))
        if std <= 0 or not math.isfinite(std):
            return [float(x) for x in np.linspace(vmin, vmax, k + 1)]
        half = k // 2
        if k % 2 == 0:
            offsets = [-(half - 0.5 - i) for i in range(half)] + [0.5 + i for i in range(half)]
            # k-1 interior edges -> k classes
            inner = [mean + o * std for o in offsets[: k - 1]]
        else:
            inner = [mean + (i - (k - 1) / 2.0) * std for i in range(1, k)]
        clamped = sorted(max(vmin, min(vmax, e)) for e in inner)
        return [vmin, *clamped, vmax]
    return [float(x) for x in np.linspace(vmin, vmax, k + 1)]


def _read_csv_df(file_path: Path, *, nrows: int | None = None, columns: list[str] | None = None):
    import pandas as pd

    for enc in ("utf-8-sig", "utf-8", "gb18030"):
        try:
            return pd.read_csv(file_path, nrows=nrows, encoding=enc, usecols=columns)
        except UnicodeDecodeError:
            continue
    return pd.read_csv(file_path, nrows=nrows, encoding="utf-8", encoding_errors="replace", usecols=columns)


def _detect_csv_lon_lat(fieldnames: list[str]) -> tuple[str | None, str | None]:
    lower_map = {str(col).strip().lower(): str(col) for col in fieldnames}
    lon_col = next((lower_map[c] for c in CSV_LON_CANDIDATES if c in lower_map), None)
    lat_col = next((lower_map[c] for c in CSV_LAT_CANDIDATES if c in lower_map), None)
    return lon_col, lat_col


def _inspect_csv(file_path: Path) -> dict[str, Any]:
    import numpy as np
    import pandas as pd

    df = _read_csv_df(file_path, nrows=MAX_CSV_PREVIEW_ROWS + 1)
    truncated_csv = len(df) > MAX_CSV_PREVIEW_ROWS
    if truncated_csv:
        df = df.iloc[:MAX_CSV_PREVIEW_ROWS]
    fields = [{"name": str(c), "type": str(df[c].dtype)} for c in df.columns]
    lon_col, lat_col = _detect_csv_lon_lat([str(c) for c in df.columns])
    if not lon_col or not lat_col:
        return {
            "kind": "table",
            "source": str(file_path),
            "feature_count": int(len(df)),
            "fields": fields,
            "warnings": ["no_spatial_columns"],
        }

    lons = pd.to_numeric(df[lon_col], errors="coerce")
    lats = pd.to_numeric(df[lat_col], errors="coerce")
    valid_mask = (
        lons.notna()
        & lats.notna()
        & np.isfinite(lons)
        & np.isfinite(lats)
        & lons.between(-180.0, 180.0)
        & lats.between(-90.0, 90.0)
    )
    valid_count = int(valid_mask.sum())
    if len(df) > 0 and valid_count == 0:
        return {
            "kind": "table",
            "source": str(file_path),
            "feature_count": int(len(df)),
            "fields": fields,
            "warnings": ["no_spatial_columns"],
        }

    warnings: list[str] = []
    bbox: list[float] | None = None
    if valid_count == 0:
        warnings.append("empty_features")
    else:
        cand = [
            round(float(lons[valid_mask].min()), 6),
            round(float(lats[valid_mask].min()), 6),
            round(float(lons[valid_mask].max()), 6),
            round(float(lats[valid_mask].max()), 6),
        ]
        bbox = cand if _is_valid_wgs84_bounds(cand) else None
    if truncated_csv:
        warnings.append("csv_preview_truncated")
    return {
        "kind": "vector",
        "source": str(file_path),
        "feature_count": valid_count,
        "geometry_type": "Point",
        "crs": "EPSG:4326",
        "fields": fields,
        "bbox_wgs84": bbox,
        "warnings": warnings,
        "is_csv_points": True,
        "lon_col": lon_col,
        "lat_col": lat_col,
    }


def _read_csv_geojson(
    file_path: Path,
    *,
    bbox: tuple[float, float, float, float] | None = None,
    max_features: int = 5000,
    fids: list[int] | None = None,
    fields: list[str] | None = None,
) -> dict[str, Any]:
    import numpy as np
    import pandas as pd

    df = _read_csv_df(file_path, nrows=MAX_CSV_PREVIEW_ROWS)
    all_fields = [str(c) for c in df.columns]
    lon_col, lat_col = _detect_csv_lon_lat(all_fields)
    if not lon_col or not lat_col:
        raise ValueError("该 CSV 不包含可识别的经纬度坐标列")

    df = df.copy()
    df["_fid"] = df.index.astype(int)
    lons = pd.to_numeric(df[lon_col], errors="coerce")
    lats = pd.to_numeric(df[lat_col], errors="coerce")
    valid_mask = (
        lons.notna()
        & lats.notna()
        & np.isfinite(lons)
        & np.isfinite(lats)
        & lons.between(-180.0, 180.0)
        & lats.between(-90.0, 90.0)
    )
    df["_lon"] = lons
    df["_lat"] = lats
    valid_df = df.loc[valid_mask]
    total_features = int(len(valid_df))

    if fids:
        clean_fids = set(int(x) for x in fids[:200])
        view_df = valid_df.loc[valid_df["_fid"].isin(clean_fids)]
        truncated = False
    else:
        view_df = valid_df
        if bbox is not None:
            w, s, e, n = bbox
            view_df = view_df.loc[view_df["_lon"].between(w, e) & view_df["_lat"].between(s, n)]
        limit = max(100, min(int(max_features), 20000))
        truncated = len(view_df) > limit
        if truncated:
            view_df = view_df.iloc[:limit]

    use_fields = [f for f in fields if f in all_fields] if fields is not None else all_fields[:24]
    features: list[dict[str, Any]] = []
    for rec in view_df.to_dict(orient="records"):
        lon_v = round(float(rec["_lon"]), 6)
        lat_v = round(float(rec["_lat"]), 6)
        props = _json_safe_row({k: rec.get(k) for k in use_fields})
        props["_fid"] = int(rec["_fid"])
        features.append({
            "type": "Feature",
            "properties": props,
            "geometry": {"type": "Point", "coordinates": [lon_v, lat_v]},
        })

    bounds = None
    if len(view_df):
        cand = [
            round(float(view_df["_lon"].min()), 6),
            round(float(view_df["_lat"].min()), 6),
            round(float(view_df["_lon"].max()), 6),
            round(float(view_df["_lat"].max()), 6),
        ]
        bounds = cand if _is_valid_wgs84_bounds(cand) else None

    warnings: list[str] = []
    if total_features == 0:
        warnings.append("empty_features")
    return {
        "type": "FeatureCollection",
        "features": features,
        "meta": {
            "path": str(file_path),
            "layer": None,
            "crs": "EPSG:4326",
            "geometry_type": "Point",
            "fields": all_fields,
            "total_features": total_features,
            "returned_features": len(features),
            "truncated": bool(truncated or (bbox is not None and total_features > len(features) and not fids)),
            "simplified_tol_deg": 0.0,
            "bbox_wgs84": bounds,
            "warnings": warnings,
        },
    }


def _json_safe_row(row_dict: dict[str, Any]) -> dict[str, Any]:
    cleaned: dict[str, Any] = {}
    for k, v in row_dict.items():
        if v is None:
            cleaned[str(k)] = None
        elif hasattr(v, "isoformat"):
            cleaned[str(k)] = v.isoformat()
        elif isinstance(v, (bytes, bytearray)):
            cleaned[str(k)] = f"<{len(v)} bytes>"
        else:
            cleaned[str(k)] = _clean_scalar(v)
    return cleaned


class SpatialService:
    """Stateless-disk, cached viewport vector/raster engine powered by pyogrio & rasterio."""

    def __init__(self) -> None:
        self._lock = RLock()
        self._inflight: dict[str, list[Any]] = {}
        self._raster_data_cache: OrderedDict[str, tuple[int, dict[str, Any]]] = OrderedDict()
        self._raster_data_cache_bytes = 0
        self._raster_cache: OrderedDict[str, tuple[int, dict[str, Any]]] = OrderedDict()
        self._raster_cache_bytes = 0

    def _lru_get(self, cache: OrderedDict[str, tuple[int, dict[str, Any]]], key: str) -> dict[str, Any] | None:
        with self._lock:
            entry = cache.get(key)
            if entry is None:
                return None
            cache.move_to_end(key)
            return entry[1]

    def _lru_put(
        self,
        cache: OrderedDict[str, tuple[int, dict[str, Any]]],
        bytes_attr: str,
        max_bytes: int,
        key: str,
        size_bytes: int,
        value: dict[str, Any],
    ) -> None:
        if size_bytes > max_bytes:
            return
        with self._lock:
            current_bytes = getattr(self, bytes_attr)
            if key in cache:
                old_sz, _ = cache.pop(key)
                current_bytes -= old_sz
            while cache and (current_bytes + size_bytes > max_bytes):
                _, (ev_sz, _) = cache.popitem(last=False)
                current_bytes -= ev_sz
            cache[key] = (size_bytes, value)
            setattr(self, bytes_attr, current_bytes + size_bytes)

    def _data_cache_get(self, key: str) -> dict[str, Any] | None:
        return self._lru_get(self._raster_data_cache, key)

    def _data_cache_put(self, key: str, size_bytes: int, value: dict[str, Any]) -> None:
        self._lru_put(self._raster_data_cache, "_raster_data_cache_bytes", RASTER_DATA_CACHE_MAX_BYTES, key, size_bytes, value)

    def _cache_get(self, key: str) -> dict[str, Any] | None:
        return self._lru_get(self._raster_cache, key)

    def _cache_put(self, key: str, size_bytes: int, value: dict[str, Any]) -> None:
        self._lru_put(self._raster_cache, "_raster_cache_bytes", RASTER_CACHE_MAX_BYTES, key, size_bytes, value)

    @contextmanager
    def _key_lock(self, key: str) -> Iterator[None]:
        with self._lock:
            entry = self._inflight.get(key)
            if entry is None:
                entry = [Lock(), 0]
                self._inflight[key] = entry
            entry[1] += 1
            lock: Lock = entry[0]
        lock.acquire()
        try:
            yield
        finally:
            lock.release()
            with self._lock:
                entry[1] -= 1
                if entry[1] <= 0 and self._inflight.get(key) is entry:
                    del self._inflight[key]

    def get_layer_meta(self, authorized_uri: str) -> dict[str, Any]:
        file_path, _layer = _split_uri(authorized_uri)
        ext = file_path.suffix.lower()
        if ext == ".csv":
            return _inspect_csv(file_path)
        if ext in {".tif", ".tiff", ".img", ".vrt", ".asc", ".nc"}:
            info = _inspect_raster_rasterio(authorized_uri)
            if info.get("kind") == "raster":
                info["bbox_wgs84"] = _to_wgs84_bounds(info.get("crs"), info.get("extent", []))
                warnings: list[str] = []
                if not info.get("crs"):
                    warnings.append("missing_crs")
                if info.get("extent") and info["bbox_wgs84"] is None:
                    warnings.append("invalid_bounds")
                info["warnings"] = warnings
            return info

        info = _inspect_vector_pyogrio(authorized_uri)
        if info.get("kind") == "container":
            for layer_entry in info.get("layers", []):
                try:
                    sub_meta = _inspect_vector_pyogrio(layer_entry["source"])
                    layer_entry["feature_count"] = sub_meta.get("feature_count")
                    layer_entry["crs"] = sub_meta.get("crs")
                    layer_entry["bbox_wgs84"] = _to_wgs84_bounds(sub_meta.get("crs"), sub_meta.get("extent", []))
                except Exception:
                    pass
            return info

        feature_count = int(info.get("feature_count") or 0)
        info["bbox_wgs84"] = None if feature_count == 0 else _to_wgs84_bounds(info.get("crs"), info.get("extent", []))
        vec_warnings: list[str] = []
        if feature_count == 0:
            vec_warnings.append("empty_features")
        if not info.get("crs"):
            vec_warnings.append("missing_crs")
        if feature_count > 0 and info.get("extent") and info["bbox_wgs84"] is None:
            vec_warnings.append("invalid_bounds")
        info["warnings"] = vec_warnings
        return info

    def get_vector_geojson(
        self,
        authorized_uri: str,
        *,
        bbox: tuple[float, float, float, float] | None = None,
        zoom: float | None = None,
        max_features: int = 5000,
        simplify_tol: float | None = None,
        fields: list[str] | None = None,
        fids: list[int] | None = None,
    ) -> dict[str, Any]:
        import json
        import pyogrio
        from pyproj import CRS, Transformer

        file_path, layer_name = _split_uri(authorized_uri)
        if file_path.suffix.lower() == ".csv":
            return _read_csv_geojson(file_path, bbox=bbox, max_features=max_features, fids=fids, fields=fields)

        info = pyogrio.read_info(str(file_path), layer=layer_name)
        total_features = int(info.get("features") or 0)
        raw_crs = info.get("crs")
        src_crs = CRS.from_user_input(raw_crs) if raw_crs else None
        geom_type = str(info.get("geometry_type") or "Unknown")
        raw_fields = info.get("fields")
        all_fields = [str(f) for f in raw_fields] if raw_fields is not None else []
        use_fields = [f for f in fields if f in all_fields] if fields is not None else all_fields[:24]

        query_bbox = None
        if bbox is not None and not fids:
            if src_crs is not None and not (src_crs.is_geographic and src_crs.to_epsg() == 4326):
                tr = Transformer.from_crs("EPSG:4326", src_crs, always_xy=True)
                query_bbox = tr.transform_bounds(*bbox, densify_pts=12)
            else:
                query_bbox = bbox

        if fids:
            clean_fids = list(dict.fromkeys(int(x) for x in fids))[:200]
            try:
                gdf = pyogrio.read_dataframe(
                    str(file_path),
                    layer=layer_name,
                    columns=use_fields,
                    fids=clean_fids,
                    fid_as_index=True,
                )
            except Exception:
                gdf = pyogrio.read_dataframe(
                    str(file_path),
                    layer=layer_name,
                    columns=use_fields,
                    fid_as_index=True,
                )
                gdf = gdf.loc[gdf.index.isin(clean_fids)]
            else:
                if len(gdf) == 0 and total_features > 0:
                    full_gdf = pyogrio.read_dataframe(
                        str(file_path),
                        layer=layer_name,
                        columns=use_fields,
                        fid_as_index=True,
                    )
                    gdf = full_gdf.loc[full_gdf.index.isin(clean_fids)]
            truncated = False
        else:
            limit = max(100, min(int(max_features), 20000))
            read_limit = limit if (total_features > limit or query_bbox is not None) else None
            gdf = pyogrio.read_dataframe(
                str(file_path),
                layer=layer_name,
                columns=use_fields,
                bbox=query_bbox,
                max_features=read_limit + 1 if read_limit is not None else None,
                fid_as_index=True,
            )
            truncated = read_limit is not None and len(gdf) > read_limit
            if truncated:
                gdf = gdf.iloc[:read_limit]

        if gdf.crs is not None:
            if not (gdf.crs.is_geographic and gdf.crs.to_epsg() == 4326):
                gdf = gdf.to_crs("EPSG:4326")

        effective_tol = None if fids else simplify_tol
        if not fids and effective_tol is None and zoom is not None and (total_features > 1500 or len(gdf) > 1500):
            deg_per_px = 360.0 / (256.0 * (2.0 ** max(0.0, min(float(zoom), 20.0))))
            effective_tol = max(deg_per_px * 1.1, 1e-5)

        if effective_tol and effective_tol > 0 and "Point" not in geom_type:
            simplified = gdf.geometry.simplify(effective_tol, preserve_topology=True)
            gdf = gdf.assign(geometry=simplified)

        gdf = gdf[~gdf.geometry.isna() & ~gdf.geometry.is_empty].copy()
        gdf["_fid"] = gdf.index.astype(int)
        for col in list(gdf.columns):
            if col == gdf.geometry.name or col == "_fid":
                continue
            if gdf[col].dtype == object or str(gdf[col].dtype).startswith("datetime"):
                gdf[col] = gdf[col].map(lambda v: _clean_scalar(v.isoformat() if hasattr(v, "isoformat") else v))

        geojson_obj = json.loads(gdf.to_json(drop_id=True)) if len(gdf) else {"type": "FeatureCollection", "features": []}
        raw_tb = info.get("total_bounds")
        fallback_tb = [float(x) for x in raw_tb] if raw_tb is not None else []
        raw_bounds = (
            [float(x) for x in gdf.total_bounds]
            if len(gdf)
            else _to_wgs84_bounds(src_crs.to_string() if src_crs else None, fallback_tb)
        )
        bounds = raw_bounds if _is_valid_wgs84_bounds(raw_bounds) else None
        warnings: list[str] = []
        if total_features == 0:
            warnings.append("empty_features")
        if src_crs is None:
            warnings.append("missing_crs")
        if total_features > 0 and raw_bounds is not None and bounds is None:
            warnings.append("invalid_bounds")
        geojson_obj["meta"] = {
            "path": str(file_path),
            "layer": layer_name,
            "crs": src_crs.to_string() if src_crs else "",
            "geometry_type": geom_type,
            "fields": all_fields,
            "total_features": total_features,
            "returned_features": len(geojson_obj.get("features", [])),
            "truncated": bool((not fids) and (truncated or (total_features > len(gdf) and query_bbox is not None))),
            "simplified_tol_deg": float(effective_tol) if effective_tol else 0.0,
            "bbox_wgs84": bounds,
            "warnings": warnings,
        }
        return geojson_obj

    def _load_raster_preview_data(
        self,
        authorized_uri: str,
        *,
        bbox: tuple[float, float, float, float] | None,
        max_w: int,
        max_h: int,
        band: int,
    ) -> dict[str, Any]:
        import numpy as np
        import rasterio
        from rasterio.enums import Resampling
        from rasterio.transform import Affine
        from rasterio.transform import from_bounds as transform_from_bounds
        from rasterio.warp import reproject, transform_bounds
        from rasterio.windows import Window
        from rasterio.windows import bounds as window_bounds
        from rasterio.windows import from_bounds as window_from_bounds

        with rasterio.open(authorized_uri) as src:
            band_count = int(src.count)
            is_rgb = band == 0 and band_count >= 3
            is_wgs84 = src.crs is None
            if not is_wgs84:
                try:
                    is_wgs84 = src.crs.to_epsg() == 4326
                except Exception:
                    is_wgs84 = False

            full_win = Window(0, 0, src.width, src.height)

            if is_wgs84:
                ds_bounds = tuple(float(v) for v in src.bounds)
                if bbox is not None:
                    req_w = max(bbox[0], ds_bounds[0])
                    req_s = max(bbox[1], ds_bounds[1])
                    req_e = min(bbox[2], ds_bounds[2])
                    req_n = min(bbox[3], ds_bounds[3])
                    if req_w >= req_e or req_s >= req_n:
                        return {
                            "mode": "empty",
                            "arr": None,
                            "valid": None,
                            "bounds_wgs84": [round(v, 6) for v in ds_bounds],
                            "band_count": band_count,
                        }
                    win = window_from_bounds(req_w, req_s, req_e, req_n, src.transform)
                else:
                    win = full_win

                win = win.round_offsets(op="floor").round_lengths(op="ceil")
                try:
                    win = win.intersection(full_win)
                except Exception:
                    return {
                        "mode": "empty",
                        "arr": None,
                        "valid": None,
                        "bounds_wgs84": [round(v, 6) for v in ds_bounds],
                        "band_count": band_count,
                    }
                win_w = max(1, int(win.width))
                win_h = max(1, int(win.height))
                exact_bounds = [round(float(v), 6) for v in window_bounds(win, src.transform)]
                scale = min(max_w / win_w, max_h / win_h, 1.0)
                out_w = max(2, int(round(win_w * scale)))
                out_h = max(2, int(round(win_h * scale)))

                if is_rgb:
                    raw = src.read(
                        [1, 2, 3],
                        window=win,
                        out_shape=(3, out_h, out_w),
                        masked=True,
                        resampling=Resampling.nearest,
                    )
                    arr = np.asarray(raw.data, dtype=np.float32)
                    mask = np.any(np.ma.getmaskarray(raw) | ~np.isfinite(arr), axis=0)
                    return {
                        "mode": "rgb",
                        "arr": arr,
                        "valid": ~mask,
                        "bounds_wgs84": exact_bounds,
                        "band_count": band_count,
                    }

                b_idx = max(1, min(int(band), band_count))
                raw = src.read(
                    b_idx,
                    window=win,
                    out_shape=(out_h, out_w),
                    masked=True,
                    resampling=Resampling.nearest,
                )
                arr = np.asarray(raw.data, dtype=np.float32)
                mask = np.ma.getmaskarray(raw) | ~np.isfinite(arr)
                return {
                    "mode": "single",
                    "arr": arr,
                    "valid": ~mask,
                    "bounds_wgs84": exact_bounds,
                    "band_count": band_count,
                }

            # Projected / non-EPSG:4326 CRS: downsample directly from src first, then reproject in memory.
            src_bounds_wgs84 = tuple(float(v) for v in transform_bounds(src.crs, "EPSG:4326", *src.bounds, densify_pts=21))
            if bbox is not None:
                req_w = max(bbox[0], src_bounds_wgs84[0])
                req_s = max(bbox[1], src_bounds_wgs84[1])
                req_e = min(bbox[2], src_bounds_wgs84[2])
                req_n = min(bbox[3], src_bounds_wgs84[3])
                if req_w >= req_e or req_s >= req_n:
                    return {
                        "mode": "empty",
                        "arr": None,
                        "valid": None,
                        "bounds_wgs84": [round(v, 6) for v in src_bounds_wgs84],
                        "band_count": band_count,
                    }
                src_req = transform_bounds("EPSG:4326", src.crs, req_w, req_s, req_e, req_n, densify_pts=21)
                src_win = window_from_bounds(*src_req, src.transform).round_offsets(op="floor").round_lengths(op="ceil")
                try:
                    src_win = src_win.intersection(full_win)
                except Exception:
                    return {
                        "mode": "empty",
                        "arr": None,
                        "valid": None,
                        "bounds_wgs84": [round(v, 6) for v in src_bounds_wgs84],
                        "band_count": band_count,
                    }
                dst_w, dst_s, dst_e, dst_n = req_w, req_s, req_e, req_n
            else:
                src_win = full_win
                dst_w, dst_s, dst_e, dst_n = src_bounds_wgs84

            sw = max(1, int(src_win.width))
            sh = max(1, int(src_win.height))
            cap_w = max_w * 1.5
            cap_h = max_h * 1.5
            read_scale = min(cap_w / sw, cap_h / sh, 1.0)
            read_w = max(2, int(round(sw * read_scale)))
            read_h = max(2, int(round(sh * read_scale)))
            sub_transform = src.window_transform(src_win) @ Affine.scale(sw / read_w, sh / read_h)

            span_w = max(dst_e - dst_w, 1e-12)
            span_h = max(dst_n - dst_s, 1e-12)
            aspect = span_w / span_h
            if aspect >= 1.0:
                out_w = max(2, min(max_w, read_w))
                out_h = max(2, min(max_h, int(round(out_w / aspect))))
            else:
                out_h = max(2, min(max_h, read_h))
                out_w = max(2, min(max_w, int(round(out_h * aspect))))

            dst_transform = transform_from_bounds(dst_w, dst_s, dst_e, dst_n, out_w, out_h)
            exact_bounds = [round(float(v), 6) for v in (dst_w, dst_s, dst_e, dst_n)]

            if is_rgb:
                raw = src.read(
                    [1, 2, 3],
                    window=src_win,
                    out_shape=(3, read_h, read_w),
                    masked=True,
                    resampling=Resampling.nearest,
                )
                src_arr = np.asarray(raw.data, dtype=np.float32)
                src_mask = np.ma.getmaskarray(raw) | ~np.isfinite(src_arr)
                src_arr = np.where(src_mask, np.nan, src_arr).astype(np.float32, copy=False)
                dst_arr = np.full((3, out_h, out_w), np.nan, dtype=np.float32)
                reproject(
                    source=src_arr,
                    destination=dst_arr,
                    src_transform=sub_transform,
                    src_crs=src.crs,
                    dst_transform=dst_transform,
                    dst_crs="EPSG:4326",
                    resampling=Resampling.nearest,
                    src_nodata=np.nan,
                    dst_nodata=np.nan,
                )
                valid = np.all(np.isfinite(dst_arr), axis=0)
                return {
                    "mode": "rgb",
                    "arr": dst_arr,
                    "valid": valid,
                    "bounds_wgs84": exact_bounds,
                    "band_count": band_count,
                }

            b_idx = max(1, min(int(band), band_count))
            raw = src.read(
                b_idx,
                window=src_win,
                out_shape=(read_h, read_w),
                masked=True,
                resampling=Resampling.nearest,
            )
            src_arr = np.asarray(raw.data, dtype=np.float32)
            src_mask = np.ma.getmaskarray(raw) | ~np.isfinite(src_arr)
            src_arr = np.where(src_mask, np.nan, src_arr).astype(np.float32, copy=False)
            dst_arr = np.full((out_h, out_w), np.nan, dtype=np.float32)
            reproject(
                source=src_arr,
                destination=dst_arr,
                src_transform=sub_transform,
                src_crs=src.crs,
                dst_transform=dst_transform,
                dst_crs="EPSG:4326",
                resampling=Resampling.nearest,
                src_nodata=np.nan,
                dst_nodata=np.nan,
            )
            valid = np.isfinite(dst_arr)
            return {
                "mode": "single",
                "arr": dst_arr,
                "valid": valid,
                "bounds_wgs84": exact_bounds,
                "band_count": band_count,
            }

    def get_raster_preview(
        self,
        authorized_uri: str,
        *,
        bbox: tuple[float, float, float, float] | None = None,
        width: int = 1024,
        height: int = 1024,
        band: int = 1,
        colormap: str = "viridis",
        p_low: float = 2.0,
        p_high: float = 98.0,
        classify_method: str | None = None,
        num_classes: int | None = None,
        vcenter: float | None = None,
    ) -> dict[str, Any]:
        import matplotlib
        import numpy as np
        from PIL import Image

        file_path, _ = _split_uri(authorized_uri)
        st = file_path.stat() if file_path.is_file() else None
        mtime_ns = st.st_mtime_ns if st else 0
        size = st.st_size if st else 0
        norm_method = (classify_method or "").strip().lower() or None
        eff_classes = max(2, min(int(num_classes), 12)) if num_classes is not None else None
        eff_vcenter = float(vcenter) if (vcenter is not None and math.isfinite(float(vcenter))) else None

        data_sig = f"{authorized_uri}|{mtime_ns}|{size}|{bbox}|{width}x{height}|{band}"
        data_key = hashlib.sha256(data_sig.encode("utf-8")).hexdigest()
        png_sig = f"{data_sig}|{colormap}|{p_low}-{p_high}|{norm_method}|{eff_classes}|{eff_vcenter}"
        cache_key = hashlib.sha256(png_sig.encode("utf-8")).hexdigest()

        if cached := self._cache_get(cache_key):
            return cached

        with self._key_lock(cache_key):
            if cached := self._cache_get(cache_key):
                return cached

            max_w = max(64, min(int(width), 1024))
            max_h = max(64, min(int(height), 1024))

            raw_entry = self._data_cache_get(data_key)
            if raw_entry is None:
                with self._key_lock(f"data:{data_key}"):
                    raw_entry = self._data_cache_get(data_key)
                    if raw_entry is None:
                        raw_entry = self._load_raster_preview_data(
                            authorized_uri,
                            bbox=bbox,
                            max_w=max_w,
                            max_h=max_h,
                            band=band,
                        )
                        if raw_entry["mode"] != "empty":
                            arr_bytes = raw_entry["arr"].nbytes if raw_entry["arr"] is not None else 0
                            valid_bytes = raw_entry["valid"].nbytes if raw_entry["valid"] is not None else 0
                            self._data_cache_put(data_key, int(arr_bytes + valid_bytes), raw_entry)

            mode = raw_entry["mode"]
            exact_bounds = raw_entry["bounds_wgs84"]
            band_count = raw_entry["band_count"]

            if mode == "empty":
                blank = io.BytesIO()
                Image.new("RGBA", (2, 2), (0, 0, 0, 0)).save(blank, format="PNG", compress_level=1)
                return {
                    "png_bytes": blank.getvalue(),
                    "bounds_wgs84": exact_bounds,
                    "band": band,
                    "band_count": band_count,
                    "stats": {"min": None, "max": None, "vmin": None, "vmax": None},
                }

            arr = raw_entry["arr"]
            valid = raw_entry["valid"]

            def _percentiles(values: np.ndarray) -> tuple[float, float]:
                if values.size > 100_000:
                    step = max(1, values.size // 100_000)
                    sample = values[::step]
                else:
                    sample = values
                lo_v, hi_v = np.percentile(sample, [p_low, p_high])
                return float(lo_v), float(hi_v)

            if mode == "rgb":
                out_h, out_w = valid.shape
                rgb_u8 = np.zeros((out_h, out_w, 4), dtype=np.uint8)
                for idx in range(3):
                    ch = arr[idx]
                    vals = ch[valid]
                    if vals.size:
                        lo, hi = _percentiles(vals)
                        if hi <= lo:
                            hi = lo + 1.0
                        scaled = np.clip((ch - lo) / (hi - lo), 0.0, 1.0) * 255.0
                        rgb_u8[:, :, idx] = np.where(valid, scaled.astype(np.uint8), 0)
                rgb_u8[:, :, 3] = np.where(valid, 255, 0).astype(np.uint8)
                stats = {"min": None, "max": None, "vmin": None, "vmax": None, "mode": "rgb"}
                rgba_u8 = rgb_u8
            else:
                out_h, out_w = valid.shape
                raw_vals = arr[valid]
                if raw_vals.size == 0:
                    rgba_u8 = np.zeros((out_h, out_w, 4), dtype=np.uint8)
                    stats = {"min": None, "max": None, "vmin": None, "vmax": None, "mode": "single"}
                else:
                    dmin = float(np.min(raw_vals))
                    dmax = float(np.max(raw_vals))
                    from matplotlib import colors as mcolors
                    from gis_agent.integrations.plotting.palettes import (
                        DIVERGING_PALETTES,
                        QUALITATIVE_PALETTES,
                        get_scientific_cmap,
                        parse_custom_colormap,
                    )

                    def _resolve_any_cmap(name: str):
                        rev = name.endswith("_r") and len(name) > 2
                        base = name[:-2] if rev else name
                        if parse_custom_colormap(name) is not None:
                            return get_scientific_cmap("sequential", name), False, base
                        if base in QUALITATIVE_PALETTES:
                            cols = list(QUALITATIVE_PALETTES[base])
                            if rev:
                                cols = list(reversed(cols))
                            return mcolors.ListedColormap(cols, name=name), True, base
                        if name in matplotlib.colormaps:
                            return matplotlib.colormaps[name], False, base
                        if base in matplotlib.colormaps:
                            c = matplotlib.colormaps[base]
                            return (c.reversed() if rev and hasattr(c, "reversed") else c), False, base
                        try:
                            kind_p = "diverging" if base in DIVERGING_PALETTES else "sequential"
                            return get_scientific_cmap(kind_p, base, reverse=rev), False, base
                        except Exception:
                            c = matplotlib.colormaps["viridis"]
                            return (c.reversed() if rev and hasattr(c, "reversed") else c), False, base

                    cmap, is_qualitative, base_cmap_name = _resolve_any_cmap(colormap)
                    active_method = norm_method
                    if active_method is None:
                        active_method = "auto_discrete" if is_qualitative else "continuous"
                    if active_method == "continuous" and is_qualitative:
                        # Respect explicit continuous choice only if not qualitative; qualitative stays discrete
                        active_method = "auto_discrete"

                    rgba = np.zeros((out_h, out_w, 4), dtype=np.float32)

                    if active_method in {"unique", "auto_discrete"}:
                        colors_list = (
                            list(cmap.colors)
                            if is_qualitative
                            else [mcolors.to_hex(c) for c in cmap(np.linspace(0.0, 1.0, eff_classes or 8))]
                        )
                        n_colors = len(colors_list)
                        palette_rgba = np.asarray([mcolors.to_rgba(c) for c in colors_list], dtype=np.float32)

                        sample_vals = (
                            raw_vals[:: max(1, raw_vals.size // 100_000)]
                            if raw_vals.size > 100_000
                            else raw_vals
                        )
                        is_int_like = bool(np.all(np.abs(sample_vals - np.rint(sample_vals)) < 1e-4))
                        uniq_vals: np.ndarray | None = None
                        if is_int_like and bool(np.all(np.abs(raw_vals - np.rint(raw_vals)) < 1e-4)):
                            cand_uniq = np.unique(np.rint(raw_vals))
                            if 1 <= cand_uniq.size <= 64:
                                uniq_vals = np.sort(cand_uniq)

                        if uniq_vals is not None:
                            class_idx = np.searchsorted(uniq_vals, np.rint(raw_vals)) % n_colors
                            rgba[valid] = palette_rgba[class_idx]
                            stats = {
                                "min": round(dmin, 6),
                                "max": round(dmax, 6),
                                "vmin": round(dmin, 6),
                                "vmax": round(dmax, 6),
                                "mode": "discrete",
                                "classify_method": "unique",
                                "class_count": int(uniq_vals.size),
                                "classes": [int(v) for v in uniq_vals],
                            }
                        else:
                            lo, hi = _percentiles(raw_vals)
                            if not math.isfinite(hi - lo) or hi <= lo:
                                lo, hi = dmin, dmax
                            span = (hi - lo) if hi > lo else 1.0
                            norm_valid = np.clip((raw_vals - lo) / span, 0.0, 1.0)
                            bins = np.minimum(n_colors - 1, (norm_valid * n_colors).astype(np.int32))
                            rgba[valid] = palette_rgba[bins]
                            stats = {
                                "min": round(dmin, 6),
                                "max": round(dmax, 6),
                                "vmin": round(lo, 6),
                                "vmax": round(hi, 6),
                                "mode": "discrete_binned",
                                "classify_method": "equal_interval",
                                "class_count": int(n_colors),
                            }
                        rgba[:, :, 3] = np.where(valid, 1.0, 0.0)
                        rgba_u8 = np.clip(rgba * 255.0, 0, 255).astype(np.uint8)
                    elif active_method in {"jenks", "quantile", "equal_interval", "stddev"}:
                        k_cls = eff_classes or (len(cmap.colors) if is_qualitative else 5)
                        # Bound interactive raster work independently from full-column vector stats.
                        sample = raw_vals[::max(1, raw_vals.size // 4000)]
                        if sample.size != raw_vals.size:
                            sample = np.append(sample, (dmin, dmax))
                        edges = _compute_classification_breaks(sample, active_method, k_cls)
                        actual_k = max(1, len(edges) - 1)
                        if is_qualitative:
                            q_cols = list(cmap.colors)
                            cls_rgba = np.asarray(
                                [mcolors.to_rgba(q_cols[i % len(q_cols)]) for i in range(actual_k)],
                                dtype=np.float32,
                            )
                        else:
                            cls_rgba = np.asarray(cmap(np.linspace(0.0, 1.0, actual_k)), dtype=np.float32)
                        inner_edges = np.asarray(edges[1:-1], dtype=np.float64)
                        if inner_edges.size > 0:
                            cls_idx = np.clip(np.digitize(raw_vals, inner_edges, right=False), 0, actual_k - 1)
                        else:
                            cls_idx = np.zeros(raw_vals.shape, dtype=np.int32)
                        rgba[valid] = cls_rgba[cls_idx]
                        rgba[:, :, 3] = np.where(valid, 1.0, 0.0)
                        rgba_u8 = np.clip(rgba * 255.0, 0, 255).astype(np.uint8)
                        stats = {
                            "min": round(dmin, 6),
                            "max": round(dmax, 6),
                            "vmin": round(dmin, 6),
                            "vmax": round(dmax, 6),
                            "mode": "classified",
                            "classify_method": active_method,
                            "class_count": int(actual_k),
                            "breaks": [round(float(b), 6) for b in edges],
                        }
                    else:
                        lo, hi = _percentiles(raw_vals)
                        if not math.isfinite(hi - lo) or hi <= lo:
                            lo, hi = dmin, dmax
                        vals_safe = np.where(valid, arr, lo)
                        is_div_cmap = base_cmap_name in DIVERGING_PALETTES or base_cmap_name in {
                            "RdYlBu", "RdBu", "RdYlGn", "PiYG", "BrBG", "coolwarm", "Spectral", "bwr", "seismic", "PRGn", "PuOr",
                        }
                        if eff_vcenter is not None:
                            active_vc: float | None = eff_vcenter
                        elif is_div_cmap and lo < 0.0 < hi:
                            active_vc = 0.0
                        else:
                            active_vc = None
                        if active_vc is not None:
                            radius = max(abs(lo - active_vc), abs(hi - active_vc), 1e-12)
                            norm = np.clip((vals_safe - (active_vc - radius)) / (2.0 * radius), 0.0, 1.0)
                        else:
                            span = (hi - lo) if hi > lo else 1.0
                            norm = np.clip((vals_safe - lo) / span, 0.0, 1.0)
                        rgba = cmap(norm)
                        rgba[:, :, 3] = np.where(valid, 1.0, 0.0)
                        rgba_u8 = np.clip(rgba * 255.0, 0, 255).astype(np.uint8)
                        stats = {
                            "min": round(dmin, 6),
                            "max": round(dmax, 6),
                            "vmin": round(lo, 6),
                            "vmax": round(hi, 6),
                            "vcenter": round(active_vc, 6) if active_vc is not None else None,
                            "mode": "single",
                            "classify_method": "continuous",
                        }

            buf = io.BytesIO()
            Image.fromarray(rgba_u8, mode="RGBA").save(buf, format="PNG", compress_level=1)
            payload = {
                "png_bytes": buf.getvalue(),
                "bounds_wgs84": exact_bounds,
                "band": band,
                "band_count": band_count,
                "stats": stats,
            }
            self._cache_put(cache_key, len(payload["png_bytes"]), payload)
            return payload

    def identify(
        self,
        *,
        lon: float,
        lat: float,
        layers: list[dict[str, Any]],
        tolerance_m: float | None = None,
        zoom: float = 10.0,
    ) -> dict[str, Any]:
        import math as _math
        import numpy as np
        import pyogrio
        from pyproj import CRS, Transformer
        import rasterio
        from shapely.geometry import Point

        if tolerance_m is None:
            meters_per_px = 156543.03 * max(_math.cos(_math.radians(lat)), 0.1) / (2.0 ** max(0.0, min(zoom, 20.0)))
            tolerance_m = max(10.0, meters_per_px * 12.0)

        results: list[dict[str, Any]] = []
        for entry in layers:
            uri = str(entry["resolved_uri"])
            ltype = str(entry.get("type") or "auto")
            file_path, layer_name = _split_uri(uri)
            if ltype == "auto":
                ltype = "raster" if file_path.suffix.lower() in {".tif", ".tiff", ".img", ".vrt", ".asc"} else "vector"

            if ltype == "vector":
                info = pyogrio.read_info(str(file_path), layer=layer_name)
                raw_crs = info.get("crs")
                src_crs = CRS.from_user_input(raw_crs) if raw_crs else None
                if src_crs is not None and not (src_crs.is_geographic and src_crs.to_epsg() == 4326):
                    tr = Transformer.from_crs("EPSG:4326", src_crs, always_xy=True)
                    qx, qy = tr.transform(lon, lat)
                else:
                    qx, qy = lon, lat
                is_deg = src_crs is None or src_crs.is_geographic
                unit_factor = 1.0
                if not is_deg and src_crs is not None:
                    try:
                        unit_factor = float(src_crs.axis_info[0].unit_conversion_factor or 1.0)
                    except Exception:
                        unit_factor = 1.0
                tol_units = (tolerance_m / 111_320.0) if is_deg else (tolerance_m / max(unit_factor, 1e-9))
                q_bbox = (qx - tol_units, qy - tol_units, qx + tol_units, qy + tol_units)
                gdf = pyogrio.read_dataframe(str(file_path), layer=layer_name, bbox=q_bbox, max_features=50, fid_as_index=True)
                hits: list[dict[str, Any]] = []
                if len(gdf):
                    pt = Point(qx, qy)
                    distances = gdf.geometry.distance(pt)
                    gdf = gdf.assign(_dist=distances).sort_values("_dist")
                    for fid, row in gdf.iterrows():
                        dist = float(row["_dist"])
                        if dist <= tol_units or dist == 0.0:
                            props = {c: row[c] for c in gdf.columns if c not in {gdf.geometry.name, "_dist"}}
                            hits.append({
                                "fid": int(fid),
                                "distance": round(dist * 111_320.0 if is_deg else dist * unit_factor, 2),
                                "properties": _json_safe_row(props),
                            })
                        if len(hits) >= 5:
                            break
                results.append({"path": uri, "type": "vector", "hits": hits})
            elif ltype == "raster":
                with rasterio.open(uri) as ds:
                    if ds.crs is not None:
                        tr = Transformer.from_crs("EPSG:4326", ds.crs, always_xy=True)
                        qx, qy = tr.transform(lon, lat)
                    else:
                        qx, qy = lon, lat
                    left, bottom, right, top = ds.bounds
                    if not (left <= qx <= right and bottom <= qy <= top):
                        results.append({"path": uri, "type": "raster", "inside": False, "bands": []})
                        continue
                    sample = next(ds.sample([(qx, qy)]))
                    mask_val = 255
                    try:
                        row_i, col_i = ds.index(qx, qy)
                        if 0 <= row_i < ds.height and 0 <= col_i < ds.width:
                            from rasterio.windows import Window
                            mask_val = int(ds.read_masks(1, window=Window(col_i, row_i, 1, 1))[0, 0])
                    except Exception:
                        mask_val = 255
                    band_hits: list[dict[str, Any]] = []
                    for idx in range(1, ds.count + 1):
                        raw_v = float(sample[idx - 1])
                        nodata = ds.nodatavals[idx - 1]
                        is_nd = (mask_val == 0) or (not math.isfinite(raw_v)) or (nodata is not None and math.isclose(raw_v, float(nodata), rel_tol=1e-7, abs_tol=1e-12))
                        scale = float(ds.scales[idx - 1]) if ds.scales else 1.0
                        offset = float(ds.offsets[idx - 1]) if ds.offsets else 0.0
                        phys = None if is_nd else (raw_v * scale + offset)
                        band_hits.append({
                            "band": idx,
                            "raw_value": None if is_nd else _clean_scalar(raw_v),
                            "physical_value": None if phys is None else round(float(phys), 6),
                            "unit": ds.units[idx - 1] or None,
                            "is_nodata": bool(is_nd),
                        })
                    results.append({"path": uri, "type": "raster", "inside": True, "bands": band_hits})

        return {"lon": lon, "lat": lat, "tolerance_m": round(tolerance_m, 2), "results": results}

    def get_attributes(
        self,
        authorized_uri: str,
        *,
        page: int = 1,
        page_size: int = 100,
        sort_by: str | None = None,
        order: str = "asc",
        query: str | None = None,
        stats_field: str | None = None,
        stats_only: bool = False,
        classify_method: str | None = None,
        num_classes: int | None = None,
        vcenter: float | None = None,
    ) -> dict[str, Any]:
        import numpy as np
        import pandas as pd
        import pyogrio

        file_path, layer_name = _split_uri(authorized_uri)
        truncated = False
        if stats_only:
            if not stats_field:
                raise ValueError("字段统计需要指定字段名。")
            # Symbol edits need neither geometry reprojection nor per-feature bounding boxes.
            if file_path.suffix.lower() == ".csv":
                df = _read_csv_df(file_path, columns=[stats_field])
            else:
                df = pyogrio.read_dataframe(str(file_path), layer=layer_name, columns=[stats_field], read_geometry=False)
            if stats_field not in df.columns:
                raise ValueError("统计字段不存在。")
        elif file_path.suffix.lower() == ".csv":
            df = _read_csv_df(file_path, nrows=MAX_CSV_PREVIEW_ROWS + 1)
            truncated = len(df) > MAX_CSV_PREVIEW_ROWS
            df = df.iloc[:MAX_CSV_PREVIEW_ROWS].copy()
            all_fields = [str(c) for c in df.columns]
            lon_col, lat_col = _detect_csv_lon_lat(all_fields)
            df["_fid"] = df.index.astype(int)
            if lon_col and lat_col:
                lons = pd.to_numeric(df[lon_col], errors="coerce")
                lats = pd.to_numeric(df[lat_col], errors="coerce")
                df["_bbox_wgs84"] = [
                    [round(float(x), 6), round(float(y), 6), round(float(x), 6), round(float(y), 6)]
                    if (
                        x is not None
                        and y is not None
                        and math.isfinite(float(x))
                        and math.isfinite(float(y))
                        and -180.0 <= float(x) <= 180.0
                        and -90.0 <= float(y) <= 90.0
                    )
                    else None
                    for x, y in zip(lons, lats)
                ]
            else:
                df["_bbox_wgs84"] = None
        else:
            info = pyogrio.read_info(str(file_path), layer=layer_name)
            raw_fields = info.get("fields")
            all_fields = [str(f) for f in raw_fields] if raw_fields is not None else []
            gdf = pyogrio.read_dataframe(str(file_path), layer=layer_name, fid_as_index=True)
            if gdf.crs is not None and not (gdf.crs.is_geographic and gdf.crs.to_epsg() == 4326):
                gdf = gdf.to_crs("EPSG:4326")

            df = pd.DataFrame(gdf.drop(columns=[gdf.geometry.name], errors="ignore"))
            df["_fid"] = gdf.index.astype(int)
            if len(gdf) and gdf.geometry.name in gdf.columns:
                b = gdf.geometry.bounds
                df["_bbox_wgs84"] = [
                    [round(float(r.minx), 6), round(float(r.miny), 6), round(float(r.maxx), 6), round(float(r.maxy), 6)]
                    if all(math.isfinite(x) for x in (r.minx, r.miny, r.maxx, r.maxy))
                    else None
                    for r in b.itertuples(index=False)
                ]
            else:
                df["_bbox_wgs84"] = None

        stats_summary: dict[str, Any] | None = None
        if stats_field and stats_field in df.columns:
            raw_col = _read_csv_df(file_path, columns=[stats_field])[stats_field] if truncated else df[stats_field]
            non_null = raw_col.dropna()
            num_series = pd.to_numeric(raw_col, errors="coerce").dropna()
            num_series = num_series[np.isfinite(num_series)]
            # Treat column as numeric when at least 80% of non-null values parse as finite numbers
            is_numeric = bool(len(non_null) > 0 and (len(num_series) / len(non_null)) >= 0.8)
            field_type = "numeric" if is_numeric else "categorical"
            req_method = (classify_method or "").strip().lower() or None
            eff_k = max(3, min(int(num_classes), 10)) if num_classes is not None else 5

            if req_method == "unique":
                str_vals = non_null.astype(str)
                vc = str_vals.value_counts()
                top_vc = vc.iloc[:32]
                other_count = int(vc.iloc[32:].sum()) if len(vc) > 32 else 0
                cats = [str(k) for k in top_vc.index.tolist()]
                if is_numeric:
                    try:
                        cats_sorted = sorted(cats, key=lambda x: float(x))
                    except ValueError:
                        cats_sorted = sorted(cats)
                else:
                    cats_sorted = sorted(cats)
                stats_summary = {
                    "field": stats_field,
                    "field_type": field_type,
                    "classify_method": "unique",
                    "count": int(len(non_null)),
                    "categories": cats_sorted,
                    "category_counts": [{"value": str(k), "count": int(v)} for k, v in top_vc.items()],
                    "other_count": other_count,
                    "total_unique": int(len(vc)),
                }
                if len(num_series):
                    vals = num_series.to_numpy(dtype=float)
                    stats_summary["min"] = float(vals.min())
                    stats_summary["max"] = float(vals.max())
            elif len(num_series):
                vals = num_series.to_numpy(dtype=float)
                vmin, vmax = float(vals.min()), float(vals.max())
                active_method = req_method if req_method in {"jenks", "quantile", "equal_interval", "stddev", "geometric"} else "quantile"
                chosen_breaks = _compute_classification_breaks(vals, active_method, eff_k)
                q_breaks = _compute_classification_breaks(vals, "quantile", eff_k)
                eq_breaks = _compute_classification_breaks(vals, "equal_interval", eff_k)
                hist_counts, hist_edges = np.histogram(vals, bins=12)
                stats_summary = {
                    "field": stats_field,
                    "field_type": field_type,
                    "classify_method": active_method,
                    "num_classes": eff_k,
                    "count": int(len(vals)),
                    "min": vmin,
                    "max": vmax,
                    "mean": float(vals.mean()),
                    "median": float(np.median(vals)),
                    "breaks": chosen_breaks,
                    "quantile_breaks": q_breaks,
                    "equal_interval_breaks": eq_breaks,
                    "histogram": [
                        {"start": float(hist_edges[i]), "end": float(hist_edges[i + 1]), "count": int(hist_counts[i])}
                        for i in range(len(hist_counts))
                    ],
                }
            else:
                str_vals = non_null.astype(str)
                vc = str_vals.value_counts()
                top_vc = vc.iloc[:32]
                stats_summary = {
                    "field": stats_field,
                    "field_type": "categorical",
                    "classify_method": "unique",
                    "count": int(len(non_null)),
                    "categories": sorted(str(k) for k in top_vc.index.tolist()),
                    "category_counts": [{"value": str(k), "count": int(v)} for k, v in top_vc.items()],
                    "other_count": int(vc.iloc[32:].sum()) if len(vc) > 32 else 0,
                    "total_unique": int(len(vc)),
                }

        if stats_only:
            return {"stats": stats_summary}

        if query and query.strip():
            q = query.strip().lower()
            text_cols = [c for c in all_fields if c in df.columns]
            if text_cols:
                mask = df[text_cols].astype(str).apply(lambda col: col.str.lower().str.contains(q, regex=False)).any(axis=1)
                df = df[mask]

        if sort_by and sort_by in df.columns:
            df = df.sort_values(by=sort_by, ascending=(order.lower() != "desc"), kind="mergesort")

        total = int(len(df))
        page = max(1, int(page))
        page_size = max(10, min(int(page_size), 500))
        start = (page - 1) * page_size
        slice_df = df.iloc[start : start + page_size]

        rows: list[dict[str, Any]] = []
        for rec in slice_df.to_dict(orient="records"):
            bbox_val = rec.pop("_bbox_wgs84", None)
            fid_val = int(rec.pop("_fid"))
            safe = _json_safe_row(rec)
            safe["_fid"] = fid_val
            safe["_bbox_wgs84"] = bbox_val
            rows.append(safe)

        return {
            "fields": all_fields,
            "page": page,
            "page_size": page_size,
            "total": total,
            "rows": rows,
            "truncated": truncated,
            "stats": stats_summary,
        }

    def project_cursor(self, crs: str, lon: float, lat: float) -> dict[str, Any]:
        if not (-180 <= lon <= 180 and -90 <= lat <= 90):
            raise ValueError("经纬度超出范围。")
        try:
            transformer, unit = _cursor_transform(crs.strip())
            x, y = transformer.transform(lon, lat, errcheck=True)
        except Exception as exc:
            raise ValueError("当前位置无法转换到目标坐标系。") from exc
        if not math.isfinite(x) or not math.isfinite(y):
            raise ValueError("当前位置超出投影范围。")
        return {"x": x, "y": y, "unit": unit}

    def validate_crs(
        self,
        raw_crs: str,
        *,
        lon: float | None = None,
        lat: float | None = None,
    ) -> dict[str, Any]:
        """Validate EPSG/PROJ string via pyproj.CRS.from_user_input (supports 'auto_utm')."""
        from pyproj import CRS

        cleaned = (raw_crs or "").strip()
        if not cleaned:
            raise ValueError("坐标系不能为空。")

        if cleaned.lower() == "auto_utm":
            if lon is not None and lat is not None and math.isfinite(lon) and math.isfinite(lat):
                zone = max(1, min(60, int((float(lon) + 180.0) // 6.0) + 1))
                epsg = (32600 + zone) if float(lat) >= 0.0 else (32700 + zone)
                crs_obj = CRS.from_epsg(epsg)
                return {
                    "ok": True,
                    "input": cleaned,
                    "resolved_crs": f"EPSG:{epsg}",
                    "name": crs_obj.name,
                    "is_geographic": False,
                    "is_projected": True,
                    "proj4": crs_obj.to_proj4(),
                }
            return {
                "ok": True,
                "input": cleaned,
                "resolved_crs": "auto_utm",
                "name": "自动 UTM 投影（按数据中心计算）",
                "is_geographic": False,
                "is_projected": True,
                "proj4": "",
            }

        try:
            crs_obj = CRS.from_user_input(cleaned)
        except Exception as exc:
            raise ValueError(f"无效的坐标系/投影定义：{cleaned} ({exc})") from exc

        auth = crs_obj.to_authority()
        resolved = f"{auth[0]}:{auth[1]}" if auth else (crs_obj.to_proj4() or cleaned)
        return {
            "ok": True,
            "input": cleaned,
            "resolved_crs": resolved,
            "name": crs_obj.name,
            "is_geographic": bool(crs_obj.is_geographic),
            "is_projected": bool(crs_obj.is_projected),
            "proj4": crs_obj.to_proj4() or "",
        }

    def reproject_layer(
        self,
        authorized_uri: str,
        *,
        target_crs: str,
        output_dir: Path,
    ) -> dict[str, Any]:
        """Reproject a vector (geopandas) or raster (rasterio.warp) into a NEW file under output_dir."""
        import numpy as np
        from pyproj import CRS, Transformer

        file_path, layer_name = _split_uri(authorized_uri)
        if not file_path.is_file():
            raise FileNotFoundError(f"源图层文件不存在：{file_path}")

        meta = self.get_layer_meta(authorized_uri)
        kind = meta.get("kind")
        if kind not in {"vector", "raster"}:
            raise ValueError(f"仅支持矢量或栅格图层重投影，当前类型为：{kind}")

        # Resolve auto_utm using source layer WGS84 center when available
        bbox_wgs84 = meta.get("bbox_wgs84")
        center_lon = 0.5 * (float(bbox_wgs84[0]) + float(bbox_wgs84[2])) if isinstance(bbox_wgs84, list) and len(bbox_wgs84) == 4 else None
        center_lat = 0.5 * (float(bbox_wgs84[1]) + float(bbox_wgs84[3])) if isinstance(bbox_wgs84, list) and len(bbox_wgs84) == 4 else None
        validated = self.validate_crs(target_crs, lon=center_lon, lat=center_lat)
        if validated["resolved_crs"] == "auto_utm":
            raise ValueError("无法自动计算 UTM 分带：源图层缺少有效 WGS84 坐标范围。")
        dst_crs = CRS.from_user_input(validated["resolved_crs"])

        raw_tag = validated["resolved_crs"].replace(":", "_").replace("+", "").replace(" ", "_").replace("=", "")
        slug_tag = "".join(ch for ch in raw_tag if ch.isalnum() or ch in {"_", "-"})[:28] or "reproj"
        output_dir.mkdir(parents=True, exist_ok=True)
        out_ext = ".tif" if kind == "raster" else (file_path.suffix.lower() if file_path.suffix.lower() in {".geojson", ".gpkg"} else ".gpkg")
        base_stem = f"{file_path.stem}_{slug_tag}"
        out_path = (output_dir / f"{base_stem}{out_ext}").resolve()
        counter = 2
        while out_path.exists() or out_path == file_path.resolve():
            out_path = (output_dir / f"{base_stem}_{counter}{out_ext}").resolve()
            counter += 1

        if kind == "vector":
            import geopandas as gpd

            gdf = gpd.read_file(str(file_path), layer=layer_name) if layer_name else gpd.read_file(str(file_path))
            if gdf.crs is None:
                raise ValueError("源矢量图层缺少 CRS 定义，无法执行重投影。")
            src_crs_str = str(gdf.crs)
            reproj = gdf.to_crs(dst_crs)
            driver = "GeoJSON" if out_ext == ".geojson" else "GPKG"
            reproj.to_file(str(out_path), driver=driver)
        else:
            import rasterio
            from rasterio.warp import Resampling, calculate_default_transform, reproject

            with rasterio.open(str(file_path)) as src:
                if src.crs is None:
                    raise ValueError("源栅格图层缺少 CRS 定义，无法执行重投影。")
                src_crs_str = str(src.crs)
                transform, width, height = calculate_default_transform(
                    src.crs, dst_crs.to_wkt(), src.width, src.height, *src.bounds
                )
                kwargs = src.meta.copy()
                kwargs.update({
                    "driver": "GTiff",
                    "crs": dst_crs.to_wkt(),
                    "transform": transform,
                    "width": width,
                    "height": height,
                })
                is_int = np.issubdtype(np.dtype(src.dtypes[0]), np.integer)
                resampling = Resampling.nearest if is_int else Resampling.bilinear
                with rasterio.open(str(out_path), "w", **kwargs) as dst:
                    for b_idx in range(1, src.count + 1):
                        reproject(
                            source=rasterio.band(src, b_idx),
                            destination=rasterio.band(dst, b_idx),
                            src_transform=src.transform,
                            src_crs=src.crs,
                            dst_transform=transform,
                            dst_crs=dst_crs.to_wkt(),
                            resampling=resampling,
                        )

        return {
            "ok": True,
            "source_path": str(file_path),
            "output_path": str(out_path),
            "kind": kind,
            "source_crs": src_crs_str,
            "target_crs": validated["resolved_crs"],
            "target_crs_name": validated["name"],
        }

    def preview_crs_projection(
        self,
        raw_crs: str,
        *,
        study_bbox_wgs84: list[float] | None = None,
    ) -> dict[str, Any]:
        """Project simplified graticules, continent/China outline, and optional study bbox into a 240x150 SVG space."""
        from collections import OrderedDict
        from pyproj import CRS, Transformer

        # Cache on service instance (max 128 entries)
        cache: OrderedDict[tuple[str, tuple[float, ...] | None], dict[str, Any]] = getattr(
            self, "_crs_preview_cache", None
        )
        if cache is None:
            cache = OrderedDict()
            self._crs_preview_cache = cache

        bbox_key: tuple[float, ...] | None = None
        lon_c: float | None = None
        lat_c: float | None = None
        if isinstance(study_bbox_wgs84, (list, tuple)) and len(study_bbox_wgs84) == 4:
            try:
                w, s, e, n = [float(x) for x in study_bbox_wgs84]
                if all(math.isfinite(x) for x in (w, s, e, n)) and w < e and s < n:
                    bbox_key = (round(w, 2), round(s, 2), round(e, 2), round(n, 2))
                    lon_c = 0.5 * (w + e)
                    lat_c = 0.5 * (s + n)
            except Exception:
                bbox_key = None

        cleaned = (raw_crs or "").strip()
        cache_key = (cleaned.lower(), bbox_key)
        if cache_key in cache:
            cache.move_to_end(cache_key)
            return cache[cache_key]

        validated = self.validate_crs(cleaned, lon=lon_c, lat=lat_c)
        resolved = validated["resolved_crs"]
        if resolved == "auto_utm":
            # Default preview to UTM 48N (China center ~105E, 32N) when no study bbox
            resolved = "EPSG:32648"
        dst_crs = CRS.from_user_input(resolved)
        proj4_lower = (dst_crs.to_proj4() or "").lower()
        name_lower = (dst_crs.name or "").lower()

        # Determine distortion hint
        if dst_crs.is_geographic:
            distortion_hint = "地理经纬度 · 面积有畸变"
        elif any(k in proj4_lower or k in name_lower for k in ("+proj=aea", "+proj=laea", "+proj=eqearth", "+proj=moll", "albers", "equal area", "equal earth", "mollweide")):
            distortion_hint = "等积 · 面积准确"
        elif any(k in proj4_lower or k in name_lower for k in ("+proj=lcc", "+proj=merc", "+proj=stere", "lambert conformal", "mercator", "stereographic")):
            distortion_hint = "正形 · 形状准确"
        elif "+proj=utm" in proj4_lower or "+proj=tmerc" in proj4_lower or "gauss-kruger" in name_lower:
            distortion_hint = "局部高精度 · 适合小区域量算"
        elif "+proj=aeqd" in proj4_lower:
            distortion_hint = "等距方位 · 中心距离准确"
        elif any(k in proj4_lower or k in name_lower for k in ("+proj=robin", "+proj=wintri", "robinson", "winkel")):
            distortion_hint = "折中均衡 · 适合世界专题图"
        else:
            distortion_hint = "自定义投影 · 请核对量算要求"

        # Determine scope: polar / global / regional
        is_north_polar = "3413" in resolved or ("lat_0=90" in proj4_lower)
        is_south_polar = "3031" in resolved or ("lat_0=-90" in proj4_lower)
        is_china_regional = any(k in resolved.lower() for k in ("4534", "4537", "4540", "4544", "4547", "4548", "4549", "4551", "4496", "4498", "4500")) or (
            any(k in proj4_lower for k in ("+proj=aea", "+proj=lcc")) and ("lon_0=105" in proj4_lower or "lon_0=90" in proj4_lower)
        )
        is_utm = "+proj=utm" in proj4_lower or resolved.startswith("EPSG:326") or resolved.startswith("EPSG:327")

        # Build graticules in WGS84 lon/lat
        graticule_lines: list[list[tuple[float, float]]] = []
        if is_north_polar:
            lon_min, lon_max, lat_min, lat_max, step = -180, 180, 45, 90, 30
            lat_vals = [45, 60, 75]
            lon_vals = list(range(-180, 180, 30))
        elif is_south_polar:
            lon_min, lon_max, lat_min, lat_max, step = -180, 180, -90, -45, 30
            lat_vals = [-45, -60, -75]
            lon_vals = list(range(-180, 180, 30))
        elif is_china_regional:
            lon_min, lon_max, lat_min, lat_max, step = 70, 138, 15, 55, 10
            if bbox_key is not None:
                bw, bs, be, bn = bbox_key
                lon_min = max(-180.0, min(lon_min, bw - 3.0))
                lon_max = min(180.0, max(lon_max, be + 3.0))
                lat_min = max(-85.0, min(lat_min, bs - 3.0))
                lat_max = min(85.0, max(lat_max, bn + 3.0))
            lat_vals = [round(lat_min + i * (lat_max - lat_min) / 4.0, 2) for i in range(5)]
            lon_vals = [round(lon_min + i * (lon_max - lon_min) / 6.0, 2) for i in range(7)]
        elif is_utm and bbox_key is not None:
            bw, bs, be, bn = bbox_key
            pad_x = max(2.0, (be - bw) * 0.6)
            pad_y = max(2.0, (bn - bs) * 0.6)
            lon_min, lon_max = max(-180.0, bw - pad_x), min(180.0, be + pad_x)
            lat_min, lat_max = max(-80.0, bs - pad_y), min(80.0, bn + pad_y)
            lat_vals = [round(lat_min + i * (lat_max - lat_min) / 4.0, 2) for i in range(5)]
            lon_vals = [round(lon_min + i * (lon_max - lon_min) / 4.0, 2) for i in range(5)]
        else:
            lon_min, lon_max, lat_min, lat_max, step = -180, 180, -80, 80, 30
            lat_vals = list(range(-60, 61, 30))
            lon_vals = list(range(-180, 181, 30))

        for lat in lat_vals:
            n_pts = 36
            graticule_lines.append([(lon_min + (lon_max - lon_min) * i / n_pts, lat) for i in range(n_pts + 1)])
        for lon in lon_vals:
            n_pts = 24
            graticule_lines.append([(lon, lat_min + (lat_max - lat_min) * i / n_pts) for i in range(n_pts + 1)])

        # Compact built-in simplified continent & China outline polylines (zero network)
        world_outlines: list[list[tuple[float, float]]] = [
            # Eurasia
            [(-9, 37), (-8, 43), (2, 51), (10, 56), (20, 60), (32, 70), (60, 70), (95, 74), (135, 72), (170, 65),
             (160, 55), (140, 52), (135, 42), (122, 31), (110, 20), (103, 2), (98, 16), (80, 8), (68, 24), (56, 26),
             (48, 30), (35, 32), (26, 40), (14, 42), (3, 43), (-9, 37)],
            # Africa
            [(-17, 15), (-10, 31), (10, 37), (32, 31), (42, 12), (51, 11), (40, -10), (33, -26), (18, -34),
             (12, -16), (8, 4), (-8, 5), (-17, 15)],
            # North America
            [(-166, 65), (-140, 70), (-95, 70), (-78, 62), (-55, 52), (-70, 42), (-81, 25), (-97, 25), (-90, 15),
             (-79, 9), (-86, 12), (-105, 20), (-118, 34), (-125, 49), (-140, 60), (-166, 65)],
            # South America
            [(-78, 9), (-62, 10), (-50, 1), (-35, -6), (-41, -22), (-54, -35), (-67, -54), (-74, -46), (-71, -18),
             (-81, -4), (-78, 9)],
            # Australia
            [(114, -22), (128, -14), (142, -11), (153, -26), (149, -37), (135, -35), (115, -34), (114, -22)],
            # Greenland
            [(-52, 60), (-42, 60), (-18, 70), (-22, 82), (-60, 82), (-72, 76), (-52, 60)],
            # Antarctica
            [(-180, -72), (-120, -74), (-60, -64), (0, -71), (60, -68), (120, -67), (180, -72)],
        ]
        china_outline: list[tuple[float, float]] = [
            (74, 39), (80, 44), (87, 49), (96, 43), (110, 45), (120, 52), (134, 48), (131, 42), (124, 40),
            (122, 37), (122, 31), (120, 25), (114, 22), (108, 21), (101, 22), (97, 28), (89, 28), (80, 32), (74, 39)
        ]

        selected_outlines = [china_outline] if is_china_regional else world_outlines + [china_outline]

        # Study box perimeter (densely sampled)
        study_pts: list[tuple[float, float]] | None = None
        if bbox_key is not None:
            bw, bs, be, bn = bbox_key
            n = 16
            study_pts = (
                [(bw + (be - bw) * i / n, bs) for i in range(n)]
                + [(be, bs + (bn - bs) * i / n) for i in range(n)]
                + [(be - (be - bw) * i / n, bn) for i in range(n)]
                + [(bw, bn - (bn - bs) * i / n) for i in range(n)]
                + [(bw, bs)]
            )

        transformer = Transformer.from_crs("EPSG:4326", dst_crs, always_xy=True)

        def _proj_line(pts: list[tuple[float, float]]) -> list[list[tuple[float, float]]]:
            segs: list[list[tuple[float, float]]] = []
            cur: list[tuple[float, float]] = []
            for lon, lat in pts:
                try:
                    x, y = transformer.transform(lon, lat)
                    if math.isfinite(x) and math.isfinite(y):
                        cur.append((float(x), float(y)))
                    elif len(cur) >= 2:
                        segs.append(cur)
                        cur = []
                except Exception:
                    if len(cur) >= 2:
                        segs.append(cur)
                    cur = []
            if len(cur) >= 2:
                segs.append(cur)
            return segs

        grat_proj = [seg for line in graticule_lines for seg in _proj_line(line)]
        out_proj = [seg for line in selected_outlines for seg in _proj_line(line)]
        study_proj = _proj_line(study_pts) if study_pts else []

        # Collect bounds from graticules (and study box if present) so outliers don't flatten view
        bounds_pts = [p for seg in (grat_proj + study_proj) for p in seg]
        if not bounds_pts:
            bounds_pts = [p for seg in out_proj for p in seg]
        if not bounds_pts:
            raise ValueError(f"无法将参考几何投影至：{resolved}")

        xs = [p[0] for p in bounds_pts]
        ys = [p[1] for p in bounds_pts]
        min_x, max_x = min(xs), max(xs)
        min_y, max_y = min(ys), max(ys)
        span_x = max(1e-9, max_x - min_x)
        span_y = max(1e-9, max_y - min_y)

        W, H, PAD = 240.0, 150.0, 10.0
        scale = min((W - 2 * PAD) / span_x, (H - 2 * PAD) / span_y)
        off_x = PAD + ((W - 2 * PAD) - span_x * scale) * 0.5
        off_y = PAD + ((H - 2 * PAD) - span_y * scale) * 0.5

        def _fmt_seg(seg: list[tuple[float, float]]) -> str:
            out: list[str] = []
            for x, y in seg:
                sx = off_x + (x - min_x) * scale
                sy = H - (off_y + (y - min_y) * scale)
                if -20 <= sx <= W + 20 and -20 <= sy <= H + 20:
                    out.append(f"{sx:.1f},{sy:.1f}")
            return " ".join(out)

        graticules_svg = [s for s in (_fmt_seg(seg) for seg in grat_proj) if " " in s]
        outline_svg = [s for s in (_fmt_seg(seg) for seg in out_proj) if " " in s]
        study_svg = next((s for s in (_fmt_seg(seg) for seg in study_proj) if " " in s), None)

        result = {
            "ok": True,
            "resolved_crs": resolved,
            "name": validated["name"],
            "width": 240,
            "height": 150,
            "graticules": graticules_svg,
            "outline": outline_svg,
            "study_box": study_svg,
            "distortion_hint": distortion_hint,
        }
        cache[cache_key] = result
        while len(cache) > 128:
            cache.popitem(last=False)
        return result

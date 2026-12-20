"""Unified deterministic GIS data discovery, download, caching, and pre-flight validation."""
from __future__ import annotations

import difflib
from functools import partial
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
from typing import Any
from urllib.parse import urlparse, urlunparse

import geopandas as gpd
import numpy as np
import pyogrio
import pyproj
import rasterio
from rasterio.merge import merge as rasterio_merge
from rasterio.windows import from_bounds
import requests
from shapely.geometry import LineString, Point, box

from gis_agent.tools.base import Tool


def _ensure_proj_data() -> str:
    """Force PROJ_DATA / PROJ_LIB to pyproj/rasterio's modern proj.db (avoids PostGIS PROJ conflicts)."""
    proj_dir = ""
    try:
        cand = Path(pyproj.datadir.get_data_dir())
        if (cand / "proj.db").is_file():
            proj_dir = str(cand)
    except Exception:
        proj_dir = ""
    if not proj_dir:
        cand_rio = Path(rasterio.__file__).resolve().parent / "proj_data"
        if (cand_rio / "proj.db").is_file():
            proj_dir = str(cand_rio)
    if proj_dir:
        os.environ["PROJ_DATA"] = proj_dir
        os.environ["PROJ_LIB"] = proj_dir
        try:
            pyproj.datadir.set_data_dir(proj_dir)
        except Exception:
            pass
    return proj_dir


_ensure_proj_data()

SUPPORTED_DATASETS = (
    "boundary",
    "china_full",
    "world_admin0",
    "coastline",
    "osm_roads",
    "osm_poi",
    "dem",
)

CHINA_NATIONAL_ALIASES = {
    "中国",
    "全国",
    "中华人民共和国",
    "中国全图",
    "china",
    "prc",
    "cn",
    "chn",
}

WORLD_ALIASES = {
    "世界",
    "全球",
    "世界地图",
    "world",
    "global",
    "earth",
    "all",
}

# 英文/拼音省级别名 -> 6 位国标 adcode（中文省名与简称直接从 china_standard.gpkg 动态读取）
PROVINCE_EN_ALIASES: dict[str, str] = {
    "beijing": "110000",
    "tianjin": "120000",
    "hebei": "130000",
    "shanxi": "140000",
    "inner mongolia": "150000",
    "neimenggu": "150000",
    "liaoning": "210000",
    "jilin": "220000",
    "heilongjiang": "230000",
    "shanghai": "310000",
    "jiangsu": "320000",
    "zhejiang": "330000",
    "anhui": "340000",
    "fujian": "350000",
    "jiangxi": "360000",
    "shandong": "370000",
    "henan": "410000",
    "hubei": "420000",
    "hunan": "430000",
    "guangdong": "440000",
    "guangxi": "450000",
    "hainan": "460000",
    "chongqing": "500000",
    "sichuan": "510000",
    "guizhou": "520000",
    "yunnan": "530000",
    "tibet": "540000",
    "xizang": "540000",
    "shaanxi": "610000",
    "gansu": "620000",
    "qinghai": "630000",
    "ningxia": "640000",
    "xinjiang": "650000",
    "taiwan": "710000",
    "hong kong": "810000",
    "hongkong": "810000",
    "macau": "820000",
    "macao": "820000",
}

# 常用地级市 adcode 速查表（免额外请求直接定位；其余地市可通过所在省 full GeoJSON 动态钻取）
COMMON_CN_CITIES: dict[str, tuple[str, str]] = {
    "南京": ("320100", "南京市"),
    "南京市": ("320100", "南京市"),
    "nanjing": ("320100", "南京市"),
    "无锡": ("320200", "无锡市"),
    "无锡市": ("320200", "无锡市"),
    "wuxi": ("320200", "无锡市"),
    "徐州": ("320300", "徐州市"),
    "徐州市": ("320300", "徐州市"),
    "常州": ("320400", "常州市"),
    "常州市": ("320400", "常州市"),
    "苏州": ("320500", "苏州市"),
    "苏州市": ("320500", "苏州市"),
    "suzhou": ("320500", "苏州市"),
    "南通": ("320600", "南通市"),
    "南通市": ("320600", "南通市"),
    "连云港": ("320700", "连云港市"),
    "连云港市": ("320700", "连云港市"),
    "淮安": ("320800", "淮安市"),
    "淮安市": ("320800", "淮安市"),
    "盐城": ("320900", "盐城市"),
    "盐城市": ("320900", "盐城市"),
    "扬州": ("321000", "扬州市"),
    "扬州市": ("321000", "扬州市"),
    "镇江": ("321100", "镇江市"),
    "镇江市": ("321100", "镇江市"),
    "泰州": ("321200", "泰州市"),
    "泰州市": ("321200", "泰州市"),
    "宿迁": ("321300", "宿迁市"),
    "宿迁市": ("321300", "宿迁市"),
    "杭州": ("330100", "杭州市"),
    "杭州市": ("330100", "杭州市"),
    "hangzhou": ("330100", "杭州市"),
    "宁波": ("330200", "宁波市"),
    "宁波市": ("330200", "宁波市"),
    "温州": ("330300", "温州市"),
    "温州市": ("330300", "温州市"),
    "合肥": ("340100", "合肥市"),
    "合肥市": ("340100", "合肥市"),
    "福州": ("350100", "福州市"),
    "福州市": ("350100", "福州市"),
    "厦门": ("350200", "厦门市"),
    "厦门市": ("350200", "厦门市"),
    "南昌": ("360100", "南昌市"),
    "南昌市": ("360100", "南昌市"),
    "济南": ("370100", "济南市"),
    "济南市": ("370100", "济南市"),
    "青岛": ("370200", "青岛市"),
    "青岛市": ("370200", "青岛市"),
    "郑州": ("410100", "郑州市"),
    "郑州市": ("410100", "郑州市"),
    "武汉": ("420100", "武汉市"),
    "武汉市": ("420100", "武汉市"),
    "wuhan": ("420100", "武汉市"),
    "长沙": ("430100", "长沙市"),
    "长沙市": ("430100", "长沙市"),
    "广州": ("440100", "广州市"),
    "广州市": ("440100", "广州市"),
    "guangzhou": ("440100", "广州市"),
    "深圳": ("440300", "深圳市"),
    "深圳市": ("440300", "深圳市"),
    "shenzhen": ("440300", "深圳市"),
    "珠海": ("440400", "珠海市"),
    "珠海市": ("440400", "珠海市"),
    "佛山": ("440600", "佛山市"),
    "佛山市": ("440600", "佛山市"),
    "东莞": ("441900", "东莞市"),
    "东莞市": ("441900", "东莞市"),
    "南宁": ("450100", "南宁市"),
    "南宁市": ("450100", "南宁市"),
    "海口": ("460100", "海口市"),
    "海口市": ("460100", "海口市"),
    "成都": ("510100", "成都市"),
    "成都市": ("510100", "成都市"),
    "chengdu": ("510100", "成都市"),
    "贵阳": ("520100", "贵阳市"),
    "贵阳市": ("520100", "贵阳市"),
    "昆明": ("530100", "昆明市"),
    "昆明市": ("530100", "昆明市"),
    "拉萨": ("540100", "拉萨市"),
    "拉萨市": ("540100", "拉萨市"),
    "西安": ("610100", "西安市"),
    "西安市": ("610100", "西安市"),
    "xian": ("610100", "西安市"),
    "兰州": ("620100", "兰州市"),
    "兰州市": ("620100", "兰州市"),
    "西宁": ("630100", "西宁市"),
    "西宁市": ("630100", "西宁市"),
    "银川": ("640100", "银川市"),
    "银川市": ("640100", "银川市"),
    "乌鲁木齐": ("650100", "乌鲁木齐市"),
    "乌鲁木齐市": ("650100", "乌鲁木齐市"),
    "石家庄": ("130100", "石家庄市"),
    "石家庄市": ("130100", "石家庄市"),
    "太原": ("140100", "太原市"),
    "太原市": ("140100", "太原市"),
    "呼和浩特": ("150100", "呼和浩特市"),
    "呼和浩特市": ("150100", "呼和浩特市"),
    "沈阳": ("210100", "沈阳市"),
    "沈阳市": ("210100", "沈阳市"),
    "大连": ("210200", "大连市"),
    "大连市": ("210200", "大连市"),
    "长春": ("220100", "长春市"),
    "长春市": ("220100", "长春市"),
    "哈尔滨": ("230100", "哈尔滨市"),
    "哈尔滨市": ("230100", "哈尔滨市"),
}

COUNTRY_CN_ALIASES: dict[str, str] = {
    "美国": "United States of America",
    "usa": "United States of America",
    "us": "United States of America",
    "united states": "United States of America",
    "巴西": "Brazil",
    "孟加拉": "Bangladesh",
    "孟加拉国": "Bangladesh",
    "印度": "India",
    "日本": "Japan",
    "韩国": "South Korea",
    "朝鲜": "North Korea",
    "德国": "Germany",
    "法国": "France",
    "英国": "United Kingdom",
    "uk": "United Kingdom",
    "意大利": "Italy",
    "西班牙": "Spain",
    "葡萄牙": "Portugal",
    "俄罗斯": "Russia",
    "加拿大": "Canada",
    "澳大利亚": "Australia",
    "新西兰": "New Zealand",
    "墨西哥": "Mexico",
    "阿根廷": "Argentina",
    "智利": "Chile",
    "秘鲁": "Peru",
    "哥伦比亚": "Colombia",
    "南非": "South Africa",
    "埃及": "Egypt",
    "肯尼亚": "Kenya",
    "尼日利亚": "Nigeria",
    "埃塞俄比亚": "Ethiopia",
    "泰国": "Thailand",
    "越南": "Vietnam",
    "印度尼西亚": "Indonesia",
    "印尼": "Indonesia",
    "马来西亚": "Malaysia",
    "新加坡": "Singapore",
    "菲律宾": "Philippines",
    "缅甸": "Myanmar",
    "巴基斯坦": "Pakistan",
    "尼泊尔": "Nepal",
    "土耳其": "Turkey",
    "沙特阿拉伯": "Saudi Arabia",
    "阿联酋": "United Arab Emirates",
    "波兰": "Poland",
    "乌克兰": "Ukraine",
    "荷兰": "Netherlands",
    "瑞士": "Switzerland",
    "瑞典": "Sweden",
    "挪威": "Norway",
    "芬兰": "Finland",
    "丹麦": "Denmark",
}

DEFAULT_DATAV_BASE = "https://geo.datav.aliyun.com/areas_v3/bound"
DEFAULT_OVERPASS_ENDPOINTS = (
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://lz4.overpass-api.de/api/interpreter",
)
PC_STAC_SEARCH_URL = "https://planetarycomputer.microsoft.com/api/stac/v1/search"
PC_SAS_TOKEN_URL = "https://planetarycomputer.microsoft.com/api/sas/v1/token/cop-dem-glo-30"

MAX_OSM_BBOX_DEG2 = 2.25
MAX_DEM_BBOX_DEG2 = 9.0
HTTP_CONNECT_TIMEOUT = 8
HTTP_READ_TIMEOUT = 25


def _assets_root() -> Path:
    return Path(__file__).resolve().parents[1] / "assets" / "basemaps"


def _china_basemap_path() -> Path:
    return _assets_root() / "china" / "china_standard.gpkg"


def _world_basemap_path() -> Path:
    return _assets_root() / "world" / "world_context.gpkg"


def _default_cache_dir() -> Path:
    env_dir = os.environ.get("OPENGIS_DATA_CACHE", "").strip()
    if env_dir:
        return Path(env_dir)
    return Path.home() / ".opengis" / "data_cache"


def _slugify(text: str) -> str:
    cleaned = re.sub(r"[^\w\u4e00-\u9fff.-]+", "_", text.strip(), flags=re.UNICODE).strip("_")
    return cleaned[:48] or "query"


def _cache_filename(prefix: str, key_parts: tuple[Any, ...], ext: str) -> str:
    digest = hashlib.sha256("|".join(str(p) for p in key_parts).encode("utf-8")).hexdigest()[:12]
    slug = _slugify(str(key_parts[0] if key_parts else prefix))
    return f"{prefix}_{slug}_{digest}.{ext.lstrip('.')}"


def _deliver_file(cached_path: Path, output_dir: str) -> Path:
    if not output_dir or not output_dir.strip():
        return cached_path
    dest_dir = Path(output_dir).expanduser().resolve()
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest = dest_dir / cached_path.name
    if dest.resolve() != cached_path.resolve():
        shutil.copy2(cached_path, dest)
    return dest


def _inspect_vector_file(path: Path, layer: str | None = None) -> dict[str, Any]:
    if layer is not None:
        info = pyogrio.read_info(path, layer=layer)
        gdf = gpd.read_file(path, layer=layer)
    else:
        info = pyogrio.read_info(path)
        gdf = gpd.read_file(path)
    bounds = [round(float(x), 6) for x in gdf.total_bounds] if len(gdf) else None
    crs_str = str(gdf.crs) if gdf.crs is not None else str(info.get("crs") or "")
    return {
        "path": str(path),
        "layer": layer or info.get("layer_name") or path.stem,
        "crs": crs_str,
        "feature_count": int(len(gdf)),
        "columns": [c for c in gdf.columns if c != "geometry"],
        "bounds": bounds,
    }


def _inspect_raster_file(path: Path) -> dict[str, Any]:
    proj_dir = _ensure_proj_data()
    env_kwargs = {"PROJ_DATA": proj_dir} if proj_dir else {}
    with rasterio.Env(**env_kwargs):
        with rasterio.open(path) as src:
            arr = src.read(1, masked=True)
            valid = np.asarray(arr.compressed(), dtype="float64")
            valid = valid[np.isfinite(valid)]
            stats = {
                "min": round(float(valid.min()), 2),
                "max": round(float(valid.max()), 2),
                "mean": round(float(valid.mean()), 2),
            } if valid.size else {}
            return {
                "path": str(path),
                "layer": path.stem,
                "crs": str(src.crs) if src.crs else None,
                "shape": [int(src.height), int(src.width)],
                "nodata": src.nodata,
                "bounds": [round(float(x), 6) for x in src.bounds],
                "elevation_stats_m": stats,
            }


def _load_china_province_table() -> list[dict[str, str]]:
    gpkg = _china_basemap_path()
    if not gpkg.is_file():
        return []
    df = pyogrio.read_dataframe(gpkg, layer="provinces", read_geometry=False)
    rows: list[dict[str, str]] = []
    for _, row in df.iterrows():
        rows.append({
            "adcode": str(row.get("adcode", "")).strip(),
            "name": str(row.get("name", "")).strip(),
            "short_name": str(row.get("short_name", "")).strip(),
        })
    return rows


def _resolve_china_target(region: str) -> dict[str, Any] | None:
    raw = region.strip()
    low = raw.lower()
    if not raw:
        return None
    if low in CHINA_NATIONAL_ALIASES:
        return {"level": "country", "adcode": "100000", "name": "中华人民共和国"}

    if re.fullmatch(r"\d{6}", raw):
        if raw == "100000":
            return {"level": "country", "adcode": "100000", "name": "中华人民共和国"}
        level = "province" if raw.endswith("0000") else ("city" if raw.endswith("00") else "district")
        return {"level": level, "adcode": raw, "name": raw}

    provinces = _load_china_province_table()
    if low in PROVINCE_EN_ALIASES:
        code = PROVINCE_EN_ALIASES[low]
        matched = next((p for p in provinces if p["adcode"] == code), None)
        return {"level": "province", "adcode": code, "name": matched["name"] if matched else raw}

    for p in provinces:
        if raw == p["name"] or raw == p["short_name"] or raw.rstrip("省市") == p["short_name"]:
            return {"level": "province", "adcode": p["adcode"], "name": p["name"]}

    if low in COMMON_CN_CITIES:
        code, cname = COMMON_CN_CITIES[low]
        return {"level": "city", "adcode": code, "name": cname}
    if raw in COMMON_CN_CITIES:
        code, cname = COMMON_CN_CITIES[raw]
        return {"level": "city", "adcode": code, "name": cname}

    return None


def _resolve_world_country(region: str) -> tuple[str | None, list[str]]:
    gpkg = _world_basemap_path()
    if not gpkg.is_file():
        return None, []
    df = pyogrio.read_dataframe(gpkg, layer="countries", read_geometry=False)
    raw = region.strip()
    low = raw.lower()
    mapped = COUNTRY_CN_ALIASES.get(raw) or COUNTRY_CN_ALIASES.get(low) or raw
    mapped_low = mapped.lower()

    for _, row in df.iterrows():
        name = str(row.get("name", "")).strip()
        iso2 = str(row.get("iso_a2", "")).strip()
        iso3 = str(row.get("adm0_a3", "")).strip()
        if mapped_low in {name.lower(), iso2.lower(), iso3.lower()}:
            return name, []

    all_names = sorted({str(x).strip() for x in df["name"].dropna()})
    cn_candidates = sorted({p["name"] for p in _load_china_province_table()} | {v[1] for v in COMMON_CN_CITIES.values()} | set(COUNTRY_CN_ALIASES.keys()))
    suggestions = difflib.get_close_matches(raw, cn_candidates, n=3, cutoff=0.45) + difflib.get_close_matches(mapped, all_names, n=3, cutoff=0.45)
    return None, list(dict.fromkeys(suggestions))[:5]


def _parse_bbox_string(region: str) -> tuple[float, float, float, float] | None:
    text = region.strip()
    if text.lower().startswith("bbox:"):
        text = text[5:].strip()
    parts = [p.strip() for p in text.split(",")]
    if len(parts) != 4:
        return None
    try:
        min_lon, min_lat, max_lon, max_lat = (float(p) for p in parts)
    except ValueError:
        return None
    if not (-180 <= min_lon < max_lon <= 180 and -90 <= min_lat < max_lat <= 90):
        return None
    return (min_lon, min_lat, max_lon, max_lat)


def _fetch_datav_geojson(
    adcode: str,
    *,
    subdivisions: bool,
    cache_dir: Path,
    attempts: list[dict[str, Any]],
) -> tuple[Path | None, bool, str]:
    suffix = "_full" if subdivisions else ""
    cache_path = cache_dir / f"datav_{adcode}{suffix}.geojson"
    if cache_path.is_file() and cache_path.stat().st_size > 100:
        return cache_path, True, "local_cache:datav"

    datav_base = os.environ.get("OPENGIS_DATAV_BASE", DEFAULT_DATAV_BASE).rstrip("/")
    candidate_urls = [f"{datav_base}/{adcode}{suffix}.json"]
    if subdivisions:
        candidate_urls.append(f"{datav_base}/{adcode}.json")

    for url in candidate_urls:
        try:
            resp = requests.get(
                url,
                timeout=(HTTP_CONNECT_TIMEOUT, HTTP_READ_TIMEOUT),
                headers={"User-Agent": "OpenGIS-DataFetcher/1.0"},
            )
            if resp.status_code != 200:
                attempts.append({"source": "datav_aliyun", "url": url, "status": f"http_{resp.status_code}"})
                continue
            payload = resp.json()
            if not isinstance(payload, dict) or not payload.get("features"):
                attempts.append({"source": "datav_aliyun", "url": url, "status": "empty_features"})
                continue
            cache_dir.mkdir(parents=True, exist_ok=True)
            tmp_path = cache_path.with_suffix(".tmp.geojson")
            tmp_path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            gdf = gpd.read_file(tmp_path)
            if len(gdf) == 0:
                tmp_path.unlink(missing_ok=True)
                attempts.append({"source": "datav_aliyun", "url": url, "status": "empty_geodataframe"})
                continue
            if gdf.crs is None:
                gdf = gdf.set_crs("EPSG:4326")
            gdf.to_file(cache_path, driver="GeoJSON")
            tmp_path.unlink(missing_ok=True)
            attempts.append({"source": "datav_aliyun", "url": url, "status": "ok"})
            return cache_path, False, "datav_aliyun"
        except Exception as exc:
            attempts.append({"source": "datav_aliyun", "url": url, "status": f"error:{type(exc).__name__}:{exc}"})
    return None, False, ""


def _try_cnmaps_fallback(
    target: dict[str, Any],
    *,
    subdivisions: bool,
    cache_dir: Path,
    attempts: list[dict[str, Any]],
) -> tuple[Path | None, str]:
    try:
        from cnmaps import get_adm_maps  # type: ignore[import-not-found]
    except Exception:
        attempts.append({"source": "cnmaps", "status": "not_installed"})
        return None, ""

    level = "市" if subdivisions and target["level"] == "province" else ("省" if target["level"] == "province" else "市")
    try:
        kwargs: dict[str, Any] = {"level": level, "record": "all", "only_polygon": True}
        if target["level"] == "province":
            kwargs["province"] = target["name"]
        else:
            kwargs["city"] = target["name"]
        gdf = get_adm_maps(**kwargs)
        if gdf is None or len(gdf) == 0:
            attempts.append({"source": "cnmaps", "status": "empty_result"})
            return None, ""
        cache_dir.mkdir(parents=True, exist_ok=True)
        out = cache_dir / f"cnmaps_{target['adcode']}_{level}.geojson"
        gdf.to_file(out, driver="GeoJSON")
        attempts.append({"source": "cnmaps", "status": "ok"})
        return out, "cnmaps"
    except Exception as exc:
        attempts.append({"source": "cnmaps", "status": f"error:{type(exc).__name__}:{exc}"})
        return None, ""


def _fetch_china_boundary(
    target: dict[str, Any],
    *,
    subdivisions: bool,
    output_dir: str,
    cache_dir: Path,
) -> dict[str, Any]:
    attempts: list[dict[str, Any]] = []
    china_gpkg = _china_basemap_path()

    # 全国尺度或“仅取单省外框（无地市细分）”优先走随包标准中国底图，零网络秒出
    if target["level"] == "country":
        if not china_gpkg.is_file():
            return {
                "ok": False,
                "error_type": "missing_asset",
                "message": f"未找到随包中国标准底图：{china_gpkg}",
                "attempts": attempts,
            }
        delivered = _deliver_file(china_gpkg, output_dir) if output_dir else china_gpkg
        attempts.append({"source": "bundled_china_standard", "status": "ok"})
        files = [
            _inspect_vector_file(delivered, layer=lyr)
            for lyr in ("provinces", "ten_dash_line", "national_boundary")
        ]
        return {
            "ok": True,
            "dataset": "china_full",
            "region": target["name"],
            "source": "bundled_china_standard",
            "cache_hit": True,
            "china_compliant": True,
            "files": files,
            "attempts": attempts,
        }

    if target["level"] == "province" and not subdivisions and china_gpkg.is_file():
        cache_path = cache_dir / f"bundled_cn_{target['adcode']}.geojson"
        cache_hit = cache_path.is_file()
        if not cache_hit:
            gdf = gpd.read_file(china_gpkg, layer="provinces")
            sub = gdf[gdf["adcode"].astype(str) == target["adcode"]]
            if len(sub) > 0:
                cache_dir.mkdir(parents=True, exist_ok=True)
                sub.to_file(cache_path, driver="GeoJSON")
        if cache_path.is_file():
            delivered = _deliver_file(cache_path, output_dir)
            attempts.append({"source": "bundled_china_standard", "status": "ok"})
            return {
                "ok": True,
                "dataset": "boundary",
                "region": target["name"],
                "source": "bundled_china_standard",
                "cache_hit": cache_hit,
                "china_compliant": True,
                "files": [_inspect_vector_file(delivered)],
                "attempts": attempts,
            }

    # 省内设区市/区县或地级市请求：优先 DataV，再尝试可选 cnmaps；绝不回退 Natural Earth
    path, cache_hit, src_name = _fetch_datav_geojson(
        target["adcode"],
        subdivisions=subdivisions,
        cache_dir=cache_dir,
        attempts=attempts,
    )
    if path is None:
        path, src_name = _try_cnmaps_fallback(
            target,
            subdivisions=subdivisions,
            cache_dir=cache_dir,
            attempts=attempts,
        )

    if path is not None:
        delivered = _deliver_file(path, output_dir)
        return {
            "ok": True,
            "dataset": "boundary",
            "region": target["name"],
            "source": src_name,
            "cache_hit": cache_hit,
            "china_compliant": True,
            "files": [_inspect_vector_file(delivered)],
            "attempts": attempts,
        }

    return {
        "ok": False,
        "error_type": "network_unavailable",
        "region": target["name"],
        "china_compliant": True,
        "message": (
            f"无法获取中国行政区划「{target['name']}」（adcode={target['adcode']}）的细分边界，"
            "按规范禁止用国外国界底图替代。请检查网络连接后重试，或直接提供本地官方 Shapefile/GeoJSON。"
        ),
        "attempts": attempts,
    }


def _fetch_world_or_coastline(
    region: str,
    *,
    dataset: str,
    output_dir: str,
    cache_dir: Path,
) -> dict[str, Any]:
    world_gpkg = _world_basemap_path()
    attempts: list[dict[str, Any]] = []
    if not world_gpkg.is_file():
        return {
            "ok": False,
            "error_type": "missing_asset",
            "message": f"未找到随包世界底图：{world_gpkg}",
            "attempts": attempts,
        }

    is_world = region.strip().lower() in WORLD_ALIASES
    matched_name: str | None = None
    if not is_world:
        matched_name, suggestions = _resolve_world_country(region)
        if matched_name is None:
            return {
                "ok": False,
                "error_type": "region_not_found",
                "region": region,
                "suggestions": suggestions,
                "message": f"未能识别地区名称「{region}」。" + (f"你是不是想找：{', '.join(suggestions)}" if suggestions else "请使用常见国家英文/中文名或传入 bbox:min_lon,min_lat,max_lon,max_lat。"),
                "attempts": attempts,
            }

    attempts.append({"source": "bundled_world_context", "status": "ok"})
    if dataset == "world_admin0" or (dataset == "boundary" and not is_world):
        if is_world:
            delivered = _deliver_file(world_gpkg, output_dir) if output_dir else world_gpkg
            return {
                "ok": True,
                "dataset": "world_admin0",
                "region": "World",
                "source": "bundled_world_context",
                "cache_hit": True,
                "files": [_inspect_vector_file(delivered, layer="countries")],
                "attempts": attempts,
            }
        cache_path = cache_dir / _cache_filename("world_country", (matched_name,), "geojson")
        cache_hit = cache_path.is_file()
        if not cache_hit:
            gdf = gpd.read_file(world_gpkg, layer="countries")
            sub = gdf[gdf["name"] == matched_name]
            cache_dir.mkdir(parents=True, exist_ok=True)
            sub.to_file(cache_path, driver="GeoJSON")
        delivered = _deliver_file(cache_path, output_dir)
        return {
            "ok": True,
            "dataset": dataset,
            "region": matched_name,
            "source": "bundled_world_context",
            "cache_hit": cache_hit,
            "files": [_inspect_vector_file(delivered)],
            "attempts": attempts,
        }

    # coastline
    if is_world:
        delivered = _deliver_file(world_gpkg, output_dir) if output_dir else world_gpkg
        return {
            "ok": True,
            "dataset": "coastline",
            "region": "World",
            "source": "bundled_world_context",
            "cache_hit": True,
            "files": [
                _inspect_vector_file(delivered, layer="coastline"),
                _inspect_vector_file(delivered, layer="lakes"),
            ],
            "attempts": attempts,
        }

    countries = gpd.read_file(world_gpkg, layer="countries")
    sub = countries[countries["name"] == matched_name]
    minx, miny, maxx, maxy = sub.total_bounds
    pad_box = box(max(-180.0, minx - 1.5), max(-90.0, miny - 1.5), min(180.0, maxx + 1.5), min(90.0, maxy + 1.5))

    files: list[dict[str, Any]] = []
    for lyr in ("coastline", "lakes"):
        cpath = cache_dir / _cache_filename(f"{lyr}", (matched_name,), "geojson")
        if not cpath.is_file():
            lgdf = gpd.read_file(world_gpkg, layer=lyr)
            clipped = gpd.clip(lgdf, pad_box)
            cache_dir.mkdir(parents=True, exist_ok=True)
            clipped.to_file(cpath, driver="GeoJSON")
        delivered = _deliver_file(cpath, output_dir)
        files.append(_inspect_vector_file(delivered))

    return {
        "ok": True,
        "dataset": "coastline",
        "region": matched_name,
        "source": "bundled_world_context",
        "cache_hit": False,
        "files": files,
        "attempts": attempts,
    }


def _resolve_bbox_for_region(
    region: str,
    *,
    cache_dir: Path,
    attempts: list[dict[str, Any]],
) -> tuple[tuple[float, float, float, float] | None, str, dict[str, Any] | None]:
    explicit = _parse_bbox_string(region)
    if explicit is not None:
        return explicit, f"bbox:{explicit[0]},{explicit[1]},{explicit[2]},{explicit[3]}", None

    cn = _resolve_china_target(region)
    if cn is not None:
        if cn["level"] == "country":
            return (73.5, 18.0, 135.1, 53.6), cn["name"], None
        if cn["level"] == "province" and _china_basemap_path().is_file():
            gdf = gpd.read_file(_china_basemap_path(), layer="provinces")
            sub = gdf[gdf["adcode"].astype(str) == cn["adcode"]].to_crs("EPSG:4326")
            if len(sub) > 0:
                b = tuple(float(x) for x in sub.total_bounds)
                return b, cn["name"], None  # type: ignore[return-value]
        path, _, _ = _fetch_datav_geojson(cn["adcode"], subdivisions=False, cache_dir=cache_dir, attempts=attempts)
        if path is not None:
            gdf = gpd.read_file(path).to_crs("EPSG:4326")
            b = tuple(float(x) for x in gdf.total_bounds)
            return b, cn["name"], None  # type: ignore[return-value]
        return None, cn["name"], {
            "ok": False,
            "error_type": "network_unavailable",
            "region": cn["name"],
            "message": f"无法解析「{cn['name']}」的边界范围，请直接传入 bbox:min_lon,min_lat,max_lon,max_lat。",
            "attempts": attempts,
        }

    if region.strip().lower() in WORLD_ALIASES:
        return (-180.0, -90.0, 180.0, 90.0), "World", None

    matched, suggestions = _resolve_world_country(region)
    if matched is None:
        return None, region, {
            "ok": False,
            "error_type": "region_not_found",
            "region": region,
            "suggestions": suggestions,
            "message": f"未能解析区域「{region}」。" + (f"可选建议：{', '.join(suggestions)}；" if suggestions else "") + "也可直接传 bbox:min_lon,min_lat,max_lon,max_lat。",
            "attempts": attempts,
        }

    world_gpkg = _world_basemap_path()
    gdf = gpd.read_file(world_gpkg, layer="countries")
    sub = gdf[gdf["name"] == matched].to_crs("EPSG:4326")
    b = tuple(float(x) for x in sub.total_bounds)
    return b, matched, None  # type: ignore[return-value]


def _overpass_endpoints() -> list[str]:
    custom = os.environ.get("OPENGIS_OVERPASS_URL", "").strip()
    urls = [custom] if custom else []
    for u in DEFAULT_OVERPASS_ENDPOINTS:
        if u not in urls:
            urls.append(u)
    return urls


def _build_osm_filter(query_tag: str, default_key: str) -> str:
    raw = (query_tag or default_key).strip()
    if "=" in raw:
        k, v = (x.strip() for x in raw.split("=", 1))
        if "|" in v:
            return f'["{k}"~"^({v})$"]'
        return f'["{k}"="{v}"]'
    return f'["{raw}"]'


def _overpass_elements_to_gdf(elements: list[dict[str, Any]], dataset: str) -> gpd.GeoDataFrame:
    if dataset == "osm_roads":
        node_coords: dict[int, tuple[float, float]] = {}
        for el in elements:
            if el.get("type") == "node" and "lon" in el and "lat" in el:
                node_coords[int(el["id"])] = (float(el["lon"]), float(el["lat"]))
        rows: list[dict[str, Any]] = []
        for el in elements:
            if el.get("type") != "way":
                continue
            coords = [node_coords[nid] for nid in el.get("nodes", []) if nid in node_coords]
            if len(coords) < 2:
                continue
            tags = el.get("tags") or {}
            rows.append({
                "osm_id": int(el["id"]),
                "name": str(tags.get("name", "")),
                "highway": str(tags.get("highway", "")),
                "ref": str(tags.get("ref", "")),
                "geometry": LineString(coords),
            })
        return gpd.GeoDataFrame(rows, geometry="geometry", crs="EPSG:4326") if rows else gpd.GeoDataFrame(columns=["osm_id", "name", "highway", "ref", "geometry"], geometry="geometry", crs="EPSG:4326")

    # osm_poi
    rows_pt: list[dict[str, Any]] = []
    for el in elements:
        tags = el.get("tags")
        if not tags:
            continue
        lon = el.get("lon")
        lat = el.get("lat")
        if (lon is None or lat is None) and isinstance(el.get("center"), dict):
            lon = el["center"].get("lon")
            lat = el["center"].get("lat")
        if lon is None or lat is None:
            continue
        rows_pt.append({
            "osm_id": int(el["id"]),
            "osm_type": str(el.get("type", "")),
            "name": str(tags.get("name", "")),
            "amenity": str(tags.get("amenity", "")),
            "shop": str(tags.get("shop", "")),
            "tourism": str(tags.get("tourism", "")),
            "tags_json": json.dumps(tags, ensure_ascii=False),
            "geometry": Point(float(lon), float(lat)),
        })
    return gpd.GeoDataFrame(rows_pt, geometry="geometry", crs="EPSG:4326") if rows_pt else gpd.GeoDataFrame(columns=["osm_id", "osm_type", "name", "amenity", "shop", "tourism", "tags_json", "geometry"], geometry="geometry", crs="EPSG:4326")


def _fetch_osm_dataset(
    region: str,
    *,
    dataset: str,
    query_tag: str,
    output_dir: str,
    cache_dir: Path,
) -> dict[str, Any]:
    attempts: list[dict[str, Any]] = []
    bbox, resolved_name, err = _resolve_bbox_for_region(region, cache_dir=cache_dir, attempts=attempts)
    if err is not None or bbox is None:
        return err or {"ok": False, "error_type": "region_not_found", "message": f"无法解析区域：{region}"}

    min_lon, min_lat, max_lon, max_lat = bbox
    area_deg2 = (max_lon - min_lon) * (max_lat - min_lat)
    if area_deg2 > MAX_OSM_BBOX_DEG2:
        return {
            "ok": False,
            "error_type": "bbox_too_large",
            "region": resolved_name,
            "bbox": list(bbox),
            "bbox_area_deg2": round(area_deg2, 3),
            "max_allowed_deg2": MAX_OSM_BBOX_DEG2,
            "message": (
                f"「{resolved_name}」范围过大（{area_deg2:.2f} deg² > {MAX_OSM_BBOX_DEG2} deg²），直接拉取 Overpass 易超时。"
                "请缩小到单个地级市/城区，或直接传 bbox:min_lon,min_lat,max_lon,max_lat。"
            ),
            "attempts": attempts,
        }

    default_key = "highway" if dataset == "osm_roads" else "amenity"
    tag_filter = _build_osm_filter(query_tag, default_key)
    cache_path = cache_dir / _cache_filename(dataset, (resolved_name, round(min_lon, 4), round(min_lat, 4), round(max_lon, 4), round(max_lat, 4), tag_filter), "geojson")
    if cache_path.is_file() and cache_path.stat().st_size > 100:
        delivered = _deliver_file(cache_path, output_dir)
        return {
            "ok": True,
            "dataset": dataset,
            "region": resolved_name,
            "source": "local_cache:overpass",
            "cache_hit": True,
            "files": [_inspect_vector_file(delivered)],
            "attempts": attempts,
        }

    bbox_str = f"{min_lat:.6f},{min_lon:.6f},{max_lat:.6f},{max_lon:.6f}"
    if dataset == "osm_roads":
        ql = f"[out:json][timeout:25];(way{tag_filter}({bbox_str}););(._;>;);out body;"
    else:
        ql = f"[out:json][timeout:25];(node{tag_filter}({bbox_str});way{tag_filter}({bbox_str}););out center;"

    for endpoint in _overpass_endpoints():
        try:
            resp = requests.post(
                endpoint,
                data={"data": ql},
                timeout=(HTTP_CONNECT_TIMEOUT, HTTP_READ_TIMEOUT),
                headers={"User-Agent": "OpenGIS-DataFetcher/1.0"},
            )
            if resp.status_code != 200:
                attempts.append({"source": "overpass", "url": endpoint, "status": f"http_{resp.status_code}"})
                continue
            payload = resp.json()
            elements = payload.get("elements") or []
            gdf = _overpass_elements_to_gdf(elements, dataset)
            if len(gdf) == 0:
                attempts.append({"source": "overpass", "url": endpoint, "status": "empty_result"})
                return {
                    "ok": False,
                    "error_type": "empty_result",
                    "region": resolved_name,
                    "query_tag": query_tag or default_key,
                    "message": f"区域「{resolved_name}」在过滤条件 {tag_filter} 下未返回要素。",
                    "attempts": attempts,
                }
            cache_dir.mkdir(parents=True, exist_ok=True)
            gdf.to_file(cache_path, driver="GeoJSON")
            attempts.append({"source": "overpass", "url": endpoint, "status": "ok"})
            delivered = _deliver_file(cache_path, output_dir)
            return {
                "ok": True,
                "dataset": dataset,
                "region": resolved_name,
                "source": f"overpass:{urlparse(endpoint).netloc}",
                "cache_hit": False,
                "files": [_inspect_vector_file(delivered)],
                "attempts": attempts,
            }
        except Exception as exc:
            attempts.append({"source": "overpass", "url": endpoint, "status": f"error:{type(exc).__name__}:{exc}"})

    return {
        "ok": False,
        "error_type": "network_unavailable",
        "region": resolved_name,
        "message": (
            f"全部 Overpass 镜像均不可用，未能获取「{resolved_name}」的 {dataset} 数据。"
            "可重试、设置环境变量 OPENGIS_OVERPASS_URL 指向可用镜像，或改用本地数据。"
        ),
        "attempts": attempts,
    }


def _sign_pc_href(href: str, token: str) -> str:
    if not token:
        return href
    parsed = urlparse(href)
    query = f"{parsed.query}&{token}" if parsed.query else token
    return urlunparse(parsed._replace(query=query))


def _fetch_dem_dataset(
    region: str,
    *,
    output_dir: str,
    cache_dir: Path,
) -> dict[str, Any]:
    attempts: list[dict[str, Any]] = []
    bbox, resolved_name, err = _resolve_bbox_for_region(region, cache_dir=cache_dir, attempts=attempts)
    if err is not None or bbox is None:
        return err or {"ok": False, "error_type": "region_not_found", "message": f"无法解析区域：{region}"}

    min_lon, min_lat, max_lon, max_lat = bbox
    area_deg2 = (max_lon - min_lon) * (max_lat - min_lat)
    if area_deg2 > MAX_DEM_BBOX_DEG2:
        return {
            "ok": False,
            "error_type": "bbox_too_large",
            "region": resolved_name,
            "bbox": list(bbox),
            "bbox_area_deg2": round(area_deg2, 3),
            "max_allowed_deg2": MAX_DEM_BBOX_DEG2,
            "message": (
                f"「{resolved_name}」地形裁切范围过大（{area_deg2:.2f} deg² > {MAX_DEM_BBOX_DEG2} deg²）。"
                "请缩小到市域/流域或传入 bbox:min_lon,min_lat,max_lon,max_lat。"
            ),
            "attempts": attempts,
        }

    cache_path = cache_dir / _cache_filename("dem_cop30", (resolved_name, round(min_lon, 4), round(min_lat, 4), round(max_lon, 4), round(max_lat, 4)), "tif")
    if cache_path.is_file() and cache_path.stat().st_size > 200:
        delivered = _deliver_file(cache_path, output_dir)
        return {
            "ok": True,
            "dataset": "dem",
            "region": resolved_name,
            "source": "local_cache:planetary_computer_cop_dem_30",
            "cache_hit": True,
            "files": [_inspect_raster_file(delivered)],
            "attempts": attempts,
        }

    stac_url = os.environ.get("OPENGIS_PC_STAC_URL", PC_STAC_SEARCH_URL)
    sas_url = os.environ.get("OPENGIS_PC_SAS_URL", PC_SAS_TOKEN_URL)

    try:
        stac_resp = requests.post(
            stac_url,
            json={"collections": ["cop-dem-glo-30"], "bbox": [min_lon, min_lat, max_lon, max_lat], "limit": 16},
            timeout=(HTTP_CONNECT_TIMEOUT, HTTP_READ_TIMEOUT),
            headers={"User-Agent": "OpenGIS-DataFetcher/1.0"},
        )
        if stac_resp.status_code != 200:
            attempts.append({"source": "planetary_computer_stac", "url": stac_url, "status": f"http_{stac_resp.status_code}"})
            return {
                "ok": False,
                "error_type": "network_unavailable",
                "region": resolved_name,
                "message": f"Planetary Computer STAC 检索失败（HTTP {stac_resp.status_code}）。",
                "attempts": attempts,
            }
        features = (stac_resp.json() or {}).get("features") or []
        hrefs = [
            str(f.get("assets", {}).get("data", {}).get("href", ""))
            for f in features
            if f.get("assets", {}).get("data", {}).get("href")
        ]
        if not hrefs:
            attempts.append({"source": "planetary_computer_stac", "url": stac_url, "status": "empty_result"})
            return {
                "ok": False,
                "error_type": "empty_result",
                "region": resolved_name,
                "message": f"区域「{resolved_name}」在 Copernicus DEM 30m 中未匹配到瓦片（可能为纯海域）。",
                "attempts": attempts,
            }
        attempts.append({"source": "planetary_computer_stac", "url": stac_url, "status": f"ok:{len(hrefs)}_tiles"})

        token = ""
        try:
            sas_resp = requests.get(sas_url, timeout=(HTTP_CONNECT_TIMEOUT, HTTP_READ_TIMEOUT))
            if sas_resp.status_code == 200:
                token = str((sas_resp.json() or {}).get("token", ""))
                attempts.append({"source": "planetary_computer_sas", "url": sas_url, "status": "ok"})
            else:
                attempts.append({"source": "planetary_computer_sas", "url": sas_url, "status": f"http_{sas_resp.status_code}"})
        except Exception as sas_exc:
            attempts.append({"source": "planetary_computer_sas", "url": sas_url, "status": f"warn:{sas_exc}"})

        signed_hrefs = [_sign_pc_href(h, token) for h in hrefs]
        cache_dir.mkdir(parents=True, exist_ok=True)
        tmp_tif = cache_path.with_suffix(".tmp.tif")

        proj_dir = _ensure_proj_data()
        env_kwargs = {"PROJ_DATA": proj_dir} if proj_dir else {}
        with rasterio.Env(**env_kwargs):
            datasets = [rasterio.open(h) for h in signed_hrefs]
            try:
                if len(datasets) == 1:
                    src = datasets[0]
                    win = from_bounds(min_lon, min_lat, max_lon, max_lat, src.transform).round_offsets().round_lengths()
                    data = src.read(window=win, boundless=True, fill_value=src.nodata if src.nodata is not None else -9999.0)
                    transform = src.window_transform(win)
                    meta = src.meta.copy()
                    meta.update({"driver": "GTiff", "height": data.shape[1], "width": data.shape[2], "transform": transform, "compress": "deflate"})
                else:
                    data, transform = rasterio_merge(datasets, bounds=(min_lon, min_lat, max_lon, max_lat))
                    meta = datasets[0].meta.copy()
                    meta.update({"driver": "GTiff", "height": data.shape[1], "width": data.shape[2], "transform": transform, "compress": "deflate"})
            finally:
                for ds in datasets:
                    ds.close()

            with rasterio.open(tmp_tif, "w", **meta) as dst:
                dst.write(data)
        tmp_tif.replace(cache_path)
        attempts.append({"source": "planetary_computer_cog", "status": "ok"})
        delivered = _deliver_file(cache_path, output_dir)
        return {
            "ok": True,
            "dataset": "dem",
            "region": resolved_name,
            "source": "planetary_computer_cop_dem_30",
            "cache_hit": False,
            "files": [_inspect_raster_file(delivered)],
            "attempts": attempts,
        }
    except Exception as exc:
        attempts.append({"source": "planetary_computer_cog", "status": f"error:{type(exc).__name__}:{exc}"})
        return {
            "ok": False,
            "error_type": "network_unavailable",
            "region": resolved_name,
            "message": f"获取或裁切 Copernicus 30m DEM 失败：{type(exc).__name__}: {exc}",
            "attempts": attempts,
        }


def fetch_gis_data(
    region: str,
    dataset: str = "boundary",
    subdivisions: bool = True,
    query_tag: str = "",
    output_dir: str = "",
    cache_dir: Path | None = None,
) -> dict[str, Any]:
    """按地区与主题自动路由获取标准化 GIS 数据（中国省市县标准底图、世界底图、OSM 路网/POI、Copernicus 30m DEM）。"""
    ds = (dataset or "boundary").strip().lower()
    if ds not in SUPPORTED_DATASETS:
        return {
            "ok": False,
            "error_type": "invalid_dataset",
            "message": f"不支持的数据类型 '{dataset}'，可选值：{', '.join(SUPPORTED_DATASETS)}",
        }
    reg = (region or "").strip()
    if not reg:
        return {
            "ok": False,
            "error_type": "region_not_found",
            "message": "请提供有效的 region（如 '中国'、'江苏省'、'南京市'、'世界'、'Brazil' 或 'bbox:118.7,32.0,118.9,32.1'）。",
        }

    resolved_cache = Path(cache_dir) if cache_dir is not None else _default_cache_dir()

    if ds == "china_full":
        cn_country = {"level": "country", "adcode": "100000", "name": "中华人民共和国"}
        return _fetch_china_boundary(cn_country, subdivisions=subdivisions, output_dir=output_dir, cache_dir=resolved_cache)

    if ds in {"world_admin0", "coastline"}:
        return _fetch_world_or_coastline(reg, dataset=ds, output_dir=output_dir, cache_dir=resolved_cache)

    if ds in {"osm_roads", "osm_poi"}:
        return _fetch_osm_dataset(reg, dataset=ds, query_tag=query_tag, output_dir=output_dir, cache_dir=resolved_cache)

    if ds == "dem":
        return _fetch_dem_dataset(reg, output_dir=output_dir, cache_dir=resolved_cache)

    # dataset == "boundary"
    cn_target = _resolve_china_target(reg)
    if cn_target is not None:
        return _fetch_china_boundary(cn_target, subdivisions=subdivisions, output_dir=output_dir, cache_dir=resolved_cache)
    return _fetch_world_or_coastline(reg, dataset="boundary", output_dir=output_dir, cache_dir=resolved_cache)


def make_data_fetcher_tool(default_cache_dir: Path | None = None) -> Tool:
    """构建可供原生 Agent 与 MCP 共用的 fetch_gis_data 工具。"""
    return Tool(
        name="fetch_gis_data",
        description=(
            "自动检索并下载标准 GIS 数据（无需用户预先给文件）："
            "1) 中国全国/省/市/县标准底图与细分边界（优先随包标准中国底图与阿里云 DataV）；"
            "2) 世界国家与海岸线/湖泊（随包 world_context）；"
            "3) 城市级 OSM 路网 (osm_roads) 与 POI (osm_poi，多镜像自动回退)；"
            "4) Copernicus 30m 地形 DEM (dem，按范围窗口直读裁切)。"
            "返回本地路径、CRS、要素数/统计及完整回退日志。"
        ),
        parameters={
            "type": "object",
            "properties": {
                "region": {
                    "type": "string",
                    "description": "目标地区，如 '中国'、'江苏省'、'南京市'、'世界'、'Brazil' 或 'bbox:min_lon,min_lat,max_lon,max_lat'。",
                },
                "dataset": {
                    "type": "string",
                    "enum": list(SUPPORTED_DATASETS),
                    "description": "数据类型，默认 'boundary'；可选 china_full / world_admin0 / coastline / osm_roads / osm_poi / dem。",
                },
                "subdivisions": {
                    "type": "boolean",
                    "description": "对省/市边界是否包含下级行政区划（如江苏省包含 13 个地级市），默认 true。",
                },
                "query_tag": {
                    "type": "string",
                    "description": "仅用于 osm_roads / osm_poi 的 OSM 标签过滤，例如 'amenity=hospital' 或 'highway=primary|trunk'。",
                },
                "output_dir": {
                    "type": "string",
                    "description": "可选输出目录，提供后会将数据文件复制到该目录方便后续脚本使用。",
                },
            },
            "required": ["region"],
            "additionalProperties": False,
        },
        function=partial(fetch_gis_data, cache_dir=default_cache_dir),
    )

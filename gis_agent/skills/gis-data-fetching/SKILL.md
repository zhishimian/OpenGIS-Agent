---
name: gis-data-fetching
description: Discover, download, cache, and validate standard China/world basemaps, OSM roads/POIs, and Copernicus 30m DEM terrain data via fetch_gis_data when users ask for maps without supplying local files.
compatibility: Requires GeoPandas, Pyogrio, Rasterio, PyProj, Requests, and bundled basemap assets in the checkout.
---

# Auto-Discovering Standard GIS Data (`fetch_gis_data`)

When the user asks to map a country, province, city, road network, POI, or DEM terrain **without giving local shapefile/GeoTIFF paths**, ALWAYS call `fetch_gis_data` directly instead of browsing the web or guessing shapefile URLs.

## Parameters

| Parameter | Purpose | Examples |
|---|---|---|
| `region` | Target region name or WGS84 bbox | `"China"`, `"Jiangsu"`, `"Nanjing"`, `"World"`, `"Brazil"`, `"bbox:118.75,32.02,118.92,32.10"` |
| `dataset` | Dataset router (`"boundary"` default) | `"boundary"`, `"china_full"`, `"world_admin0"`, `"coastline"`, `"osm_roads"`, `"osm_poi"`, `"dem"` |
| `subdivisions` | Include city/district subdivisions (`true` default) | `true` (e.g. Jiangsu 13 cities) / `false` (province outline only) |
| `query_tag` | Optional OSM tag filter | `"amenity=hospital"`, `"highway=primary|trunk"` |
| `output_dir` | Optional delivery directory | Task working directory |

## Routing & Compliance Rules

1. **China National / Provincial Maps**: `fetch_gis_data("China", dataset="china_full")` returns the bundled standard China basemap (`china_standard.gpkg` with `provinces`, `ten_dash_line`, `national_boundary`). Provincial/city subdivisions (`"Jiangsu"`, `"Nanjing"`, or Chinese names) query Aliyun DataV GeoAtlas directly (with local cache and optional `cnmaps` fallback) and **never** fall back to Natural Earth boundaries.
2. **Global Basemaps**: `fetch_gis_data("World", dataset="world_admin0")` and `dataset="coastline"` return the bundled `world_context.gpkg` offline without network failures.
3. **City-Scale OSM & DEM**: Keep `osm_roads` / `osm_poi` (`<= 2.25 deg²`) and `dem` (`<= 9.0 deg²`) scoped to a city, district, or explicit `bbox:min_lon,min_lat,max_lon,max_lat`. If a fetch fails due to network constraints, inspect `attempts` / `error_type` and pass the concrete fallback hint back instead of retrying blindly.

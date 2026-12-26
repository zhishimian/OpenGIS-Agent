import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import maplibregl from "maplibre-gl";
import { Check, FolderPlus, Map as MapIcon, Layers, Trash2, X } from "lucide-react";
import { MapCoordinates } from "./MapCoordinates";
import { api } from "../api/client";
import { useStudioStore } from "../store/useStudioStore";
import { computeLayersUnionBbox, formatLayerDisplayName, isValidWgs84Bbox } from "../utils/layerOrder";
import { hillshadeTileUrl, missingBasemapProvider } from "../utils/basemap";
export { missingBasemapProvider } from "../utils/basemap";
import type { BasemapConfig, BasemapKind, GeoJsonFeatureCollection, LayerItem } from "../types/studio";

function ensurePointShapeIcon(
  map: maplibregl.Map,
  shape: string,
  fillColor: string,
  strokeColor: string,
  strokeWidth: number
): string {
  const safeFill = /^#[0-9a-fA-F]{3,6}$/.test(fillColor) ? fillColor : "#0f766e";
  const safeStroke = /^#[0-9a-fA-F]{3,6}$/.test(strokeColor) ? strokeColor : "#ffffff";
  const sw = Math.max(0, Math.min(3, strokeWidth));
  const id = `ogis-pt-${shape}-${safeFill.slice(1)}-${safeStroke.slice(1)}-${sw}`;
  if (map.hasImage(id)) return id;

  const size = 32;
  const c = size / 2;
  const r = 11;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return id;

  ctx.beginPath();
  if (shape === "square") {
    ctx.rect(c - r * 0.85, c - r * 0.85, r * 1.7, r * 1.7);
  } else if (shape === "triangle") {
    ctx.moveTo(c, c - r);
    ctx.lineTo(c + r * 0.95, c + r * 0.85);
    ctx.lineTo(c - r * 0.95, c + r * 0.85);
    ctx.closePath();
  } else if (shape === "diamond") {
    ctx.moveTo(c, c - r);
    ctx.lineTo(c + r * 0.85, c);
    ctx.lineTo(c, c + r);
    ctx.lineTo(c - r * 0.85, c);
    ctx.closePath();
  } else if (shape === "star") {
    for (let i = 0; i < 10; i++) {
      const ang = -Math.PI / 2 + (i * Math.PI) / 5;
      const rad = i % 2 === 0 ? r : r * 0.45;
      const px = c + Math.cos(ang) * rad;
      const py = c + Math.sin(ang) * rad;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  } else if (shape === "cross") {
    const t = r * 0.34;
    ctx.moveTo(c - t, c - r);
    ctx.lineTo(c + t, c - r);
    ctx.lineTo(c + t, c - t);
    ctx.lineTo(c + r, c - t);
    ctx.lineTo(c + r, c + t);
    ctx.lineTo(c + t, c + t);
    ctx.lineTo(c + t, c + r);
    ctx.lineTo(c - t, c + r);
    ctx.lineTo(c - t, c + t);
    ctx.lineTo(c - r, c + t);
    ctx.lineTo(c - r, c - t);
    ctx.lineTo(c - t, c - t);
    ctx.closePath();
  } else {
    ctx.arc(c, c, r * 0.85, 0, Math.PI * 2);
  }
  ctx.fillStyle = safeFill;
  ctx.fill();
  if (sw > 0) {
    ctx.strokeStyle = safeStroke;
    ctx.lineWidth = sw * 1.8;
    ctx.stroke();
  }
  map.addImage(id, ctx.getImageData(0, 0, size, size), { pixelRatio: 2 });
  return id;
}

const esriVectorItems = {
  esri_street: "de26a3cf4cc9451298ea173c4b324736",
  esri_topo: "7dc6cea0b1764a1f9af2e679f642f0f5",
};

// Esri's vector styles keep text in symbol layers, so labels can be hidden
// without changing the underlying street or topographic map.
export function prepareEsriVectorStyle(style: maplibregl.StyleSpecification, showLabels: boolean): maplibregl.StyleSpecification {
  const source = style.sources.esri;
  return {
    ...style,
    sources: {
      ...style.sources,
      ...(source?.type === "vector" ? {
        esri: {
          type: "vector" as const,
          tiles: ["https://basemaps.arcgis.com/arcgis/rest/services/World_Basemap_v2/VectorTileServer/tile/{z}/{y}/{x}.pbf"],
          maxzoom: 22,
          attribution: '© <a href="https://www.esri.com/">Esri</a> and data providers',
        },
      } : {}),
    },
    layers: showLabels ? style.layers : style.layers.filter(
      (layer) => !(layer.type === "symbol" && layer.layout && "text-field" in layer.layout),
    ),
  };
}

export function buildStyleSpec(basemap: BasemapKind, config: BasemapConfig, showLabels = true): maplibregl.StyleSpecification | string {
  if (basemap === "offline" || missingBasemapProvider(basemap, config)) {
    return {
      version: 8,
      name: "OpenGIS Offline",
      sources: {},
      layers: [
        {
          id: "bg-offline",
          type: "background",
          paint: { "background-color": "#f3f5f8" },
        },
      ],
    };
  }
  const osmAttribution = '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>';
  const rasterSource = (tiles: string[], maxzoom: number, attribution?: string) => ({
    type: "raster" as const, tiles, tileSize: 256, maxzoom,
    ...(attribution ? { attribution } : {}),
  });
  if (basemap === "tianditu_vec" || basemap === "tianditu_img" || basemap === "tianditu_ter") {
    const [base, labels] = {
      tianditu_vec: ["vec", "cva"], tianditu_img: ["img", "cia"], tianditu_ter: ["ter", "cta"],
    }[basemap];
    const wmts = (layer: string) => Array.from({ length: 8 }, (_, index) =>
      `https://t${index}.tianditu.gov.cn/${layer}_w/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${layer}&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&tk=${encodeURIComponent(config.tianditu_token.trim())}`
    );
    return {
      version: 8,
      sources: {
        basemap: rasterSource(wmts(base), 18, '© <a href="https://www.tianditu.gov.cn/">天地图</a>'),
        ...(showLabels ? { labels: rasterSource(wmts(labels), 18) } : {}),
      },
      layers: [
        { id: "basemap-tiles", type: "raster", source: "basemap" },
        ...(showLabels ? [{ id: "basemap-labels", type: "raster" as const, source: "labels" }] : []),
      ],
    };
  }
  if (basemap === "esri_street" || basemap === "esri_topo") {
    return `https://www.arcgis.com/sharing/rest/content/items/${esriVectorItems[basemap]}/resources/styles/root.json`;
  }
  if (basemap === "esri_imagery") {
    const esriTiles = (service: string) => [
      `https://services.arcgisonline.com/ArcGIS/rest/services/${service}/MapServer/tile/{z}/{y}/{x}`,
    ];
    const baseTiles = esriTiles("World_Imagery");
    return {
      version: 8,
      sources: {
        basemap: rasterSource(baseTiles, 19, '© <a href="https://www.esri.com/">Esri</a> and data providers'),
        ...(showLabels ? { labels: rasterSource(esriTiles("Reference/World_Boundaries_and_Places"), 19) } : {}),
      },
      layers: [
        { id: "basemap-tiles", type: "raster", source: "basemap" },
        ...(showLabels ? [{ id: "basemap-labels", type: "raster" as const, source: "labels" }] : []),
      ],
    };
  }
  const cartoStyles = {
    positron: ["rastertiles/light_all", "rastertiles/light_nolabels"],
    dark: ["rastertiles/dark_all", "rastertiles/dark_nolabels"],
    voyager: ["rastertiles/voyager", "rastertiles/voyager_nolabels"],
  };
  const tiles = basemap === "osm"
    ? "https://tile.openstreetmap.org/{z}/{x}/{y}.png"
    : `https://basemaps.cartocdn.com/${cartoStyles[basemap][showLabels ? 0 : 1]}/{z}/{x}/{y}.png?key=${encodeURIComponent(config.carto_api_key.trim())}`;
  const attribution = basemap === "osm"
    ? osmAttribution
    : `${osmAttribution} · © <a href="https://carto.com/attributions">CARTO</a>`;
  return {
    version: 8,
    sources: { basemap: rasterSource([tiles], 19, attribution) },
    layers: [{ id: "basemap-tiles", type: "raster", source: "basemap" }],
  };
}

function syncHillshade(map: maplibregl.Map, enabled: boolean, basemap: BasemapKind) {
  if (map.getLayer("studio-hillshade")) map.removeLayer("studio-hillshade");
  if (map.getSource("studio-hillshade")) map.removeSource("studio-hillshade");
  if (!enabled) return;
  map.addSource("studio-hillshade", {
    type: "raster", tileSize: 256, maxzoom: 19,
    tiles: [hillshadeTileUrl(basemap)],
    attribution: '© <a href="https://www.esri.com/">Esri</a> and data providers',
  });
  const before = map.getStyle().layers.find((layer) =>
    layer.id === "basemap-labels" || layer.id.startsWith("ogis-") ||
    (layer.type === "symbol" && layer.layout && "text-field" in layer.layout)
  )?.id;
  map.addLayer({ id: "studio-hillshade", type: "raster", source: "studio-hillshade", paint: { "raster-opacity": 0.38 } }, before);
}

function syncTerrain(map: maplibregl.Map, enabled: boolean) {
  if (enabled) {
    if (!map.getSource("studio-elevation")) {
      map.addSource("studio-elevation", {
        type: "raster-dem", encoding: "terrarium", tileSize: 256, maxzoom: 14,
        tiles: ["https://elevation-tiles-prod.s3.amazonaws.com/terrarium/{z}/{x}/{y}.png"],
        attribution: '<a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">Mapzen elevation</a>',
      });
    }
    map.setTerrain({ source: "studio-elevation", exaggeration: 1 });
  } else {
    map.setTerrain(null);
    if (map.getSource("studio-elevation")) map.removeSource("studio-elevation");
  }
}

import {
  buildLineWidthExpression,
  buildPointRadiusExpression,
  buildVectorColorExpression,
} from "../utils/vectorSymbology";
import {
  CRS_GROUPS,
  CRS_PRESETS,
  filterCrsPresets,
  findCrsPreset,
  formatCrsShortLabel,
  resolveSheetCrs,
  recommendCrsPreset,
} from "../utils/crsPresets";

function syncProjection(map: maplibregl.Map, globe: boolean) {
  try {
    if (typeof (map as any).setProjection === "function") {
      (map as any).setProjection({ type: globe ? "globe" : "mercator" });
    }
  } catch {
    // Style not ready or projection unsupported; fallback silently.
  }
}

const SYSTEM_PREFIXES = ["ogis-user-aoi-", "ogis-highlight-"];

function extractBusinessLayerId(styleLayerId: string): string {
  const m = /^ogis-(.+)-(fill|line|pt|pt-sym|raster)$/.exec(styleLayerId);
  return m ? m[1] : styleLayerId.slice(5);
}

export function MapCanvas({ onSwitchFolder }: { onSwitchFolder: () => void }) {
  const {
    env,
    isTauri,
    layers,
    activeLayerId,
    selectedLayerPaths,
    activeSessionId,
    setActiveLayerId,
    files,
    basemap,
    basemapLabels,
    terrainEnabled,
    setTerrainEnabled,
    globeEnabled,
    activeCrs,
    activeCrsLabel,
    customCrsPresets,
    setActiveCrs,
    addCustomCrsPreset,
    removeCustomCrsPreset,
    hillshadeOverlay,
    setHillshadeOverlay,
    basemapConfig,
    mapTool,
    fitBoundsSeq,
    fitBoundsTarget,
    identifyPopup,
    selectedFids,
    attrLayerPath,
    drawnBboxWgs84,
    drawnGeometryGeojson,
    highlightedFeature,
    pendingContainer,
    pickerOpen,
    setMapTool,
    setIdentifyPopup,
    setDrawnAoi,
    setClickedPoint,
    setSelectedFids,
    removeLayer,
    zoomToLayer,
    refreshLayerViewport,
    highlightAttributeRow,
    clearHighlight,
    setPendingContainer,
    setPickerOpen,
    addLayerByPath,
    attachAndAddLayer,
    setAttrLayerPath,
    setToast,
    setSettingsOpen,
  } = useStudioStore();
  const { carto_api_key, tianditu_token } = basemapConfig;
  const missingProvider = missingBasemapProvider(basemap, basemapConfig);

  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const styleReadyRef = useRef(false);
  const initialStyleKeyRef = useRef<string | null>(null);
  const pendingFitBoundsRef = useRef<[number, number, number, number] | null>(null);
  const rasterSourceMetaRef = useRef<Map<string, { url: string; coordsKey: string }>>(new Map());
  const rasterSourceListenersRef = useRef<Map<string, (ev: maplibregl.MapSourceDataEvent) => void>>(new Map());
  const vectorSourceDataRef = useRef<Map<string, unknown>>(new Map());
  const highlightFeatureRef = useRef<unknown>(undefined);
  const aoiGeometryKeyRef = useRef<unknown>(undefined);
  const terrainActive = terrainEnabled && basemap !== "offline" && !missingProvider;
  const globeRef = useRef(globeEnabled);
  globeRef.current = globeEnabled;
  const [crsMenuOpen, setCrsMenuOpen] = useState(false);
  const [crsPanelPos, setCrsPanelPos] = useState<{ bottom: number; left: number; maxHeight: number } | null>(null);
  const [crsQuery, setCrsQuery] = useState("");
  const [customCrsInput, setCustomCrsInput] = useState("");
  const [customCrsName, setCustomCrsName] = useState("");
  const [crsError, setCrsError] = useState<string | null>(null);
  const [crsValidating, setCrsValidating] = useState(false);
  const [previewTargetCrs, setPreviewTargetCrs] = useState<string>("");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewData, setPreviewData] = useState<{
    resolved_crs: string;
    name: string;
    width: number;
    height: number;
    graticules: string[];
    outline: string[];
    study_box: string | null;
    distortion_hint: string;
  } | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const studyBbox = computeLayersUnionBbox(layers.filter((layer) => selectedLayerPaths.length ? selectedLayerPaths.includes(layer.path) : layer.visible));
  const studyBboxKey = studyBbox ? studyBbox.map((v) => v.toFixed(2)).join(",") : "";
  const recommendedCrsValue = recommendCrsPreset(studyBbox);
  const crsTriggerRef = useRef<HTMLButtonElement>(null);
  const crsPanelRef = useRef<HTMLDivElement>(null);
  const terrainActiveRef = useRef(terrainActive);
  terrainActiveRef.current = terrainActive;
  const hillshadeRef = useRef({ enabled: hillshadeOverlay, basemap });
  hillshadeRef.current = { enabled: hillshadeOverlay, basemap };
  const bboxStartRef = useRef<[number, number] | null>(null);
  const viewportTimerRef = useRef<number | null>(null);
  const viewportControllersRef = useRef<Map<string, AbortController>>(new Map());
  const lastViewportRef = useRef<Map<string, { bbox: [number, number, number, number]; zoom: number }>>(new Map());
  const identifyRequestSeqRef = useRef(0);

  const [bboxRect, setBboxRect] = useState<[number, number, number, number] | null>(null);
  const [polyVerts, setPolyVerts] = useState<Array<[number, number]>>([]);
  const cursor = useRef({ lon: 118.8, lat: 32.1 });
  const sheetCrs = resolveSheetCrs(activeCrs, studyBbox);
  const [attrTruncated, setAttrTruncated] = useState(false);

  // Attribute drawer state
  const [attrRows, setAttrRows] = useState<any[]>([]);
  const [attrFields, setAttrFields] = useState<string[]>([]);
  const [attrPage, setAttrPage] = useState(1);
  const [attrTotal, setAttrTotal] = useState(0);
  const [attrQuery, setAttrQuery] = useState("");

  // Initialize MapLibre
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const isEsriVector = basemap === "esri_street" || basemap === "esri_topo";
    initialStyleKeyRef.current = isEsriVector
      ? null
      : JSON.stringify([basemap, basemapLabels, carto_api_key, tianditu_token]);
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: isEsriVector
        ? buildStyleSpec("offline", basemapConfig)
        : buildStyleSpec(basemap, basemapConfig, basemapLabels),
      center: [118.8, 32.1],
      zoom: 5,
      pitch: terrainActiveRef.current ? 60 : 0,
      attributionControl: { compact: false },
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: true }), "bottom-right");
    map.addControl(new maplibregl.ScaleControl({ maxWidth: 120, unit: "metric" }), "bottom-left");
    const clearRasterListeners = (m: maplibregl.Map) => {
      for (const listener of rasterSourceListenersRef.current.values()) {
        m.off("sourcedata", listener);
      }
      rasterSourceListenersRef.current.clear();
    };
    const onStyleLoad = () => {
      styleReadyRef.current = true;
      clearRasterListeners(map);
      rasterSourceMetaRef.current.clear();
      syncHillshade(map, hillshadeRef.current.enabled, hillshadeRef.current.basemap);
      syncTerrain(map, terrainActiveRef.current);
      syncProjection(map, globeRef.current);
      syncMapLayers();
    };
    map.on("style.load", onStyleLoad);
    mapRef.current = map;
    const observer = new ResizeObserver(() => {
      const el = map.getContainer();
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        map.resize();
        const pending = pendingFitBoundsRef.current;
        if (pending) {
          pendingFitBoundsRef.current = null;
          const [w, s, e, n] = pending;
          map.fitBounds(
            [
              [w, s],
              [e, n],
            ],
            { padding: 36, duration: 550, maxZoom: 15 }
          );
        }
      }
    });
    observer.observe(containerRef.current);

    return () => {
      map.off("style.load", onStyleLoad);
      if (viewportTimerRef.current !== null) {
        window.clearTimeout(viewportTimerRef.current);
      }
      for (const ctrl of viewportControllersRef.current.values()) {
        ctrl.abort();
      }
      viewportControllersRef.current.clear();
      clearRasterListeners(map);
      rasterSourceMetaRef.current.clear();
      initialStyleKeyRef.current = null;
      pendingFitBoundsRef.current = null;
      observer.disconnect();
      map.remove();
      mapRef.current = null;
      styleReadyRef.current = false;
    };
  }, []);

  // Switch basemap cleanly then re-sync layers
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const styleKey = JSON.stringify([basemap, basemapLabels, carto_api_key, tianditu_token]);
    if (initialStyleKeyRef.current === styleKey) {
      initialStyleKeyRef.current = null;
      return;
    }
    initialStyleKeyRef.current = null;
    const style = buildStyleSpec(basemap, { carto_api_key, tianditu_token }, basemapLabels);
    styleReadyRef.current = false;
    for (const listener of rasterSourceListenersRef.current.values()) {
      map.off("sourcedata", listener);
    }
    rasterSourceListenersRef.current.clear();
    rasterSourceMetaRef.current.clear();
    map.setStyle(style, {
      diff: false,
      ...(typeof style === "string" ? {
        transformStyle: (_previous, next) => prepareEsriVectorStyle(next, basemapLabels),
      } : {}),
    });
  }, [basemap, basemapLabels, carto_api_key, tianditu_token]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (styleReadyRef.current) syncTerrain(map, terrainActive);
    map.easeTo({ pitch: terrainActive ? 60 : 0 });
  }, [terrainActive]);

  useEffect(() => {
    const map = mapRef.current;
    if (map && styleReadyRef.current) syncHillshade(map, hillshadeOverlay, basemap);
  }, [hillshadeOverlay, basemap]);

  useEffect(() => {
    const map = mapRef.current;
    if (map && styleReadyRef.current) syncProjection(map, globeEnabled);
  }, [globeEnabled]);

  const computeCrsPanelPos = () => {
    const rect = crsTriggerRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const bottom = Math.max(8, window.innerHeight - rect.top + 6);
    return {
      bottom,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 576)),
      maxHeight: Math.max(220, rect.top - 16),
    };
  };

  useLayoutEffect(() => {
    if (!crsMenuOpen) return;
    const updatePosition = () => {
      const next = computeCrsPanelPos();
      if (next) setCrsPanelPos(next);
    };
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [crsMenuOpen]);

  useEffect(() => {
    if (!crsMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !crsTriggerRef.current?.contains(event.target) &&
        !crsPanelRef.current?.contains(event.target)
      ) {
        setCrsMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setCrsMenuOpen(false);
        crsTriggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [crsMenuOpen]);

  useEffect(() => {
    if (!crsMenuOpen) return;
    const target = (previewTargetCrs || activeCrs || "EPSG:4326").trim();
    if (!target) return;
    let cancelled = false;
    setPreviewLoading(true);
    setPreviewError(null);
    const timer = window.setTimeout(() => {
      void api
        .previewCrs({ crs: target, study_bbox_wgs84: studyBbox })
        .then((res) => {
          if (!cancelled) {
            setPreviewData(res);
            setPreviewLoading(false);
          }
        })
        .catch((err: any) => {
          if (!cancelled) {
            setPreviewError(err?.message || "无法生成此 CRS 预览");
            setPreviewLoading(false);
          }
        });
    }, 100);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [crsMenuOpen, previewTargetCrs, activeCrs, studyBboxKey]);

  // Fit bounds when triggered (strict WGS84 sanity check)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !isValidWgs84Bbox(fitBoundsTarget)) {
      pendingFitBoundsRef.current = null;
      return;
    }
    const el = map.getContainer();
    if (el.clientWidth === 0 || el.clientHeight === 0) {
      pendingFitBoundsRef.current = fitBoundsTarget;
      return;
    }
    pendingFitBoundsRef.current = null;
    const [w, s, e, n] = fitBoundsTarget;
    map.fitBounds(
      [
        [w, s],
        [e, n],
      ],
      { padding: 36, duration: 550, maxZoom: 15 }
    );
  }, [fitBoundsSeq, fitBoundsTarget]);

  // Sync OpenGIS layers into MapLibre style with explicit Z-order and preserved system overlays
  const syncMapLayers = () => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current || !map.getStyle()) return;

    const currentLayers = useStudioStore.getState().layers;
    const activeIds = new Set(currentLayers.map((l) => l.id));

    for (const cachedId of Array.from(rasterSourceMetaRef.current.keys())) {
      if (!activeIds.has(cachedId)) {
        rasterSourceMetaRef.current.delete(cachedId);
        const oldSrcId = `ogis-${cachedId}`;
        const oldListener = rasterSourceListenersRef.current.get(oldSrcId);
        if (oldListener) {
          map.off("sourcedata", oldListener);
          rasterSourceListenersRef.current.delete(oldSrcId);
        }
      }
    }
    for (const cachedId of Array.from(vectorSourceDataRef.current.keys())) {
      if (!activeIds.has(cachedId)) vectorSourceDataRef.current.delete(cachedId);
    }

    for (const styleLyr of map.getStyle().layers || []) {
      if (!styleLyr.id.startsWith("ogis-")) continue;
      if (SYSTEM_PREFIXES.some((prefix) => styleLyr.id.startsWith(prefix))) continue;
      const lid = extractBusinessLayerId(styleLyr.id);
      if (!activeIds.has(lid) && map.getLayer(styleLyr.id)) {
        map.removeLayer(styleLyr.id);
      }
    }

    // MapLibre requires all dependent style layers to be removed first.
    for (const id of Object.keys(map.getStyle().sources || {})) {
      if (!id.startsWith("ogis-") || id === "ogis-highlight" || id === "ogis-user-aoi") continue;
      if (!activeIds.has(id.slice(5)) && map.getSource(id)) map.removeSource(id);
    }

    const drawOrderIds: string[] = [];
    const ordered = [...currentLayers].reverse(); // bottom layer first, top layer last
    for (const lyr of ordered) {
      const srcId = `ogis-${lyr.id}`;
      const vis = lyr.visible ? "visible" : "none";
      if (lyr.kind === "vector" && lyr.geojson) {
        const existingSrc = map.getSource(srcId) as maplibregl.GeoJSONSource | undefined;
        if (!existingSrc) {
          map.addSource(srcId, { type: "geojson", data: lyr.geojson as any });
          vectorSourceDataRef.current.set(lyr.id, lyr.geojson);
        } else if (vectorSourceDataRef.current.get(lyr.id) !== lyr.geojson) {
          existingSrc.setData(lyr.geojson as any);
          vectorSourceDataRef.current.set(lyr.id, lyr.geojson);
        }
        const fillId = `ogis-${lyr.id}-fill`;
        const lineId = `ogis-${lyr.id}-line`;
        const ptId = `ogis-${lyr.id}-pt`;
        const fillColor = buildVectorColorExpression(lyr);
        const lineWidth = buildLineWidthExpression(lyr);
        const ptRadius = buildPointRadiusExpression(lyr);
        const isLineLayer = (lyr.geometryType || "").toLowerCase().includes("line");
        const lineColor = isLineLayer ? fillColor : lyr.color;
        if (!map.getLayer(fillId)) {
          map.addLayer({
            id: fillId,
            type: "fill",
            source: srcId,
            filter: ["in", ["geometry-type"], ["literal", ["Polygon", "MultiPolygon"]]],
            layout: { visibility: vis },
            paint: { "fill-color": fillColor, "fill-opacity": lyr.opacity * 0.55 },
          });
        } else {
          map.setLayoutProperty(fillId, "visibility", vis);
          map.setPaintProperty(fillId, "fill-color", fillColor);
          map.setPaintProperty(fillId, "fill-opacity", lyr.opacity * 0.55);
        }
        if (!map.getLayer(lineId)) {
          map.addLayer({
            id: lineId,
            type: "line",
            source: srcId,
            layout: { visibility: vis },
            paint: { "line-color": lineColor, "line-width": lineWidth, "line-opacity": lyr.opacity },
          });
        } else {
          map.setLayoutProperty(lineId, "visibility", vis);
          map.setPaintProperty(lineId, "line-color", lineColor);
          map.setPaintProperty(lineId, "line-width", lineWidth);
          map.setPaintProperty(lineId, "line-opacity", lyr.opacity);
        }
        const ptShape = lyr.pointShape || "circle";
        const ptSymId = `${ptId}-sym`;
        const ptStrokeColor = lyr.pointStrokeColor || "#ffffff";
        const ptStrokeWidth = lyr.pointStrokeWidth ?? 1;
        const useSymbolShape = ptShape !== "circle" && lyr.vectorStyleMode !== "continuous";

        if (!map.getLayer(ptId)) {
          map.addLayer({
            id: ptId,
            type: "circle",
            source: srcId,
            filter: ["in", ["geometry-type"], ["literal", ["Point", "MultiPoint"]]],
            layout: { visibility: useSymbolShape ? "none" : vis },
            paint: {
              "circle-color": fillColor,
              "circle-radius": ptRadius,
              "circle-stroke-width": ptStrokeWidth,
              "circle-stroke-color": ptStrokeColor,
              "circle-opacity": lyr.opacity,
              "circle-stroke-opacity": lyr.opacity,
            },
          });
        } else {
          map.setLayoutProperty(ptId, "visibility", useSymbolShape ? "none" : vis);
          map.setPaintProperty(ptId, "circle-color", fillColor);
          map.setPaintProperty(ptId, "circle-radius", ptRadius);
          map.setPaintProperty(ptId, "circle-stroke-width", ptStrokeWidth);
          map.setPaintProperty(ptId, "circle-stroke-color", ptStrokeColor);
          map.setPaintProperty(ptId, "circle-opacity", lyr.opacity);
          map.setPaintProperty(ptId, "circle-stroke-opacity", lyr.opacity);
        }

        if (useSymbolShape) {
          const iconId = buildVectorColorExpression(lyr, (color) =>
            ensurePointShapeIcon(map, ptShape, color, ptStrokeColor, ptStrokeWidth));
          const iconScale: maplibregl.DataDrivenPropertyValueSpecification<number> =
            typeof ptRadius === "number" ? Math.max(0.3, ptRadius / 5.5) : ["/", ptRadius, 5.5];
          if (!map.getLayer(ptSymId)) {
            map.addLayer({
              id: ptSymId,
              type: "symbol",
              source: srcId,
              filter: ["in", ["geometry-type"], ["literal", ["Point", "MultiPoint"]]],
              layout: {
                visibility: vis,
                "icon-image": iconId,
                "icon-size": iconScale,
                "icon-allow-overlap": true,
              },
              paint: { "icon-opacity": lyr.opacity },
            });
          } else {
            map.setLayoutProperty(ptSymId, "visibility", vis);
            map.setLayoutProperty(ptSymId, "icon-image", iconId);
            map.setLayoutProperty(ptSymId, "icon-size", iconScale);
            map.setPaintProperty(ptSymId, "icon-opacity", lyr.opacity);
          }
          drawOrderIds.push(fillId, lineId, ptId, ptSymId);
        } else {
          if (map.getLayer(ptSymId)) map.setLayoutProperty(ptSymId, "visibility", "none");
          drawOrderIds.push(fillId, lineId, ptId);
        }
      } else if (lyr.kind === "raster" && lyr.rasterUrl && isValidWgs84Bbox(lyr.rasterBounds)) {
        const [w, s, e, n] = lyr.rasterBounds;
        const coords: [[number, number], [number, number], [number, number], [number, number]] = [
          [w, n],
          [e, n],
          [e, s],
          [w, s],
        ];
        const coordsKey = `${w},${s},${e},${n}`;
        const rId = `ogis-${lyr.id}-raster`;
        const prevMeta = rasterSourceMetaRef.current.get(lyr.id);
        const existing = map.getSource(srcId);
        const changed = !prevMeta || prevMeta.url !== lyr.rasterUrl || prevMeta.coordsKey !== coordsKey;

        if (!existing || changed) {
          // MapLibre v5 ImageSource.updateImage can leave stale textures; recreate source & layer on change.
          if (map.getLayer(rId)) map.removeLayer(rId);
          if (map.getSource(srcId)) map.removeSource(srcId);
          map.addSource(srcId, { type: "image", url: lyr.rasterUrl, coordinates: coords });
          map.addLayer({
            id: rId,
            type: "raster",
            source: srcId,
            layout: { visibility: vis },
            paint: { "raster-opacity": lyr.opacity, "raster-fade-duration": 0 },
          });
          rasterSourceMetaRef.current.set(lyr.id, { url: lyr.rasterUrl, coordsKey });
          const prevListener = rasterSourceListenersRef.current.get(srcId);
          if (prevListener) {
            map.off("sourcedata", prevListener);
            rasterSourceListenersRef.current.delete(srcId);
          }
          const onSourceData = (ev: maplibregl.MapSourceDataEvent) => {
            if (ev.sourceId === srcId && ev.isSourceLoaded) {
              map.off("sourcedata", onSourceData);
              if (rasterSourceListenersRef.current.get(srcId) === onSourceData) {
                rasterSourceListenersRef.current.delete(srcId);
              }
              map.triggerRepaint();
            }
          };
          rasterSourceListenersRef.current.set(srcId, onSourceData);
          map.on("sourcedata", onSourceData);
          map.triggerRepaint();
        } else if (!map.getLayer(rId)) {
          map.addLayer({
            id: rId,
            type: "raster",
            source: srcId,
            layout: { visibility: vis },
            paint: { "raster-opacity": lyr.opacity, "raster-fade-duration": 0 },
          });
          map.triggerRepaint();
        } else {
          map.setLayoutProperty(rId, "visibility", vis);
          map.setPaintProperty(rId, "raster-opacity", lyr.opacity);
        }
        drawOrderIds.push(rId);
      }
    }

    const state = useStudioStore.getState();

    // Attribute / click highlight overlay
    const hlSrcId = "ogis-highlight";
    const hlFeature = state.highlightedFeature?.feature;
    const hlData: GeoJsonFeatureCollection = hlFeature
      ? { type: "FeatureCollection", features: [hlFeature as any] }
      : { type: "FeatureCollection", features: [] };
    const existingHl = map.getSource(hlSrcId) as maplibregl.GeoJSONSource | undefined;
    if (!existingHl) {
      map.addSource(hlSrcId, { type: "geojson", data: hlData });
      highlightFeatureRef.current = hlFeature ?? null;
    } else if (highlightFeatureRef.current !== (hlFeature ?? null)) {
      existingHl.setData(hlData);
      highlightFeatureRef.current = hlFeature ?? null;
    }
    if (!map.getLayer("ogis-highlight-fill")) {
      map.addLayer({
        id: "ogis-highlight-fill",
        type: "fill",
        source: hlSrcId,
        filter: ["in", ["geometry-type"], ["literal", ["Polygon", "MultiPolygon"]]],
        paint: { "fill-color": "#f59e0b", "fill-opacity": 0.34 },
      });
    }
    if (!map.getLayer("ogis-highlight-line")) {
      map.addLayer({
        id: "ogis-highlight-line",
        type: "line",
        source: hlSrcId,
        paint: { "line-color": "#fbbf24", "line-width": 3.5, "line-opacity": 0.98 },
      });
    }
    if (!map.getLayer("ogis-highlight-pt")) {
      map.addLayer({
        id: "ogis-highlight-pt",
        type: "circle",
        source: hlSrcId,
        filter: ["in", ["geometry-type"], ["literal", ["Point", "MultiPoint"]]],
        paint: {
          "circle-color": "#f59e0b",
          "circle-radius": 8,
          "circle-stroke-width": 2.5,
          "circle-stroke-color": "#ffffff",
        },
      });
    }

    // Drawn AOI preview overlay
    const aoiSrcId = "ogis-user-aoi";
    const aoiGeom =
      state.drawnGeometryGeojson ||
      (state.drawnBboxWgs84
        ? {
          type: "Polygon",
          coordinates: [
            [
              [state.drawnBboxWgs84[0], state.drawnBboxWgs84[1]],
              [state.drawnBboxWgs84[2], state.drawnBboxWgs84[1]],
              [state.drawnBboxWgs84[2], state.drawnBboxWgs84[3]],
              [state.drawnBboxWgs84[0], state.drawnBboxWgs84[3]],
              [state.drawnBboxWgs84[0], state.drawnBboxWgs84[1]],
            ],
          ],
        }
        : null);
    const aoiData: GeoJsonFeatureCollection = aoiGeom
      ? { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: aoiGeom as any }] }
      : { type: "FeatureCollection", features: [] };
    const aoiDataKey = state.drawnGeometryGeojson ?? (state.drawnBboxWgs84 ? state.drawnBboxWgs84.join(",") : null);
    const existingAoi = map.getSource(aoiSrcId) as maplibregl.GeoJSONSource | undefined;
    if (!existingAoi) {
      map.addSource(aoiSrcId, { type: "geojson", data: aoiData });
      aoiGeometryKeyRef.current = aoiDataKey;
    } else if (aoiGeometryKeyRef.current !== aoiDataKey) {
      existingAoi.setData(aoiData);
      aoiGeometryKeyRef.current = aoiDataKey;
    }
    if (!map.getLayer("ogis-user-aoi-fill")) {
      map.addLayer({
        id: "ogis-user-aoi-fill",
        type: "fill",
        source: aoiSrcId,
        paint: { "fill-color": "#4f46e5", "fill-opacity": 0.14 },
      });
    }
    if (!map.getLayer("ogis-user-aoi-line")) {
      map.addLayer({
        id: "ogis-user-aoi-line",
        type: "line",
        source: aoiSrcId,
        paint: { "line-color": "#4f46e5", "line-width": 2, "line-dasharray": [2, 2] },
      });
    }

    // Reorder MapLibre rendering stack bottom -> top -> highlight -> user AOI
    const stackOrder = [
      ...drawOrderIds,
      "ogis-highlight-fill",
      "ogis-highlight-line",
      "ogis-highlight-pt",
      "ogis-user-aoi-fill",
      "ogis-user-aoi-line",
    ];
    const desiredStack = stackOrder.filter((styleLayerId) => Boolean(map.getLayer(styleLayerId)));
    const desiredIds = new Set(desiredStack);
    const currentStack = (map.getStyle().layers || [])
      .map((styleLayer) => styleLayer.id)
      .filter((styleLayerId) => desiredIds.has(styleLayerId));
    const stackIsOrdered = currentStack.length === desiredStack.length &&
      currentStack.every((styleLayerId, index) => styleLayerId === desiredStack[index]);
    if (!stackIsOrdered) {
      for (const styleLayerId of desiredStack) map.moveLayer(styleLayerId);
    }
  };

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (styleReadyRef.current) syncMapLayers();
  }, [layers, basemap, basemapLabels, carto_api_key, tianditu_token, highlightedFeature, drawnBboxWgs84, drawnGeometryGeojson]);

  // Viewport-adaptive debounced reload for truncated large vector layers
  const viewportLayerIds = JSON.stringify(layers.filter((l) => l.visible && l.truncated && !l.loading).map((l) => l.id).sort());
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const visible = new Set<string>(JSON.parse(viewportLayerIds));
    for (const id of lastViewportRef.current.keys()) {
      if (!visible.has(id)) lastViewportRef.current.delete(id);
    }
    for (const [id, controller] of viewportControllersRef.current) {
      if (!visible.has(id)) {
        controller.abort();
        viewportControllersRef.current.delete(id);
      }
    }
    if (!visible.size) return;

    const triggerReload = () => {
      if (viewportTimerRef.current !== null) {
        window.clearTimeout(viewportTimerRef.current);
      }
      viewportTimerRef.current = window.setTimeout(() => {
        const currentMap = mapRef.current;
        if (!currentMap) return;
        const activeLayers = useStudioStore.getState().layers;
        const truncatedVisible = activeLayers.filter(
          (l) => l.kind === "vector" && l.visible && l.truncated && !l.loading
        );
        if (!truncatedVisible.length) return;

        const b = currentMap.getBounds();
        const zoom = currentMap.getZoom();
        const viewBbox: [number, number, number, number] = [
          Math.max(-180, b.getWest()),
          Math.max(-90, b.getSouth()),
          Math.min(180, b.getEast()),
          Math.min(90, b.getNorth()),
        ];

        for (const lyr of truncatedVisible) {
          const prev = lastViewportRef.current.get(lyr.id);
          if (prev) {
            const zoomDiff = Math.abs(zoom - prev.zoom);
            const insidePrev =
              viewBbox[0] >= prev.bbox[0] &&
              viewBbox[1] >= prev.bbox[1] &&
              viewBbox[2] <= prev.bbox[2] &&
              viewBbox[3] <= prev.bbox[3];
            if (zoomDiff < 0.35 && insidePrev) {
              viewportControllersRef.current.get(lyr.id)?.abort();
              continue;
            }
          }
          const dx = Math.max((viewBbox[2] - viewBbox[0]) * 0.15, 0.002);
          const dy = Math.max((viewBbox[3] - viewBbox[1]) * 0.15, 0.002);
          const padded: [number, number, number, number] = [
            Number(Math.max(-180, viewBbox[0] - dx).toFixed(6)),
            Number(Math.max(-90, viewBbox[1] - dy).toFixed(6)),
            Number(Math.min(180, viewBbox[2] + dx).toFixed(6)),
            Number(Math.min(90, viewBbox[3] + dy).toFixed(6)),
          ];

          viewportControllersRef.current.get(lyr.id)?.abort();
          const ctrl = new AbortController();
          viewportControllersRef.current.set(lyr.id, ctrl);
          void refreshLayerViewport(lyr.id, padded, zoom, ctrl.signal).then((loaded) => {
            if (viewportControllersRef.current.get(lyr.id) !== ctrl) return;
            viewportControllersRef.current.delete(lyr.id);
            if (loaded) lastViewportRef.current.set(lyr.id, { bbox: padded, zoom });
          });
        }
      }, 300);
    };

    map.on("moveend", triggerReload);
    triggerReload();
    return () => {
      if (viewportTimerRef.current !== null) window.clearTimeout(viewportTimerRef.current);
      map.off("moveend", triggerReload);
    };
  }, [refreshLayerViewport, viewportLayerIds]);

  // Interactive mouse tool handlers
  const visibleLayerIds = JSON.stringify(layers.filter((l) => l.visible).map((l) => l.id).sort());
  useLayoutEffect(() => {
    setIdentifyPopup(null);
    return () => { ++identifyRequestSeqRef.current; };
  }, [mapTool, visibleLayerIds, activeSessionId, setIdentifyPopup]);

  useEffect(() => {
    bboxStartRef.current = null;
    setBboxRect(null);
    setPolyVerts([]);
  }, [mapTool, activeSessionId]);

  const dismissIdentify = () => {
    ++identifyRequestSeqRef.current;
    setIdentifyPopup(null);
  };

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (mapTool === "bbox") {
      map.dragPan.disable();
    } else {
      map.dragPan.enable();
    }

    const onClick = async (e: maplibregl.MapMouseEvent) => {
      const { lng, lat } = e.lngLat;
      if (mapTool === "identify") {
        const requestSeq = ++identifyRequestSeqRef.current;
        const visLayers = layers.filter((l) => l.visible).map((l) => ({ path: l.path, type: l.kind }));
        if (!visLayers.length) {
          setToast("请先开启至少一个可见图层");
          return;
        }
        try {
          const res = await api.identify({ lon: lng, lat, zoom: map.getZoom(), layers: visLayers });
          if (requestSeq !== identifyRequestSeqRef.current) return;
          setIdentifyPopup(res);
        } catch (err: any) {
          if (requestSeq === identifyRequestSeqRef.current) setToast(err?.message || "Identify 查询失败");
        }
      } else if (mapTool === "select_fid") {
        const feats = map
          .queryRenderedFeatures(e.point)
          .filter((f) => f.layer.id.startsWith("ogis-") && !SYSTEM_PREFIXES.some((p) => f.layer.id.startsWith(p)));
        const hit = feats[0];
        const fid = hit?.properties?._fid;
        if (typeof fid === "number") {
          const lid = extractBusinessLayerId(hit.layer.id);
          const ownerLayer = layers.find((l) => l.id === lid);
          if (ownerLayer) {
            const ids = activeLayerId === lid ? selectedFids : [];
            setActiveLayerId(lid);
            if (ids.includes(fid)) {
              setSelectedFids(ids.filter((x) => x !== fid));
              clearHighlight();
            } else {
              setSelectedFids([...ids, fid]);
              void highlightAttributeRow(ownerLayer.path, fid, null);
            }
          }
        }
      } else if (mapTool === "polygon") {
        setPolyVerts((prev) => [...prev, [Number(lng.toFixed(6)), Number(lat.toFixed(6))]]);
      }
    };

    const onMouseDown = (e: maplibregl.MapMouseEvent) => {
      if (mapTool !== "bbox") return;
      bboxStartRef.current = [e.point.x, e.point.y];
      setBboxRect([e.point.x, e.point.y, e.point.x, e.point.y]);
    };

    const onMouseMove = (e: maplibregl.MapMouseEvent) => {
      if (mapTool !== "bbox" || !bboxStartRef.current) return;
      const [sx, sy] = bboxStartRef.current;
      setBboxRect([sx, sy, e.point.x, e.point.y]);
    };

    const onMouseUp = (e: maplibregl.MapMouseEvent) => {
      if (mapTool !== "bbox" || !bboxStartRef.current) return;
      const [sx, sy] = bboxStartRef.current;
      bboxStartRef.current = null;
      setBboxRect(null);
      if (Math.abs(e.point.x - sx) < 6 || Math.abs(e.point.y - sy) < 6) return;
      const sw = map.unproject([Math.min(sx, e.point.x), Math.max(sy, e.point.y)]);
      const ne = map.unproject([Math.max(sx, e.point.x), Math.min(sy, e.point.y)]);
      setDrawnAoi([
        Number(sw.lng.toFixed(6)),
        Number(sw.lat.toFixed(6)),
        Number(ne.lng.toFixed(6)),
        Number(ne.lat.toFixed(6)),
      ]);
      setMapTool("pan");
    };

    map.on("click", onClick);
    map.on("mousedown", onMouseDown);
    map.on("mousemove", onMouseMove);
    map.on("mouseup", onMouseUp);
    return () => {
      map.off("click", onClick);
      map.off("mousedown", onMouseDown);
      map.off("mousemove", onMouseMove);
      map.off("mouseup", onMouseUp);
      map.dragPan.enable();
    };
  }, [mapTool, layers, selectedFids, activeLayerId]);

  // Tauri native drag-and-drop absolute file path support
  useEffect(() => {
    if (!isTauri) return;
    let unlisten: (() => void) | null = null;
    let cancelled = false;
    void (async () => {
      const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
      const cleanup = await getCurrentWebviewWindow().onDragDropEvent(async (event) => {
        if (event.payload.type === "drop") {
          for (const filePath of event.payload.paths) {
            await attachAndAddLayer(filePath);
          }
        }
      });
      if (cancelled) cleanup();
      else unlisten = cleanup;
    })();
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [isTauri]);

  // Load attributes drawer when active
  useLayoutEffect(() => {
    setAttrPage(1);
    setAttrQuery("");
  }, [attrLayerPath]);

  useLayoutEffect(() => {
    if (!attrLayerPath) return;
    const controller = new AbortController();
    setAttrRows([]);
    setAttrFields([]);
    setAttrTotal(0);
    setAttrTruncated(false);
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.getAttributes(attrLayerPath, {
          page: attrPage, page_size: 50, query: attrQuery || undefined, signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setAttrFields(res.fields || []);
        setAttrRows(res.rows || []);
        setAttrTotal(res.total || 0);
        setAttrTruncated(Boolean(res.truncated));
      } catch (err: any) {
        if (!controller.signal.aborted) setToast(err?.message || "读取属性表失败");
      }
    }, attrQuery ? 200 : 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [attrLayerPath, attrPage, attrQuery]);

  const finishPolygon = () => {
    if (polyVerts.length < 3) return;
    const ring = [...polyVerts, polyVerts[0]];
    const lons = ring.map((c) => c[0]);
    const lats = ring.map((c) => c[1]);
    setDrawnAoi(
      [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)],
      { type: "Polygon", coordinates: [ring] }
    );
    setPolyVerts([]);
    setMapTool("pan");
  };

  const spatialFiles = files.filter(
    (f) => f.is_spatial || (!f.is_dir && f.name.toLowerCase().endsWith(".csv"))
  );

  const openData = async () => {
    if (!isTauri) {
      setPickerOpen(!pickerOpen);
      return;
    }
    try {
      const paths = await api.pickNativeSpatialFiles();
      for (const path of paths) await attachAndAddLayer(path);
    } catch (error) {
      setToast(error instanceof Error ? error.message : "无法打开数据文件");
    }
  };
  const showStart = layers.length === 0 && basemap === "offline" && mapTool === "pan" && !pickerOpen;
  const tableLayer = layers.find((l) => l.path === attrLayerPath);
  const activeVecLayer =
    layers.find((l) => l.id === activeLayerId && l.kind === "vector") ??
    layers.find((l) => l.kind === "vector") ??
    null;

  return (
    <div className="map-workspace h-full flex flex-col relative">
      <div className="flex-1 relative min-h-0">
        <div
          data-north={env?.preferences?.north_style}
          data-scale={env?.preferences?.scale_style}
          ref={containerRef}
          className={`w-full h-full ${mapTool !== "pan" ? "cursor-crosshair" : ""}`}
        />

        <div className="absolute top-3 left-3 z-10 flex gap-2">
        <button type="button" aria-pressed={hillshadeOverlay} onClick={() => void setHillshadeOverlay(!hillshadeOverlay)}
          className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium shadow-md ${hillshadeOverlay ? "border-teal-700 bg-teal-700 text-white" : "border-slate-300 bg-white text-slate-700"}`}>
          <Layers size={15} /> 山体阴影
        </button>
        </div>

        {missingProvider && (
          <div role="status" className="absolute top-3 left-1/2 -translate-x-1/2 z-20 w-max max-w-[calc(100%-1.5rem)] rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950 shadow-md flex items-center gap-3">
            <span>尚未填写{missingProvider === "CARTO" ? " CARTO API Key" : "天地图 Key (tk)"}，当前使用离线底图。</span>
            <button type="button" onClick={() => setSettingsOpen(true, 2)} className="shrink-0 rounded border border-amber-400 bg-white px-2 py-1 font-medium hover:bg-amber-100">
              前往设置
            </button>
          </div>
        )}

        {mapTool === "polygon" && polyVerts.length >= 3 && (
          <button
            onClick={finishPolygon}
            className="absolute top-3 left-1/2 -translate-x-1/2 z-20 px-3 py-1.5 rounded-full bg-[#0f766e] hover:bg-[#115e59] text-white text-xs font-medium shadow-lg flex items-center gap-1.5 cursor-pointer"
          >
            <Check className="w-3.5 h-3.5" /> 完成绘区 ({polyVerts.length})
          </button>
        )}

        {showStart && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <div className="pointer-events-auto flex flex-col items-center gap-3 p-6 rounded-lg bg-white/85 backdrop-blur-xs border border-[#d8e0dc]">
              <div className="w-12 h-12 rounded-md bg-[#eaf5f3] border border-[#99d5cd] text-[#0f766e] flex items-center justify-center">
                <MapIcon size={24} strokeWidth={1.5} />
              </div>
              <button
                onClick={openData}
                className="px-4 py-1.5 rounded bg-[#0f766e] hover:bg-[#115e59] text-white text-xs font-medium flex items-center gap-1.5"
              >
                <FolderPlus size={14} />
                <span>{isTauri ? "加载空间数据" : "从工作区加载数据"}</span>
              </button>
            </div>
          </div>
        )}

        {/* BBox visual overlay */}
        {bboxRect && (
          <div
            style={{
              left: Math.min(bboxRect[0], bboxRect[2]),
              top: Math.min(bboxRect[1], bboxRect[3]),
              width: Math.abs(bboxRect[2] - bboxRect[0]),
              height: Math.abs(bboxRect[3] - bboxRect[1]),
            }}
            className="absolute border-2 border-[#0f766e] bg-[#0f766e]/15 pointer-events-none z-10"
          />
        )}

        {/* Active selection / highlight / AOI floating clear bar */}
        {(drawnBboxWgs84 || drawnGeometryGeojson || selectedFids.length > 0 || (highlightedFeature && !attrLayerPath)) && (
          <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 bg-white/95 backdrop-blur border border-slate-300 text-slate-800 rounded-full px-3 py-1 shadow-md flex items-center gap-2.5 text-xs">
            {(drawnBboxWgs84 || drawnGeometryGeojson) && (
              <span className="text-indigo-700 font-medium">已框选范围</span>
            )}
            {selectedFids.length > 0 && (
              <span className="text-sky-700 font-medium">已选 {selectedFids.length} 个要素</span>
            )}
            {highlightedFeature && !attrLayerPath && (
              <span className="text-amber-700 font-medium">
                高亮：{formatLayerDisplayName(highlightedFeature.path)} #{highlightedFeature.fid}
              </span>
            )}
            <button
              onClick={() => {
                setDrawnAoi(null, null);
                setSelectedFids([]);
                clearHighlight();
              }}
              className="px-2 py-0.5 rounded-full bg-slate-100 hover:bg-rose-50 hover:text-rose-700 text-slate-700 font-medium cursor-pointer"
            >
              清除框选
            </button>
          </div>
        )}

        {/* Multi-layer container (.gpkg) picker popover */}
        {pendingContainer && (
          <div className="absolute top-3 right-3 z-30 w-80 max-w-[calc(100%-1.5rem)] bg-white rounded-xl shadow-xl border border-slate-200 p-3 text-xs space-y-2 max-h-80 overflow-y-auto">
            <div className="flex items-center justify-between font-semibold text-slate-800">
              <span className="truncate">选择容器子图层：{pendingContainer.name}</span>
              <button onClick={() => setPendingContainer(null)} className="cursor-pointer text-slate-400 hover:text-slate-700">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <p className="text-[11px] text-slate-500">已自动加载前 2 个图层，可按需追加其余 {pendingContainer.layers.length - 2} 个子图层：</p>
            <div className="space-y-1">
              {pendingContainer.layers.map((sub) => (
                <button
                  key={sub.source}
                  onClick={() => void addLayerByPath(sub.source, "vector", { role: pendingContainer.role })}
                  className="w-full text-left px-2 py-1.5 rounded border border-slate-100 hover:bg-sky-50 flex items-center justify-between gap-2 cursor-pointer"
                >
                  <span className="truncate font-medium text-slate-700">{sub.name}</span>
                  <span className="text-[10px] text-slate-400 shrink-0">
                    {sub.geometry_type || "vector"} · {sub.feature_count ?? "?"}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Workspace quick file picker dropdown */}
        {pickerOpen && (
          <div className="absolute top-3 right-3 z-20 w-72 max-w-[calc(100%-1.5rem)] bg-white rounded-xl shadow-xl border border-slate-200 p-3 text-xs space-y-2 max-h-72 overflow-y-auto">
            <div className="flex items-center justify-between font-semibold">
              <span>工作区原始数据叠加对照</span>
              <button onClick={() => setPickerOpen(false)} className="cursor-pointer"><X className="w-3.5 h-3.5" /></button>
            </div>
            {spatialFiles.length === 0 && <div className="space-y-3 p-2">
              <p className="text-sm text-slate-600">当前目录没有可加载的空间数据。</p>
              <button className="text-sky-700 font-medium" onClick={() => { setPickerOpen(false); onSwitchFolder(); }}>切换工作目录</button>
            </div>}
            {spatialFiles.map((f) => (
              <button
                key={f.path}
                onClick={() => {
                  void addLayerByPath(f.path, f.kind === "raster" ? "raster" : "vector", { role: "input" });
                  setPickerOpen(false);
                }}
                className="w-full text-left px-2 py-1.5 rounded hover:bg-sky-50 flex items-center justify-between cursor-pointer"
              >
                <span className="truncate">{f.rel_path}</span>
                <span className="text-[10px] uppercase text-slate-400">{f.kind}</span>
              </button>
            ))}
          </div>
        )}

        {/* Identify Popup */}
        {identifyPopup && (
          <div className="absolute bottom-4 right-4 z-20 w-80 max-h-80 bg-white rounded-xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden text-xs">
            <div className="px-3 py-2 bg-emerald-50 text-emerald-950 border-b border-emerald-100 flex items-center justify-between">
              <span className="font-mono">
                Identify ({identifyPopup.lon.toFixed(4)}, {identifyPopup.lat.toFixed(4)})
              </span>
              <button onClick={dismissIdentify} className="cursor-pointer"><X className="w-3.5 h-3.5" /></button>
            </div>
            <div className="p-2.5 overflow-y-auto space-y-2.5">
              {identifyPopup.results.map((r, i) => (
                <div key={i} className="border border-slate-200 rounded-lg p-2 space-y-1">
                  <div className="font-semibold text-slate-700 truncate">{r.path.split(/[\\/]/).pop()}</div>
                  {r.type === "vector" && (!r.hits || r.hits.length === 0) && <div className="text-slate-400">未命中矢量要素</div>}
                  {r.hits?.map((h) => (
                    <div key={h.fid} className="bg-slate-50 rounded p-1.5 text-[11px] space-y-0.5">
                      <div className="font-mono text-sky-700">FID #{h.fid}</div>
                      {Object.entries(h.properties).slice(0, 8).map(([k, v]) => (
                        <div key={k} className="flex justify-between gap-2">
                          <span className="text-slate-500">{k}</span>
                          <span className="font-mono text-slate-800 truncate">{String(v)}</span>
                        </div>
                      ))}
                    </div>
                  ))}
                  {r.type === "raster" && r.bands?.map((b) => (
                    <div key={b.band} className="flex justify-between text-[11px] bg-slate-50 px-2 py-1 rounded">
                      <span>波段 {b.band}</span>
                      <span className="font-mono font-medium">
                        {b.is_nodata ? "NoData" : `${b.physical_value} ${b.unit || ""}`}
                      </span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
            <div className="px-2.5 py-2 border-t border-slate-200 bg-slate-50 flex justify-end">
              <button
                onClick={() => {
                  setClickedPoint([Number(identifyPopup.lon.toFixed(6)), Number(identifyPopup.lat.toFixed(6))]);
                  dismissIdentify();
                }}
                className="px-2.5 py-1 rounded bg-sky-600 text-white text-[11px] hover:bg-sky-500 cursor-pointer"
              >
                将此点位加入对话上下文
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Bottom ArcGIS Pro Status Strip */}
      <div className="h-7 px-3 bg-[#f8faf9] border-t border-[#d8e0dc] flex items-center justify-between text-[11px] text-[#4b5b63] shrink-0">
        <div className="flex items-center gap-3 font-mono min-w-0">
          <MapCoordinates key={sheetCrs} mapRef={mapRef} cursor={cursor} crs={sheetCrs} />
          <div className="relative shrink-0">
            <button
              ref={crsTriggerRef}
              type="button"
              aria-label={`当前坐标系 ${activeCrs}`}
              aria-expanded={crsMenuOpen}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                if (!crsMenuOpen) {
                  const pos = computeCrsPanelPos();
                  if (pos) setCrsPanelPos(pos);
                  setCustomCrsInput(activeCrs);
                  setPreviewTargetCrs(activeCrs);
                  setCrsQuery("");
                  setCrsError(null);
                  setCrsMenuOpen(true);
                } else {
                  setCrsMenuOpen(false);
                }
              }}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[#cbd5d0] bg-white hover:border-[#0f766e] hover:text-[#0f766e] text-[#172126] cursor-pointer transition-colors"
              title={`切换坐标系 / 目标投影（当前：${activeCrs}）`}
            >
              <span>{activeCrs === "auto_utm" && sheetCrs !== activeCrs ? sheetCrs : activeCrsLabel || formatCrsShortLabel(activeCrs, customCrsPresets)}</span>
              <span aria-hidden="true" className="text-[9px] text-[#6c7b82]">▾</span>
            </button>
            {crsMenuOpen &&
              crsPanelPos &&
              typeof document !== "undefined" &&
              createPortal(
                <div
                  ref={crsPanelRef}
                  role="dialog"
                  aria-label="坐标系 / 目标投影"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => e.stopPropagation()}
                  style={{
                    position: "fixed",
                    bottom: crsPanelPos.bottom,
                    left: crsPanelPos.left,
                    maxHeight: crsPanelPos.maxHeight,
                  }}
                  className="z-[9999] w-[560px] max-w-[calc(100vw-16px)] overflow-y-auto rounded-lg border border-[#d8e0dc] bg-white p-3 shadow-xl text-xs font-sans text-[#172126] space-y-2.5"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">坐标系 / 目标投影</span>
                    <button
                      type="button"
                      onClick={() => setCrsMenuOpen(false)}
                      className="text-[#6c7b82] hover:text-[#172126] cursor-pointer"
                    >
                      <X size={13} />
                    </button>
                  </div>
                  <p className="text-[10px] text-amber-700 bg-amber-50/80 border border-amber-200/70 rounded px-2 py-1 leading-relaxed">
                    状态栏实时显示目标坐标，悬停可查看经纬度。交互底图保留原投影，正式出图时转换数据。
                  </p>
                  <div className="grid grid-cols-[1fr_248px] gap-3 items-start">
                    <div className="space-y-2 min-w-0">
                      <input
                        value={crsQuery}
                        onChange={(e) => setCrsQuery(e.target.value)}
                        placeholder="搜索预设（如 4490、Albers、UTM、青藏）…"
                        className="w-full h-7 px-2 rounded border border-[#d8e0dc] text-[11px] focus:outline-none focus:border-[#0f766e]"
                      />
                      <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
                        {(() => {
                          let all = CRS_PRESETS;
                          try {
                            const safeCustom = Array.isArray(customCrsPresets) ? customCrsPresets : [];
                            all = filterCrsPresets([...safeCustom, ...CRS_PRESETS], crsQuery);
                          } catch {
                            all = CRS_PRESETS;
                          }
                          if (all.length === 0) {
                            return <div className="px-2 py-3 text-center text-[11px] text-[#6c7b82]">无匹配预设，可在下方输入自定义 CRS</div>;
                          }
                          return CRS_GROUPS.map((grp) => {
                            const items = all.filter((p) => p.group === grp.id);
                            if (!items.length) return null;
                            return (
                              <div key={grp.id}>
                                <div className="text-[10px] font-medium text-[#6c7b82] mb-0.5">{grp.label}</div>
                                {items.map((p) => {
                                  const isRecommended = p.value === recommendedCrsValue;
                                  return (
                                    <div key={p.id} className="flex items-center gap-1">
                                      <button
                                        type="button"
                                        onMouseEnter={() => setPreviewTargetCrs(p.value)}
                                        onFocus={() => setPreviewTargetCrs(p.value)}
                                        onClick={() => {
                                          setActiveCrs(p.value, p.shortLabel);
                                          setPreviewTargetCrs(p.value);
                                          setCrsError(null);
                                          setToast(`已切换出图坐标系：${p.label}`);
                                          setCrsMenuOpen(false);
                                        }}
                                        className={`flex-1 min-w-0 text-left px-2 py-1 rounded text-[11px] cursor-pointer flex items-center justify-between gap-1.5 ${
                                          activeCrs === p.value ? "bg-[#eaf5f3] text-[#0f766e] font-medium" : "hover:bg-[#f4f7f6]"
                                        }`}
                                        title={`${p.label}${p.desc ? `\n${p.desc}` : ""}\n${p.value}`}
                                      >
                                        <span className="truncate">{p.label}</span>
                                        <span className="flex items-center gap-1 shrink-0">
                                          {isRecommended && (
                                            <span className="px-1 py-0.2 rounded bg-amber-100 text-amber-800 text-[9px] font-medium">推荐</span>
                                          )}
                                          {p.badge && (
                                            <span className="px-1 py-0.2 rounded bg-slate-100 text-slate-600 text-[9px]">{p.badge}</span>
                                          )}
                                        </span>
                                      </button>
                                      {p.isCustom && (
                                        <button
                                          type="button"
                                          title="删除此自定义预设"
                                          onClick={() => removeCustomCrsPreset(p.id)}
                                          className="p-1 rounded text-[#6c7b82] hover:text-rose-600 hover:bg-rose-50 cursor-pointer shrink-0"
                                        >
                                          <Trash2 size={11} />
                                        </button>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            );
                          });
                        })()}
                      </div>
                    </div>

                    {/* Right: Live 240x150 SVG Projection Preview */}
                    <div className="rounded-md border border-[#e7ece9] bg-[#f8faf9] p-2 space-y-1.5">
                      <div className="flex items-center justify-between text-[10px] text-[#4b5b63]">
                        <span className="font-medium">实时投影预览</span>
                        {previewLoading && <span className="text-[#0f766e]">计算中…</span>}
                      </div>
                      <div className="w-[232px] h-[145px] rounded border border-[#d8e0dc] bg-white overflow-hidden flex items-center justify-center">
                        {previewError ? (
                          <span className="px-2 text-center text-[10px] text-rose-600">{previewError}</span>
                        ) : previewData ? (
                          <svg
                            viewBox={`0 0 ${previewData.width} ${previewData.height}`}
                            className={`w-full h-full transition-opacity ${previewLoading ? "opacity-50" : "opacity-100"}`}
                            aria-label="投影变形预览图"
                          >
                            {previewData.graticules.map((pts, i) => (
                              <polyline key={`g-${i}`} points={pts} fill="none" stroke="#e2e8f0" strokeWidth={0.7} />
                            ))}
                            {previewData.outline.map((pts, i) => (
                              <polyline key={`o-${i}`} points={pts} fill="#cbd5e1" fillOpacity={0.35} stroke="#64748b" strokeWidth={0.8} />
                            ))}
                            {previewData.study_box && (
                              <polygon points={previewData.study_box} fill="#0f766e" fillOpacity={0.18} stroke="#b52a24" strokeWidth={1.4} />
                            )}
                          </svg>
                        ) : (
                          <div className="w-full h-full animate-pulse bg-slate-100" />
                        )}
                      </div>
                      <div className="space-y-0.5 text-[10px] leading-snug">
                        <div className="font-medium text-[#172126] truncate" title={previewData?.name || previewTargetCrs}>
                          {findCrsPreset(previewTargetCrs || activeCrs, customCrsPresets)?.shortLabel || previewData?.resolved_crs || activeCrs}
                        </div>
                        {previewData?.distortion_hint && (
                          <div className="text-[#0f766e]">{previewData.distortion_hint}</div>
                        )}
                        {findCrsPreset(previewTargetCrs || activeCrs, customCrsPresets)?.desc && (
                          <div className="text-[#6c7b82] line-clamp-2">
                            {findCrsPreset(previewTargetCrs || activeCrs, customCrsPresets)?.desc}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const raw = customCrsInput.trim();
                      if (!raw) {
                        setCrsError("请输入 EPSG 代码、PROJ 字符串或 WKT。");
                        return;
                      }
                      setCrsValidating(true);
                      setCrsError(null);
                      try {
                        const res = await api.validateCrs({ crs: raw, lon: cursor.current.lon, lat: cursor.current.lat });
                        const label = customCrsName.trim() || res.resolved_crs;
                        setActiveCrs(res.resolved_crs, label);
                        setToast(`已切换出图坐标系：${label} (${res.resolved_crs})`);
                        setCrsMenuOpen(false);
                      } catch (err: any) {
                        setCrsError(err?.message || "无效的坐标系定义，请检查 EPSG/PROJ/WKT 格式。");
                      } finally {
                        setCrsValidating(false);
                      }
                    }}
                    className="pt-2 border-t border-[#e7ece9] space-y-1.5"
                  >
                    <div className="text-[10px] font-medium text-[#6c7b82]">自定义 CRS（支持 EPSG / PROJ / WKT）</div>
                    <input
                      value={customCrsInput}
                      onChange={(e) => {
                        setCustomCrsInput(e.target.value);
                        if (crsError) setCrsError(null);
                      }}
                      placeholder="EPSG:4326 或 +proj=... 或 WKT"
                      className="w-full h-7 px-2 rounded border border-[#d8e0dc] text-[11px] font-mono focus:outline-none focus:border-[#0f766e]"
                    />
                    <input
                      value={customCrsName}
                      onChange={(e) => setCustomCrsName(e.target.value)}
                      placeholder="可选名称（用于保存为常用，如 我的研究区Albers）"
                      className="w-full h-7 px-2 rounded border border-[#d8e0dc] text-[11px] focus:outline-none focus:border-[#0f766e]"
                    />
                    {crsError && (
                      <div role="alert" className="px-2 py-1 rounded bg-rose-50 border border-rose-200 text-rose-700 text-[11px]">
                        {crsError}
                      </div>
                    )}
                    <div className="flex gap-1.5">
                      <button
                        type="submit"
                        disabled={crsValidating}
                        className="flex-1 h-7 rounded bg-[#0f766e] hover:bg-[#115e59] text-white text-[11px] disabled:opacity-50 cursor-pointer"
                      >
                        {crsValidating ? "校验中…" : "校验并应用"}
                      </button>
                      <button
                        type="button"
                        disabled={crsValidating}
                        onClick={async () => {
                          const raw = customCrsInput.trim();
                          if (!raw) {
                            setCrsError("请先输入要保存的 CRS 定义。");
                            return;
                          }
                          setCrsValidating(true);
                          setCrsError(null);
                          try {
                            const res = await api.validateCrs({ crs: raw, lon: cursor.current.lon, lat: cursor.current.lat });
                            const saved = addCustomCrsPreset({
                              label: customCrsName.trim() || res.name || res.resolved_crs,
                              value: res.resolved_crs,
                            });
                            setActiveCrs(saved.value, saved.shortLabel);
                            setCustomCrsName("");
                            setToast(`已保存并切换出图坐标系：${saved.label}`);
                            setCrsMenuOpen(false);
                          } catch (err: any) {
                            setCrsError(err?.message || "无效的坐标系定义，无法保存。");
                          } finally {
                            setCrsValidating(false);
                          }
                        }}
                        className="px-2.5 h-7 rounded border border-[#0f766e] text-[#0f766e] hover:bg-[#eaf5f3] text-[11px] disabled:opacity-50 cursor-pointer"
                      >
                        保存为常用
                      </button>
                    </div>
                  </form>
                </div>,
                document.body
              )}
          </div>
          {selectedFids.length > 0 && <span className="text-[#0f766e] shrink-0">已选 {selectedFids.length}</span>}
        </div>
        {activeVecLayer && (
          <button
            onClick={() => setAttrLayerPath(attrLayerPath === activeVecLayer.path ? null : activeVecLayer.path)}
            className="px-2 py-0.5 rounded border border-[#d8e0dc] bg-white hover:border-[#99d5cd] text-[#172126] text-[11px]"
          >
            {attrLayerPath === activeVecLayer.path ? "收起属性表" : "属性表"}
          </button>
        )}
      </div>

      {/* Collapsible Attribute Table Drawer */}
      {attrLayerPath && (
        <div className="h-[min(28vh,14rem)] border-t border-slate-300 bg-white flex flex-col shrink-0 text-xs">
          <div className="px-3 py-1.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
            <span className="font-semibold text-slate-700 truncate">
              属性表：{formatLayerDisplayName(attrLayerPath)}（{attrTruncated ? "前 5 万行预览 · " : "共 "}{attrTotal} 条）
            </span>
            <div className="flex items-center gap-2">
              {highlightedFeature && (
                <button
                  onClick={clearHighlight}
                  className="px-2 py-0.5 rounded bg-amber-100 text-amber-800 hover:bg-amber-200 cursor-pointer"
                >
                  清除高亮 (#{highlightedFeature.fid})
                </button>
              )}
              {(attrTotal > 50 || attrPage > 1) && <>
                <button disabled={attrPage <= 1} onClick={() => setAttrPage((page) => page - 1)}>上一页</button>
                <span>第 {attrPage} 页</span>
                <button disabled={attrPage * 50 >= attrTotal} onClick={() => setAttrPage((page) => page + 1)}>下一页</button>
              </>}
              <input
                aria-label="筛选属性"
                value={attrQuery}
                onChange={(e) => {
                  setAttrQuery(e.target.value);
                  setAttrPage(1);
                }}
                placeholder="筛选关键字..."
                className="border border-slate-300 rounded px-2 py-0.5 text-xs"
              />
              <button onClick={() => setAttrLayerPath(null)} className="text-slate-500 hover:text-slate-900 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
          <div className="flex-1 overflow-auto">
            <table className="w-full text-left border-collapse text-[11px]">
              <thead className="sticky top-0 bg-slate-100 border-b border-slate-200">
                <tr>
                  <th className="px-2 py-1 font-mono">_fid</th>
                  {attrFields.map((f) => (
                    <th key={f} className="px-2 py-1 whitespace-nowrap">{f}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {attrRows.map((row) => {
                  const isHl = highlightedFeature?.fid === row._fid && highlightedFeature?.path === attrLayerPath;
                  return (
                    <tr
                      key={row._fid}
                      onClick={() => void highlightAttributeRow(attrLayerPath, row._fid, row._bbox_wgs84)}
                      className={`cursor-pointer ${isHl ? "bg-amber-100/80" : "hover:bg-sky-50"}`}
                    >
                      <td className="px-2 py-1 font-mono text-sky-700 whitespace-nowrap">
                        {tableLayer && <input type="checkbox" className="mr-2 align-middle accent-[#0f766e]"
                          aria-label={"选择要素 " + row._fid}
                          checked={tableLayer.id === activeLayerId && selectedFids.includes(row._fid)}
                          onClick={(event) => event.stopPropagation()}
                          onChange={(event) => {
                            const ids = activeLayerId === tableLayer.id ? selectedFids : [];
                            setActiveLayerId(tableLayer.id);
                            setSelectedFids(event.target.checked ? [...ids, row._fid] : ids.filter((fid) => fid !== row._fid));
                            if (event.target.checked) void highlightAttributeRow(attrLayerPath, row._fid, row._bbox_wgs84);
                            else if (isHl) clearHighlight();
                          }} />}
                        {row._fid}
                      </td>
                      {attrFields.map((f) => (
                        <td key={f} className="px-2 py-1 max-w-[180px] truncate">{String(row[f] ?? "")}</td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

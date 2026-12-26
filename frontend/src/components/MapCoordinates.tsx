import { useEffect, useState, type RefObject } from "react";
import type { Map as LibreMap, MapMouseEvent } from "maplibre-gl";
import { api } from "../api/client";
import { localCoordinates } from "../utils/crsPresets";

interface Position { lon: number; lat: number }

// Isolate pointer changes from MapCanvas and its map layers and attribute table.
export function MapCoordinates({ mapRef, cursor, crs }: {
  mapRef: RefObject<LibreMap | null>; cursor: RefObject<Position>; crs: string;
}) {
  const [label, setLabel] = useState("…");
  const [zoom, setZoom] = useState(5);
  const [hint, setHint] = useState("");
  useEffect(() => {
    let frame = 0;
    let timer = 0;
    let pending = false;
    let lastRequest = -Infinity;
    let pointer: { x: number; y: number } | null = null;
    const controller = new AbortController();
    let map: LibreMap | null = null;
    const update = async () => {
      frame = 0;
      timer = 0;
      const pos = cursor.current;
      const { lon, lat } = pos;
      const wgs = localCoordinates("EPSG:4326", lon, lat)!;
      const local = localCoordinates(crs, lon, lat);
      if (local || crs === "auto_utm") {
        setLabel(local ?? "WGS84 " + wgs);
        setHint(local ? crs + " · WGS84 " + wgs : "载入数据后按图层中心确定 UTM 分带");
        return;
      }
      const delay = 80 - (performance.now() - lastRequest);
      if (delay > 0) {
        timer = window.setTimeout(update, delay);
        return;
      }
      pending = true;
      lastRequest = performance.now();
      try {
        const { x, y, unit } = await api.projectCursor({ crs, lon, lat }, controller.signal);
        if (controller.signal.aborted) return;
        const decimals = unit === "degree" ? 5 : 1;
        const suffix = unit === "degree" ? "°" : unit === "metre" ? " m" : " " + unit;
        setLabel(x.toFixed(decimals) + ", " + y.toFixed(decimals) + suffix);
        setHint(crs + " · WGS84 " + wgs);
      } catch {
        if (controller.signal.aborted) return;
        setLabel("WGS84 " + wgs);
        setHint("目标坐标不可用，显示原始经纬度");
      } finally {
        pending = false;
        if (!controller.signal.aborted && cursor.current !== pos) schedule();
      }
    };
    const schedule = () => {
      if (!frame && !timer && !pending) frame = requestAnimationFrame(update);
    };
    const move = (e: MapMouseEvent) => {
      pointer = { x: e.originalEvent.clientX, y: e.originalEvent.clientY };
      cursor.current = { lon: e.lngLat.wrap().lng, lat: e.lngLat.lat };
      schedule();
    };
    const leave = () => { pointer = null; };
    const afterMove = () => {
      if (!map) return;
      const rect = map.getCanvas().getBoundingClientRect();
      const c = (pointer && pointer.x >= rect.left && pointer.x < rect.right && pointer.y >= rect.top && pointer.y < rect.bottom
        ? map.unproject([pointer.x - rect.left, pointer.y - rect.top]) : map.getCenter()).wrap();
      cursor.current = { lon: c.lng, lat: c.lat };
      setZoom(map.getZoom());
      schedule();
    };
    // Parent MapLibre initialization completes in the same commit.
    frame = requestAnimationFrame(() => {
      frame = 0;
      map = mapRef.current;
      map?.on("mousemove", move);
      map?.on("mouseout", leave);
      map?.on("moveend", afterMove);
      setZoom(map?.getZoom() ?? 5);
      schedule();
    });
    return () => {
      controller.abort();
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      map?.off("mousemove", move);
      map?.off("mouseout", leave);
      map?.off("moveend", afterMove);
    };
  }, [crs, mapRef, cursor]);
  return <><span className="shrink-0">Z{zoom.toFixed(1)}</span>
    <span aria-label="目标坐标读数" className="truncate" title={hint}>{label}</span></>;
}

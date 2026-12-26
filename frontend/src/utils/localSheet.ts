import type { LayerItem } from "../types/studio";
import { isDiscreteColormap, supportsRasterCenter } from "./rasterPalettes";
import { resolveVectorPalette, resolveVectorStyleMode } from "./vectorSymbology";

export function sheetLimitation(targets: LayerItem[], crs: string): string | null {
  if (!targets.length) return "请显示或引用要出图的图层。";
  if (targets.some((l) => l.loading || l.vectorStatsState === "loading")) return "正在读取图层和分级信息…";
  if (targets.some((l) => l.error || l.vectorStatsState)) return "请先处理图层或字段错误。";
  if (crs === "auto_utm") return "无法确定 UTM 分带，请指定目标投影。";
  let themes = 0;
  for (const layer of targets) {
    if (layer.kind === "raster") {
      if (layer.band === 0 || isDiscreteColormap(layer.colormap) || (layer.classifyMethod && layer.classifyMethod !== "continuous")) {
        return "RGB 和分类栅格请使用 Agent。";
      }
      themes++;
    } else {
      const mode = resolveVectorStyleMode(layer);
      if (mode === "single") continue;
      if (mode === "proportional") return "比例符号请使用 Agent。";
      if (!layer.styleField || (mode === "graduated" && layer.breaks.length < 2) ||
          (mode === "unique" && !layer.vectorCategories?.length)) return "请先在符号系统中完成字段设置。";
      themes++;
    }
  }
  if (themes > 1) return "本地模板支持一个专题图层和单色矢量叠加，多专题请使用 Agent。";
  if (targets.length > 32) return "本地模板最多支持 32 个图层。";
  return null;
}

// Deliberately omit geometries, preview URLs and online provider settings.
export function sheetLayer(layer: LayerItem, activeId: string | null, fids: number[]) {
  const base = { kind: layer.kind, path: layer.path, name: layer.name, opacity: layer.opacity };
  if (layer.kind === "raster") {
    return { ...base, band: layer.band, colormap: layer.colormap,
      vcenter: supportsRasterCenter(layer.band, layer.colormap, layer.classifyMethod) ? layer.vcenter : undefined };
  }
  const mode = resolveVectorStyleMode(layer);
  return {
    ...base, mode, field: mode === "single" ? null : layer.styleField,
    color: layer.color, palette: resolveVectorPalette(layer), colormap: layer.vectorColormap,
    breaks: mode === "graduated" ? layer.breaks : [],
    value_range: mode === "continuous" ? layer.vectorRange : undefined,
    categories: mode === "unique" ? layer.vectorCategories : [],
    fids: layer.id === activeId ? fids : [],
    marker: ({ circle: "o", square: "s", triangle: "^", diamond: "D", star: "*", cross: "P" })[layer.pointShape ?? "circle"],
    size: layer.pointSize, stroke: layer.pointStrokeColor, stroke_width: layer.pointStrokeWidth,
  };
}

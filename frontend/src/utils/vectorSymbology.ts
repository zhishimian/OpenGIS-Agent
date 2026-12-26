import type { LayerItem, VectorClassifyMethod, VectorStyleMode } from "../types/studio";
import { getDiscreteColors, getSteppedColors } from "./rasterPalettes";

export const VECTOR_STYLE_MODES: Array<{ id: VectorStyleMode; label: string; pointLineOnly?: boolean }> = [
  { id: "single", label: "单一符号" },
  { id: "unique", label: "唯一值（分类）" },
  { id: "graduated", label: "分级色彩" },
  { id: "continuous", label: "连续色彩" },
  { id: "proportional", label: "比例符号", pointLineOnly: true },
];

export const VECTOR_CLASSIFY_METHODS: Array<{ id: VectorClassifyMethod; label: string }> = [
  { id: "jenks", label: "自然间断点 (Jenks)" },
  { id: "quantile", label: "分位数法" },
  { id: "equal_interval", label: "等间隔" },
  { id: "stddev", label: "标准差" },
  { id: "geometric", label: "几何间隔" },
];

export function resolveVectorStyleMode(layer: Pick<LayerItem, "vectorStyleMode" | "styleField">): VectorStyleMode {
  if (layer.vectorStyleMode) return layer.vectorStyleMode;
  return layer.styleField ? "graduated" : "single";
}

// Only interior edges are MapLibre stops. Jenks can put the maximum in its own class.
export function normalizeVectorBreaks(raw: unknown, range?: [number, number] | null): number[] {
  if (!Array.isArray(raw) || raw.length < 2) return [];
  const min = range?.[0] ?? raw[0];
  const max = range?.[1] ?? raw[raw.length - 1];
  if (!Number.isFinite(min) || !Number.isFinite(max) || max < min) return [];
  const edges = [min];
  for (const value of raw.slice(1, -1)) {
    if (Number.isFinite(value) && value > edges[edges.length - 1] && value <= max) edges.push(value);
  }
  return [...edges, max];
}

export function vectorColors(mode: VectorStyleMode, colormap: string, classes: number): string[] {
  if (mode === "unique") return getDiscreteColors(colormap) ?? getSteppedColors(colormap, 8);
  const colors = getSteppedColors(colormap, classes);
  return classes === 1 ? colors.slice(0, 1) : colors;
}

export function resolveVectorPalette(layer: Pick<LayerItem, "palette" | "vectorColormap" | "vectorStyleMode" | "vectorNumClasses">): string[] {
  if (layer.palette && layer.palette.length > 0) return layer.palette;
  if (layer.vectorColormap) {
    return vectorColors(layer.vectorStyleMode ?? "graduated", layer.vectorColormap, layer.vectorNumClasses ?? 5);
  }
  return ["#eff6ff", "#93c5fd", "#3b82f6", "#1d4ed8", "#1e3a8a"];
}

/**
 * 生成矢量图层的 MapLibre 颜色表达式（支持 single / unique / graduated / continuous / proportional）。
 */
export function buildVectorColorExpression(layer: LayerItem, symbolFor?: (color: string) => string): any {
  const mode = resolveVectorStyleMode(layer);
  const field = layer.styleField;
  const output = symbolFor ?? ((color: string) => color);
  if (mode === "single" || !field) return output(layer.color);

  const palette = resolveVectorPalette(layer);
  if (palette.length === 0) return output(layer.color);

  if (mode === "unique") {
    const cats = [...new Set((layer.vectorCategories || []).map(String))].slice(0, 32);
    if (cats.length === 0) return output(layer.color);
    const expr: any[] = ["match", ["to-string", ["get", field]]];
    for (let i = 0; i < cats.length; i++) {
      expr.push(cats[i], output(palette[i % palette.length]));
    }
    expr.push(output("#94a3b8")); // fallback for "other" / null
    return expr;
  }

  if (mode === "graduated") {
    const breaks = normalizeVectorBreaks(layer.breaks);
    if (breaks.length < 2) return output(layer.color);
    if (breaks.length === 2 || palette.length === 1) return output(palette[0]);
    const expr: any[] = ["step", ["to-number", ["get", field], breaks[0]], output(palette[0])];
    for (let i = 1; i < Math.min(breaks.length - 1, palette.length); i++) {
      expr.push(breaks[i], output(palette[i]));
    }
    return expr;
  }

  if (mode === "continuous") {
    if (!layer.vectorRange) return layer.color;
    const [minV, maxV] = layer.vectorRange;
    if (!Number.isFinite(minV) || !Number.isFinite(maxV) || maxV <= minV) return palette[0] || layer.color;
    const expr: any[] = ["interpolate", ["linear"], ["to-number", ["get", field], minV]];
    const n = palette.length;
    if (n === 1) return palette[0];
    expr.push(minV, palette[0]);
    for (let i = 1; i < n - 1; i++) {
      const stopVal = minV + (i / (n - 1)) * (maxV - minV);
      if (stopVal > expr[expr.length - 2] && stopVal < maxV) expr.push(stopVal, palette[i]);
    }
    expr.push(maxV, palette[n - 1]);
    return expr;
  }

  // proportional: keep single color by default
  return output(layer.color);
}

/**
 * 生成点图层的 MapLibre `circle-radius` 表达式（比例符号：3~18px）。
 */
export function buildPointRadiusExpression(layer: LayerItem): any {
  const mode = resolveVectorStyleMode(layer);
  const field = layer.styleField;
  if (mode !== "proportional" || !field || !layer.vectorRange) return layer.pointSize ?? 5;
  const [minV, maxV] = layer.vectorRange;
  if (!Number.isFinite(minV) || !Number.isFinite(maxV) || maxV <= minV) return 8;
  return ["interpolate", ["linear"], ["to-number", ["get", field], minV], minV, 3, maxV, 18];
}

/**
 * 生成线图层的 MapLibre `line-width` 表达式（比例符号：1~8px）。
 */
export function buildLineWidthExpression(layer: LayerItem): any {
  const mode = resolveVectorStyleMode(layer);
  const field = layer.styleField;
  if (mode !== "proportional" || !field || !layer.vectorRange) return 1.6;
  const [minV, maxV] = layer.vectorRange;
  if (!Number.isFinite(minV) || !Number.isFinite(maxV) || maxV <= minV) return 3;
  return ["interpolate", ["linear"], ["to-number", ["get", field], minV], minV, 1, maxV, 8];
}

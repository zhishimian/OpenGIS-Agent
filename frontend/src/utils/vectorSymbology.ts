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

export function resolveVectorPalette(layer: Pick<LayerItem, "palette" | "vectorColormap" | "vectorStyleMode" | "vectorNumClasses">): string[] {
  if (layer.palette && layer.palette.length > 0) return layer.palette;
  if (layer.vectorColormap) {
    if (layer.vectorStyleMode === "unique") {
      return getDiscreteColors(layer.vectorColormap) || getSteppedColors(layer.vectorColormap, 8);
    }
    return getSteppedColors(layer.vectorColormap, layer.vectorNumClasses ?? 5);
  }
  return ["#eff6ff", "#93c5fd", "#3b82f6", "#1d4ed8", "#1e3a8a"];
}

/**
 * 生成矢量图层的 MapLibre 颜色表达式（支持 single / unique / graduated / continuous / proportional）。
 */
export function buildVectorColorExpression(layer: LayerItem): any {
  const mode = resolveVectorStyleMode(layer);
  const field = layer.styleField;
  if (mode === "single" || !field) return layer.color;

  const palette = resolveVectorPalette(layer);
  if (palette.length === 0) return layer.color;

  if (mode === "unique") {
    const cats = (layer.vectorCategories || []).slice(0, 32);
    if (cats.length === 0) return layer.color;
    const expr: any[] = ["match", ["to-string", ["get", field]]];
    for (let i = 0; i < cats.length; i++) {
      expr.push(cats[i], palette[i % palette.length]);
    }
    expr.push("#94a3b8"); // fallback for "other" / null
    return expr;
  }

  if (mode === "graduated") {
    if (!layer.breaks || layer.breaks.length < 2) return layer.color;
    const expr: any[] = ["step", ["coalesce", ["to-number", ["get", field]], 0], palette[0]];
    for (let i = 1; i < Math.min(layer.breaks.length - 1, palette.length); i++) {
      expr.push(layer.breaks[i], palette[i]);
    }
    return expr;
  }

  if (mode === "continuous") {
    if (!layer.vectorRange) return layer.color;
    const [minV, maxV] = layer.vectorRange;
    if (!Number.isFinite(minV) || !Number.isFinite(maxV) || maxV <= minV) return palette[0] || layer.color;
    const expr: any[] = ["interpolate", ["linear"], ["coalesce", ["to-number", ["get", field]], minV]];
    const n = palette.length;
    if (n === 1) return palette[0];
    for (let i = 0; i < n; i++) {
      const stopVal = minV + (i / (n - 1)) * (maxV - minV);
      expr.push(Number(stopVal.toFixed(6)), palette[i]);
    }
    return expr;
  }

  // proportional: keep single color by default
  return layer.color;
}

/**
 * 生成点图层的 MapLibre `circle-radius` 表达式（比例符号：3~18px）。
 */
export function buildPointRadiusExpression(layer: LayerItem): any {
  const mode = resolveVectorStyleMode(layer);
  const field = layer.styleField;
  if (mode !== "proportional" || !field || !layer.vectorRange) return 5;
  const [minV, maxV] = layer.vectorRange;
  if (!Number.isFinite(minV) || !Number.isFinite(maxV) || maxV <= minV) return 8;
  return ["interpolate", ["linear"], ["coalesce", ["to-number", ["get", field]], minV], minV, 3, maxV, 18];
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
  return ["interpolate", ["linear"], ["coalesce", ["to-number", ["get", field]], minV], minV, 1, maxV, 8];
}

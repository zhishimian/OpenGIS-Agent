import type {
  LayoutBBox,
  LayoutElements,
  LayoutFontFamily,
  LayoutShapeAnnotation,
  LayoutShapeKind,
  LayoutSpec,
  LayoutTextAnnotation,
} from "../types/studio";
import { JOURNAL_CANVAS_PRESETS, type JournalCanvasPresetOption } from "./cartographyOptions";

export type CanvasPresetOption = JournalCanvasPresetOption;
export const CANVAS_PRESETS: CanvasPresetOption[] = [
  ...JOURNAL_CANVAS_PRESETS.filter((p) => p.id !== "auto"),
  { id: "custom", label: "自定义尺寸" },
];

export type ResizeHandle = "nw" | "ne" | "sw" | "se";

export type LayoutElementKind =
  | "title"
  | "panel_title"
  | "legend"
  | "colorbar"
  | "scale_bar"
  | "north_arrow"
  | "text_annotation"
  | "shape_annotation"
  | "panel";

export type LayoutElementKey =
  | "title"
  | "legend"
  | "scale_bar"
  | "north_arrow"
  | `panel_title_inst:${string}`
  | `legend_inst:${string}`
  | `colorbar_inst:${string}`
  | `scale_bar_inst:${string}`
  | `north_arrow_inst:${string}`
  | `text_annotation:${string}`
  | `shape_annotation:${string}`
  | `panel:${string}`;

export const FONT_FAMILY_CSS: Record<LayoutFontFamily, string> = {
  auto: 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif',
  times: '"Times New Roman", "Songti SC", "SimSun", serif',
  arial: 'Arial, Helvetica, "PingFang SC", "Microsoft YaHei", sans-serif',
  song: '"Songti SC", "STSong", "SimSun", serif',
  hei: '"PingFang SC", "Heiti SC", "Microsoft YaHei", "SimHei", sans-serif',
  kai: '"Kaiti SC", "STKaiti", "KaiTi", "LXGW WenKai", serif',
  mono: 'Menlo, Consolas, Monaco, "Liberation Mono", monospace',
};

export const FONT_FAMILY_OPTIONS: Array<{ value: LayoutFontFamily; label: string }> = [
  { value: "auto", label: "默认" },
  { value: "times", label: "Times New Roman" },
  { value: "arial", label: "Arial" },
  { value: "song", label: "宋体" },
  { value: "hei", label: "黑体" },
  { value: "kai", label: "楷体" },
  { value: "mono", label: "等宽" },
];

export interface CssPercentRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface EditableElementSummary {
  key: LayoutElementKey;
  label: string;
  kind: LayoutElementKind;
  bbox: LayoutBBox | null;
  visible: boolean;
  panelId?: string;
  instanceId?: string;
}

export interface LayoutHistoryState {
  past: LayoutSpec[];
  present: LayoutSpec;
  future: LayoutSpec[];
}

export const MIN_ELEMENT_SIZE = 0.03;
const MAX_HISTORY = 40;

const DEFAULT_FALLBACK_BBOX: Record<Exclude<LayoutElementKind, "panel">, LayoutBBox> = {
  title: [0.25, 0.90, 0.75, 0.96],
  panel_title: [0.20, 0.82, 0.50, 0.88],
  legend: [0.74, 0.14, 0.95, 0.42],
  colorbar: [0.15, 0.04, 0.65, 0.10],
  scale_bar: [0.08, 0.08, 0.28, 0.14],
  north_arrow: [0.85, 0.76, 0.93, 0.89],
  text_annotation: [0.35, 0.45, 0.65, 0.55],
  shape_annotation: [0.38, 0.38, 0.58, 0.56],
};

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

export function cloneSpec<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function bboxArea(bbox: LayoutBBox | null): number {
  if (!bbox) return 0;
  return Math.max(0, bbox[2] - bbox[0]) * Math.max(0, bbox[3] - bbox[1]);
}

/**
 * 将后端 bottom-left 归一化坐标 `[x0, y0, x1, y1]` 转为前端 CSS top-left 百分比矩形。
 */
export function bboxToCssPercent(bbox: LayoutBBox): CssPercentRect {
  const x0 = clamp01(bbox[0]);
  const y0 = clamp01(bbox[1]);
  const x1 = clamp01(Math.max(x0, bbox[2]));
  const y1 = clamp01(Math.max(y0, bbox[3]));
  return {
    left: round4(x0 * 100),
    top: round4((1 - y1) * 100),
    width: round4((x1 - x0) * 100),
    height: round4((y1 - y0) * 100),
  };
}

/**
 * 将前端 CSS top-left 归一化坐标 `[left, top, right, bottom]`（0~1）转回后端 bottom-left `LayoutBBox`。
 */
export function cssNormToBbox(left: number, top: number, right: number, bottom: number): LayoutBBox {
  const x0 = clamp01(Math.min(left, right));
  const x1 = clamp01(Math.max(left, right));
  const y0 = clamp01(1 - Math.max(top, bottom));
  const y1 = clamp01(1 - Math.min(top, bottom));
  return [round4(x0), round4(y0), round4(x1), round4(y1)];
}

/**
 * 归一化并钳制边界框至 `[0, 1]`，并保证宽高不小于 `minSize`（若原框大于画布则钳至 `1`）。
 */
export function clampBbox(bbox: LayoutBBox, minSize: number = MIN_ELEMENT_SIZE): LayoutBBox {
  const effMin = Math.max(0, Math.min(1, minSize));
  let x0 = clamp01(bbox[0]);
  let y0 = clamp01(bbox[1]);
  let x1 = clamp01(bbox[2]);
  let y1 = clamp01(bbox[3]);

  if (x1 < x0) [x0, x1] = [x1, x0];
  if (y1 < y0) [y0, y1] = [y1, y0];

  if (x1 - x0 < effMin) {
    if (x0 + effMin <= 1) {
      x1 = x0 + effMin;
    } else {
      x1 = 1;
      x0 = Math.max(0, 1 - effMin);
    }
  }
  if (y1 - y0 < effMin) {
    if (y0 + effMin <= 1) {
      y1 = y0 + effMin;
    } else {
      y1 = 1;
      y0 = Math.max(0, 1 - effMin);
    }
  }
  return [round4(x0), round4(y0), round4(x1), round4(y1)];
}

/**
 * 根据屏幕 top-left 坐标系下的拖拽位移 `(dxNorm, dyNorm)` 平移 bottom-left `bbox`，自动边界钳制。
 */
export function moveBbox(
  origin: LayoutBBox,
  dxNorm: number,
  dyNorm: number,
  minSize: number = MIN_ELEMENT_SIZE
): LayoutBBox {
  const safe = clampBbox(origin, minSize);
  const w = safe[2] - safe[0];
  const h = safe[3] - safe[1];
  const x0 = Math.max(0, Math.min(1 - w, safe[0] + dxNorm));
  const y0 = Math.max(0, Math.min(1 - h, safe[1] - dyNorm));
  return [round4(x0), round4(y0), round4(x0 + w), round4(y0 + h)];
}

/**
 * 根据屏幕 top-left 坐标系下的四角拖拽位移 `(dxNorm, dyNorm)` 缩放 bottom-left `bbox`。
 */
export function resizeBbox(
  origin: LayoutBBox,
  handle: ResizeHandle,
  dxNorm: number,
  dyNorm: number,
  minSize: number = MIN_ELEMENT_SIZE
): LayoutBBox {
  const effMin = Math.max(0.01, Math.min(1, minSize));
  let [x0, y0, x1, y1] = clampBbox(origin, effMin);

  if (handle === "nw" || handle === "sw") {
    x0 = Math.max(0, Math.min(x1 - effMin, x0 + dxNorm));
  }
  if (handle === "ne" || handle === "se") {
    x1 = Math.max(x0 + effMin, Math.min(1, x1 + dxNorm));
  }
  if (handle === "nw" || handle === "ne") {
    y1 = Math.max(y0 + effMin, Math.min(1, y1 - dyNorm));
  }
  if (handle === "sw" || handle === "se") {
    y0 = Math.max(0, Math.min(y1 - effMin, y0 - dyNorm));
  }

  return [round4(clamp01(x0)), round4(clamp01(y0)), round4(clamp01(x1)), round4(clamp01(y1))];
}

/**
 * 列出可编辑元素（优先使用多实例数组，旧版单面板 JSON 自动回退到单例字段）。
 */
export function listEditableElements(spec: LayoutSpec): EditableElementSummary[] {
  const el = spec.elements;
  const items: EditableElementSummary[] = [
    { key: "title", label: "主标题", kind: "title", bbox: el.title.bbox, visible: el.title.visible },
  ];

  for (const pt of el.panel_titles || []) {
    items.push({
      key: `panel_title_inst:${pt.id}`,
      label: pt.label || `子图标题 · ${pt.panel_id}`,
      kind: "panel_title",
      bbox: pt.bbox,
      visible: pt.visible,
      panelId: pt.panel_id,
      instanceId: pt.id,
    });
  }

  if (el.legends && el.legends.length > 0) {
    for (const lg of el.legends) {
      items.push({
        key: `legend_inst:${lg.id}`,
        label: lg.label || `图例 · ${lg.panel_id}`,
        kind: "legend",
        bbox: lg.bbox,
        visible: lg.visible,
        panelId: lg.panel_id,
        instanceId: lg.id,
      });
    }
  } else {
    items.push({ key: "legend", label: "图例", kind: "legend", bbox: el.legend.bbox, visible: el.legend.visible });
  }

  for (const cb of el.colorbars || []) {
    items.push({
      key: `colorbar_inst:${cb.id}`,
      label: cb.label || `色条 · ${cb.panel_id}`,
      kind: "colorbar",
      bbox: cb.bbox,
      visible: cb.visible,
      panelId: cb.panel_id,
      instanceId: cb.id,
    });
  }

  if (el.scale_bars && el.scale_bars.length > 0) {
    for (const sb of el.scale_bars) {
      items.push({
        key: `scale_bar_inst:${sb.id}`,
        label: sb.label || `比例尺 · ${sb.panel_id}`,
        kind: "scale_bar",
        bbox: sb.bbox,
        visible: sb.visible,
        panelId: sb.panel_id,
        instanceId: sb.id,
      });
    }
  } else {
    items.push({
      key: "scale_bar",
      label: "比例尺",
      kind: "scale_bar",
      bbox: el.scale_bar.bbox,
      visible: el.scale_bar.visible,
    });
  }

  if (el.north_arrows && el.north_arrows.length > 0) {
    for (const na of el.north_arrows) {
      items.push({
        key: `north_arrow_inst:${na.id}`,
        label: na.label || `指北针 · ${na.panel_id}`,
        kind: "north_arrow",
        bbox: na.bbox,
        visible: na.visible,
        panelId: na.panel_id,
        instanceId: na.id,
      });
    }
  } else {
    items.push({
      key: "north_arrow",
      label: "指北针",
      kind: "north_arrow",
      bbox: el.north_arrow.bbox,
      visible: el.north_arrow.visible,
    });
  }

  for (const ann of el.text_annotations || []) {
    items.push({
      key: `text_annotation:${ann.id}`,
      label: `文本框 · ${(ann.text || "空").slice(0, 8)}`,
      kind: "text_annotation",
      bbox: ann.bbox,
      visible: ann.visible,
      instanceId: ann.id,
    });
  }

  for (const sh of el.shape_annotations || []) {
    items.push({
      key: `shape_annotation:${sh.id}`,
      label: sh.shape === "arrow" ? `箭头 · ${sh.id.slice(-4)}` : `高亮框 · ${sh.id.slice(-4)}`,
      kind: "shape_annotation",
      bbox: sh.bbox,
      visible: sh.visible,
      instanceId: sh.id,
    });
  }

  for (const panel of el.map_panels || []) {
    items.push({
      key: `panel:${panel.id}`,
      label: `地图面板 · ${panel.name}`,
      kind: "panel",
      bbox: panel.bbox,
      visible: panel.visible,
      panelId: panel.id,
    });
  }

  return items;
}

/**
 * 将可见且有有效 `bbox` 的元素按面积从大到小排序（面积越小越靠上层 `z-index` 越高）。
 */
export function sortOverlayElementsByArea(items: EditableElementSummary[]): EditableElementSummary[] {
  return [...items]
    .filter((item) => item.visible && item.bbox !== null)
    .sort((a, b) => bboxArea(b.bbox) - bboxArea(a.bbox));
}

/** Compare only the active item against siblings while dragging. Map frames and shapes are intentional backdrops. */
export function findLayoutConflicts(items: EditableElementSummary[], key: LayoutElementKey | null, live?: LayoutBBox) {
  const relevant = (item: EditableElementSummary) => item.visible && item.kind !== "panel" && item.kind !== "shape_annotation";
  const active = items.find((item) => item.key === key && relevant(item));
  const a = live ?? active?.bbox;
  if (!active || !a) return [];
  return items.filter((other) => {
    const b = other.bbox;
    if (!b || other.key === key || !relevant(other)) return false;
    const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
    const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
    return w > 0 && h > 0 && w * h >= 0.1 * Math.min(bboxArea(a), bboxArea(b));
  });
}

export function getDefaultBboxForKey(key: LayoutElementKey): LayoutBBox {
  if (key.startsWith("shape_annotation:")) return [...DEFAULT_FALLBACK_BBOX.shape_annotation] as LayoutBBox;
  if (key.startsWith("text_annotation:")) return [...DEFAULT_FALLBACK_BBOX.text_annotation] as LayoutBBox;
  if (key.startsWith("panel:")) return [0.08, 0.12, 0.92, 0.86];
  if (key.startsWith("panel_title_inst:")) return [...DEFAULT_FALLBACK_BBOX.panel_title] as LayoutBBox;
  if (key.startsWith("colorbar_inst:")) return [...DEFAULT_FALLBACK_BBOX.colorbar] as LayoutBBox;
  if (key === "legend" || key.startsWith("legend_inst:")) return [...DEFAULT_FALLBACK_BBOX.legend] as LayoutBBox;
  if (key === "scale_bar" || key.startsWith("scale_bar_inst:")) return [...DEFAULT_FALLBACK_BBOX.scale_bar] as LayoutBBox;
  if (key === "north_arrow" || key.startsWith("north_arrow_inst:")) return [...DEFAULT_FALLBACK_BBOX.north_arrow] as LayoutBBox;
  return [...DEFAULT_FALLBACK_BBOX.title] as LayoutBBox;
}

function mirrorFirstSingleton(next: LayoutSpec): void {
  const el = next.elements;
  if (el.legends && el.legends.length > 0) {
    const first = el.legends[0];
    el.legend = { bbox: first.bbox, title: first.title, fontsize: first.fontsize, visible: first.visible };
  }
  if (el.scale_bars && el.scale_bars.length > 0) {
    const first = el.scale_bars[0];
    el.scale_bar = { bbox: first.bbox, style: first.style, visible: first.visible };
  }
  if (el.north_arrows && el.north_arrows.length > 0) {
    const first = el.north_arrows[0];
    el.north_arrow = { bbox: first.bbox, style: first.style, visible: first.visible };
  }
}

export function setElementBbox(spec: LayoutSpec, key: LayoutElementKey, bbox: LayoutBBox): LayoutSpec {
  const next = cloneSpec(spec);
  const clamped = clampBbox(bbox);
  const el = next.elements;
  if (key === "title") el.title.bbox = clamped;
  else if (key === "legend") el.legend.bbox = clamped;
  else if (key === "scale_bar") el.scale_bar.bbox = clamped;
  else if (key === "north_arrow") el.north_arrow.bbox = clamped;
  else if (key.startsWith("panel_title_inst:")) {
    const id = key.slice("panel_title_inst:".length);
    const target = el.panel_titles?.find((x) => x.id === id);
    if (target) target.bbox = clamped;
  } else if (key.startsWith("legend_inst:")) {
    const id = key.slice("legend_inst:".length);
    const target = el.legends?.find((x) => x.id === id);
    if (target) target.bbox = clamped;
  } else if (key.startsWith("colorbar_inst:")) {
    const id = key.slice("colorbar_inst:".length);
    const target = el.colorbars?.find((x) => x.id === id);
    if (target) target.bbox = clamped;
  } else if (key.startsWith("scale_bar_inst:")) {
    const id = key.slice("scale_bar_inst:".length);
    const target = el.scale_bars?.find((x) => x.id === id);
    if (target) target.bbox = clamped;
  } else if (key.startsWith("north_arrow_inst:")) {
    const id = key.slice("north_arrow_inst:".length);
    const target = el.north_arrows?.find((x) => x.id === id);
    if (target) target.bbox = clamped;
  } else if (key.startsWith("text_annotation:")) {
    const id = key.slice("text_annotation:".length);
    const target = el.text_annotations?.find((x) => x.id === id);
    if (target) target.bbox = clamped;
  } else if (key.startsWith("shape_annotation:")) {
    const id = key.slice("shape_annotation:".length);
    const target = el.shape_annotations?.find((x) => x.id === id);
    if (target) target.bbox = clamped;
  } else if (key.startsWith("panel:")) {
    const pid = key.slice("panel:".length);
    const target = el.map_panels.find((p) => p.id === pid);
    if (target) target.bbox = clamped;
  }
  mirrorFirstSingleton(next);
  return next;
}

export function setElementVisible(spec: LayoutSpec, key: LayoutElementKey, visible: boolean): LayoutSpec {
  const next = cloneSpec(spec);
  const el = next.elements;
  const ensureBox = (obj: { bbox: LayoutBBox | null; visible: boolean }) => {
    obj.visible = visible;
    if (visible && !obj.bbox) obj.bbox = getDefaultBboxForKey(key);
  };

  if (key === "title") ensureBox(el.title);
  else if (key === "legend") ensureBox(el.legend);
  else if (key === "scale_bar") ensureBox(el.scale_bar);
  else if (key === "north_arrow") ensureBox(el.north_arrow);
  else if (key.startsWith("panel_title_inst:")) {
    const target = el.panel_titles?.find((x) => x.id === key.slice("panel_title_inst:".length));
    if (target) ensureBox(target);
  } else if (key.startsWith("legend_inst:")) {
    const target = el.legends?.find((x) => x.id === key.slice("legend_inst:".length));
    if (target) ensureBox(target);
  } else if (key.startsWith("colorbar_inst:")) {
    const target = el.colorbars?.find((x) => x.id === key.slice("colorbar_inst:".length));
    if (target) ensureBox(target);
  } else if (key.startsWith("scale_bar_inst:")) {
    const target = el.scale_bars?.find((x) => x.id === key.slice("scale_bar_inst:".length));
    if (target) ensureBox(target);
  } else if (key.startsWith("north_arrow_inst:")) {
    const target = el.north_arrows?.find((x) => x.id === key.slice("north_arrow_inst:".length));
    if (target) ensureBox(target);
  } else if (key.startsWith("text_annotation:")) {
    const target = el.text_annotations?.find((x) => x.id === key.slice("text_annotation:".length));
    if (target) ensureBox(target);
  } else if (key.startsWith("shape_annotation:")) {
    const target = el.shape_annotations?.find((x) => x.id === key.slice("shape_annotation:".length));
    if (target) ensureBox(target);
  } else if (key.startsWith("panel:")) {
    const target = el.map_panels.find((p) => p.id === key.slice("panel:".length));
    if (target) target.visible = visible;
  }
  mirrorFirstSingleton(next);
  return next;
}

export function createLayoutHistory(initial: LayoutSpec): LayoutHistoryState {
  return { past: [], present: cloneSpec(initial), future: [] };
}

export function commitLayoutChange(history: LayoutHistoryState, nextSpec: LayoutSpec): LayoutHistoryState {
  if (JSON.stringify(history.present.elements) === JSON.stringify(nextSpec.elements) &&
      JSON.stringify(history.present.canvas) === JSON.stringify(nextSpec.canvas)) {
    return { ...history, present: cloneSpec(nextSpec) };
  }
  const past = [...history.past, cloneSpec(history.present)];
  if (past.length > MAX_HISTORY) {
    past.shift();
  }
  return {
    past,
    present: cloneSpec(nextSpec),
    future: [],
  };
}

export function undoLayout(history: LayoutHistoryState): LayoutHistoryState {
  if (history.past.length === 0) return history;
  const previous = history.past[history.past.length - 1];
  return {
    past: history.past.slice(0, -1),
    present: cloneSpec(previous),
    future: [cloneSpec(history.present), ...history.future],
  };
}

export function redoLayout(history: LayoutHistoryState): LayoutHistoryState {
  if (history.future.length === 0) return history;
  const next = history.future[0];
  return {
    past: [...history.past, cloneSpec(history.present)],
    present: cloneSpec(next),
    future: history.future.slice(1),
  };
}

export function addTextAnnotation(
  spec: LayoutSpec,
  partial: Partial<LayoutTextAnnotation> = {}
): { spec: LayoutSpec; id: string; key: LayoutElementKey } {
  const next = cloneSpec(spec);
  const list = next.elements.text_annotations ? [...next.elements.text_annotations] : [];
  const id = partial.id || `text_${Date.now().toString(36)}_${list.length + 1}`;
  const entry: LayoutTextAnnotation = {
    id,
    text: partial.text ?? "双击右侧编辑文字",
    bbox: partial.bbox ? clampBbox(partial.bbox) : ([0.35, 0.45, 0.65, 0.55] as LayoutBBox),
    visible: partial.visible ?? true,
    fontsize: partial.fontsize ?? 12,
    font_family: partial.font_family ?? "auto",
    color: partial.color ?? "#1f2328",
    bold: partial.bold ?? false,
    italic: partial.italic ?? false,
    align: partial.align ?? "center",
    bg_mode: partial.bg_mode ?? "none",
  };
  list.push(entry);
  next.elements.text_annotations = list;
  return { spec: next, id, key: `text_annotation:${id}` };
}

export function updateTextAnnotation(
  spec: LayoutSpec,
  id: string,
  patch: Partial<LayoutTextAnnotation>
): LayoutSpec {
  const next = cloneSpec(spec);
  const list = next.elements.text_annotations;
  if (!list) return next;
  const target = list.find((x) => x.id === id);
  if (!target) return next;
  Object.assign(target, patch);
  return next;
}

export function removeTextAnnotation(spec: LayoutSpec, id: string): LayoutSpec {
  const next = cloneSpec(spec);
  next.elements.text_annotations = (next.elements.text_annotations || []).filter((x) => x.id !== id);
  return next;
}

export function addShapeAnnotation(
  spec: LayoutSpec,
  shape: LayoutShapeKind,
  partial: Partial<LayoutShapeAnnotation> = {}
): { spec: LayoutSpec; id: string; key: LayoutElementKey } {
  const next = cloneSpec(spec);
  const list = next.elements.shape_annotations ? [...next.elements.shape_annotations] : [];
  const id = partial.id || `${shape}_${Date.now().toString(36)}_${list.length + 1}`;
  const entry: LayoutShapeAnnotation = {
    id,
    shape,
    bbox: partial.bbox ? clampBbox(partial.bbox) : ([0.38, 0.38, 0.58, 0.56] as LayoutBBox),
    visible: partial.visible ?? true,
    stroke_color: partial.stroke_color ?? "#d64541",
    line_width: partial.line_width ?? (shape === "arrow" ? 1.4 : 1.8),
    line_style: partial.line_style ?? "solid",
    fill_color: partial.fill_color ?? "none",
    ...(shape === "arrow"
      ? {
          arrow_direction: partial.arrow_direction ?? "tr",
          arrow_head_style: partial.arrow_head_style ?? "triangle",
          arrow_head_size: partial.arrow_head_size ?? 8,
        }
      : {}),
  };
  list.push(entry);
  next.elements.shape_annotations = list;
  return { spec: next, id, key: `shape_annotation:${id}` };
}

export function updateShapeAnnotation(
  spec: LayoutSpec,
  id: string,
  patch: Partial<LayoutShapeAnnotation>
): LayoutSpec {
  const next = cloneSpec(spec);
  const list = next.elements.shape_annotations;
  if (!list) return next;
  const target = list.find((x) => x.id === id);
  if (!target) return next;
  Object.assign(target, patch);
  return next;
}

export function removeShapeAnnotation(spec: LayoutSpec, id: string): LayoutSpec {
  const next = cloneSpec(spec);
  next.elements.shape_annotations = (next.elements.shape_annotations || []).filter((x) => x.id !== id);
  return next;
}

export function nudgeElementBbox(
  spec: LayoutSpec,
  key: LayoutElementKey,
  dx: number,
  dyScreen: number
): LayoutSpec {
  const item = listEditableElements(spec).find((el) => el.key === key);
  if (!item?.bbox) return spec;
  return setElementBbox(spec, key, moveBbox(item.bbox, dx, dyScreen));
}

export function restoreInitialElements(spec: LayoutSpec): LayoutSpec {
  const next = cloneSpec(spec);
  next.elements = cloneSpec(spec.initial_elements) as LayoutElements;
  return next;
}

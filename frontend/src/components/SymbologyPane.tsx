import { useEffect, useState } from "react";
import { Palette, Plus, Save, Trash2 } from "lucide-react";
import { useStudioStore } from "../store/useStudioStore";
import { CRS_GROUPS, CRS_PRESETS } from "../utils/crsPresets";
import type { LayerItem, RasterClassifyMethod, VectorClassifyMethod, VectorStyleMode } from "../types/studio";
import {
  CONTINUOUS_RASTER_RAMPS,
  createCustomRampId,
  deleteCustomRasterRamp,
  DISCRETE_RASTER_RAMPS,
  getContinuousCss,
  getCustomRampStops,
  getDiscreteColors,
  RAMP_CATEGORY_TABS,
  RASTER_CLASSIFY_METHODS,
  readCustomRasterRamps,
  saveCustomRasterRamp,
  isDiscreteColormap,
  stripCmapReverse,
  supportsRasterCenter,
  type RampCategory,
} from "../utils/rasterPalettes";
import {
  VECTOR_CLASSIFY_METHODS,
  VECTOR_STYLE_MODES,
  normalizeVectorBreaks,
  resolveVectorPalette,
  resolveVectorStyleMode,
} from "../utils/vectorSymbology";

const VECTOR_SWATCHES = [
  "#0f766e", "#0284c7", "#1d4ed8", "#4338ca", "#7c3aed", "#be185d",
  "#dc2626", "#ea580c", "#b45309", "#ca8a04", "#15803d", "#0d9488",
  "#475569", "#1e293b", "#64748b", "#92400e", "#e11d48", "#3b82f6",
];

const CATEGORY_GROUP_META: Array<{ id: Exclude<RampCategory, "qualitative">; label: string }> = [
  { id: "sequential", label: "顺序渐变" },
  { id: "diverging", label: "两极发散" },
  { id: "value", label: "明暗色阶" },
  { id: "terrain", label: "地形水深" },
];

function PalettePicker({
  activeId,
  initialTab = "all",
  allowQualitative = true,
  onPick,
}: {
  activeId: string;
  initialTab?: "all" | RampCategory;
  allowQualitative?: boolean;
  onPick: (id: string) => void;
}) {
  const [catTab, setCatTab] = useState<"all" | RampCategory>(initialTab);
  const [customEditorOpen, setCustomEditorOpen] = useState(() => Boolean(getCustomRampStops(activeId)));
  const [customLabel, setCustomLabel] = useState("我的色带");
  const [customStops, setCustomStops] = useState<string[]>(() => getCustomRampStops(activeId) ?? ["#1D4ED8", "#F8FAFC", "#DC2626"]);
  const [savedRamps, setSavedRamps] = useState(readCustomRasterRamps);
  const { base: activeBase, reversed: isReversed } = stripCmapReverse(activeId);
  const activeCustomStops = getCustomRampStops(activeId);
  useEffect(() => {
    if (activeCustomStops) {
      setCustomStops(activeCustomStops);
      setCustomEditorOpen(true);
      const saved = readCustomRasterRamps().find((ramp) => ramp.id === activeBase);
      if (saved) setCustomLabel(saved.label);
    }
  }, [activeId]);
  const tabs = allowQualitative ? RAMP_CATEGORY_TABS : RAMP_CATEGORY_TABS.filter((t) => t.id !== "qualitative");
  const continuousGroups = CATEGORY_GROUP_META.filter((g) => catTab === "all" || catTab === g.id)
    .map((g) => ({
      ...g,
      ramps: CONTINUOUS_RASTER_RAMPS.filter((r) => r.category === g.id),
    }))
    .filter((g) => g.ramps.length > 0);
  const showQualitative = allowQualitative && (catTab === "all" || catTab === "qualitative");

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-1">
        <div className="flex flex-wrap gap-1">
          {tabs.map((tab) => {
            const active = catTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setCatTab(tab.id)}
                className={`px-2 py-0.5 rounded text-[11px] border cursor-pointer transition-colors ${
                  active
                    ? "bg-[#0f766e] border-[#0f766e] text-white font-medium"
                    : "bg-white border-[#d8e0dc] text-[#4b5b63] hover:bg-[#f2f6f5]"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          aria-pressed={isReversed}
          title="反转当前色带顺序（追加或移除 _r）"
          onClick={() => onPick(isReversed ? activeBase : `${activeBase}_r`)}
          className={`px-2 py-0.5 rounded text-[11px] border shrink-0 cursor-pointer transition-colors ${
            isReversed
              ? "bg-[#eaf5f3] border-[#0f766e] text-[#0f766e] font-medium"
              : "bg-white border-[#d8e0dc] text-[#4b5b63] hover:bg-[#f2f6f5]"
          }`}
        >
          反转
        </button>
      </div>

      <div className="max-h-60 overflow-y-auto space-y-3 pr-0.5">
        <section className="rounded border border-[#e7ece9] bg-[#f8faf9] p-2 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              aria-expanded={customEditorOpen}
              onClick={() => setCustomEditorOpen((open) => !open)}
              className="text-[11px] font-medium text-[#172126] hover:text-[#0f766e]"
            >
              {customEditorOpen ? "收起自定义色带" : "编辑自定义色带"}
            </button>
            <div className="w-24 h-3 rounded-[2px] border border-[#cbd5d0]" style={{ background: getContinuousCss((createCustomRampId(customStops) ?? "viridis") + (isReversed ? "_r" : "")) }} />
          </div>
          {customEditorOpen && (
            <div className="space-y-2">
              <div className="space-y-1">
                {customStops.map((stop, index) => (
                  <div key={index} className="flex items-center gap-2">
                    <span className="w-12 text-[10px] text-[#6c7b82]">{index === 0 ? "低值" : index === customStops.length - 1 ? "高值" : `色标 ${index}`}</span>
                    <input
                      type="color"
                      aria-label={`色带颜色 ${index + 1}`}
                      value={stop}
                      onChange={(event) => {
                        const hex = event.target.value.toUpperCase();
                        setCustomStops((current) => current.map((color, i) => i === index ? hex : color));
                      }}
                      className="w-7 h-6 p-0.5 rounded border border-[#d8e0dc] bg-white cursor-pointer"
                    />
                    <span className="flex-1 font-mono text-[10px] text-[#6c7b82]">{stop}</span>
                    <button
                      type="button"
                      aria-label={`删除色标 ${index + 1}`}
                      disabled={customStops.length <= 2}
                      onClick={() => setCustomStops((current) => current.filter((_, i) => i !== index))}
                      className="p-1 rounded text-[#849299] hover:bg-white hover:text-rose-600 disabled:opacity-35"
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                ))}
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={customStops.length >= 8}
                  onClick={() => setCustomStops((current) => [...current.slice(0, -1), "#7C9B92", current[current.length - 1]])}
                  className="h-6 px-2 rounded border border-[#d8e0dc] bg-white text-[10px] text-[#4b5b63] flex items-center gap-1 disabled:opacity-40"
                >
                  <Plus size={11} /> 添加色标
                </button>
                <input
                  value={customLabel}
                  onChange={(event) => setCustomLabel(event.target.value)}
                  aria-label="自定义色带名称"
                  maxLength={40}
                  placeholder="色带名称"
                  className="min-w-0 flex-1 h-6 px-1.5 rounded border border-[#d8e0dc] bg-white text-[10px]"
                />
                <button
                  type="button"
                  onClick={() => {
                    const ramp = saveCustomRasterRamp(customLabel, customStops);
                    if (!ramp) {
                      useStudioStore.getState().setToast("本地保存失败，可点击“仅应用到当前图层”。");
                      return;
                    }
                    setSavedRamps(readCustomRasterRamps());
                    onPick(isReversed ? ramp.id + "_r" : ramp.id);
                  }}
                  className="h-6 px-2 rounded bg-[#0f766e] text-white text-[10px] flex items-center gap-1"
                >
                  <Save size={11} /> 应用并保存
                </button>
              </div>
              <button
                type="button"
                onClick={() => {
                  const id = createCustomRampId(customStops);
                  if (id) onPick(isReversed ? id + "_r" : id);
                }}
                className="text-[10px] text-[#0f766e] hover:underline"
              >
                仅应用到当前图层
              </button>
            </div>
          )}
          {savedRamps.length > 0 && (
            <div className="border-t border-[#e7ece9] pt-2 space-y-1">
              <div className="text-[10px] font-medium text-[#6c7b82]">我的色带</div>
              {savedRamps.map((ramp) => (
                <div key={ramp.id} className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => { setCustomStops(ramp.stops); setCustomLabel(ramp.label); onPick(isReversed ? ramp.id + "_r" : ramp.id); }}
                    className={`min-w-0 flex-1 flex items-center gap-2 p-1 rounded text-left border ${activeBase === ramp.id ? "bg-[#eaf5f3] border-[#99d5cd]" : "border-transparent hover:bg-white"}`}
                  >
                    <span className="flex-1 h-2.5 rounded-[2px] border border-[#cbd5d0]" style={{ background: getContinuousCss(isReversed ? ramp.id + "_r" : ramp.id) }} />
                    <span className="w-20 truncate text-[10px] text-[#172126]">{ramp.label}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`删除色带 ${ramp.label}`}
                    onClick={() => setSavedRamps(deleteCustomRasterRamp(ramp.id))}
                    className="p-1 rounded text-[#849299] hover:bg-white hover:text-rose-600"
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        {continuousGroups.map((group) => (
          <div key={group.id} className="space-y-1">
            <div className="text-[11px] font-medium text-[#6c7b82]">{group.label}</div>
            <div className="space-y-1">
              {group.ramps.map((r) => {
                const active = activeBase === r.id;
                const displayId = isReversed ? `${r.id}_r` : r.id;
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => onPick(displayId)}
                    className={`w-full flex items-center gap-2 p-1.5 rounded border cursor-pointer ${
                      active ? "bg-[#eaf5f3] border-[#99d5cd]" : "border-transparent hover:bg-[#f8faf9]"
                    }`}
                  >
                    <div className="flex-1 h-3 rounded-[2px] border border-[#cbd5d0]" style={{ background: getContinuousCss(displayId) }} />
                    <span className="w-24 text-left text-[11px] text-[#172126] truncate">{r.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}

        {showQualitative && (
          <div className="space-y-1">
            <div className="text-[11px] font-medium text-[#6c7b82]">离散 / 分类色带</div>
            <div className="space-y-1">
              {DISCRETE_RASTER_RAMPS.map((r) => {
                const active = activeBase === r.id;
                const displayId = isReversed ? r.id + "_r" : r.id;
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => onPick(displayId)}
                    className={`w-full flex items-center gap-2 p-1.5 rounded border cursor-pointer ${
                      active ? "bg-[#eaf5f3] border-[#99d5cd]" : "border-transparent hover:bg-[#f8faf9]"
                    }`}
                  >
                    <div className="flex-1 h-3 rounded-[2px] flex overflow-hidden border border-[#cbd5d0]">
                      {(getDiscreteColors(displayId) ?? r.colors).map((c, i) => (
                        <span key={i} className="flex-1 h-full" style={{ background: c }} />
                      ))}
                    </div>
                    <span className="w-24 text-left text-[11px] text-[#172126] truncate">{r.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function formatBreakValue(value: number): string {
  return Number.isFinite(value) ? String(value) : "…";
}

function GraduatedBreaksEditor({
  breaks,
  palette,
  onApply,
}: {
  breaks: number[];
  palette: string[];
  onApply: (breaks: number[]) => void;
}) {
  // Each layer, field and set of edges owns its draft from the first render.
  const [draft, setDraft] = useState(() => breaks.slice(1, -1).map(String));

  if (breaks.length < 2 || !breaks.every(Number.isFinite)) {
    return (
      <div className="p-2 rounded border border-[#e7ece9] bg-[#f8faf9] text-[11px] text-[#6c7b82]">
        选择数值字段后显示分级阈值
      </div>
    );
  }

  const edges = [breaks[0], ...draft.map((value) => (value.trim() ? Number(value) : Number.NaN)), breaks[breaks.length - 1]];
  const valid =
    edges.length === breaks.length &&
    edges.every(Number.isFinite) &&
    edges.every((value, index) => index === 0 || value > edges[index - 1] ||
      (index === edges.length - 1 && value === edges[index - 1] && value === breaks[index - 1]));
  const classCount = breaks.length - 1;
  const changed = draft.some((v, i) => v !== String(breaks[i + 1]));
  if (classCount === 1) {
    return <div className="flex items-center gap-2 text-[11px] text-[#4b5b63]">
      <span className="w-3 h-3 rounded-sm" style={{ background: palette[0] }} />
      {breaks[0] === breaks[1] ? "唯一数值 " + breaks[0] : "分级范围 " + breaks[0] + " 至 " + breaks[1]}（1 级）
    </div>;
  }

  return (
    <div className="p-2 rounded border border-[#e7ece9] bg-[#f8faf9] space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="text-[11px] font-medium text-[#4b5b63]">分级阈值</div>
          <div className="text-[10px] text-[#849299] tabular">数据范围 {formatBreakValue(breaks[0])} 至 {formatBreakValue(breaks[breaks.length - 1])}</div>
        </div>
        <span className="text-[10px] text-[#849299]">{classCount} 级</span>
      </div>
      <div className="space-y-1">
        {Array.from({ length: classCount }, (_, index) => {
          const start = edges[index];
          const end = edges[index + 1];
          const last = index === classCount - 1;
          const rangeLabel = last && start === end ? "= " + formatBreakValue(end)
            : formatBreakValue(start) + " ≤ x " + (last ? "≤ " : "< ") + formatBreakValue(end);
          return (
            <div key={index} className="grid grid-cols-[12px_1fr_92px] items-center gap-1.5 text-[10px]">
              <span className="h-3 rounded-[2px] border border-black/10" style={{ background: palette[index % palette.length] || "#94a3b8" }} />
              <span className="text-[#4b5b63] tabular truncate" title={rangeLabel}>
                {rangeLabel}
              </span>
              {index < classCount - 1 ? (
                <input
                  type="number"
                  step="any"
                  aria-label={"第 " + (index + 1) + " 级与第 " + (index + 2) + " 级之间的阈值"}
                  value={draft[index] ?? ""}
                  onChange={(event) => {
                    const next = [...draft];
                    next[index] = event.target.value;
                    setDraft(next);
                  }}
                  className="w-full h-6 px-1.5 rounded border border-[#d8e0dc] bg-white text-right text-[10px] tabular"
                />
              ) : (
                <span className="text-right text-[10px] text-[#849299]">最大值</span>
              )}
            </div>
          );
        })}
      </div>
      {!valid && <div role="alert" className="text-[10px] text-[#b42318]">阈值须在数据范围内，从小到大排列且不能重复。</div>}
      <div className="flex justify-end gap-1.5">
        <button
          type="button"
          disabled={!changed}
          onClick={() => setDraft(breaks.slice(1, -1).map(String))}
          className="px-2 py-1 rounded border border-[#d8e0dc] bg-white text-[10px] text-[#4b5b63] cursor-pointer disabled:opacity-50"
        >
          重置
        </button>
        <button
          type="button"
          disabled={!valid || !changed}
          onClick={() => onApply(edges)}
          className="px-2 py-1 rounded bg-[#0f766e] text-white text-[10px] disabled:opacity-50 cursor-pointer"
        >
          应用阈值
        </button>
      </div>
      <div className="text-[10px] leading-snug text-[#849299]">点击“应用阈值”更新地图。更换字段、分类方法或分级数会重新计算阈值。</div>
    </div>
  );
}

export function VectorSymbologySection({
  layer,
  onSetColor,
  onSetPointStyle,
  onUpdateVectorStyle,
  onSetVectorColormap,
  onSetVectorBreaks,
  onToggleExport,
}: {
  layer: Pick<
    LayerItem,
    | "id"
    | "color"
    | "fields"
    | "geometryType"
    | "styleField"
    | "palette"
    | "vectorStyleMode"
    | "vectorStatsState"
    | "breaks"
    | "vectorClassifyMethod"
    | "vectorNumClasses"
    | "vectorCategories"
    | "vectorRange"
    | "vectorColormap"
    | "useStyleForExport"
    | "pointShape"
    | "pointSize"
    | "pointStrokeColor"
    | "pointStrokeWidth"
  >;
  onSetColor: (id: string, color: string) => void;
  onSetPointStyle?: (
    id: string,
    patch: { pointShape?: LayerItem["pointShape"]; pointSize?: number; pointStrokeColor?: string; pointStrokeWidth?: number }
  ) => void;
  onUpdateVectorStyle: (
    id: string,
    patch: {
      mode?: VectorStyleMode;
      field?: string | null;
      classifyMethod?: VectorClassifyMethod;
      numClasses?: number;
      colormap?: string;
    }
  ) => void | Promise<void>;
  onSetVectorColormap: (id: string, colormap: string) => void;
  onSetVectorBreaks: (id: string, breaks: number[]) => void;
  onToggleExport: (id: string, enabled: boolean) => void;
}) {
  const mode = resolveVectorStyleMode(layer);
  const gtype = (layer.geometryType || "").toLowerCase();
  const isPointOrLine = gtype.includes("point") || gtype.includes("line");
  const availableModes = VECTOR_STYLE_MODES.filter((m) => !m.pointLineOnly || isPointOrLine || mode === "proportional");
  const effMethod: VectorClassifyMethod = layer.vectorClassifyMethod ?? "jenks";
  const effClasses = layer.vectorNumClasses ?? 5;
  const activeColormap = layer.vectorColormap || (mode === "unique" ? "pub_lulc" : "nordic_snow");
  const previewPalette = resolveVectorPalette(layer);
  const breaks = normalizeVectorBreaks(layer.breaks);

  return (
    <>
      <div className="space-y-1.5">
        <label className="block text-[11px] font-medium text-[#4b5b63]">渲染方式</label>
        <select
          aria-label="矢量渲染方式"
          value={mode}
          onChange={(e) => {
            const nextMode = e.target.value as VectorStyleMode;
            const nextField = nextMode === "single" ? null : layer.styleField || layer.fields[0] || null;
            void onUpdateVectorStyle(layer.id, { mode: nextMode, field: nextField });
          }}
          className="w-full h-7 px-2 rounded border border-[#d8e0dc] bg-white text-xs"
        >
          {availableModes.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
      </div>

      {mode !== "single" && (
        <div className="space-y-1.5">
          <label className="block text-[11px] font-medium text-[#4b5b63]">符号字段</label>
          <select
            aria-label="符号字段"
            value={layer.styleField || ""}
            onChange={(e) => void onUpdateVectorStyle(layer.id, { mode, field: e.target.value || null })}
            className="w-full h-7 px-2 rounded border border-[#d8e0dc] bg-white text-xs"
          >
            <option value="">请选择字段…</option>
            {layer.fields.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        </div>
      )}

      {layer.vectorStatsState && (
        <div role="status" className="flex items-center justify-between gap-2 text-[11px] text-[#4b5b63]">
          {layer.vectorStatsState === "loading" ? "正在计算字段统计…" : layer.vectorStatsState === "error"
            ? <>字段统计失败，暂用单色显示。<button type="button" className="text-[#0f766e] underline"
                onClick={() => void onUpdateVectorStyle(layer.id, {})}>重试</button></>
            : mode === "unique" ? "该字段没有可用的分类值。" : "该字段没有可用数值，请更换字段或选择唯一值。"}
        </div>
      )}

      {(mode === "single" || mode === "proportional") && (
        <div className="space-y-1.5">
          <div className="text-[11px] text-[#4b5b63]">基础色</div>
          <div className="flex flex-wrap items-center gap-1.5">
            {VECTOR_SWATCHES.map((hex) => (
              <button
                key={hex}
                type="button"
                onClick={() => onSetColor(layer.id, hex)}
                className={`w-6 h-6 rounded-[3px] border-2 cursor-pointer ${
                  layer.color === hex ? "border-[#172126] scale-105" : "border-white shadow-xs"
                }`}
                style={{ background: hex }}
                title={hex}
              />
            ))}
            <label
              title={`自定义颜色（当前 ${layer.color}）`}
              className="w-6 h-6 rounded-[3px] border border-dashed border-[#849299] bg-white hover:border-[#0f766e] flex items-center justify-center cursor-pointer relative overflow-hidden"
            >
              <span className="text-[11px] leading-none text-[#4b5b63] select-none">+</span>
              <input
                type="color"
                aria-label="自定义颜色"
                value={/^#[0-9a-fA-F]{6}$/.test(layer.color) ? layer.color : "#0f766e"}
                onChange={(e) => onSetColor(layer.id, e.target.value)}
                className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
              />
            </label>
          </div>
        </div>
      )}

      {gtype.includes("point") && onSetPointStyle && (
        <div className="p-2 rounded border border-[#e7ece9] bg-[#f8faf9] space-y-1.5 text-[11px]">
          <div className="font-medium text-[#4b5b63]">点样式</div>
          {mode === "continuous" && <div>连续色彩使用圆形点，切换渲染方式后恢复原形状。</div>}
          {mode === "proportional" && <div>点大小由字段值决定。</div>}
          <div className="grid grid-cols-2 gap-1.5">
            <select
              aria-label="点形状"
              disabled={mode === "continuous"}
              value={mode === "continuous" ? "circle" : layer.pointShape || "circle"}
              onChange={(e) => onSetPointStyle(layer.id, { pointShape: e.target.value as LayerItem["pointShape"] })}
              className="h-7 px-1.5 rounded border border-[#d8e0dc] bg-white"
            >
              <option value="circle">圆形</option>
              <option value="square">方形</option>
              <option value="triangle">三角形</option>
              <option value="diamond">菱形</option>
              <option value="star">星形</option>
              <option value="cross">十字</option>
            </select>
            <input
              type="number"
              aria-label="点大小"
              disabled={mode === "proportional"}
              min={2}
              max={18}
              step={0.5}
              value={layer.pointSize ?? 5}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v) && v >= 2 && v <= 18) onSetPointStyle(layer.id, { pointSize: v });
              }}
              className="h-7 px-1.5 rounded border border-[#d8e0dc] bg-white tabular"
              title="点大小 (2~18)"
            />
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-[#6c7b82] shrink-0">描边</span>
            <input
              type="color"
              aria-label="点描边色"
              value={layer.pointStrokeColor || "#ffffff"}
              onChange={(e) => onSetPointStyle(layer.id, { pointStrokeColor: e.target.value })}
              className="w-6 h-6 p-0.5 rounded border border-[#d8e0dc] bg-white cursor-pointer"
            />
            <input
              type="number"
              aria-label="点描边宽"
              min={0}
              max={3}
              step={0.5}
              value={layer.pointStrokeWidth ?? 1}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v) && v >= 0 && v <= 3) onSetPointStyle(layer.id, { pointStrokeWidth: v });
              }}
              className="flex-1 h-6 px-1.5 rounded border border-[#d8e0dc] bg-white tabular"
            />
          </div>
        </div>
      )}

      {mode === "proportional" && layer.vectorRange && (
        <div className="p-2 rounded bg-[#f8faf9] border border-[#e7ece9] text-[11px] text-[#4b5b63] space-y-0.5 tabular">
          <div>
            数值范围：{layer.vectorRange[0].toFixed(2)} ~ {layer.vectorRange[1].toFixed(2)}
          </div>
          <div className="text-[10px] text-[#6c7b82]">
            {gtype.includes("line") ? "线宽线性映射：1px ~ 8px" : "圆点半径线性映射：3px ~ 18px"}
          </div>
        </div>
      )}

      {mode === "graduated" && (
        <>
          <div className="grid grid-cols-[1fr_68px] gap-2">
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-[#4b5b63]">分类方法</label>
              <select
                aria-label="分类方法"
                value={effMethod}
                onChange={(e) =>
                  void onUpdateVectorStyle(layer.id, { classifyMethod: e.target.value as VectorClassifyMethod })
                }
                className="w-full h-7 px-1.5 rounded border border-[#d8e0dc] bg-white text-xs"
              >
                {VECTOR_CLASSIFY_METHODS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-[#4b5b63]">分级数</label>
              <select
                aria-label="分级数"
                value={effClasses}
                onChange={(e) => void onUpdateVectorStyle(layer.id, { numClasses: Number(e.target.value) })}
                className="w-full h-7 px-1.5 rounded border border-[#d8e0dc] bg-white text-xs tabular"
              >
                {[3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
                  <option key={n} value={n}>
                    {n} 级
                  </option>
                ))}
              </select>
            </div>
          </div>

          {!layer.vectorStatsState && <GraduatedBreaksEditor
            key={JSON.stringify([layer.id, layer.styleField, breaks])}
            breaks={breaks}
            palette={previewPalette}
            onApply={(breaks) => onSetVectorBreaks(layer.id, breaks)}
          />}

          <PalettePicker
            key="vector-graduated-picker"
            activeId={activeColormap}
            initialTab="all"
            allowQualitative={true}
            onPick={(id) => onSetVectorColormap(layer.id, id)}
          />
        </>
      )}

      {mode === "unique" && (
        <>
          <PalettePicker
            key="vector-unique-picker"
            activeId={activeColormap}
            initialTab="qualitative"
            allowQualitative={true}
            onPick={(id) => onSetVectorColormap(layer.id, id)}
          />
          {layer.vectorCategories && layer.vectorCategories.length > 0 && (
            <div className="space-y-1 pt-1 border-t border-[#e7ece9]">
              <div className="text-[11px] font-medium text-[#6c7b82]">
                类目预览（{layer.vectorCategories.length} 项）
              </div>
              <div className="max-h-36 overflow-y-auto space-y-1">
                {layer.vectorCategories.slice(0, 12).map((cat, idx) => (
                  <div key={cat} className="flex items-center gap-2 text-[11px] text-[#172126]">
                    <span
                      className="w-3 h-3 rounded-[2px] border border-[#cbd5d0] shrink-0"
                      style={{ background: previewPalette[idx % previewPalette.length] }}
                    />
                    <span className="truncate">{cat}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {mode === "continuous" && (
        <>
          <PalettePicker
            key="vector-continuous-picker"
            activeId={activeColormap}
            initialTab="all"
            allowQualitative={false}
            onPick={(id) => onSetVectorColormap(layer.id, id)}
          />
          {layer.vectorRange && (
            <div className="text-[10px] text-[#6c7b82] tabular">
              平滑映射范围：{layer.vectorRange[0].toFixed(2)} ~ {layer.vectorRange[1].toFixed(2)}
            </div>
          )}
        </>
      )}

      <label className="flex items-start gap-2 p-2 rounded border border-[#e7ece9] bg-[#f8faf9] cursor-pointer">
        <input
          type="checkbox"
          checked={Boolean(layer.useStyleForExport)}
          onChange={(e) => onToggleExport(layer.id, e.target.checked)}
          className="mt-0.5 accent-[#0f766e]"
        />
        <span className="space-y-0.5">
          <span className="block text-[11px] font-medium text-[#172126]">出图时使用此符号配色</span>
          <span className="block text-[10px] leading-snug text-[#6c7b82]">
            开启后，AI 生成专题图时将优先按此字段、分类方法与色带配色
          </span>
        </span>
      </label>
    </>
  );
}

export function RasterSymbologySection({
  layer,
  onUpdateStyle,
  onToggleExport,
  onSetVcenter,
}: {
  layer: {
    id: string;
    band: number;
    bandCount: number;
    colormap: string;
    classifyMethod?: RasterClassifyMethod;
    numClasses?: number;
    useColormapForExport?: boolean;
    vcenter?: number | null;
  };
  onUpdateStyle: (
    id: string,
    band: number,
    colormap: string,
    classifyMethod?: RasterClassifyMethod,
    numClasses?: number
  ) => void;
  onToggleExport: (id: string, enabled: boolean) => void;
  onSetVcenter?: (id: string, vcenter: number | null) => void;
}) {
  const isQual = isDiscreteColormap(layer.colormap);
  const effMethod: RasterClassifyMethod = layer.classifyMethod ?? (isQual ? "unique" : "continuous");
  const effClasses = layer.numClasses ?? 5;
  const showClassCount = !["continuous", "unique"].includes(effMethod);

  return (
    <>
      <div className="space-y-1.5">
        <label className="block text-[11px] font-medium text-[#4b5b63]">波段</label>
        <select
          value={layer.band}
          onChange={(e) => onUpdateStyle(layer.id, Number(e.target.value), layer.colormap, effMethod, effClasses)}
          className="w-full h-7 px-2 rounded border border-[#d8e0dc] bg-white text-xs"
        >
          {layer.bandCount >= 3 && <option value={0}>RGB 合成</option>}
          {Array.from({ length: layer.bandCount }, (_, i) => i + 1).map((b) => (
            <option key={b} value={b}>
              波段 {b}
            </option>
          ))}
        </select>
      </div>

      {/* ArcGIS-style classification controls */}
      <div className="grid grid-cols-[1fr_68px] gap-2">
        <div className="space-y-1">
          <label className="block text-[11px] font-medium text-[#4b5b63]">分类方式</label>
          <select
            aria-label="分类方式"
            value={effMethod}
            onChange={(e) =>
              onUpdateStyle(layer.id, layer.band, layer.colormap, e.target.value as RasterClassifyMethod, effClasses)
            }
            className="w-full h-7 px-1.5 rounded border border-[#d8e0dc] bg-white text-xs"
          >
            {RASTER_CLASSIFY_METHODS.map((m) => (
              <option key={m.id} value={m.id} disabled={isQual && m.id === "continuous"}>
                {m.label}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <label className="block text-[11px] font-medium text-[#4b5b63]">分级数</label>
          <select
            aria-label="分级数"
            disabled={!showClassCount}
            value={effClasses}
            onChange={(e) =>
              onUpdateStyle(layer.id, layer.band, layer.colormap, effMethod, Number(e.target.value))
            }
            className="w-full h-7 px-1.5 rounded border border-[#d8e0dc] bg-white text-xs disabled:opacity-45 tabular"
          >
            {[3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
              <option key={n} value={n}>
                {n} 级
              </option>
            ))}
          </select>
        </div>
      </div>

      <PalettePicker
        activeId={layer.colormap}
        initialTab="all"
        allowQualitative={true}
        onPick={(id) => {
          const pickedIsQual = isDiscreteColormap(id);
          const nextMethod: RasterClassifyMethod = pickedIsQual
            ? effMethod === "continuous"
              ? "unique"
              : effMethod
            : isQual && effMethod === "unique"
              ? "continuous"
              : effMethod;
          onUpdateStyle(layer.id, layer.band, id, nextMethod, effClasses);
        }}
      />

      {onSetVcenter && supportsRasterCenter(layer.band, layer.colormap, effMethod) && (
        <div className="flex items-center justify-between gap-2 p-2 rounded border border-[#e7ece9] bg-[#f8faf9]">
          <label className="text-[11px] font-medium text-[#4b5b63] shrink-0">中心值 (vcenter)</label>
          <input
            type="number"
            step="any"
            placeholder="自动 (跨0取0)"
            value={layer.vcenter ?? ""}
            onChange={(e) => {
              const raw = e.target.value.trim();
              if (!raw) onSetVcenter(layer.id, null);
              else {
                const v = Number(raw);
                if (Number.isFinite(v)) onSetVcenter(layer.id, v);
              }
            }}
            className="w-24 h-6 px-1.5 rounded border border-[#d8e0dc] bg-white text-[11px] tabular"
          />
        </div>
      )}

      <label className="flex items-start gap-2 p-2 rounded border border-[#e7ece9] bg-[#f8faf9] cursor-pointer">
        <input
          type="checkbox"
          checked={Boolean(layer.useColormapForExport)}
          onChange={(e) => onToggleExport(layer.id, e.target.checked)}
          className="mt-0.5 accent-[#0f766e]"
        />
        <span className="space-y-0.5">
          <span className="block text-[11px] font-medium text-[#172126]">出图时使用此色带</span>
          <span className="block text-[10px] leading-snug text-[#6c7b82]">
            开启后，AI 生成专题图时将优先按此色带与分类方式配色；关闭则由 AI 自动配色
          </span>
        </span>
      </label>
    </>
  );
}

export function SymbologyPane() {
  const {
    layers,
    activeLayerId,
    selectedLayerPaths,
    setLayerOpacity,
    setLayerColor,
    updateVectorStyle,
    setVectorColormap,
    setVectorBreaks,
    setLayerUseStyleForExport,
    updateRasterStyle,
    setLayerUseColormapForExport,
    setLayerVcenter,
    setLayerPointStyle,
    toggleLayerSelectedForContext,
    insertLayerMentionToChat,
    reprojectLayerToFile,
    activeCrs,
    setToast,
  } = useStudioStore();
  const [reprojOpen, setReprojOpen] = useState(false);
  const [reprojTarget, setReprojTarget] = useState(activeCrs || "EPSG:4326");
  const [reprojBusy, setReprojBusy] = useState(false);

  const layer = layers.find((l) => l.id === activeLayerId) ?? layers[0] ?? null;

  if (!layer) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-2 text-xs text-[#849299] p-6">
        <Palette size={22} strokeWidth={1.3} />
        <span>选择或加载图层后编辑符号</span>
      </div>
    );
  }

  const attached = selectedLayerPaths.includes(layer.path);

  return (
    <div className="flex-1 overflow-y-auto p-3 space-y-4 text-xs">
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#e7ece9]">
        <div className="min-w-0">
          <div className="font-semibold text-[#172126] truncate">{layer.name}</div>
          <div className="text-[11px] text-[#849299]">
            {layer.kind === "raster" ? `${layer.bandCount} 波段栅格` : `${layer.geometryType || "矢量"} · ${layer.totalFeatures ?? "?"} 要素`}
            {layer.crs ? ` · ${layer.crs}` : ""}
          </div>
          <button
            type="button"
            onClick={() => {
              setReprojTarget(activeCrs || "EPSG:4326");
              setReprojOpen((v) => !v);
            }}
            className="mt-1 text-[10px] text-[#0f766e] hover:underline cursor-pointer"
          >
            重投影另存为…
          </button>
        </div>
        <button
          onClick={() => {
            if (attached) {
              toggleLayerSelectedForContext(layer.path);
            } else {
              insertLayerMentionToChat(layer.path, layer.name);
            }
          }}
          className={`px-2 py-1 rounded text-[11px] border shrink-0 cursor-pointer ${
            attached
              ? "bg-[#eaf5f3] border-[#99d5cd] text-[#0f766e] font-medium"
              : "border-[#d8e0dc] text-[#4b5b63] hover:bg-[#f8faf9]"
          }`}
        >
          {attached ? "已引用" : "引用到对话"}
        </button>
      </div>

      {reprojOpen && (
        <div className="p-2 rounded border border-[#d8e0dc] bg-[#f8faf9] space-y-1.5 text-[11px]">
          <div className="font-medium text-[#172126]">重投影另存为新文件</div>
          <select
            aria-label="重投影目标坐标系"
            value={CRS_PRESETS.some((p) => p.value === reprojTarget) ? reprojTarget : "custom"}
            onChange={(e) => {
              if (e.target.value !== "custom") setReprojTarget(e.target.value);
            }}
            className="w-full h-7 px-1.5 rounded border border-[#d8e0dc] bg-white"
          >
            {CRS_GROUPS.map((grp) => (
              <optgroup key={grp.id} label={grp.label}>
                {CRS_PRESETS.filter((p) => p.group === grp.id).map((p) => (
                  <option key={p.id} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          <input
            value={reprojTarget}
            onChange={(e) => setReprojTarget(e.target.value)}
            placeholder="EPSG:3857 或 +proj=..."
            className="w-full h-7 px-2 rounded border border-[#d8e0dc] bg-white font-mono text-[10px]"
          />
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setReprojOpen(false)}
              className="px-2 py-0.5 rounded border border-[#d8e0dc] bg-white cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              disabled={reprojBusy || !reprojTarget.trim()}
              onClick={async () => {
                setReprojBusy(true);
                try {
                  await reprojectLayerToFile(layer.path, reprojTarget.trim());
                  setReprojOpen(false);
                } catch (err: any) {
                  setToast(err?.message || "重投影失败");
                } finally {
                  setReprojBusy(false);
                }
              }}
              className="px-2.5 py-0.5 rounded bg-[#0f766e] text-white disabled:opacity-50 cursor-pointer"
            >
              {reprojBusy ? "处理中…" : "确认另存"}
            </button>
          </div>
        </div>
      )}

      {/* Opacity */}
      <div className="space-y-1.5">
        <div className="flex justify-between text-[11px] text-[#4b5b63]">
          <span>不透明度</span>
          <span className="font-mono">{Math.round(layer.opacity * 100)}%</span>
        </div>
        <input
          type="range"
          min={0.1}
          max={1}
          step={0.05}
          value={layer.opacity}
          onChange={(e) => setLayerOpacity(layer.id, Number(e.target.value))}
          className="w-full accent-[#0f766e]"
        />
      </div>

      {layer.kind === "vector" && (
        <VectorSymbologySection
          key={layer.id}
          layer={layer}
          onSetColor={setLayerColor}
          onSetPointStyle={setLayerPointStyle}
          onUpdateVectorStyle={updateVectorStyle}
          onSetVectorColormap={setVectorColormap}
          onSetVectorBreaks={setVectorBreaks}
          onToggleExport={setLayerUseStyleForExport}
        />
      )}

      {layer.kind === "raster" && (
        <RasterSymbologySection
          key={layer.id}
          layer={layer}
          onUpdateStyle={updateRasterStyle}
          onToggleExport={setLayerUseColormapForExport}
          onSetVcenter={setLayerVcenter}
        />
      )}
    </div>
  );
}

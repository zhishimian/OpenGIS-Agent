import { useState } from "react";
import { Palette } from "lucide-react";
import { useStudioStore } from "../store/useStudioStore";
import { CRS_GROUPS, CRS_PRESETS } from "../utils/crsPresets";
import type { LayerItem, RasterClassifyMethod, VectorClassifyMethod, VectorStyleMode } from "../types/studio";
import {
  CONTINUOUS_RASTER_RAMPS,
  DISCRETE_RASTER_RAMPS,
  RAMP_CATEGORY_TABS,
  RASTER_CLASSIFY_METHODS,
  isDiscreteColormap,
  stripCmapReverse,
  type RampCategory,
} from "../utils/rasterPalettes";
import {
  VECTOR_CLASSIFY_METHODS,
  VECTOR_STYLE_MODES,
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
  const { base: activeBase, reversed: isReversed } = stripCmapReverse(activeId);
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
                    <div className="flex-1 h-3 rounded-[2px] border border-[#cbd5d0]" style={{ background: r.css }} />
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
                const active = activeId === r.id;
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => onPick(r.id)}
                    className={`w-full flex items-center gap-2 p-1.5 rounded border cursor-pointer ${
                      active ? "bg-[#eaf5f3] border-[#99d5cd]" : "border-transparent hover:bg-[#f8faf9]"
                    }`}
                  >
                    <div className="flex-1 h-3 rounded-[2px] flex overflow-hidden border border-[#cbd5d0]">
                      {r.colors.map((c, i) => (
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

export function VectorSymbologySection({
  layer,
  onSetColor,
  onSetPointStyle,
  onUpdateVectorStyle,
  onSetVectorColormap,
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
            {layer.fields.slice(0, 32).map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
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
          <div className="grid grid-cols-2 gap-1.5">
            <select
              aria-label="点形状"
              value={layer.pointShape || "circle"}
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
            : isQual
              ? "continuous"
              : effMethod;
          onUpdateStyle(layer.id, layer.band, id, nextMethod, effClasses);
        }}
      />

      {onSetVcenter &&
        CONTINUOUS_RASTER_RAMPS.some(
          (r) => r.id === stripCmapReverse(layer.colormap).base && r.category === "diverging"
        ) && (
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
          layer={layer}
          onSetColor={setLayerColor}
          onSetPointStyle={setLayerPointStyle}
          onUpdateVectorStyle={updateVectorStyle}
          onSetVectorColormap={setVectorColormap}
          onToggleExport={setLayerUseStyleForExport}
        />
      )}

      {layer.kind === "raster" && (
        <RasterSymbologySection
          layer={layer}
          onUpdateStyle={updateRasterStyle}
          onToggleExport={setLayerUseColormapForExport}
          onSetVcenter={setLayerVcenter}
        />
      )}
    </div>
  );
}

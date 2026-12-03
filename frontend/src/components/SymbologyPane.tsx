import { Palette } from "lucide-react";
import { useStudioStore } from "../store/useStudioStore";

const VECTOR_SWATCHES = ["#0f766e", "#1d4ed8", "#dc2626", "#b45309", "#334155", "#7c3aed"];

const VECTOR_RAMPS: Array<{ id: string; label: string; colors: string[] }> = [
  { id: "nordic_snow", label: "冷雪蓝阶", colors: ["#eff6fb", "#b3d7ec", "#63a3cf", "#2f6b9f", "#143d63"] },
  { id: "slate_teal", label: "青灰科研", colors: ["#edf4f4", "#a8d0cf", "#5ea4a5", "#277174", "#114348"] },
  { id: "carto_oryel", label: "暖橙密度", colors: ["#f6d2a9", "#f4b48f", "#ec8873", "#d35c69", "#a83c5d"] },
  { id: "blues", label: "经典深蓝", colors: ["#eff6ff", "#93c5fd", "#3b82f6", "#1d4ed8", "#1e3a8a"] },
];

const RASTER_RAMPS: Array<{ id: string; label: string; css: string }> = [
  { id: "pub_dem_terrain", label: "地形高程", css: "linear-gradient(90deg,#4b8f53,#d9ca82,#b8783e,#6d3a24,#f0eded)" },
  { id: "nordic_snow", label: "冷雪蓝阶", css: "linear-gradient(90deg,#eff6fb,#9ccae5,#3d82b8,#194873)" },
  { id: "slate_teal", label: "青灰科研", css: "linear-gradient(90deg,#edf4f4,#90c3c2,#2b7b7d,#114348)" },
  { id: "carto_oryel", label: "暖橙流强", css: "linear-gradient(90deg,#f6d2a9,#f19c7c,#dd686c,#a83c5d)" },
  { id: "terrain", label: "Terrain", css: "linear-gradient(90deg,#333399,#009966,#cccc66,#996633,#ffffff)" },
  { id: "viridis", label: "Viridis", css: "linear-gradient(90deg,#440154,#31688e,#35b779,#fde725)" },
  { id: "RdYlBu", label: "RdYlBu", css: "linear-gradient(90deg,#a50026,#fdae61,#ffffbf,#abd9e9,#313695)" },
];

export function SymbologyPane() {
  const {
    layers,
    activeLayerId,
    selectedLayerPaths,
    setLayerOpacity,
    setLayerColor,
    setVectorPalette,
    styleVectorLayerByField,
    updateRasterStyle,
    toggleLayerSelectedForContext,
  } = useStudioStore();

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
          </div>
        </div>
        <button
          onClick={() => toggleLayerSelectedForContext(layer.path)}
          className={`px-2 py-1 rounded text-[11px] border shrink-0 ${
            attached
              ? "bg-[#eaf5f3] border-[#99d5cd] text-[#0f766e] font-medium"
              : "border-[#d8e0dc] text-[#4b5b63] hover:bg-[#f8faf9]"
          }`}
        >
          {attached ? "已引用" : "引用到对话"}
        </button>
      </div>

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
        <>
          <div className="space-y-1.5">
            <label className="block text-[11px] font-medium text-[#4b5b63]">渲染方式</label>
            <select
              value={layer.styleField || ""}
              onChange={(e) => void styleVectorLayerByField(layer.id, e.target.value || null)}
              className="w-full h-7 px-2 rounded border border-[#d8e0dc] bg-white text-xs"
            >
              <option value="">单色符号</option>
              {layer.fields.slice(0, 16).map((f) => (
                <option key={f} value={f}>按 {f} 分级</option>
              ))}
            </select>
          </div>

          {!layer.styleField ? (
            <div className="space-y-1.5">
              <div className="text-[11px] text-[#4b5b63]">基础色</div>
              <div className="flex items-center gap-2">
                {VECTOR_SWATCHES.map((hex) => (
                  <button
                    key={hex}
                    onClick={() => setLayerColor(layer.id, hex)}
                    className={`w-6 h-6 rounded-[3px] border-2 ${
                      layer.color === hex ? "border-[#172126] scale-105" : "border-white shadow-xs"
                    }`}
                    style={{ background: hex }}
                    title={hex}
                  />
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="text-[11px] text-[#4b5b63]">分级色带</div>
              <div className="space-y-1">
                {VECTOR_RAMPS.map((r) => {
                  const active = layer.palette.join(",") === r.colors.join(",");
                  return (
                    <button
                      key={r.id}
                      onClick={() => setVectorPalette(layer.id, r.colors)}
                      className={`w-full flex items-center gap-2 p-1.5 rounded border ${
                        active ? "bg-[#eaf5f3] border-[#99d5cd]" : "border-transparent hover:bg-[#f8faf9]"
                      }`}
                    >
                      <div className="flex-1 h-3 rounded-[2px] flex overflow-hidden border border-[#cbd5d0]">
                        {r.colors.map((c, i) => (
                          <span key={i} className="flex-1 h-full" style={{ background: c }} />
                        ))}
                      </div>
                      <span className="w-16 text-left text-[11px] text-[#172126]">{r.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}

      {layer.kind === "raster" && (
        <>
          <div className="space-y-1.5">
            <label className="block text-[11px] font-medium text-[#4b5b63]">波段</label>
            <select
              value={layer.band}
              onChange={(e) => updateRasterStyle(layer.id, Number(e.target.value), layer.colormap)}
              className="w-full h-7 px-2 rounded border border-[#d8e0dc] bg-white text-xs"
            >
              {layer.bandCount >= 3 && <option value={0}>RGB 合成</option>}
              {Array.from({ length: layer.bandCount }, (_, i) => i + 1).map((b) => (
                <option key={b} value={b}>波段 {b}</option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-[#4b5b63]">科学色带</div>
            <div className="space-y-1">
              {RASTER_RAMPS.map((r) => {
                const active = layer.colormap === r.id;
                return (
                  <button
                    key={r.id}
                    onClick={() => updateRasterStyle(layer.id, layer.band, r.id)}
                    className={`w-full flex items-center gap-2 p-1.5 rounded border ${
                      active ? "bg-[#eaf5f3] border-[#99d5cd]" : "border-transparent hover:bg-[#f8faf9]"
                    }`}
                  >
                    <div className="flex-1 h-3 rounded-[2px] border border-[#cbd5d0]" style={{ background: r.css }} />
                    <span className="w-16 text-left text-[11px] text-[#172126]">{r.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

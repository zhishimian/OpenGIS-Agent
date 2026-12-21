import { useEffect, useState } from "react";
import { Send } from "lucide-react";
import { useStudioStore } from "../store/useStudioStore";
import { BASEMAP_OPTIONS, type StudioPreferences } from "../types/studio";
import { missingBasemapProvider } from "../utils/basemap";
import { getContinuousCss } from "../utils/rasterPalettes";
import { CRS_GROUPS, CRS_PRESETS, type CrsPreset } from "../utils/crsPresets";
import {
  JOURNAL_CANVAS_PRESETS,
  LABEL_LANGUAGE_OPTIONS,
  NORTH_STYLE_OPTIONS,
  SCALE_STYLE_OPTIONS,
} from "../utils/cartographyOptions";

export function mapLabelLanguage(pref?: StudioPreferences["label_language"]): string {
  if (pref === "中文") return "全图中文";
  if (pref === "英文") return "全图英文";
  if (pref === "中英双语") return "中英双语";
  return "随任务";
}

export interface LayoutComposerLayerSummary {
  path: string;
  name: string;
  kind: string;
  band?: number;
  colormap?: string;
  classifyMethod?: string;
  styleField?: string;
  vectorStyleMode?: string;
  vectorClassifyMethod?: string;
  vectorColormap?: string;
}

export interface LayoutComposerPromptParams {
  skeleton: string;
  palette: string;
  northStyle: string;
  scaleStyle: string;
  lang: string;
  showTitle: boolean;
  title: string;
  showGraticule: boolean;
  includeBasemap: boolean;
  availableBasemap: boolean;
  basemap: string;
  basemapLabels: boolean;
  hillshadeOverlay: boolean;
  targetLayers: string[];
  targetLayerSummaries?: LayoutComposerLayerSummary[];
  targetCrs?: string;
  canvasPreset?: string;
}

export function buildLayoutComposerPrompt(params: LayoutComposerPromptParams): string {
  const skMap: Record<string, string> = {
    study_area: "三联研究区区位图 (create_study_area_layout)",
    thematic: "专题图 (create_thematic_layout)",
    composite: "主图+统计复合图 (create_composite_layout)",
  };
  const paletteLine =
    params.palette === "follow_layers"
      ? "- 配色方式：严格沿用各图层在符号系统中选定的色带与分类方式"
      : params.palette === "auto"
        ? "- 配色方式：由 AI 按数据类型自动选用科学色带"
        : `- 配色方式：${params.palette}`;
  const northPart = params.northStyle === "none" ? "不绘制指北针（north=False）" : `指北针=${params.northStyle}`;
  const scalePart = params.scaleStyle === "none" ? "不绘制比例尺（scalebar=False）" : `比例尺=${params.scaleStyle}`;
  const titleLine = !params.showTitle
    ? "- 图题：无（科研论文配图模式，不要绘制图内主标题，也不要在顶部预留标题空白）"
    : params.title.trim()
      ? `- 标题：${params.title.trim()}`
      : null;

  const presetHit = params.canvasPreset ? JOURNAL_CANVAS_PRESETS.find((p) => p.id === params.canvasPreset) : undefined;
  const canvasLine =
    presetHit && presetHit.id !== "auto" && presetHit.id !== "custom"
      ? `- 画布尺寸预设：${presetHit.label}`
      : null;
  const layerLines =
    params.targetLayerSummaries && params.targetLayerSummaries.length > 0
      ? params.targetLayerSummaries.map((l) => {
          if (l.kind === "raster") {
            return `  * [栅格] ${l.name} (${l.path})：波段=${l.band ?? 1}，色带=${l.colormap || "auto"}，分类=${l.classifyMethod || "continuous"}`;
          }
          return `  * [矢量] ${l.name} (${l.path})：样式=${l.vectorStyleMode || "single"}${l.styleField ? `，字段=${l.styleField}` : ""}${l.vectorClassifyMethod ? `，分类=${l.vectorClassifyMethod}` : ""}${l.vectorColormap ? `，色带=${l.vectorColormap}` : ""}`;
        })
      : [];

  const parts = [
    `按以下规格绘制出版级地图：`,
    `- 版式骨架：${skMap[params.skeleton] || params.skeleton}`,
    canvasLine,
    paletteLine,
    `- 指北针/比例尺：${northPart}；${scalePart}`,
    !params.showGraticule ? "- 经纬网：不绘制（graticule=False）" : null,
    `- 注记语言：${params.lang}`,
    params.targetCrs ? `- 目标投影/CRS：${params.targetCrs}（出图前将全部矢量和栅格统一重投影至该坐标系）` : null,
    titleLine,
    params.includeBasemap && params.availableBasemap
      ? `- 将当前底图纳入主图框底层。设置主图框范围和 CRS 后调用 add_tile_basemap(ax, crs, basemap="${params.basemap}", labels=${params.basemapLabels ? "True" : "False"}, hillshade=${params.hillshadeOverlay ? "True" : "False"})，密钥从工作台设置读取。保留上层矢量和文字可编辑。`
      : null,
    params.includeBasemap && !params.availableBasemap ? "- 当前底图不可用，跳过在线底图。" : null,
    layerLines.length > 0
      ? `- 目标图层：\n${layerLines.join("\n")}`
      : params.targetLayers.length
        ? `- 优先使用当前图层：${params.targetLayers.join(", ")}`
        : null,
    `以上参数已由用户明确指定，请直接复用已提供路径与样式一次性编写绘图脚本并导出 PNG/SVG，仅需 1 次 read_image 复核无遮挡冲突即可交付，避免不必要的重复探查与多轮试错。`,
  ].filter(Boolean);
  return parts.join("\n");
}

export interface OptedInLayerSwatch {
  name: string;
  kind: "raster" | "vector";
  colormap?: string;
  color?: string;
}

export function LayoutComposerForm({
  preferences,
  hasOptedInRasterColormap = false,
  optedInLayers = [],
  busy = false,
  basemap = "offline",
  basemapLabels = true,
  hillshadeOverlay = false,
  missingProvider = null,
  activeCrs = "EPSG:4326",
  customCrsPresets = [],
  onChangeActiveCrs,
  onDeleteCustomCrs,
  onSubmitPrompt,
}: {
  preferences?: StudioPreferences | null;
  hasOptedInRasterColormap?: boolean;
  optedInLayers?: OptedInLayerSwatch[];
  busy?: boolean;
  basemap?: string;
  basemapLabels?: boolean;
  hillshadeOverlay?: boolean;
  missingProvider?: string | null;
  activeCrs?: string;
  customCrsPresets?: CrsPreset[];
  onChangeActiveCrs?: (crs: string) => void;
  onDeleteCustomCrs?: (id: string) => void;
  onSubmitPrompt: (params: Omit<LayoutComposerPromptParams, "targetLayers" | "availableBasemap" | "basemap" | "basemapLabels" | "hillshadeOverlay">) => void | Promise<void>;
}) {
  const [includeBasemap, setIncludeBasemap] = useState(false);
  const [canvasPreset, setCanvasPreset] = useState<string>("auto");
  const basemapLabel = BASEMAP_OPTIONS.find(([id]) => id === basemap)?.[1] ?? basemap;
  const availableBasemap = !missingProvider && (basemap !== "offline" || hillshadeOverlay);

  const hasOptedInAny = hasOptedInRasterColormap || optedInLayers.length > 0;
  const [skeleton, setSkeleton] = useState("study_area");
  const [palette, setPalette] = useState(() => (hasOptedInAny ? "follow_layers" : "auto"));
  const [northStyle, setNorthStyle] = useState<string>(() => preferences?.north_style ?? "compass_star");
  const [scaleStyle, setScaleStyle] = useState<string>(() => preferences?.scale_style ?? "cartographic");
  const [lang, setLang] = useState<string>(() => mapLabelLanguage(preferences?.label_language));
  const [showTitle, setShowTitle] = useState<boolean>(() => preferences?.show_title !== false);
  const [showGraticule, setShowGraticule] = useState<boolean>(() => preferences?.show_graticule !== false);
  const [title, setTitle] = useState("");

  useEffect(() => {
    if (!preferences) return;
    setNorthStyle(preferences.north_style ?? "compass_star");
    setScaleStyle(preferences.scale_style ?? "cartographic");
    setLang(mapLabelLanguage(preferences.label_language));
    setShowTitle(preferences.show_title !== false);
    setShowGraticule(preferences.show_graticule !== false);
  }, [
    preferences?.north_style,
    preferences?.scale_style,
    preferences?.label_language,
    preferences?.show_title,
    preferences?.show_graticule,
  ]);

  useEffect(() => {
    if (hasOptedInAny) {
      setPalette("follow_layers");
    }
  }, [hasOptedInAny]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await onSubmitPrompt({
      skeleton,
      palette,
      northStyle,
      scaleStyle,
      lang,
      showTitle,
      title,
      showGraticule,
      includeBasemap,
      targetCrs: activeCrs,
      canvasPreset,
    });
  };

  return (
    <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-3 space-y-3 text-xs">
      <div className="space-y-1">
        <label className="block text-[11px] font-medium text-[#4b5b63]">版式骨架</label>
        <select value={skeleton} onChange={(e) => setSkeleton(e.target.value)} className="w-full h-7 px-2 rounded border border-[#d8e0dc] bg-white">
          <option value="study_area">三联研究区 (宏观+区域+主区)</option>
          <option value="thematic">专题分布图 (单/多面板)</option>
          <option value="composite">地图 + 统计复合版面</option>
        </select>
      </div>

      <div className="space-y-1.5">
        <label className="block text-[11px] font-medium text-[#4b5b63]">配色方式</label>
        <div className="space-y-1">
          <label
            className={`flex items-start gap-2 p-2 rounded border cursor-pointer text-[11px] ${
              palette === "auto" ? "border-[#0f766e] bg-[#eaf5f3]/60 text-[#172126]" : "border-[#d8e0dc] bg-white text-[#4b5b63]"
            }`}
          >
            <input
              type="radio"
              name="composer-palette-mode"
              value="auto"
              checked={palette === "auto"}
              onChange={() => setPalette("auto")}
              className="mt-0.5 accent-[#0f766e]"
            />
            <div>
              <div className="font-medium">AI 自动科学配色</div>
              <div className="text-[10px] text-[#6c7b82]">按数据类型与制图规范自动选色带</div>
            </div>
          </label>
          <label
            className={`flex items-start gap-2 p-2 rounded border cursor-pointer text-[11px] ${
              palette === "follow_layers" ? "border-[#0f766e] bg-[#eaf5f3]/60 text-[#172126]" : "border-[#d8e0dc] bg-white text-[#4b5b63]"
            }`}
          >
            <input
              type="radio"
              name="composer-palette-mode"
              value="follow_layers"
              checked={palette === "follow_layers"}
              onChange={() => setPalette("follow_layers")}
              className="mt-0.5 accent-[#0f766e]"
            />
            <div className="min-w-0 flex-1">
              <div className="font-medium">沿用「符号系统」中已选图层配色</div>
              {optedInLayers.length > 0 ? (
                <div className="mt-1 flex flex-wrap gap-1">
                  {optedInLayers.map((lyr) => (
                    <span
                      key={lyr.name}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white border border-[#d8e0dc] text-[10px] max-w-full"
                    >
                      <span
                        className="w-4 h-2 rounded-[1px] shrink-0 border border-black/10"
                        style={{ background: lyr.colormap ? getContinuousCss(lyr.colormap) : lyr.color || "#0f766e" }}
                      />
                      <span className="truncate">{lyr.name}</span>
                    </span>
                  ))}
                </div>
              ) : (
                <div className="mt-0.5 text-[10px] text-amber-700">尚未在符号系统中勾选自定义出图配色，将自动配色</div>
              )}
            </div>
          </label>
        </div>
      </div>

      <div className="space-y-1">
        <label className="block text-[11px] font-medium text-[#4b5b63]">画布尺寸预设</label>
        <select
          aria-label="画布尺寸预设"
          value={canvasPreset}
          onChange={(e) => setCanvasPreset(e.target.value)}
          className="w-full h-7 px-2 rounded border border-[#d8e0dc] bg-white"
        >
          {JOURNAL_CANVAS_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <label className="block text-[11px] font-medium text-[#4b5b63]">指北针</label>
          <select aria-label="指北针" value={northStyle} onChange={(e) => setNorthStyle(e.target.value)} className="w-full h-7 px-1.5 rounded border border-[#d8e0dc] bg-white">
            {NORTH_STYLE_OPTIONS.map(([val, label]) => (
              <option key={val} value={val}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <label className="block text-[11px] font-medium text-[#4b5b63]">比例尺</label>
          <select aria-label="比例尺" value={scaleStyle} onChange={(e) => setScaleStyle(e.target.value)} className="w-full h-7 px-1.5 rounded border border-[#d8e0dc] bg-white">
            {SCALE_STYLE_OPTIONS.map(([val, label]) => (
              <option key={val} value={val}>
                {label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="space-y-1">
        <div className="flex items-center justify-between">
          <label className="block text-[11px] font-medium text-[#4b5b63]">目标投影 / CRS</label>
          {customCrsPresets.find((p) => p.value === activeCrs) && onDeleteCustomCrs && (
            <button
              type="button"
              onClick={() => {
                const hit = customCrsPresets.find((p) => p.value === activeCrs);
                if (hit) onDeleteCustomCrs(hit.id);
              }}
              className="text-[10px] text-rose-600 hover:underline cursor-pointer"
            >
              删除此自定义
            </button>
          )}
        </div>
        <select
          aria-label="目标投影"
          value={[...customCrsPresets, ...CRS_PRESETS].some((p) => p.value === activeCrs) ? activeCrs : "custom"}
          onChange={(e) => {
            if (e.target.value !== "custom") onChangeActiveCrs?.(e.target.value);
          }}
          className="w-full h-7 px-2 rounded border border-[#d8e0dc] bg-white"
        >
          {CRS_GROUPS.map((grp) => {
            const items = [...customCrsPresets, ...CRS_PRESETS].filter((p) => p.group === grp.id);
            if (!items.length) return null;
            return (
              <optgroup key={grp.id} label={grp.label}>
                {items.map((p) => (
                  <option key={p.id} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </optgroup>
            );
          })}
          {![...customCrsPresets, ...CRS_PRESETS].some((p) => p.value === activeCrs) && (
            <option value="custom">自定义：{activeCrs}</option>
          )}
        </select>
      </div>

      <div className="space-y-1">
        <label className="block text-[11px] font-medium text-[#4b5b63]">图面语言</label>
        <select value={lang} onChange={(e) => setLang(e.target.value)} className="w-full h-7 px-2 rounded border border-[#d8e0dc] bg-white">
          {LABEL_LANGUAGE_OPTIONS.map(([val, label]) => {
            const mapped = val === "中文" ? "全图中文" : val === "英文" ? "全图英文" : val;
            return (
              <option key={val} value={mapped}>
                {label}
              </option>
            );
          })}
        </select>
      </div>

      <div className="space-y-1.5">
        <label className="flex items-center gap-2 text-[11px] font-medium text-[#4b5b63] cursor-pointer">
          <input
            type="checkbox"
            checked={showTitle}
            onChange={(e) => setShowTitle(e.target.checked)}
            className="accent-[#0f766e]"
          />
          包含图内主标题
        </label>
        {showTitle && (
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="留空则按数据自动命名"
            className="w-full h-7 px-2 rounded border border-[#d8e0dc] bg-white focus:outline-none focus:border-[#0f766e]"
          />
        )}
      </div>

      <label className="flex items-center gap-2 text-[11px] text-[#4b5b63] cursor-pointer">
        <input
          type="checkbox"
          checked={showGraticule}
          onChange={(e) => setShowGraticule(e.target.checked)}
          className="accent-[#0f766e]"
        />
        绘制经纬网
      </label>

      <div className="space-y-1">
        <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={includeBasemap} onChange={(e) => setIncludeBasemap(e.target.checked)} />
          将当前底图纳入成图地图框
        </label>
        {includeBasemap && (
          <div className="pl-5 text-slate-600">
            <p>
              当前底图 · {basemapLabel} · 注记{basemapLabels ? "开启" : "关闭"} · 山体阴影{hillshadeOverlay ? "开启" : "关闭"}
            </p>
            {!availableBasemap && (
              <p role="status" className="text-amber-700">
                {missingProvider ? `缺少 ${missingProvider} 密钥，将跳过在线底图。` : "当前为离线底图，将跳过在线底图。"}
              </p>
            )}
          </div>
        )}
      </div>

      <button
        type="submit"
        disabled={busy}
        className="w-full h-8 rounded bg-[#0f766e] hover:bg-[#115e59] disabled:opacity-40 text-white font-medium flex items-center justify-center gap-1.5 cursor-pointer"
      >
        <Send size={13} />
        <span>交给 Agent 出图</span>
      </button>
    </form>
  );
}

export function LayoutComposerPane() {
  const {
    env,
    layers,
    figures,
    inheritLayoutSpec,
    setInheritLayoutSpec,
    selectedLayerPaths,
    sendMessage,
    setRightPaneTab,
    busy,
    basemap,
    basemapLabels,
    hillshadeOverlay,
    basemapConfig,
    activeCrs,
    customCrsPresets,
    setActiveCrs,
    removeCustomCrsPreset,
  } = useStudioStore();
  const missingProvider = missingBasemapProvider(basemap, basemapConfig);
  const availableBasemap = !missingProvider && (basemap !== "offline" || hillshadeOverlay);
  const hasOptedInRasterColormap = layers.some((l) => l.kind === "raster" && l.useColormapForExport === true);
  const optedInLayers: OptedInLayerSwatch[] = layers
    .filter((l) => (l.kind === "raster" && l.useColormapForExport) || (l.kind === "vector" && l.useStyleForExport))
    .map((l) => ({
      name: l.name,
      kind: l.kind,
      colormap: l.kind === "raster" ? l.colormap : l.vectorColormap,
      color: l.color,
    }));
  const hasPreviousLayout = figures.some((f) => f.layout_spec_path);

  return (
    <div className="flex flex-col h-full">
      {hasPreviousLayout && (
        <label className="mx-3 mt-2 px-2.5 py-1.5 rounded border border-[#d8e0dc] bg-[#f8faf9] flex items-center gap-2 text-[11px] cursor-pointer">
          <input
            type="checkbox"
            checked={inheritLayoutSpec}
            onChange={(e) => setInheritLayoutSpec(e.target.checked)}
            className="accent-[#0f766e]"
          />
          <span className={inheritLayoutSpec ? "text-[#0f766e] font-medium" : "text-[#4b5b63]"}>
            沿用上一版版面设计
          </span>
        </label>
      )}
    <LayoutComposerForm
      preferences={env?.preferences}
      hasOptedInRasterColormap={hasOptedInRasterColormap}
      optedInLayers={optedInLayers}
      busy={busy}
      basemap={basemap}
      basemapLabels={basemapLabels}
      hillshadeOverlay={hillshadeOverlay}
      missingProvider={missingProvider}
      activeCrs={activeCrs}
      customCrsPresets={customCrsPresets}
      onChangeActiveCrs={setActiveCrs}
      onDeleteCustomCrs={removeCustomCrsPreset}
      onSubmitPrompt={async (formParams) => {
        const targetLayers = selectedLayerPaths.length
          ? selectedLayerPaths
          : layers.filter((l) => l.visible).map((l) => l.path);
        const targetLayerSummaries: LayoutComposerLayerSummary[] = layers
          .filter((l) => targetLayers.includes(l.path))
          .map((l) => ({
            path: l.path,
            name: l.name,
            kind: l.kind,
            band: l.band,
            colormap: l.colormap,
            classifyMethod: l.classifyMethod,
            styleField: l.styleField ?? undefined,
            vectorStyleMode: l.vectorStyleMode,
            vectorClassifyMethod: l.vectorClassifyMethod,
            vectorColormap: l.vectorColormap,
          }));
        const prompt = buildLayoutComposerPrompt({
          ...formParams,
          availableBasemap,
          basemap,
          basemapLabels,
          hillshadeOverlay,
          targetLayers,
          targetLayerSummaries,
        });
        setRightPaneTab("chat");
        await sendMessage(prompt);
      }}
    />
    </div>
  );
}

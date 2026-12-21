import { useEffect, useState } from "react";
import { Send } from "lucide-react";
import { useStudioStore } from "../store/useStudioStore";
import { BASEMAP_OPTIONS, type StudioPreferences } from "../types/studio";
import { missingBasemapProvider } from "../utils/basemap";
import { CONTINUOUS_RASTER_RAMPS, DISCRETE_RASTER_RAMPS, type RampCategory } from "../utils/rasterPalettes";
import { CRS_GROUPS, CRS_PRESETS, type CrsPreset } from "../utils/crsPresets";

const RAMP_OPTGROUPS: Array<{ id: Exclude<RampCategory, "qualitative">; label: string }> = [
  { id: "sequential", label: "顺序渐变" },
  { id: "diverging", label: "两极发散" },
  { id: "value", label: "明暗色阶" },
  { id: "terrain", label: "地形水深" },
];

export function mapLabelLanguage(pref?: StudioPreferences["label_language"]): string {
  if (pref === "中文") return "全图中文";
  if (pref === "英文") return "全图英文";
  if (pref === "中英双语") return "中英双语";
  return "随任务";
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
  targetCrs?: string;
}

export function buildLayoutComposerPrompt(params: LayoutComposerPromptParams): string {
  const skMap: Record<string, string> = {
    study_area: "三联研究区区位图 (create_study_area_layout)",
    thematic: "专题图 (create_thematic_layout)",
    composite: "主图+统计复合图 (create_composite_layout)",
  };
  const paletteLine =
    params.palette === "follow_layers"
      ? "- 色板偏好：跟随图层已选色带（严格遵循 workspace_context.layer_colormaps 中指定的色带与分类方式）"
      : `- 色板偏好：${params.palette}`;
  const northPart = params.northStyle === "none" ? "不绘制指北针（north=False）" : `指北针=${params.northStyle}`;
  const scalePart = params.scaleStyle === "none" ? "不绘制比例尺（scalebar=False）" : `比例尺=${params.scaleStyle}`;
  const titleLine = !params.showTitle
    ? "- 图题：无（科研论文配图模式，不要绘制图内主标题，也不要在顶部预留标题空白）"
    : params.title.trim()
      ? `- 标题：${params.title.trim()}`
      : null;

  const parts = [
    `按以下规格绘制出版级地图：`,
    `- 版式骨架：${skMap[params.skeleton] || params.skeleton}`,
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
    params.targetLayers.length ? `- 优先使用当前图层：${params.targetLayers.join(", ")}` : null,
    `完成后导出 PNG 与 SVG，并确保 layout_diagnostics 告警清零。`,
  ].filter(Boolean);
  return parts.join("\n");
}

export function LayoutComposerForm({
  preferences,
  hasOptedInRasterColormap = false,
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
  const basemapLabel = BASEMAP_OPTIONS.find(([id]) => id === basemap)?.[1] ?? basemap;
  const availableBasemap = !missingProvider && (basemap !== "offline" || hillshadeOverlay);

  const [skeleton, setSkeleton] = useState("study_area");
  const [palette, setPalette] = useState(() => (hasOptedInRasterColormap ? "follow_layers" : "pub_dem_terrain"));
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
    if (hasOptedInRasterColormap) {
      setPalette("follow_layers");
    }
  }, [hasOptedInRasterColormap]);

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

      <div className="space-y-1">
        <label className="block text-[11px] font-medium text-[#4b5b63]">推荐色板</label>
        <select value={palette} onChange={(e) => setPalette(e.target.value)} className="w-full h-7 px-2 rounded border border-[#d8e0dc] bg-white">
          <option value="follow_layers">跟随图层已选色带（自动适配）</option>
          {RAMP_OPTGROUPS.map((group) => (
            <optgroup key={group.id} label={group.label}>
              {CONTINUOUS_RASTER_RAMPS.filter((r) => r.category === group.id).map((r) => (
                <option key={r.id} value={r.id}>
                  {r.id} ({r.label})
                </option>
              ))}
            </optgroup>
          ))}
          <optgroup label="离散分类">
            {DISCRETE_RASTER_RAMPS.map((r) => (
              <option key={r.id} value={r.id}>
                {r.id} ({r.label})
              </option>
            ))}
          </optgroup>
        </select>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <label className="block text-[11px] font-medium text-[#4b5b63]">指北针</label>
          <select aria-label="指北针" value={northStyle} onChange={(e) => setNorthStyle(e.target.value)} className="w-full h-7 px-1.5 rounded border border-[#d8e0dc] bg-white">
            <option value="compass_star">罗盘星</option>
            <option value="sleek_needle">细针</option>
            <option value="chevron">斜角箭头</option>
            <option value="line_arrow">极简线框</option>
            <option value="none">无</option>
          </select>
        </div>
        <div className="space-y-1">
          <label className="block text-[11px] font-medium text-[#4b5b63]">比例尺</label>
          <select aria-label="比例尺" value={scaleStyle} onChange={(e) => setScaleStyle(e.target.value)} className="w-full h-7 px-1.5 rounded border border-[#d8e0dc] bg-white">
            <option value="cartographic">黑白棋盘格</option>
            <option value="ticked">刻度线</option>
            <option value="double_box">双段方格</option>
            <option value="none">无</option>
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
          <option value="随任务">随任务</option>
          <option value="全图中文">全图中文</option>
          <option value="全图英文">全图英文</option>
          <option value="中英双语">中英双语</option>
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
        const prompt = buildLayoutComposerPrompt({
          ...formParams,
          availableBasemap,
          basemap,
          basemapLabels,
          hillshadeOverlay,
          targetLayers,
        });
        setRightPaneTab("chat");
        await sendMessage(prompt);
      }}
    />
    </div>
  );
}

import type { RasterClassifyMethod } from "../types/studio";

export type RampCategory = "sequential" | "diverging" | "value" | "terrain" | "qualitative";

export interface ContinuousRasterRamp {
  id: string;
  label: string;
  category: Exclude<RampCategory, "qualitative">;
  stops: string[];
  css: string;
}

export interface DiscreteRasterRamp {
  id: string;
  label: string;
  category: "qualitative";
  colors: string[];
}

export interface CustomRasterRamp {
  id: string;
  label: string;
  category: "sequential";
  stops: string[];
  css: string;
}

const CUSTOM_RAMP_PREFIX = "ogis_custom_";
const CUSTOM_RAMP_STORAGE_KEY = "opengis.customRasterRamps.v1";

export const RAMP_CATEGORY_TABS: Array<{ id: "all" | RampCategory; label: string }> = [
  { id: "all", label: "全部" },
  { id: "sequential", label: "顺序" },
  { id: "diverging", label: "两极" },
  { id: "value", label: "明暗" },
  { id: "terrain", label: "地形" },
  { id: "qualitative", label: "离散" },
];

export const RASTER_CLASSIFY_METHODS: Array<{ id: RasterClassifyMethod; label: string }> = [
  { id: "continuous", label: "连续拉伸（平滑）" },
  { id: "unique", label: "唯一值（离散类目）" },
  { id: "jenks", label: "自然间断点 (Jenks)" },
  { id: "quantile", label: "分位数 / 四分位法" },
  { id: "equal_interval", label: "等间隔分类" },
  { id: "stddev", label: "标准差分类" },
];

function makeRamp(
  id: string,
  label: string,
  category: Exclude<RampCategory, "qualitative">,
  stops: string[]
): ContinuousRasterRamp {
  return { id, label, category, stops, css: `linear-gradient(90deg,${stops.join(",")})` };
}

export const CONTINUOUS_RASTER_RAMPS: ContinuousRasterRamp[] = [
  // 顺序渐变 (Sequential)
  makeRamp("nordic_snow", "冷雪蓝阶", "sequential", ["#cfe1ef", "#a9c8e0", "#7fa6ca", "#5682ad", "#36648f", "#163a5b", "#0c2338"]),
  makeRamp("slate_teal", "青灰科研", "sequential", ["#dceae8", "#b2d1ce", "#85b5b2", "#5c9593", "#3d7474", "#163a3d"]),
  makeRamp("carto_teal", "CARTO 青蓝", "sequential", ["#d1eeea", "#a8dbd9", "#85c4c9", "#68abb8", "#4f90a6", "#2a5674"]),
  makeRamp("carto_mint", "CARTO 薄荷", "sequential", ["#e4f1e1", "#b4d9cc", "#89c0b6", "#63a6a0", "#448c8a", "#0d585f"]),
  makeRamp("carto_oryel", "暖橙密度", "sequential", ["#ecda9a", "#efc47e", "#f3ad6a", "#f7945d", "#f66356", "#ee4d5a"]),
  makeRamp("carto_peach", "柔桃暖阶", "sequential", ["#fde0c5", "#facba6", "#f8b58b", "#f59e72", "#ef6a4c", "#eb4a40"]),
  makeRamp("carto_burg", "酒红热力", "sequential", ["#ffc6c4", "#f4a3a8", "#e38191", "#cc607d", "#8b3058", "#672044"]),
  makeRamp("carto_bluyl", "蓝绿青黄", "sequential", ["#f7feae", "#b7e6a5", "#7ccba2", "#46aea0", "#089099", "#045275"]),
  makeRamp("carto_emrld", "翡翠森林", "sequential", ["#d3f2a3", "#97e196", "#6cc08b", "#4c9b82", "#105965", "#074050"]),
  makeRamp("carto_sunsetdark", "暮色暗紫", "sequential", ["#fcde9c", "#faa476", "#f0746e", "#e34f6f", "#b9257a", "#7c1d6f"]),
  makeRamp("muted_ochre", "赭黄地貌", "sequential", ["#f2eadc", "#e0cca9", "#c8ab7c", "#ae8b57", "#6e4f28", "#4d3519"]),
  makeRamp("sage_forest", "鼠尾草绿", "sequential", ["#e5ece2", "#c3d5bc", "#9bbb93", "#739d6c", "#4f7e4b", "#1e4020"]),
  makeRamp("batlow", "Batlow", "sequential", ["#011959", "#124761", "#2c665d", "#627941", "#a58b2c", "#e69858", "#fdb1ab", "#faccfa"]),
  makeRamp("lajolla", "LaJolla", "sequential", ["#191900", "#3c2614", "#783932", "#c04d49", "#e17750", "#f5d369", "#fffecb"]),
  makeRamp("lapaz", "LaPaz", "sequential", ["#1a0c64", "#253681", "#305c98", "#487da3", "#7398a0", "#e4c9b2", "#fef2f3"]),
  makeRamp("acton", "Acton 暮紫", "sequential", ["#260d40", "#443766", "#625c88", "#8e648e", "#c26b94", "#e6c5de", "#f0eafa"]),
  makeRamp("hawaii", "Hawaii", "sequential", ["#8c0273", "#933252", "#985638", "#9c7e20", "#74ce79", "#61e6ca", "#b3f2fd"]),
  makeRamp("viridis", "Viridis", "sequential", ["#440154", "#31688e", "#35b779", "#fde725"]),
  makeRamp("magma", "Magma", "sequential", ["#000004", "#721f81", "#f1605d", "#fcfdbf"]),
  makeRamp("inferno", "Inferno", "sequential", ["#000004", "#57106e", "#bc3754", "#f98e09", "#fcffa4"]),
  makeRamp("plasma", "Plasma", "sequential", ["#0d0887", "#7e03a8", "#cc4778", "#f89540", "#f0f921"]),
  makeRamp("cividis", "Cividis", "sequential", ["#00204d", "#575c6e", "#a69d75", "#ffea46"]),

  // 两极发散 (Diverging / Bipolar)
  makeRamp("vik", "Vik 蓝红", "diverging", ["#001261", "#034a85", "#4b90b3", "#bdd6e3", "#e7c6b2", "#ca8258", "#9c3709", "#590008"]),
  makeRamp("roma", "Roma 棕蓝", "diverging", ["#7e1700", "#a05f1b", "#be9d3e", "#d2de98", "#9be2d5", "#46accc", "#2471b4", "#033198"]),
  makeRamp("bam", "Bam 紫绿", "diverging", ["#65024b", "#ac4993", "#da93c8", "#f3dded", "#ebf1df", "#a3c67d", "#538735", "#0d4c00"]),
  makeRamp("broc", "Broc 蓝橄", "diverging", ["#2c1a4c", "#2a5183", "#6f92b3", "#c4d2e0", "#e4e4c8", "#aeae73", "#646434", "#262600"]),
  makeRamp("cork", "Cork 蓝绿", "diverging", ["#2c194c", "#2a5284", "#688db0", "#c0cfde", "#c8dbc8", "#71a071", "#266a25", "#0f2903"]),
  makeRamp("tol_sunset", "日落两极", "diverging", ["#364b9a", "#6ea6cd", "#c2e4ef", "#eaeccc", "#fdb366", "#dd3d2d", "#a50026"]),
  makeRamp("tol_burd", "经典蓝红", "diverging", ["#2166ac", "#92c5de", "#f7f7f7", "#f4a582", "#b2182b"]),
  makeRamp("carto_geyser", "青褐发散", "diverging", ["#008080", "#70a494", "#b4c8a8", "#f6edbd", "#edbb8a", "#de8a5a", "#ca562c"]),
  makeRamp("carto_armyrose", "橄榄玫瑰", "diverging", ["#798234", "#a3ad62", "#d0d3a2", "#fdfbe4", "#f0c6c3", "#df91a3", "#d46780"]),
  makeRamp("carto_tealrose", "青绿玫红", "diverging", ["#009392", "#72aaa1", "#b1c7b3", "#f1eac8", "#e5b9ad", "#d98994", "#d0587e"]),
  makeRamp("carto_earth", "大地两极", "diverging", ["#a16928", "#bd925a", "#d6bd8d", "#edeac2", "#b5c8b8", "#79a7ac", "#2887a1"]),
  makeRamp("carto_temps", "冷暖温度", "diverging", ["#009392", "#39b185", "#9ccb86", "#e9e29c", "#eeb479", "#e88471", "#cf597e"]),
  makeRamp("RdYlBu", "RdYlBu", "diverging", ["#a50026", "#fdae61", "#ffffbf", "#abd9e9", "#313695"]),
  makeRamp("RdBu", "RdBu", "diverging", ["#67001f", "#d6604d", "#f7f7f7", "#4393c3", "#053061"]),
  makeRamp("PiYG", "粉绿发散", "diverging", ["#8e0152", "#de77ae", "#f7f7f7", "#7fbc41", "#276419"]),
  makeRamp("BrBG", "棕青发散", "diverging", ["#543005", "#bf812d", "#f5f5f5", "#35978f", "#003c30"]),
  makeRamp("coolwarm", "冷暖对比", "diverging", ["#3b4cc0", "#8fb1fe", "#dddddd", "#f4987a", "#b40426"]),

  // 明暗色阶 (Value / Light-to-Dark & Grayscale)
  makeRamp("oslo", "Oslo 暗蓝明暗", "value", ["#010101", "#0f2133", "#194169", "#3364a1", "#6b8ec8", "#97a9c9", "#ffffff"]),
  makeRamp("bilbao", "Bilbao 褐白明暗", "value", ["#4c0001", "#7d2e34", "#9d5754", "#a5745b", "#bbb287", "#cbcac1", "#ffffff"]),
  makeRamp("turku", "Turku 灰暖明暗", "value", ["#000000", "#2c2c27", "#53523e", "#797750", "#af9c68", "#dba886", "#ffe6e6"]),
  makeRamp("mono_indigo", "单色靛蓝明暗", "value", ["#f4f5fb", "#d7dcf0", "#a8b3df", "#6c7fc2", "#3b4f9a", "#1f2b5c"]),
  makeRamp("mono_slate", "单色石板明暗", "value", ["#f7f8f9", "#dde2e6", "#b2bdc7", "#7c8b99", "#4b5966", "#232c33"]),
  makeRamp("Greys", "白到黑灰度", "value", ["#ffffff", "#d9d9d9", "#969696", "#525252", "#000000"]),
  makeRamp("gray", "黑到白灰度", "value", ["#000000", "#4d4d4d", "#808080", "#bfbfbf", "#ffffff"]),
  makeRamp("bone", "冷银骨骼", "value", ["#000000", "#3a4552", "#6b7d8e", "#a9bcc9", "#ffffff"]),
  makeRamp("copper", "铜褐明暗", "value", ["#000000", "#4d311f", "#99623e", "#e0905b", "#ffc77f"]),

  // 地形与水深 (Elevation & Bathymetry)
  makeRamp("pub_dem_terrain", "科研地形高程", "terrain", ["#6f9860", "#a6c576", "#e6de9c", "#d9af68", "#bc7344", "#8a4d32", "#d9d2cb"]),
  makeRamp("elevation_arcgis", "ArcGIS 高程", "terrain", ["#38a800", "#8bd100", "#ffff80", "#ffaa00", "#ad5313", "#6b2400", "#ffffff"]),
  makeRamp("hypsometric", "分层设色", "terrain", ["#d8e6cf", "#e7ecd1", "#f3eac2", "#e4cfa0", "#cca97f", "#b68e74", "#f5f5f5"]),
  makeRamp("terrain", "Terrain", "terrain", ["#333399", "#009966", "#cccc66", "#996633", "#ffffff"]),
  makeRamp("bathymetry", "海深蓝阶", "terrain", ["#ebf5fb", "#c6e2f2", "#99cae6", "#6baddb", "#408bc9", "#13427d", "#09244d"]),
  makeRamp("ocean_depth", "ArcGIS 深海", "terrain", ["#e6f7ff", "#b3e0f2", "#66bce0", "#1f8ac0", "#0b5791", "#052d54", "#02152b"]),
];

// Exact hex stops synced with gis_agent/integrations/plotting/palettes.py QUALITATIVE_PALETTES
export const DISCRETE_RASTER_RAMPS: DiscreteRasterRamp[] = [
  { id: "pub_lulc", label: "土地利用", category: "qualitative", colors: ["#e6c86b", "#2e7d32", "#81c784", "#4f92c3", "#d64541", "#c9b38c", "#b3d4e5"] },
  { id: "landcover_soft", label: "柔和地类", category: "qualitative", colors: ["#4D8C57", "#A3C585", "#DFC98A", "#C77A62", "#6CA6CD", "#8B7D7B", "#D9D9D9"] },
  { id: "arcgis_pastel", label: "ArcGIS 柔和", category: "qualitative", colors: ["#8DD3C7", "#FFFFB3", "#BEBADA", "#FB8072", "#80B1D3", "#FDB462", "#B3DE69", "#FCCDE5"] },
  { id: "okabe_ito", label: "色盲友好", category: "qualitative", colors: ["#0072B2", "#D55E00", "#009E73", "#CC79A7", "#E69F00", "#56B4E9", "#F0E442", "#000000"] },
  { id: "npg", label: "Nature 分类", category: "qualitative", colors: ["#E64B35", "#4DBBD5", "#00A087", "#3C5488", "#F39B7F", "#8491B4", "#91D1C2", "#DC0000", "#7E6148", "#B09C85"] },
  { id: "nature_semantic", label: "Nature 语义", category: "qualitative", colors: ["#0F4D92", "#8BCF8B", "#B64342", "#42949E", "#9A4D8E", "#CFCECE"] },
  { id: "nmi_pastel", label: "NMI 淡彩", category: "qualitative", colors: ["#484878", "#7884B4", "#B4C0E4", "#E4E4F0", "#E4CCD8", "#F0C0CC"] },
  { id: "tol_muted", label: "Tol 柔和", category: "qualitative", colors: ["#332288", "#88CCEE", "#44AA99", "#117733", "#999933", "#DDCC77", "#CC6677", "#882255", "#AA4499"] },
  { id: "tol_bright", label: "Tol 明亮", category: "qualitative", colors: ["#4477AA", "#EE6677", "#228833", "#CCBB44", "#66CCEE", "#AA3377", "#BBBBBB"] },
  { id: "lancet", label: "Lancet 期刊", category: "qualitative", colors: ["#00468B", "#ED0000", "#42B540", "#0099B4", "#925E9F", "#FDAF91", "#AD002A", "#ADB6B6", "#1B1919"] },
  { id: "aaas", label: "AAAS Science", category: "qualitative", colors: ["#3B4992", "#EE0000", "#008B45", "#631879", "#008280", "#BB0021", "#5F559B", "#A20056", "#808180", "#1B1919"] },
  { id: "jco", label: "JCO 期刊", category: "qualitative", colors: ["#0073C2", "#EFC000", "#868686", "#CD534C", "#7AA6DC", "#003C67", "#8F7700", "#3B3B3B", "#A73030", "#4A6990"] },
  { id: "carto_safe", label: "CARTO 安全", category: "qualitative", colors: ["#88CCEE", "#CC6677", "#DDCC77", "#117733", "#332288", "#AA4499", "#44AA99", "#999933", "#661100", "#6699CC", "#888888"] },
  { id: "carto_prism", label: "CARTO 棱镜", category: "qualitative", colors: ["#5F4690", "#1D6996", "#38A6A5", "#0F8554", "#73AF48", "#EDAD08", "#E17C05", "#CC503E", "#94346E", "#6F4070", "#994E95", "#666666"] },
  { id: "morandi_geo", label: "莫兰迪地学", category: "qualitative", colors: ["#6B8E8E", "#C89B7B", "#8FA3B8", "#D4B483", "#A4849C", "#7D9B76", "#B87A7A", "#9E9A90"] },
];

const DISCRETE_MAP = new Map(DISCRETE_RASTER_RAMPS.map((r) => [r.id, r]));
const CONTINUOUS_MAP = new Map(CONTINUOUS_RASTER_RAMPS.map((r) => [r.id, r]));

function normalizeRampStops(stops: string[]): string[] | null {
  if (stops.length < 2 || stops.length > 12) return null;
  const normalized = stops.map((stop) => stop.trim().toUpperCase());
  return normalized.every((stop) => /^#[0-9A-F]{6}$/.test(stop)) ? normalized : null;
}

export function createCustomRampId(stops: string[]): string | null {
  const normalized = normalizeRampStops(stops);
  return normalized ? `${CUSTOM_RAMP_PREFIX}${normalized.map((stop) => stop.slice(1)).join("_")}` : null;
}

export function getCustomRampStops(id: string): string[] | null {
  const { base } = stripCmapReverse(id);
  if (!base.startsWith(CUSTOM_RAMP_PREFIX)) return null;
  const encoded = base.slice(CUSTOM_RAMP_PREFIX.length).split("_");
  if (encoded.length < 2 || encoded.length > 12 || !encoded.every((stop) => /^[0-9A-Fa-f]{6}$/.test(stop))) return null;
  return encoded.map((stop) => `#${stop.toUpperCase()}`);
}

export function readCustomRasterRamps(): CustomRasterRamp[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(CUSTOM_RAMP_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item): CustomRasterRamp[] => {
      if (!item || typeof item !== "object") return [];
      const candidate = item as { label?: unknown; stops?: unknown };
      if (typeof candidate.label !== "string" || !Array.isArray(candidate.stops) || !candidate.stops.every((stop) => typeof stop === "string")) return [];
      const stops = normalizeRampStops(candidate.stops as string[]);
      const id = stops && createCustomRampId(stops);
      if (!stops || !id) return [];
      return [{ id, label: candidate.label.slice(0, 40) || "自定义色带", category: "sequential", stops, css: `linear-gradient(90deg,${stops.join(",")})` }];
    }).slice(0, 40);
  } catch {
    return [];
  }
}

export function saveCustomRasterRamp(label: string, stops: string[]): CustomRasterRamp | null {
  const normalized = normalizeRampStops(stops);
  const id = normalized && createCustomRampId(normalized);
  if (!normalized || !id || typeof window === "undefined") return null;
  const ramp: CustomRasterRamp = {
    id,
    label: label.trim().slice(0, 40) || "自定义色带",
    category: "sequential",
    stops: normalized,
    css: `linear-gradient(90deg,${normalized.join(",")})`,
  };
  const ramps = readCustomRasterRamps().filter((item) => item.id !== id);
  try {
    window.localStorage.setItem(CUSTOM_RAMP_STORAGE_KEY, JSON.stringify([ramp, ...ramps].slice(0, 40)));
  } catch {
    return null;
  }
  return ramp;
}

export function deleteCustomRasterRamp(id: string): CustomRasterRamp[] {
  const ramps = readCustomRasterRamps().filter((item) => item.id !== id);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(CUSTOM_RAMP_STORAGE_KEY, JSON.stringify(ramps));
    } catch {
      // Keep the in-memory list usable when browser storage is unavailable.
    }
  }
  return ramps;
}

export function stripCmapReverse(id: string): { base: string; reversed: boolean } {
  const clean = (id || "").trim();
  if (clean.endsWith("_r") && clean.length > 2) {
    return { base: clean.slice(0, -2), reversed: true };
  }
  return { base: clean, reversed: false };
}

export function isDiscreteColormap(id: string): boolean {
  return DISCRETE_MAP.has(stripCmapReverse(id).base);
}

export function supportsRasterCenter(band: number, colormap: string, method?: RasterClassifyMethod): boolean {
  return band !== 0 && (!method || method === "continuous") &&
    CONTINUOUS_MAP.get(stripCmapReverse(colormap).base)?.category === "diverging";
}

export function getDiscreteColors(id: string): string[] | null {
  const { base, reversed } = stripCmapReverse(id);
  const cols = DISCRETE_MAP.get(base)?.colors;
  if (!cols) return null;
  return reversed ? [...cols].reverse() : cols;
}

function continuousStops(id: string): string[] {
  const { base, reversed } = stripCmapReverse(id);
  const stops = getCustomRampStops(base) ?? CONTINUOUS_MAP.get(base)?.stops ?? CONTINUOUS_MAP.get("viridis")!.stops;
  return reversed ? [...stops].reverse() : stops;
}

export function getContinuousCss(id: string): string {
  const stops = getDiscreteColors(id) ?? continuousStops(id);
  return "linear-gradient(90deg," + stops.join(",") + ")";
}

export function getSteppedColors(id: string, count: number = 5): string[] {
  const k = Math.max(2, Math.min(12, count));
  const discrete = getDiscreteColors(id);
  if (discrete) return Array.from({ length: k }, (_, i) => discrete[i % discrete.length]);
  // Sample the entire ramp, including intermediate shades when classes outnumber stops.
  const stops = continuousStops(id);
  return Array.from({ length: k }, (_, i) => {
    const pos = (i * (stops.length - 1)) / (k - 1);
    const left = Math.floor(pos);
    if (left === pos) return stops[left];
    const channel = (hex: string, offset: number) => parseInt(hex.slice(offset, offset + 2), 16);
    return "#" + [1, 3, 5].map((offset) => {
      const a = channel(stops[left], offset);
      const b = channel(stops[left + 1], offset);
      return Math.round(a + (b - a) * (pos - left)).toString(16).padStart(2, "0");
    }).join("");
  });
}

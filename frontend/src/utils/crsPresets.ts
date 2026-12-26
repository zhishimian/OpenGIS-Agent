export interface CrsPreset {
  id: string;
  label: string;
  shortLabel: string;
  value: string;
  group: "geographic" | "china" | "world" | "custom";
  badge?: string;
  desc?: string;
  keywords?: string[];
  isCustom?: boolean;
}

export const CUSTOM_CRS_STORAGE_KEY = "opengis.custom_crs_presets.v1";

export const CHINA_ALBERS_PROJ =
  "+proj=aea +lat_1=25 +lat_2=47 +lon_0=105 +datum=WGS84 +units=m";

export const CHINA_LAMBERT_PROJ =
  "+proj=lcc +lat_1=25 +lat_2=47 +lat_0=0 +lon_0=105 +datum=WGS84 +units=m";

export const TIBET_ALBERS_PROJ =
  "+proj=aea +lat_1=28 +lat_2=38 +lon_0=90 +datum=WGS84 +units=m";

export const NORTH_HEMI_AEQD_PROJ =
  "+proj=aeqd +lat_0=90 +lon_0=105 +datum=WGS84 +units=m";

export const CRS_PRESETS: CrsPreset[] = [
  // 地理坐标系
  { id: "wgs84", label: "WGS 84 经纬度 (EPSG:4326)", shortLabel: "EPSG:4326", value: "EPSG:4326", group: "geographic", badge: "经纬度", desc: "全球通用经纬度坐标，适合数据交换；面积与角度随纬度有畸变", keywords: ["wgs84", "经纬度", "地理"] },
  { id: "cgcs2000", label: "CGCS2000 经纬度 (EPSG:4490)", shortLabel: "EPSG:4490", value: "EPSG:4490", group: "geographic", badge: "经纬度", desc: "中国国家大地 2000 地理坐标系，与 WGS84 在米级以下几乎一致", keywords: ["cgcs2000", "2000", "国家大地"] },
  { id: "nad83", label: "NAD83 经纬度 (EPSG:4269)", shortLabel: "EPSG:4269", value: "EPSG:4269", group: "geographic", badge: "经纬度", desc: "北美地区常用地理坐标系", keywords: ["nad83", "北美"] },
  { id: "etrs89", label: "ETRS89 经纬度 (EPSG:4258)", shortLabel: "EPSG:4258", value: "EPSG:4258", group: "geographic", badge: "经纬度", desc: "欧洲地区常用地理坐标系", keywords: ["etrs89", "欧洲"] },

  // 中国与东亚投影
  { id: "china_albers", label: "中国 Albers 等积 (lon_0=105)", shortLabel: "China Albers", value: CHINA_ALBERS_PROJ, group: "china", badge: "面积准确", desc: "全国及大区域统计专题图首选，等积不变形", keywords: ["albers", "等积", "全国", "aea"] },
  { id: "china_lambert", label: "中国 Lambert 正形圆锥 (lon_0=105)", shortLabel: "China LCC", value: CHINA_LAMBERT_PROJ, group: "china", badge: "形状准确", desc: "东西跨度大的全国/区域底图，局部角度与轮廓准确", keywords: ["lambert", "lcc", "圆锥", "全国"] },
  { id: "tibet_albers", label: "青藏高原 Albers 等积 (lon_0=90)", shortLabel: "青藏 Albers", value: TIBET_ALBERS_PROJ, group: "china", badge: "面积准确", desc: "专为青藏高原及周边高寒区优化的等积圆锥投影", keywords: ["青藏", "高原", "tibet", "albers", "aea"] },
  { id: "cgcs2000_3deg_75", label: "CGCS2000 3°带 75°E (EPSG:4534)", shortLabel: "EPSG:4534", value: "EPSG:4534", group: "china", badge: "局部高精度", desc: "适用于 73.5°E~76.5°E 范围的大比例尺制图与量算", keywords: ["3度带", "高斯", "新疆"] },
  { id: "cgcs2000_3deg_84", label: "CGCS2000 3°带 84°E (EPSG:4537)", shortLabel: "EPSG:4537", value: "EPSG:4537", group: "china", badge: "局部高精度", desc: "适用于 82.5°E~85.5°E 范围的大比例尺制图与量算", keywords: ["3度带", "高斯", "新疆"] },
  { id: "cgcs2000_3deg_93", label: "CGCS2000 3°带 93°E (EPSG:4540)", shortLabel: "EPSG:4540", value: "EPSG:4540", group: "china", badge: "局部高精度", desc: "适用于 91.5°E~94.5°E（青海/西藏东部）高精度量算", keywords: ["3度带", "高斯", "青海", "西藏"] },
  { id: "cgcs2000_3deg_105", label: "CGCS2000 3°带 105°E (EPSG:4544)", shortLabel: "EPSG:4544", value: "EPSG:4544", group: "china", badge: "局部高精度", desc: "适用于川渝/陕甘等 103.5°E~106.5°E 区域", keywords: ["3度带", "高斯", "四川", "重庆", "陕西"] },
  { id: "cgcs2000_3deg_114", label: "CGCS2000 3°带 114°E (EPSG:4547)", shortLabel: "EPSG:4547", value: "EPSG:4547", group: "china", badge: "局部高精度", desc: "适用于华中/珠三角 112.5°E~115.5°E 区域", keywords: ["3度带", "高斯", "武汉", "广州", "深圳"] },
  { id: "cgcs2000_3deg_117", label: "CGCS2000 3°带 117°E (EPSG:4548)", shortLabel: "EPSG:4548", value: "EPSG:4548", group: "china", badge: "局部高精度", desc: "适用于京津冀/皖鲁 115.5°E~118.5°E 区域", keywords: ["3度带", "高斯", "北京", "合肥", "天津"] },
  { id: "cgcs2000_3deg_120", label: "CGCS2000 3°带 120°E (EPSG:4549)", shortLabel: "EPSG:4549", value: "EPSG:4549", group: "china", badge: "局部高精度", desc: "适用于长三角 118.5°E~121.5°E 区域", keywords: ["3度带", "高斯", "上海", "杭州", "南京"] },
  { id: "cgcs2000_3deg_126", label: "CGCS2000 3°带 126°E (EPSG:4551)", shortLabel: "EPSG:4551", value: "EPSG:4551", group: "china", badge: "局部高精度", desc: "适用于东北中部 124.5°E~127.5°E 区域", keywords: ["3度带", "高斯", "哈尔滨", "东北"] },
  { id: "cgcs2000_6deg_87", label: "CGCS2000 6°带 87°E (EPSG:4496)", shortLabel: "EPSG:4496", value: "EPSG:4496", group: "china", badge: "局部高精度", desc: "适用于新疆/藏西 6°分带中小比例尺地形图", keywords: ["6度带", "高斯"] },
  { id: "cgcs2000_6deg_99", label: "CGCS2000 6°带 99°E (EPSG:4498)", shortLabel: "EPSG:4498", value: "EPSG:4498", group: "china", badge: "局部高精度", desc: "适用于青藏/滇西 6°分带中小比例尺地形图", keywords: ["6度带", "高斯"] },
  { id: "cgcs2000_6deg_111", label: "CGCS2000 6°带 111°E (EPSG:4500)", shortLabel: "EPSG:4500", value: "EPSG:4500", group: "china", badge: "局部高精度", desc: "适用于华中/华南 6°分带中小比例尺地形图", keywords: ["6度带", "高斯"] },
  { id: "web_mercator", label: "Web 墨卡托 (EPSG:3857)", shortLabel: "EPSG:3857", value: "EPSG:3857", group: "china", badge: "形状准确", desc: "互联网瓦片底图标准，高纬度面积放大严重", keywords: ["mercator", "墨卡托", "web"] },

  // 通用分区与全球/极地
  { id: "auto_utm", label: "自动 UTM 分带 (按数据中心)", shortLabel: "auto_utm", value: "auto_utm", group: "world", badge: "局部高精度", desc: "根据数据经纬度自动匹配对应 UTM 投影带，小区域量算首选", keywords: ["utm", "自动"] },
  { id: "equal_earth", label: "Equal Earth 等积 (EPSG:8857)", shortLabel: "EPSG:8857", value: "EPSG:8857", group: "world", badge: "面积准确", desc: "现代科研世界专题图首选，等积且外形美观", keywords: ["equal earth", "世界", "等积"] },
  { id: "robinson", label: "Robinson (ESRI:54030)", shortLabel: "ESRI:54030", value: "ESRI:54030", group: "world", badge: "折中均衡", desc: "经典全球折中投影，视觉舒适，不严格等积也不正形", keywords: ["robinson", "世界"] },
  { id: "mollweide", label: "Mollweide 等积 (ESRI:54009)", shortLabel: "ESRI:54009", value: "ESRI:54009", group: "world", badge: "面积准确", desc: "椭圆等积世界投影，适合全球密度与分布统计图", keywords: ["mollweide", "摩尔维德", "世界"] },
  { id: "winkel_tripel", label: "Winkel Tripel (ESRI:54042)", shortLabel: "ESRI:54042", value: "ESRI:54042", group: "world", badge: "折中均衡", desc: "综合畸变极小的世界折中投影（国家地理常用）", keywords: ["winkel", "世界"] },
  { id: "arctic_polar", label: "北极极地方位 (EPSG:3413)", shortLabel: "EPSG:3413", value: "EPSG:3413", group: "world", badge: "形状准确", desc: "北极/格陵兰海冰与极地科研常用立体投影", keywords: ["北极", "polar", "arctic"] },
  { id: "antarctic_polar", label: "南极极地方位 (EPSG:3031)", shortLabel: "EPSG:3031", value: "EPSG:3031", group: "world", badge: "形状准确", desc: "南极大陆冰盖与极地科研常用立体投影", keywords: ["南极", "polar", "antarctic"] },
  { id: "north_hemi_aeqd", label: "北半球等距方位 (lon_0=105)", shortLabel: "AEQD North", value: NORTH_HEMI_AEQD_PROJ, group: "world", badge: "等距方位", desc: "从北极中心出发的真实距离准确，适合环北极研究", keywords: ["北半球", "等距方位", "aeqd", "青藏"] },
];

export function recommendCrsPreset(bboxWgs84: [number, number, number, number] | null | undefined): string {
  if (!bboxWgs84 || bboxWgs84.length !== 4) return "EPSG:4326";
  const [w, s, e, n] = bboxWgs84;
  if (![w, s, e, n].every(Number.isFinite) || e <= w || n <= s) return "EPSG:4326";
  const lonSpan = e - w;
  const latSpan = n - s;
  const maxSpan = Math.max(lonSpan, latSpan);
  if (maxSpan < 6) return "auto_utm";
  if (lonSpan > 120) return "EPSG:8857";
  const overlapsChina = e >= 72 && w <= 136 && n >= 16 && s <= 55;
  if (overlapsChina) return CHINA_ALBERS_PROJ;
  return "EPSG:8857";
}

export const CRS_GROUPS: Array<{ id: CrsPreset["group"]; label: string }> = [
  { id: "custom", label: "自定义常用" },
  { id: "geographic", label: "地理坐标系" },
  { id: "china", label: "中国与东亚投影" },
  { id: "world", label: "通用分区与全球/极地" },
];

export function loadCustomCrsPresets(): CrsPreset[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(CUSTOM_CRS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item.label === "string" && typeof item.value === "string" && item.value.trim())
      .map((item) => {
        const value = item.value.trim();
        const label = item.label.trim() || value;
        return {
          id: typeof item.id === "string" && item.id ? item.id : `custom_${value.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 32)}`,
          label,
          shortLabel: label.length > 18 ? `${label.slice(0, 16)}…` : label,
          value,
          group: "custom" as const,
          isCustom: true,
        };
      });
  } catch {
    return [];
  }
}

export function saveCustomCrsPresets(items: CrsPreset[]): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(CUSTOM_CRS_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Ignore storage quota or private-mode failures.
  }
}

export function filterCrsPresets(presets: CrsPreset[], query: string): CrsPreset[] {
  const q = query.trim().toLowerCase();
  if (!q) return presets;
  return presets.filter((p) => {
    const hay = [p.label, p.shortLabel, p.value, p.id, ...(p.keywords || [])].join(" ").toLowerCase();
    return hay.includes(q);
  });
}

export function findCrsPreset(
  value: string | null | undefined,
  customPresets: CrsPreset[] = []
): CrsPreset | undefined {
  if (!value) return undefined;
  const norm = value.trim().toLowerCase();
  return [...customPresets, ...CRS_PRESETS].find(
    (p) => p.value.toLowerCase() === norm || p.id === norm
  );
}

export function formatCrsShortLabel(
  value: string | null | undefined,
  customPresets: CrsPreset[] = []
): string {
  const clean = (value || "").trim();
  if (!clean) return "EPSG:4326";
  const hit = findCrsPreset(clean, customPresets);
  if (hit) return hit.shortLabel;
  return clean.length > 22 ? `${clean.slice(0, 20)}…` : clean;
}

/** Use one zone for the entire sheet, even when the pointer crosses a zone boundary. */
export function resolveSheetCrs(crs: string, bounds: [number, number, number, number] | null): string {
  if (crs.toLowerCase() !== "auto_utm" || !bounds) return crs;
  const [w, s, e, n] = bounds;
  const zone = Math.max(1, Math.min(60, Math.floor(((w + e) / 2 + 180) / 6) + 1));
  return "EPSG:" + ((s + n >= 0 ? 32600 : 32700) + zone);
}

export function localCoordinates(crs: string, lon: number, lat: number): string | null {
  if (crs.toUpperCase() === "EPSG:4326") return lon.toFixed(5) + "°, " + lat.toFixed(5) + "°";
  if (crs.toUpperCase() === "EPSG:3857" && Math.abs(lat) < 90) {
    const x = 6378137 * lon * Math.PI / 180;
    const y = 6378137 * Math.asinh(Math.tan(lat * Math.PI / 180));
    return x.toFixed(1) + ", " + y.toFixed(1) + " m";
  }
  return null;
}

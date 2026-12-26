export type ExecutionPolicy = "auto" | "plan_first" | "step_review";
export type WorkspaceTab = "map" | "figures" | "code";
export type RightPaneTab = "chat" | "symbology" | "layout";
export type MapToolMode = "pan" | "identify" | "bbox" | "polygon" | "select_fid";
export type BasemapKind = "offline" | "osm" | "positron" | "dark" | "voyager" | "tianditu_vec" | "tianditu_img" | "tianditu_ter" | "esri_street" | "esri_imagery" | "esri_topo";

export const BASEMAP_GROUPS: ReadonlyArray<{
  label: string; options: ReadonlyArray<readonly [BasemapKind, string]>;
}> = [
  { label: "基础", options: [["offline", "空白"], ["osm", "OSM 街道"]] },
  { label: "Esri", options: [["esri_street", "街道"], ["esri_imagery", "影像"], ["esri_topo", "地形图"]] },
  { label: "CARTO", options: [["positron", "浅色 Positron"], ["dark", "深色 Dark"], ["voyager", "彩色 Voyager"]] },
  { label: "天地图", options: [["tianditu_vec", "矢量"], ["tianditu_img", "影像"], ["tianditu_ter", "地形晕渲"]] },
];
export const BASEMAP_OPTIONS = BASEMAP_GROUPS.flatMap((group) => group.options);
export type LayerRole = "result" | "intermediate" | "input";

export interface PlanStep {
  content: string;
  status: "pending" | "in_progress" | "completed";
}

export interface PlanSnapshot {
  goal: string;
  steps: PlanStep[];
}

export interface CheckpointOption {
  id: string;
  label: string;
  description?: string;
  recommended?: boolean;
}

export interface CheckpointRequest {
  request_id: string;
  checkpoint_kind?: "clarification" | "plan_approval" | "cartography_review" | "parameter_tuning" | string;
  summary: string;
  question?: string;
  options?: CheckpointOption[];
  reason?: string;
  artifacts?: string[];
  unresolved?: string[];
}

export interface UsageStats {
  calls: number;
  prompt_tokens: number;
  cached_tokens: number;
  completion_tokens: number;
  cache_hit_ratio: number;
  estimated_cny: number;
}

export interface BasemapConfig {
  carto_api_key: string;
  tianditu_token: string;
}

export interface StudioPreferences extends BasemapConfig {
  north_style: "compass_star" | "sleek_needle" | "chevron" | "line_arrow" | "none";
  scale_style: "cartographic" | "ticked" | "double_box" | "none";
  label_language: "随任务" | "中文" | "英文" | "中英双语";
  basemap: BasemapKind;
  basemap_labels: boolean;
  hillshade_overlay: boolean;
  show_title?: boolean;
  show_graticule?: boolean;
  execution_policy: ExecutionPolicy;
}

export interface EnvInfo {
  preferences: StudioPreferences | null;
  project_dir: string;
  has_qgis: boolean;
  qgis_dir: string | null;
  detected_qgis_dirs: string[];
  python: {
    executable: string;
    version: string;
    has_qgis: boolean;
    packages: Record<string, string>;
  };
  credentials: {
    configured: boolean;
    supports_images?: boolean;
    source: string;
    provider: string;
    model: string;
    base_url: string;
    api_key_env: string;
    keyring_backend: string | null;
  };
}

export interface WorkspaceFileItem {
  name: string;
  path: string;
  rel_path: string;
  is_dir: boolean;
  kind: string;
  bytes: number;
  is_spatial?: boolean;
  attached?: boolean;
}

export interface SessionSummary {
  title?: string;
  session_id: string;
  busy: boolean;
  waiting: boolean;
  status: string;
  message_count: number;
  usage: UsageStats;
}

export interface FigureSvgLayer {
  id: string;
  semantic: boolean;
  child_count: number;
}

export type LayoutFirstPass = "none" | "summary" | "preview";

export interface LayoutReview {
  status: "applied" | "unchanged" | "invalid" | "unavailable" | "rejected" | "failed";
  preview?: boolean;
  model?: string;
  tokens?: number;
  changed?: string[];
  note?: string;
}

export interface FigureItem {
  id: string;
  name: string;
  version: number;
  directory: string;
  png_path: string | null;
  svg_path: string | null;
  preview_path: string | null;
  manifest_path: string | null;
  bytes: number;
  layout_review?: LayoutReview;
  layout_diagnostics?: Record<string, any>;
  warnings?: string[];
  figure_meta?: { width_mm?: number; height_mm?: number; dpi?: number };
  svg_layers: FigureSvgLayer[];
  current_formats?: string[];
  layout_spec_path?: string | null;
  has_layout_spec?: boolean;
}

export type LayoutBBox = [number, number, number, number];
export type LayoutScaleStyle = "cartographic" | "ticked" | "double_box" | "none";
export type LayoutNorthStyle = "compass_star" | "sleek_needle" | "chevron" | "line_arrow" | "none";
export type LayoutTextAlign = "left" | "center" | "right";

export type LayoutCanvasPreset =
  | "auto"
  | "custom"
  | "nature_single"
  | "nature_double"
  | "elsevier_single"
  | "elsevier_1_5"
  | "elsevier_double"
  | "science_single"
  | "science_double"
  | "cn_journal"
  | "a4_landscape"
  | "a4_portrait"
  | "ppt_16_9";

export type LayoutTickSides = "bl" | "all" | "none";

export type LayoutShapeKind = "rect" | "arrow";
export type LayoutLineStyle = "solid" | "dashed";
export type LayoutArrowDirection = "tr" | "tl" | "br" | "bl";
export type LayoutArrowHeadStyle = "triangle" | "open" | "double";

export interface LayoutCanvas {
  width_mm: number;
  height_mm: number;
  dpi: number;
  facecolor: string;
  preset?: LayoutCanvasPreset | string;
}

export interface LayoutSource {
  script_path: string | null;
  inputs: string[];
  output_dir: string | null;
  saved_at: string | null;
}

export interface LayoutTitleElement {
  bbox: LayoutBBox | null;
  text: string;
  fontsize: number;
  ha: LayoutTextAlign;
  visible: boolean;
  font_family?: LayoutFontFamily;
  halo?: boolean;
  halo_color?: string;
  halo_width?: number;
}

export interface LayoutLegendElement {
  bbox: LayoutBBox | null;
  title: string;
  fontsize: number;
  visible: boolean;
  ncol?: number;
  frameon?: boolean;
  title_text?: string;
  label_overrides?: Record<string, string>;
}

export interface LayoutScaleBarElement {
  bbox: LayoutBBox | null;
  style: LayoutScaleStyle;
  visible: boolean;
}

export interface LayoutNorthArrowElement {
  bbox: LayoutBBox | null;
  style: LayoutNorthStyle;
  visible: boolean;
}

export interface LayoutMapPanelElement {
  id: string;
  name: string;
  bbox: LayoutBBox;
  crs: string;
  extent: [number, number, number, number] | null;
  visible: boolean;
  show_graticule?: boolean;
  tick_sides?: LayoutTickSides;
  frame_linewidth?: number;
  tick_fontsize?: number;
  colormap?: string | null;
  vcenter?: number | null;
}

export interface LayoutScaleBarInstance {
  id: string;
  panel_id: string;
  label: string;
  bbox: LayoutBBox | null;
  style: LayoutScaleStyle;
  visible: boolean;
}

export interface LayoutNorthArrowInstance {
  id: string;
  panel_id: string;
  label: string;
  bbox: LayoutBBox | null;
  style: LayoutNorthStyle;
  visible: boolean;
}

export interface LayoutLegendInstance {
  id: string;
  panel_id: string;
  label: string;
  bbox: LayoutBBox | null;
  title: string;
  fontsize: number;
  visible: boolean;
  ncol?: number;
  frameon?: boolean;
  title_text?: string;
  label_overrides?: Record<string, string>;
}

export interface LayoutColorbarInstance {
  id: string;
  panel_id: string;
  label: string;
  bbox: LayoutBBox | null;
  label_text: string;
  fontsize: number;
  tick_fontsize?: number;
  font_family?: LayoutFontFamily;
  colormap?: string | null;
  vcenter?: number | null;
  visible: boolean;
}

export interface LayoutPanelTitleInstance {
  id: string;
  panel_id: string;
  label: string;
  bbox: LayoutBBox | null;
  text: string;
  fontsize: number;
  visible: boolean;
  font_family?: LayoutFontFamily;
  halo?: boolean;
  halo_color?: string;
  halo_width?: number;
}

export type LayoutFontFamily = "auto" | "times" | "arial" | "song" | "hei" | "kai" | "mono";

export type LayoutTextBgMode = "none" | "white_soft";

export interface LayoutTextAnnotation {
  id: string;
  text: string;
  bbox: LayoutBBox;
  visible: boolean;
  fontsize: number;
  font_family: LayoutFontFamily;
  color: string;
  bold: boolean;
  italic: boolean;
  align: LayoutTextAlign;
  bg_mode: LayoutTextBgMode;
  halo?: boolean;
  halo_color?: string;
  halo_width?: number;
}

export interface LayoutShapeAnnotation {
  id: string;
  shape: LayoutShapeKind;
  bbox: LayoutBBox;
  visible: boolean;
  stroke_color: string;
  line_width: number;
  line_style: LayoutLineStyle;
  fill_color: string;
  arrow_direction?: LayoutArrowDirection;
  arrow_head_style?: LayoutArrowHeadStyle;
  arrow_head_size?: number;
}

export interface LayoutElements {
  title: LayoutTitleElement;
  legend: LayoutLegendElement;
  scale_bar: LayoutScaleBarElement;
  north_arrow: LayoutNorthArrowElement;
  scale_bars?: LayoutScaleBarInstance[];
  north_arrows?: LayoutNorthArrowInstance[];
  legends?: LayoutLegendInstance[];
  colorbars?: LayoutColorbarInstance[];
  panel_titles?: LayoutPanelTitleInstance[];
  text_annotations?: LayoutTextAnnotation[];
  shape_annotations?: LayoutShapeAnnotation[];
  map_panels: LayoutMapPanelElement[];
  [key: string]: any;
}

export interface LayoutSpec {
  version: 1;
  origin: "bottom-left";
  canvas: LayoutCanvas;
  source: LayoutSource;
  elements: LayoutElements;
  initial_elements: LayoutElements;
}

export type LayoutRevision = Pick<LayoutSpec, "canvas" | "elements"> & { saved_at: string };

export interface LayoutInfoResponse {
  revisions?: LayoutRevision[];
  ok: boolean;
  figure_dir: string;
  layout_spec_path: string;
  layout_spec: LayoutSpec;
  preview_path: string | null;
  script_path: string | null;
  script_missing: boolean;
  missing_inputs: string[];
}

export interface LayoutRenderResponse {
  revisions?: LayoutRevision[];
  svg_layers?: FigureSvgLayer[];
  ok: boolean;
  figure_dir: string;
  layout_spec_path: string;
  layout_spec: LayoutSpec;
  manifest: Record<string, any>;
  manifest_path: string | null;
  files: Record<string, string>;
  preview_path: string | null;
  elapsed_ms: number;
}

export interface SavedLayoutItem {
  name: string;
  saved_at: string;
  path: string;
  figure_dir: string | null;
  preview_path: string | null;
  script_path: string | null;
  script_missing: boolean;
  inputs_count: number;
  missing_inputs: string[];
}

export interface SavedLayoutSaveResponse {
  ok: boolean;
  name: string;
  path: string;
  saved_at: string;
  figure_dir: string | null;
  layout_spec_path: string | null;
  preview_path: string | null;
  script_path: string | null;
  script_missing: boolean;
  missing_inputs: string[];
  layout_spec: LayoutSpec;
}

export interface OpenedLayoutProject {
  revisions?: LayoutRevision[];
  ok: boolean;
  name: string;
  path: string;
  saved_at: string;
  figure_dir: string | null;
  layout_spec_path: string | null;
  preview_path: string | null;
  script_path: string | null;
  script_missing: boolean;
  missing_inputs: string[];
  layout_spec: LayoutSpec;
}

export interface FigureAnnotation {
  id: string;
  figure_path: string;
  norm_bbox: [number, number, number, number];
  note: string;
  target_gid?: string;
}

export interface GeoJsonFeatureCollection {
  type: "FeatureCollection";
  features: Array<{
    type: "Feature";
    properties?: Record<string, any> | null;
    geometry: Record<string, any> | null;
  }>;
  meta?: Record<string, any>;
}

export type RasterClassifyMethod = "continuous" | "unique" | "jenks" | "quantile" | "equal_interval" | "stddev";
export type VectorStyleMode = "single" | "unique" | "graduated" | "continuous" | "proportional";
export type VectorClassifyMethod = "jenks" | "quantile" | "equal_interval" | "stddev" | "geometric";

export type PointShape = "circle" | "square" | "triangle" | "diamond" | "star" | "cross";

export interface LayerItem {
  id: string;
  path: string;
  name: string;
  kind: "vector" | "raster";
  role: LayerRole;
  sourceTool?: string;
  userTouchedVisible?: boolean;
  visible: boolean;
  opacity: number;
  color: string;
  styleField: string | null;
  breaks: number[];
  palette: string[];
  vectorStatsState?: "loading" | "error" | "empty";
  vectorStyleMode?: VectorStyleMode;
  vectorClassifyMethod?: VectorClassifyMethod;
  vectorNumClasses?: number;
  vectorCategories?: string[];
  vectorRange?: [number, number] | null;
  vectorColormap?: string;
  useStyleForExport?: boolean;
  band: number;
  bandCount: number;
  colormap: string;
  vcenter?: number | null;
  pointShape?: PointShape;
  pointSize?: number;
  pointStrokeColor?: string;
  pointStrokeWidth?: number;
  classifyMethod?: RasterClassifyMethod;
  numClasses?: number;
  useColormapForExport?: boolean;
  bboxWgs84: [number, number, number, number] | null;
  fullBboxWgs84: [number, number, number, number] | null;
  fields: string[];
  crs?: string | null;
  geometryType?: string;
  totalFeatures?: number;
  truncated?: boolean;
  viewportLoading?: boolean;
  viewportReturned?: number;
  warnings?: string[];
  geojson?: GeoJsonFeatureCollection;
  rasterBounds?: [number, number, number, number];
  rasterUrl?: string;
  stats?: { min?: number | null; max?: number | null; vmin?: number | null; vmax?: number | null };
  loading?: boolean;
  error?: string;
}

export interface SessionLayerRecord {
  path: string;
  name?: string;
  kind: "vector" | "raster";
  role: LayerRole;
  visible?: boolean;
  opacity?: number;
  color?: string;
  band?: number;
  colormap?: string;
  vcenter?: number | null;
  pointShape?: PointShape;
  pointSize?: number;
  pointStrokeColor?: string;
  pointStrokeWidth?: number;
  classifyMethod?: RasterClassifyMethod;
  numClasses?: number;
  styleField?: string | null;
  vectorStyleMode?: VectorStyleMode | null;
  vectorClassifyMethod?: VectorClassifyMethod | null;
  vectorNumClasses?: number | null;
  breaks?: number[] | null;
  vectorCategories?: string[] | null;
  vectorRange?: [number, number] | null;
  vectorColormap?: string | null;
  useStyleForExport?: boolean;
  order?: number;
  useColormapForExport?: boolean;
}

export interface LayerStylePreference {
  path: string;
  name: string;
  style_mode: VectorStyleMode;
  field?: string;
  classify_method?: VectorClassifyMethod;
  num_classes?: number;
  breaks?: number[];
  colormap?: string;
  color?: string;
}

export interface LayerColormapPreference {
  path: string;
  name: string;
  band: number;
  colormap: string;
  vcenter?: number | null;
  discrete: boolean;
  classify_method?: RasterClassifyMethod;
  num_classes?: number;
}

export interface HighlightedFeature {
  path: string;
  fid: number;
  feature: Record<string, any> | null;
}

export interface PendingContainerSublayer {
  name: string;
  source: string;
  geometry_type?: string;
  feature_count?: number;
  crs?: string;
  bbox_wgs84?: [number, number, number, number] | null;
}

export interface PendingContainer {
  path: string;
  name: string;
  role: LayerRole;
  layers: PendingContainerSublayer[];
}

export interface ToolActivity {
  id: string;
  tool: string;
  status: "running" | "ok" | "error";
  elapsedMs?: number;
  outputs?: any[];
}

export interface IdentifyResult {
  lon: number;
  lat: number;
  tolerance_m: number;
  results: Array<{
    path: string;
    type: "vector" | "raster";
    hits?: Array<{ fid: number; distance: number; properties: Record<string, any> }>;
    inside?: boolean;
    bands?: Array<{
      band: number;
      raw_value: number | null;
      physical_value: number | null;
      unit: string | null;
      is_nodata: boolean;
    }>;
  }>;
}

export interface ExecutionRow {
  execution_id: string;
  tool: string;
  script?: string;
  error?: string;
  sources?: { assistant_index?: number; call_slot?: number };
  status: string;
  elapsed_ms?: number;
  script_snapshot?: string;
  stdout_path?: string;
  stderr_path?: string;
  outputs?: Array<{ path?: string; kind?: string; bytes?: number }>;
}

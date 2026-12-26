import { create } from "zustand";
import { api, buildAuthedUrl, initBackendConnection, isTauriRuntime } from "../api/client";
import {
  computeLayersUnionBbox,
  formatLayerDisplayName,
  isValidWgs84Bbox,
  normalizeLayerPath,
  sortLayersByCartography,
} from "../utils/layerOrder";
import { normalizeVectorBreaks, resolveVectorStyleMode, vectorColors } from "../utils/vectorSymbology";
import { isDiscreteColormap, supportsRasterCenter } from "../utils/rasterPalettes";
import {
  formatCrsShortLabel,
  resolveSheetCrs,
  loadCustomCrsPresets,
  saveCustomCrsPresets,
  type CrsPreset,
} from "../utils/crsPresets";
import type {
  BasemapKind,
  BasemapConfig,
  CheckpointRequest,
  EnvInfo,
  ExecutionPolicy,
  ExecutionRow,
  FigureAnnotation,
  FigureItem,
  HighlightedFeature,
  IdentifyResult,
  LayerColormapPreference,
  LayerItem,
  LayerRole,
  LayerStylePreference,
  MapToolMode,
  PendingContainer,
  PlanSnapshot,
  RasterClassifyMethod,
  RightPaneTab,
  SessionLayerRecord,
  SessionSummary,
  ToolActivity,
  UsageStats,
  VectorClassifyMethod,
  VectorStyleMode,
  WorkspaceFileItem,
  WorkspaceTab,
} from "../types/studio";

const LAYER_COLORS = ["#0f766e", "#1d4ed8", "#b45309", "#dc2626", "#7c3aed", "#0369a1"];

const layerLoadSeq = new Map<string, number>();
const pathLoadSeq = new Map<string, number>();
const vectorRequests = new Map<string, AbortController>();
const viewportRequests = new Map<string, symbol>();

export type SettingsStep = 0 | 1 | 2;
type ComposerPalette = "auto" | "follow_layers";

interface StudioState {
  ready: boolean;
  initError: string | null;
  isTauri: boolean;
  env: EnvInfo | null;
  projectDir: string;
  files: WorkspaceFileItem[];
  attachedFiles: WorkspaceFileItem[];
  sessions: SessionSummary[];
  activeSessionId: string;
  busy: boolean;
  plan: PlanSnapshot;
  waiting: CheckpointRequest | null;
  messages: any[];
  toolFeed: ToolActivity[];
  executions: ExecutionRow[];
  figures: FigureItem[];
  layers: LayerItem[];
  activeLayerId: string | null;
  orderPinned: boolean;
  soloLayerId: string | null;
  soloBackupVisible: Record<string, boolean> | null;
  highlightedFeature: HighlightedFeature | null;
  pendingContainer: PendingContainer | null;
  activeTab: WorkspaceTab;
  rightPaneTab: RightPaneTab;
  rightPaneOpen: boolean;
  leftPaneOpen: boolean;
  pickerOpen: boolean;
  chatDraft: string;
  pendingChatMention: { text: string; path: string; nonce: number } | null;
  mapTool: MapToolMode;
  basemap: BasemapKind;
  basemapLabels: boolean;
  hillshadeOverlay: boolean;
  terrainEnabled: boolean;
  globeEnabled: boolean;
  activeCrs: string;
  activeCrsLabel: string;
  customCrsPresets: CrsPreset[];
  basemapConfig: BasemapConfig;
  fitBoundsSeq: number;
  fitBoundsTarget: [number, number, number, number] | null;
  identifyPopup: IdentifyResult | null;
  selectedLayerPaths: string[];
  selectedFids: number[];
  drawnBboxWgs84: [number, number, number, number] | null;
  drawnGeometryGeojson: Record<string, any> | null;
  clickedPointWgs84: [number, number] | null;
  figureAnnotations: FigureAnnotation[];
  inheritLayoutSpec: boolean;
  executionPolicy: ExecutionPolicy;
  usage: UsageStats;
  attrLayerPath: string | null;
  selectedExecId: string | null;
  settingsOpen: boolean;
  settingsInitialStep: SettingsStep;
  toast: string | null;

  bootstrap: () => Promise<void>;
  refreshWorkspace: () => Promise<void>;
  switchProject: (dir: string) => Promise<void>;
  selectSession: (sessionId: string) => Promise<void>;
  createNewSession: (name?: string) => Promise<void>;
  attachAndAddLayer: (filePath: string) => Promise<void>;
  addLayerByPath: (
    filePath: string,
    kindHint?: "vector" | "raster",
    opts?: {
      role?: LayerRole;
      sourceTool?: string;
      skipAutoFit?: boolean;
      silentTableSkip?: boolean;
      skipPersist?: boolean;
      initialStyle?: Partial<
        Pick<
          LayerItem,
          | "visible"
          | "opacity"
          | "color"
          | "band"
          | "colormap"
          | "classifyMethod"
          | "numClasses"
          | "styleField"
          | "vectorStyleMode"
          | "vectorClassifyMethod"
          | "vectorNumClasses"
          | "breaks"
          | "vcenter"
          | "pointShape"
          | "pointSize"
          | "pointStrokeColor"
          | "pointStrokeWidth"
          | "vectorCategories"
          | "vectorRange"
          | "vectorColormap"
          | "useStyleForExport"
          | "useColormapForExport"
        >
      >;
    }
  ) => Promise<void>;
  toggleLayerVisible: (id: string) => void;
  toggleLayerSolo: (id: string) => void;
  setLayerOpacity: (id: string, opacity: number) => void;
  moveLayer: (id: string, dir: -1 | 1) => void;
  reorderLayer: (id: string, targetId: string, position: "before" | "after") => void;
  resetLayerOrder: () => void;
  removeLayer: (id: string) => void;
  zoomToLayer: (bbox: [number, number, number, number] | null) => void;
  focusResultLayers: () => void;
  refreshLayerViewport: (
    id: string,
    bbox: [number, number, number, number],
    zoom: number,
    signal?: AbortSignal
  ) => Promise<boolean>;
  highlightAttributeRow: (
    path: string,
    fid: number,
    rowBbox?: [number, number, number, number] | null
  ) => Promise<void>;
  clearHighlight: () => void;
  setPendingContainer: (pending: PendingContainer | null) => void;
  styleVectorLayerByField: (id: string, field: string | null) => Promise<void>;
  updateVectorStyle: (
    id: string,
    patch: {
      mode?: VectorStyleMode;
      field?: string | null;
      classifyMethod?: VectorClassifyMethod;
      numClasses?: number;
      colormap?: string;
    }
  ) => Promise<void>;
  setVectorBreaks: (id: string, breaks: number[]) => void;
  setVectorColormap: (id: string, colormap: string) => void;
  setLayerUseStyleForExport: (id: string, enabled: boolean) => void;
  setLayerColor: (id: string, color: string) => void;
  setVectorPalette: (id: string, palette: string[]) => void;
  updateRasterStyle: (
    id: string,
    band: number,
    colormap: string,
    classifyMethod?: RasterClassifyMethod,
    numClasses?: number
  ) => void;
  setLayerUseColormapForExport: (id: string, enabled: boolean) => void;
  setLayerVcenter: (id: string, vcenter: number | null) => void;
  setLayerPointStyle: (
    id: string,
    patch: { pointShape?: LayerItem["pointShape"]; pointSize?: number; pointStrokeColor?: string; pointStrokeWidth?: number }
  ) => void;
  toggleLayerSelectedForContext: (path: string) => void;
  setActiveLayerId: (id: string | null) => void;
  setActiveTab: (tab: WorkspaceTab) => void;
  setRightPaneTab: (tab: RightPaneTab) => void;
  setRightPaneOpen: (open: boolean) => void;
  setLeftPaneOpen: (open: boolean) => void;
  setPickerOpen: (open: boolean) => void;
  setChatDraft: (text: string) => void;
  insertLayerMentionToChat: (path: string, name?: string) => void;
  clearPendingChatMention: () => void;
  setMapTool: (tool: MapToolMode) => void;
  setBasemap: (bm: BasemapKind) => void;
  setTerrainEnabled: (enabled: boolean) => void;
  setGlobeEnabled: (enabled: boolean) => void;
  setActiveCrs: (crs: string, label?: string) => void;
  addCustomCrsPreset: (item: { label: string; value: string }) => CrsPreset;
  removeCustomCrsPreset: (id: string) => void;
  reprojectLayerToFile: (path: string, targetCrs: string) => Promise<void>;
  setBasemapLabels: (visible: boolean) => Promise<void>;
  setHillshadeOverlay: (visible: boolean) => Promise<void>;
  setIdentifyPopup: (popup: IdentifyResult | null) => void;
  setSelectedFids: (fids: number[]) => void;
  setDrawnAoi: (bbox: [number, number, number, number] | null, geojson?: Record<string, any> | null) => void;
  setClickedPoint: (pt: [number, number] | null) => void;
  addFigureAnnotation: (ann: FigureAnnotation) => void;
  removeFigureAnnotation: (id: string) => void;
  setInheritLayoutSpec: (inherit: boolean) => void;
  setExecutionPolicy: (policy: ExecutionPolicy) => void;
  setAttrLayerPath: (path: string | null) => void;
  setSelectedExecId: (id: string | null) => void;
  setSettingsOpen: (open: boolean, initialStep?: SettingsStep) => void;
  setToast: (msg: string | null) => void;
  sendMessage: (text: string, palette?: ComposerPalette) => Promise<boolean>;
  replyCheckpoint: (text: string, optionId?: string) => Promise<boolean>;
  stopRun: () => Promise<void>;
  cancelCheckpoint: () => Promise<void>;
  buildWorkspaceContext: (palette?: ComposerPalette) => Record<string, any>;
}

let activeEventSource: EventSource | null = null;
let basemapLabelsSaveQueue: Promise<void> = Promise.resolve();
let pendingBasemapLabelsSaves = 0;
let basemapLabelsRevision = 0;
let savedBasemapLabels = true;
let pendingHillshadeSaves = 0;
let hillshadeRevision = 0;
let savedHillshadeOverlay = false;
let sessionLayersSaveTimer: ReturnType<typeof setTimeout> | null = null;
let sessionSaveQueue: Promise<void> = Promise.resolve();
let selectionRevision = 0;
let switchingSession = false;
let workspaceRevision = 0;
let loadRevision = 0;
const pendingRestores = new Map<string, SessionLayerRecord>();
const restoreRanks = new Map<string, number>();
const removedPaths = new Set<string>();

function clearLayerRequests() {
  pathLoadSeq.clear();
  layerLoadSeq.clear();
  vectorRequests.forEach((controller) => controller.abort());
  vectorRequests.clear();
  viewportRequests.clear();
  pendingRestores.clear();
  restoreRanks.clear();
  removedPaths.clear();
}

function insertRestored<T extends { path: string }>(items: T[], item: T) {
  const rank = restoreRanks.get(normalizeLayerPath(item.path));
  const index = rank === undefined ? -1 : items.findIndex((other) =>
    (restoreRanks.get(normalizeLayerPath(other.path)) ?? -1) > rank);
  items.splice(index < 0 ? items.length : index, 0, item);
}

function normalVisibility(s: StudioState) {
  const backup = s.soloBackupVisible;
  if (!backup) return s.layers;
  return s.layers.map((l) => ({ ...l, visible: backup[l.id] ?? l.visible }));
}

function serializeSessionLayers(layers: LayerItem[]): SessionLayerRecord[] {
  return layers.map((l, idx) => ({
    path: l.path,
    kind: l.kind,
    role: l.role,
    visible: l.visible,
    opacity: l.opacity,
    color: l.color,
    band: l.band,
    colormap: l.colormap,
    classifyMethod: l.classifyMethod,
    numClasses: l.numClasses,
    styleField: l.styleField,
    vectorStyleMode: l.vectorStyleMode,
    vectorClassifyMethod: l.vectorClassifyMethod,
    vectorNumClasses: l.vectorNumClasses,
    breaks: l.breaks,
    vcenter: l.vcenter,
    pointShape: l.pointShape,
    pointSize: l.pointSize,
    pointStrokeColor: l.pointStrokeColor,
    pointStrokeWidth: l.pointStrokeWidth,
    vectorCategories: l.vectorCategories,
    vectorRange: l.vectorRange,
    vectorColormap: l.vectorColormap,
    useStyleForExport: Boolean(l.useStyleForExport),
    order: idx,
    useColormapForExport: Boolean(l.useColormapForExport),
  }));
}

function reorderLayersWithinRole(
  layers: LayerItem[],
  id: string,
  targetId: string,
  position: "before" | "after"
): LayerItem[] | null {
  const source = layers.find((layer) => layer.id === id);
  const target = layers.find((layer) => layer.id === targetId);
  if (!source || !target || source.role !== target.role || id === targetId) return null;

  const roleIndices = layers.flatMap((layer, index) => layer.role === source.role ? [index] : []);
  const orderedRole = roleIndices.map((index) => layers[index]);
  const sourceIndex = orderedRole.findIndex((layer) => layer.id === id);
  const [moving] = orderedRole.splice(sourceIndex, 1);
  const targetIndex = orderedRole.findIndex((layer) => layer.id === targetId);
  if (targetIndex < 0) return null;
  orderedRole.splice(targetIndex + (position === "after" ? 1 : 0), 0, moving);

  const next = [...layers];
  roleIndices.forEach((index, slot) => {
    next[index] = orderedRole[slot];
  });
  return next.some((layer, index) => layer !== layers[index]) ? next : null;
}

export function flushSessionLayersSave(): Promise<void> {
  if (sessionLayersSaveTimer === null) return sessionSaveQueue;
  clearTimeout(sessionLayersSaveTimer);
  sessionLayersSaveTimer = null;
  const s = useStudioStore.getState();
  const records = serializeSessionLayers(normalVisibility(s));
  // A slow metadata response must not remove a saved layer from the next snapshot.
  for (const pending of pendingRestores.values()) insertRestored(records, { ...pending });
  records.forEach((record, index) => { record.order = index; });
  sessionSaveQueue = sessionSaveQueue.then(async () => {
    await api.saveSessionLayers(s.activeSessionId, records, s.activeCrs);
  }).catch(() => useStudioStore.setState({ toast: "图层配置保存失败，请检查本地服务连接" }));
  return sessionSaveQueue;
}

function scheduleSessionLayersSave(): void {
  if (!useStudioStore.getState().activeSessionId) return;
  if (sessionLayersSaveTimer !== null) clearTimeout(sessionLayersSaveTimer);
  sessionLayersSaveTimer = setTimeout(flushSessionLayersSave, 300);
}

export function waitForBasemapLabelsSave(): Promise<void> {
  return basemapLabelsSaveQueue;
}

function getBasemapConfig(env: EnvInfo): BasemapConfig {
  return {
    carto_api_key: env.preferences?.carto_api_key ?? "",
    tianditu_token: env.preferences?.tianditu_token ?? "",
  };
}

function openEventStream(sessionId: string) {
  if (activeEventSource) {
    activeEventSource.close();
    activeEventSource = null;
  }
  if (!sessionId) return;
  const es = new EventSource(buildAuthedUrl(`/api/sessions/${encodeURIComponent(sessionId)}/events`));
  activeEventSource = es;

  const parseMsg = (ev: MessageEvent) => {
    if (activeEventSource !== es) return null;
    try {
      return JSON.parse(ev.data);
    } catch {
      return null;
    }
  };

  es.addEventListener("turn_started", () => {
    if (activeEventSource !== es) return;
    useStudioStore.setState({ busy: true, toolFeed: [] });
  });

  es.addEventListener("plan_updated", (ev) => {
    const parsed = parseMsg(ev);
    if (parsed?.payload) {
      useStudioStore.setState({ plan: parsed.payload });
    }
  });

  es.addEventListener("tool_started", (ev) => {
    const parsed = parseMsg(ev);
    if (!parsed?.payload) return;
    const { call_id, tool } = parsed.payload;
    useStudioStore.setState((s) => ({
      toolFeed: [...s.toolFeed, { id: String(call_id || Math.random()), tool: String(tool), status: "running" }],
    }));
  });

  es.addEventListener("tool_finished", (ev) => {
    const parsed = parseMsg(ev);
    if (!parsed?.payload) return;
    const { call_id, tool, ok, elapsed_ms, outputs } = parsed.payload;
    useStudioStore.setState((s) => ({
      toolFeed: s.toolFeed.map((item) =>
        item.id === String(call_id)
          ? { ...item, status: ok === false ? "error" : "ok", elapsedMs: elapsed_ms, outputs }
          : item
      ),
    }));
    const tName = String(tool || "");
    if (tName === "run_python_script" || tName === "write_file" || tName === "edit_file" || tName.startsWith("qgis_")) {
      void api
        .getExecutions(sessionId)
        .then((res) => {
          if (activeEventSource === es && res.items) useStudioStore.setState({ executions: res.items });
        })
        .catch(() => {});
    }
  });

  es.addEventListener("artifact_published", (ev) => {
    const parsed = parseMsg(ev);
    const p = parsed?.payload;
    if (!p?.path) return;
    const role: LayerRole =
      p.role === "result" || p.is_finish ? "result" : p.role === "input" ? "input" : "intermediate";
    const sourceTool = typeof p.source_tool === "string" ? p.source_tool : undefined;
    if (p.kind === "vector" || p.kind === "raster") {
      void useStudioStore.getState().addLayerByPath(p.path, p.kind, { role, sourceTool });
    } else if (p.kind === "table" && role === "input" && String(p.path).toLowerCase().endsWith(".csv")) {
      void useStudioStore.getState().addLayerByPath(p.path, "vector", {
        role: "input",
        sourceTool,
        silentTableSkip: true,
      });
    } else if (p.kind === "figure") {
      void api.listFigures(sessionId).then((res) => {
        if (activeEventSource === es) useStudioStore.setState({ figures: res.figures });
      }).catch(() => {});
    }
  });

  es.addEventListener("interaction_required", (ev) => {
    const parsed = parseMsg(ev);
    if (parsed?.payload) {
      useStudioStore.setState({ waiting: parsed.payload });
    }
  });

  es.addEventListener("usage_updated", (ev) => {
    const parsed = parseMsg(ev);
    if (parsed?.payload) {
      useStudioStore.setState({ usage: parsed.payload });
    }
  });

  es.addEventListener("session_settled", () => {
    if (activeEventSource !== es || switchingSession) return;
    void useStudioStore.getState().selectSession(sessionId);
  });

  es.addEventListener("error", (ev) => {
    if (ev instanceof MessageEvent && ev.data) {
      const parsed = parseMsg(ev);
      if (parsed?.payload?.error) {
        useStudioStore.setState({ busy: false, toast: String(parsed.payload.error) });
      }
    }
  });
}

export const useStudioStore = create<StudioState>((set, get) => ({
  ready: false,
  initError: null,
  isTauri: isTauriRuntime(),
  env: null,
  projectDir: "",
  files: [],
  attachedFiles: [],
  sessions: [],
  activeSessionId: "",
  busy: false,
  plan: { goal: "", steps: [] },
  waiting: null,
  messages: [],
  toolFeed: [],
  executions: [],
  figures: [],
  layers: [],
  activeLayerId: null,
  orderPinned: false,
  soloLayerId: null,
  soloBackupVisible: null,
  highlightedFeature: null,
  pendingContainer: null,
  activeTab: "map",
  rightPaneTab: "chat",
  rightPaneOpen: true,
  leftPaneOpen: true,
  pickerOpen: false,
  chatDraft: "",
  pendingChatMention: null,
  mapTool: "pan",
  basemap: "offline",
  basemapLabels: true,
  hillshadeOverlay: false,
  terrainEnabled: false,
  globeEnabled: false,
  activeCrs: "EPSG:4326",
  activeCrsLabel: "EPSG:4326",
  customCrsPresets: loadCustomCrsPresets(),
  basemapConfig: { carto_api_key: "", tianditu_token: "" },
  fitBoundsSeq: 0,
  fitBoundsTarget: null,
  identifyPopup: null,
  selectedLayerPaths: [],
  selectedFids: [],
  drawnBboxWgs84: null,
  drawnGeometryGeojson: null,
  clickedPointWgs84: null,
  figureAnnotations: [],
  inheritLayoutSpec: false,
  executionPolicy: "auto",
  usage: { calls: 0, prompt_tokens: 0, cached_tokens: 0, completion_tokens: 0, cache_hit_ratio: 0, estimated_cny: 0 },
  attrLayerPath: null,
  selectedExecId: null,
  settingsOpen: false,
  settingsInitialStep: 0,
  toast: null,

  bootstrap: async () => {
    try {
      await initBackendConnection();
      const [env, sessRes] = await Promise.all([api.getEnv(), api.listSessions()]);
      let sid = sessRes.sessions[0]?.session_id || "";
      if (!sid) {
        const created = await api.createSession();
        sid = created.session_id;
      }
      savedBasemapLabels = env.preferences?.basemap_labels ?? true;
      savedHillshadeOverlay = env.preferences?.hillshade_overlay ?? false;
      set({
        ready: true,
        initError: null,
        isTauri: isTauriRuntime(),
        env,
        projectDir: env.project_dir,
        sessions: sessRes.sessions,
        settingsOpen: !env.preferences,
        settingsInitialStep: 0,
        basemap: env.preferences?.basemap ?? "offline",
        basemapLabels: savedBasemapLabels,
        hillshadeOverlay: savedHillshadeOverlay,
        basemapConfig: getBasemapConfig(env),
        executionPolicy: env.preferences?.execution_policy ?? "auto",
      });
      await get().selectSession(sid);
    } catch (err: any) {
      set({ ready: false, initError: err?.message || "连接后端服务失败" });
    }
  },

  refreshWorkspace: async () => {
    const revision = ++workspaceRevision;
    const sid = get().activeSessionId;
    const [filesRes, sessRes, env] = await Promise.all([
      api.listFiles(sid || undefined),
      api.listSessions(),
      api.getEnv(),
    ]);
    if (revision !== workspaceRevision || sid !== get().activeSessionId) return;
    if (!pendingBasemapLabelsSaves) savedBasemapLabels = env.preferences?.basemap_labels ?? true;
    if (!pendingHillshadeSaves) savedHillshadeOverlay = env.preferences?.hillshade_overlay ?? false;
    set({
      projectDir: filesRes.project_dir,
      files: filesRes.items,
      attachedFiles: filesRes.attached || [],
      sessions: sessRes.sessions,
      env,
      basemapConfig: getBasemapConfig(env),
      ...(!pendingBasemapLabelsSaves ? { basemapLabels: savedBasemapLabels } : {}),
      ...(!pendingHillshadeSaves ? { hillshadeOverlay: savedHillshadeOverlay } : {}),
    });
  },

  switchProject: async (dir: string) => {
    await flushSessionLayersSave();
    await api.selectWorkspace(dir);
    ++selectionRevision;
    openEventStream("");
    clearLayerRequests();
    set({ activeSessionId: "", layers: [], figures: [], files: [], attachedFiles: [] });
    const sessRes = await api.listSessions();
    let sid = sessRes.sessions[0]?.session_id || "";
    if (!sid) {
      sid = (await api.createSession()).session_id;
    }
    await get().selectSession(sid);
  },

  selectSession: async (sessionId: string) => {
    const revision = ++selectionRevision;
    const prevSessionId = get().activeSessionId;
    const isSwitching = prevSessionId !== sessionId;
    switchingSession = isSwitching;
    let det;
    try {
      if (isSwitching) await flushSessionLayersSave();
      if (revision !== selectionRevision) return;
      det = await api.getSessionDetail(sessionId);
    } catch (err: any) {
      if (revision !== selectionRevision) return;
      if (!prevSessionId) throw err;
      set({ toast: err?.message || "读取会话失败" });
      return;
    } finally {
      if (revision === selectionRevision) switchingSession = false;
    }
    if (revision !== selectionRevision) return;
    if (isSwitching) {
      // Capture edits made while loading the new session, before resetting the store.
      void flushSessionLayersSave();
      clearLayerRequests();
    }
    const crs = typeof det.active_crs === "string" && det.active_crs.trim() ? det.active_crs.trim() : "EPSG:4326";
    const hasExplicitOrder = Array.isArray(det.layers) && det.layers.some((l: any) => typeof l.order === "number");
    set({
      selectedExecId: sessionId === prevSessionId ? get().selectedExecId : null,
      activeSessionId: sessionId,
      busy: Boolean(det.busy),
      plan: det.plan || { goal: "", steps: [] },
      waiting: det.waiting || null,
      messages: det.messages || [],
      executions: det.executions || [],
      figures: det.figures || [],
      usage: det.usage || { calls: 0, prompt_tokens: 0, cached_tokens: 0, completion_tokens: 0, cache_hit_ratio: 0, estimated_cny: 0 },
      ...(isSwitching
        ? {
            activeCrs: crs,
            activeCrsLabel: formatCrsShortLabel(crs, get().customCrsPresets),
            layers: [],
            activeLayerId: null,
            attrLayerPath: null,
            identifyPopup: null,
            fitBoundsTarget: null,
            drawnBboxWgs84: null,
            drawnGeometryGeojson: null,
            clickedPointWgs84: null,
            figureAnnotations: [],
            inheritLayoutSpec: false,
            pickerOpen: false,
            mapTool: "pan" as const,
            chatDraft: "",
            pendingChatMention: null,
            files: [],
            attachedFiles: [],
            toolFeed: [],
            selectedLayerPaths: [],
            selectedFids: [],
            orderPinned: hasExplicitOrder,
            soloLayerId: null,
            soloBackupVisible: null,
            highlightedFeature: null,
            pendingContainer: null,
          }
        : {}),
    });
    if (isSwitching || !activeEventSource) openEventStream(sessionId);
    const rawLayers: SessionLayerRecord[] = Array.isArray(det.layers) ? det.layers : [];
    const sessionLayers = hasExplicitOrder
      ? [...rawLayers].sort((a, b) => (a.order ?? rawLayers.length) - (b.order ?? rawLayers.length))
      : [...rawLayers].sort((a, b) =>
          a.role === "result" && b.role !== "result" ? -1 : a.role !== "result" && b.role === "result" ? 1 : 0
        );
    const restoring: Promise<void>[] = [];
    const fitAtStart = get().fitBoundsSeq;
    for (const [index, lyr] of sessionLayers.entries()) {
      const key = normalizeLayerPath(lyr.path);
      if (removedPaths.has(key) || pendingRestores.has(key)) continue;
      if (isSwitching) restoreRanks.set(key, index);
      const exists = get().layers.some((x) => normalizeLayerPath(x.path) === normalizeLayerPath(lyr.path));
      if (!exists) {
        pendingRestores.set(key, lyr);
        const preservedRole: LayerRole =
          lyr.role === "result" || lyr.role === "input" || lyr.role === "intermediate" ? lyr.role : "input";
        restoring.push(get().addLayerByPath(lyr.path, lyr.kind, {
          role: preservedRole,
          skipPersist: true,
          skipAutoFit: isSwitching,
          initialStyle: {
            ...(typeof lyr.visible === "boolean" ? { visible: lyr.visible } : {}),
            ...(typeof lyr.opacity === "number" ? { opacity: lyr.opacity } : {}),
            ...(typeof lyr.color === "string" && lyr.color ? { color: lyr.color } : {}),
            ...(typeof lyr.band === "number" ? { band: lyr.band } : {}),
            ...(typeof lyr.colormap === "string" && lyr.colormap ? { colormap: lyr.colormap } : {}),
            ...(typeof lyr.classifyMethod === "string" && lyr.classifyMethod
              ? { classifyMethod: lyr.classifyMethod }
              : {}),
            ...(typeof lyr.numClasses === "number" ? { numClasses: lyr.numClasses } : {}),
            ...(lyr.styleField !== undefined ? { styleField: lyr.styleField } : {}),
            ...(lyr.vectorStyleMode ? { vectorStyleMode: lyr.vectorStyleMode } : {}),
            ...(lyr.vectorClassifyMethod ? { vectorClassifyMethod: lyr.vectorClassifyMethod } : {}),
            ...(typeof lyr.vectorNumClasses === "number" ? { vectorNumClasses: lyr.vectorNumClasses } : {}),
            ...(typeof lyr.vcenter === "number" ? { vcenter: lyr.vcenter } : {}),
            ...(lyr.pointShape ? { pointShape: lyr.pointShape } : {}),
            ...(typeof lyr.pointSize === "number" ? { pointSize: lyr.pointSize } : {}),
            ...(lyr.pointStrokeColor ? { pointStrokeColor: lyr.pointStrokeColor } : {}),
            ...(typeof lyr.pointStrokeWidth === "number" ? { pointStrokeWidth: lyr.pointStrokeWidth } : {}),
            ...(Array.isArray(lyr.breaks) ? { breaks: lyr.breaks } : {}),
            ...(Array.isArray(lyr.vectorCategories) ? { vectorCategories: lyr.vectorCategories } : {}),
            ...(Array.isArray(lyr.vectorRange) && lyr.vectorRange.length === 2 && lyr.vectorRange.every(Number.isFinite)
              && lyr.vectorRange[0] <= lyr.vectorRange[1] ? { vectorRange: lyr.vectorRange } : {}),
            ...(typeof lyr.vectorColormap === "string" && lyr.vectorColormap ? { vectorColormap: lyr.vectorColormap } : {}),
            ...(typeof lyr.useStyleForExport === "boolean" ? { useStyleForExport: lyr.useStyleForExport } : {}),
            ...(typeof lyr.useColormapForExport === "boolean"
              ? { useColormapForExport: lyr.useColormapForExport }
              : {}),
          },
        }));
      }
    }
    if (isSwitching && restoring.length) {
      // Fit restored layers as a group, independently of metadata response order.
      void Promise.all(restoring).then(() => {
        const s = get();
        if (revision !== selectionRevision || s.fitBoundsSeq !== fitAtStart) return;
        const bounds = computeLayersUnionBbox(s.layers.filter((layer) => layer.visible));
        if (bounds) set({ fitBoundsTarget: bounds, fitBoundsSeq: fitAtStart + 1 });
      });
    }
    await get().refreshWorkspace().catch(() => {
      if (revision === selectionRevision) set({ toast: "工作区文件列表刷新失败" });
    });
  },

  createNewSession: async (name?: string) => {
    const revision = selectionRevision;
    const res = await api.createSession(name);
    if (revision === selectionRevision) await get().selectSession(res.session_id);
  },

  attachAndAddLayer: async (filePath: string) => {
    const sid = get().activeSessionId;
    const att = await api.attachFile(filePath);
    if (get().activeSessionId !== sid) return;
    await get().refreshWorkspace();
    if (get().activeSessionId !== sid) return;
    if (att.kind === "vector" || att.kind === "raster" || filePath.toLowerCase().endsWith(".csv")) {
      await get().addLayerByPath(att.path, att.kind === "raster" ? "raster" : "vector", { role: "input" });
    } else {
      set({ toast: `已附加文件：${att.name}` });
    }
  },

  addLayerByPath: async (filePath: string, kindHint?: "vector" | "raster", opts = {}) => {
    const targetSessionId = get().activeSessionId;
    const normKey = normalizeLayerPath(filePath);
    const pSeq = ++loadRevision;
    removedPaths.delete(normKey);
    pathLoadSeq.set(normKey, pSeq);

    try {
      const meta = await api.getLayerMeta(filePath);
      if (get().activeSessionId !== targetSessionId || pathLoadSeq.get(normKey) !== pSeq) {
        return;
      }
      if (meta.kind === "table") {
        if (!opts.silentTableSkip) {
          set({ toast: "该表格文件未检测到可用经纬度列，为纯属性表" });
        }
        return;
      }
      if (meta.kind === "container" && meta.layers?.length) {
        const containerRole: LayerRole = opts.role ?? "input";
        if (meta.layers.length <= 4) {
          for (const sub of meta.layers) {
            await get().addLayerByPath(sub.source, "vector", { ...opts, role: containerRole });
            if (pathLoadSeq.get(normKey) !== pSeq) return;
          }
        } else {
          for (const sub of meta.layers.slice(0, 2)) {
            await get().addLayerByPath(sub.source, "vector", { ...opts, role: containerRole });
            if (pathLoadSeq.get(normKey) !== pSeq) return;
          }
          set({
            pendingContainer: {
              path: filePath,
              name: formatLayerDisplayName(filePath),
              role: containerRole,
              layers: meta.layers,
            },
          });
        }
        return;
      }

      pendingRestores.delete(normKey);
      const preExisting = get().layers.find((l) => normalizeLayerPath(l.path) === normKey);
      const id = preExisting?.id || `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const lSeq = (layerLoadSeq.get(id) || 0) + 1;
      layerLoadSeq.set(id, lSeq);
      viewportRequests.delete(id);

      const hadAnyBoundsBefore = get().layers.some((l) => isValidWgs84Bbox(l.fullBboxWgs84 || l.bboxWgs84));
      const hadResultBefore = get().layers.some((l) => l.role === "result" && l.id !== id);
      const role: LayerRole =
        preExisting?.role === "result" || opts.role === "result"
          ? "result"
          : opts.role ?? preExisting?.role ?? "input";
      const promotedToResult = Boolean(preExisting && preExisting.role !== "result" && role === "result");
      const kind: "vector" | "raster" = kindHint || (meta.kind === "raster" ? "raster" : "vector");
      const name = formatLayerDisplayName(filePath);
      const newFields: string[] = (meta.fields || []).map((f: any) => f.name || String(f));
      const initStyle = opts.initialStyle;
      const desiredStyleField = preExisting?.styleField ?? initStyle?.styleField ?? null;
      const preservedStyleField =
        desiredStyleField && (newFields.length === 0 || newFields.includes(desiredStyleField))
          ? desiredStyleField
          : null;
      const initialFullBbox = isValidWgs84Bbox(meta.bbox_wgs84) ? meta.bbox_wgs84 : null;

      let nextVisible = (preExisting && get().soloBackupVisible?.[preExisting.id]) ?? preExisting?.visible ?? initStyle?.visible ?? true;
      if (!preExisting && initStyle?.visible === undefined) {
        if (role === "intermediate") {
          nextVisible = !hadResultBefore;
        } else {
          nextVisible = true;
        }
      } else if (promotedToResult) {
        nextVisible = true;
      }

      const style = preExisting ?? initStyle;
      const vectorStyleMode = style?.vectorStyleMode ?? (preservedStyleField ? "graduated" : "single");
      const vectorColormap = style?.vectorColormap ?? (vectorStyleMode === "unique" ? "pub_lulc" : "nordic_snow");
      const vectorNumClasses = style?.vectorNumClasses ?? 5;
      const breaks = preservedStyleField ? normalizeVectorBreaks(style?.breaks, style?.vectorRange) : [];
      const paletteSize = vectorStyleMode === "graduated" && breaks.length ? breaks.length - 1 : vectorNumClasses;
      const baseLayer: LayerItem = {
        id,
        path: filePath,
        name,
        kind,
        role,
        sourceTool: opts.sourceTool ?? preExisting?.sourceTool,
        userTouchedVisible:
          promotedToResult
            ? false
            : preExisting?.userTouchedVisible ?? (initStyle?.visible !== undefined ? true : undefined),
        visible: nextVisible,
        opacity:
          preExisting?.opacity ??
          initStyle?.opacity ??
          (role === "input" ? (kind === "raster" ? 0.72 : 0.48) : kind === "raster" ? 0.85 : 0.78),
        color: preExisting?.color || initStyle?.color || LAYER_COLORS[get().layers.length % LAYER_COLORS.length],
        styleField: preservedStyleField,
        breaks,
        palette: preExisting?.palette?.length ? preExisting.palette : vectorColors(vectorStyleMode, vectorColormap, paletteSize),
        vectorStyleMode,
        vectorClassifyMethod: style?.vectorClassifyMethod ?? "jenks",
        vectorNumClasses,
        vectorCategories: preservedStyleField ? style?.vectorCategories ?? [] : [],
        vectorRange: preservedStyleField ? style?.vectorRange ?? null : null,
        vectorColormap,
        pointShape: style?.pointShape,
        pointSize: style?.pointSize,
        pointStrokeColor: style?.pointStrokeColor,
        pointStrokeWidth: style?.pointStrokeWidth,
        vcenter: style?.vcenter,
        useStyleForExport: preExisting?.useStyleForExport ?? initStyle?.useStyleForExport ?? false,
        band: preExisting?.band ?? initStyle?.band ?? 1,
        bandCount: meta.bands?.length || 1,
        colormap: preExisting?.colormap ?? initStyle?.colormap ?? "viridis",
        classifyMethod: preExisting?.classifyMethod ?? initStyle?.classifyMethod,
        numClasses: preExisting?.numClasses ?? initStyle?.numClasses ?? 5,
        useColormapForExport: preExisting?.useColormapForExport ?? initStyle?.useColormapForExport ?? false,
        bboxWgs84: initialFullBbox,
        fullBboxWgs84: initialFullBbox,
        fields: newFields,
        crs: typeof meta.crs === "string" ? meta.crs : preExisting?.crs ?? null,
        geometryType: meta.geometry_type,
        totalFeatures: meta.feature_count,
        warnings: Array.isArray(meta.warnings) ? meta.warnings : [],
        loading: true,
      };

      set((s) => {
        const autoCollapseOldIntermediate =
          !initStyle && (role === "result" || (!preExisting && role === "intermediate" && !hadResultBefore));
        const next = normalVisibility(s).slice();
        const existing = next.findIndex((l) => l.id === id);
        if (existing >= 0) next[existing] = baseLayer;
        else if (s.orderPinned && initStyle) insertRestored(next, baseLayer);
        else next.unshift(baseLayer);
        const mapped = next.map((l) =>
          autoCollapseOldIntermediate && l.id !== id && l.role === "intermediate" && !l.userTouchedVisible
            ? { ...l, visible: false }
            : l
        );
        return {
          layers: s.orderPinned ? mapped : sortLayersByCartography(mapped),
          soloLayerId: null,
          soloBackupVisible: null,
          activeLayerId: s.activeLayerId ?? id,
        };
      });
      if (!opts.skipPersist) {
        scheduleSessionLayersSave();
      }

      const isStale = () =>
        get().activeSessionId !== targetSessionId ||
        layerLoadSeq.get(id) !== lSeq ||
        !get().layers.some((x) => x.id === id);

      if (kind === "vector") {
        const gj = await api.getVectorGeojson(filePath, { zoom: 9, max_features: 5000 });
        if (isStale()) return;

        const gjBbox = isValidWgs84Bbox(gj.meta?.bbox_wgs84) ? gj.meta.bbox_wgs84 : null;
        const finalFullBbox = initialFullBbox || gjBbox;
        const resolvedFields: string[] = gj.meta?.fields || newFields;
        const mergedWarnings = Array.from(
          new Set<string>([
            ...(Array.isArray(meta.warnings) ? meta.warnings : []),
            ...(Array.isArray(gj.meta?.warnings) ? gj.meta.warnings : []),
          ])
        );
        const shouldAutoFit = Boolean(
          finalFullBbox &&
            !opts.skipAutoFit &&
            !preExisting &&
            (role === "input" || (role === "result" && !hadResultBefore) || !hadAnyBoundsBefore)
        );

        set((s) => {
          const updated = s.layers.map((l) =>
            l.id === id
              ? {
                  ...l,
                  geojson: gj,
                  truncated: Boolean(gj.meta?.truncated),
                  viewportReturned: Array.isArray(gj.features) ? gj.features.length : undefined,
                  viewportLoading: false,
                  bboxWgs84: finalFullBbox,
                  fullBboxWgs84: finalFullBbox,
                  geometryType: gj.meta?.geometry_type || l.geometryType,
                  totalFeatures: gj.meta?.total_features ?? l.totalFeatures,
                  fields: resolvedFields,
                  ...(l.styleField && resolvedFields.length && !resolvedFields.includes(l.styleField)
                    ? { styleField: null, breaks: [], vectorRange: null, vectorCategories: [], vectorStatsState: undefined }
                    : {}),
                  warnings: mergedWarnings,
                  loading: false,
                }
              : l
          );
          return {
            layers: s.orderPinned ? updated : sortLayersByCartography(updated),
            ...(shouldAutoFit && finalFullBbox ? { fitBoundsTarget: finalFullBbox, fitBoundsSeq: s.fitBoundsSeq + 1 } : {}),
          };
        });
        const loaded = get().layers.find((item) => item.id === id);
        if (loaded?.styleField && !loaded.vectorStatsState && (
          (loaded.vectorStyleMode === "graduated" && !loaded.breaks.length) ||
          (loaded.vectorStyleMode === "unique" && !loaded.vectorCategories?.length) ||
          ((loaded.vectorStyleMode === "continuous" || loaded.vectorStyleMode === "proportional") && !loaded.vectorRange)
        )) {
          void get().updateVectorStyle(id, {});
        }
      } else {
        const url = buildAuthedUrl("/api/spatial/raster/preview", {
          path: filePath,
          band: baseLayer.band,
          vcenter: supportsRasterCenter(baseLayer.band, baseLayer.colormap, baseLayer.classifyMethod)
            ? baseLayer.vcenter ?? undefined : undefined,
          colormap: baseLayer.colormap,
          classify_method: baseLayer.classifyMethod,
          num_classes:
            baseLayer.classifyMethod && !["continuous", "unique"].includes(baseLayer.classifyMethod)
              ? baseLayer.numClasses ?? 5
              : undefined,
          width: 1024,
          height: 1024,
          _ts: Date.now(),
        });
        if (isStale()) return;
        const shouldAutoFit = Boolean(
          initialFullBbox &&
            !opts.skipAutoFit &&
            !preExisting &&
            (role === "input" || (role === "result" && !hadResultBefore) || !hadAnyBoundsBefore)
        );
        set((s) => {
          const updated = s.layers.map((l) =>
            l.id === id
              ? {
                  ...l,
                  rasterUrl: url,
                  rasterBounds: initialFullBbox || undefined,
                  loading: false,
                }
              : l
          );
          return {
            layers: s.orderPinned ? updated : sortLayersByCartography(updated),
            ...(shouldAutoFit && initialFullBbox
              ? { fitBoundsTarget: initialFullBbox, fitBoundsSeq: s.fitBoundsSeq + 1 }
              : {}),
            ...(!initialFullBbox
              ? { toast: `栅格图层「${name}」缺少有效的 WGS84 坐标范围，无法在地图上定位显示` }
              : {}),
          };
        });
      }
    } catch (err: any) {
      if (pathLoadSeq.get(normKey) !== pSeq || get().activeSessionId !== targetSessionId) return;
      set((s) => ({ layers: s.layers.map((l) => normalizeLayerPath(l.path) === normKey
        ? { ...l, loading: false, error: String(err?.message || err) } : l) }));
      set({ toast: `加载图层失败 (${formatLayerDisplayName(filePath)}): ${err?.message || err}` });
    }
  },

  toggleLayerVisible: (id) => {
    const current = get().layers.find((l) => l.id === id);
    if (!current) return;
    set((s) => ({
      soloLayerId: null,
      soloBackupVisible: null,
      layers: normalVisibility(s).map((l) => l.id === id ? { ...l, visible: !current.visible, userTouchedVisible: true } : l),
    }));
    scheduleSessionLayersSave();
  },

  toggleLayerSolo: (id) => {
    if (!get().layers.some((l) => l.id === id)) return;
    set((s) => {
      if (s.soloLayerId === id) {
        return { soloLayerId: null, soloBackupVisible: null, layers: normalVisibility(s) };
      }
      const backup = s.soloBackupVisible ?? Object.fromEntries(s.layers.map((l) => [l.id, l.visible]));
      return {
        soloLayerId: id,
        soloBackupVisible: backup,
        layers: s.layers.map((l) => ({ ...l, visible: l.id === id })),
      };
    });
  },

  setLayerOpacity: (id, opacity) => {
    set((s) => ({ layers: s.layers.map((l) => (l.id === id ? { ...l, opacity } : l)) }));
    scheduleSessionLayersSave();
  },

  moveLayer: (id, dir) => {
    set((s) => {
      const moving = s.layers.find((layer) => layer.id === id);
      if (!moving) return {};
      const roleLayers = s.layers.filter((layer) => layer.role === moving.role);
      const idx = roleLayers.findIndex((layer) => layer.id === id);
      const target = roleLayers[idx + dir];
      if (!target) return {};
      const next = reorderLayersWithinRole(s.layers, id, target.id, dir < 0 ? "before" : "after");
      return next ? { layers: next, orderPinned: true } : {};
    });
    scheduleSessionLayersSave();
  },

  reorderLayer: (id, targetId, position) => {
    set((s) => {
      const next = reorderLayersWithinRole(s.layers, id, targetId, position);
      return next ? { layers: next, orderPinned: true } : {};
    });
    scheduleSessionLayersSave();
  },

  resetLayerOrder: () => {
    set((s) => ({
      orderPinned: false,
      layers: sortLayersByCartography(s.layers),
    }));
    scheduleSessionLayersSave();
  },

  removeLayer: (id) => {
    const removed = get().layers.find((l) => l.id === id);
    if (!removed) return;
    const key = normalizeLayerPath(removed.path);
    pathLoadSeq.delete(key);
    layerLoadSeq.delete(id);
    viewportRequests.delete(id);
    vectorRequests.get(id)?.abort();
    vectorRequests.delete(id);
    pendingRestores.delete(key);
    removedPaths.add(key);
    set((s) => {
      const exitSolo = s.soloLayerId === id;
      const layers = (exitSolo ? normalVisibility(s) : s.layers).filter((l) => l.id !== id);
      return {
        layers,
        selectedLayerPaths: s.selectedLayerPaths.filter((path) => normalizeLayerPath(path) !== key),
        identifyPopup: null,
        ...(s.activeLayerId === id ? { activeLayerId: layers[0]?.id ?? null, selectedFids: [] } : {}),
        ...(s.pendingChatMention && normalizeLayerPath(s.pendingChatMention.path) === key ? { pendingChatMention: null } : {}),
        ...(s.attrLayerPath && normalizeLayerPath(s.attrLayerPath) === key ? { attrLayerPath: null } : {}),
        ...(exitSolo ? { soloLayerId: null, soloBackupVisible: null } : {}),
        ...(s.highlightedFeature && normalizeLayerPath(s.highlightedFeature.path) === key ? { highlightedFeature: null } : {}),
      };
    });
    scheduleSessionLayersSave();
  },

  zoomToLayer: (bbox) => {
    if (!isValidWgs84Bbox(bbox)) {
      set({ toast: "该图层缺少有效的 WGS84 坐标范围，无法缩放定位" });
      return;
    }
    set((s) => ({ fitBoundsTarget: bbox, fitBoundsSeq: s.fitBoundsSeq + 1, activeTab: "map" }));
  },

  focusResultLayers: () => {
    const s = get();
    const visibleResults = s.layers.filter((l) => l.visible && l.role === "result");
    const targetLayers = visibleResults.length ? visibleResults : s.layers.filter((l) => l.visible);
    const union = computeLayersUnionBbox(targetLayers.length ? targetLayers : s.layers);
    if (!union) {
      set({ toast: "当前没有具备有效地理范围的可视图层" });
      return;
    }
    set({ fitBoundsTarget: union, fitBoundsSeq: s.fitBoundsSeq + 1, activeTab: "map" });
  },

  refreshLayerViewport: async (id, bbox, zoom, signal) => {
    const lyr = get().layers.find((l) => l.id === id);
    if (!lyr || lyr.kind !== "vector" || !lyr.visible || lyr.loading || signal?.aborted) return false;
    const request = Symbol();
    viewportRequests.set(id, request);
    set((s) => ({ layers: s.layers.map((l) => l.id === id ? { ...l, viewportLoading: true } : l) }));
    try {
      const gj = await api.getVectorGeojson(lyr.path, { bbox, zoom, max_features: 5000, signal });
      if (signal?.aborted || viewportRequests.get(id) !== request || !get().layers.some((l) => l.id === id && l.visible)) return false;
      viewportRequests.delete(id);
      set((s) => ({ layers: s.layers.map((l) => l.id === id ? {
        ...l, geojson: gj, viewportLoading: false, viewportReturned: gj.features?.length ?? 0,
      } : l) }));
      return true;
    } catch {
      return false;
    } finally {
      if (viewportRequests.get(id) === request) {
        viewportRequests.delete(id);
        set((s) => ({ layers: s.layers.map((l) => l.id === id ? { ...l, viewportLoading: false } : l) }));
      }
    }
  },

  highlightAttributeRow: async (path, fid, rowBbox = null) => {
    const norm = normalizeLayerPath(path);
    const lyr = get().layers.find((l) => normalizeLayerPath(l.path) === norm);
    const cached = lyr?.geojson?.features?.find((f) => Number(f.properties?._fid) === fid) || null;
    if (isValidWgs84Bbox(rowBbox)) {
      get().zoomToLayer(rowBbox);
    }
    if (cached) {
      set({ highlightedFeature: { path, fid, feature: cached } });
      return;
    }
    const selection = { path, fid, feature: null };
    set({ highlightedFeature: selection });
    try {
      const gj = await api.getVectorGeojson(path, { fids: [fid] });
      const current = get().highlightedFeature;
      if (current !== selection) return;
      const feat = gj.features?.[0] || null;
      set({ highlightedFeature: { path, fid, feature: feat } });
      if (!isValidWgs84Bbox(rowBbox) && isValidWgs84Bbox(gj.meta?.bbox_wgs84)) {
        get().zoomToLayer(gj.meta.bbox_wgs84);
      }
    } catch {
      // Ignore transient highlight fetch failure; keep selection state without crash.
    }
  },

  clearHighlight: () => set({ highlightedFeature: null }),

  setPendingContainer: (pendingContainer) => set({ pendingContainer }),

  styleVectorLayerByField: async (id, field) => {
    const lyr = get().layers.find((l) => l.id === id);
    if (!lyr) return;
    if (!field) {
      await get().updateVectorStyle(id, { mode: "single", field: null });
      return;
    }
    const mode: VectorStyleMode =
      lyr.vectorStyleMode && lyr.vectorStyleMode !== "single" ? lyr.vectorStyleMode : "graduated";
    await get().updateVectorStyle(id, { mode, field });
  },

  updateVectorStyle: async (id, patch) => {
    const lyr = get().layers.find((l) => l.id === id);
    if (!lyr || lyr.kind !== "vector") return;
    vectorRequests.get(id)?.abort();
    vectorRequests.delete(id);
    const mode = patch.mode ?? resolveVectorStyleMode(lyr);
    const field = mode === "single" ? null : patch.field === undefined ? lyr.styleField : patch.field;
    const method = patch.classifyMethod ?? lyr.vectorClassifyMethod ?? "jenks";
    const classes = Math.max(3, Math.min(10, patch.numClasses ?? lyr.vectorNumClasses ?? 5));
    const colormap = patch.colormap ?? (
      mode === "unique" && patch.mode && lyr.vectorStyleMode !== "unique" && !isDiscreteColormap(lyr.vectorColormap ?? "")
        ? "pub_lulc"
        : mode === "continuous" && isDiscreteColormap(lyr.vectorColormap ?? "")
          ? "nordic_snow" : lyr.vectorColormap || "nordic_snow"
    );
    set((s) => ({
      layers: s.layers.map((l) => l.id === id ? {
        ...l,
        vectorStyleMode: mode,
        styleField: field,
        vectorClassifyMethod: method,
        vectorNumClasses: classes,
        vectorColormap: colormap,
        palette: vectorColors(mode, colormap, classes),
        breaks: [],
        vectorCategories: [],
        vectorRange: null,
        vectorStatsState: field ? "loading" : undefined,
      } : l),
    }));
    scheduleSessionLayersSave();
    if (!field) {
      return;
    }

    const controller = new AbortController();
    vectorRequests.set(id, controller);
    const isCurrent = () => vectorRequests.get(id) === controller && get().layers.some((l) =>
      l.id === id && l.styleField === field && l.vectorStyleMode === mode);
    try {
      const res = await api.getAttributes(lyr.path, {
        stats_only: true, stats_field: field, signal: controller.signal,
        classify_method: mode === "unique" ? "unique" : method, num_classes: classes,
      });
      if (!isCurrent()) return;
      const st = res?.stats ?? {};
      const range: [number, number] | null = Number.isFinite(st.min) && Number.isFinite(st.max) && st.min <= st.max
        ? [st.min, st.max] : null;
      const breaks = mode === "graduated" ? normalizeVectorBreaks(st.breaks ?? st.quantile_breaks, range) : [];
      const categories = mode === "unique" && Array.isArray(st.categories)
        ? [...new Set<string>(st.categories.map(String))].slice(0, 32) : [];
      const usable = mode === "unique" ? categories.length : mode === "graduated" ? breaks.length : range;
      set((s) => ({
        layers: s.layers.map((l) => l.id !== id ? l : {
          ...l,
          breaks,
          vectorCategories: categories,
          vectorRange: range,
          vectorStatsState: usable ? undefined : "empty",
          // The user can change the ramp while statistics are loading.
          palette: breaks.length && breaks.length - 1 !== classes
            ? vectorColors(mode, l.vectorColormap ?? colormap, breaks.length - 1) : l.palette,
        }),
      }));
    } catch {
      if (!isCurrent()) return;
      set((s) => ({ layers: s.layers.map((l) => l.id === id ? { ...l, vectorStatsState: "error" } : l) }));
    } finally {
      if (vectorRequests.get(id) === controller) vectorRequests.delete(id);
    }
    scheduleSessionLayersSave();
  },

  setVectorBreaks: (id, breaks) => {
    const layer = get().layers.find((item) => item.id === id);
    if (!layer || layer.kind !== "vector" || resolveVectorStyleMode(layer) !== "graduated" ||
        breaks.length < 3 || breaks.length > 11 || breaks.length !== layer.breaks.length ||
        breaks[0] !== layer.breaks[0] || breaks.at(-1) !== layer.breaks.at(-1) ||
        !breaks.every(Number.isFinite) || breaks.some((value, i) => i > 0 && value <= breaks[i - 1] &&
          !(i === breaks.length - 1 && value === breaks[i - 1] && value === layer.breaks[i - 1]))) return;
    set((s) => ({ layers: s.layers.map((item) => item.id === id ? { ...item, breaks: [...breaks] } : item) }));
    scheduleSessionLayersSave();
  },

  setVectorColormap: (id, colormap) => {
    set((s) => ({
      layers: s.layers.map((l) => {
        if (l.id !== id) return l;
        const mode = resolveVectorStyleMode(l);
        const k = mode === "graduated" && l.breaks.length ? l.breaks.length - 1 : l.vectorNumClasses ?? 5;
        const nextPalette = vectorColors(mode, colormap, k);
        return { ...l, vectorColormap: colormap, palette: nextPalette };
      }),
    }));
    scheduleSessionLayersSave();
  },

  setLayerUseStyleForExport: (id, enabled) => {
    set((s) => ({
      layers: s.layers.map((l) => (l.id === id ? { ...l, useStyleForExport: enabled } : l)),
    }));
    scheduleSessionLayersSave();
  },

  setLayerColor: (id, color) => {
    set((s) => ({ layers: s.layers.map((l) => (l.id === id ? { ...l, color } : l)) }));
    scheduleSessionLayersSave();
  },

  setVectorPalette: (id, palette) => {
    set((s) => ({ layers: s.layers.map((l) => (l.id === id ? { ...l, palette } : l)) }));
    scheduleSessionLayersSave();
  },

  updateRasterStyle: (id, band, colormap, classifyMethod, numClasses) => {
    set((s) => ({
      layers: s.layers.map((l) => {
        if (l.id !== id) return l;
        const nextMethod = classifyMethod ?? l.classifyMethod;
        const nextClasses = numClasses ?? l.numClasses ?? 5;
        return {
          ...l,
          band,
          colormap,
          classifyMethod: nextMethod,
          numClasses: nextClasses,
          rasterUrl: buildAuthedUrl("/api/spatial/raster/preview", {
            path: l.path,
            band,
            colormap,
            classify_method: nextMethod,
            num_classes:
              nextMethod && !["continuous", "unique"].includes(nextMethod) ? nextClasses : undefined,
            vcenter:
              supportsRasterCenter(band, colormap, nextMethod) && typeof l.vcenter === "number" && Number.isFinite(l.vcenter)
                ? l.vcenter
                : undefined,
            width: 1024,
            height: 1024,
            _ts: Date.now(),
          }),
        };
      }),
    }));
    scheduleSessionLayersSave();
  },

  setLayerVcenter: (id, vcenter) => {
    set((s) => ({
      layers: s.layers.map((l) => {
        if (l.id !== id) return l;
        const validVc = vcenter !== null && vcenter !== undefined && Number.isFinite(vcenter) ? vcenter : null;
        return {
          ...l,
          vcenter: validVc,
          rasterUrl: buildAuthedUrl("/api/spatial/raster/preview", {
            path: l.path,
            band: l.band,
            colormap: l.colormap,
            classify_method: l.classifyMethod,
            num_classes:
              l.classifyMethod && !["continuous", "unique"].includes(l.classifyMethod) ? l.numClasses ?? 5 : undefined,
            vcenter: supportsRasterCenter(l.band, l.colormap, l.classifyMethod) ? validVc ?? undefined : undefined,
            width: 1024,
            height: 1024,
            _ts: Date.now(),
          }),
        };
      }),
    }));
    scheduleSessionLayersSave();
  },
  setLayerPointStyle: (id, patch) => {
    set((s) => ({
      layers: s.layers.map((l) => (l.id === id ? { ...l, ...patch } : l)),
    }));
    scheduleSessionLayersSave();
  },
  setLayerUseColormapForExport: (id, enabled) => {
    set((s) => ({
      layers: s.layers.map((l) => (l.id === id ? { ...l, useColormapForExport: enabled } : l)),
    }));
    scheduleSessionLayersSave();
  },

  toggleLayerSelectedForContext: (path) =>
    set((s) => ({
      selectedLayerPaths: s.selectedLayerPaths.includes(path)
        ? s.selectedLayerPaths.filter((x) => x !== path)
        : [...s.selectedLayerPaths, path],
    })),

  setActiveLayerId: (activeLayerId) => set((s) => activeLayerId === s.activeLayerId ? s : {
    activeLayerId, selectedFids: [], highlightedFeature: null,
  }),
  setActiveTab: (activeTab) => set({ activeTab }),
  setRightPaneTab: (rightPaneTab) => set({ rightPaneTab, rightPaneOpen: true }),
  setRightPaneOpen: (rightPaneOpen) => set({ rightPaneOpen }),
  setLeftPaneOpen: (leftPaneOpen) => set({ leftPaneOpen }),
  setPickerOpen: (pickerOpen) => set({ pickerOpen }),
  setChatDraft: (chatDraft) => set({ chatDraft }),
  insertLayerMentionToChat: (path, name) => {
    const label = (name || path.split(/[\\/]/).pop() || path).trim();
    const s = get();
    const nextSelected = s.selectedLayerPaths.includes(path)
      ? s.selectedLayerPaths
      : [...s.selectedLayerPaths, path];
    set({
      selectedLayerPaths: nextSelected,
      rightPaneOpen: true,
      rightPaneTab: "chat",
      pendingChatMention: { text: `@${label}`, path, nonce: Date.now() + Math.random() },
    });
  },
  clearPendingChatMention: () => set({ pendingChatMention: null }),
  setMapTool: (mapTool) => set({ mapTool }),
  setBasemap: (basemap) => set(basemap === "offline" ? { basemap, terrainEnabled: false } : { basemap }),
  setTerrainEnabled: (enabled) => set({ terrainEnabled: enabled && get().basemap !== "offline" }),
  setGlobeEnabled: (enabled) => set({ globeEnabled: Boolean(enabled) }),
  setActiveCrs: (crs, label) => {
    const clean = (crs || "").trim() || "EPSG:4326";
    const resolvedLabel = (label || "").trim() || formatCrsShortLabel(clean, get().customCrsPresets);
    set({ activeCrs: clean, activeCrsLabel: resolvedLabel });
    scheduleSessionLayersSave();
  },
  addCustomCrsPreset: ({ label, value }) => {
    const cleanVal = value.trim();
    const cleanLabel = label.trim() || cleanVal;
    const id = `custom_${cleanVal.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 32)}`;
    const entry: CrsPreset = {
      id,
      label: cleanLabel,
      shortLabel: cleanLabel.length > 18 ? `${cleanLabel.slice(0, 16)}…` : cleanLabel,
      value: cleanVal,
      group: "custom",
      isCustom: true,
    };
    const next = [entry, ...get().customCrsPresets.filter((x) => x.value !== cleanVal && x.id !== id)];
    saveCustomCrsPresets(next);
    set({ customCrsPresets: next });
    return entry;
  },
  removeCustomCrsPreset: (id) => {
    const next = get().customCrsPresets.filter((x) => x.id !== id);
    saveCustomCrsPresets(next);
    set({ customCrsPresets: next });
  },
  reprojectLayerToFile: async (path, targetCrs) => {
    const sid = get().activeSessionId;
    const res = await api.reprojectLayer({ path, target_crs: targetCrs, session_id: sid || undefined });
    if (get().activeSessionId !== sid) return;
    await get().addLayerByPath(res.output_path, res.kind, { role: "result" });
    if (get().activeSessionId !== sid) return;
    set({ toast: `已重投影另存为：${formatLayerDisplayName(res.output_path)} (${res.target_crs})` });
  },
  setBasemapLabels: (basemapLabels) => {
    const revision = ++basemapLabelsRevision;
    pendingBasemapLabelsSaves++;
    set({ basemapLabels });
    basemapLabelsSaveQueue = basemapLabelsSaveQueue.then(async () => {
      try {
        const preferences = await api.saveBasemapLabels(basemapLabels);
        savedBasemapLabels = basemapLabels;
        set((s) => ({
          env: s.env ? { ...s.env, preferences: { ...(s.env.preferences ?? preferences), basemap_labels: basemapLabels } } : null,
        }));
      } catch (error) {
        if (revision === basemapLabelsRevision) {
          set({
            basemapLabels: savedBasemapLabels,
            toast: error instanceof Error ? error.message : "保存底图注记设置失败",
          });
        }
      } finally {
        pendingBasemapLabelsSaves--;
      }
    });
    return basemapLabelsSaveQueue;
  },
  setHillshadeOverlay: (hillshadeOverlay) => {
    const revision = ++hillshadeRevision;
    pendingHillshadeSaves++;
    set({ hillshadeOverlay });
    basemapLabelsSaveQueue = basemapLabelsSaveQueue.then(async () => {
      try {
        const preferences = await api.saveHillshadeOverlay(hillshadeOverlay);
        savedHillshadeOverlay = hillshadeOverlay;
        set((s) => ({
          env: s.env ? { ...s.env, preferences: { ...(s.env.preferences ?? preferences), hillshade_overlay: hillshadeOverlay } } : null,
        }));
      } catch (error) {
        if (revision === hillshadeRevision) {
          set({ hillshadeOverlay: savedHillshadeOverlay, toast: error instanceof Error ? error.message : "保存山体阴影设置失败" });
        }
      } finally {
        pendingHillshadeSaves--;
      }
    });
    return basemapLabelsSaveQueue;
  },
  setIdentifyPopup: (identifyPopup) => set({ identifyPopup }),
  setSelectedFids: (selectedFids) => set({ selectedFids }),
  setDrawnAoi: (drawnBboxWgs84, drawnGeometryGeojson = null) => set({ drawnBboxWgs84, drawnGeometryGeojson }),
  setClickedPoint: (clickedPointWgs84) => set({ clickedPointWgs84 }),
  addFigureAnnotation: (ann) => set((s) => ({ figureAnnotations: [...s.figureAnnotations, ann] })),
  removeFigureAnnotation: (id) => set((s) => ({ figureAnnotations: s.figureAnnotations.filter((a) => a.id !== id) })),
  setInheritLayoutSpec: (inheritLayoutSpec) => set({ inheritLayoutSpec }),
  setExecutionPolicy: (executionPolicy) => set({ executionPolicy }),
  setAttrLayerPath: (attrLayerPath) => set((s) => ({
    attrLayerPath,
    ...(attrLayerPath && attrLayerPath !== s.highlightedFeature?.path ? { highlightedFeature: null } : {}),
  })),
  setSelectedExecId: (selectedExecId) => set({ selectedExecId }),
  setSettingsOpen: (settingsOpen, settingsInitialStep = 0) => set({ settingsOpen, settingsInitialStep }),
  setToast: (toast) => set({ toast }),

  buildWorkspaceContext: (palette) => {
    const s = get();
    const selected = s.selectedLayerPaths.length ? s.selectedLayerPaths : s.layers.filter((l) => l.visible).map((l) => l.path);
    const inputs = s.layers.filter((l) => selected.includes(l.path));
    const owner = inputs.find((l) => l.id === s.activeLayerId && l.kind === "vector");
    const styled = palette === "auto" ? [] : palette === "follow_layers"
      ? inputs : s.layers;
    const layer_colormaps: LayerColormapPreference[] = styled
      .filter((l) => l.kind === "raster" && l.useColormapForExport === true)
      .map((l) => ({
        path: l.path,
        name: l.name,
        band: l.band,
        colormap: l.colormap,
        discrete: isDiscreteColormap(l.colormap) || Boolean(l.classifyMethod && l.classifyMethod !== "continuous"),
        ...(l.classifyMethod ? { classify_method: l.classifyMethod } : {}),
        ...(l.classifyMethod && !["continuous", "unique"].includes(l.classifyMethod)
          ? { num_classes: l.numClasses ?? 5 }
          : {}),
        ...(supportsRasterCenter(l.band, l.colormap, l.classifyMethod) && typeof l.vcenter === "number" && Number.isFinite(l.vcenter)
          ? { vcenter: l.vcenter } : {}),
      }));
    const layer_styles: LayerStylePreference[] = styled
      .filter((l) => l.kind === "vector" && l.useStyleForExport === true)
      .map((l) => {
        const mode = l.vectorStyleMode ?? (l.styleField ? "graduated" : "single");
        return {
          path: l.path,
          name: l.name,
          style_mode: mode,
          ...(l.styleField ? { field: l.styleField } : {}),
          ...(mode === "graduated" && l.vectorClassifyMethod ? { classify_method: l.vectorClassifyMethod } : {}),
          ...(mode === "graduated" ? { num_classes: l.breaks?.length >= 2 ? l.breaks.length - 1 : l.vectorNumClasses ?? 5 } : {}),
          ...(mode === "graduated" && l.breaks?.length >= 2 ? { breaks: l.breaks } : {}),
          ...(mode !== "single" && l.vectorColormap ? { colormap: l.vectorColormap } : {}),
          ...(mode !== "continuous" && l.pointShape && l.pointShape !== "circle"
            ? { marker: { circle: "o", square: "s", triangle: "^", diamond: "D", star: "*", cross: "P" }[l.pointShape] }
            : {}),
          color: l.color,
        };
      });
    const latestSpecFig = [...s.figures].reverse().find((f) => f.layout_spec_path);
    return {
      project_path: s.projectDir || undefined,
      active_crs: resolveSheetCrs(s.activeCrs, computeLayersUnionBbox(inputs)) || undefined,
      ...(s.inheritLayoutSpec && latestSpecFig?.layout_spec_path
        ? { inherit_layout_spec_path: latestSpecFig.layout_spec_path }
        : {}),
      selected_layers: palette && inputs.length === selected.length ? inputs.map((l) => l.path) : selected,
      ...(!palette ? { visible_layers: s.layers.filter((l) => l.visible).map((l) => l.path) } : {}),
      selected_feature_ids: owner ? s.selectedFids : [],
      ...(owner && s.selectedFids.length ? { selected_feature_layer: owner.path } : {}),
      drawn_bbox_wgs84: s.drawnBboxWgs84,
      drawn_geometry_geojson: s.drawnGeometryGeojson,
      clicked_point_wgs84: s.clickedPointWgs84,
      figure_annotations: s.figureAnnotations.map(({ figure_path, norm_bbox, note, target_gid }) => ({
        figure_path,
        norm_bbox,
        note,
        ...(target_gid ? { target_gid } : {}),
      })),
      ...(layer_colormaps.length > 0 ? { layer_colormaps } : {}),
      ...(layer_styles.length > 0 ? { layer_styles } : {}),
      execution_policy: s.executionPolicy,
    };
  },

  sendMessage: async (text, palette) => {
    const s = get();
    if (!s.activeSessionId || s.busy || !text.trim()) return false;
    if (s.waiting) {
      set({ toast: "请先在对话中回复当前确认请求" });
      return false;
    }
    const messages = [...s.messages, { role: "user", origin: "user", content: text } as const];
    set({ busy: true, messages });
    try {
      await api.sendMessage(s.activeSessionId, text, s.buildWorkspaceContext(palette));
      if (get().figureAnnotations === s.figureAnnotations) set({ figureAnnotations: [] });
      return true;
    } catch (err: any) {
      if (get().messages === messages) set({ messages: s.messages, busy: false, toast: err?.message || "发送失败" });
      return false;
    }
  },

  replyCheckpoint: async (text: string, optionId?: string) => {
    const s = get();
    if (!s.activeSessionId || !s.waiting || s.busy) return false;
    set({ busy: true });
    try {
      await api.replyCheckpoint(s.activeSessionId, {
        text,
        option_id: optionId,
        request_id: s.waiting.request_id,
        workspace_context: s.buildWorkspaceContext(),
      });
      if (get().waiting === s.waiting) set({ waiting: null });
      if (get().figureAnnotations === s.figureAnnotations) set({ figureAnnotations: [] });
      return true;
    } catch (err: any) {
      if (get().waiting === s.waiting) set({ busy: false, toast: err?.message || "提交检查点回复失败" });
      return false;
    }
  },

  stopRun: async () => {
    const sid = get().activeSessionId;
    if (!sid) return;
    await api.stopSession(sid);
    if (get().activeSessionId !== sid) return;
    set({ toast: "正在停止当前任务并安全回收子进程…" });
  },

  cancelCheckpoint: async () => {
    const sid = get().activeSessionId;
    if (!sid) return;
    await api.cancelCheckpoint(sid);
    if (get().activeSessionId !== sid || switchingSession) return;
    await get().selectSession(sid);
  },
}));

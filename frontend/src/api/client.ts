import type {
  EnvInfo,
  StudioPreferences,
  ExecutionRow,
  FigureItem,
  IdentifyResult,
  LayoutInfoResponse,
  LayoutReview,
  UsageStats,
  LayoutRenderResponse,
  LayoutSpec,
  OpenedLayoutProject,
  SavedLayoutItem,
  SavedLayoutSaveResponse,
  SessionLayerRecord,
  SessionSummary,
} from "../types/studio";

declare global {
  interface Window {
    __TAURI_INTERNALS__?: Record<string, unknown>;
  }
}

interface BackendConnection {
  baseUrl: string;
  token: string;
  mode: "tauri" | "browser";
}

let conn: BackendConnection = {
  baseUrl: "",
  token: "",
  mode: "browser",
};

export function isTauriRuntime(): boolean {
  return Boolean(typeof window !== "undefined" && window.__TAURI_INTERNALS__);
}

export async function initBackendConnection(): Promise<BackendConnection> {
  if (isTauriRuntime()) {
    const { invoke } = await import("@tauri-apps/api/core");
    const cfg = await invoke<{ url: string; token: string }>("get_backend_config");
    conn = { baseUrl: cfg.url.replace(/\/$/, ""), token: cfg.token, mode: "tauri" };
    return conn;
  }
  const res = await fetch("/api/bootstrap");
  if (!res.ok) {
    throw new Error(`无法连接本地服务 (/api/bootstrap): HTTP ${res.status}`);
  }
  const data = (await res.json()) as { token: string };
  conn = { baseUrl: "", token: data.token, mode: "browser" };
  return conn;
}

export function getConnection(): BackendConnection {
  return conn;
}

export function buildAuthedUrl(path: string, params?: Record<string, string | number | undefined>): string {
  const qs = new URLSearchParams();
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && String(v) !== "") {
        qs.set(k, String(v));
      }
    }
  }
  if (conn.token) {
    qs.set("token", conn.token);
  }
  const query = qs.toString();
  return `${conn.baseUrl}${path}${query ? `?${query}` : ""}`;
}

export async function apiFetch<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers || {});
  if (conn.token) {
    headers.set("X-OpenGIS-Token", conn.token);
  }
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const res = await fetch(`${conn.baseUrl}${path}`, { ...init, headers });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    const body = await res.text();
    try {
      const payload = JSON.parse(body);
      if (payload?.detail) msg = String(payload.detail);
    } catch {
      if (body && !body.trimStart().startsWith("<")) msg = body.slice(0, 250);
    }
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

export const api = {
  getEnv: () => apiFetch<EnvInfo>("/api/env"),
  selectWorkspace: (project_dir: string) =>
    apiFetch<{ project_dir: string; files: any[] }>("/api/workspace/select", {
      method: "POST",
      body: JSON.stringify({ project_dir }),
    }),
  attachFile: (path: string) =>
    apiFetch<{ path: string; name: string; kind: string; bytes: number }>("/api/workspace/attach", {
      method: "POST",
      body: JSON.stringify({ path }),
    }),
  listFiles: (sessionId?: string, dir?: string) =>
    apiFetch<{ project_dir: string; current_dir: string; output_dir: string; items: any[]; attached: any[] }>(
      `/api/workspace/files?${new URLSearchParams({
        ...(sessionId ? { session_id: sessionId } : {}),
        ...(dir ? { dir } : {}),
      }).toString()}`
    ),
  savePreferences: (preferences: StudioPreferences) =>
    apiFetch<StudioPreferences>("/api/settings/preferences", { method: "PUT", body: JSON.stringify(preferences) }),
  saveBasemapLabels: (basemap_labels: boolean) =>
    apiFetch<StudioPreferences>("/api/settings/preferences/basemap-labels", {
      method: "PATCH", body: JSON.stringify({ basemap_labels }),
    }),
  saveHillshadeOverlay: (hillshade_overlay: boolean) =>
    apiFetch<StudioPreferences>("/api/settings/preferences/hillshade-overlay", {
      method: "PATCH", body: JSON.stringify({ hillshade_overlay }),
    }),
  openBasemapApplication: (provider: "carto" | "tianditu") =>
    apiFetch<{ ok: boolean }>("/api/basemap/application", { method: "POST", body: JSON.stringify({ provider }) }),
  saveCredentials: (payload: { api_key?: string; provider?: string; model?: string; base_url?: string }) =>
    apiFetch("/api/settings/credentials", { method: "POST", body: JSON.stringify(payload) }),
  saveQgis: (qgis_dir: string | null) =>
    apiFetch("/api/settings/qgis", { method: "POST", body: JSON.stringify({ qgis_dir }) }),
  listSessions: () => apiFetch<{ sessions: SessionSummary[] }>("/api/sessions"),
  createSession: (session_id?: string) =>
    apiFetch<{ session_id: string; output_dir: string }>("/api/sessions", {
      method: "POST",
      body: JSON.stringify({ session_id: session_id || null }),
    }),
  getSessionDetail: (sessionId: string) => apiFetch<any>(`/api/sessions/${encodeURIComponent(sessionId)}`),
  saveSessionLayers: (sessionId: string, layers: SessionLayerRecord[], active_crs?: string | null) =>
    apiFetch<{ ok: boolean; session_id: string; layers: SessionLayerRecord[]; active_crs?: string | null; skipped: number }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/layers`,
      {
        method: "PUT",
        body: JSON.stringify({ layers, ...(active_crs ? { active_crs } : {}) }),
      }
    ),
  validateCrs: (payload: { crs: string; lon?: number; lat?: number }) =>
    apiFetch<{
      ok: boolean;
      input: string;
      resolved_crs: string;
      name: string;
      is_geographic: boolean;
      is_projected: boolean;
      proj4: string;
    }>("/api/spatial/crs/validate", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  projectCursor: (payload: { crs: string; lon: number; lat: number }, signal: AbortSignal) =>
    apiFetch<{ x: number; y: number; unit: string }>("/api/spatial/crs/cursor", {
      method: "POST", body: JSON.stringify(payload), signal,
    }),
  previewCrs: (payload: { crs: string; study_bbox_wgs84?: [number, number, number, number] | null }) =>
    apiFetch<{
      ok: boolean;
      resolved_crs: string;
      name: string;
      width: number;
      height: number;
      graticules: string[];
      outline: string[];
      study_box: string | null;
      distortion_hint: string;
    }>("/api/spatial/crs/preview", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  reprojectLayer: (payload: { path: string; target_crs: string; session_id?: string }) =>
    apiFetch<{
      ok: boolean;
      source_path: string;
      output_path: string;
      kind: "vector" | "raster";
      source_crs: string;
      target_crs: string;
      target_crs_name: string;
    }>("/api/spatial/reproject", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  sendMessage: (sessionId: string, text: string, workspace_context?: Record<string, any> | null) =>
    apiFetch(`/api/sessions/${encodeURIComponent(sessionId)}/messages`, {
      method: "POST",
      body: JSON.stringify({ text, workspace_context }),
    }),
  replyCheckpoint: (
    sessionId: string,
    payload: { text: string; request_id?: string; option_id?: string; workspace_context?: Record<string, any> | null }
  ) =>
    apiFetch(`/api/sessions/${encodeURIComponent(sessionId)}/reply`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  stopSession: (sessionId: string) =>
    apiFetch(`/api/sessions/${encodeURIComponent(sessionId)}/stop`, { method: "POST" }),
  cancelCheckpoint: (sessionId: string) =>
    apiFetch(`/api/sessions/${encodeURIComponent(sessionId)}/cancel`, { method: "POST" }),
  getLayerMeta: (path: string) =>
    apiFetch<any>(`/api/spatial/layer-meta?${new URLSearchParams({ path }).toString()}`),
  getVectorGeojson: (
    path: string,
    opts: {
      bbox?: [number, number, number, number];
      zoom?: number;
      max_features?: number;
      fids?: number[];
      signal?: AbortSignal;
    } = {}
  ) =>
    apiFetch<any>(
      `/api/spatial/vector?${new URLSearchParams({
        path,
        ...(opts.bbox ? { bbox: opts.bbox.join(",") } : {}),
        ...(opts.zoom !== undefined ? { zoom: String(opts.zoom) } : {}),
        ...(opts.max_features !== undefined ? { max_features: String(opts.max_features) } : {}),
        ...(opts.fids && opts.fids.length ? { fids: opts.fids.join(",") } : {}),
      }).toString()}`,
      { signal: opts.signal }
    ),
  identify: (payload: { lon: number; lat: number; zoom: number; layers: Array<{ path: string; type: string }> }) =>
    apiFetch<IdentifyResult>("/api/spatial/identify", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getAttributes: (
    path: string,
    opts: {
      page?: number;
      page_size?: number;
      sort_by?: string;
      order?: string;
      query?: string;
      stats_field?: string;
      stats_only?: boolean;
      classify_method?: string;
      num_classes?: number;
      signal?: AbortSignal;
    } = {}
  ) =>
    apiFetch<any>(
      `/api/spatial/attributes?${new URLSearchParams({
        path,
        ...(opts.page ? { page: String(opts.page) } : {}),
        ...(opts.page_size ? { page_size: String(opts.page_size) } : {}),
        ...(opts.sort_by ? { sort_by: opts.sort_by } : {}),
        ...(opts.order ? { order: opts.order } : {}),
        ...(opts.query ? { query: opts.query } : {}),
        ...(opts.stats_field ? { stats_field: opts.stats_field } : {}),
        ...(opts.stats_only ? { stats_only: "true" } : {}),
        ...(opts.classify_method ? { classify_method: opts.classify_method } : {}),
        ...(opts.num_classes !== undefined ? { num_classes: String(opts.num_classes) } : {}),
      }).toString()}`,
      { signal: opts.signal }
    ),
  renderThematic: (payload: Record<string, unknown>) =>
    apiFetch<{ figure_dir: string; elapsed_ms: number; layout_review?: LayoutReview; usage?: UsageStats }>("/api/figures/thematic", {
      method: "POST", body: JSON.stringify(payload),
    }),
  listFigures: (sessionId: string) =>
    apiFetch<{ session_id: string; figures: FigureItem[] }>(`/api/figures/${encodeURIComponent(sessionId)}`),
  getFigureLayout: (params: { figure_dir?: string; path?: string }) =>
    apiFetch<LayoutInfoResponse>(
      `/api/figures/layout?${new URLSearchParams({
        ...(params.figure_dir ? { figure_dir: params.figure_dir } : {}),
        ...(params.path ? { path: params.path } : {}),
      }).toString()}`
    ),
  renderFigureLayout: (payload: {
    figure_dir?: string;
    layout_path?: string;
    layout_spec: LayoutSpec;
    formats?: string[];
  }) =>
    apiFetch<LayoutRenderResponse>("/api/figures/layout/render", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  saveLayoutProject: (payload: {
    name: string;
    figure_dir?: string;
    layout_path?: string;
    layout_spec?: LayoutSpec;
    save_path?: string;
  }) =>
    apiFetch<SavedLayoutSaveResponse>("/api/layouts/save", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  listSavedLayouts: () =>
    apiFetch<{ layouts: SavedLayoutItem[] }>("/api/layouts"),
  openLayoutProject: (payload: { layout_path: string }) =>
    apiFetch<OpenedLayoutProject>("/api/layouts/open", {
      method: "POST",
      body: JSON.stringify({ path: payload.layout_path }),
    }),
  getExecutions: (sessionId: string, executionId?: string, section = "summary", cursor = 0) =>
    apiFetch<{ ok: boolean; items?: ExecutionRow[]; text?: string; error?: string; next_cursor?: number | null }>(
      `/api/executions/${encodeURIComponent(sessionId)}?${new URLSearchParams({
        ...(executionId ? { execution_id: executionId, section, cursor: String(cursor) } : {}),
      }).toString()}`
    ),
  revealOrOpen: async (path: string, action: "reveal" | "open" = "reveal") => {
    if (isTauriRuntime()) {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke("open_path_external", { path, action });
    }
    return apiFetch("/api/os/reveal", { method: "POST", body: JSON.stringify({ path, action }) });
  },
  pickNativeFolder: async (): Promise<string | null> => {
    if (!isTauriRuntime()) return null;
    const { open } = await import("@tauri-apps/plugin-dialog");
    const chosen = await open({ directory: true, multiple: false, title: "选择 OpenGIS 工作文件夹" });
    return typeof chosen === "string" ? chosen : null;
  },
  pickNativeSpatialFiles: async (): Promise<string[]> => {
    if (!isTauriRuntime()) return [];
    const { open } = await import("@tauri-apps/plugin-dialog");
    const chosen = await open({
      multiple: true,
      title: "加载本地地理空间数据",
      filters: [{ name: "GIS Spatial Data", extensions: ["shp", "gpkg", "geojson", "fgb", "tif", "tiff", "csv"] }],
    });
    if (!chosen) return [];
    return Array.isArray(chosen) ? chosen : [chosen];
  },
};

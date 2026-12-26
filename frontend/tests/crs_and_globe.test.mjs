import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

let server;
let crsPresets;
let buildLayoutComposerPrompt;
let useStudioStore;
let api;

before(async () => {
  server = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
  });
  crsPresets = await server.ssrLoadModule("/src/utils/crsPresets.ts");
  ({ buildLayoutComposerPrompt } = await server.ssrLoadModule("/src/components/LayoutComposerPane.tsx"));
  ({ useStudioStore } = await server.ssrLoadModule("/src/store/useStudioStore.ts"));
  ({ api } = await server.ssrLoadModule("/src/api/client.ts"));
});

after(async () => {
  await server?.close();
});

test("crsPresets provides expected presets and short label formatting", () => {
  assert.ok(crsPresets.CRS_PRESETS.length >= 20);
  assert.ok(crsPresets.findCrsPreset("EPSG:4326"));
  assert.ok(crsPresets.findCrsPreset("EPSG:4490"));
  assert.ok(crsPresets.findCrsPreset("EPSG:4269"));
  assert.ok(crsPresets.findCrsPreset("EPSG:4258"));
  assert.ok(crsPresets.findCrsPreset("auto_utm"));
  assert.ok(crsPresets.findCrsPreset(crsPresets.CHINA_ALBERS_PROJ));
  assert.ok(crsPresets.findCrsPreset(crsPresets.CHINA_LAMBERT_PROJ));
  assert.ok(crsPresets.findCrsPreset(crsPresets.TIBET_ALBERS_PROJ));
  assert.ok(crsPresets.findCrsPreset("EPSG:3857"));
  assert.ok(crsPresets.findCrsPreset("EPSG:8857"));
  assert.ok(crsPresets.findCrsPreset("ESRI:54030"));
  assert.ok(crsPresets.findCrsPreset("ESRI:54009"));
  assert.ok(crsPresets.findCrsPreset("ESRI:54042"));
  assert.ok(crsPresets.findCrsPreset("EPSG:3413"));
  assert.ok(crsPresets.findCrsPreset("EPSG:3031"));
  assert.ok(crsPresets.findCrsPreset(crsPresets.NORTH_HEMI_AEQD_PROJ));

  assert.equal(crsPresets.formatCrsShortLabel("EPSG:4326"), "EPSG:4326");
  assert.equal(crsPresets.formatCrsShortLabel("auto_utm"), "auto_utm");
  assert.equal(crsPresets.formatCrsShortLabel(crsPresets.CHINA_ALBERS_PROJ), "China Albers");
  assert.equal(crsPresets.formatCrsShortLabel("EPSG:4547"), "EPSG:4547");

  // Search filtering
  assert.ok(crsPresets.filterCrsPresets(crsPresets.CRS_PRESETS, "4490").some((p) => p.value === "EPSG:4490"));
  assert.ok(crsPresets.filterCrsPresets(crsPresets.CRS_PRESETS, "青藏").some((p) => p.value === crsPresets.TIBET_ALBERS_PROJ));
  assert.ok(crsPresets.filterCrsPresets(crsPresets.CRS_PRESETS, "utm").some((p) => p.value === "auto_utm"));
  assert.ok(crsPresets.filterCrsPresets(crsPresets.CRS_PRESETS, "Albers").length >= 2);
});

test("buildLayoutComposerPrompt emits target CRS line when targetCrs is specified", () => {
  const prompt = buildLayoutComposerPrompt({
    skeleton: "thematic",
    palette: "viridis",
    northStyle: "compass_star",
    scaleStyle: "cartographic",
    lang: "中文",
    showTitle: true,
    title: "Test Map",
    showGraticule: true,
    includeBasemap: false,
    availableBasemap: false,
    basemap: "offline",
    basemapLabels: false,
    hillshadeOverlay: false,
    targetLayers: [],
    targetCrs: "EPSG:3857",
  });
  assert.match(prompt, /目标投影\/CRS：EPSG:3857/);
});

test("useStudioStore tracks globeEnabled, activeCrs, and exposes active_crs in workspace context", () => {
  useStudioStore.getState().setGlobeEnabled(true);
  assert.equal(useStudioStore.getState().globeEnabled, true);
  useStudioStore.getState().setGlobeEnabled(false);
  assert.equal(useStudioStore.getState().globeEnabled, false);

  useStudioStore.getState().setActiveCrs("EPSG:4490", "CGCS2000");
  assert.equal(useStudioStore.getState().activeCrs, "EPSG:4490");
  assert.equal(useStudioStore.getState().activeCrsLabel, "CGCS2000");

  const saved = useStudioStore.getState().addCustomCrsPreset({ label: "我的研究区", value: "EPSG:32649" });
  assert.equal(useStudioStore.getState().customCrsPresets.some((x) => x.id === saved.id), true);
  useStudioStore.getState().removeCustomCrsPreset(saved.id);
  assert.equal(useStudioStore.getState().customCrsPresets.some((x) => x.id === saved.id), false);

  const ctx = useStudioStore.getState().buildWorkspaceContext();
  assert.equal(ctx.active_crs, "EPSG:4490");

  // recommendCrsPreset
  assert.equal(crsPresets.recommendCrsPreset([118, 31, 120, 32.5]), "auto_utm");
  assert.equal(crsPresets.recommendCrsPreset([75, 18, 134, 53]), crsPresets.CHINA_ALBERS_PROJ);
  assert.equal(crsPresets.recommendCrsPreset([-160, -50, 160, 60]), "EPSG:8857");

  // insertLayerMentionToChat
  useStudioStore.getState().insertLayerMentionToChat("/tmp/dem.tif", "dem.tif");
  const st = useStudioStore.getState();
  assert.ok(st.selectedLayerPaths.includes("/tmp/dem.tif"));
  assert.equal(st.rightPaneOpen, true);
  assert.equal(st.rightPaneTab, "chat");
  assert.equal(st.pendingChatMention?.text, "@dem.tif");
  st.clearPendingChatMention();
  assert.equal(useStudioStore.getState().pendingChatMention, null);
});

test("api.validateCrs and api.reprojectLayer issue expected POST requests", async () => {
  const calls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method, body: init?.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  try {
    await api.validateCrs({ crs: "auto_utm", lon: 121.5, lat: 31.2 });
    await api.reprojectLayer({ path: "/tmp/a.geojson", target_crs: "EPSG:3857", session_id: "s1" });
    assert.equal(calls.length, 2);
    assert.match(calls[0].url, /\/api\/spatial\/crs\/validate$/);
    assert.equal(calls[0].method, "POST");
    assert.deepEqual(calls[0].body, { crs: "auto_utm", lon: 121.5, lat: 31.2 });

    assert.match(calls[1].url, /\/api\/spatial\/reproject$/);
    assert.equal(calls[1].method, "POST");
    assert.deepEqual(calls[1].body, { path: "/tmp/a.geojson", target_crs: "EPSG:3857", session_id: "s1" });
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("sheet projection and pointer coordinates use a fixed UTM zone and signed axes", () => {
  assert.equal(crsPresets.resolveSheetCrs("auto_utm", [117, 31, 121, 32]), "EPSG:32650");
  assert.equal(crsPresets.resolveSheetCrs("auto_utm", [-80, -35, -76, -32]), "EPSG:32718");
  assert.equal(crsPresets.resolveSheetCrs("auto_utm", null), "auto_utm");
  assert.equal(crsPresets.localCoordinates("EPSG:4326", -75, -22), "-75.00000°, -22.00000°");
  assert.equal(crsPresets.localCoordinates("EPSG:3857", 90, 0), "10018754.2, 0.0 m");
});

test("selection has an owner and unrelated FIDs never reach a cited layer", () => {
  const previous = useStudioStore.getState();
  const layers = ["river", "road"].map((id) => ({id, path: "/a.gpkg|layername=" + id, kind: "vector", visible: true}));
  try {
    useStudioStore.setState({layers, selectedLayerPaths: [], activeLayerId: "river", selectedFids: [7]});
    const context = () => useStudioStore.getState().buildWorkspaceContext("auto");
    assert.equal(context().selected_feature_layer, layers[0].path);
    useStudioStore.setState({activeLayerId: "road", selectedFids: [7]});
    assert.equal(context().selected_feature_layer, layers[1].path);
    useStudioStore.setState({selectedLayerPaths: [layers[0].path]});
    assert.deepEqual(context().selected_feature_ids, []);
    assert.equal(context().selected_feature_layer, undefined);
    assert.equal(context().visible_layers, undefined);
  } finally { useStudioStore.setState(previous, true); }
});

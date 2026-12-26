import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let server;
let useStudioStore;
let flushSessionLayersSave;
let RasterSymbologySection;
let LayerSwatch;
let palettes;
let api;

before(async () => {
  server = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
  });
  ({ useStudioStore, flushSessionLayersSave } = await server.ssrLoadModule("/src/store/useStudioStore.ts"));
  ({ RasterSymbologySection } = await server.ssrLoadModule("/src/components/SymbologyPane.tsx"));
  ({ LayerSwatch } = await server.ssrLoadModule("/src/components/ContentsPane.tsx"));
  palettes = await server.ssrLoadModule("/src/utils/rasterPalettes.ts");
  ({ api } = await server.ssrLoadModule("/src/api/client.ts"));
});

after(async () => {
  await server?.close();
});

test("rasterPalettes distinguishes continuous vs discrete colormaps", () => {
  for (const id of ["pub_lulc", "landcover_soft", "okabe_ito", "npg", "tol_muted", "carto_safe", "morandi_geo"]) {
    assert.equal(palettes.isDiscreteColormap(id), true);
    assert.ok(palettes.getDiscreteColors(id).length >= 7);
  }
  for (const id of ["viridis", "batlow", "vik", "roma", "pub_dem_terrain"]) {
    assert.equal(palettes.isDiscreteColormap(id), false);
    assert.equal(palettes.getDiscreteColors(id), null);
  }
});

test("SymbologyPane and ContentsPane render discrete ramps and export toggle", () => {
  const sampleLayer = {
    id: "r1",
    path: "/tmp/lulc.tif",
    name: "lulc.tif",
    kind: "raster",
    role: "input",
    visible: true,
    opacity: 0.8,
    color: "#0f766e",
    styleField: null,
    breaks: [],
    palette: [],
    band: 1,
    bandCount: 1,
    colormap: "pub_lulc",
    useColormapForExport: true,
    bboxWgs84: null,
    fullBboxWgs84: null,
    fields: [],
  };
  const symHtml = renderToStaticMarkup(
    createElement(RasterSymbologySection, {
      layer: sampleLayer,
      onUpdateStyle: () => {},
      onToggleExport: () => {},
    })
  );
  assert.match(symHtml, /顺序渐变/);
  assert.match(symHtml, /两极发散/);
  assert.match(symHtml, /明暗色阶/);
  assert.match(symHtml, /地形水深/);
  assert.match(symHtml, /离散 \/ 分类色带/);
  assert.match(symHtml, /自然间断点 \(Jenks\)/);
  assert.match(symHtml, /分位数 \/ 四分位法/);
  assert.match(symHtml, /等间隔分类/);
  assert.match(symHtml, /标准差分类/);
  assert.match(symHtml, /土地利用/);
  assert.match(symHtml, /Nature 语义/);
  assert.match(symHtml, /NMI 淡彩/);
  assert.match(symHtml, /莫兰迪地学/);
  assert.match(symHtml, /出图时使用此色带/);
  assert.match(symHtml, /checked=""/);

  const contentsHtml = renderToStaticMarkup(createElement(LayerSwatch, { layer: sampleLayer }));
  assert.match(contentsHtml, /#e6c86b/);
  assert.match(contentsHtml, /#2e7d32/);

  // Classified continuous ramp renders stepped blocks in ContentsPane
  const steppedHtml = renderToStaticMarkup(
    createElement(LayerSwatch, {
      layer: { ...sampleLayer, colormap: "vik", classifyMethod: "jenks", numClasses: 4 },
    })
  );
  assert.match(steppedHtml, /#001261/);
  assert.match(steppedHtml, /#590008/);
});

test("buildWorkspaceContext emits layer_colormaps only for opted-in rasters", () => {
  const prev = useStudioStore.getState();
  try {
    useStudioStore.setState({
      layers: [
        {
          id: "r1",
          path: "/tmp/lulc.tif",
          name: "lulc.tif",
          kind: "raster",
          role: "input",
          visible: true,
          opacity: 1,
          color: "#0f766e",
          styleField: null,
          breaks: [],
          palette: [],
          band: 1,
          bandCount: 1,
          colormap: "pub_lulc",
          useColormapForExport: true,
          bboxWgs84: null,
          fullBboxWgs84: null,
          fields: [],
        },
        {
          id: "r2",
          path: "/tmp/dem.tif",
          name: "dem.tif",
          kind: "raster",
          role: "input",
          visible: true,
          opacity: 1,
          color: "#0f766e",
          styleField: null,
          breaks: [],
          palette: [],
          band: 1,
          bandCount: 1,
          colormap: "batlow",
          useColormapForExport: false,
          bboxWgs84: null,
          fullBboxWgs84: null,
          fields: [],
        },
      ],
    });
    const ctx = useStudioStore.getState().buildWorkspaceContext();
    assert.equal(useStudioStore.getState().buildWorkspaceContext("auto").layer_colormaps, undefined);
    assert.deepEqual(ctx.layer_colormaps, [
      { path: "/tmp/lulc.tif", name: "lulc.tif", band: 1, colormap: "pub_lulc", discrete: true },
    ]);
  } finally {
    useStudioStore.setState(prev, true);
  }
});

test("api.saveSessionLayers sends PUT /api/sessions/{id}/layers", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  try {
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url, method: init.method, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ ok: true, session_id: "s1", layers: [], skipped: 0 }), { status: 200 });
    };
    await api.saveSessionLayers("s1", [
      { path: "/tmp/lulc.tif", kind: "raster", role: "input", colormap: "pub_lulc", useColormapForExport: true },
    ]);
    assert.equal(calls[0].method, "PUT");
    assert.equal(calls[0].url, "/api/sessions/s1/layers");
    assert.equal(calls[0].body.layers[0].colormap, "pub_lulc");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function vector(id) {
  return {
    id, path: '/' + id + '.geojson', name: id, kind: 'vector', role: 'input', visible: true,
    color: '#336699', fields: ['a', 'b'], vectorStyleMode: 'graduated', styleField: 'a',
    breaks: [0, 1, 2, 3], vectorNumClasses: 3, vectorColormap: 'vik', useStyleForExport: true,
  };
}

function setup(t, overrides) {
  const prev = useStudioStore.getState();
  const apiBefore = { ...api };
  Object.assign(api, overrides);
  t.after(async () => {
    await flushSessionLayersSave();
    Object.assign(api, apiBefore);
    useStudioStore.setState(prev, true);
  });
  useStudioStore.setState({ layers: [vector('one'), vector('two')], activeLayerId: 'one' });
  return useStudioStore.getState;
}

test('switching fields ignores old stats and preserves palette changes made during loading', async (t) => {
  const requests = [];
  const state = setup(t, { getAttributes: (_, opts) => {
    const work = { ...deferred(), ...opts };
    requests.push(work);
    return work.promise;
  } });
  const old = state().updateVectorStyle('one', { field: 'a' });
  const next = state().updateVectorStyle('one', { field: 'b', numClasses: 10 });
  assert.equal(requests[0].signal.aborted, true);
  const custom = palettes.createCustomRampId(['#000000', '#FFFFFF']);
  state().setVectorColormap('one', custom);
  requests[1].resolve({ stats: { min: 0, max: 10, breaks: [0, 0, 2, 5, 10] } });
  await next;
  requests[0].resolve({ stats: { min: 0, max: 1, breaks: [0, 1] } });
  await old;
  const layer = () => state().layers[0];
  assert.equal(layer().styleField, 'b');
  assert.deepEqual(layer().breaks, [0, 2, 5, 10]);
  assert.deepEqual(layer().palette, ['#000000', '#808080', '#FFFFFF']);
  state().setVectorBreaks('one', [0, 5, 5, 10]);
  assert.deepEqual(layer().breaks, [0, 2, 5, 10]);
  state().setVectorBreaks('one', [0, 3.4, 5, 10]);
  assert.deepEqual(layer().breaks, [0, 3.4, 5, 10]);
  const late = state().updateVectorStyle('one', { field: 'b' });
  await state().updateVectorStyle('one', { mode: 'single' });
  requests[2].resolve({ stats: { breaks: [1, 2, 3] } });
  await late;
  assert.equal(layer().styleField, null);
  assert.deepEqual(layer().breaks, []);
});

test('rejected statistics can be retried, removal invalidates all related selection state', async (t) => {
  const state = setup(t, { getAttributes: async () => { throw new Error('busy'); } });
  await state().updateVectorStyle('one', {});
  assert.equal(state().layers[0].vectorStatsState, 'error');
  api.getAttributes = async () => ({ stats: { min: 5, max: 5, breaks: [5, 6] } });
  await state().updateVectorStyle('one', {});
  assert.deepEqual(state().layers[0].breaks, [5, 5]);
  assert.equal(state().layers[0].vectorStatsState, undefined);
  state().toggleLayerSolo('one');
  state().setAttrLayerPath('/one.geojson');
  state().setSelectedFids([3]);
  state().toggleLayerSelectedForContext('/one.geojson');
  state().removeLayer('one');
  assert.equal(state().layers[0].visible, true);
  assert.equal(state().soloLayerId, null);
  assert.equal(state().activeLayerId, 'two');
  assert.equal(state().attrLayerPath, null);
  assert.deepEqual(state().selectedLayerPaths, []);
  assert.deepEqual(state().selectedFids, []);
});

test('viewport requests only commit the newest data and failed requests can be retried', async (t) => {
  const late = deferred();
  const state = setup(t, { getVectorGeojson: () => late.promise });
  const previous = state().refreshLayerViewport('one', [0, 0, 1, 1], 5);
  api.getVectorGeojson = async () => { throw new Error('temporary'); };
  assert.equal(await state().refreshLayerViewport('one', [1, 1, 2, 2], 6), false);
  assert.equal(state().layers[0].viewportLoading, false);
  const latest = { features: [{ id: 42 }] };
  api.getVectorGeojson = async () => latest;
  assert.equal(await state().refreshLayerViewport('one', [1, 1, 2, 2], 6), true);
  late.resolve({ features: [] });
  assert.equal(await previous, false);
  assert.equal(state().layers[0].geojson, latest);
});

test('saving before switching, late session responses, and reverse-order metadata preserve the correct session', async (t) => {
  const originalSource = globalThis.EventSource;
  globalThis.EventSource = class extends EventTarget { close() {} };
  t.after(() => { globalThis.EventSource = originalSource; });
  const saves = [];
  const slow = deferred(), started = deferred(), firstMeta = deferred();
  const ordered = [vector('first'), vector('second')].map((l, order) => ({ ...l, order }));
  const state = setup(t, {
    getSessionDetail: async (sid) => {
      if (sid === 'slow') { started.resolve(); return slow.promise; }
      return { layers: ordered };
    },
    getLayerMeta: (path) => path === '/first.geojson' ? firstMeta.promise : Promise.resolve({ kind: 'vector' }),
    getVectorGeojson: async () => ({ features: [], meta: { fields: ['a', 'b'] } }),
    saveSessionLayers: async (...args) => { saves.push(args); },
    listFiles: async () => ({ items: [] }), listSessions: async () => ({ sessions: [] }), getEnv: async () => ({}),
  });
  useStudioStore.setState({ activeSessionId: 'old', attrLayerPath: '/one.geojson', mapTool: 'identify' });
  state().setActiveCrs('EPSG:4490');
  state().toggleLayerSolo('two');
  state().setLayerOpacity('two', 0.63);
  const pending = state().selectSession('slow');
  await started.promise;
  assert.equal(saves.length, 1);
  assert.equal(saves[0][0], 'old');
  assert.equal(saves[0][1][0].visible, true);
  assert.equal(saves[0][1][1].opacity, 0.63);
  assert.equal(saves[0][2], 'EPSG:4490');
  await state().selectSession('new');
  slow.resolve({ layers: [], active_crs: 'EPSG:4326' });
  await pending;
  assert.equal(state().activeSessionId, 'new');
  assert.equal(state().mapTool, 'pan');
  assert.equal(state().attrLayerPath, null);
  assert.equal(state().layers.length, 1);
  state().setLayerOpacity(state().layers[0].id, 0.5);
  await flushSessionLayersSave();
  assert.deepEqual(saves.at(-1)[1].map(l => l.path), ordered.map(l => l.path));
  firstMeta.resolve({ kind: 'vector' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(state().layers.map(l => l.path), ordered.map(l => l.path));
  state().removeLayer(state().layers[0].id);
  await state().selectSession('new');
  assert.deepEqual(state().layers.map(l => l.path), ['/second.geojson']);
});

test("raster center follows the active method and ramp in map preview and export", (t) => {
  const state = setup(t, {});
  useStudioStore.setState({ layers: [{ ...vector("one"), band: 1, kind: "raster", colormap: "vik", useColormapForExport: true }] });
  state().setLayerVcenter("one", 0);
  assert.match(state().layers[0].rasterUrl, /vcenter=0/);
  state().updateRasterStyle("one", 1, "viridis", "continuous");
  assert.doesNotMatch(state().layers[0].rasterUrl, /vcenter=/);
  assert.equal(state().buildWorkspaceContext().layer_colormaps[0].vcenter, undefined);
  state().updateRasterStyle("one", 1, "vik_r", "continuous");
  assert.equal(state().buildWorkspaceContext().layer_colormaps[0].vcenter, 0);
  state().updateRasterStyle("one", 1, "vik_r", "jenks");
  assert.doesNotMatch(state().layers[0].rasterUrl, /vcenter=/);
});

test("the composer respects automatic styling and skips duplicate submissions while busy", async (t) => {
  const sent = deferred();
  const contexts = [];
  const state = setup(t, { sendMessage: async (_, text, context) => { contexts.push(context); return sent.promise; } });
  useStudioStore.setState({ activeSessionId: "demo", selectedLayerPaths: ["/one.geojson"] });
  const first = state().sendMessage("render", "auto");
  assert.equal(await state().sendMessage("render", "auto"), false);
  assert.equal(contexts.length, 1);
  assert.equal(contexts[0].layer_styles, undefined);
  assert.deepEqual(state().buildWorkspaceContext("follow_layers").layer_styles.map(l => l.path), ["/one.geojson"]);
  sent.resolve();
  assert.equal(await first, true);
  useStudioStore.setState({ busy: false });
  api.sendMessage = async () => { throw new Error("unavailable"); };
  assert.equal(await state().sendMessage("retry"), false);
  assert.equal(state().busy, false);
  assert.equal(state().messages.length, 1);
});

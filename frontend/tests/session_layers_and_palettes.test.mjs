import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let server;
let useStudioStore;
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
  ({ useStudioStore } = await server.ssrLoadModule("/src/store/useStudioStore.ts"));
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

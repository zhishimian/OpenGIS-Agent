import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let server;
let LayoutComposerForm;
let buildLayoutComposerPrompt;
let mapLabelLanguage;

before(async () => {
  server = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
  });
  ({ LayoutComposerForm, buildLayoutComposerPrompt, mapLabelLanguage } = await server.ssrLoadModule(
    "/src/components/LayoutComposerPane.tsx"
  ));
});

after(async () => {
  await server?.close();
});

test("mapLabelLanguage maps global preferences to composer options", () => {
  assert.equal(mapLabelLanguage("中文"), "全图中文");
  assert.equal(mapLabelLanguage("英文"), "全图英文");
  assert.equal(mapLabelLanguage("中英双语"), "中英双语");
  assert.equal(mapLabelLanguage("随任务"), "随任务");
  assert.equal(mapLabelLanguage(undefined), "随任务");
});

test("buildLayoutComposerPrompt handles none styles, no title, no graticule, and follow_layers", () => {
  const prompt = buildLayoutComposerPrompt({
    skeleton: "thematic",
    palette: "follow_layers",
    northStyle: "none",
    scaleStyle: "none",
    lang: "全图英文",
    showTitle: false,
    title: "Should Be Ignored",
    showGraticule: false,
    includeBasemap: false,
    availableBasemap: false,
    basemap: "offline",
    basemapLabels: true,
    hillshadeOverlay: false,
    targetLayers: ["/tmp/lulc.tif"],
  });

  assert.match(prompt, /配色方式：严格沿用各图层在符号系统中选定的色带与分类方式/);
  assert.match(prompt, /不绘制指北针（north=False）/);
  assert.match(prompt, /不绘制比例尺（scalebar=False）/);
  assert.match(prompt, /经纬网：不绘制（graticule=False）/);
  assert.match(prompt, /图题：无（科研论文配图模式，不要绘制图内主标题，也不要在顶部预留标题空白）/);
  assert.doesNotMatch(prompt, /Should Be Ignored/);

  const autoPrompt = buildLayoutComposerPrompt({
    skeleton: "thematic",
    palette: "auto",
    northStyle: "compass_star",
    scaleStyle: "cartographic",
    lang: "中文",
    showTitle: true,
    title: "",
    showGraticule: true,
    includeBasemap: false,
    availableBasemap: false,
    basemap: "offline",
    basemapLabels: true,
    hillshadeOverlay: false,
    targetLayers: ["/tmp/points.geojson", "/tmp/lulc.tif"],
    targetLayerSummaries: [
      { path: "/tmp/points.geojson", name: "pts", kind: "vector", styleField: "score", vectorColormap: "vik" },
      { path: "/tmp/lulc.tif", name: "lulc", kind: "raster", band: 2, colormap: "pub_lulc" },
    ],
    canvasPreset: "elsevier_double",
  });
  assert.match(autoPrompt, /配色方式：由 AI 按数据类型自动选用科学色带/);
  assert.doesNotMatch(autoPrompt, /vik|pub_lulc/);
  assert.match(autoPrompt, /字段=score/);
  assert.match(autoPrompt, /波段=2/);
  assert.match(autoPrompt, /Elsevier 双栏 \(190 mm\)/);
});

test("LayoutComposerForm syncs defaults from preferences and renders simplified palette modes + presets", () => {
  const html = renderToStaticMarkup(
    createElement(LayoutComposerForm, {
      preferences: {
        north_style: "none",
        scale_style: "none",
        label_language: "英文",
        show_title: false,
        show_graticule: false,
        basemap: "offline",
        basemap_labels: true,
        hillshade_overlay: false,
        execution_policy: "auto",
        carto_api_key: "",
        tianditu_token: "",
      },
      hasOptedInRasterColormap: true,
      optedInLayers: [{ path: "/tmp/dem.tif", name: "dem.tif", kind: "raster", colormap: "viridis" }],
      onSubmitPrompt: () => {},
    })
  );

  // Follow layers radio checked by default when opted-in layer exists
  assert.match(html, /AI 自动科学配色/);
  assert.match(html, /沿用「符号系统」中已选图层配色/);
  assert.match(html, /dem\.tif/);
  assert.match(html, /checked="" value="follow_layers"/);
  // Expanded journal canvas presets
  assert.match(html, /Elsevier 1\.5 栏/);
  assert.match(html, /Science 单栏/);
  assert.match(html, /中文期刊 \/ 学位论文通栏/);
  // None options exist and are selected
  assert.match(html, /<option value="none" selected="">无<\/option>/);
  // Title input hidden when show_title is false
  assert.doesNotMatch(html, /留空则按数据自动命名/);
});

test("the local recipe sends styles and the owner's FIDs but no preview data", async () => {
  const { sheetLimitation, sheetLayer } = await server.ssrLoadModule("/src/utils/localSheet.ts");
  const layer = { id: "a", path: "/demo.geojson", name: "Demo", kind: "vector", opacity: 0.7,
    styleField: "value", vectorStyleMode: "graduated", vectorColormap: "vik", breaks: [1, 2, 3],
    palette: ["#442200", "#882211"], geojson: { features: [{}] }, rasterUrl: "preview" };
  assert.equal(sheetLimitation([layer], "EPSG:4326"), null);
  assert.match(sheetLimitation([layer, layer], "EPSG:4326"), /一个专题/);
  assert.match(sheetLimitation([{...layer, kind:"raster", band:0}], "EPSG:4326"), /RGB/);
  const recipe = sheetLayer(layer, "a", [0, 2]);
  assert.deepEqual(recipe.breaks, [1, 2, 3]);
  assert.deepEqual(recipe.fids, [0, 2]);
  assert.deepEqual(sheetLayer({ ...layer, vectorStyleMode: "continuous", vectorRange: [0, 20] }, "a", [2]).value_range, [0, 20]);
  assert.deepEqual(sheetLayer(layer, "b", [0, 2]).fids, []);
  assert.equal(recipe.geojson, undefined);
  assert.equal(recipe.rasterUrl, undefined);
});

test("guided requests reference workspace layer order without repeating file paths or CRS definitions", () => {
  const prompt = buildLayoutComposerPrompt({ skeleton: "thematic", palette: "auto", title: "A", showTitle: true,
    showGraticule: true, northStyle: "none", scaleStyle: "none", lang: "英文", includeBasemap: false,
    targetLayers: ["/my/long/path.geojson"], targetCrs: "EPSG:3857",
    targetLayerSummaries: [{kind:"vector",path:"/my/long/path.geojson",name:"Points", styleField:"score"}] });
  assert.match(prompt, /selected_layers/);
  assert.match(prompt, /字段=score/);
  assert.doesNotMatch(prompt, /long|3857/);
});

test("assisted layout is explicit, preview is opt-in and local rendering works without credentials", () => {
  const form = (credentials, localReason) => renderToStaticMarkup(createElement(LayoutComposerForm, {
    credentials, localReason, onConnect: () => {}, onSubmitPrompt: () => {}, onRenderLocal: () => assert.fail("automatic call"),
  }));
  const local = form({ configured: false });
  assert.match(local, /连接模型/);
  assert.match(local, /本地出图 · 0 Token/);
  assert.doesNotMatch(local, /1 次调用/);
  const settings = { configured: true, model: "Test", supports_images: true };
  const enabled = form(settings);
  assert.match(enabled, /仅发送版面摘要给 Test/);
  assert.match(enabled, /AI 首轮排版 · 1 次调用/);
  assert.match(enabled, /附带缩略图/);
  assert.doesNotMatch(form({ ...settings, supports_images: false }), /附带缩略图/);
  assert.doesNotMatch(form(settings, "多专题"), /1 次调用|本地出图 · 0 Token/);
});

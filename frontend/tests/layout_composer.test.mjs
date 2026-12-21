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
    targetLayers: [],
    canvasPreset: "elsevier_double",
  });
  assert.match(autoPrompt, /配色方式：由 AI 按数据类型自动选用科学色带/);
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
      optedInLayers: [{ name: "dem.tif", kind: "raster", colormap: "viridis" }],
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

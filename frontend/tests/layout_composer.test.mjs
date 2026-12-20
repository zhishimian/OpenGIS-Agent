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

  assert.match(prompt, /跟随图层已选色带/);
  assert.match(prompt, /workspace_context\.layer_colormaps/);
  assert.match(prompt, /不绘制指北针（north=False）/);
  assert.match(prompt, /不绘制比例尺（scalebar=False）/);
  assert.match(prompt, /经纬网：不绘制（graticule=False）/);
  assert.match(prompt, /图题：无（科研论文配图模式，不要绘制图内主标题，也不要在顶部预留标题空白）/);
  assert.doesNotMatch(prompt, /Should Be Ignored/);
});

test("LayoutComposerForm syncs defaults from preferences and renders all 5 palette optgroups", () => {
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
      onSubmitPrompt: () => {},
    })
  );

  // Follow layers option selected by default when raster opted in
  assert.match(html, /<option value="follow_layers" selected="">跟随图层已选色带（自动适配）<\/option>/);
  // None options exist and are selected
  assert.match(html, /<option value="none" selected="">无<\/option>/);
  // Title input hidden when show_title is false
  assert.doesNotMatch(html, /留空则按数据自动命名/);
  // All 5 cartographic optgroups rendered dynamically
  for (const grp of ["顺序渐变", "两极发散", "明暗色阶", "地形水深", "离散分类"]) {
    assert.match(html, new RegExp(`<optgroup label="${grp}">`));
  }
  assert.match(html, /nature_semantic/);
  assert.match(html, /elevation_arcgis/);
});

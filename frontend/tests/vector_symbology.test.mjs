import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let server;
let vec;
let VectorSymbologySection;
let useStudioStore;

before(async () => {
  server = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
  });
  vec = await server.ssrLoadModule("/src/utils/vectorSymbology.ts");
  ({ VectorSymbologySection } = await server.ssrLoadModule("/src/components/SymbologyPane.tsx"));
  ({ useStudioStore } = await server.ssrLoadModule("/src/store/useStudioStore.ts"));
});

after(async () => {
  await server?.close();
});

test("MapLibre expressions support all 5 vector style modes", () => {
  const base = {
    id: "v1",
    path: "/tmp/a.geojson",
    name: "a.geojson",
    kind: "vector",
    role: "input",
    visible: true,
    opacity: 1,
    color: "#0f766e",
    styleField: "val",
    breaks: [0, 10, 20, 30],
    palette: ["#eff6ff", "#93c5fd", "#1d4ed8"],
    vectorCategories: ["Forest", "Urban"],
    vectorRange: [0, 100],
    vectorColormap: "nordic_snow",
    band: 1,
    bandCount: 1,
    colormap: "viridis",
    bboxWgs84: null,
    fullBboxWgs84: null,
    fields: ["val", "cls"],
    geometryType: "Point",
  };

  // single
  assert.equal(vec.buildVectorColorExpression({ ...base, vectorStyleMode: "single" }), "#0f766e");
  // legacy compatibility: styleField without vectorStyleMode -> graduated
  assert.equal(vec.resolveVectorStyleMode({ styleField: "val", vectorStyleMode: undefined }), "graduated");

  // unique
  const uniqueExpr = vec.buildVectorColorExpression({ ...base, vectorStyleMode: "unique", styleField: "cls" });
  assert.equal(uniqueExpr[0], "match");
  assert.equal(uniqueExpr[2], "Forest");
  assert.equal(uniqueExpr[4], "Urban");
  assert.equal(uniqueExpr[uniqueExpr.length - 1], "#94a3b8");

  // graduated
  const gradExpr = vec.buildVectorColorExpression({ ...base, vectorStyleMode: "graduated" });
  assert.equal(gradExpr[0], "step");

  // continuous
  const contExpr = vec.buildVectorColorExpression({ ...base, vectorStyleMode: "continuous" });
  assert.equal(contExpr[0], "interpolate");
  assert.equal(contExpr[1][0], "linear");

  // proportional
  const radExpr = vec.buildPointRadiusExpression({ ...base, vectorStyleMode: "proportional" });
  assert.deepEqual(radExpr.slice(0, 2), ["interpolate", ["linear"]]);
  assert.equal(radExpr[radExpr.length - 1], 18);

  const widExpr = vec.buildLineWidthExpression({ ...base, vectorStyleMode: "proportional", geometryType: "LineString" });
  assert.equal(widExpr[widExpr.length - 1], 8);
});

test("VectorSymbologySection renders graduated, unique, and proportional controls", () => {
  const base = {
    id: "v1",
    color: "#0f766e",
    fields: ["score", "type"],
    geometryType: "Point",
    styleField: "score",
    palette: ["#eff6ff", "#93c5fd", "#1d4ed8"],
    vectorStyleMode: "graduated",
    vectorClassifyMethod: "jenks",
    vectorNumClasses: 5,
    vectorCategories: ["Forest", "Urban"],
    vectorRange: [0, 100],
    vectorColormap: "nordic_snow",
    useStyleForExport: true,
  };
  const noop = () => {};

  const gradHtml = renderToStaticMarkup(
    createElement(VectorSymbologySection, {
      layer: base,
      onSetColor: noop,
      onUpdateVectorStyle: noop,
      onSetVectorColormap: noop,
      onToggleExport: noop,
    })
  );
  assert.match(gradHtml, /分级色彩/);
  assert.match(gradHtml, /自然间断点 \(Jenks\)/);
  assert.match(gradHtml, /几何间隔/);
  assert.match(gradHtml, /比例符号/);
  assert.match(gradHtml, /出图时使用此符号配色/);

  const uniqHtml = renderToStaticMarkup(
    createElement(VectorSymbologySection, {
      layer: { ...base, vectorStyleMode: "unique", styleField: "type" },
      onSetColor: noop,
      onUpdateVectorStyle: noop,
      onSetVectorColormap: noop,
      onToggleExport: noop,
    })
  );
  assert.match(uniqHtml, /类目预览（2 项）/);
  assert.match(uniqHtml, /Forest/);
  assert.match(uniqHtml, /Urban/);
});

test("buildWorkspaceContext emits layer_styles only for opted-in vectors", () => {
  const prev = useStudioStore.getState();
  try {
    useStudioStore.setState({
      layers: [
        {
          id: "v1",
          path: "/tmp/pts.geojson",
          name: "pts.geojson",
          kind: "vector",
          role: "input",
          visible: true,
          opacity: 1,
          color: "#0f766e",
          styleField: "score",
          breaks: [0, 50, 100],
          palette: ["#eff6ff", "#1d4ed8"],
          vectorStyleMode: "graduated",
          vectorClassifyMethod: "geometric",
          vectorNumClasses: 5,
          vectorColormap: "vik",
          useStyleForExport: true,
          band: 1,
          bandCount: 1,
          colormap: "viridis",
          bboxWgs84: null,
          fullBboxWgs84: null,
          fields: ["score"],
        },
        {
          id: "v2",
          path: "/tmp/other.geojson",
          name: "other.geojson",
          kind: "vector",
          role: "input",
          visible: true,
          opacity: 1,
          color: "#dc2626",
          styleField: null,
          breaks: [],
          palette: [],
          useStyleForExport: false,
          band: 1,
          bandCount: 1,
          colormap: "viridis",
          bboxWgs84: null,
          fullBboxWgs84: null,
          fields: [],
        },
      ],
    });
    const ctx = useStudioStore.getState().buildWorkspaceContext();
    assert.deepEqual(ctx.layer_styles, [
      {
        path: "/tmp/pts.geojson",
        name: "pts.geojson",
        style_mode: "graduated",
        field: "score",
        classify_method: "geometric",
        num_classes: 2,
        breaks: [0, 50, 100],
        colormap: "vik",
        color: "#0f766e",
      },
    ]);
  } finally {
    useStudioStore.setState(prev, true);
  }
});

test("constant fields, repeated boundaries and non-circular symbols use valid MapLibre stops", () => {
  const layer = { styleField: "x", vectorStyleMode: "graduated", palette: ["#000000", "#ffffff"], breaks: [4, 4] };
  assert.equal(vec.buildVectorColorExpression(layer), "#000000");
  const breaks = vec.normalizeVectorBreaks([0, 0, 1, 1, 1], [0, 1]);
  assert.deepEqual(breaks, [0, 1, 1]);
  assert.deepEqual(vec.buildVectorColorExpression({ ...layer, breaks }, color => "icon" + color),
    ["step", ["to-number", ["get", "x"], 0], "icon#000000", 1, "icon#ffffff"]);
  const tiny = vec.buildVectorColorExpression({ ...layer, vectorStyleMode: "continuous",
    palette: ["#000000", "#808080", "#ffffff"], vectorRange: [1, 1 + Number.EPSILON] });
  assert.deepEqual(tiny.slice(3), [1, "#000000", 1 + Number.EPSILON, "#ffffff"]);
});

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let server;
let coords;
let LayoutEditorOverlay;
let FigureWorkbench;
let useStudioStore;
let api;

function makeSampleSpec() {
  const elements = {
    title: { bbox: [0.2, 0.88, 0.8, 0.96], text: "研究区分布图", fontsize: 16, ha: "center", visible: true },
    legend: { bbox: [0.72, 0.12, 0.94, 0.36], title: "图例", fontsize: 10, visible: true },
    scale_bar: { bbox: [0.08, 0.08, 0.30, 0.13], style: "cartographic", visible: true },
    north_arrow: { bbox: [0.84, 0.72, 0.92, 0.85], style: "compass_star", visible: false },
    map_panels: [
      { id: "main", name: "main", bbox: [0.06, 0.10, 0.94, 0.86], crs: "EPSG:4326", extent: [118, 31, 119, 32], visible: true },
    ],
  };
  return {
    version: 1,
    origin: "bottom-left",
    canvas: { width_mm: 223.52, height_mm: 156.46, dpi: 300, facecolor: "#ffffff" },
    source: { script_path: "/tmp/render_source.py", inputs: ["/tmp/a.geojson"], output_dir: "/tmp/out", saved_at: "2026-12-20T00:00:00Z" },
    elements,
    initial_elements: JSON.parse(JSON.stringify(elements)),
  };
}

before(async () => {
  server = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true },
    appType: "custom",
  });
  coords = await server.ssrLoadModule("/src/utils/layoutCoords.ts");
  ({ LayoutEditorOverlay } = await server.ssrLoadModule("/src/components/LayoutEditorOverlay.tsx"));
  ({ FigureWorkbench } = await server.ssrLoadModule("/src/components/FigureWorkbench.tsx"));
  ({ useStudioStore } = await server.ssrLoadModule("/src/store/useStudioStore.ts"));
  ({ api } = await server.ssrLoadModule("/src/api/client.ts"));
});

after(async () => {
  await server?.close();
});

test("bboxToCssPercent and cssNormToBbox convert bottom-left and top-left coordinates", () => {
  const bbox = [0.2, 0.7, 0.8, 0.9];
  const pct = coords.bboxToCssPercent(bbox);
  assert.deepEqual(pct, { left: 20, top: 10, width: 60, height: 20 });

  const back = coords.cssNormToBbox(0.2, 0.1, 0.8, 0.3);
  assert.deepEqual(back, bbox);
});

test("clampBbox clamps bounds to [0, 1] and enforces minimum size", () => {
  assert.deepEqual(coords.clampBbox([-0.2, 0.5, 0.01, 0.505]), [0, 0.5, 0.03, 0.53]);
  assert.deepEqual(coords.clampBbox([0.99, 0.99, 1.2, 1.2]), [0.97, 0.97, 1, 1]);
  assert.deepEqual(coords.clampBbox([0.6, 0.7, 0.2, 0.3]), [0.2, 0.3, 0.6, 0.7]);
});

test("moveBbox translates in screen space and clamps to canvas edges", () => {
  // Move right +0.1, down +0.2 (screen down decreases bottom-left y)
  assert.deepEqual(coords.moveBbox([0.2, 0.6, 0.5, 0.8], 0.1, 0.2), [0.3, 0.4, 0.6, 0.6]);
  // Clamped at bottom-right
  assert.deepEqual(coords.moveBbox([0.2, 0.6, 0.5, 0.8], 2, 2), [0.7, 0, 1, 0.2]);
  // Clamped at top-left
  assert.deepEqual(coords.moveBbox([0.2, 0.6, 0.5, 0.8], -2, -2), [0, 0.8, 0.3, 1]);
});

test("resizeBbox supports all four corners with minimum size protection", () => {
  const origin = [0.2, 0.3, 0.6, 0.7];
  // nw dragged left-up -> x0 decreases, y1 increases
  assert.deepEqual(coords.resizeBbox(origin, "nw", -0.05, -0.1), [0.15, 0.3, 0.6, 0.8]);
  // ne dragged right-up -> x1 increases, y1 increases
  assert.deepEqual(coords.resizeBbox(origin, "ne", 0.1, -0.1), [0.2, 0.3, 0.7, 0.8]);
  // sw dragged left-down -> x0 decreases, y0 decreases
  assert.deepEqual(coords.resizeBbox(origin, "sw", -0.1, 0.1), [0.1, 0.2, 0.6, 0.7]);
  // se dragged far past nw -> clamped to minSize 0.03
  assert.deepEqual(coords.resizeBbox(origin, "se", -1, -1), [0.2, 0.67, 0.23, 0.7]);
});

test("layout history supports commit, undo, redo, dedup, and restore initial", () => {
  const initial = makeSampleSpec();
  let hist = coords.createLayoutHistory(initial);
  assert.equal(hist.past.length, 0);
  assert.equal(hist.future.length, 0);

  // Committing unchanged elements should not push history
  hist = coords.commitLayoutChange(hist, initial);
  assert.equal(hist.past.length, 0);

  const moved = coords.setElementBbox(hist.present, "title", [0.1, 0.85, 0.5, 0.95]);
  hist = coords.commitLayoutChange(hist, moved);
  assert.equal(hist.past.length, 1);
  assert.equal(hist.future.length, 0);
  assert.deepEqual(hist.present.elements.title.bbox, [0.1, 0.85, 0.5, 0.95]);

  hist = coords.undoLayout(hist);
  assert.equal(hist.past.length, 0);
  assert.equal(hist.future.length, 1);
  assert.deepEqual(hist.present.elements.title.bbox, [0.2, 0.88, 0.8, 0.96]);

  hist = coords.redoLayout(hist);
  assert.deepEqual(hist.present.elements.title.bbox, [0.1, 0.85, 0.5, 0.95]);

  const restored = coords.restoreInitialElements(hist.present);
  hist = coords.commitLayoutChange(hist, restored);
  assert.deepEqual(hist.present.elements.title.bbox, [0.2, 0.88, 0.8, 0.96]);
});

test("setElementVisible supplies fallback bbox when re-enabling null bbox element", () => {
  const spec = makeSampleSpec();
  spec.elements.legend.bbox = null;
  spec.elements.legend.visible = false;
  const shown = coords.setElementVisible(spec, "legend", true);
  assert.equal(shown.elements.legend.visible, true);
  assert.ok(Array.isArray(shown.elements.legend.bbox) && shown.elements.legend.bbox.length === 4);
});

test("LayoutEditorOverlay renders visible elements and omits hidden ones", () => {
  const spec = makeSampleSpec();
  const html = renderToStaticMarkup(
    createElement(LayoutEditorOverlay, {
      spec,
      selectedKey: "title",
      onSelect: () => {},
      onCommitBbox: () => {},
    })
  );
  assert.match(html, /编辑元素 主标题/);
  assert.match(html, /编辑元素 图例/);
  assert.match(html, /编辑元素 比例尺/);
  assert.match(html, /编辑元素 地图面板 · main/);
  assert.doesNotMatch(html, /编辑元素 指北针/);
  // Selected element has 4 resize handles
  assert.match(html, /缩放手柄 nw/);
  assert.match(html, /缩放手柄 se/);
});

test("FigureWorkbench empty state exposes open saved layout button", () => {
  const prev = useStudioStore.getState();
  try {
    useStudioStore.setState({ figures: [] });
    const html = renderToStaticMarkup(
      createElement(FigureWorkbench, { selectedPath: undefined, onSelect: () => {} })
    );
    assert.match(html, /暂无成图/);
    assert.match(html, /打开已保存布局/);
  } finally {
    useStudioStore.setState(prev, true);
  }
});

test("API client calls all 5 layout endpoints with matching payloads", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const spec = makeSampleSpec();
  try {
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url, method: init.method || "GET", body: init.body ? JSON.parse(init.body) : null });
      return new Response(JSON.stringify({ ok: true, layouts: [] }), { status: 200 });
    };

    await api.getFigureLayout({ figure_dir: "/tmp/fig" });
    await api.renderFigureLayout({ figure_dir: "/tmp/fig", layout_spec: spec, formats: ["png", "svg"] });
    await api.saveLayoutProject({ name: "final", figure_dir: "/tmp/fig", layout_spec: spec });
    await api.listSavedLayouts();
    await api.openLayoutProject({ layout_path: "/tmp/final.ogis-layout.json" });

    assert.equal(calls[0].method, "GET");
    assert.equal(calls[0].url, "/api/figures/layout?figure_dir=%2Ftmp%2Ffig");
    assert.equal(calls[1].method, "POST");
    assert.equal(calls[1].url, "/api/figures/layout/render");
    assert.deepEqual(calls[1].body.formats, ["png", "svg"]);
    assert.equal(calls[2].method, "POST");
    assert.equal(calls[2].url, "/api/layouts/save");
    assert.equal(calls[2].body.name, "final");
    assert.equal(calls[3].method, "GET");
    assert.equal(calls[3].url, "/api/layouts");
    assert.equal(calls[4].method, "POST");
    assert.equal(calls[4].url, "/api/layouts/open");
    assert.deepEqual(calls[4].body, { path: "/tmp/final.ogis-layout.json" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("multi-panel instance elements sort smallest-on-top and toggle independently", () => {
  const elements = {
    title: { bbox: [0.3, 0.91, 0.7, 0.96], text: "双联图", fontsize: 16, ha: "center", visible: true },
    legend: { bbox: [0.08, 0.65, 0.22, 0.80], title: "图例 A", fontsize: 10, visible: true },
    scale_bar: { bbox: [0.08, 0.24, 0.22, 0.28], style: "cartographic", visible: true },
    north_arrow: { bbox: [0.40, 0.72, 0.45, 0.82], style: "compass_star", visible: true },
    scale_bars: [
      { id: "scale_bar:panel0", panel_id: "panel0", label: "比例尺 · panel0", bbox: [0.08, 0.24, 0.22, 0.28], style: "cartographic", visible: true },
      { id: "scale_bar:panel1", panel_id: "panel1", label: "比例尺 · panel1", bbox: [0.56, 0.24, 0.70, 0.28], style: "cartographic", visible: true },
    ],
    north_arrows: [
      { id: "north_arrow:panel0", panel_id: "panel0", label: "指北针 · panel0", bbox: [0.40, 0.72, 0.45, 0.82], style: "compass_star", visible: true },
      { id: "north_arrow:panel1", panel_id: "panel1", label: "指北针 · panel1", bbox: [0.88, 0.72, 0.93, 0.82], style: "compass_star", visible: true },
    ],
    legends: [
      { id: "legend:panel0", panel_id: "panel0", label: "图例 · panel0", bbox: [0.08, 0.65, 0.22, 0.80], title: "图例 A", fontsize: 10, visible: true },
      { id: "legend:panel1", panel_id: "panel1", label: "图例 · panel1", bbox: [0.56, 0.65, 0.70, 0.80], title: "图例 B", fontsize: 10, visible: true },
    ],
    colorbars: [
      { id: "colorbar:panel0", panel_id: "panel0", label: "色条 · panel0", bbox: [0.08, 0.08, 0.44, 0.13], label_text: "mm/yr", fontsize: 10, visible: true },
    ],
    panel_titles: [
      { id: "panel_title:panel0", panel_id: "panel0", label: "子图标题 · panel0", bbox: [0.18, 0.85, 0.34, 0.89], text: "形变速率", fontsize: 12, visible: true },
    ],
    map_panels: [
      { id: "panel0", name: "panel0", bbox: [0.06, 0.22, 0.46, 0.84], crs: "EPSG:4326", extent: [0, 0, 1, 1], visible: true },
      { id: "panel1", name: "panel1", bbox: [0.54, 0.22, 0.94, 0.84], crs: "EPSG:4326", extent: [0, 0, 1, 1], visible: true },
    ],
  };
  const spec = {
    version: 1,
    origin: "bottom-left",
    canvas: { width_mm: 254, height_mm: 127, dpi: 150, facecolor: "#ffffff" },
    source: { script_path: null, inputs: [], output_dir: null, saved_at: null },
    elements,
    initial_elements: JSON.parse(JSON.stringify(elements)),
  };

  const listed = coords.listEditableElements(spec);
  assert.ok(listed.some((x) => x.label === "比例尺 · panel0"));
  assert.ok(listed.some((x) => x.label === "比例尺 · panel1"));
  assert.ok(listed.some((x) => x.label === "色条 · panel0"));
  assert.ok(listed.some((x) => x.label === "子图标题 · panel0"));

  // Sort by area descending => largest map_panels come first (lowest z), smallest north_arrow comes last (highest z)
  const sorted = coords.sortOverlayElementsByArea(listed);
  assert.equal(sorted[0].kind, "panel");
  assert.equal(sorted[sorted.length - 1].kind, "north_arrow");

  // Hiding panel1's legend leaves panel0's legend visible
  const updated = coords.setElementVisible(spec, "legend_inst:legend:panel1", false);
  assert.equal(updated.elements.legends[0].visible, true);
  assert.equal(updated.elements.legends[1].visible, false);
  assert.equal(updated.elements.legend.visible, true);

  // Resizing colorbar updates only colorbar bbox
  const taller = coords.setElementBbox(updated, "colorbar_inst:colorbar:panel0", [0.08, 0.05, 0.44, 0.16]);
  assert.deepEqual(taller.elements.colorbars[0].bbox, [0.08, 0.05, 0.44, 0.16]);

  // Visual denoising: unselected overlay elements do NOT render badge text labels
  const htmlUnselected = renderToStaticMarkup(
    createElement(LayoutEditorOverlay, {
      spec,
      selectedKey: "colorbar_inst:colorbar:panel0",
      onSelect: () => {},
      onCommitBbox: () => {},
    })
  );
  // Selected element DOES show badge & handles
  assert.match(htmlUnselected, />色条 · panel0<\/span>/);
  assert.match(htmlUnselected, /缩放手柄 nw/);
  // Unselected element still has interactive aria-label, but NO badge span
  assert.match(htmlUnselected, /aria-label="编辑元素 比例尺 · panel0"/);
  assert.doesNotMatch(htmlUnselected, />比例尺 · panel0<\/span>/);
});

test("text annotations support add, update, remove, undo/redo, and inherit_layout_spec_path", async () => {
  const base = makeSampleSpec();
  const h0 = coords.createLayoutHistory(base);

  const added = coords.addTextAnnotation(h0.present, {
    id: "txt1",
    text: "研究区说明",
    font_family: "times",
    bg_mode: "white_soft",
    bold: true,
  });
  const h1 = coords.commitLayoutChange(h0, added.spec);
  assert.equal(h1.present.elements.text_annotations.length, 1);

  const updated = coords.updateTextAnnotation(h1.present, "txt1", { text: "新说明文字", fontsize: 16 });
  const h2 = coords.commitLayoutChange(h1, updated);
  assert.equal(h2.present.elements.text_annotations[0].text, "新说明文字");
  assert.equal(h2.present.elements.text_annotations[0].fontsize, 16);

  const undone = coords.undoLayout(h2);
  assert.equal(undone.present.elements.text_annotations[0].text, "研究区说明");
  const redone = coords.redoLayout(undone);
  assert.equal(redone.present.elements.text_annotations[0].text, "新说明文字");

  const removed = coords.removeTextAnnotation(h2.present, "txt1");
  assert.equal(removed.elements.text_annotations.length, 0);

  // inheritLayoutSpec outputs inherit_layout_spec_path in buildWorkspaceContext()
  const { useStudioStore } = await server.ssrLoadModule("/src/store/useStudioStore.ts");
  useStudioStore.setState({
    figures: [{ name: "fig1", directory: "/tmp/f1", layout_spec_path: "/tmp/f1/layout_spec.json" }],
    inheritLayoutSpec: false,
  });
  assert.equal(useStudioStore.getState().buildWorkspaceContext().inherit_layout_spec_path, undefined);

  useStudioStore.getState().setInheritLayoutSpec(true);
  assert.equal(
    useStudioStore.getState().buildWorkspaceContext().inherit_layout_spec_path,
    "/tmp/f1/layout_spec.json"
  );
});

test("shape annotations, canvas presets, and keyboard nudge helpers work cleanly", () => {
  assert.ok(coords.CANVAS_PRESETS.some((p) => p.id === "nature_single" && p.width_mm === 89));
  assert.ok(coords.CANVAS_PRESETS.some((p) => p.id === "nature_double" && p.width_mm === 183));
  assert.ok(coords.CANVAS_PRESETS.some((p) => p.id === "elsevier_single" && p.width_mm === 90));
  assert.ok(coords.CANVAS_PRESETS.some((p) => p.id === "elsevier_1_5" && p.width_mm === 140));
  assert.ok(coords.CANVAS_PRESETS.some((p) => p.id === "elsevier_double" && p.width_mm === 190));
  assert.ok(coords.CANVAS_PRESETS.some((p) => p.id === "science_single" && p.width_mm === 55));
  assert.ok(coords.CANVAS_PRESETS.some((p) => p.id === "science_double" && p.width_mm === 120));
  assert.ok(coords.CANVAS_PRESETS.some((p) => p.id === "cn_journal" && p.width_mm === 150));
  assert.ok(coords.CANVAS_PRESETS.some((p) => p.id === "a4_landscape" && p.width_mm === 297));
  assert.ok(coords.CANVAS_PRESETS.some((p) => p.id === "ppt_16_9" && p.width_mm === 254));

  const base = makeSampleSpec();
  const r1 = coords.addShapeAnnotation(base, "rect", { id: "r1", stroke_color: "#d64541" });
  const r2 = coords.addShapeAnnotation(r1.spec, "arrow", { id: "a1", arrow_direction: "tl" });
  assert.equal(r2.spec.elements.shape_annotations.length, 2);
  assert.equal(r2.spec.elements.shape_annotations[1].line_width, 1.4);
  assert.equal(r2.spec.elements.shape_annotations[1].arrow_head_style, "triangle");
  assert.equal(r2.spec.elements.shape_annotations[1].arrow_head_size, 8);

  const nudged = coords.nudgeElementBbox(r2.spec, "shape_annotation:r1", 0.01, -0.01);
  assert.ok(nudged.elements.shape_annotations[0].bbox[0] > r2.spec.elements.shape_annotations[0].bbox[0]);
  assert.ok(nudged.elements.shape_annotations[0].bbox[1] > r2.spec.elements.shape_annotations[0].bbox[1]);

  const updated = coords.updateShapeAnnotation(nudged, "a1", { line_style: "dashed", line_width: 3 });
  assert.equal(updated.elements.shape_annotations[1].line_style, "dashed");
  assert.equal(updated.elements.shape_annotations[1].line_width, 3);

  const removed = coords.removeShapeAnnotation(updated, "r1");
  assert.equal(removed.elements.shape_annotations.length, 1);
  assert.equal(removed.elements.shape_annotations[0].id, "a1");
});

test("pointShape marker and raster vcenter pass through workspace_context", async () => {
  const { useStudioStore } = await server.ssrLoadModule("/src/store/useStudioStore.ts");
  useStudioStore.setState({
    layers: [
      {
        id: "r1",
        path: "/tmp/anom.tif",
        name: "anom.tif",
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
        colormap: "vik",
        vcenter: 0,
        useColormapForExport: true,
        bboxWgs84: null,
        fullBboxWgs84: null,
        fields: [],
      },
      {
        id: "v1",
        path: "/tmp/pts.geojson",
        name: "pts.geojson",
        kind: "vector",
        role: "input",
        visible: true,
        opacity: 1,
        color: "#d64541",
        styleField: null,
        breaks: [],
        palette: [],
        band: 1,
        bandCount: 1,
        colormap: "viridis",
        pointShape: "triangle",
        useStyleForExport: true,
        bboxWgs84: null,
        fullBboxWgs84: null,
        fields: [],
        geometryType: "Point",
      },
    ],
  });
  const ctx = useStudioStore.getState().buildWorkspaceContext();
  assert.equal(ctx.layer_colormaps[0].vcenter, 0);
  assert.equal(ctx.layer_styles[0].marker, "^");
});

test("paper size and DPI edits participate in undo and redo even with identical elements", () => {
  const spec = makeSampleSpec();
  const next = coords.cloneSpec(spec);
  next.canvas.dpi = 600;
  next.canvas.width_mm = 150;
  const history = coords.commitLayoutChange(coords.createLayoutHistory(spec), next);
  assert.equal(history.past.length, 1);
  const prev = coords.undoLayout(history);
  assert.deepEqual(prev.present.canvas, spec.canvas);
  assert.deepEqual(coords.redoLayout(prev).present.canvas, next.canvas);
});

test("drag checks exclude map frames, shapes and hidden items and follow the live position", () => {
  const spec = makeSampleSpec();
  const items = coords.listEditableElements(spec);
  items.push({ ...items[1], key: "shape_annotation:box", kind: "shape_annotation", bbox: spec.elements.legend.bbox });
  assert.deepEqual(coords.findLayoutConflicts(items, "title"), []);
  assert.deepEqual(coords.findLayoutConflicts(items, "title", spec.elements.north_arrow.bbox), []);
  assert.deepEqual(coords.findLayoutConflicts(items, "panel:main"), []);
  assert.deepEqual(coords.findLayoutConflicts(items, "title", spec.elements.legend.bbox).map((item) => item.key), ["legend"]);
  spec.elements.title.bbox = spec.elements.legend.bbox;
  const html = renderToStaticMarkup(createElement(LayoutEditorOverlay, { spec, selectedKey: "title" }));
  assert.match(html, /可能与图例重叠/);
});

test("the first-pass record stays distinct from latest render diagnostics", async () => {
  const { LayoutQuality } = await server.ssrLoadModule("/src/components/LayoutQuality.tsx");
  const html = (figure) => renderToStaticMarkup(createElement(LayoutQuality, { figure, compact: true }));
  assert.match(html({}), /暂无版面质检结果/);
  const report = { status: "applied", changed: ["title"], tokens: 255, model: "test", preview: false, note: "检查图例" };
  const warnings = html({ layout_review: report, layout_diagnostics: { hygiene: {
    text_overlap_warning: true, text_overlaps: ["AAA + BBB"], legend_overlap_warning: true, clipped_text_warning: false
  } } });
  assert.match(warnings, /已调整主标题/);
  assert.match(warnings, /仅摘要 · 255 Token/);
  assert.match(warnings, /2 项需复核/);
  assert.match(warnings, /文字重叠.*AAA .* BBB.*图例遮挡/);
  assert.match(html({ layout_review: { status: "rejected" } }), /未通过复检，已保留原稿/);
});

import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  Highlighter,
  LayoutTemplate,
  Loader2,
  Play,
  Redo2,
  RotateCcw,
  Save,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { api, buildAuthedUrl } from "../api/client";
import { useStudioStore } from "../store/useStudioStore";
import type {
  LayoutBBox,
  LayoutFontFamily,
  LayoutNorthStyle,
  LayoutScaleStyle,
  LayoutSpec,
  LayoutTextAlign,
  LayoutTextBgMode,
  OpenedLayoutProject,
  SavedLayoutItem,
} from "../types/studio";
import {
  FONT_FAMILY_OPTIONS,
  addTextAnnotation,
  commitLayoutChange,
  createLayoutHistory,
  listEditableElements,
  redoLayout,
  removeTextAnnotation,
  restoreInitialElements,
  setElementBbox,
  setElementVisible,
  undoLayout,
  updateTextAnnotation,
  cloneSpec,
  type LayoutElementKey,
  type LayoutHistoryState,
} from "../utils/layoutCoords";
import { LayoutEditorOverlay } from "./LayoutEditorOverlay";

function formatSavedAt(iso: string): string {
  if (!iso) return "未知时间";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", { hour12: false });
}

function basename(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

export function FigureWorkbench({ selectedPath, onSelect }: { selectedPath?: string; onSelect: (path: string) => void }) {
  const { figures, figureAnnotations, addFigureAnnotation, setChatDraft, setRightPaneTab, setToast } = useStudioStore();
  const [comparisonPath, setComparisonPath] = useState("");
  const [inspectOpen, setInspectOpen] = useState(false);
  const [mode, setMode] = useState<"single" | "side" | "swipe">("single");
  const [swipePos, setSwipePos] = useState(50);
  const [zoom, setZoom] = useState(1);
  const [annotating, setAnnotating] = useState(false);
  const [dragBox, setDragBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [pendingBox, setPendingBox] = useState<[number, number, number, number] | null>(null);
  const [noteInput, setNoteInput] = useState("");
  const imgContainerRef = useRef<HTMLDivElement>(null);

  // Layout editor state
  const [layoutEditing, setLayoutEditing] = useState(false);
  const [layoutLoading, setLayoutLoading] = useState(false);
  const [layoutHistory, setLayoutHistory] = useState<LayoutHistoryState | null>(null);
  const [renderedSpec, setRenderedSpec] = useState<LayoutSpec | null>(null);
  const [layoutMeta, setLayoutMeta] = useState<{
    figureDir: string | null;
    layoutSpecPath: string | null;
    projectName: string | null;
    previewPath: string | null;
    scriptMissing: boolean;
    missingInputs: string[];
  } | null>(null);
  const [selectedElementKey, setSelectedElementKey] = useState<LayoutElementKey>("title");
  const [exportPreset, setExportPreset] = useState<"png" | "png_svg">("png");
  const [rerendering, setRerendering] = useState(false);
  const [renderStamp, setRenderStamp] = useState<number>(0);
  const [openedProject, setOpenedProject] = useState<OpenedLayoutProject | null>(null);

  // Save / Open modals
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [savingLayout, setSavingLayout] = useState(false);
  const [openModalOpen, setOpenModalOpen] = useState(false);
  const [savedLayouts, setSavedLayouts] = useState<SavedLayoutItem[]>([]);
  const [loadingSavedLayouts, setLoadingSavedLayouts] = useState(false);
  const [openingLayoutPath, setOpeningLayoutPath] = useState<string | null>(null);

  const current = openedProject
    ? undefined
    : figures.find((fig) => selectedPath && (fig.png_path === selectedPath || fig.svg_path === selectedPath)) ?? figures.at(-1);
  const alternatives = current ? figures.filter((fig) => fig !== current) : [];
  const prevFig = alternatives.find((fig) => fig.directory + "/" + fig.name === comparisonPath) ?? alternatives.at(-1);

  const activePreviewPath = openedProject
    ? layoutMeta?.previewPath || openedProject.preview_path || ""
    : (renderStamp && layoutMeta?.previewPath) || current?.png_path || current?.svg_path || "";
  const figurePath = current?.png_path || current?.svg_path || openedProject?.preview_path || "";

  const canEditCurrentLayout = openedProject
    ? Boolean(layoutHistory)
    : Boolean(current && current.has_layout_spec !== false);

  useEffect(() => {
    setPendingBox(null);
    setDragBox(null);
    setAnnotating(false);
    if (!openedProject) {
      setLayoutEditing(false);
      setLayoutHistory(null);
      setLayoutMeta(null);
    }
  }, [current?.id, current?.png_path, current?.svg_path]);

  // Keyboard shortcuts for Undo / Redo while editing layout
  useEffect(() => {
    if (!layoutEditing) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        setLayoutHistory((prev) => {
          if (!prev) return prev;
          return e.shiftKey ? redoLayout(prev) : undoLayout(prev);
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [layoutEditing]);

  const figureImgUrl = (path: string | null | undefined) =>
    path ? buildAuthedUrl("/api/figures/file", { path, _t: renderStamp || figures.length }) : "";

  const applySpecChange = (nextSpec: LayoutSpec) => {
    setLayoutHistory((prev) => (prev ? commitLayoutChange(prev, nextSpec) : createLayoutHistory(nextSpec)));
  };

  const handleEnterLayoutEdit = async () => {
    if (layoutEditing) {
      setLayoutEditing(false);
      return;
    }
    if (openedProject && layoutHistory) {
      setMode("single");
      setAnnotating(false);
      setPendingBox(null);
      setLayoutEditing(true);
      return;
    }
    if (!current) return;
    if (current.has_layout_spec === false) {
      setToast("该历史图件未生成可编辑布局");
      return;
    }
    setLayoutLoading(true);
    try {
      const info = await api.getFigureLayout({ figure_dir: current.directory });
      setLayoutHistory(createLayoutHistory(info.layout_spec));
      setRenderedSpec(cloneSpec(info.layout_spec));
      setLayoutMeta({
        figureDir: info.figure_dir,
        layoutSpecPath: info.layout_spec_path,
        projectName: current.name,
        previewPath: info.preview_path || current.png_path || current.svg_path,
        scriptMissing: info.script_missing,
        missingInputs: info.missing_inputs || [],
      });
      setSelectedElementKey("title");
      setMode("single");
      setAnnotating(false);
      setPendingBox(null);
      setInspectOpen(false);
      setLayoutEditing(true);
    } catch (err: any) {
      setToast(err?.message || "该历史图件未生成可编辑布局");
    } finally {
      setLayoutLoading(false);
    }
  };

  const handleCommitBbox = (key: LayoutElementKey, bbox: LayoutBBox) => {
    if (!layoutHistory) return;
    applySpecChange(setElementBbox(layoutHistory.present, key, bbox));
  };

  const handleRestoreInitial = () => {
    if (!layoutHistory) return;
    applySpecChange(restoreInitialElements(layoutHistory.present));
    setToast("已恢复 AI 初始布局");
  };

  const handleRerender = async () => {
    if (!layoutHistory || !layoutMeta) return;
    const formats = exportPreset === "png_svg" ? ["png", "svg"] : ["png"];
    setRerendering(true);
    try {
      const res = await api.renderFigureLayout({
        figure_dir: layoutMeta.figureDir || undefined,
        layout_path: layoutMeta.layoutSpecPath || undefined,
        layout_spec: layoutHistory.present,
        formats,
      });
      setLayoutHistory((prev) =>
        prev
          ? { past: prev.past, present: cloneSpec(res.layout_spec), future: [] }
          : createLayoutHistory(res.layout_spec)
      );
      setRenderedSpec(cloneSpec(res.layout_spec));
      const nextPreview = res.files?.png || res.preview_path || layoutMeta.previewPath;
      setLayoutMeta((prev) =>
        prev
          ? {
              ...prev,
              figureDir: res.figure_dir,
              layoutSpecPath: res.layout_spec_path,
              previewPath: nextPreview,
              scriptMissing: false,
            }
          : prev
      );
      if (openedProject) {
        setOpenedProject((prev) =>
          prev
            ? {
                ...prev,
                figure_dir: res.figure_dir,
                layout_spec_path: res.layout_spec_path,
                preview_path: nextPreview,
                layout_spec: res.layout_spec,
              }
            : prev
        );
      }
      setRenderStamp(Date.now());
      const secs = (res.elapsed_ms / 1000).toFixed(1);
      setToast(`布局已重绘 · ${secs}s`);
    } catch (err: any) {
      setToast(err?.message || "布局重绘失败");
    } finally {
      setRerendering(false);
    }
  };

  const openSaveDialog = () => {
    if (!layoutHistory) return;
    setSaveName(layoutMeta?.projectName || current?.name || "map_layout");
    setSaveModalOpen(true);
  };

  const handleSaveLayout = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = saveName.trim();
    if (!trimmed || !layoutHistory) return;
    setSavingLayout(true);
    try {
      const res = await api.saveLayoutProject({
        name: trimmed,
        figure_dir: layoutMeta?.figureDir || current?.directory || undefined,
        layout_path: layoutMeta?.layoutSpecPath || undefined,
        layout_spec: layoutHistory.present,
      });
      setLayoutMeta((prev) =>
        prev
          ? {
              ...prev,
              projectName: res.name,
              scriptMissing: res.script_missing,
              missingInputs: res.missing_inputs || [],
            }
          : prev
      );
      setSaveModalOpen(false);
      setToast(
        res.missing_inputs?.length
          ? `已保存布局「${res.name}」（提示：${res.missing_inputs.length} 个输入文件缺失）`
          : `布局已保存：${res.name}`
      );
    } catch (err: any) {
      setToast(err?.message || "保存布局失败");
    } finally {
      setSavingLayout(false);
    }
  };

  const handleOpenModal = async () => {
    setOpenModalOpen(true);
    setLoadingSavedLayouts(true);
    try {
      const res = await api.listSavedLayouts();
      setSavedLayouts(res.layouts || []);
    } catch (err: any) {
      setToast(err?.message || "获取已保存布局列表失败");
    } finally {
      setLoadingSavedLayouts(false);
    }
  };

  const handlePickSavedLayout = async (item: SavedLayoutItem) => {
    setOpeningLayoutPath(item.path);
    try {
      const opened = await api.openLayoutProject({ layout_path: item.path });
      setOpenedProject(opened);
      setLayoutHistory(createLayoutHistory(opened.layout_spec));
      setRenderedSpec(cloneSpec(opened.layout_spec));
      setLayoutMeta({
        figureDir: opened.figure_dir,
        layoutSpecPath: opened.layout_spec_path,
        projectName: opened.name,
        previewPath: opened.preview_path,
        scriptMissing: opened.script_missing,
        missingInputs: opened.missing_inputs || [],
      });
      setSelectedElementKey("title");
      setMode("single");
      setAnnotating(false);
      setPendingBox(null);
      setInspectOpen(false);
      setLayoutEditing(true);
      setRenderStamp(Date.now());
      setOpenModalOpen(false);
      setToast(
        opened.missing_inputs?.length
          ? `已打开布局「${opened.name}」（注意：${opened.missing_inputs.length} 个输入数据缺失）`
          : `已打开布局「${opened.name}」`
      );
    } catch (err: any) {
      setToast(err?.message || "打开布局工程失败");
    } finally {
      setOpeningLayoutPath(null);
    }
  };

  const startDraw = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!annotating || layoutEditing || !imgContainerRef.current) return;
    const rect = imgContainerRef.current.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    setDragBox({ x0: x, y0: y, x1: x, y1: y });
  };

  const moveDraw = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!dragBox || !imgContainerRef.current) return;
    const rect = imgContainerRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    setDragBox({ ...dragBox, x1: x, y1: y });
  };

  const endDraw = () => {
    if (!dragBox) return;
    const x0 = Math.min(dragBox.x0, dragBox.x1);
    const y0 = Math.min(dragBox.y0, dragBox.y1);
    const x1 = Math.max(dragBox.x0, dragBox.x1);
    const y1 = Math.max(dragBox.y0, dragBox.y1);
    setDragBox(null);
    if (x1 - x0 > 0.02 && y1 - y0 > 0.02) {
      setPendingBox([
        Number(x0.toFixed(3)),
        Number(y0.toFixed(3)),
        Number(x1.toFixed(3)),
        Number(y1.toFixed(3)),
      ]);
      setNoteInput("");
    }
  };

  const submitAnnotation = (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingBox || !noteInput.trim() || !figurePath) return;
    addFigureAnnotation({
      id: `${Date.now()}`,
      figure_path: figurePath,
      norm_bbox: pendingBox,
      note: noteInput.trim(),
    });
    setPendingBox(null);
    setNoteInput("");
    setAnnotating(false);
    setToast("已将图上圈注挂载到对话输入框上方，可直接发送修改");
  };

  const renderModals = () => (
    <>
      {saveModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveLayout}
            className="bg-white border border-[#dfded8] rounded-md shadow-xl w-full max-w-sm p-4 space-y-3 text-xs"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-medium text-[#181817]">保存布局工程</h3>
              <button
                type="button"
                aria-label="关闭保存弹窗"
                onClick={() => setSaveModalOpen(false)}
                className="text-[#86847c] hover:text-[#181817] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-[11px] text-[#575650]">
              将当前版面配置与重绘脚本引用保存至工作区 <code className="font-mono text-[#181817]">.opengis_layouts/</code>，重启软件后仍可打开继续调整。
            </p>
            <div className="space-y-1">
              <label htmlFor="layout-save-name" className="block text-[11px] font-medium text-[#575650]">
                布局名称
              </label>
              <input
                id="layout-save-name"
                autoFocus
                value={saveName}
                onChange={(e) => setSaveName(e.target.value)}
                placeholder="例如：研究区主图_终稿"
                className="w-full h-8 px-2.5 border border-[#dfded8] rounded bg-white text-[#181817] focus:outline-none focus:border-[#b52a24]"
              />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setSaveModalOpen(false)}
                className="px-3 py-1.5 rounded border border-[#dfded8] text-[#575650] hover:bg-[#f4f4f1] cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={!saveName.trim() || savingLayout}
                className="px-3.5 py-1.5 rounded bg-[#b52a24] text-white font-medium disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
              >
                {savingLayout && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                确认保存
              </button>
            </div>
          </form>
        </div>
      )}

      {openModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-4">
          <div className="bg-white border border-[#dfded8] rounded-md shadow-xl w-full max-w-xl max-h-[80vh] flex flex-col text-xs">
            <div className="px-4 py-3 border-b border-[#ecebe6] flex items-center justify-between shrink-0">
              <h3 className="text-sm font-medium text-[#181817]">打开已保存布局</h3>
              <button
                type="button"
                aria-label="关闭打开布局弹窗"
                onClick={() => setOpenModalOpen(false)}
                className="text-[#86847c] hover:text-[#181817] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 overflow-y-auto flex-1 space-y-2">
              {loadingSavedLayouts ? (
                <div className="py-10 flex items-center justify-center gap-2 text-[#575650]">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>正在读取工作区布局列表…</span>
                </div>
              ) : savedLayouts.length === 0 ? (
                <div className="py-10 text-center text-[#86847c] space-y-1">
                  <p className="text-[#575650] font-medium">暂无已保存布局</p>
                  <p>在成图的「编辑布局」模式中点击「保存布局」，下次即可从这里一键恢复。</p>
                </div>
              ) : (
                savedLayouts.map((item) => {
                  const hasMissing = item.missing_inputs.length > 0;
                  const opening = openingLayoutPath === item.path;
                  return (
                    <button
                      key={item.path}
                      type="button"
                      disabled={openingLayoutPath !== null}
                      onClick={() => void handlePickSavedLayout(item)}
                      className="w-full text-left p-2.5 rounded border border-[#dfded8] hover:border-[#b52a24]/60 hover:bg-[#fbfbfa] flex items-center gap-3 transition-colors cursor-pointer disabled:opacity-60"
                    >
                      <div className="w-24 h-16 shrink-0 bg-[#f4f4f1] border border-[#ecebe6] rounded overflow-hidden flex items-center justify-center">
                        {item.preview_path ? (
                          <img
                            src={buildAuthedUrl("/api/figures/file", { path: item.preview_path })}
                            alt={item.name}
                            className="w-full h-full object-contain"
                          />
                        ) : (
                          <LayoutTemplate className="w-5 h-5 text-[#86847c]" />
                        )}
                      </div>
                      <div className="flex-1 min-w-0 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-[#181817] truncate">{item.name}</span>
                          <span className="text-[11px] text-[#86847c] shrink-0 tabular">
                            {formatSavedAt(item.saved_at)}
                          </span>
                        </div>
                        <div className="text-[11px] text-[#86847c] font-mono truncate">{basename(item.path)}</div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {hasMissing && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800 text-[10px]">
                              <AlertTriangle className="w-3 h-3 shrink-0" />
                              缺失 {item.missing_inputs.length} 个输入数据：{item.missing_inputs.map(basename).slice(0, 2).join("、")}
                              {item.missing_inputs.length > 2 ? "…" : ""}
                            </span>
                          )}
                          {item.script_missing && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-50 border border-rose-200 text-rose-700 text-[10px]">
                              缺少重绘脚本 render_source.py
                            </span>
                          )}
                          {opening && (
                            <span className="inline-flex items-center gap-1 text-[10px] text-[#b52a24]">
                              <Loader2 className="w-3 h-3 animate-spin" />
                              正在打开…
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );

  // Empty state when no figures exist AND no persisted layout project is opened
  if (figures.length === 0 && !openedProject) {
    return (
      <div className="h-full flex flex-col items-center justify-center bg-[#f4f4f1] text-[#86847c] text-xs p-6 relative">
        <p className="text-sm font-medium text-[#181817] mb-1">暂无成图</p>
        <p className="mb-4">在对话中提交制图任务，生成后可在这里查看版本、添加批注或微调布局。</p>
        <button
          type="button"
          onClick={() => void handleOpenModal()}
          className="px-3.5 py-1.5 rounded bg-white border border-[#dfded8] text-[#181817] hover:border-[#b52a24] hover:text-[#b52a24] flex items-center gap-1.5 cursor-pointer transition-colors"
        >
          <FolderOpen className="w-3.5 h-3.5" />
          打开已保存布局
        </button>
        {renderModals()}
      </div>
    );
  }

  const hygiene = current?.layout_diagnostics?.hygiene || {};
  const typography = current?.layout_diagnostics?.typography || {};
  const fixHints: string[] = Array.isArray(current?.layout_diagnostics?.fix_hints)
    ? current!.layout_diagnostics!.fix_hints
    : [];
  const hygieneChecks = [
    { label: "无堆叠副标题", warn: Boolean(hygiene.subtitle_detected_warning) },
    { label: "无白底贴片", warn: Boolean(hygiene.callout_box_warning) },
    { label: "无双刻度重叠", warn: Boolean(hygiene.duplicate_axis_ticks_warning) },
    { label: "中国底图合规", warn: Boolean(hygiene.china_standard_map_warning) },
    { label: "饰件无压盖", warn: Boolean(hygiene.chrome_overlap_warning) },
    { label: "组件无拥挤", warn: Boolean(hygiene.component_crowding_warning) },
    { label: "无文字裁切", warn: Boolean(hygiene.clipped_text_warning || hygiene.frame_overflow_warning) },
    { label: "留白均衡", warn: Boolean(current?.layout_diagnostics?.excessive_margin_warning) },
  ];

  const activeSpec = layoutHistory?.present || null;
  const editableElements = activeSpec ? listEditableElements(activeSpec) : [];
  const selectedSummary = editableElements.find((el) => el.key === selectedElementKey) ?? editableElements[0] ?? null;

  const renderElementInspector = () => {
    if (!activeSpec || !layoutHistory) return null;
    const elems = activeSpec.elements;
    const curKey = selectedSummary?.key || "title";
    const curPanel = curKey.startsWith("panel:")
      ? elems.map_panels.find((p) => p.id === curKey.slice("panel:".length))
      : undefined;
    const curPanelTitle = curKey.startsWith("panel_title_inst:")
      ? elems.panel_titles?.find((p) => p.id === curKey.slice("panel_title_inst:".length))
      : undefined;
    const curLegendInst = curKey.startsWith("legend_inst:")
      ? elems.legends?.find((p) => p.id === curKey.slice("legend_inst:".length))
      : undefined;
    const curColorbarInst = curKey.startsWith("colorbar_inst:")
      ? elems.colorbars?.find((p) => p.id === curKey.slice("colorbar_inst:".length))
      : undefined;
    const curScaleInst = curKey.startsWith("scale_bar_inst:")
      ? elems.scale_bars?.find((p) => p.id === curKey.slice("scale_bar_inst:".length))
      : undefined;
    const curNorthInst = curKey.startsWith("north_arrow_inst:")
      ? elems.north_arrows?.find((p) => p.id === curKey.slice("north_arrow_inst:".length))
      : undefined;
    const curTextAnn = curKey.startsWith("text_annotation:")
      ? elems.text_annotations?.find((p) => p.id === curKey.slice("text_annotation:".length))
      : undefined;

    const mirrorFirst = (next: LayoutSpec) => {
      if (next.elements.legends?.length) {
        const f = next.elements.legends[0];
        next.elements.legend = { bbox: f.bbox, title: f.title, fontsize: f.fontsize, visible: f.visible };
      }
      if (next.elements.scale_bars?.length) {
        const f = next.elements.scale_bars[0];
        next.elements.scale_bar = { bbox: f.bbox, style: f.style, visible: f.visible };
      }
      if (next.elements.north_arrows?.length) {
        const f = next.elements.north_arrows[0];
        next.elements.north_arrow = { bbox: f.bbox, style: f.style, visible: f.visible };
      }
    };

    return (
      <aside className="w-72 bg-[#fbfbfa] border-l border-[#ecebe6] p-3 overflow-y-auto space-y-3 text-xs shrink-0">
        <div className="flex items-center justify-between pb-2 border-b border-[#ecebe6]">
          <span className="font-medium text-[#181817]">布局属性</span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="撤销"
              title="撤销 (Ctrl+Z)"
              disabled={layoutHistory.past.length === 0}
              onClick={() => setLayoutHistory((prev) => (prev ? undoLayout(prev) : prev))}
              className="p-1 rounded hover:bg-[#ecebe7] disabled:opacity-35 cursor-pointer"
            >
              <Undo2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              aria-label="重做"
              title="重做 (Ctrl+Shift+Z)"
              disabled={layoutHistory.future.length === 0}
              onClick={() => setLayoutHistory((prev) => (prev ? redoLayout(prev) : prev))}
              className="p-1 rounded hover:bg-[#ecebe7] disabled:opacity-35 cursor-pointer"
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              aria-label="恢复 AI 初始布局"
              title="恢复 AI 初始布局"
              onClick={handleRestoreInitial}
              className="px-1.5 py-0.5 rounded text-[11px] text-[#575650] hover:bg-[#ecebe7] flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              还原
            </button>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            const added = addTextAnnotation(activeSpec);
            applySpecChange(added.spec);
            setSelectedElementKey(added.key);
          }}
          className="w-full h-7 rounded border border-dashed border-[#0f766e] bg-[#eaf5f3]/60 hover:bg-[#eaf5f3] text-[#0f766e] text-[11px] font-medium cursor-pointer"
        >
          + 添加文本框
        </button>

        {(layoutMeta?.scriptMissing || (layoutMeta?.missingInputs?.length ?? 0) > 0) && (
          <div className="p-2 rounded bg-amber-50 border border-amber-200 text-amber-800 text-[11px] space-y-1">
            {layoutMeta?.scriptMissing && <div>未找到 render_source.py，暂无法执行零 LLM 重绘。</div>}
            {(layoutMeta?.missingInputs?.length ?? 0) > 0 && (
              <div>
                缺失 {layoutMeta!.missingInputs.length} 个原始数据：
                {layoutMeta!.missingInputs.map(basename).slice(0, 3).join("、")}
              </div>
            )}
          </div>
        )}

        {/* Element selector list */}
        <div className="space-y-1">
          <div className="text-[11px] font-medium text-[#86847c]">可调元素 ({editableElements.length})</div>
          <div className="max-h-52 overflow-y-auto space-y-1 pr-0.5">
            {editableElements.map((item) => {
              const isSelected = selectedSummary?.key === item.key;
              return (
                <div
                  key={item.key}
                  className={`flex items-center justify-between px-2 py-1 rounded border cursor-pointer transition-colors ${
                    isSelected
                      ? "border-[#b52a24] bg-[#b52a24]/5 text-[#181817] font-medium"
                      : "border-[#ecebe6] bg-white text-[#575650] hover:border-[#dfded8]"
                  }`}
                  onClick={() => setSelectedElementKey(item.key)}
                >
                  <span className={`truncate ${!item.visible ? "line-through text-[#86847c]" : ""}`}>{item.label}</span>
                  <button
                    type="button"
                    aria-label={item.visible ? `隐藏 ${item.label}` : `显示 ${item.label}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      applySpecChange(setElementVisible(activeSpec, item.key, !item.visible));
                    }}
                    className="p-0.5 text-[#575650] hover:text-[#181817] cursor-pointer"
                  >
                    {item.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5 text-[#86847c]" />}
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        {/* Selected element properties */}
        {selectedSummary && (
          <div className="space-y-2.5 pt-2 border-t border-[#ecebe6]">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[#181817]">{selectedSummary.label}</span>
              <label className="flex items-center gap-1.5 text-[11px] text-[#575650] cursor-pointer">
                <input
                  type="checkbox"
                  checked={selectedSummary.visible}
                  onChange={(e) => applySpecChange(setElementVisible(activeSpec, curKey, e.target.checked))}
                  className="accent-[#b52a24]"
                />
                显示
              </label>
            </div>

            {curKey === "title" && (
              <>
                <div className="space-y-1">
                  <label className="block text-[11px] text-[#86847c]">主标题文字</label>
                  <input
                    value={elems.title.text}
                    onChange={(e) => {
                      const next = cloneSpec(activeSpec);
                      next.elements.title.text = e.target.value;
                      applySpecChange(next);
                    }}
                    className="w-full h-7 px-2 border border-[#dfded8] rounded bg-white text-[#181817] focus:outline-none focus:border-[#b52a24]"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#86847c]">字号 (pt)</label>
                    <input
                      type="number"
                      min={6}
                      max={48}
                      step={1}
                      value={elems.title.fontsize}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (!Number.isFinite(v) || v <= 0) return;
                        const next = cloneSpec(activeSpec);
                        next.elements.title.fontsize = v;
                        applySpecChange(next);
                      }}
                      className="w-full h-7 px-2 border border-[#dfded8] rounded bg-white text-[#181817] tabular"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#86847c]">对齐方式</label>
                    <select
                      value={elems.title.ha}
                      onChange={(e) => {
                        const next = cloneSpec(activeSpec);
                        next.elements.title.ha = e.target.value as LayoutTextAlign;
                        applySpecChange(next);
                      }}
                      className="w-full h-7 px-1.5 border border-[#dfded8] rounded bg-white text-[#181817]"
                    >
                      <option value="left">左对齐</option>
                      <option value="center">居中</option>
                      <option value="right">右对齐</option>
                    </select>
                  </div>
                </div>
              </>
            )}

            {curTextAnn && (
              <div className="space-y-2">
                <div className="space-y-1">
                  <label className="block text-[11px] text-[#86847c]">文字内容（支持多行）</label>
                  <textarea
                    rows={3}
                    value={curTextAnn.text}
                    onChange={(e) => {
                      applySpecChange(updateTextAnnotation(activeSpec, curTextAnn.id, { text: e.target.value }));
                    }}
                    className="w-full px-2 py-1 border border-[#dfded8] rounded bg-white text-[#181817] text-xs resize-y"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#86847c]">字体</label>
                    <select
                      value={curTextAnn.font_family}
                      onChange={(e) => {
                        applySpecChange(
                          updateTextAnnotation(activeSpec, curTextAnn.id, {
                            font_family: e.target.value as LayoutFontFamily,
                          })
                        );
                      }}
                      className="w-full h-7 px-1 border border-[#dfded8] rounded bg-white text-[#181817]"
                    >
                      {FONT_FAMILY_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#86847c]">字号 (pt)</label>
                    <input
                      type="number"
                      min={6}
                      max={48}
                      step={0.5}
                      value={curTextAnn.fontsize}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (!Number.isFinite(v) || v <= 0) return;
                        applySpecChange(updateTextAnnotation(activeSpec, curTextAnn.id, { fontsize: v }));
                      }}
                      className="w-full h-7 px-2 border border-[#dfded8] rounded bg-white text-[#181817] tabular"
                    />
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <div className="space-y-1 flex-1">
                    <label className="block text-[11px] text-[#86847c]">颜色</label>
                    <input
                      type="color"
                      value={curTextAnn.color || "#1f2328"}
                      onChange={(e) => {
                        applySpecChange(updateTextAnnotation(activeSpec, curTextAnn.id, { color: e.target.value }));
                      }}
                      className="w-full h-7 p-0.5 border border-[#dfded8] rounded bg-white cursor-pointer"
                    />
                  </div>
                  <div className="space-y-1 pt-4 flex gap-1">
                    <button
                      type="button"
                      aria-pressed={curTextAnn.bold}
                      onClick={() => applySpecChange(updateTextAnnotation(activeSpec, curTextAnn.id, { bold: !curTextAnn.bold }))}
                      className={`w-7 h-7 rounded border text-xs font-bold cursor-pointer ${
                        curTextAnn.bold ? "bg-[#0f766e] text-white border-[#0f766e]" : "bg-white border-[#dfded8] text-[#575650]"
                      }`}
                    >
                      B
                    </button>
                    <button
                      type="button"
                      aria-pressed={curTextAnn.italic}
                      onClick={() => applySpecChange(updateTextAnnotation(activeSpec, curTextAnn.id, { italic: !curTextAnn.italic }))}
                      className={`w-7 h-7 rounded border text-xs italic cursor-pointer ${
                        curTextAnn.italic ? "bg-[#0f766e] text-white border-[#0f766e]" : "bg-white border-[#dfded8] text-[#575650]"
                      }`}
                    >
                      I
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#86847c]">对齐</label>
                    <select
                      value={curTextAnn.align}
                      onChange={(e) => {
                        applySpecChange(updateTextAnnotation(activeSpec, curTextAnn.id, { align: e.target.value as LayoutTextAlign }));
                      }}
                      className="w-full h-7 px-1 border border-[#dfded8] rounded bg-white text-[#181817]"
                    >
                      <option value="left">左对齐</option>
                      <option value="center">居中</option>
                      <option value="right">右对齐</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#86847c]">背景</label>
                    <select
                      value={curTextAnn.bg_mode}
                      onChange={(e) => {
                        applySpecChange(updateTextAnnotation(activeSpec, curTextAnn.id, { bg_mode: e.target.value as LayoutTextBgMode }));
                      }}
                      className="w-full h-7 px-1 border border-[#dfded8] rounded bg-white text-[#181817]"
                    >
                      <option value="none">透明</option>
                      <option value="white_soft">半透明白底</option>
                    </select>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    applySpecChange(removeTextAnnotation(activeSpec, curTextAnn.id));
                    setSelectedElementKey("title");
                  }}
                  className="w-full h-7 rounded border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-[11px] cursor-pointer"
                >
                  删除此文本框
                </button>
              </div>
            )}

            {curPanelTitle && (
              <>
                <div className="space-y-1">
                  <label className="block text-[11px] text-[#86847c]">子图标题文字</label>
                  <input
                    value={curPanelTitle.text}
                    onChange={(e) => {
                      const next = cloneSpec(activeSpec);
                      const target = next.elements.panel_titles?.find((x) => x.id === curPanelTitle.id);
                      if (target) target.text = e.target.value;
                      applySpecChange(next);
                    }}
                    className="w-full h-7 px-2 border border-[#dfded8] rounded bg-white text-[#181817] focus:outline-none focus:border-[#b52a24]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] text-[#86847c]">字号 (pt)</label>
                  <input
                    type="number"
                    min={6}
                    max={48}
                    step={1}
                    value={curPanelTitle.fontsize}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (!Number.isFinite(v) || v <= 0) return;
                      const next = cloneSpec(activeSpec);
                      const target = next.elements.panel_titles?.find((x) => x.id === curPanelTitle.id);
                      if (target) target.fontsize = v;
                      applySpecChange(next);
                    }}
                    className="w-full h-7 px-2 border border-[#dfded8] rounded bg-white text-[#181817] tabular"
                  />
                </div>
              </>
            )}

            {(curKey === "legend" || curLegendInst) && (
              <>
                <div className="space-y-1">
                  <label className="block text-[11px] text-[#86847c]">图例标题</label>
                  <input
                    value={curLegendInst ? curLegendInst.title : elems.legend.title}
                    onChange={(e) => {
                      const next = cloneSpec(activeSpec);
                      if (curLegendInst) {
                        const target = next.elements.legends?.find((x) => x.id === curLegendInst.id);
                        if (target) target.title = e.target.value;
                        mirrorFirst(next);
                      } else {
                        next.elements.legend.title = e.target.value;
                      }
                      applySpecChange(next);
                    }}
                    className="w-full h-7 px-2 border border-[#dfded8] rounded bg-white text-[#181817] focus:outline-none focus:border-[#b52a24]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] text-[#86847c]">字号 (pt)</label>
                  <input
                    type="number"
                    min={6}
                    max={36}
                    step={1}
                    value={curLegendInst ? curLegendInst.fontsize : elems.legend.fontsize}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (!Number.isFinite(v) || v <= 0) return;
                      const next = cloneSpec(activeSpec);
                      if (curLegendInst) {
                        const target = next.elements.legends?.find((x) => x.id === curLegendInst.id);
                        if (target) target.fontsize = v;
                        mirrorFirst(next);
                      } else {
                        next.elements.legend.fontsize = v;
                      }
                      applySpecChange(next);
                    }}
                    className="w-full h-7 px-2 border border-[#dfded8] rounded bg-white text-[#181817] tabular"
                  />
                </div>
              </>
            )}

            {curColorbarInst && (
              <>
                <div className="space-y-1">
                  <label className="block text-[11px] text-[#86847c]">色条标签</label>
                  <input
                    value={curColorbarInst.label_text}
                    onChange={(e) => {
                      const next = cloneSpec(activeSpec);
                      const target = next.elements.colorbars?.find((x) => x.id === curColorbarInst.id);
                      if (target) target.label_text = e.target.value;
                      applySpecChange(next);
                    }}
                    className="w-full h-7 px-2 border border-[#dfded8] rounded bg-white text-[#181817] focus:outline-none focus:border-[#b52a24]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] text-[#86847c]">字号 (pt)</label>
                  <input
                    type="number"
                    min={6}
                    max={36}
                    step={1}
                    value={curColorbarInst.fontsize}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (!Number.isFinite(v) || v <= 0) return;
                      const next = cloneSpec(activeSpec);
                      const target = next.elements.colorbars?.find((x) => x.id === curColorbarInst.id);
                      if (target) target.fontsize = v;
                      applySpecChange(next);
                    }}
                    className="w-full h-7 px-2 border border-[#dfded8] rounded bg-white text-[#181817] tabular"
                  />
                </div>
                <div className="text-[10px] text-[#86847c]">可在画布直接拖拽色条位置或拉伸四角调节粗细</div>
              </>
            )}

            {(curKey === "north_arrow" || curNorthInst) && (
              <div className="space-y-1">
                <label className="block text-[11px] text-[#86847c]">指北针样式</label>
                <select
                  value={curNorthInst ? curNorthInst.style : elems.north_arrow.style}
                  onChange={(e) => {
                    const next = cloneSpec(activeSpec);
                    if (curNorthInst) {
                      const target = next.elements.north_arrows?.find((x) => x.id === curNorthInst.id);
                      if (target) target.style = e.target.value as LayoutNorthStyle;
                      mirrorFirst(next);
                    } else {
                      next.elements.north_arrow.style = e.target.value as LayoutNorthStyle;
                    }
                    applySpecChange(next);
                  }}
                  className="w-full h-7 px-2 border border-[#dfded8] rounded bg-white text-[#181817]"
                >
                  <option value="compass_star">罗盘星</option>
                  <option value="sleek_needle">细针</option>
                  <option value="chevron">斜角箭头</option>
                  <option value="line_arrow">极简线框</option>
                  <option value="none">无</option>
                </select>
              </div>
            )}

            {(curKey === "scale_bar" || curScaleInst) && (
              <div className="space-y-1">
                <label className="block text-[11px] text-[#86847c]">比例尺样式</label>
                <select
                  value={curScaleInst ? curScaleInst.style : elems.scale_bar.style}
                  onChange={(e) => {
                    const next = cloneSpec(activeSpec);
                    if (curScaleInst) {
                      const target = next.elements.scale_bars?.find((x) => x.id === curScaleInst.id);
                      if (target) target.style = e.target.value as LayoutScaleStyle;
                      mirrorFirst(next);
                    } else {
                      next.elements.scale_bar.style = e.target.value as LayoutScaleStyle;
                    }
                    applySpecChange(next);
                  }}
                  className="w-full h-7 px-2 border border-[#dfded8] rounded bg-white text-[#181817]"
                >
                  <option value="cartographic">经典分段</option>
                  <option value="ticked">刻度线</option>
                  <option value="double_box">双层棋盘</option>
                  <option value="none">无</option>
                </select>
              </div>
            )}

            {curPanel && curPanel.crs && (
              <div className="text-[11px] text-[#86847c] font-mono break-all">CRS: {curPanel.crs}</div>
            )}

            {selectedSummary.bbox && (
              <div className="text-[10px] text-[#86847c] font-mono tabular">
                [{selectedSummary.bbox.map((v) => v.toFixed(3)).join(", ")}]
              </div>
            )}
          </div>
        )}

        {/* Rerender & Save controls */}
        <div className="space-y-2 pt-3 border-t border-[#ecebe6]">
          <div className="space-y-1">
            <label htmlFor="layout-export-preset" className="block text-[11px] text-[#86847c]">
              导出模式
            </label>
            <select
              id="layout-export-preset"
              value={exportPreset}
              onChange={(e) => setExportPreset(e.target.value as "png" | "png_svg")}
              className="w-full h-7 px-2 border border-[#dfded8] rounded bg-white text-[#181817]"
            >
              <option value="png">快速预览 PNG</option>
              <option value="png_svg">正式导出 PNG + SVG</option>
            </select>
          </div>

          <button
            type="button"
            disabled={rerendering || Boolean(layoutMeta?.scriptMissing)}
            onClick={() => void handleRerender()}
            className="w-full h-8 rounded bg-[#b52a24] hover:bg-[#9c231e] text-white font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {rerendering ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
            {rerendering ? "重绘中…" : "应用重绘"}
          </button>

          <button
            type="button"
            onClick={openSaveDialog}
            className="w-full h-8 rounded border border-[#dfded8] bg-white hover:bg-[#f4f4f1] text-[#181817] font-medium flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            保存布局
          </button>
        </div>
      </aside>
    );
  };

  return (
    <div className="h-full flex flex-col bg-[#f4f4f1]">
      {/* Swiss Figure Toolbar */}
      <div className="h-[42px] bg-[#fbfbfa] border-b border-[#ecebe6] px-5 flex items-center justify-between gap-4 shrink-0 text-xs">
        <div className="flex items-center gap-4 overflow-x-auto">
          {openedProject && (
            <div className="py-1 shrink-0 text-[#181817] font-medium border-b-2 border-[#b52a24] flex items-center gap-1.5">
              <LayoutTemplate className="w-3.5 h-3.5 text-[#b52a24]" />
              <span>{openedProject.name}</span>
              <button
                type="button"
                aria-label="关闭已打开布局"
                onClick={() => {
                  setOpenedProject(null);
                  setLayoutEditing(false);
                  setLayoutHistory(null);
                  setLayoutMeta(null);
                }}
                className="ml-1 text-[#86847c] hover:text-[#181817] cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}
          {figures.map((fig) => (
            <button
              key={fig.id}
              onClick={() => {
                setOpenedProject(null);
                onSelect(fig.png_path || fig.svg_path || "");
              }}
              className={`py-1 shrink-0 cursor-pointer transition-colors ${
                !openedProject && fig === current
                  ? "text-[#181817] font-medium border-b-2 border-[#b52a24]"
                  : "text-[#86847c] hover:text-[#181817]"
              }`}
            >
              v{fig.version} · {fig.name}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={!canEditCurrentLayout || layoutLoading}
            title={!canEditCurrentLayout ? "该历史图件未生成可编辑布局" : "编辑地图布局"}
            onClick={() => void handleEnterLayoutEdit()}
            className={`px-2.5 py-1 rounded flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${
              layoutEditing
                ? "bg-[#b52a24] text-white"
                : "text-[#181817] hover:bg-[#ecebe7]"
            }`}
          >
            {layoutLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LayoutTemplate className="w-3.5 h-3.5" />}
            {layoutEditing ? "退出布局编辑" : "编辑布局"}
          </button>

          <button
            type="button"
            onClick={() => void handleOpenModal()}
            className="px-2 py-1 rounded flex items-center gap-1 text-[#575650] hover:bg-[#ecebe7] cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            打开布局
          </button>

          <button
            onClick={() => {
              setMode("single");
              setLayoutEditing(false);
              setAnnotating((v) => !v);
            }}
            disabled={Boolean(openedProject)}
            className={`px-2.5 py-1 rounded flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${
              annotating
                ? "bg-[#b52a24] text-white"
                : "text-[#181817] hover:bg-[#ecebe7]"
            }`}
          >
            <Highlighter className="w-3.5 h-3.5" />
            {annotating ? "拖拽画框中…" : "圈注修改"}
          </button>

          {figures.length > 1 && !openedProject && (
            <select
              aria-label="版本对比"
              value={mode}
              onChange={(event) => {
                const value = event.target.value;
                if (value === "single" || value === "side" || value === "swipe") {
                  setMode(value);
                  setAnnotating(false);
                  setPendingBox(null);
                  if (value !== "single") setLayoutEditing(false);
                }
              }}
              className="h-7 px-2 rounded border border-[#dfded8] bg-white text-[#575650] text-xs"
            >
              <option value="single">单图</option>
              <option value="side">并排对比</option>
              <option value="swipe">卷帘对比</option>
            </select>
          )}

          {mode !== "single" && prevFig && (
            <select
              aria-label="对照版本"
              value={prevFig.directory + "/" + prevFig.name}
              onChange={(event) => setComparisonPath(event.target.value)}
              className="h-7 px-2 rounded border border-[#dfded8] bg-white text-[#575650] text-xs"
            >
              {alternatives.map((fig) => (
                <option key={fig.directory + "/" + fig.name} value={fig.directory + "/" + fig.name}>
                  对照 v{fig.version}
                </option>
              ))}
            </select>
          )}

          {current && !layoutEditing && (
            <button
              aria-expanded={inspectOpen}
              onClick={() => setInspectOpen(!inspectOpen)}
              className={`px-2 py-1 rounded cursor-pointer ${inspectOpen ? "bg-[#e6e5df] text-[#181817] font-medium" : "text-[#575650] hover:bg-[#ecebe7]"}`}
            >
              图件详情
            </button>
          )}

          <div className="flex items-center gap-1 text-[#575650]">
            <button aria-label="缩小成图" onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))} className="p-1 rounded hover:bg-[#ecebe7] cursor-pointer">
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="text-xs w-10 text-center tabular">{Math.round(zoom * 100)}%</span>
            <button aria-label="放大成图" onClick={() => setZoom((z) => Math.min(3, z + 0.25))} className="p-1 rounded hover:bg-[#ecebe7] cursor-pointer">
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      <div className="figure-body flex-1 flex min-h-0">
        {/* Main viewport */}
        <div className="flex-1 overflow-auto p-9 flex items-center justify-center relative">
          {mode === "single" && (current || openedProject) && (
            <div
              style={{ transform: `scale(${zoom})`, transformOrigin: "center" }}
              className="bg-white p-3 border border-[#dfded8] inline-block transition-transform"
            >
              <div
                ref={imgContainerRef}
                onMouseDown={startDraw}
                onMouseMove={moveDraw}
                onMouseUp={endDraw}
                className={`relative inline-block leading-none ${annotating && !layoutEditing ? "cursor-crosshair" : ""}`}
              >
                {activePreviewPath ? (
                  <img
                    src={figureImgUrl(activePreviewPath)}
                    alt={openedProject?.name || current?.name || "map"}
                    className="max-h-[75vh] max-w-full block select-none"
                    draggable={false}
                  />
                ) : (
                  <div className="w-[560px] h-[380px] flex items-center justify-center bg-[#f4f4f1] text-xs text-[#86847c]">
                    暂无预览图
                  </div>
                )}

                {/* Layout editor interactive overlay */}
                {layoutEditing && activeSpec && (
                  <LayoutEditorOverlay
                    spec={activeSpec}
                    renderedSpec={renderedSpec}
                    previewUrl={figureImgUrl(activePreviewPath)}
                    selectedKey={selectedElementKey}
                    onSelect={setSelectedElementKey}
                    onCommitBbox={handleCommitBbox}
                  />
                )}

                {/* Saved red-box annotations */}
                {!layoutEditing &&
                  figureAnnotations
                    .filter((ann) => ann.figure_path === figurePath)
                    .map((ann) => {
                      const [x0, y0, x1, y1] = ann.norm_bbox;
                      return (
                        <div
                          key={ann.id}
                          style={{
                            left: `${x0 * 100}%`,
                            top: `${y0 * 100}%`,
                            width: `${(x1 - x0) * 100}%`,
                            height: `${(y1 - y0) * 100}%`,
                          }}
                          className="absolute border-2 border-rose-500 bg-rose-500/15 pointer-events-none"
                        >
                          <span className="bg-rose-600 text-white text-[10px] px-1 py-0.5 rounded-br">{ann.note}</span>
                        </div>
                      );
                    })}

                {/* Active drag box for annotation */}
                {dragBox && (
                  <div
                    style={{
                      left: `${Math.min(dragBox.x0, dragBox.x1) * 100}%`,
                      top: `${Math.min(dragBox.y0, dragBox.y1) * 100}%`,
                      width: `${Math.abs(dragBox.x1 - dragBox.x0) * 100}%`,
                      height: `${Math.abs(dragBox.y1 - dragBox.y0) * 100}%`,
                    }}
                    className="absolute border-2 border-dashed border-rose-500 bg-rose-400/20 pointer-events-none"
                  />
                )}
              </div>
            </div>
          )}

          {mode === "side" && current && prevFig && (
            <div className="grid grid-cols-2 gap-4 w-full h-full items-center">
              <div className="bg-white p-2 rounded shadow flex flex-col items-center">
                <span className="text-xs text-slate-500 mb-1">对照 v{prevFig.version}</span>
                <img src={figureImgUrl(prevFig.png_path || prevFig.svg_path)} className="max-h-[68vh] object-contain" />
              </div>
              <div className="bg-white p-2 rounded shadow flex flex-col items-center">
                <span className="text-xs font-medium text-sky-700 mb-1">当前 v{current.version}</span>
                <img src={figureImgUrl(current.png_path || current.svg_path)} className="max-h-[68vh] object-contain" />
              </div>
            </div>
          )}

          {mode === "swipe" && current && prevFig && (
            <div className="relative bg-white shadow-lg inline-block overflow-hidden">
              <img src={figureImgUrl(current.png_path || current.svg_path)} className="max-h-[75vh] block select-none" />
              <div
                style={{ width: `${swipePos}%` }}
                className="absolute inset-y-0 left-0 overflow-hidden border-r-2 border-sky-500"
              >
                <img src={figureImgUrl(prevFig.png_path || prevFig.svg_path)} className="max-h-[75vh] max-w-none block select-none" />
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={swipePos}
                onChange={(e) => setSwipePos(Number(e.target.value))}
                className="absolute bottom-3 left-4 right-4 z-10 accent-sky-600"
              />
            </div>
          )}

          {pendingBox && (
            <form
              onSubmit={submitAnnotation}
              className="absolute bottom-5 left-1/2 -translate-x-1/2 bg-white shadow-2xl border border-slate-200 rounded-xl p-3 w-96 max-w-[95%] space-y-2 z-20"
            >
              <div className="text-xs font-semibold text-rose-700">添加局部修改批注 [{pendingBox.join(", ")}]</div>
              <input
                autoFocus
                value={noteInput}
                onChange={(e) => setNoteInput(e.target.value)}
                placeholder="例如：苏州无锡注记重叠，将次级标注微移并减字号"
                className="w-full border border-slate-300 rounded px-2.5 py-1.5 text-xs focus:outline-none focus:border-rose-500"
              />
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setPendingBox(null)} className="px-2.5 py-1 text-xs border rounded">
                  取消
                </button>
                <button type="submit" className="px-3 py-1 text-xs rounded bg-rose-600 text-white">
                  挂载批注
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Right sidebar: Layout inspector OR Figure details */}
        {layoutEditing && renderElementInspector()}

        {!layoutEditing && current && inspectOpen && (
          <aside className="w-64 bg-white border-l border-slate-200 p-3 overflow-y-auto space-y-4 text-xs shrink-0">
            <div>
              <h4 className="font-semibold text-slate-800 mb-2">版面卫生 5 项质检</h4>
              <div className="space-y-1.5">
                {hygieneChecks.map((chk) => (
                  <div key={chk.label} className="flex items-center gap-1.5">
                    {chk.warn ? (
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                    ) : (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                    )}
                    <span className={chk.warn ? "text-amber-700 font-medium" : "text-slate-600"}>{chk.label}</span>
                  </div>
                ))}
              </div>
              {typography.font_sizes_pt?.length > 0 && (
                <div className="mt-2 text-[11px] text-slate-500">
                  字号层级：{typography.font_sizes_pt.join(" / ")} pt
                </div>
              )}
            </div>

            {fixHints.length > 0 && (
              <div className="space-y-1.5">
                <h4 className="font-semibold text-amber-800">修复建议 ({fixHints.length})</h4>
                {fixHints.map((hint, i) => (
                  <div key={i} className="p-2 rounded bg-amber-50 border border-amber-200 space-y-1">
                    <div className="text-[11px] text-amber-900 leading-snug">{hint}</div>
                    <button
                      onClick={() => {
                        setChatDraft(`请修复图 ${current.name}：${hint}`);
                        setRightPaneTab("chat");
                      }}
                      className="px-2.5 py-0.5 rounded bg-[#b52a24] text-white text-[11px]"
                    >
                      填入修复
                    </button>
                  </div>
                ))}
              </div>
            )}

            {current.svg_layers?.length > 0 && (
              <div>
                <h4 className="font-semibold text-slate-800 mb-1.5">SVG 语义图层 ({current.svg_layers.length})</h4>
                <div className="max-h-44 overflow-y-auto space-y-1">
                  {current.svg_layers.map((lyr) => (
                    <div key={lyr.id} className="flex items-center justify-between px-2 py-1 rounded bg-slate-50 font-mono text-[11px]">
                      <span className={lyr.semantic ? "text-sky-700 font-medium" : "text-slate-500"}>{lyr.id}</span>
                      <span className="text-slate-400">{lyr.child_count}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-1.5 pt-2 border-t border-slate-200">
              <button
                onClick={() => void api.revealOrOpen(current.png_path || current.svg_path || "", "reveal")}
                className="w-full py-1.5 px-2.5 rounded border border-slate-300 hover:bg-slate-50 flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" /> 在资源管理器中显示
              </button>
              {current.svg_path && (
                <button
                  onClick={() => void api.revealOrOpen(current.svg_path!, "open")}
                  className="w-full py-1.5 px-2.5 rounded bg-sky-50 border border-sky-200 text-sky-700 hover:bg-sky-100 flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <ExternalLink className="w-3.5 h-3.5" /> 外部软件精修 SVG
                </button>
              )}
            </div>
          </aside>
        )}
      </div>

      {renderModals()}
    </div>
  );
}

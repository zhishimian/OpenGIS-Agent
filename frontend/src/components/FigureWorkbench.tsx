import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  AlertTriangle,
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
import { LayoutQuality } from "./LayoutQuality";
import { api, buildAuthedUrl } from "../api/client";
import { useStudioStore } from "../store/useStudioStore";
import type {
  FigureItem,
  LayoutArrowDirection,
  LayoutArrowHeadStyle,
  LayoutBBox,
  LayoutCanvasPreset,
  LayoutFontFamily,
  LayoutLineStyle,
  LayoutNorthStyle,
  LayoutScaleStyle,
  LayoutSpec,
  LayoutTextAlign,
  LayoutTextBgMode,
  LayoutTickSides,
  OpenedLayoutProject,
  SavedLayoutItem,
  LayoutRevision,
} from "../types/studio";
import {
  CANVAS_PRESETS,
  FONT_FAMILY_OPTIONS,
  addShapeAnnotation,
  addTextAnnotation,
  commitLayoutChange,
  createLayoutHistory,
  listEditableElements,
  nudgeElementBbox,
  redoLayout,
  removeShapeAnnotation,
  removeTextAnnotation,
  restoreInitialElements,
  setElementBbox,
  setElementVisible,
  undoLayout,
  updateShapeAnnotation,
  updateTextAnnotation,
  cloneSpec,
  type LayoutElementKey,
  type LayoutHistoryState,
} from "../utils/layoutCoords";
import { NORTH_STYLE_OPTIONS, SCALE_STYLE_OPTIONS } from "../utils/cartographyOptions";
import {
  CONTINUOUS_RASTER_RAMPS,
  DISCRETE_RASTER_RAMPS,
  getContinuousCss,
  getDiscreteColors,
  stripCmapReverse,
} from "../utils/rasterPalettes";
import { LayoutEditorOverlay } from "./LayoutEditorOverlay";

function displayPath(item?: FigureItem) {
  if (!item) return "";
  if (item.png_path && (!item.current_formats || item.current_formats.includes("png"))) return item.png_path;
  if (item.svg_path && (!item.current_formats || item.current_formats.includes("svg"))) return item.svg_path;
  return item.preview_path || "";
}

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

export function FigureWorkbench({ selectedPath, onSelect, visible = true, autoEditPath }: {
  visible?: boolean; selectedPath?: string; onSelect: (path: string) => void; autoEditPath?: string;
}) {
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
  const [revisions, setRevisions] = useState<LayoutRevision[]>([]);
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
  const [exportFormats, setExportFormats] = useState<string[]>(["png", "svg"]);
  const exportPreset = [...exportFormats].sort().join("_");
  const [pageSetupOpen, setPageSetupOpen] = useState(false);
  const [panelCmapOpen, setPanelCmapOpen] = useState(false);
  const [lastExportFiles, setLastExportFiles] = useState<Record<string, string>>({});
  const [newLabelFrom, setNewLabelFrom] = useState("");
  const [newLabelTo, setNewLabelTo] = useState("");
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
    : (renderStamp && layoutMeta?.previewPath) || displayPath(current);
  const figurePath = displayPath(current) || openedProject?.preview_path || "";

  const canEditCurrentLayout = openedProject
    ? Boolean(layoutHistory)
    : Boolean(current && current.has_layout_spec !== false);

  const figureRevision = useRef(0);
  const openRevision = useRef(0);
  useLayoutEffect(() => {
    if (selectedPath) setOpenedProject(null);
  }, [selectedPath]);
  useLayoutEffect(() => {
    setLayoutLoading(false);
    setRerendering(false);
    setSavingLayout(false);
    setSaveModalOpen(false);
    setOpeningLayoutPath(null);
    setLoadingSavedLayouts(false);
    setOpenModalOpen(false);
    setLastExportFiles({});
    setPendingBox(null);
    setDragBox(null);
    setAnnotating(false);
    if (!openedProject) {
      setRevisions([]);
      setRenderedSpec(null);
      setRenderStamp(0);
      setLayoutEditing(false);
      setLayoutHistory(null);
      setLayoutMeta(null);
    }
    return () => { ++figureRevision.current; ++openRevision.current; };
  }, [current?.id, current?.directory, current?.png_path, current?.svg_path, openedProject?.name]);

  // Keyboard shortcuts for Undo / Redo / Nudge / Delete while editing layout
  useEffect(() => {
    if (!layoutEditing || !visible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        setLayoutHistory((prev) => {
          if (!prev) return prev;
          return e.shiftKey ? redoLayout(prev) : undoLayout(prev);
        });
        return;
      }
      if (!selectedElementKey || !layoutHistory) return;
      const step = e.shiftKey ? 0.01 : 0.002;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        applySpecChange(nudgeElementBbox(layoutHistory.present, selectedElementKey, -step, 0));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        applySpecChange(nudgeElementBbox(layoutHistory.present, selectedElementKey, step, 0));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        applySpecChange(nudgeElementBbox(layoutHistory.present, selectedElementKey, 0, -step));
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        applySpecChange(nudgeElementBbox(layoutHistory.present, selectedElementKey, 0, step));
      } else if (e.key === "Delete" || e.key === "Backspace") {
        if (selectedElementKey.startsWith("text_annotation:")) {
          e.preventDefault();
          applySpecChange(removeTextAnnotation(layoutHistory.present, selectedElementKey.slice("text_annotation:".length)));
          setSelectedElementKey("title");
        } else if (selectedElementKey.startsWith("shape_annotation:")) {
          e.preventDefault();
          applySpecChange(removeShapeAnnotation(layoutHistory.present, selectedElementKey.slice("shape_annotation:".length)));
          setSelectedElementKey("title");
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visible, layoutEditing, selectedElementKey, layoutHistory]);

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
    if (layoutHistory && layoutMeta) {
      setMode("single");
      setAnnotating(false);
      setPendingBox(null);
      setLayoutEditing(true);
      return;
    }
    await loadCurrentLayout();
  };

  const loadCurrentLayout = async () => {
    if (!current) return;
    if (current.has_layout_spec === false) {
      setToast("该历史图件未生成可编辑布局");
      return;
    }
    const revision = figureRevision.current;
    setLayoutLoading(true);
    try {
      const info = await api.getFigureLayout({ figure_dir: current.directory });
      if (revision !== figureRevision.current) return;
      setRevisions(info.revisions ?? []);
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
      if (revision === figureRevision.current) setToast(err?.message || "该历史图件未生成可编辑布局");
    } finally {
      if (revision === figureRevision.current) setLayoutLoading(false);
    }
  };

  useEffect(() => {
    if (!visible || !autoEditPath || current?.png_path !== autoEditPath) return;
    setZoom(1);
    void loadCurrentLayout();
  }, [visible, autoEditPath, current?.png_path]);

  const handleCommitBbox = (key: LayoutElementKey, bbox: LayoutBBox) => {
    if (!layoutHistory) return;
    applySpecChange(setElementBbox(layoutHistory.present, key, bbox));
  };

  const handleRestoreInitial = () => {
    if (!layoutHistory) return;
    applySpecChange(restoreInitialElements(layoutHistory.present));
    setToast("已恢复初始布局");
  };

  const handleRerender = async () => {
    if (!layoutHistory || !layoutMeta) return;
    const formats = exportFormats;
    const revision = figureRevision.current;
    setRerendering(true);
    try {
      const res = await api.renderFigureLayout({
        figure_dir: layoutMeta.figureDir || undefined,
        layout_path: layoutMeta.layoutSpecPath || undefined,
        layout_spec: layoutHistory.present,
        formats,
      });
      if (revision !== figureRevision.current) return;
      setRevisions(res.revisions ?? []);
      setLastExportFiles(res.files || {});
      useStudioStore.setState((state) => ({ figures: state.figures.map((item) => item.directory === res.figure_dir
        ? { ...item, layout_diagnostics: res.manifest?.layout_diagnostics, figure_meta: res.manifest?.figure,
            warnings: res.manifest?.warnings ?? [], preview_path: res.preview_path,
            current_formats: Object.keys(res.files), svg_layers: res.svg_layers ?? [] }
        : item) }));
      setLayoutHistory((prev) => prev === layoutHistory
        ? { ...prev, present: cloneSpec(res.layout_spec) } : prev);
      setRenderedSpec(cloneSpec(res.layout_spec));
      const nextPreview = res.files?.png || res.files?.svg || res.preview_path || layoutMeta.previewPath;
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
      if (revision === figureRevision.current) setToast(err?.message || "布局重绘失败");
    } finally {
      if (revision === figureRevision.current) setRerendering(false);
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
    const revision = figureRevision.current;
    setSavingLayout(true);
    try {
      const res = await api.saveLayoutProject({
        name: trimmed,
        figure_dir: layoutMeta?.figureDir || current?.directory || undefined,
        layout_path: layoutMeta?.layoutSpecPath || undefined,
        layout_spec: layoutHistory.present,
      });
      if (revision !== figureRevision.current) return;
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
      if (revision === figureRevision.current) setToast(err?.message || "保存布局失败");
    } finally {
      if (revision === figureRevision.current) setSavingLayout(false);
    }
  };

  const handleOpenModal = async () => {
    const revision = ++openRevision.current;
    setOpenModalOpen(true);
    setLoadingSavedLayouts(true);
    try {
      const res = await api.listSavedLayouts();
      if (revision !== openRevision.current) return;
      setSavedLayouts(res.layouts || []);
    } catch (err: any) {
      if (revision === openRevision.current) setToast(err?.message || "获取已保存布局列表失败");
    } finally {
      if (revision === openRevision.current) setLoadingSavedLayouts(false);
    }
  };

  const handlePickSavedLayout = async (item: SavedLayoutItem) => {
    const revision = ++openRevision.current;
    setOpeningLayoutPath(item.path);
    try {
      const opened = await api.openLayoutProject({ layout_path: item.path });
      if (revision !== openRevision.current) return;
      ++figureRevision.current;
      setLastExportFiles({});
      setOpenedProject(opened);
      setRevisions(opened.revisions ?? []);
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
      if (revision === openRevision.current) setToast(err?.message || "打开布局工程失败");
    } finally {
      if (revision === openRevision.current) setOpeningLayoutPath(null);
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
                onClick={() => {
                  ++openRevision.current;
                  setOpeningLayoutPath(null);
                  setOpenModalOpen(false);
                }}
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

  if (!visible) return null;

  // Empty state when no figures exist AND no persisted layout project is opened
  if (figures.length === 0 && !openedProject) {
    return (
      <div className="h-full flex flex-col items-center justify-center bg-[#f4f4f1] text-[#86847c] text-xs p-6 relative">
        <p className="text-sm font-medium text-[#181817] mb-1">暂无成图</p>
        <p className="mb-4">从「辅助出图」本地出图或交给 Agent，完成后可在这里调整版面。</p>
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

  const fixHints: string[] = Array.isArray(current?.layout_diagnostics?.fix_hints)
    ? current!.layout_diagnostics!.fix_hints
    : [];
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
    const curShapeAnn = curKey.startsWith("shape_annotation:")
      ? elems.shape_annotations?.find((p) => p.id === curKey.slice("shape_annotation:".length))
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
      <aside className="w-72 bg-[#fbfbfa] border-l border-[#ecebe6] flex flex-col text-xs shrink-0 overflow-hidden">
        <div className="flex-1 overflow-y-auto p-3 space-y-3">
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
              aria-label="恢复初始布局"
              title="恢复初始布局"
              onClick={handleRestoreInitial}
              className="px-1.5 py-0.5 rounded text-[11px] text-[#575650] hover:bg-[#ecebe7] flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              还原
            </button>
          </div>
        </div>

        {current && <LayoutQuality figure={current} compact />}
        <div className="space-y-1 text-[11px] text-[#575650]">
          <div className="flex justify-between gap-1">
            <span>本地重绘 · 0 Token</span>
            <span>{JSON.stringify(activeSpec) === JSON.stringify(renderedSpec) ? "已同步" : "有改动待重绘"}</span>
          </div>
          {revisions.length > 0 && <select aria-label="回溯版面" value="" disabled={rerendering}
            className="w-full truncate h-7 px-1 rounded border border-[#dfded8] bg-white"
            onChange={(event) => {
              if (!event.target.value) return;
              const previous = revisions[Number(event.target.value)];
              if (!previous) return;
              applySpecChange(cloneSpec({ ...activeSpec, canvas: previous.canvas, elements: previous.elements }));
              setSelectedElementKey("title");
              setToast("已载入历史版面，可撤销。点击「应用重绘」更新成图。");
            }}>
            <option value="">回溯版面 · 最近 {revisions.length} 版</option>
            {revisions.map((rev, index) => <option key={index} value={index}>
              {index + 1} · {formatSavedAt(rev.saved_at)} · {rev.elements.title?.text || "无标题"} · {rev.canvas.dpi} DPI
            </option>)}
          </select>}
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          <button
            type="button"
            onClick={() => {
              const added = addTextAnnotation(activeSpec);
              applySpecChange(added.spec);
              setSelectedElementKey(added.key);
            }}
            className="h-7 rounded border border-dashed border-[#0f766e] bg-[#eaf5f3]/60 hover:bg-[#eaf5f3] text-[#0f766e] text-[10.5px] font-medium cursor-pointer"
          >
            + 文本框
          </button>
          <button
            type="button"
            onClick={() => {
              const added = addShapeAnnotation(activeSpec, "rect");
              applySpecChange(added.spec);
              setSelectedElementKey(added.key);
            }}
            className="h-7 rounded border border-dashed border-[#d64541] bg-rose-50/70 hover:bg-rose-50 text-[#d64541] text-[10.5px] font-medium cursor-pointer"
          >
            + 高亮框
          </button>
          <button
            type="button"
            onClick={() => {
              const added = addShapeAnnotation(activeSpec, "arrow");
              applySpecChange(added.spec);
              setSelectedElementKey(added.key);
            }}
            className="h-7 rounded border border-dashed border-[#d64541] bg-rose-50/70 hover:bg-rose-50 text-[#d64541] text-[10.5px] font-medium cursor-pointer"
          >
            + 箭头
          </button>
        </div>

        {/* Collapsible Page Setup & Export (default collapsed) */}
        <div className="rounded border border-[#dfded8] bg-white overflow-hidden">
          <button
            type="button"
            aria-expanded={pageSetupOpen}
            onClick={() => setPageSetupOpen((v) => !v)}
            className="w-full px-2.5 py-1.5 flex items-center justify-between text-[11px] font-medium text-[#181817] hover:bg-[#f4f4f1] cursor-pointer"
          >
            <span>画布尺寸与导出</span>
            <span className="text-[10px] text-[#86847c]">{pageSetupOpen ? "收起 ▴" : `${activeSpec.canvas.width_mm}×${activeSpec.canvas.height_mm}mm ▾`}</span>
          </button>
          {pageSetupOpen && (
            <div className="p-2.5 border-t border-[#ecebe6] space-y-2 text-[11px]">
              <div className="space-y-1">
                <label className="block text-[#86847c]">期刊 / 纸张预设</label>
                <select
                  aria-label="画布预设"
                  value={activeSpec.canvas.preset || "custom"}
                  onChange={(e) => {
                    const pid = e.target.value as LayoutCanvasPreset;
                    const preset = CANVAS_PRESETS.find((p) => p.id === pid);
                    const next = cloneSpec(activeSpec);
                    next.canvas.preset = pid;
                    if (preset?.width_mm) {
                      const ratio = activeSpec.canvas.height_mm / Math.max(1, activeSpec.canvas.width_mm);
                      next.canvas.width_mm = preset.width_mm;
                      next.canvas.height_mm = preset.keepAspect
                        ? Number((preset.width_mm * ratio).toFixed(1))
                        : (preset.height_mm ?? next.canvas.height_mm);
                    }
                    applySpecChange(next);
                  }}
                  className="w-full h-7 px-1.5 border border-[#dfded8] rounded bg-white text-[#181817]"
                >
                  {CANVAS_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <div className="space-y-0.5">
                  <label className="block text-[#86847c]">宽 (mm)</label>
                  <input
                    type="number"
                    min={40}
                    max={600}
                    step={0.5}
                    value={activeSpec.canvas.width_mm}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (!Number.isFinite(v) || v <= 0) return;
                      const next = cloneSpec(activeSpec);
                      next.canvas.width_mm = v;
                      next.canvas.preset = "custom";
                      applySpecChange(next);
                    }}
                    className="w-full h-7 px-1.5 border border-[#dfded8] rounded tabular"
                  />
                </div>
                <div className="space-y-0.5">
                  <label className="block text-[#86847c]">高 (mm)</label>
                  <input
                    type="number"
                    min={40}
                    max={600}
                    step={0.5}
                    value={activeSpec.canvas.height_mm}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (!Number.isFinite(v) || v <= 0) return;
                      const next = cloneSpec(activeSpec);
                      next.canvas.height_mm = v;
                      next.canvas.preset = "custom";
                      applySpecChange(next);
                    }}
                    className="w-full h-7 px-1.5 border border-[#dfded8] rounded tabular"
                  />
                </div>
              </div>
              <div className="space-y-1">
                <label className="block text-[#86847c]">分辨率 (DPI)</label>
                <select
                  aria-label="导出 DPI"
                  value={activeSpec.canvas.dpi}
                  onChange={(e) => {
                    const next = cloneSpec(activeSpec);
                    next.canvas.dpi = Number(e.target.value);
                    applySpecChange(next);
                  }}
                  className="w-full h-7 px-1.5 border border-[#dfded8] rounded bg-white"
                >
                  <option value={150}>150 DPI（快速预览）</option>
                  <option value={300}>300 DPI（期刊标准）</option>
                  <option value={600}>600 DPI（高清印刷）</option>
                </select>
              </div>
              <div className="space-y-1">
                <span className="block text-[#86847c]">导出格式</span>
                <div className="flex flex-wrap gap-2">
                  {(["png", "svg", "pdf", "tiff"] as const).map((fmt) => {
                    const checked = exportFormats.includes(fmt);
                    return (
                      <label key={fmt} className="inline-flex items-center gap-1 cursor-pointer uppercase">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            setExportFormats((prev) =>
                              e.target.checked
                                ? [...new Set([...prev, fmt])]
                                : prev.length > 1
                                  ? prev.filter((x) => x !== fmt)
                                  : prev
                            );
                          }}
                          className="accent-[#b52a24]"
                        />
                        {fmt}
                      </label>
                    );
                  })}
                </div>
              </div>
              {Object.keys(lastExportFiles).length > 0 && (
                <div className="pt-1 border-t border-[#ecebe6] flex flex-wrap gap-1.5">
                  {Object.entries(lastExportFiles).map(([fmt, fpath]) => (
                    <a
                      key={fmt}
                      href={buildAuthedUrl("/api/figures/file", { path: fpath })}
                      download={`map.${fmt}`}
                      className="px-1.5 py-0.5 rounded bg-[#f4f4f1] hover:bg-[#e6e5df] text-[#181817] uppercase text-[10px]"
                    >
                      下载 {fmt}
                    </a>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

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
                    aria-label="主标题文字"
                    value={elems.title.text}
                    onChange={(e) => {
                      const next = cloneSpec(activeSpec);
                      next.elements.title.text = e.target.value;
                      applySpecChange(next);
                    }}
                    className="w-full h-7 px-2 border border-[#dfded8] rounded bg-white text-[#181817] focus:outline-none focus:border-[#b52a24]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] text-[#86847c]">字体</label>
                  <select
                    aria-label="主标题字体"
                    value={elems.title.font_family || "auto"}
                    onChange={(e) => {
                      const next = cloneSpec(activeSpec);
                      next.elements.title.font_family = e.target.value as LayoutFontFamily;
                      applySpecChange(next);
                    }}
                    className="w-full h-7 px-1.5 border border-[#dfded8] rounded bg-white text-[#181817]"
                  >
                    {FONT_FAMILY_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer shrink-0">
                    <input
                      type="checkbox"
                      checked={Boolean(elems.title.halo)}
                      onChange={(e) => {
                        const next = cloneSpec(activeSpec);
                        next.elements.title.halo = e.target.checked;
                        applySpecChange(next);
                      }}
                      className="accent-[#0f766e]"
                    />
                    文字晕圈 (Halo)
                  </label>
                  {elems.title.halo && (
                    <>
                      <input
                        type="color"
                        value={elems.title.halo_color || "#ffffff"}
                        onChange={(e) => {
                          const next = cloneSpec(activeSpec);
                          next.elements.title.halo_color = e.target.value;
                          applySpecChange(next);
                        }}
                        className="w-6 h-6 p-0.5 border border-[#dfded8] rounded bg-white cursor-pointer"
                      />
                      <input
                        type="number"
                        min={0.5}
                        max={6}
                        step={0.2}
                        value={elems.title.halo_width ?? 2.4}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v) && v >= 0.5 && v <= 6) {
                            const next = cloneSpec(activeSpec);
                            next.elements.title.halo_width = v;
                            applySpecChange(next);
                          }
                        }}
                        className="w-14 h-6 px-1 border border-[#dfded8] rounded bg-white text-[11px] tabular"
                      />
                    </>
                  )}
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

            {curShapeAnn && (
              <div className="space-y-2">
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#86847c]">描边色</label>
                    <input
                      type="color"
                      value={curShapeAnn.stroke_color || "#d64541"}
                      onChange={(e) => applySpecChange(updateShapeAnnotation(activeSpec, curShapeAnn.id, { stroke_color: e.target.value }))}
                      className="w-full h-7 p-0.5 border border-[#dfded8] rounded bg-white cursor-pointer"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#86847c]">线宽</label>
                    <input
                      type="number"
                      min={0.5}
                      max={8}
                      step={0.2}
                      value={curShapeAnn.line_width}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (Number.isFinite(v) && v > 0) {
                          applySpecChange(updateShapeAnnotation(activeSpec, curShapeAnn.id, { line_width: v }));
                        }
                      }}
                      className="w-full h-7 px-2 border border-[#dfded8] rounded bg-white tabular"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#86847c]">线型</label>
                    <select
                      value={curShapeAnn.line_style}
                      onChange={(e) =>
                        applySpecChange(
                          updateShapeAnnotation(activeSpec, curShapeAnn.id, { line_style: e.target.value as LayoutLineStyle })
                        )
                      }
                      className="w-full h-7 px-1.5 border border-[#dfded8] rounded bg-white"
                    >
                      <option value="solid">实线</option>
                      <option value="dashed">虚线</option>
                    </select>
                  </div>
                  {curShapeAnn.shape === "arrow" ? (
                    <div className="space-y-1">
                      <label className="block text-[11px] text-[#86847c]">箭头方向</label>
                      <select
                        value={curShapeAnn.arrow_direction || "tr"}
                        onChange={(e) =>
                          applySpecChange(
                            updateShapeAnnotation(activeSpec, curShapeAnn.id, {
                              arrow_direction: e.target.value as LayoutArrowDirection,
                            })
                          )
                        }
                        className="w-full h-7 px-1.5 border border-[#dfded8] rounded bg-white"
                      >
                        <option value="tr">左下 → 右上</option>
                        <option value="tl">右下 → 左上</option>
                        <option value="br">左上 → 右下</option>
                        <option value="bl">右上 → 左下</option>
                      </select>
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <label className="block text-[11px] text-[#86847c]">填充</label>
                      <select
                        value={curShapeAnn.fill_color === "none" ? "none" : "tint"}
                        onChange={(e) =>
                          applySpecChange(
                            updateShapeAnnotation(activeSpec, curShapeAnn.id, {
                              fill_color: e.target.value === "none" ? "none" : curShapeAnn.stroke_color || "#d64541",
                            })
                          )
                        }
                        className="w-full h-7 px-1.5 border border-[#dfded8] rounded bg-white"
                      >
                        <option value="none">透明无填充</option>
                        <option value="tint">淡色填充</option>
                      </select>
                    </div>
                  )}
                </div>
                {curShapeAnn.shape === "arrow" && (
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <label className="block text-[11px] text-[#86847c]">箭头样式</label>
                      <select
                        aria-label="箭头样式"
                        value={curShapeAnn.arrow_head_style || "triangle"}
                        onChange={(e) =>
                          applySpecChange(
                            updateShapeAnnotation(activeSpec, curShapeAnn.id, {
                              arrow_head_style: e.target.value as LayoutArrowHeadStyle,
                            })
                          )
                        }
                        className="w-full h-7 px-1.5 border border-[#dfded8] rounded bg-white"
                      >
                        <option value="triangle">实心三角</option>
                        <option value="open">双线开放</option>
                        <option value="double">双向三角</option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="block text-[11px] text-[#86847c]">
                        箭头大小 ({curShapeAnn.arrow_head_size ?? 8})
                      </label>
                      <input
                        type="range"
                        aria-label="箭头大小"
                        min={4}
                        max={24}
                        step={1}
                        value={curShapeAnn.arrow_head_size ?? 8}
                        onChange={(e) =>
                          applySpecChange(
                            updateShapeAnnotation(activeSpec, curShapeAnn.id, {
                              arrow_head_size: Number(e.target.value),
                            })
                          )
                        }
                        className="w-full accent-[#d64541] mt-1.5"
                      />
                    </div>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => {
                    applySpecChange(removeShapeAnnotation(activeSpec, curShapeAnn.id));
                    setSelectedElementKey("title");
                  }}
                  className="w-full h-7 rounded border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-[11px] cursor-pointer"
                >
                  删除此图形标注
                </button>
              </div>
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
                <div className="flex items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer shrink-0">
                    <input
                      type="checkbox"
                      checked={Boolean(curTextAnn.halo)}
                      onChange={(e) => applySpecChange(updateTextAnnotation(activeSpec, curTextAnn.id, { halo: e.target.checked }))}
                      className="accent-[#0f766e]"
                    />
                    文字晕圈 (Halo)
                  </label>
                  {curTextAnn.halo && (
                    <>
                      <input
                        type="color"
                        value={curTextAnn.halo_color || "#ffffff"}
                        onChange={(e) => applySpecChange(updateTextAnnotation(activeSpec, curTextAnn.id, { halo_color: e.target.value }))}
                        className="w-6 h-6 p-0.5 border border-[#dfded8] rounded bg-white cursor-pointer"
                      />
                      <input
                        type="number"
                        min={0.5}
                        max={6}
                        step={0.2}
                        value={curTextAnn.halo_width ?? 2.4}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v) && v >= 0.5 && v <= 6) {
                            applySpecChange(updateTextAnnotation(activeSpec, curTextAnn.id, { halo_width: v }));
                          }
                        }}
                        className="w-14 h-6 px-1 border border-[#dfded8] rounded bg-white text-[11px] tabular"
                      />
                    </>
                  )}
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
                  <label className="block text-[11px] text-[#86847c]">子图标题字体</label>
                  <select
                    aria-label="子图标题字体"
                    value={curPanelTitle.font_family || "auto"}
                    onChange={(e) => {
                      const next = cloneSpec(activeSpec);
                      const target = next.elements.panel_titles?.find((x) => x.id === curPanelTitle.id);
                      if (target) target.font_family = e.target.value as LayoutFontFamily;
                      applySpecChange(next);
                    }}
                    className="w-full h-7 px-1.5 border border-[#dfded8] rounded bg-white text-[#181817]"
                  >
                    {FONT_FAMILY_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer shrink-0">
                    <input
                      type="checkbox"
                      checked={Boolean(curPanelTitle.halo)}
                      onChange={(e) => {
                        const next = cloneSpec(activeSpec);
                        const target = next.elements.panel_titles?.find((x) => x.id === curPanelTitle.id);
                        if (target) target.halo = e.target.checked;
                        applySpecChange(next);
                      }}
                      className="accent-[#0f766e]"
                    />
                    文字晕圈 (Halo)
                  </label>
                  {curPanelTitle.halo && (
                    <>
                      <input
                        type="color"
                        value={curPanelTitle.halo_color || "#ffffff"}
                        onChange={(e) => {
                          const next = cloneSpec(activeSpec);
                          const target = next.elements.panel_titles?.find((x) => x.id === curPanelTitle.id);
                          if (target) target.halo_color = e.target.value;
                          applySpecChange(next);
                        }}
                        className="w-6 h-6 p-0.5 border border-[#dfded8] rounded bg-white cursor-pointer"
                      />
                      <input
                        type="number"
                        min={0.5}
                        max={6}
                        step={0.2}
                        value={curPanelTitle.halo_width ?? 2.4}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v) && v >= 0.5 && v <= 6) {
                            const next = cloneSpec(activeSpec);
                            const target = next.elements.panel_titles?.find((x) => x.id === curPanelTitle.id);
                            if (target) target.halo_width = v;
                            applySpecChange(next);
                          }
                        }}
                        className="w-14 h-6 px-1 border border-[#dfded8] rounded bg-white text-[11px] tabular"
                      />
                    </>
                  )}
                </div>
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
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#86847c]">列数</label>
                    <select
                      aria-label="图例列数"
                      value={String((curLegendInst ? curLegendInst.ncol : elems.legend.ncol) ?? 1)}
                      onChange={(e) => {
                        const ncol = Number(e.target.value);
                        const next = cloneSpec(activeSpec);
                        if (curLegendInst) {
                          const target = next.elements.legends?.find((x) => x.id === curLegendInst.id);
                          if (target) target.ncol = ncol;
                          mirrorFirst(next);
                        } else {
                          next.elements.legend.ncol = ncol;
                        }
                        applySpecChange(next);
                      }}
                      className="w-full h-7 px-1.5 border border-[#dfded8] rounded bg-white"
                    >
                      <option value="1">1 列</option>
                      <option value="2">2 列</option>
                      <option value="3">3 列</option>
                      <option value="4">4 列</option>
                    </select>
                  </div>
                  <div className="space-y-1 pt-5">
                    <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean((curLegendInst ? curLegendInst.frameon : elems.legend.frameon) ?? true)}
                        onChange={(e) => {
                          const next = cloneSpec(activeSpec);
                          if (curLegendInst) {
                            const target = next.elements.legends?.find((x) => x.id === curLegendInst.id);
                            if (target) target.frameon = e.target.checked;
                            mirrorFirst(next);
                          } else {
                            next.elements.legend.frameon = e.target.checked;
                          }
                          applySpecChange(next);
                        }}
                        className="accent-[#0f766e]"
                      />
                      显示边框
                    </label>
                  </div>
                </div>
                <div className="space-y-1 pt-1 border-t border-[#ecebe6]">
                  <span className="block text-[10px] text-[#86847c]">图例项改名（原名 → 新名）</span>
                  <div className="flex gap-1">
                    <input
                      value={newLabelFrom}
                      onChange={(e) => setNewLabelFrom(e.target.value)}
                      placeholder="原名"
                      className="w-1/2 h-6 px-1.5 border border-[#dfded8] rounded bg-white text-[10px]"
                    />
                    <input
                      value={newLabelTo}
                      onChange={(e) => setNewLabelTo(e.target.value)}
                      placeholder="新名"
                      className="w-1/2 h-6 px-1.5 border border-[#dfded8] rounded bg-white text-[10px]"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const f = newLabelFrom.trim();
                      const t = newLabelTo.trim();
                      if (!f || !t) return;
                      const next = cloneSpec(activeSpec);
                      const target = curLegendInst
                        ? next.elements.legends?.find((x) => x.id === curLegendInst.id)
                        : next.elements.legend;
                      if (target) {
                        target.label_overrides = { ...(target.label_overrides || {}), [f]: t };
                        if (curLegendInst) mirrorFirst(next);
                        applySpecChange(next);
                      }
                      setNewLabelFrom("");
                      setNewLabelTo("");
                    }}
                    className="w-full h-6 rounded border border-[#dfded8] bg-white hover:bg-[#f4f4f1] text-[10px] cursor-pointer"
                  >
                    + 添加映射
                  </button>
                  {Object.entries((curLegendInst ? curLegendInst.label_overrides : elems.legend.label_overrides) || {}).map(([k, v]) => (
                    <div key={k} className="flex items-center justify-between text-[10px] bg-white px-1.5 py-0.5 rounded border border-[#ecebe6]">
                      <span className="truncate">{k} → {v}</span>
                      <button
                        type="button"
                        onClick={() => {
                          const next = cloneSpec(activeSpec);
                          const target = curLegendInst
                            ? next.elements.legends?.find((x) => x.id === curLegendInst.id)
                            : next.elements.legend;
                          if (target?.label_overrides) {
                            delete target.label_overrides[k];
                            if (curLegendInst) mirrorFirst(next);
                            applySpecChange(next);
                          }
                        }}
                        className="text-rose-600 cursor-pointer ml-1"
                      >
                        ×
                      </button>
                    </div>
                  ))}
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
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#86847c]">列数</label>
                    <select
                      aria-label="图例列数"
                      value={String((curLegendInst ? curLegendInst.ncol : elems.legend.ncol) ?? 1)}
                      onChange={(e) => {
                        const ncol = Number(e.target.value);
                        const next = cloneSpec(activeSpec);
                        if (curLegendInst) {
                          const target = next.elements.legends?.find((x) => x.id === curLegendInst.id);
                          if (target) target.ncol = ncol;
                          mirrorFirst(next);
                        } else {
                          next.elements.legend.ncol = ncol;
                        }
                        applySpecChange(next);
                      }}
                      className="w-full h-7 px-1.5 border border-[#dfded8] rounded bg-white"
                    >
                      <option value="1">1 列</option>
                      <option value="2">2 列</option>
                      <option value="3">3 列</option>
                      <option value="4">4 列</option>
                    </select>
                  </div>
                  <div className="space-y-1 pt-5">
                    <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean((curLegendInst ? curLegendInst.frameon : elems.legend.frameon) ?? true)}
                        onChange={(e) => {
                          const next = cloneSpec(activeSpec);
                          if (curLegendInst) {
                            const target = next.elements.legends?.find((x) => x.id === curLegendInst.id);
                            if (target) target.frameon = e.target.checked;
                            mirrorFirst(next);
                          } else {
                            next.elements.legend.frameon = e.target.checked;
                          }
                          applySpecChange(next);
                        }}
                        className="accent-[#0f766e]"
                      />
                      显示边框
                    </label>
                  </div>
                </div>
                <div className="space-y-1 pt-1 border-t border-[#ecebe6]">
                  <span className="block text-[10px] text-[#86847c]">图例项改名（原名 → 新名）</span>
                  <div className="flex gap-1">
                    <input
                      value={newLabelFrom}
                      onChange={(e) => setNewLabelFrom(e.target.value)}
                      placeholder="原名"
                      className="w-1/2 h-6 px-1.5 border border-[#dfded8] rounded bg-white text-[10px]"
                    />
                    <input
                      value={newLabelTo}
                      onChange={(e) => setNewLabelTo(e.target.value)}
                      placeholder="新名"
                      className="w-1/2 h-6 px-1.5 border border-[#dfded8] rounded bg-white text-[10px]"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const f = newLabelFrom.trim();
                      const t = newLabelTo.trim();
                      if (!f || !t) return;
                      const next = cloneSpec(activeSpec);
                      const target = curLegendInst
                        ? next.elements.legends?.find((x) => x.id === curLegendInst.id)
                        : next.elements.legend;
                      if (target) {
                        target.label_overrides = { ...(target.label_overrides || {}), [f]: t };
                        if (curLegendInst) mirrorFirst(next);
                        applySpecChange(next);
                      }
                      setNewLabelFrom("");
                      setNewLabelTo("");
                    }}
                    className="w-full h-6 rounded border border-[#dfded8] bg-white hover:bg-[#f4f4f1] text-[10px] cursor-pointer"
                  >
                    + 添加映射
                  </button>
                  {Object.entries((curLegendInst ? curLegendInst.label_overrides : elems.legend.label_overrides) || {}).map(([k, v]) => (
                    <div key={k} className="flex items-center justify-between text-[10px] bg-white px-1.5 py-0.5 rounded border border-[#ecebe6]">
                      <span className="truncate">{k} → {v}</span>
                      <button
                        type="button"
                        onClick={() => {
                          const next = cloneSpec(activeSpec);
                          const target = curLegendInst
                            ? next.elements.legends?.find((x) => x.id === curLegendInst.id)
                            : next.elements.legend;
                          if (target?.label_overrides) {
                            delete target.label_overrides[k];
                            if (curLegendInst) mirrorFirst(next);
                            applySpecChange(next);
                          }
                        }}
                        className="text-rose-600 cursor-pointer ml-1"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              </>
            )}

            {curColorbarInst && (
              <>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#86847c]">字体</label>
                    <select
                      aria-label="色条字体"
                      value={curColorbarInst.font_family || "auto"}
                      onChange={(e) => {
                        const next = cloneSpec(activeSpec);
                        const target = next.elements.colorbars?.find((x) => x.id === curColorbarInst.id);
                        if (target) target.font_family = e.target.value as LayoutFontFamily;
                        applySpecChange(next);
                      }}
                      className="w-full h-7 px-1.5 border border-[#dfded8] rounded bg-white text-[#181817]"
                    >
                      {FONT_FAMILY_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#86847c]">中心值 (vcenter)</label>
                    <input
                      type="number"
                      step="any"
                      placeholder="自动"
                      value={curColorbarInst.vcenter ?? ""}
                      onChange={(e) => {
                        const raw = e.target.value.trim();
                        const next = cloneSpec(activeSpec);
                        const target = next.elements.colorbars?.find((x) => x.id === curColorbarInst.id);
                        if (target) {
                          if (!raw) target.vcenter = null;
                          else {
                            const v = Number(raw);
                            if (Number.isFinite(v)) target.vcenter = v;
                          }
                        }
                        applySpecChange(next);
                      }}
                      className="w-full h-7 px-1.5 border border-[#dfded8] rounded bg-white text-[#181817] tabular"
                    />
                  </div>
                </div>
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
                <div className="space-y-1">
                  <label className="block text-[11px] text-[#86847c]">刻度字号 (pt)</label>
                  <input
                    type="number"
                    min={5}
                    max={28}
                    step={0.5}
                    value={curColorbarInst.tick_fontsize ?? 8.5}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (!Number.isFinite(v) || v <= 0) return;
                      const next = cloneSpec(activeSpec);
                      const target = next.elements.colorbars?.find((x) => x.id === curColorbarInst.id);
                      if (target) target.tick_fontsize = v;
                      applySpecChange(next);
                    }}
                    className="w-full h-7 px-2 border border-[#dfded8] rounded bg-white text-[#181817] tabular"
                  />
                </div>
                <div className="rounded border border-[#dfded8] bg-white overflow-hidden">
                  <button
                    type="button"
                    aria-expanded={panelCmapOpen}
                    onClick={() => setPanelCmapOpen((v) => !v)}
                    className="w-full px-2 py-1.5 flex items-center justify-between text-[11px] text-[#181817] hover:bg-[#f4f4f1] cursor-pointer"
                  >
                    <span>覆写色带（0 Token）</span>
                    <span className="text-[10px] text-[#86847c] truncate max-w-[100px]">
                      {curColorbarInst.colormap || "原配色"} {panelCmapOpen ? "▴" : "▾"}
                    </span>
                  </button>
                  {panelCmapOpen && (
                    <div className="p-2 border-t border-[#ecebe6] space-y-1.5 max-h-48 overflow-y-auto">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            const next = cloneSpec(activeSpec);
                            const target = next.elements.colorbars?.find((x) => x.id === curColorbarInst.id);
                            if (target) target.colormap = null;
                            applySpecChange(next);
                          }}
                          className={`flex-1 px-2 py-1 rounded text-[10.5px] border text-left cursor-pointer ${
                            !curColorbarInst.colormap ? "border-[#0f766e] bg-[#eaf5f3] text-[#0f766e] font-medium" : "border-[#dfded8] bg-white hover:bg-[#f4f4f1]"
                          }`}
                        >
                          保持原配色
                        </button>
                        <button
                          type="button"
                          disabled={!curColorbarInst.colormap}
                          aria-pressed={Boolean(curColorbarInst.colormap && stripCmapReverse(curColorbarInst.colormap).reversed)}
                          onClick={() => {
                            if (!curColorbarInst.colormap) return;
                            const { base, reversed } = stripCmapReverse(curColorbarInst.colormap);
                            const next = cloneSpec(activeSpec);
                            const target = next.elements.colorbars?.find((x) => x.id === curColorbarInst.id);
                            if (target) target.colormap = reversed ? base : `${base}_r`;
                            applySpecChange(next);
                          }}
                          className={`px-2 py-1 rounded text-[10.5px] border cursor-pointer disabled:opacity-40 ${
                            curColorbarInst.colormap && stripCmapReverse(curColorbarInst.colormap).reversed
                              ? "border-[#0f766e] bg-[#eaf5f3] text-[#0f766e] font-medium"
                              : "border-[#dfded8] bg-white hover:bg-[#f4f4f1]"
                          }`}
                        >
                          反转
                        </button>
                      </div>
                      <div className="grid grid-cols-2 gap-1">
                        {[...CONTINUOUS_RASTER_RAMPS, ...DISCRETE_RASTER_RAMPS].map((r) => {
                          const isSel = curColorbarInst.colormap === r.id;
                          const disc = getDiscreteColors(r.id);
                          return (
                            <button
                              key={r.id}
                              type="button"
                              title={`${r.id} · ${r.label}`}
                              onClick={() => {
                                const next = cloneSpec(activeSpec);
                                const target = next.elements.colorbars?.find((x) => x.id === curColorbarInst.id);
                                if (target) target.colormap = r.id;
                                applySpecChange(next);
                              }}
                              className={`p-1 rounded border text-left cursor-pointer ${
                                isSel ? "border-[#0f766e] ring-1 ring-[#0f766e]/40 bg-[#eaf5f3]/40" : "border-[#e7ece9] hover:border-[#cbd5d0]"
                              }`}
                            >
                              {disc ? (
                                <div className="h-2.5 w-full rounded-[1px] overflow-hidden flex">
                                  {disc.slice(0, 6).map((c, idx) => (
                                    <span key={idx} className="flex-1 h-full" style={{ background: c }} />
                                  ))}
                                </div>
                              ) : (
                                <div className="h-2.5 w-full rounded-[1px]" style={{ background: getContinuousCss(r.id) }} />
                              )}
                              <div className="text-[9.5px] truncate mt-0.5 text-[#4b5b63]">{r.label}</div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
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
                  {NORTH_STYLE_OPTIONS.map(([val, label]) => (
                    <option key={val} value={val}>
                      {label}
                    </option>
                  ))}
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
                  {SCALE_STYLE_OPTIONS.map(([val, label]) => (
                    <option key={val} value={val}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {curPanel && (
              <div className="space-y-2">
                {curPanel.crs && (
                  <div className="text-[11px] text-[#86847c] font-mono break-all">CRS: {curPanel.crs}</div>
                )}
                <label className="flex items-center gap-2 text-[11px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={curPanel.show_graticule ?? true}
                    onChange={(e) => {
                      const next = cloneSpec(activeSpec);
                      const target = next.elements.map_panels.find((p) => p.id === curPanel.id);
                      if (target) target.show_graticule = e.target.checked;
                      applySpecChange(next);
                    }}
                    className="accent-[#0f766e]"
                  />
                  显示经纬网
                </label>
                <div className="space-y-1">
                  <label className="block text-[11px] text-[#86847c]">刻度位置</label>
                  <select
                    aria-label="刻度位置"
                    value={curPanel.tick_sides || "bl"}
                    onChange={(e) => {
                      const next = cloneSpec(activeSpec);
                      const target = next.elements.map_panels.find((p) => p.id === curPanel.id);
                      if (target) target.tick_sides = e.target.value as LayoutTickSides;
                      applySpecChange(next);
                    }}
                    className="w-full h-7 px-1.5 border border-[#dfded8] rounded bg-white"
                  >
                    <option value="bl">仅左下</option>
                    <option value="all">四边</option>
                    <option value="none">隐藏刻度</option>
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#86847c]">刻度字号</label>
                    <input
                      type="number"
                      min={5}
                      max={24}
                      step={0.5}
                      value={curPanel.tick_fontsize ?? 8.5}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (!Number.isFinite(v) || v <= 0) return;
                        const next = cloneSpec(activeSpec);
                        const target = next.elements.map_panels.find((p) => p.id === curPanel.id);
                        if (target) target.tick_fontsize = v;
                        applySpecChange(next);
                      }}
                      className="w-full h-7 px-2 border border-[#dfded8] rounded bg-white tabular"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#86847c]">图框线宽</label>
                    <input
                      type="number"
                      min={0}
                      max={4}
                      step={0.2}
                      value={curPanel.frame_linewidth ?? 0.8}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (!Number.isFinite(v) || v < 0) return;
                        const next = cloneSpec(activeSpec);
                        const target = next.elements.map_panels.find((p) => p.id === curPanel.id);
                        if (target) target.frame_linewidth = v;
                        applySpecChange(next);
                      }}
                      className="w-full h-7 px-2 border border-[#dfded8] rounded bg-white tabular"
                    />
                  </div>
                </div>
                <div className="rounded border border-[#dfded8] bg-white overflow-hidden">
                  <button
                    type="button"
                    aria-expanded={panelCmapOpen}
                    onClick={() => setPanelCmapOpen((v) => !v)}
                    className="w-full px-2 py-1.5 flex items-center justify-between text-[11px] text-[#181817] hover:bg-[#f4f4f1] cursor-pointer"
                  >
                    <span>覆写色带（0 Token）</span>
                    <span className="text-[10px] text-[#86847c] truncate max-w-[100px]">
                      {curPanel.colormap || "原配色"} {panelCmapOpen ? "▴" : "▾"}
                    </span>
                  </button>
                  {panelCmapOpen && (
                    <div className="p-2 border-t border-[#ecebe6] space-y-1.5 max-h-48 overflow-y-auto">
                      {(elems.colorbars?.length ?? 0) > 1 && (
                        <div className="px-1.5 py-1 rounded bg-amber-50 border border-amber-200 text-amber-800 text-[10px]">
                          多图层叠加时请选中对应色条分别换色
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          const next = cloneSpec(activeSpec);
                          const target = next.elements.map_panels.find((p) => p.id === curPanel.id);
                          if (target) target.colormap = null;
                          applySpecChange(next);
                        }}
                        className={`w-full px-2 py-1 rounded text-[10.5px] border text-left cursor-pointer ${
                          !curPanel.colormap ? "border-[#0f766e] bg-[#eaf5f3] text-[#0f766e] font-medium" : "border-[#dfded8] bg-white hover:bg-[#f4f4f1]"
                        }`}
                      >
                        保持原配色
                      </button>
                      <div className="grid grid-cols-2 gap-1">
                        {[...CONTINUOUS_RASTER_RAMPS, ...DISCRETE_RASTER_RAMPS].map((r) => {
                          const isSel = curPanel.colormap === r.id;
                          const disc = getDiscreteColors(r.id);
                          return (
                            <button
                              key={r.id}
                              type="button"
                              title={`${r.id} · ${r.label}`}
                              onClick={() => {
                                const next = cloneSpec(activeSpec);
                                const target = next.elements.map_panels.find((p) => p.id === curPanel.id);
                                if (target) target.colormap = r.id;
                                applySpecChange(next);
                              }}
                              className={`p-1 rounded border text-left cursor-pointer ${
                                isSel ? "border-[#0f766e] ring-1 ring-[#0f766e]/40 bg-[#eaf5f3]/40" : "border-[#e7ece9] hover:border-[#cbd5d0]"
                              }`}
                            >
                              {disc ? (
                                <div className="h-2.5 w-full rounded-[1px] overflow-hidden flex">
                                  {disc.slice(0, 6).map((c, idx) => (
                                    <span key={idx} className="flex-1 h-full" style={{ background: c }} />
                                  ))}
                                </div>
                              ) : (
                                <div className="h-2.5 w-full rounded-[1px]" style={{ background: getContinuousCss(r.id) }} />
                              )}
                              <div className="text-[9.5px] truncate mt-0.5 text-[#4b5b63]">{r.label}</div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {selectedSummary.bbox && (
              <div className="text-[10px] text-[#86847c] font-mono tabular">
                [{selectedSummary.bbox.map((v) => v.toFixed(3)).join(", ")}]
              </div>
            )}
          </div>
        )}

        </div>

        {/* Sticky Rerender & Save controls */}
        <div className="sticky bottom-0 bg-[#fbfbfa] p-3 border-t border-[#ecebe6] space-y-2 shrink-0">
          <div className="space-y-1">
            <label htmlFor="layout-export-preset" className="block text-[11px] text-[#86847c]">
              快速模式
            </label>
            <select
              id="layout-export-preset"
              value={exportPreset}
              onChange={(e) => {
                const mode = e.target.value as "png" | "png_svg";
                setExportFormats(mode === "png_svg" ? ["png", "svg"] : ["png"]);
              }}
              className="w-full h-7 px-2 border border-[#dfded8] rounded bg-white text-[#181817]"
            >
              <option value="png">快速预览 PNG</option>
              <option value="png_svg">正式导出 PNG + SVG</option>
              {!["png", "png_svg"].includes(exportPreset) && (
                <option value={exportPreset}>自定义 {exportFormats.join(" + ").toUpperCase()}</option>
              )}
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
      <div className="figure-tools h-[42px] bg-[#fbfbfa] border-b border-[#ecebe6] px-3 flex items-center justify-between gap-2 shrink-0 text-xs overflow-x-auto whitespace-nowrap">
        <div className="flex items-center gap-3 overflow-x-auto min-w-20">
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
              title={fig.directory}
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
        <div className="flex-1 min-w-0 overflow-auto p-3 flex items-center justify-center relative">
          {mode === "single" && (current || openedProject) && (
            <div
              style={{ transform: `scale(${zoom})`, transformOrigin: "center" }}
              className="bg-white max-w-full p-2 border border-[#dfded8] inline-block transition-transform"
            >
              <div
                ref={imgContainerRef}
                onMouseDown={startDraw}
                onMouseMove={moveDraw}
                onMouseUp={endDraw}
                className={`relative inline-block max-w-full leading-none ${annotating && !layoutEditing ? "cursor-crosshair" : ""}`}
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
                <img src={figureImgUrl(displayPath(prevFig))} className="max-h-[68vh] object-contain" />
              </div>
              <div className="bg-white p-2 rounded shadow flex flex-col items-center">
                <span className="text-xs font-medium text-sky-700 mb-1">当前 v{current.version}</span>
                <img src={figureImgUrl(displayPath(current))} className="max-h-[68vh] object-contain" />
              </div>
            </div>
          )}

          {mode === "swipe" && current && prevFig && (
            <div className="relative bg-white shadow-lg inline-block overflow-hidden">
              <img src={figureImgUrl(displayPath(current))} className="max-h-[75vh] block select-none" />
              <div
                style={{ width: `${swipePos}%` }}
                className="absolute inset-y-0 left-0 overflow-hidden border-r-2 border-sky-500"
              >
                <img src={figureImgUrl(displayPath(prevFig))} className="max-h-[75vh] max-w-none block select-none" />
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
            <LayoutQuality figure={current} />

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
                onClick={() => void api.revealOrOpen(displayPath(current), "reveal")}
                className="w-full py-1.5 px-2.5 rounded border border-slate-300 hover:bg-slate-50 flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" /> 在资源管理器中显示
              </button>
              {current.svg_path && (!current.current_formats || current.current_formats.includes("svg")) && (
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

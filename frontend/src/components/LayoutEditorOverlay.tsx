import { useEffect, useRef, useState } from "react";
import type { LayoutBBox, LayoutShapeAnnotation, LayoutSpec } from "../types/studio";
import {
  FONT_FAMILY_CSS,
  bboxToCssPercent,
  findLayoutConflicts,
  listEditableElements,
  moveBbox,
  resizeBbox,
  sortOverlayElementsByArea,
  type LayoutElementKey,
  type LayoutElementKind,
  type ResizeHandle,
} from "../utils/layoutCoords";

interface DragSession {
  pointerId: number;
  key: LayoutElementKey;
  mode: "move" | ResizeHandle;
  startX: number;
  startY: number;
  originBbox: LayoutBBox;
  containerWidth: number;
  containerHeight: number;
  latestBbox: LayoutBBox;
}

interface SnapGuides {
  vertical: number[]; // normalized x (0..1)
  horizontal: number[]; // normalized y (0..1, bottom-left origin)
}

const SNAP_THRESHOLD = 0.008;

const KIND_STYLES: Record<
  LayoutElementKind,
  { idleBorder: string; hoverBorder: string; hoverBg: string; badge: string }
> = {
  panel: {
    idleBorder: "border-[#3b6a8c]/28",
    hoverBorder: "border-[#3b6a8c]/85",
    hoverBg: "bg-[#3b6a8c]/6",
    badge: "bg-[#3b6a8c] text-white",
  },
  panel_title: {
    idleBorder: "border-[#8c4b32]/30",
    hoverBorder: "border-[#8c4b32]/85",
    hoverBg: "bg-[#8c4b32]/8",
    badge: "bg-[#8c4b32] text-white",
  },
  legend: {
    idleBorder: "border-[#2f6f5e]/32",
    hoverBorder: "border-[#2f6f5e]/90",
    hoverBg: "bg-[#2f6f5e]/8",
    badge: "bg-[#2f6f5e] text-white",
  },
  colorbar: {
    idleBorder: "border-[#2d5d8c]/35",
    hoverBorder: "border-[#2d5d8c]/90",
    hoverBg: "bg-[#2d5d8c]/10",
    badge: "bg-[#2d5d8c] text-white",
  },
  title: {
    idleBorder: "border-[#b52a24]/30",
    hoverBorder: "border-[#b52a24]/90",
    hoverBg: "bg-[#b52a24]/8",
    badge: "bg-[#b52a24] text-white",
  },
  scale_bar: {
    idleBorder: "border-[#a05c1c]/35",
    hoverBorder: "border-[#a05c1c]/90",
    hoverBg: "bg-[#a05c1c]/10",
    badge: "bg-[#a05c1c] text-white",
  },
  north_arrow: {
    idleBorder: "border-[#5d4a8a]/35",
    hoverBorder: "border-[#5d4a8a]/90",
    hoverBg: "bg-[#5d4a8a]/10",
    badge: "bg-[#5d4a8a] text-white",
  },
  text_annotation: {
    idleBorder: "border-[#0f766e]/40",
    hoverBorder: "border-[#0f766e]/90",
    hoverBg: "bg-[#0f766e]/6",
    badge: "bg-[#0f766e] text-white",
  },
  shape_annotation: {
    idleBorder: "border-[#d64541]/30",
    hoverBorder: "border-[#d64541]/85",
    hoverBg: "bg-[#d64541]/5",
    badge: "bg-[#d64541] text-white",
  },
};

const HANDLE_CURSORS: Record<ResizeHandle, string> = {
  nw: "nwse-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
  se: "nwse-resize",
};

const HANDLE_POS: Record<ResizeHandle, string> = {
  nw: "-top-1.5 -left-1.5",
  ne: "-top-1.5 -right-1.5",
  sw: "-bottom-1.5 -left-1.5",
  se: "-bottom-1.5 -right-1.5",
};

function bboxChanged(a: LayoutBBox | null | undefined, b: LayoutBBox | null | undefined): boolean {
  if (!a || !b) return false;
  return (
    Math.abs(a[0] - b[0]) > 0.001 ||
    Math.abs(a[1] - b[1]) > 0.001 ||
    Math.abs(a[2] - b[2]) > 0.001 ||
    Math.abs(a[3] - b[3]) > 0.001
  );
}

function isNestedInsidePanel(bbox: LayoutBBox, panelBboxes: LayoutBBox[]): boolean {
  return panelBboxes.some(
    (p) => bbox[0] >= p[0] - 0.002 && bbox[1] >= p[1] - 0.002 && bbox[2] <= p[2] + 0.002 && bbox[3] <= p[3] + 0.002
  );
}

function computeSnap(
  bbox: LayoutBBox,
  otherBboxes: LayoutBBox[]
): { bbox: LayoutBBox; guides: SnapGuides } {
  const [x0, y0, x1, y1] = bbox;
  const w = x1 - x0;
  const h = y1 - y0;
  const xTargets = [0.5];
  const yTargets = [0.5];
  for (const ob of otherBboxes) {
    xTargets.push(ob[0], (ob[0] + ob[2]) / 2, ob[2]);
    yTargets.push(ob[1], (ob[1] + ob[3]) / 2, ob[3]);
  }

  let bestDx = Infinity;
  let snapX: number | null = null;
  const xCandidates = [x0, (x0 + x1) / 2, x1];
  for (const xc of xCandidates) {
    for (const xt of xTargets) {
      const d = xt - xc;
      if (Math.abs(d) < SNAP_THRESHOLD && Math.abs(d) < Math.abs(bestDx)) {
        bestDx = d;
        snapX = xt;
      }
    }
  }

  let bestDy = Infinity;
  let snapY: number | null = null;
  const yCandidates = [y0, (y0 + y1) / 2, y1];
  for (const yc of yCandidates) {
    for (const yt of yTargets) {
      const d = yt - yc;
      if (Math.abs(d) < SNAP_THRESHOLD && Math.abs(d) < Math.abs(bestDy)) {
        bestDy = d;
        snapY = yt;
      }
    }
  }

  let nx0 = x0;
  let ny0 = y0;
  const vertical: number[] = [];
  const horizontal: number[] = [];
  if (snapX !== null && Number.isFinite(bestDx)) {
    nx0 = Math.max(0, Math.min(1 - w, x0 + bestDx));
    vertical.push(snapX);
  }
  if (snapY !== null && Number.isFinite(bestDy)) {
    ny0 = Math.max(0, Math.min(1 - h, y0 + bestDy));
    horizontal.push(snapY);
  }
  return {
    bbox: [nx0, ny0, nx0 + w, ny0 + h],
    guides: { vertical, horizontal },
  };
}

function buildHaloShadow(halo?: boolean, color = "#ffffff", width = 2.4): string | undefined {
  if (!halo) return undefined;
  const r = Math.max(0.5, Math.min(3.5, width * 0.65));
  return [
    `${r}px 0 0 ${color}`,
    `${-r}px 0 0 ${color}`,
    `0 ${r}px 0 ${color}`,
    `0 ${-r}px 0 ${color}`,
    `${r}px ${r}px 0 ${color}`,
    `${-r}px ${r}px 0 ${color}`,
    `${r}px ${-r}px 0 ${color}`,
    `${-r}px ${-r}px 0 ${color}`,
  ].join(", ");
}

function getElementTextMeta(
  spec: LayoutSpec | null | undefined,
  key: LayoutElementKey,
  kind: LayoutElementKind
): { text: string; fontsize: number; font_family?: string; halo?: boolean; halo_color?: string; halo_width?: number } | null {
  if (!spec) return null;
  if (kind === "title") {
    const t = spec.elements.title;
    return {
      text: t?.text || "",
      fontsize: t?.fontsize || 14,
      font_family: t?.font_family,
      halo: t?.halo,
      halo_color: t?.halo_color,
      halo_width: t?.halo_width,
    };
  }
  if (kind === "panel_title") {
    const id = key.slice("panel_title_inst:".length);
    const hit = (spec.elements.panel_titles || []).find((x) => x.id === id);
    return hit
      ? {
          text: hit.text || "",
          fontsize: hit.fontsize || 12,
          font_family: hit.font_family,
          halo: hit.halo,
          halo_color: hit.halo_color,
          halo_width: hit.halo_width,
        }
      : null;
  }
  return null;
}

function ArrowSvgPreview({ shape }: { shape: LayoutShapeAnnotation }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number }>({ w: 120, h: 80 });

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 1 && rect.height > 1) {
        setSize({ w: rect.width, h: rect.height });
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const { w, h } = size;
  const pad = 4;
  const dir = shape.arrow_direction || "tr";
  const [x1, y1, x2, y2] =
    dir === "tl"
      ? [w - pad, h - pad, pad, pad]
      : dir === "br"
        ? [pad, pad, w - pad, h - pad]
        : dir === "bl"
          ? [w - pad, pad, pad, h - pad]
          : [pad, h - pad, w - pad, pad];

  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.max(1e-3, Math.hypot(dx, dy));
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;

  const headLen = Math.min(len * 0.45, Math.max(6, (shape.arrow_head_size ?? 8) * 1.45));
  const headHalfW = headLen * 0.46;
  const headStyle = shape.arrow_head_style || "triangle";
  const color = shape.stroke_color || "#d64541";
  const sw = Math.max(1, shape.line_width ?? 1.4);
  const dash = shape.line_style === "dashed" ? "6 4" : undefined;

  // Shorten shaft slightly for filled triangle heads so tip stays sharp
  const shaftStartX = headStyle === "double" ? x1 + ux * (headLen * 0.8) : x1;
  const shaftStartY = headStyle === "double" ? y1 + uy * (headLen * 0.8) : y1;
  const shaftEndX = headStyle === "open" ? x2 : x2 - ux * (headLen * 0.8);
  const shaftEndY = headStyle === "open" ? y2 : y2 - uy * (headLen * 0.8);

  const endLeftX = x2 - ux * headLen + nx * headHalfW;
  const endLeftY = y2 - uy * headLen + ny * headHalfW;
  const endRightX = x2 - ux * headLen - nx * headHalfW;
  const endRightY = y2 - uy * headLen - ny * headHalfW;

  const startLeftX = x1 + ux * headLen + nx * headHalfW;
  const startLeftY = y1 + uy * headLen + ny * headHalfW;
  const startRightX = x1 + ux * headLen - nx * headHalfW;
  const startRightY = y1 + uy * headLen - ny * headHalfW;

  return (
    <div ref={wrapRef} className="w-full h-full pointer-events-none">
      <svg viewBox={`0 0 ${w} ${h}`} width={w} height={h} className="w-full h-full overflow-visible">
        <line
          x1={shaftStartX}
          y1={shaftStartY}
          x2={shaftEndX}
          y2={shaftEndY}
          stroke={color}
          strokeWidth={sw}
          strokeLinecap="round"
          strokeDasharray={dash}
        />
        {headStyle === "open" ? (
          <polyline
            points={`${endLeftX},${endLeftY} ${x2},${y2} ${endRightX},${endRightY}`}
            fill="none"
            stroke={color}
            strokeWidth={sw}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : (
          <polygon points={`${x2},${y2} ${endLeftX},${endLeftY} ${endRightX},${endRightY}`} fill={color} />
        )}
        {headStyle === "double" && (
          <polygon points={`${x1},${y1} ${startLeftX},${startLeftY} ${startRightX},${startRightY}`} fill={color} />
        )}
      </svg>
    </div>
  );
}

function getSliceStyle(orig: LayoutBBox): React.CSSProperties {
  const [ox0, oy0, ox1, oy1] = orig;
  const ow = Math.max(0.005, ox1 - ox0);
  const oh = Math.max(0.005, oy1 - oy0);
  const otop = 1 - oy1;
  return {
    position: "absolute",
    maxWidth: "none",
    width: `${(1 / ow) * 100}%`,
    height: `${(1 / oh) * 100}%`,
    left: `${(-ox0 / ow) * 100}%`,
    top: `${(-otop / oh) * 100}%`,
    pointerEvents: "none",
  };
}

export function LayoutEditorOverlay({
  spec,
  renderedSpec,
  previewUrl,
  selectedKey,
  onSelect,
  onCommitBbox,
}: {
  spec: LayoutSpec;
  renderedSpec?: LayoutSpec | null;
  previewUrl?: string | null;
  selectedKey: LayoutElementKey | null;
  onSelect: (key: LayoutElementKey) => void;
  onCommitBbox: (key: LayoutElementKey, bbox: LayoutBBox) => void;
}) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragSession | null>(null);
  const [liveDrag, setLiveDrag] = useState<{ key: LayoutElementKey; bbox: LayoutBBox } | null>(null);
  const [hoveredKey, setHoveredKey] = useState<LayoutElementKey | null>(null);
  const [snapGuides, setSnapGuides] = useState<SnapGuides>({ vertical: [], horizontal: [] });

  // Sorted largest -> smallest so smaller elements always receive higher z-index
  const elements = sortOverlayElementsByArea(listEditableElements(spec));
  const checking = liveDrag?.key ?? selectedKey;
  const conflicts = findLayoutConflicts(elements, checking, liveDrag?.bbox);
  const outlined = new Set(conflicts.map((item) => item.key));
  const activeBox = liveDrag?.bbox ?? elements.find((item) => item.key === checking)?.bbox;
  const warning = conflicts.length ? "可能与" + conflicts.map((item) => item.label).join("、") + "重叠" : "";
  const renderedMap = new Map<LayoutElementKey, ReturnType<typeof listEditableElements>[number]>();
  if (renderedSpec) {
    for (const item of listEditableElements(renderedSpec)) {
      renderedMap.set(item.key, item);
    }
  }
  const panelBboxes: LayoutBBox[] = (renderedSpec?.elements?.map_panels || [])
    .filter((p) => p.visible !== false && p.bbox)
    .map((p) => p.bbox!);

  const beginDrag = (
    e: React.PointerEvent<HTMLElement>,
    key: LayoutElementKey,
    bbox: LayoutBBox,
    mode: "move" | ResizeHandle
  ) => {
    if (e.button !== 0 || !overlayRef.current) return;
    e.stopPropagation();
    e.preventDefault();
    const rect = overlayRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    onSelect(key);
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      pointerId: e.pointerId,
      key,
      mode,
      startX: e.clientX,
      startY: e.clientY,
      originBbox: [...bbox] as LayoutBBox,
      containerWidth: rect.width,
      containerHeight: rect.height,
      latestBbox: [...bbox] as LayoutBBox,
    };
    setLiveDrag({ key, bbox: [...bbox] as LayoutBBox });
    setSnapGuides({ vertical: [], horizontal: [] });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    e.stopPropagation();
    const dxNorm = (e.clientX - drag.startX) / drag.containerWidth;
    const dyNorm = (e.clientY - drag.startY) / drag.containerHeight;
    let nextBbox =
      drag.mode === "move"
        ? moveBbox(drag.originBbox, dxNorm, dyNorm)
        : resizeBbox(drag.originBbox, drag.mode, dxNorm, dyNorm);

    if (drag.mode === "move" && !e.altKey) {
      const others = elements
        .filter((el) => el.key !== drag.key && el.bbox)
        .map((el) => el.bbox!);
      const snapped = computeSnap(nextBbox, others);
      nextBbox = snapped.bbox;
      setSnapGuides(snapped.guides);
    } else {
      setSnapGuides({ vertical: [], horizontal: [] });
    }

    drag.latestBbox = nextBbox;
    setLiveDrag({ key: drag.key, bbox: nextBbox });
  };

  const finishDrag = (e: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    e.stopPropagation();
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const { key, latestBbox, originBbox } = drag;
    dragRef.current = null;
    setLiveDrag(null);
    setSnapGuides({ vertical: [], horizontal: [] });
    if (
      latestBbox[0] !== originBbox[0] ||
      latestBbox[1] !== originBbox[1] ||
      latestBbox[2] !== originBbox[2] ||
      latestBbox[3] !== originBbox[3]
    ) {
      onCommitBbox(key, latestBbox);
    }
  };

  return (
    <div
      ref={overlayRef}
      className="absolute inset-0 select-none touch-none"
      aria-label="布局编辑叠加层"
    >
      {/* Original-position masks for moved or hidden elements */}
      {renderedSpec &&
        Array.from(renderedMap.values()).map((origItem) => {
          if (!origItem.bbox) return null;
          const curItem = elements.find((el) => el.key === origItem.key);
          const curBbox =
            curItem && liveDrag && liveDrag.key === curItem.key
              ? liveDrag.bbox
              : curItem?.bbox ?? null;
          const isHidden = !curItem;
          const isMoved = !isHidden && bboxChanged(origItem.bbox, curBbox);
          if (!isHidden && !isMoved) return null;
          const nested =
            origItem.kind !== "panel" && isNestedInsidePanel(origItem.bbox, panelBboxes);
          const pct = bboxToCssPercent(origItem.bbox);
          return (
            <div
              key={`mask-${origItem.key}`}
              aria-hidden="true"
              style={{
                left: `${pct.left}%`,
                top: `${pct.top}%`,
                width: `${pct.width}%`,
                height: `${pct.height}%`,
                zIndex: nested ? 4 : 5,
              }}
              className={`absolute pointer-events-none ${
                nested
                  ? "border border-dashed border-slate-400/50 bg-white/20"
                  : "bg-white"
              }`}
            />
          );
        })}

      {/* Editable elements with 60fps CSS image slice preview */}
      {elements.map((item, rank) => {
        const bbox = liveDrag && liveDrag.key === item.key ? liveDrag.bbox : item.bbox!;
        const pct = bboxToCssPercent(bbox);
        const origItem = renderedMap.get(item.key);
        const origBbox = origItem?.bbox ?? null;
        const isMoved = Boolean(origBbox && bboxChanged(origBbox, bbox));
        const curTextMeta = getElementTextMeta(spec, item.key, item.kind);
        const origTextMeta = getElementTextMeta(renderedSpec, item.key, item.kind);
        const isTextChanged = Boolean(
          curTextMeta &&
            origTextMeta &&
            (curTextMeta.text !== origTextMeta.text || curTextMeta.fontsize !== origTextMeta.fontsize)
        );

        const isSelected = selectedKey === item.key;
        const isHovered = hoveredKey === item.key;
        const theme = KIND_STYLES[item.kind];
        const baseZ = 10 + rank;
        const zIndex = isSelected ? 200 : isHovered ? 180 : baseZ;

        return (
          <div
            key={item.key}
            role="button"
            tabIndex={0}
            aria-label={`编辑元素 ${item.label}`}
            aria-pressed={isSelected}
            aria-description={checking === item.key && warning ? warning : undefined}
            onPointerEnter={() => setHoveredKey(item.key)}
            onPointerLeave={() => setHoveredKey((prev) => (prev === item.key ? null : prev))}
            onPointerDown={(e) => beginDrag(e, item.key, bbox, "move")}
            onPointerMove={handlePointerMove}
            onPointerUp={finishDrag}
            onPointerCancel={finishDrag}
            style={{
              left: `${pct.left}%`,
              top: `${pct.top}%`,
              width: `${pct.width}%`,
              height: `${pct.height}%`,
              zIndex,
              outline: outlined.has(item.key) ? "2px solid #d97706" : undefined,
              willChange: liveDrag?.key === item.key ? "left, top, width, height" : undefined,
            }}
            className={`absolute cursor-move ${
              isSelected
                ? "border-2 border-[#b52a24] shadow-[0_0_0_1px_rgba(255,255,255,0.85)]"
                : isHovered
                  ? `border ${theme.hoverBorder} ${theme.hoverBg}`
                  : `border border-dashed ${theme.idleBorder} bg-transparent`
            }`}
          >
            {/* WYSIWYG slice preview, manual text/shape annotation, or live text preview */}
            {item.kind === "shape_annotation" ? (
              (() => {
                const sh = (spec.elements.shape_annotations || []).find((s) => s.id === item.instanceId);
                if (!sh) return null;
                const dash = sh.line_style === "dashed" ? "6,4" : undefined;
                if (sh.shape === "arrow") {
                  return <ArrowSvgPreview shape={sh} />;
                }
                const fillNone = !sh.fill_color || sh.fill_color.toLowerCase() === "none";
                return (
                  <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="w-full h-full pointer-events-none">
                    <rect
                      x={1}
                      y={1}
                      width={98}
                      height={98}
                      fill={fillNone ? "none" : sh.fill_color}
                      fillOpacity={fillNone ? 0 : 0.25}
                      stroke={sh.stroke_color || "#d64541"}
                      strokeWidth={Math.max(1.2, sh.line_width * 1.1)}
                      strokeDasharray={dash}
                      vectorEffect="non-scaling-stroke"
                    />
                  </svg>
                );
              })()
            ) : item.kind === "text_annotation" ? (
              (() => {
                const ann = (spec.elements.text_annotations || []).find((a) => a.id === item.instanceId);
                if (!ann) return null;
                const justify =
                  ann.align === "left" ? "justify-start text-left" : ann.align === "right" ? "justify-end text-right" : "justify-center text-center";
                return (
                  <div
                    className={`w-full h-full overflow-hidden flex items-center px-1.5 pointer-events-none select-none whitespace-pre-wrap leading-snug ${justify} ${
                      ann.bg_mode === "white_soft" ? "bg-white/85 rounded-xs" : "bg-transparent"
                    }`}
                    style={{
                      fontFamily: FONT_FAMILY_CSS[ann.font_family] || FONT_FAMILY_CSS.auto,
                      fontSize: `${Math.max(9, Math.min(36, ann.fontsize || 12))}px`,
                      color: ann.color || "#1f2328",
                      fontWeight: ann.bold ? 700 : 400,
                      fontStyle: ann.italic ? "italic" : "normal",
                      textShadow: buildHaloShadow(ann.halo, ann.halo_color, ann.halo_width),
                    }}
                  >
                    <span>{ann.text || "空文本框"}</span>
                  </div>
                );
              })()
            ) : isTextChanged && curTextMeta ? (
              <div
                className="w-full h-full overflow-hidden bg-white flex items-center justify-center px-1 text-[#181817] pointer-events-none select-none font-semibold"
                style={{
                  fontSize: `${Math.max(10, Math.min(28, (curTextMeta.fontsize || 14) * 0.9))}px`,
                  fontFamily:
                    curTextMeta.font_family && curTextMeta.font_family in FONT_FAMILY_CSS
                      ? FONT_FAMILY_CSS[curTextMeta.font_family as keyof typeof FONT_FAMILY_CSS]
                      : undefined,
                  textShadow: buildHaloShadow(curTextMeta.halo, curTextMeta.halo_color, curTextMeta.halo_width),
                }}
              >
                <span className="truncate">{curTextMeta.text}</span>
              </div>
            ) : isMoved && previewUrl && origBbox ? (
              <div className="w-full h-full overflow-hidden relative pointer-events-none bg-white/95 shadow-sm">
                <img
                  src={previewUrl}
                  alt=""
                  draggable={false}
                  style={getSliceStyle(origBbox)}
                />
              </div>
            ) : null}

            {(isHovered || isSelected) && (
              <span
                className={`absolute -top-5 left-0 px-1.5 py-0.5 text-[10px] leading-none font-medium whitespace-nowrap rounded-t pointer-events-none ${
                  isSelected ? "bg-[#b52a24] text-white" : theme.badge
                }`}
              >
                {item.label}
              </span>
            )}

            {isSelected &&
              (["nw", "ne", "sw", "se"] as ResizeHandle[]).map((handle) => (
                <div
                  key={handle}
                  aria-label={`缩放手柄 ${handle}`}
                  onPointerDown={(e) => beginDrag(e, item.key, bbox, handle)}
                  onPointerMove={handlePointerMove}
                  onPointerUp={finishDrag}
                  onPointerCancel={finishDrag}
                  style={{ cursor: HANDLE_CURSORS[handle] }}
                  className={`absolute w-3 h-3 rounded-xs bg-white border-2 border-[#b52a24] ${HANDLE_POS[handle]}`}
                />
              ))}
          </div>
        );
      })}

      {/* PPT-style smart snap guide lines (active only while dragging) */}
      {warning && <div role="status" style={(activeBox?.[1] ?? 0) < 0.5 ? { top: 4 } : { bottom: 4 }}
        className="absolute left-1/2 -translate-x-1/2 z-[260] pointer-events-none max-w-[90%] px-2 py-1 text-[11px] text-amber-950 bg-amber-100 rounded shadow-sm">
        {warning}
      </div>}
      {liveDrag &&
        snapGuides.vertical.map((x, i) => (
          <div
            key={`vx-${i}`}
            aria-hidden="true"
            style={{ left: `${x * 100}%`, zIndex: 250 }}
            className="absolute top-0 bottom-0 w-px border-l border-dashed border-[#d946ef] pointer-events-none"
          />
        ))}
      {liveDrag &&
        snapGuides.horizontal.map((y, i) => (
          <div
            key={`hy-${i}`}
            aria-hidden="true"
            style={{ top: `${(1 - y) * 100}%`, zIndex: 250 }}
            className="absolute left-0 right-0 h-px border-t border-dashed border-[#d946ef] pointer-events-none"
          />
        ))}
    </div>
  );
}

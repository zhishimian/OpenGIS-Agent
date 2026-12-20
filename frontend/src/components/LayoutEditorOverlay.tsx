import { useRef, useState } from "react";
import type { LayoutBBox, LayoutSpec } from "../types/studio";
import {
  bboxToCssPercent,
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

export function LayoutEditorOverlay({
  spec,
  selectedKey,
  onSelect,
  onCommitBbox,
}: {
  spec: LayoutSpec;
  selectedKey: LayoutElementKey | null;
  onSelect: (key: LayoutElementKey) => void;
  onCommitBbox: (key: LayoutElementKey, bbox: LayoutBBox) => void;
}) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragSession | null>(null);
  const [liveDrag, setLiveDrag] = useState<{ key: LayoutElementKey; bbox: LayoutBBox } | null>(null);
  const [hoveredKey, setHoveredKey] = useState<LayoutElementKey | null>(null);

  // Sorted largest -> smallest so smaller elements always receive higher z-index
  const elements = sortOverlayElementsByArea(listEditableElements(spec));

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
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    e.stopPropagation();
    const dxNorm = (e.clientX - drag.startX) / drag.containerWidth;
    const dyNorm = (e.clientY - drag.startY) / drag.containerHeight;
    const nextBbox =
      drag.mode === "move"
        ? moveBbox(drag.originBbox, dxNorm, dyNorm)
        : resizeBbox(drag.originBbox, drag.mode, dxNorm, dyNorm);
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
      {elements.map((item, rank) => {
        const bbox = liveDrag && liveDrag.key === item.key ? liveDrag.bbox : item.bbox!;
        const pct = bboxToCssPercent(bbox);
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
            }}
            className={`absolute cursor-move transition-colors ${
              isSelected
                ? "border-2 border-[#b52a24] bg-[#b52a24]/8 shadow-[0_0_0_1px_rgba(255,255,255,0.85)]"
                : isHovered
                  ? `border ${theme.hoverBorder} ${theme.hoverBg}`
                  : `border border-dashed ${theme.idleBorder} bg-transparent`
            }`}
          >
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
    </div>
  );
}

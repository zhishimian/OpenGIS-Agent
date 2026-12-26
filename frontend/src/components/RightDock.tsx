import { X } from "lucide-react";
import { useStudioStore } from "../store/useStudioStore";
import { ChatPanel } from "./ChatPanel";
import { LayoutComposerPane } from "./LayoutComposerPane";
import { PanelBoundary } from "./PanelBoundary";
import { SymbologyPane } from "./SymbologyPane";
import type { RightPaneTab } from "../types/studio";

const TABS: Array<{ id: RightPaneTab; label: string }> = [
  { id: "chat", label: "对话" },
  { id: "symbology", label: "符号系统" },
  { id: "layout", label: "辅助出图" },
];

export function RightDock({ onOpenResult }: { onOpenResult: (figurePath?: string, edit?: boolean) => void }) {
  const { rightPaneTab, activeLayerId, setRightPaneTab, setRightPaneOpen } = useStudioStore();

  return (
    <aside className="studio-right" aria-label="右侧工具与对话面板">
      <div className="studio-rtabs" role="tablist">
        <div className="rtab-group">
          {TABS.map(({ id, label }) => (
            <button
              key={id}
              role="tab"
              aria-selected={rightPaneTab === id}
              onClick={() => setRightPaneTab(id)}
              className="rtab-btn"
            >
              {label}
            </button>
          ))}
        </div>
        <button
          onClick={() => setRightPaneOpen(false)}
          title="折叠右侧面板"
          className="self-center p-1.5 rounded text-[#86847c] hover:text-[#181817] hover:bg-[#ecebe7]"
        >
          <X size={13} />
        </button>
      </div>

      <div className="flex-1 min-h-0 flex flex-col">
        <div className={rightPaneTab === "chat" ? "flex flex-col flex-1 min-h-0" : "hidden"}>
          <PanelBoundary name="对话">
            <ChatPanel onOpenResult={onOpenResult} />
          </PanelBoundary>
        </div>
        {rightPaneTab === "symbology" && <PanelBoundary key={activeLayerId} name="符号系统">
          <SymbologyPane />
        </PanelBoundary>}
        <div className={rightPaneTab === "layout" ? "flex-1 min-h-0" : "hidden"}>
          <PanelBoundary name="辅助出图"><LayoutComposerPane onOpenResult={onOpenResult} /></PanelBoundary>
        </div>
      </div>
    </aside>
  );
}

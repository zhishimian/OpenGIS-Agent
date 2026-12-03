import { LayoutPanelLeft, MessagesSquare, Palette, X } from "lucide-react";
import { useStudioStore } from "../store/useStudioStore";
import { ChatPanel } from "./ChatPanel";
import { LayoutComposerPane } from "./LayoutComposerPane";
import { SymbologyPane } from "./SymbologyPane";
import type { RightPaneTab } from "../types/studio";

const TABS: Array<{ id: RightPaneTab; label: string; icon: any }> = [
  { id: "chat", label: "AI 对话", icon: MessagesSquare },
  { id: "symbology", label: "符号系统", icon: Palette },
  { id: "layout", label: "辅助出图", icon: LayoutPanelLeft },
];

export function RightDock({ onOpenResult }: { onOpenResult: (figurePath?: string) => void }) {
  const { rightPaneTab, setRightPaneTab, setRightPaneOpen } = useStudioStore();

  const activeTitle = TABS.find((t) => t.id === rightPaneTab)?.label || "AI 对话";

  return (
    <aside className="studio-right" aria-label="右侧工具与对话面板">
      <div className="pane-header">
        <span>{activeTitle}</span>
        <button
          onClick={() => setRightPaneOpen(false)}
          title="折叠右侧面板"
          className="p-1 rounded hover:bg-[#dfe6e2] text-[#849299] hover:text-[#172126]"
        >
          <X size={12} />
        </button>
      </div>

      <div className="flex-1 min-h-0 flex flex-col">
        {rightPaneTab === "chat" && <ChatPanel onOpenResult={onOpenResult} />}
        {rightPaneTab === "symbology" && <SymbologyPane />}
        {rightPaneTab === "layout" && <LayoutComposerPane />}
      </div>

      <div className="h-8 px-1.5 bg-[#eef2f0] border-t border-[#d8e0dc] flex items-center gap-1 shrink-0">
        {TABS.map(({ id, label, icon: Icon }) => {
          const active = rightPaneTab === id;
          return (
            <button
              key={id}
              onClick={() => setRightPaneTab(id)}
              className={`flex-1 h-6 rounded-[3px] flex items-center justify-center gap-1 text-[11px] transition-colors ${
                active
                  ? "bg-white text-[#0f766e] font-semibold border border-[#99d5cd]"
                  : "text-[#4b5b63] hover:bg-[#e2e8e5]"
              }`}
            >
              <Icon size={12} />
              <span>{label}</span>
            </button>
          );
        })}
      </div>
    </aside>
  );
}

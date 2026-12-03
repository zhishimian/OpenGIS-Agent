import { useEffect, useState } from "react";
import { Code2, Image as ImageIcon, Loader2, Map as MapIcon, MessagesSquare, X } from "lucide-react";
import { CodeEvidencePanel } from "./components/CodeEvidencePanel";
import { ContentsPane } from "./components/ContentsPane";
import { FigureWorkbench } from "./components/FigureWorkbench";
import { MapCanvas } from "./components/MapCanvas";
import { RibbonBar } from "./components/RibbonBar";
import { RightDock } from "./components/RightDock";
import { SettingsModal } from "./components/SettingsModal";
import { TopBar } from "./components/TopBar";
import { useStudioStore } from "./store/useStudioStore";

export default function App() {
  const {
    ready,
    initError,
    activeTab,
    setActiveTab,
    figures,
    leftPaneOpen,
    rightPaneOpen,
    toast,
    setToast,
    bootstrap,
  } = useStudioStore();

  const [figurePath, setFigurePath] = useState<string | undefined>();
  const [leftWidth, setLeftWidth] = useState(246);
  const [rightWidth, setRightWidth] = useState(356);
  const [mobileChat, setMobileChat] = useState(false);
  const [folderOpen, setFolderOpen] = useState(false);

  const clampLeft = (w: number) => setLeftWidth(Math.max(185, Math.min(360, w)));
  const clampRight = (w: number) => setRightWidth(Math.max(280, Math.min(520, w)));

  useEffect(() => {
    void bootstrap();
  }, []);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(id);
  }, [toast]);

  if (!ready) {
    return (
      <div className="h-screen w-screen flex flex-col items-center justify-center bg-[#f8faf9] text-[#172126] gap-3">
        {initError ? (
          <div className="max-w-md text-center space-y-2 p-6 bg-white rounded-md border border-[#d8e0dc] shadow-sm">
            <div className="text-rose-600 font-semibold">无法启动 OpenGIS Studio</div>
            <div className="text-xs text-[#4b5b63]">{initError}</div>
            <button onClick={() => void bootstrap()} className="mt-2 px-4 py-1.5 rounded bg-[#0f766e] text-white text-xs font-medium cursor-pointer">
              重试连接
            </button>
          </div>
        ) : (
          <>
            <Loader2 className="w-7 h-7 animate-spin text-[#0f766e]" />
            <span className="text-xs text-[#4b5b63]">正在连接本地空间引擎…</span>
          </>
        )}
      </div>
    );
  }

  return (
    <div
      className="studio-shell"
      style={{
        "--left-width": `${leftWidth}px`,
        "--right-width": `${rightWidth}px`,
      } as React.CSSProperties}
      data-left-open={leftPaneOpen}
      data-right-open={rightPaneOpen}
      data-mobile-chat={mobileChat}
    >
      <TopBar folderOpen={folderOpen} setFolderOpen={setFolderOpen} />
      <RibbonBar />

      <main className="studio-body">
        <ContentsPane />

        <div
          className="pane-splitter splitter-left"
          role="separator"
          tabIndex={0}
          aria-label="左侧内容栏宽度"
          aria-orientation="vertical"
          aria-valuenow={leftWidth}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              e.preventDefault();
              clampLeft(leftWidth + (e.key === "ArrowLeft" ? -16 : 16));
            }
          }}
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) clampLeft(e.clientX);
          }}
        />

        <section className="studio-center">
          <div className="center-tabs">
            {(
              [
                { tab: "map", label: "地图视图", Icon: MapIcon },
                { tab: "figures", label: "成图版面", Icon: ImageIcon },
                { tab: "code", label: "代码证据", Icon: Code2 },
              ] as const
            ).map(({ tab, label, Icon }) => (
              <button
                key={tab}
                className="center-tab"
                aria-pressed={activeTab === tab}
                onClick={() => {
                  setActiveTab(tab);
                  setMobileChat(false);
                }}
              >
                <Icon size={12} />
                <span>{label}</span>
                {tab === "figures" && figures.length > 0 && (
                  <span className="text-[10px] px-1 rounded bg-[#eaf5f3] text-[#0f766e]">{figures.length}</span>
                )}
              </button>
            ))}

            <button
              className="md:hidden ml-auto px-2 text-[11px] text-[#0f766e] flex items-center gap-1"
              onClick={() => setMobileChat((v) => !v)}
            >
              <MessagesSquare size={12} />
              <span>{mobileChat ? "返回视口" : "对话"}</span>
            </button>
          </div>

          <div className="flex-1 min-h-0 relative">
            <div className={activeTab === "map" ? "h-full" : "hidden"}>
              <MapCanvas onSwitchFolder={() => setFolderOpen(true)} />
            </div>
            {activeTab === "figures" && <FigureWorkbench selectedPath={figurePath} onSelect={setFigurePath} />}
            {activeTab === "code" && <CodeEvidencePanel />}
          </div>
        </section>

        <div
          className="pane-splitter splitter-right"
          role="separator"
          tabIndex={0}
          aria-label="右侧面板宽度"
          aria-orientation="vertical"
          aria-valuenow={rightWidth}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              e.preventDefault();
              clampRight(rightWidth + (e.key === "ArrowLeft" ? 16 : -16));
            }
          }}
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
              clampRight(window.innerWidth - e.clientX);
            }
          }}
        />

        <RightDock
          onOpenResult={(path) => {
            setFigurePath(path);
            setMobileChat(false);
          }}
        />
      </main>

      <SettingsModal />

      {toast && (
        <div className="fixed bottom-9 left-1/2 -translate-x-1/2 z-50 bg-[#172126] text-white text-xs px-4 py-1.5 rounded-full shadow-lg flex items-center gap-2">
          <span>{toast}</span>
          <button onClick={() => setToast(null)} className="text-slate-400 hover:text-white cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}

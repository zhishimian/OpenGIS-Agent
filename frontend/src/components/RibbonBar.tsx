import {
  BoxSelect,
  Code2,
  Crosshair,
  FolderPlus,
  Focus,
  Hand,
  Hexagon,
  Image as ImageIcon,
  Layers,
  LayoutPanelLeft,
  Map as MapIcon,
  MessagesSquare,
  MousePointerClick,
  Palette,
  Table2,
} from "lucide-react";
import { api } from "../api/client";
import { useStudioStore } from "../store/useStudioStore";
import type { BasemapKind, MapToolMode } from "../types/studio";

const MAP_TOOLS: Array<{ id: MapToolMode; icon: any; label: string }> = [
  { id: "pan", icon: Hand, label: "漫游" },
  { id: "identify", icon: Crosshair, label: "点查" },
  { id: "bbox", icon: BoxSelect, label: "框选" },
  { id: "polygon", icon: Hexagon, label: "绘面" },
  { id: "select_fid", icon: MousePointerClick, label: "点选" },
];

export function RibbonBar() {
  const {
    isTauri,
    layers,
    activeLayerId,
    figures,
    activeTab,
    mapTool,
    basemap,
    leftPaneOpen,
    rightPaneOpen,
    rightPaneTab,
    pickerOpen,
    attachAndAddLayer,
    setActiveTab,
    setMapTool,
    setBasemap,
    setLeftPaneOpen,
    setRightPaneOpen,
    setRightPaneTab,
    setPickerOpen,
    setAttrLayerPath,
    focusResultLayers,
    setToast,
  } = useStudioStore();

  const activeLayer = layers.find((l) => l.id === activeLayerId) ?? layers[0] ?? null;

  const openData = async () => {
    if (!isTauri) {
      setActiveTab("map");
      setPickerOpen(!pickerOpen);
      return;
    }
    try {
      const paths = await api.pickNativeSpatialFiles();
      for (const p of paths) await attachAndAddLayer(p);
      setActiveTab("map");
    } catch (err: any) {
      setToast(err?.message || "无法打开数据文件");
    }
  };

  return (
    <div className="studio-ribbon" role="toolbar" aria-label="地图与工作区工具带">
      {/* Group 1: 数据与内容 */}
      <div className="ribbon-group">
        <div className="ribbon-row">
          <button className="ribbon-btn" onClick={() => void openData()} title="从工作目录或本机加载空间数据">
            <FolderPlus size={16} />
            <span>加载数据</span>
          </button>
          <button
            className="ribbon-btn"
            aria-pressed={leftPaneOpen}
            onClick={() => setLeftPaneOpen(!leftPaneOpen)}
            title="显示或隐藏左侧内容图层栏"
          >
            <Layers size={16} />
            <span>内容栏</span>
          </button>
          <button
            className="ribbon-btn"
            disabled={!activeLayer || activeLayer.kind !== "vector"}
            onClick={() => {
              if (activeLayer?.kind === "vector") {
                setActiveTab("map");
                setAttrLayerPath(activeLayer.path);
              }
            }}
            title="查看当前选中矢量图层的属性表"
          >
            <Table2 size={16} />
            <span>属性表</span>
          </button>
        </div>
        <div className="ribbon-label">数据与内容</div>
      </div>

      {/* Group 2: 主视口切换（控制中间区） */}
      <div className="ribbon-group">
        <div className="ribbon-row">
          <button
            className="ribbon-btn"
            aria-pressed={activeTab === "map"}
            onClick={() => setActiveTab("map")}
          >
            <MapIcon size={16} />
            <span>地图视图</span>
          </button>
          <button
            className="ribbon-btn"
            aria-pressed={activeTab === "figures"}
            onClick={() => setActiveTab("figures")}
          >
            <ImageIcon size={16} />
            <span>成图版面</span>
            {figures.length > 0 && <span className="ribbon-badge">{figures.length}</span>}
          </button>
          <button
            className="ribbon-btn"
            aria-pressed={activeTab === "code"}
            onClick={() => setActiveTab("code")}
          >
            <Code2 size={16} />
            <span>代码证据</span>
          </button>
        </div>
        <div className="ribbon-label">主视口</div>
      </div>

      {/* Group 3: 导航与交互 */}
      <div className="ribbon-group">
        <div className="ribbon-row">
          {MAP_TOOLS.map(({ id, icon: Icon, label }) => (
            <button
              key={id}
              className="ribbon-btn"
              aria-pressed={activeTab === "map" && mapTool === id}
              onClick={() => {
                setActiveTab("map");
                setMapTool(id);
              }}
              title={label}
            >
              <Icon size={16} />
              <span>{label}</span>
            </button>
          ))}
          <button
            className="ribbon-btn"
            disabled={layers.length === 0}
            onClick={() => {
              setActiveTab("map");
              focusResultLayers();
            }}
            title="缩放到成果或全部图层范围"
          >
            <Focus size={16} />
            <span>全图</span>
          </button>
        </div>
        <div className="ribbon-label">地图交互</div>
      </div>

      {/* Group 4: 底图与右侧停靠面板 */}
      <div className="ribbon-group">
        <div className="ribbon-row gap-1.5">
          <div className="flex flex-col justify-center gap-1 px-1">
            <select
              aria-label="底图"
              value={basemap}
              onChange={(e) => setBasemap(e.target.value as BasemapKind)}
              className="h-6 px-1.5 text-[11px] rounded border border-[#d8e0dc] bg-white text-[#172126]"
            >
              <option value="offline">浅灰底图</option>
              <option value="positron">Carto 浅色</option>
              <option value="dark">Carto 深色</option>
              <option value="osm">OpenStreetMap</option>
            </select>
          </div>
          <button
            className="ribbon-btn"
            aria-pressed={rightPaneOpen && rightPaneTab === "symbology"}
            onClick={() => {
              if (rightPaneOpen && rightPaneTab === "symbology") {
                setRightPaneOpen(false);
              } else {
                setRightPaneTab("symbology");
              }
            }}
            title="在右侧打开/切换符号系统"
          >
            <Palette size={16} />
            <span>符号系统</span>
          </button>
          <button
            className="ribbon-btn"
            aria-pressed={rightPaneOpen && rightPaneTab === "layout"}
            onClick={() => {
              if (rightPaneOpen && rightPaneTab === "layout") {
                setRightPaneOpen(false);
              } else {
                setRightPaneTab("layout");
              }
            }}
            title="在右侧打开/切换辅助出图规格卡"
          >
            <LayoutPanelLeft size={16} />
            <span>辅助出图</span>
          </button>
          <button
            className="ribbon-btn"
            aria-pressed={rightPaneOpen && rightPaneTab === "chat"}
            onClick={() => {
              if (rightPaneOpen && rightPaneTab === "chat") {
                setRightPaneOpen(false);
              } else {
                setRightPaneTab("chat");
              }
            }}
            title="在右侧打开/隐藏 AI 对话面板"
          >
            <MessagesSquare size={16} />
            <span>AI 助手</span>
          </button>
        </div>
        <div className="ribbon-label">底图与面板</div>
      </div>
    </div>
  );
}

import { useEffect, useState } from "react";
import { FolderOpen, Plus, Settings } from "lucide-react";
import { api } from "../api/client";
import { useStudioStore } from "../store/useStudioStore";

export function TopBar({
  folderOpen,
  setFolderOpen,
}: {
  folderOpen: boolean;
  setFolderOpen: (value: boolean) => void;
}) {
  const {
    isTauri,
    projectDir,
    sessions,
    activeSessionId,
    usage,
    env,
    switchProject,
    selectSession,
    createNewSession,
    setSettingsOpen,
    setToast,
  } = useStudioStore();

  const [folderInput, setFolderInput] = useState(projectDir);
  const [newSessPromptOpen, setNewSessPromptOpen] = useState(false);
  const [newSessName, setNewSessName] = useState("");

  useEffect(() => {
    if (folderOpen) setFolderInput(projectDir);
  }, [folderOpen, projectDir]);

  const handleOpenFolder = async () => {
    if (isTauri) {
      const picked = await api.pickNativeFolder();
      if (picked) {
        try {
          await switchProject(picked);
        } catch (err: any) {
          setToast(err?.message || "切换目录失败");
        }
      }
      return;
    }
    setFolderInput(projectDir);
    setFolderOpen(true);
  };

  const handleSubmitFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!folderInput.trim()) return;
    try {
      await switchProject(folderInput.trim());
      setFolderOpen(false);
    } catch (err: any) {
      setToast(err?.message || "目录无效");
    }
  };

  const handleCreateSession = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await createNewSession(newSessName.trim() || undefined);
      setNewSessName("");
      setNewSessPromptOpen(false);
    } catch (err: any) {
      setToast(err?.message || "新建会话失败");
    }
  };

  return (
    <header className="studio-header">
      <div className="studio-brand">
        <img
          src="/pixel-earth.png"
          alt="OpenGIS Studio"
          width={22}
          height={22}
          className="size-[22px] object-contain [image-rendering:pixelated]"
        />
        <strong>
          OpenGIS <span>Studio</span>
        </strong>
      </div>

      <button className="project-button" title={projectDir} onClick={handleOpenFolder}>
        <FolderOpen size={14} className="text-[#0f766e] shrink-0" />
        <span>{projectDir.split(/[\\/]/).filter(Boolean).pop() || projectDir || "工作目录"}</span>
      </button>

      <div className="session-controls">
        <select
          aria-label="分析会话"
          value={activeSessionId}
          onChange={(e) => void selectSession(e.target.value)}
        >
          {sessions.map((session) => (
            <option key={session.session_id} value={session.session_id}>
              {/^[0-9a-f]{12}$/.test(session.session_id)
                ? session.title || `会话 · ${session.session_id.slice(-4)}`
                : session.session_id}
              {session.waiting ? " · 待确认" : session.busy ? " · 运行中" : ""}
            </option>
          ))}
        </select>

        <button className="icon-btn" title="新建会话" aria-label="新建会话" onClick={() => setNewSessPromptOpen(true)}>
          <Plus size={14} />
        </button>

        <span
          className="hidden sm:inline-block text-[11px] text-[#4b5b63] px-1.5 font-mono"
          title={`缓存命中 ${(usage.cache_hit_ratio * 100).toFixed(1)}% · 输入 ${usage.prompt_tokens} · 输出 ${usage.completion_tokens}`}
        >
          ¥{usage.estimated_cny.toFixed(2)}
        </span>

        <button
          className="icon-btn"
          aria-label="工作台设置"
          title={env?.credentials.model || "模型与偏好设置"}
          onClick={() => setSettingsOpen(true)}
        >
          <Settings size={14} />
        </button>
      </div>

      {folderOpen && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <form onSubmit={handleSubmitFolder} className="bg-white text-slate-900 rounded-md shadow-xl border border-[#d8e0dc] w-full max-w-md p-4 space-y-3">
            <h3 className="font-semibold text-sm">切换工作目录</h3>
            <input
              type="text"
              value={folderInput}
              onChange={(e) => setFolderInput(e.target.value)}
              className="w-full border border-[#d8e0dc] rounded px-2.5 py-1.5 text-xs font-mono focus:outline-none focus:border-[#0f766e]"
              placeholder="输入绝对路径，如 D:/gis_project"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setFolderOpen(false)} className="px-3 py-1.5 text-xs rounded border border-[#d8e0dc]">
                取消
              </button>
              <button type="submit" className="px-3 py-1.5 text-xs rounded bg-[#0f766e] text-white hover:bg-[#115e59]">
                切换
              </button>
            </div>
          </form>
        </div>
      )}

      {newSessPromptOpen && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <form onSubmit={handleCreateSession} className="bg-white text-slate-900 rounded-md shadow-xl border border-[#d8e0dc] w-full max-w-sm p-4 space-y-3">
            <h3 className="font-semibold text-sm">新建会话</h3>
            <input
              type="text"
              value={newSessName}
              onChange={(e) => setNewSessName(e.target.value)}
              className="w-full border border-[#d8e0dc] rounded px-2.5 py-1.5 text-xs focus:outline-none focus:border-[#0f766e]"
              placeholder="名称（可留空）"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setNewSessPromptOpen(false)} className="px-3 py-1.5 text-xs rounded border border-[#d8e0dc]">
                取消
              </button>
              <button type="submit" className="px-3 py-1.5 text-xs rounded bg-[#0f766e] text-white hover:bg-[#115e59]">
                创建
              </button>
            </div>
          </form>
        </div>
      )}
    </header>
  );
}

import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Compass,
  Crosshair,
  FileCode2,
  Image as ImageIcon,
  Layers,
  Loader2,
  Send,
  Square,
  X,
} from "lucide-react";
import { useStudioStore } from "../store/useStudioStore";

export function ChatPanel({ onOpenResult }: { onOpenResult: (figurePath?: string) => void }) {
  const {
    executionPolicy, setExecutionPolicy,
    plan,
    messages, executions,
    toolFeed,
    busy,
    waiting,
    chatDraft,
    pendingChatMention,
    layers,
    files,
    selectedLayerPaths,
    selectedFids,
    activeLayerId,
    drawnBboxWgs84,
    clickedPointWgs84,
    figureAnnotations,
    figures,
    inheritLayoutSpec,
    setInheritLayoutSpec,
    sendMessage,
    replyCheckpoint,
    stopRun,
    cancelCheckpoint,
    toggleLayerSelectedForContext,
    clearPendingChatMention,
    setSelectedFids,
    setDrawnAoi,
    setClickedPoint,
    removeFigureAnnotation,
    addLayerByPath,
    setActiveTab,
    setSelectedExecId,
    setChatDraft,
  } = useStudioStore();

  const [input, setInput] = useState("");
  const [planOpen, setPlanOpen] = useState(true);
  const [customReply, setCustomReply] = useState("");
  const [mentionState, setMentionState] = useState<{ start: number; end: number; query: string } | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (chatDraft && useStudioStore.getState().chatDraft === chatDraft) {
      setInput((prev) => (prev.trim() ? `${prev.trim()}\n${chatDraft}` : chatDraft));
      setChatDraft("");
    }
  }, [chatDraft, setChatDraft]);

  useEffect(() => {
    if (!pendingChatMention || useStudioStore.getState().pendingChatMention !== pendingChatMention) return;
    const token = pendingChatMention.text;
    const el = textareaRef.current;
    setInput((prev) => {
      const start = el && typeof el.selectionStart === "number" ? el.selectionStart : prev.length;
      const end = el && typeof el.selectionEnd === "number" ? el.selectionEnd : prev.length;
      const before = prev.slice(0, start);
      const after = prev.slice(end);
      const lead = before.length > 0 && !/\s$/.test(before) ? " " : "";
      const trail = after.length > 0 && !/^\s/.test(after) ? " " : " ";
      const inserted = `${lead}${token}${trail}`;
      const nextPos = start + inserted.length;
      requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.focus();
          textareaRef.current.setSelectionRange(nextPos, nextPos);
        }
      });
      return `${before}${inserted}${after}`;
    });
    clearPendingChatMention();
  }, [pendingChatMention, clearPendingChatMention]);

  const mentionCandidates = (() => {
    const seen = new Set<string>();
    const list: Array<{ path: string; name: string; kind: string }> = [];
    for (const l of layers) {
      if (!seen.has(l.path)) {
        seen.add(l.path);
        list.push({ path: l.path, name: l.name, kind: l.kind });
      }
    }
    for (const f of files || []) {
      const p = f.path;
      if (p && !seen.has(p)) {
        seen.add(p);
        list.push({ path: p, name: f.name || p.split(/[\\/]/).pop() || p, kind: f.kind || "file" });
      }
    }
    if (!mentionState) return [];
    const q = mentionState.query.trim().toLowerCase();
    return (q ? list.filter((x) => x.name.toLowerCase().includes(q) || x.path.toLowerCase().includes(q)) : list).slice(0, 8);
  })();

  const applyMentionCandidate = (cand: { path: string; name: string }) => {
    if (!mentionState) return;
    const before = input.slice(0, mentionState.start);
    const after = input.slice(mentionState.end);
    const token = `@${cand.name} `;
    const next = `${before}${token}${after}`;
    const pos = before.length + token.length;
    setInput(next);
    setMentionState(null);
    setMentionIndex(0);
    if (!selectedLayerPaths.includes(cand.path)) {
      toggleLayerSelectedForContext(cand.path);
    }
    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(pos, pos);
      }
    });
  };

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages.length, toolFeed.length, waiting]);

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = input.trim();
    if (!text || useStudioStore.getState().busy) return;
    setInput("");
    const sent = waiting ? await replyCheckpoint(text) : await sendMessage(text);
    if (!sent) setInput((current) => current || text);
  };

  const completedSteps = plan.steps.filter((s) => s.status === "completed").length;

  const checkpointTitle: Record<string, string> = {
    plan_approval: "执行方案审批",
    cartography_review: "成图审阅与交互精修",
    parameter_tuning: "分析参数确认",
    clarification: "数据与口径确认",
  };

  return (
    <section className="flex flex-col flex-1 bg-[#fbfbfa] min-w-0 min-h-0">
      {plan.steps.length > 0 && (
        <div className="border-b border-[#ecebe6] bg-[#f4f4f1] shrink-0">
          <button
            onClick={() => setPlanOpen((v) => !v)}
            className="w-full px-4 py-2.5 flex items-center justify-between text-xs font-medium text-[#181817] hover:bg-[#ecebe7] cursor-pointer"
          >
            <div className="flex items-center gap-2 min-w-0">
              {planOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              <span className="truncate">{plan.goal || "执行计划"}</span>
            </div>
            <span className="text-xs text-[#575650] tabular shrink-0">
              {completedSteps}/{plan.steps.length}
            </span>
          </button>
          {planOpen && (
            <div className="px-4 pb-3 space-y-1.5 max-h-36 overflow-y-auto">
              {plan.steps.map((step, i) => (
                <div key={i} className="flex items-start gap-2 text-xs text-[#575650]">
                  {step.status === "completed" ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#181817] mt-0.5 shrink-0" />
                  ) : step.status === "in_progress" ? (
                    <Loader2 className="w-3.5 h-3.5 text-[#b52a24] animate-spin mt-0.5 shrink-0" />
                  ) : (
                    <Circle className="w-3.5 h-3.5 text-[#dfded8] mt-0.5 shrink-0" />
                  )}
                  <span className={step.status === "completed" ? "line-through text-[#86847c]" : ""}>{step.content}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div ref={scrollRef} className="flex-1 overflow-y-auto p-5 space-y-5 text-[13px]">
        {messages.map((msg, idx) => {
          if (msg.role === "user" && msg.origin !== "program") {
            return (
              <div key={idx} className="px-3.5 py-3 bg-[#f4f4f1] border-l-2 border-[#181817] text-[#181817] text-[13px] whitespace-pre-wrap leading-relaxed">
                {msg.content}
              </div>
            );
          }

          if (msg.role === "assistant") {
            const calls: any[] = msg.tool_calls || [];
            if (calls.length > 0) {
              return (
                <div key={idx} className="space-y-2 pl-3.5 border-l border-[#dfded8]">
                  {calls.map((tc, slot) => {
                    const execution = executions.find((row) => row.sources?.assistant_index === idx && row.sources.call_slot === slot);
                    const fnName = tc.function?.name || "tool";
                    const toolMsg = messages.find((m, mIdx) => mIdx > idx && m.role === "tool" && m.tool_call_id === tc.id);
                    let parsed: any = null;
                    if (toolMsg && typeof toolMsg.content === "string") {
                      try {
                        parsed = JSON.parse(toolMsg.content);
                      } catch {
                        parsed = null;
                      }
                    }
                    const outputs: any[] = Array.isArray(parsed?.outputs) ? parsed.outputs : [];
                    return (
                      <div key={tc.id} className="text-xs space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[#181817]">{fnName}</span>
                          <div className="flex items-center gap-2.5 text-[#575650]">
                            {fnName === "run_python_script" && execution && (
                              <button
                                onClick={() => {
                                  setSelectedExecId(execution.execution_id);
                                  setActiveTab("code");
                                  onOpenResult();
                                }}
                                className="text-xs text-[#575650] hover:text-[#181817] flex items-center gap-1 cursor-pointer"
                              >
                                <FileCode2 className="w-3 h-3" /> {parsed?.ok === false ? "日志" : "代码"}
                              </button>
                            )}
                            {parsed && (
                              <span className={parsed.ok === false ? "text-[#b52a24]" : "text-[#575650]"}>
                                {parsed.ok === false ? "异常" : "完成"}
                              </span>
                            )}
                          </div>
                        </div>
                        {outputs.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {outputs.slice(0, 6).map((out, oIdx) => {
                              const p = out?.path;
                              if (!p) return null;
                              const name = String(p).split(/[\\/]/).pop();
                              const isFig = /\.(png|svg|jpg)$/i.test(String(p));
                              const isMap = /\.(shp|gpkg|geojson|fgb|tif|tiff)$/i.test(String(p));
                              return (
                                <button
                                  key={oIdx}
                                  onClick={() => {
                                    if (isFig) { setActiveTab("figures"); onOpenResult(p); }
                                    else if (isMap) {
                                      void addLayerByPath(p);
                                      setActiveTab("map");
                                      onOpenResult();
                                    }
                                  }}
                                  className="text-xs px-2 py-0.5 rounded bg-white border border-[#dfded8] text-[#575650] hover:border-[#181817] hover:text-[#181817] truncate max-w-[210px] cursor-pointer"
                                  title={p}
                                >
                                  {name}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            }

            if (msg.content) {
              return (
                <div key={idx} className="text-[#181817] text-[13px] whitespace-pre-wrap leading-relaxed">
                  {msg.content}
                </div>
              );
            }
          }
          return null;
        })}

        {busy && (
          <div className="rounded-lg border border-sky-200 bg-sky-50/70 p-2.5 text-xs space-y-1.5">
            <div className="flex items-center gap-2 text-sky-700 font-medium">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>Agent 正在思考并执行空间步骤…</span>
            </div>
            {toolFeed.length > 0 && <details><summary className="cursor-pointer">工具调用（{toolFeed.length}）</summary>
              {toolFeed.map((t) => (
                <div key={t.id} className="flex items-center justify-between text-[11px] text-slate-600 font-mono pl-5">
                  <span>{t.tool}</span>
                  <span>{t.status === "running" ? "执行中" : `${((t.elapsedMs || 0) / 1000).toFixed(1)}s`}</span>
                </div>
              ))}</details>}
          </div>
        )}

        {waiting && !busy && (
          <div className="rounded-xl border-2 border-amber-400 bg-amber-50/80 p-3 space-y-2.5 shadow-sm">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-amber-900">
                {checkpointTitle[waiting.checkpoint_kind || "clarification"] || "人机确认检查点"}
              </span>
              <button onClick={() => void cancelCheckpoint()} className="text-[11px] text-slate-500 hover:text-rose-600 cursor-pointer">
                取消任务
              </button>
            </div>
            <p className="text-xs text-slate-800 whitespace-pre-wrap leading-relaxed">{waiting.question || waiting.summary}</p>
            {waiting.options && waiting.options.length > 0 && (
              <div className="space-y-1.5">
                {waiting.options.map((opt) => (
                  <button
                    key={opt.id}
                    onClick={() => void replyCheckpoint(customReply.trim(), opt.id)}
                    className={`w-full text-left px-3 py-2 rounded-lg border text-xs transition cursor-pointer ${opt.recommended
                      ? "bg-white border-sky-500 hover:bg-sky-50 text-slate-900 font-medium"
                      : "bg-white/80 border-slate-200 hover:bg-white text-slate-700"
                      }`}
                  >
                    <div className="flex items-center justify-between">
                      <span>{opt.label}</span>
                      {opt.recommended && <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-100 text-sky-700">推荐</span>}
                    </div>
                    {opt.description && <div className="text-[11px] text-slate-500 mt-0.5">{opt.description}</div>}
                  </button>
                ))}
              </div>
            )}
            <div className="flex gap-1.5">
              <input
                value={customReply}
                onChange={(e) => setCustomReply(e.target.value)}
                placeholder="或补充自定义意见（可同步在右侧成图上圈注）"
                className="flex-1 bg-white border border-amber-300 rounded px-2.5 py-1.5 text-xs focus:outline-none focus:border-sky-500"
              />
              <button
                onClick={() => {
                  if (customReply.trim() || figureAnnotations.length > 0) {
                    void replyCheckpoint(customReply.trim() || "请根据附带的图上圈注继续修改。");
                    setCustomReply("");
                  }
                }}
                className="px-3 py-1.5 rounded bg-amber-600 hover:bg-amber-500 text-white text-xs font-medium cursor-pointer"
              >
                提交
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Context Chips Strip */}
      {(selectedLayerPaths.length > 0 ||
        drawnBboxWgs84 ||
        selectedFids.length > 0 ||
        clickedPointWgs84 ||
        figureAnnotations.length > 0 ||
        figures.some((f) => f.layout_spec_path)) && (
          <div className="px-3 py-1.5 bg-slate-50 border-t border-slate-200 flex flex-wrap gap-1.5 shrink-0">
            {figures.some((f) => f.layout_spec_path) && (
              <button
                type="button"
                aria-pressed={inheritLayoutSpec}
                onClick={() => setInheritLayoutSpec(!inheritLayoutSpec)}
                className={`inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full border cursor-pointer ${
                  inheritLayoutSpec
                    ? "bg-[#eaf5f3] border-[#0f766e] text-[#0f766e] font-medium"
                    : "bg-white border-slate-200 text-slate-600 hover:bg-slate-100"
                }`}
              >
                沿用上一版版面设计
              </button>
            )}
            {selectedLayerPaths.map((p) => (
              <span key={p} className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-sky-100 text-sky-800">
                <Layers className="w-3 h-3" />
                {p.split(/[\\/]/).pop()}
                <button onClick={() => toggleLayerSelectedForContext(p)} className="hover:text-rose-600 cursor-pointer">
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
            {drawnBboxWgs84 && (
              <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800">
                <Compass className="w-3 h-3" />
                AOI 范围
                <button onClick={() => setDrawnAoi(null, null)} className="hover:text-rose-600 cursor-pointer">
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
            {selectedFids.length > 0 && (
              <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                {layers.find((l) => l.id === activeLayerId)?.name} · 已选 {selectedFids.length} 项
                {layers.some((l) => l.id === activeLayerId && !(selectedLayerPaths.length ? selectedLayerPaths.includes(l.path) : l.visible)) && "（未参与）"}
                <button onClick={() => setSelectedFids([])} className="hover:text-rose-600 cursor-pointer">
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
            {clickedPointWgs84 && (
              <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-teal-100 text-teal-800">
                <Crosshair className="w-3 h-3" />
                {clickedPointWgs84[0].toFixed(3)}, {clickedPointWgs84[1].toFixed(3)}
                <button onClick={() => setClickedPoint(null)} className="hover:text-rose-600 cursor-pointer">
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
            {figureAnnotations.map((ann) => (
              <span key={ann.id} className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 max-w-[200px]">
                <ImageIcon className="w-3 h-3 shrink-0" />
                <span className="truncate">图注：{ann.note}</span>
                <button onClick={() => removeFigureAnnotation(ann.id)} className="hover:text-rose-950 shrink-0 cursor-pointer">
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>
        )}

      {messages.length === 0 && !busy && !waiting && (
        <div className="px-5 py-6 text-center space-y-3 text-[#86847c] text-xs">
          <div className="text-[13px] font-medium text-[#181817]">空间分析与制图工作台</div>
          <button
            onClick={() => setInput("列出工作目录中的空间数据")}
            className="px-3.5 py-1.5 rounded border border-[#dfded8] bg-white hover:bg-[#f4f4f1] text-[#181817] text-xs"
          >
            列出工作区空间数据 ↗
          </button>
        </div>
      )}
      <div className="relative px-4 py-3 border-t border-[#dfded8] bg-[#fbfbfa] space-y-2.5 shrink-0">
        {mentionState && mentionCandidates.length > 0 && (
          <div
            role="listbox"
            aria-label="引用图层或文件"
            className="absolute bottom-full left-4 right-4 mb-1 z-30 max-h-48 overflow-y-auto rounded-md border border-[#d8e0dc] bg-white shadow-lg p-1 text-xs"
          >
            {mentionCandidates.map((cand, idx) => (
              <button
                key={cand.path}
                type="button"
                role="option"
                aria-selected={idx === mentionIndex}
                onMouseDown={(e) => {
                  e.preventDefault();
                  applyMentionCandidate(cand);
                }}
                className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded text-left cursor-pointer ${
                  idx === mentionIndex ? "bg-[#eaf5f3] text-[#0f766e]" : "hover:bg-[#f4f7f6] text-[#172126]"
                }`}
              >
                <span className="truncate font-medium">@{cand.name}</span>
                <span className="text-[10px] text-[#6c7b82] shrink-0">{cand.kind}</span>
              </button>
            ))}
          </div>
        )}
        <textarea
          ref={textareaRef}
          rows={2}
          value={input}
          onChange={(e) => {
            const val = e.target.value;
            const pos = e.target.selectionStart ?? val.length;
            setInput(val);
            const before = val.slice(0, pos);
            const match = before.match(/(?:^|\s)@([^\s@]*)$/);
            if (match) {
              const query = match[1] ?? "";
              setMentionState({ start: pos - query.length - 1, end: pos, query });
              setMentionIndex(0);
            } else {
              setMentionState(null);
            }
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (mentionState && mentionCandidates.length > 0) {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setMentionIndex((i) => (i + 1) % mentionCandidates.length);
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setMentionIndex((i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length);
                return;
              }
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                const pick = mentionCandidates[mentionIndex] ?? mentionCandidates[0];
                if (pick) applyMentionCandidate(pick);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setMentionState(null);
                return;
              }
            }
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void handleSend();
            }
          }}
          placeholder={waiting ? "输入补充指令…（输入 @ 引用图层）" : "描述空间分析或制图要求…（输入 @ 引用图层）"}
          aria-label="任务描述"
          className="w-full resize-none border border-[#dfded8] rounded bg-white px-3 py-2.5 text-[13px] text-[#181817] placeholder:text-[#86847c] focus:outline-none focus:border-[#181817]"
        />
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-3 text-xs">
            {(
              [
                { id: "auto", label: "自动" },
                { id: "plan_first", label: "先审计划" },
                { id: "step_review", label: "精修" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setExecutionPolicy(opt.id)}
                className={`cursor-pointer ${
                  executionPolicy === opt.id
                    ? "text-[#181817] font-medium underline underline-offset-4"
                    : "text-[#86847c] hover:text-[#181817]"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {busy ? (
            <button
              type="button"
              onClick={() => void stopRun()}
              className="h-7 px-3.5 rounded bg-[#181817] hover:opacity-90 text-white text-xs font-medium flex items-center gap-1.5 shrink-0 cursor-pointer"
            >
              <Square className="w-3 h-3 fill-current" />
              停止
            </button>
          ) : (
            <button
              type="submit"
              onClick={() => void handleSend()}
              disabled={!input.trim()}
              className="h-7 px-3.5 rounded bg-[#b52a24] hover:opacity-90 disabled:opacity-40 text-white text-xs font-medium flex items-center gap-1.5 shrink-0 cursor-pointer"
            >
              <Send className="w-3 h-3" />
              发送
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

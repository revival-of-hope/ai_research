import { BookOpen, Check, ChevronDown, GitBranch, MessageSquareText, Settings2, Users } from "lucide-react";
import { useState } from "react";

import { workspaceActionActive, workspaceActionClass, workspaceActionIdle } from "@/components/shell/workspace-navigation";
import type { ResearchMode } from "@/lib/types";
import { cn } from "@/lib/utils";

export type ResearchControlsProps = {
  mode: ResearchMode;
  maxAgents: number;
  maxDepth: number;
  disabled: boolean;
  onModeChange: (mode: ResearchMode) => void;
  onMaxAgentsChange: (count: number) => void;
  onMaxDepthChange: (depth: number) => void;
  onNewResearch?: () => void;
  mobile?: boolean;
  onCloseMobile?: () => void;
};

const modes = [
  { id: "deep", title: "深度研究", detail: "多智能体协作", icon: BookOpen },
  { id: "quick", title: "快速问答", detail: "单模型直接回答", icon: MessageSquareText },
] as const;

export function ResearchControls(props: ResearchControlsProps) {
  const [open, setOpen] = useState(false);
  const current = modes.find((item) => item.id === props.mode) ?? modes[0];

  function openResearch() {
    setOpen(false);
    if (props.disabled) return;
    props.onNewResearch?.();
    props.onCloseMobile?.();
  }

  return <div className="relative">
    <div className="flex gap-1.5">
      <a href="/research" onClick={(event) => { if (props.onNewResearch) { event.preventDefault(); openResearch(); } else { setOpen(false); props.onCloseMobile?.(); } }} aria-disabled={props.disabled}
        className={cn(workspaceActionClass, "min-w-0 flex-1", props.onNewResearch ? workspaceActionActive : workspaceActionIdle, props.disabled && "pointer-events-none opacity-50")}>
        <MessageSquareText className="size-4 shrink-0" /><span>研究对话</span><span className="ml-auto shrink-0 rounded-md bg-white/70 px-1.5 py-0.5 text-xs font-normal text-current/70">{current.title}</span>
      </a>
      <button type="button" aria-label={`选择回答模式，当前${current.title}`} aria-expanded={open} onClick={() => setOpen((value) => !value)}
        className="grid h-11 w-10 shrink-0 place-items-center rounded-xl border border-slate-200 bg-white text-slate-600 shadow-xs transition-colors hover:border-blue-200 hover:text-blue-700">
        <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} />
      </button>
    </div>
    <div hidden={!open} className="mt-2 rounded-2xl border border-slate-200 bg-white p-2 shadow-xs">
      <p className="px-2 pb-1.5 pt-1 text-xs font-semibold text-slate-500">回答模式</p>
      <div className="space-y-1" role="group" aria-label="回答模式">
        {modes.map(({ id, title, detail, icon: Icon }) => <button
          key={id} type="button" aria-pressed={props.mode === id} disabled={props.disabled}
          onClick={() => { props.onModeChange(id); setOpen(false); }}
          className={cn("flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition disabled:opacity-50", props.mode === id ? "bg-blue-50 text-blue-700" : "text-slate-500 hover:bg-slate-50 hover:text-slate-800")}
        >
          <span className={cn("grid size-8 shrink-0 place-items-center rounded-lg", props.mode === id ? "bg-white text-blue-600 shadow-xs" : "bg-slate-50 text-slate-400")}><Icon className="size-4" /></span>
          <span className="min-w-0 flex-1"><span className="block text-xs font-semibold">{title}</span><span className="mt-0.5 block text-xs font-normal text-slate-400">{detail}</span></span>
          {props.mode === id && <Check className="size-3.5 shrink-0" />}
        </button>)}
      </div>
      {props.mode === "deep" && <fieldset disabled={props.disabled} aria-label="深度研究设置" className="mx-1 mt-2 space-y-2 border-t border-slate-100 pb-1 pt-2">
        <legend className="sr-only">深度研究设置</legend>
        <p className="mb-1.5 flex items-center gap-1.5 px-1 text-xs font-semibold text-slate-600"><Settings2 className="size-3" />深度研究设置</p>
        <label className="flex items-center justify-between gap-2 px-1 text-xs text-slate-500"><span className="flex items-center gap-2"><Users className="size-3.5 text-slate-400" />协作智能体</span>
          <select aria-label="最大智能体数" value={props.maxAgents} onChange={(event) => props.onMaxAgentsChange(Number(event.target.value))} className="h-8 w-[84px] rounded-lg border border-slate-200 bg-slate-50/70 px-2 text-xs font-medium text-slate-700 outline-none focus:ring-2 focus:ring-blue-200 disabled:opacity-50">{[1, 2, 3, 4, 5, 6].map((count) => <option key={count} value={count}>{count} 个</option>)}</select>
        </label>
        <label className="flex items-center justify-between gap-2 px-1 text-xs text-slate-500"><span className="flex items-center gap-2"><GitBranch className="size-3.5 text-slate-400" />派生层级</span>
          <select aria-label="子智能体最大派生层级" value={props.maxDepth} onChange={(event) => props.onMaxDepthChange(Number(event.target.value))} className="h-8 w-[84px] rounded-lg border border-slate-200 bg-slate-50/70 px-2 text-xs font-medium text-slate-700 outline-none focus:ring-2 focus:ring-blue-200 disabled:opacity-50"><option value={0}>关闭派生</option><option value={1}>1 层</option><option value={2}>2 层</option></select>
        </label>
      </fieldset>}
    </div>
  </div>;
}

import { Layers3, MessageSquareText, ScanLine } from "lucide-react";
import { Link } from "react-router-dom";

import type { ResearchMode } from "@/lib/types";
import { cn } from "@/lib/utils";

type Props = {
  task: ResearchMode | "comparison";
  onModeChange?: (mode: ResearchMode) => void;
  disabled?: boolean;
};

const tasks = [
  { id: "quick", title: "快速问答", detail: "直接解答，随时追问", icon: MessageSquareText, href: "/research?mode=quick" },
  { id: "deep", title: "深度研究", detail: "协作探索，追溯来源", icon: Layers3, href: "/research?mode=deep" },
  { id: "comparison", title: "实验核验", detail: "对照论文，逐项复核", icon: ScanLine, href: "/research/comparisons" },
] as const;

export function ResearchTaskNavigation({ task, onModeChange, disabled }: Props) {
  return <nav aria-label="选择研究任务" className="grid grid-cols-3 gap-1.5 rounded-2xl border border-slate-200/90 bg-slate-50/90 p-1.5">
    {tasks.map(({ id, title, detail, icon: Icon, href }) => {
      const active = task === id;
      const className = cn(
        "flex min-w-0 flex-col items-center justify-center gap-1.5 rounded-xl px-2 py-2.5 text-center transition-[background-color,color,box-shadow] duration-150 sm:flex-row sm:justify-start sm:gap-2.5 sm:px-4 sm:py-3 sm:text-left",
        active ? "bg-white text-blue-700 shadow-xs ring-1 ring-blue-200/70" : "text-slate-600 hover:bg-white/80 hover:text-slate-900",
        disabled && "pointer-events-none opacity-50",
      );
      const content = <>
        <span className={cn("grid size-7 shrink-0 place-items-center rounded-lg sm:size-8", active ? "bg-blue-50 text-blue-600" : "bg-slate-200/60 text-slate-500")}><Icon className="size-4" /></span>
        <span className="min-w-0">
          <span className="block whitespace-nowrap text-xs font-semibold sm:text-sm">{title}</span>
          <span className="mt-0.5 hidden truncate text-xs font-normal text-slate-500 sm:block">{detail}</span>
        </span>
      </>;
      return id !== "comparison" && onModeChange
        ? <button key={id} type="button" disabled={disabled} aria-pressed={active} onClick={() => onModeChange(id)} className={className}>{content}</button>
        : <Link key={id} to={href} aria-current={active ? "page" : undefined} aria-disabled={disabled} tabIndex={disabled ? -1 : undefined} className={className}>{content}</Link>;
    })}
  </nav>;
}

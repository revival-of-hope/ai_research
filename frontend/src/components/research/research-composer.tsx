import { ArrowUp, Check, ChevronDown, ChartNoAxesCombined, FileText, Globe2, Plus, Square, X } from "lucide-react";
import { useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import type { ComparisonListItem } from "@/lib/comparison";
import type { Provider, ResearchMode, SourceDocument } from "@/lib/types";
import { cn } from "@/lib/utils";

type Props = {
  value: string;
  documents: SourceDocument[];
  providers: Provider[];
  selectedProviderId?: number;
  selectedDocs: number[];
  comparisons?: ComparisonListItem[];
  selectedComparisons?: number[];
  onToggleComparison?: (id: number) => void;
  webSearch: boolean;
  mode: ResearchMode;
  busy: boolean;
  disabled?: boolean;
  spacious?: boolean;
  onChange: (value: string) => void;
  onToggleDocument: (id: number) => void;
  onToggleWeb: () => void;
  onSelectProvider: (id: number) => void;
  onConfigureProviders: () => void;
  onOpenSources: () => void;
  onSubmit: () => void;
  onStop: () => void;
};

export function ResearchComposer(props: Props) {
  const [showDocuments, setShowDocuments] = useState(false);
  const [docQuery, setDocQuery] = useState("");
  const textarea = useRef<HTMLTextAreaElement>(null);
  const available = props.documents.filter((item) => item.status === "ready");
  const filteredDocs = docQuery.trim()
    ? available.filter((doc) => doc.filename.toLocaleLowerCase().includes(docQuery.trim().toLocaleLowerCase()))
    : available;
  const locked = props.busy || props.disabled;
  const selectedComparisons = props.selectedComparisons ?? [];
  const comparisons = props.comparisons ?? [];
  const attachmentCount = props.selectedDocs.length + selectedComparisons.length;
  const comparisonLabel = (item: ComparisonListItem) => `${item.target?.model || item.metric} · ${item.run_name} · #${item.id}`;

  function submit(event: FormEvent) { event.preventDefault(); props.onSubmit(); }
  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (!locked) props.onSubmit();
    }
  }

  return (
    <form onSubmit={submit} className="relative w-full">
      <div className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_6px_28px_rgba(15,23,42,0.05)] transition-[border-color,box-shadow] duration-150 focus-within:border-blue-400 focus-within:ring-4 focus-within:ring-blue-500/10 sm:px-5">
        <label htmlFor="research-question" className="sr-only">{props.mode === "deep" ? "研究问题" : "问答问题"}</label>
        <textarea ref={textarea} id="research-question" value={props.value} disabled={locked} onChange={(event) => props.onChange(event.target.value)} onKeyDown={keyDown} rows={props.spacious ? 4 : 2} placeholder={props.mode === "deep" ? "输入研究主题或问题…" : "输入问题…"} className="max-h-[min(28dvh,240px)] w-full resize-y border-0 bg-transparent px-1 text-[15px] leading-7 text-slate-900 outline-none placeholder:text-slate-400 disabled:opacity-60 sm:text-base" />

        {attachmentCount > 0 && <div className="mb-3 flex flex-wrap gap-1.5">
          {available.filter((doc) => props.selectedDocs.includes(doc.id)).map((doc) => <button key={doc.id} type="button" disabled={locked} onClick={() => props.onToggleDocument(doc.id)} title="移除资料" className="inline-flex max-w-52 items-center gap-1.5 rounded-lg border border-blue-200/80 bg-blue-50/90 px-2.5 py-1 text-xs font-medium text-blue-700 transition-colors hover:bg-blue-100"><FileText className="size-3.5 shrink-0" /><span className="truncate">{doc.filename}</span><X className="size-3 shrink-0 opacity-70" /></button>)}
          {comparisons.filter((item) => selectedComparisons.includes(item.id)).map((item) => <span key={item.id} className="inline-flex max-w-72 items-center gap-1.5 rounded-lg border border-teal-200 bg-teal-50 px-2.5 py-1 text-xs font-medium text-teal-800"><ChartNoAxesCombined className="size-3.5 shrink-0"/><a className="truncate hover:underline" href={`/research/comparisons?comparison=${item.id}`} title={comparisonLabel(item)}>{comparisonLabel(item)}</a><button type="button" disabled={locked} aria-label={`移除核验 #${item.id}`} onClick={() => props.onToggleComparison?.(item.id)}><X className="size-3"/></button></span>)}
        </div>}

        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
          <button type="button" disabled={locked} aria-pressed={props.webSearch} title="使用所选模型提供方的官方联网搜索" onClick={props.onToggleWeb} className={cn("control-chip", props.webSearch ? "border-blue-200 bg-blue-50 text-blue-700" : "border-slate-200 text-slate-600")}><Globe2 className="size-4" />联网搜索{props.webSearch && <Check className="size-3" />}</button>
          <button type="button" disabled={locked} aria-expanded={showDocuments} onClick={() => setShowDocuments((value) => !value)} className={cn("control-chip", attachmentCount ? "border-blue-200 bg-blue-50 text-blue-700" : "border-slate-200 text-slate-600")}><FileText className="size-4" />资料与核验{attachmentCount ? <span className="tabular-nums">· {attachmentCount}</span> : ""}<ChevronDown className={cn("size-3 transition-transform duration-150", showDocuments && "rotate-180")} /></button>
          <div className="ml-auto flex min-w-[200px] flex-1 items-center justify-end gap-2">
            {props.providers.length ? <select disabled={locked} aria-label="选择模型预设" value={props.selectedProviderId ?? ""} onChange={(event) => props.onSelectProvider(Number(event.target.value))} className="h-9 min-w-0 max-w-full truncate rounded-xl border border-slate-200 bg-slate-50/80 px-2.5 text-xs font-medium text-slate-700 outline-none transition-colors hover:border-slate-300 focus:border-blue-400 focus:bg-white sm:max-w-[360px]">
              <option value="" disabled>选择模型预设</option>
              {props.providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.name} · {provider.model}</option>)}
            </select> : <button type="button" onClick={props.onConfigureProviders} className="control-chip border-amber-200 bg-amber-50 text-amber-800"><Plus className="size-4" />添加模型</button>}
            {props.busy ? <button type="button" onClick={props.onStop} className="grid size-9 shrink-0 place-items-center rounded-xl bg-slate-900 text-white transition-colors hover:bg-slate-700" aria-label={props.mode === "deep" ? "停止研究" : "停止回答"} title={props.mode === "deep" ? "停止研究" : "停止回答"}><Square className="size-4 fill-current" /></button> : <button type="submit" disabled={props.disabled || !props.value.trim() || !props.selectedProviderId} className="grid size-9 shrink-0 place-items-center rounded-xl bg-blue-600 text-white shadow-xs transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400" aria-label={props.mode === "deep" ? "开始研究" : "发送问题"}><ArrowUp className="size-4" /></button>}
          </div>
        </div>

        {showDocuments && <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50/80 p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="text-xs font-semibold text-slate-700">本次使用的资料</p>
            <button type="button" aria-label="关闭资料选择" onClick={() => setShowDocuments(false)} className="rounded-lg p-1 text-slate-400 transition-colors hover:bg-white hover:text-slate-600"><X className="size-4" /></button>
          </div>
          {available.length > 5 && <input type="search" value={docQuery} onChange={(event) => setDocQuery(event.target.value)} placeholder="筛选资料文件名…" className="mb-2 h-8 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-700 outline-none focus:border-blue-300" />}
          <div className="max-h-44 space-y-1 overflow-y-auto">
            {filteredDocs.map((doc) => <label key={doc.id} className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-slate-700 transition-colors hover:bg-white"><input type="checkbox" disabled={locked} checked={props.selectedDocs.includes(doc.id)} onChange={() => props.onToggleDocument(doc.id)} className="size-4 accent-blue-600" /><span className="truncate">{doc.filename}</span></label>)}
            {!available.length && <p className="py-2 text-xs leading-5 text-slate-500">暂无可用资料。上传文件后可基于自己的文档研究。</p>}
            {available.length > 0 && !filteredDocs.length && <p className="py-2 text-xs text-slate-500">没有匹配的资料。</p>}
          </div>
          <button type="button" onClick={props.onOpenSources} className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 hover:underline"><Plus className="size-3.5" />上传和管理资料</button>
          <div className="mt-3 border-t border-slate-200 pt-3"><p className="mb-1.5 text-xs font-semibold text-slate-700">实验核验</p><div className="max-h-40 space-y-1 overflow-y-auto">{comparisons.map((item) => <label key={item.id} className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs text-slate-700 hover:bg-white"><input type="checkbox" disabled={locked} checked={selectedComparisons.includes(item.id)} onChange={() => props.onToggleComparison?.(item.id)} className="size-4 accent-teal-600"/><span className="min-w-0 flex-1"><span className="block truncate font-medium">{comparisonLabel(item)}</span><span className="block truncate text-slate-500">{item.paper_name} · {item.target?.qualifier || item.metric} · {item.status === "confirmed" ? "已归档" : "待复核"}</span></span></label>)}{!comparisons.length && <p className="py-2 text-xs text-slate-500">暂无实验核验记录。</p>}</div></div>
        </div>}
      </div>
    </form>
  );
}

import { CheckCircle2, ChevronDown, FileText, LoaderCircle, UploadCloud } from "lucide-react";
import { useRef, useState } from "react";

import type { SourceDocument } from "@/lib/types";
import { cn } from "@/lib/utils";

type Kind = "paper" | "run";

type Props = {
  kind: Kind;
  documents: SourceDocument[];
  selectedId: string;
  onSelect: (id: string) => void;
  onUpload: (kind: Kind, file: File) => Promise<void>;
  uploading: boolean;
  disabled: boolean;
  error: string;
};

const sample = `模型：ResNet-50
数据集：ImageNet
数据划分：validation
评估方式：10-crop
指标：top-1 error
结果：24.10%
随机种子：42`;

export function ComparisonSourceStep({
  kind, documents, selectedId, onSelect, onUpload, uploading, disabled, error,
}: Props) {
  const isPaper = kind === "paper";
  const fileInput = useRef<HTMLInputElement>(null);
  const [showPaste, setShowPaste] = useState(false);
  const [runText, setRunText] = useState("");
  const [filename, setFilename] = useState("我的实验结果.md");
  const [localError, setLocalError] = useState("");
  const ready = documents.filter((doc) => doc.status === "ready");
  const selected = ready.find((doc) => String(doc.id) === selectedId);

  async function upload(file?: File) {
    if (!file || disabled) return;
    setLocalError("");
    try {
      await onUpload(kind, file);
    } finally {
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  async function saveText() {
    if (!runText.trim()) {
      setLocalError("请填写实验结果。");
      return;
    }
    if (!filename.trim()) {
      setLocalError("请填写文件名。");
      return;
    }
    const cleanName = filename.trim().replace(/[\\/:*?"<>|]/g, "-");
    const name = /\.md$/i.test(cleanName) ? cleanName : `${cleanName}.md`;
    setLocalError("");
    await onUpload("run", new File([runText.trim()], name, { type: "text/markdown" }));
  }

  return <section aria-label={isPaper ? "第一步：添加论文" : "第二步：添加实验结果"} className={cn("flex h-full min-w-0 flex-col rounded-2xl border bg-white p-5 shadow-2xs transition-colors sm:p-6", selected ? "border-emerald-200/90" : "border-slate-200/90")}>
    <div className="flex items-center justify-between gap-3">
      <div className="flex items-center gap-2.5">
        <span className={cn("grid size-7 shrink-0 place-items-center rounded-full text-xs font-semibold tabular-nums", selected ? "bg-emerald-50 text-emerald-700" : "bg-blue-50 text-blue-700")}>{isPaper ? "1" : "2"}</span>
        <h2 className="text-base font-semibold text-slate-900">{isPaper ? "论文" : "本地实验结果"}</h2>
      </div>
      {selected && <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700"><CheckCircle2 className="size-3.5" />已就绪</span>}
    </div>

    <label htmlFor={`comparison-${kind}-source`} className="mt-4 block text-xs font-medium text-slate-600">选择已有文件</label>
    <select id={`comparison-${kind}-source`} value={selectedId} disabled={disabled}
      onChange={(event) => onSelect(event.target.value)}
      className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800 outline-none transition-colors focus:border-blue-400 focus:ring-3 focus:ring-blue-500/10 disabled:bg-slate-50">
      <option value="">{isPaper ? "选择论文" : "选择实验摘要"}</option>
      {ready.map((doc) => <option key={doc.id} value={doc.id}>{doc.filename}</option>)}
    </select>

    <input ref={fileInput} type="file"
      accept={isPaper ? ".pdf,.docx,.txt,.md,.markdown" : ".txt,.md,.markdown,.csv,.docx,.pdf"}
      className="sr-only"
      aria-label={isPaper ? "选择要上传的论文文件" : "选择要上传的实验结果文件"}
      disabled={disabled}
      onChange={(event) => { void upload(event.target.files?.[0]); }}
    />
    <button type="button" disabled={disabled} onClick={() => fileInput.current?.click()}
      className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50/50 px-4 py-3 text-sm font-medium text-blue-700 transition-colors hover:border-blue-300 hover:bg-blue-50/50 disabled:opacity-50">
      {uploading ? <LoaderCircle className="size-4 animate-spin" /> : <UploadCloud className="size-4" />}
      {uploading ? "正在上传…" : isPaper ? "上传论文" : "上传实验摘要"}
    </button>
    {selected && <p className="mt-3 flex items-center gap-2 rounded-xl bg-emerald-50/70 px-3 py-2 text-xs font-medium text-emerald-800"><FileText className="size-3.5 shrink-0 text-emerald-600" /><span className="truncate">已选择：{selected.filename}</span></p>}
    {!isPaper && <div className="mt-3">
      <button type="button" aria-expanded={showPaste} onClick={() => setShowPaste((value) => !value)}
        className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 hover:underline">
        <ChevronDown className={cn("size-3.5 transition-transform duration-150", showPaste && "rotate-180")} />
        没有文件？直接粘贴结果
      </button>
      {showPaste && <div className="mt-3.5 space-y-3 border-t border-slate-100 pt-3.5">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="comparison-run-text" className="text-xs font-medium text-slate-700">实验摘要</label>
          <button type="button" disabled={disabled} onClick={() => setRunText(sample)} className="text-xs font-medium text-blue-700 hover:underline disabled:opacity-40">填入示例数据</button>
        </div>
        <textarea id="comparison-run-text" rows={6} maxLength={30000} value={runText}
          disabled={disabled} onChange={(event) => setRunText(event.target.value)}
          placeholder={"模型：ResNet-50\n数据集：ImageNet\n指标：top-1 error\n结果：24.10%"}
          className="w-full resize-y rounded-xl border border-slate-200 p-3 text-sm leading-6 text-slate-800 outline-none focus:border-blue-400 focus:ring-3 focus:ring-blue-500/10 disabled:bg-slate-50" />
        <details className="text-xs text-slate-500">
          <summary className="cursor-pointer text-blue-700">填写示例（虚构数据）</summary>
          <pre className="mt-2 whitespace-pre-wrap rounded-xl bg-slate-50 p-3 leading-6 text-slate-700">{sample}</pre>
        </details>
        <div className="flex flex-wrap gap-2">
          <input aria-label="实验摘要文件名" value={filename} disabled={disabled} maxLength={100}
            onChange={(event) => setFilename(event.target.value)}
            className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-800 outline-none focus:border-blue-400 disabled:bg-slate-50" />
          <button type="button" disabled={disabled || !runText.trim()} onClick={() => { void saveText(); }}
            className="rounded-xl bg-blue-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-700 disabled:opacity-40">保存并选中</button>
        </div>
      </div>}
    </div>}
    {(localError || error) && <p role="alert" className="mt-3 rounded-xl bg-red-50 p-3 text-xs text-red-700">{localError || error}</p>}
  </section>;
}

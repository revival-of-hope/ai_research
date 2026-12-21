import { CheckCircle2, ChevronDown, FileText, LoaderCircle, Plus, UploadCloud, X } from "lucide-react";
import { useRef, useState } from "react";

import type { SourceDocument } from "@/lib/types";
import { cn } from "@/lib/utils";

type Kind = "paper" | "run";

type Props = {
  kind: Kind;
  documents: SourceDocument[];
  selectedId: string;
  supplementalIds?: number[];
  onSelect: (id: string) => void;
  onSupplementalChange?: (ids: number[]) => void;
  onUpload: (kind: Kind, files: File[], placement?: "primary" | "supplemental") => Promise<void>;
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
  kind, documents, selectedId, supplementalIds = [], onSelect, onSupplementalChange, onUpload,
  uploading, disabled, error,
}: Props) {
  const isPaper = kind === "paper";
  const fileInput = useRef<HTMLInputElement>(null);
  const supplementalInput = useRef<HTMLInputElement>(null);
  const [showPaste, setShowPaste] = useState(false);
  const [runText, setRunText] = useState("");
  const [filename, setFilename] = useState("我的实验结果.md");
  const [localError, setLocalError] = useState("");
  const [pendingSupplemental, setPendingSupplemental] = useState("");
  const ready = documents.filter((doc) => doc.status === "ready");
  const selected = ready.find((doc) => String(doc.id) === selectedId);
  const selectedSupplemental = ready.filter((doc) => supplementalIds.includes(doc.id));
  const availableSupplemental = ready.filter((doc) => (
    String(doc.id) !== selectedId && !supplementalIds.includes(doc.id)
  ));

  async function upload(file?: File) {
    if (!file || disabled) return;
    setLocalError("");
    try {
      await onUpload(kind, [file], "primary");
    } finally {
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  async function uploadSupplemental(files: FileList | null) {
    if (!files?.length || disabled) return;
    setLocalError("");
    try {
      await onUpload(kind, Array.from(files), "supplemental");
    } finally {
      if (supplementalInput.current) supplementalInput.current.value = "";
    }
  }

  function addSupplemental() {
    const id = Number(pendingSupplemental);
    if (!Number.isSafeInteger(id) || id <= 0 || supplementalIds.includes(id)) return;
    onSupplementalChange?.([...supplementalIds, id]);
    setPendingSupplemental("");
  }

  function removeSupplemental(id: number) {
    onSupplementalChange?.(supplementalIds.filter((item) => item !== id));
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
    await onUpload("run", [new File([runText.trim()], name, { type: "text/markdown" })], "primary");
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

    <details className="mt-3 rounded-xl border border-slate-200/80 bg-slate-50/50 px-3 py-2.5">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-medium text-slate-700 [&::-webkit-details-marker]:hidden">
        <span>{isPaper ? "添加附录或补充材料" : "添加运行配置、日志或补充文件"}</span>
        <span className="inline-flex items-center gap-1 text-slate-500">
          {supplementalIds.length > 0 && <span className="tabular-nums">已选 {supplementalIds.length}</span>}
          <ChevronDown className="size-4" />
        </span>
      </summary>
      <div className="mt-3 border-t border-slate-200/70 pt-3">
        {selectedSupplemental.length > 0 && <div className="mb-3 flex flex-wrap gap-1.5">
          {selectedSupplemental.map((doc) => <span key={doc.id} className="inline-flex max-w-full items-center gap-1 rounded-lg border border-blue-200 bg-white px-2 py-1 text-xs text-slate-700">
            <FileText className="size-3 shrink-0 text-blue-600" />
            <span className="truncate">{doc.filename}</span>
            <button type="button" disabled={disabled} onClick={() => removeSupplemental(doc.id)} aria-label={`移除补充资料 ${doc.filename}`} className="ml-0.5 text-slate-400 hover:text-red-600 disabled:opacity-40"><X className="size-3" /></button>
          </span>)}
        </div>}
        <div className="flex flex-wrap gap-2">
          <select value={pendingSupplemental} disabled={disabled || !availableSupplemental.length}
            onChange={(event) => setPendingSupplemental(event.target.value)}
            aria-label={isPaper ? "选择补充论文资料" : "选择补充运行资料"}
            className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-700 outline-none focus:border-blue-400 disabled:bg-slate-100">
            <option value="">{availableSupplemental.length ? "从资料库选择补充文件" : "没有可添加的资料"}</option>
            {availableSupplemental.map((doc) => <option key={doc.id} value={doc.id}>{doc.filename}</option>)}
          </select>
          <button type="button" disabled={disabled || !pendingSupplemental} onClick={addSupplemental}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-blue-700 hover:border-blue-300 disabled:opacity-40"><Plus className="size-3.5" />添加</button>
        </div>
        <input ref={supplementalInput} type="file" multiple disabled={disabled}
          accept={isPaper ? ".pdf,.docx,.txt,.md,.markdown,.csv" : ".txt,.md,.markdown,.csv,.docx,.pdf"}
          onChange={(event) => void uploadSupplemental(event.target.files)} className="sr-only"
          aria-label={isPaper ? "上传论文附录或补充材料" : "上传运行配置、日志或补充文件"} />
        <button type="button" disabled={disabled} onClick={() => supplementalInput.current?.click()}
          className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 hover:underline disabled:opacity-40">
          {uploading ? <LoaderCircle className="size-3.5 animate-spin" /> : <UploadCloud className="size-3.5" />}
          {isPaper ? "上传附录/补充材料" : "上传运行补充文件"}
        </button>
        <p className="mt-2 text-[11px] leading-5 text-slate-500">
          {isPaper ? "附录和补充材料会与主论文一起参与检索，并在来源中保留各自文件名。" : "配置、日志或 CSV 会与主运行记录一起参与检索，不会替代主记录。"}
        </p>
      </div>
    </details>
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

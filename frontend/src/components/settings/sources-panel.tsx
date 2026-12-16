import { AlertCircle, CheckCircle2, FileText, LoaderCircle, RefreshCw, Search, Trash2, Upload, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { api } from "@/lib/api";
import type { SourceDocument } from "@/lib/types";
import { cn } from "@/lib/utils";

function fileExtension(filename: string) {
  const match = filename.match(/\.([a-z0-9]+)$/i);
  return match ? match[1].toUpperCase() : "FILE";
}

export function SourcesPanel({ onChanged }: { onChanged?: () => void }) {
  const [documents, setDocuments] = useState<SourceDocument[]>([]);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [deleting, setDeleting] = useState<number>();
  const [confirmDelete, setConfirmDelete] = useState<number>();
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const changed = useRef(onChanged);
  changed.current = onChanged;
  const busy = uploading || deleting !== undefined;
  const processing = documents.some((doc) => doc.status === "processing");
  const load = useCallback(async () => { setDocuments(await api<SourceDocument[]>("/documents")); }, []);
  const refresh = useCallback(async () => {
    setLoading(true); setError("");
    try { await load(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "资料加载失败"); }
    finally { setLoading(false); }
  }, [load]);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (!processing) return;
    const timer = window.setInterval(() => { void load().then(() => changed.current?.()).catch(() => undefined); }, 2500);
    return () => window.clearInterval(timer);
  }, [processing, load]);

  async function upload(file?: File) {
    if (!file || busy) return;
    setUploading(true); setError("");
    const body = new FormData(); body.append("upload", file);
    try {
      const saved = await api<SourceDocument>("/documents", { method: "POST", body });
      await load(); onChanged?.();
      if (saved.status === "failed") setError(saved.error_message || "文档解析失败，请检查文件后重新上传。");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "上传失败"); }
    finally { setUploading(false); if (input.current) input.current.value = ""; }
  }
  async function remove(id: number) {
    setDeleting(id); setError("");
    try { await api<void>(`/documents/${id}`, { method: "DELETE" }); await load(); onChanged?.(); setConfirmDelete(undefined); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "删除失败"); }
    finally { setDeleting(undefined); }
  }

  const filtered = query.trim()
    ? documents.filter((doc) => doc.filename.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
    : documents;

  return <div className="space-y-5">
    <div className="flex items-start justify-between gap-3">
      <div>
        <h2 className="text-lg font-semibold text-slate-900">我的资料</h2>
        <p className="mt-1 text-xs text-slate-500">支持 TXT、Markdown、CSV、DOCX 与可提取文字的 PDF。</p>
      </div>
      <button disabled={loading || busy} onClick={() => void refresh()} className="rounded-xl border border-slate-200 bg-white p-2 text-slate-500 transition-colors hover:bg-slate-50 hover:text-slate-800 disabled:opacity-40" aria-label="刷新资料列表">
        <RefreshCw className={cn("size-4", loading && "animate-spin")} />
      </button>
    </div>

    <div
      onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false); }}
      onDrop={(event) => { event.preventDefault(); setDragging(false); void upload(event.dataTransfer.files[0]); }}
      className={cn("rounded-2xl border border-dashed p-5 text-center transition-colors", dragging ? "border-blue-400 bg-blue-50/70" : "border-slate-300 bg-slate-50/50 hover:border-slate-400")}
    >
      <input ref={input} className="hidden" type="file" accept=".txt,.md,.markdown,.csv,.docx,.pdf" onChange={(event) => void upload(event.target.files?.[0])} />
      <span className="mx-auto grid size-10 place-items-center rounded-xl border border-slate-200 bg-white text-slate-500 shadow-2xs">
        {uploading ? <LoaderCircle className="size-5 animate-spin text-blue-600" /> : <Upload className="size-5" />}
      </span>
      <p className="mt-2.5 text-sm font-medium text-slate-700">{uploading ? "正在上传并解析资料…" : "将文件拖到这里，或点击选择上传"}</p>
      <button type="button" disabled={busy} onClick={() => input.current?.click()} className="mt-3 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 shadow-2xs transition-colors hover:border-blue-300 hover:text-blue-700 disabled:opacity-50">选择文件</button>
    </div>

    {error && <p role="alert" className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs leading-5 text-red-700"><AlertCircle className="mt-0.5 size-4 shrink-0" />{error}</p>}

    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
      <div className="flex items-center gap-2">
        <h3 className="text-sm font-semibold text-slate-800">资料列表</h3>
        <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium tabular-nums text-slate-600">{documents.length} 份</span>
      </div>
      {documents.length > 0 && <label className="flex w-full items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/60 px-3 py-1.5 text-slate-400 transition-colors focus-within:border-blue-300 focus-within:bg-white sm:w-56">
        <Search className="size-3.5 shrink-0" />
        <input aria-label="筛选资料" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索文件名…" className="min-w-0 flex-1 bg-transparent text-xs text-slate-700 outline-none placeholder:text-slate-400" />
        {query && <button type="button" aria-label="清除搜索" onClick={() => setQuery("")} className="text-slate-400 hover:text-slate-600"><X className="size-3" /></button>}
      </label>}
    </div>

    {loading && !documents.length ? (
      <div role="status" className="py-8 text-center text-xs text-slate-500">正在读取资料…</div>
    ) : !documents.length ? (
      <div className="rounded-2xl border border-slate-200/80 p-8 text-center">
        <FileText className="mx-auto mb-2 size-6 text-slate-300" />
        <p className="text-sm text-slate-500">还没有资料，上传你的第一份文档。</p>
      </div>
    ) : !filtered.length ? (
      <div className="rounded-2xl border border-slate-200/80 p-6 text-center text-xs text-slate-500">没有匹配“{query}”的资料。</div>
    ) : (
      <div className="divide-y divide-slate-100 rounded-2xl border border-slate-200/90 bg-white">
        {filtered.map((doc) => <div key={doc.id} className="p-3.5 transition-colors hover:bg-slate-50/60 sm:px-4">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-xl bg-blue-50 text-xs font-semibold text-blue-700">{fileExtension(doc.filename)}</span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-slate-800" title={doc.filename}>{doc.filename}</p>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                <span className="tabular-nums">{doc.size_bytes >= 1048576 ? `${(doc.size_bytes / 1048576).toFixed(1)} MB` : `${(doc.size_bytes / 1024).toFixed(1)} KB`}</span>
                {doc.created_at && <span className="tabular-nums text-slate-400">{new Date(doc.created_at).toLocaleDateString("zh-CN")}</span>}
                <span className={cn("inline-flex items-center gap-1 font-medium", doc.status === "ready" ? "text-emerald-700" : doc.status === "failed" ? "text-red-600" : "text-blue-600")}>
                  {doc.status === "ready" ? <CheckCircle2 className="size-3.5" /> : doc.status === "processing" ? <LoaderCircle className="size-3.5 animate-spin" /> : <AlertCircle className="size-3.5" />}
                  {doc.status === "ready" ? "可用" : doc.status === "processing" ? "解析中" : "解析失败"}
                </span>
              </div>
              {doc.error_message && <p className="mt-2 break-words text-xs leading-5 text-red-600">{doc.error_message}</p>}
            </div>
            <button disabled={busy} type="button" aria-label={`删除资料 ${doc.filename}`} onClick={() => setConfirmDelete(doc.id)} className="rounded-lg p-2 text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600 disabled:opacity-30"><Trash2 className="size-4" /></button>
          </div>
          {confirmDelete === doc.id && <div className="mt-3 border-t border-slate-100 pt-3">
            <p className="text-xs text-slate-600">删除该文件及其检索内容？历史核验中已保存的摘录会保留。</p>
            <div className="mt-2 flex gap-4 text-xs"><button type="button" disabled={busy} onClick={() => void remove(doc.id)} className="font-semibold text-red-600 hover:underline">{deleting === doc.id ? "删除中…" : "确认删除"}</button><button type="button" disabled={busy} onClick={() => setConfirmDelete(undefined)} className="text-slate-500 hover:text-slate-800">取消</button></div>
          </div>}
        </div>)}
      </div>
    )}
  </div>;
}

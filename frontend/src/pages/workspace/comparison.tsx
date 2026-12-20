import { ArrowRight, ChevronDown, FileSearch, LoaderCircle, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useOutletContext, useSearchParams } from "react-router-dom";

import { ComparisonReview } from "@/components/comparison-review";
import { ComparisonSourceStep } from "@/components/comparison-source-step";
import { ResearchTaskNavigation } from "@/components/research/research-task-navigation";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type {
  Comparison,
  ComparisonChart,
  ComparisonCreatePayload,
  ComparisonField,
  ComparisonFieldKey,
  ComparisonListItem,
  ReviewStatus,
} from "@/lib/comparison";
import type { Provider, SourceDocument } from "@/lib/types";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";

function sameFieldDraft(left: ComparisonField, right: ComparisonField) {
  return left.paper.value === right.paper.value
    && left.run.value === right.run.value
    && left.paper.excerpt === right.paper.excerpt
    && left.run.excerpt === right.run.excerpt
    && left.paper.chunk_id === right.paper.chunk_id
    && left.run.chunk_id === right.run.chunk_id
    && left.note === right.note
    && left.review_status === right.review_status;
}

export function ComparisonPage() {
  const { user } = useAuth();
  const workspace = useOutletContext<{
    setWorkspaceBusy: (busy: boolean) => void;
    setBreadcrumbDetail?: (detail?: string) => void;
  } | null>();
  const [params, setParams] = useSearchParams();
  const requestedId = Number(params.get("comparison"));
  const providerStorageKey = `research-provider-${user?.id ?? "current"}`;
  const [documents, setDocuments] = useState<SourceDocument[]>([]);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [history, setHistory] = useState<ComparisonListItem[]>([]);
  const [paperId, setPaperId] = useState("");
  const [runId, setRunId] = useState("");
  const [providerId, setProviderId] = useState("");
  const [metric, setMetric] = useState("");
  const [targetModel, setTargetModel] = useState("");
  const [targetTable, setTargetTable] = useState("");
  const [targetQualifier, setTargetQualifier] = useState("");
  const [current, setCurrent] = useState<Comparison>();
  const [drafts, setDrafts] = useState<Partial<Record<ComparisonFieldKey, ComparisonField>>>({});
  const [chartDraft, setChartDraft] = useState<ComparisonChart>();
  const [chartSaving, setChartSaving] = useState(false);
  const [chartError, setChartError] = useState("");
  const [chartNotice, setChartNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [uploading, setUploading] = useState<"paper" | "run">();
  const [uploadErrors, setUploadErrors] = useState({ paper: "", run: "" });
  const createController = useRef<AbortController | null>(null);
  const savingRef = useRef(false);
  const currentIdRef = useRef<number | undefined>(undefined);
  const [savingField, setSavingField] = useState<ComparisonFieldKey>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [reviewFeedback, setReviewFeedback] = useState<{ id: number; error?: string; notice?: string }>();
  const displayed = current ? {
    ...current,
    fields: current.fields.map((field) => drafts[field.key] ?? field),
  } : undefined;
  const displayedChart = chartDraft ?? current?.chart ?? null;
  const chartDirty = !!current && JSON.stringify(chartDraft ?? null) !== JSON.stringify(current.chart ?? null);
  const hasUnsavedChanges = Object.keys(drafts).length > 0 || chartDirty;
  const discardUnsavedChanges = useUnsavedChanges(hasUnsavedChanges);
  currentIdRef.current = current?.id;

  useEffect(() => {
    const deleted = (event: Event) => {
      const detail = (event as CustomEvent<{ conversationId: number }>).detail;
      if (!current || detail?.conversationId !== current.conversation_id) return;
      discardUnsavedChanges();
      setDrafts({});
      setChartDraft(undefined);
      setCurrent(undefined);
      setError("");
      setNotice("该核验记录已删除。");
    };
    window.addEventListener("research-record-deleted", deleted);
    return () => window.removeEventListener("research-record-deleted", deleted);
  }, [current?.conversation_id, discardUnsavedChanges]);

  useEffect(() => {
    workspace?.setWorkspaceBusy(busy || !!uploading || savingField !== undefined || chartSaving);
    return () => workspace?.setWorkspaceBusy(false);
  }, [workspace?.setWorkspaceBusy, busy, uploading, savingField, chartSaving]);

  useEffect(() => {
    workspace?.setBreadcrumbDetail?.(current
      ? `核验 #${current.id} · ${[current.target?.model, current.target?.table, current.metric].filter(Boolean).join(" · ")}`
      : undefined);
    return () => workspace?.setBreadcrumbDetail?.(undefined);
  }, [workspace?.setBreadcrumbDetail, current?.id, current?.metric, current?.target?.model, current?.target?.table]);

  const refresh = useCallback(async () => {
    const [docs, presets, records] = await Promise.all([
      api<SourceDocument[]>("/documents"),
      api<Provider[]>("/account/providers"),
      api<ComparisonListItem[]>("/research/comparisons"),
    ]);
    setDocuments(docs);
    setProviders(presets);
    setHistory(records);
    setProviderId((currentId) => {
      const preferred = currentId || localStorage.getItem(providerStorageKey);
      return String(presets.find((preset) => preset.compatible && String(preset.id) === preferred)?.id ?? presets.find((preset) => preset.compatible)?.id ?? "");
    });
  }, [providerStorageKey]);

  useEffect(() => {
    void refresh().catch((reason) => setError(reason instanceof Error ? reason.message : "加载失败"))
      .finally(() => setLoading(false));
    return () => createController.current?.abort();
  }, [refresh]);

  useEffect(() => {
    if (loading || creating || current?.id === requestedId) return;
    if (!Number.isSafeInteger(requestedId) || requestedId <= 0) {
      setCurrent(undefined);
      setDrafts({});
      setChartDraft(undefined);
      setBusy(false);
      return;
    }
    const controller = new AbortController();
    setCurrent(undefined);
    setDrafts({});
    setChartDraft(undefined);
    setBusy(true);
    setError("");
    void api<Comparison>(`/research/comparisons/${requestedId}`, { signal: controller.signal })
      .then((record) => {
        setCurrent(record);
        setDrafts({});
        setChartDraft(record.chart ?? undefined);
        setChartError("");
        setChartNotice("");
      })
      .catch((reason) => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "核验记录加载失败"); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [requestedId, loading, creating]);

  useEffect(() => {
    const controller = new AbortController();
    const reload = () => {
      void api<ComparisonListItem[]>("/research/comparisons", { signal: controller.signal })
        .then(setHistory).catch(() => undefined);
    };
    window.addEventListener("research-history-changed", reload);
    return () => { controller.abort(); window.removeEventListener("research-history-changed", reload); };
  }, []);

  useEffect(() => {
    if (current?.id) window.scrollTo({ top: 0, behavior: "smooth" });
  }, [current?.id]);

  const ready = documents.filter((document) => document.status === "ready");
  const compatible = providers.filter((provider) => provider.compatible);
  const canStart = ready.some((doc) => String(doc.id) === paperId)
    && ready.some((doc) => String(doc.id) === runId)
    && paperId !== runId && !!providerId && !!metric.trim()
    && metric.trim().length <= 120 && !busy && !uploading;

  function backToSetup() {
    setParams({});
    setError("");
    setNotice("");
    setChartDraft(undefined);
    setChartError("");
    setChartNotice("");
  }

  async function refreshWorkspace() {
    if (hasUnsavedChanges && !window.confirm("刷新会放弃尚未保存的修改，确定继续吗？")) return;
    try {
      await refresh();
      if (current) {
        const refreshed = await api<Comparison>(`/research/comparisons/${current.id}`);
        setCurrent(refreshed);
        setChartDraft(refreshed.chart ?? undefined);
      }
      setDrafts({});
      discardUnsavedChanges();
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "刷新失败");
    }
  }

  async function uploadSource(kind: "paper" | "run", file: File) {
    if (busy || uploading) return;
    setUploading(kind);
    setUploadErrors((previous) => ({ ...previous, [kind]: "" }));
    setNotice("");
    try {
      const form = new FormData();
      form.append("upload", file);
      const saved = await api<SourceDocument>("/documents", { method: "POST", body: form });
      setDocuments((previous) => [saved, ...previous.filter((doc) => doc.id !== saved.id)]);
      if (saved.status === "failed") {
        setUploadErrors((previous) => ({ ...previous, [kind]: saved.error_message || "文件解析失败，请换成可提取文字的文件。" }));
        return;
      }
      if (saved.status !== "ready") {
        setUploadErrors((previous) => ({ ...previous, [kind]: "文件仍在解析中，完成后请刷新资料并选择。" }));
        return;
      }
      if (kind === "paper") setPaperId(String(saved.id));
      else setRunId(String(saved.id));
      setNotice(`${kind === "paper" ? "论文" : "实验结果"}“${saved.filename}”已保存到资料库，并自动选中。`);
    } catch (reason) {
      setUploadErrors((previous) => ({ ...previous, [kind]: reason instanceof Error ? reason.message : "上传失败" }));
    } finally {
      setUploading(undefined);
    }
  }

  async function createComparison() {
    if (!canStart) return;
    const controller = new AbortController();
    createController.current = controller;
    setBusy(true);
    setCreating(true);
    setError("");
    setNotice("");
    try {
      const target = {
        model: targetModel.trim() || null,
        table: targetTable.trim() || null,
        qualifier: targetQualifier.trim() || null,
      };
      const payload: ComparisonCreatePayload = {
        paper_document_id: Number(paperId),
        run_document_id: Number(runId),
        provider_id: Number(providerId),
        metric: metric.trim(),
      };
      if (target.model || target.table || target.qualifier) payload.target = target;
      const result = await api<Comparison>("/research/comparisons", {
        method: "POST",
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      setCurrent(result);
      setDrafts({});
      setChartDraft(result.chart ?? undefined);
      setParams({ comparison: String(result.id) }, { replace: true });
      window.dispatchEvent(new Event("research-history-changed"));
      setNotice("核验结果已生成。请检查原文，再逐项确认。");
      try {
        setHistory(await api<ComparisonListItem[]>("/research/comparisons"));
      } catch {
        setError("核验结果已保存，但历史列表刷新失败。可稍后重新打开页面查看。");
      }
    } catch (reason) {
      if (reason instanceof Error && reason.name === "AbortError") {
        try {
          await refresh();
          setNotice("生成已取消，历史列表已刷新。");
        } catch {
          setError("生成已取消，但历史列表刷新失败。");
        }
      } else {
        setError(reason instanceof Error ? reason.message : "核验结果生成失败");
      }
    } finally {
      if (createController.current === controller) createController.current = null;
      setCreating(false);
      setBusy(false);
    }
  }

  function openComparison(id: number) {
    setNotice("");
    setParams({ comparison: String(id) });
  }

  function editField(key: ComparisonFieldKey, change: Partial<ComparisonField>) {
    if (!current || current.status === "confirmed") return;
    const savedField = current.fields.find((field) => field.key === key);
    if (!savedField) return;
    setDrafts((previous) => {
      const base = previous[key] ?? savedField;
      const next: ComparisonField = {
        ...base,
        ...change,
        paper: change.paper ? { ...base.paper, ...change.paper } : base.paper,
        run: change.run ? { ...base.run, ...change.run } : base.run,
        review_status: "pending",
      };
      const updated = { ...previous };
      if (sameFieldDraft(next, savedField)) delete updated[key];
      else updated[key] = next;
      return updated;
    });
    setError("");
  }

  function applyFieldSave(saved: Comparison, savedKey: ComparisonFieldKey) {
    setCurrent(saved);
    setDrafts((previous) => {
      const updated = { ...previous };
      delete updated[savedKey];
      const byKey = new Map(saved.fields.map((field) => [field.key, field]));
      for (const key of Object.keys(updated) as ComparisonFieldKey[]) {
        const serverField = byKey.get(key);
        const draft = updated[key];
        if (serverField && draft) updated[key] = { ...draft, status: serverField.status };
      }
      return updated;
    });
  }

  async function reviewField(
    row: ComparisonField,
    state: Exclude<ReviewStatus, "pending">,
  ): Promise<Comparison | null> {
    if (!current || current.status === "confirmed" || savingRef.current) return null;
    const comparisonId = current.id;
    setReviewFeedback(undefined);
    if (
      (row.paper.excerpt === null) !== (row.paper.chunk_id === null)
      || (row.run.excerpt === null) !== (row.run.chunk_id === null)
    ) {
      setReviewFeedback({ id: comparisonId, error: "原文摘录和文本片段必须同时选择或同时清除，请先修正当前依据。" });
      return null;
    }
    savingRef.current = true;
    setSavingField(row.key);
    setError("");
    setNotice("");
    try {
      const result = await api<Comparison>(`/research/comparisons/${comparisonId}`, {
        method: "PATCH",
        body: JSON.stringify({
          updates: [{
            key: row.key,
            paper_value: row.paper.value,
            run_value: row.run.value,
            paper_source: { excerpt: row.paper.excerpt, chunk_id: row.paper.chunk_id },
            run_source: { excerpt: row.run.excerpt, chunk_id: row.run.chunk_id },
            review_status: state,
            note: row.note,
          }],
        }),
      });
      if (currentIdRef.current !== comparisonId) return null;
      applyFieldSave(result, row.key);
      window.dispatchEvent(new Event("research-history-changed"));
      setReviewFeedback({ id: comparisonId, notice: `“${row.label}”已${state === "confirmed" ? "确认" : "标记为未解决"}并保存。` });
      return result;
    } catch (reason) {
      if (currentIdRef.current === comparisonId) {
        setReviewFeedback({ id: comparisonId, error: reason instanceof Error ? reason.message : "这一项的确认未能保存" });
      }
      return null;
    } finally {
      savingRef.current = false;
      setSavingField(undefined);
    }
  }

  async function confirmComparison(): Promise<Comparison | null> {
    if (!current || current.status === "confirmed" || savingRef.current) return null;
    if (hasUnsavedChanges) {
      setError("还有尚未保存的修改，请先逐项保存后再确认。");
      return null;
    }
    if (current.fields.some((field) => field.review_status === "pending")) {
      setError("还有内容待复核，请完成所有项目后再确认。");
      return null;
    }
    const comparisonId = current.id;
    savingRef.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const saved = await api<Comparison>(`/research/comparisons/${comparisonId}`, {
        method: "PATCH",
        body: JSON.stringify({ confirm: true }),
      });
      if (currentIdRef.current !== comparisonId) return null;
      setCurrent(saved);
      setDrafts({});
      setChartDraft(saved.chart ?? undefined);
      window.dispatchEvent(new Event("research-history-changed"));
      setNotice("核验结果已确认。尚未解决的问题会保留在记录中。");
      try {
        setHistory(await api<ComparisonListItem[]>("/research/comparisons"));
      } catch {
        setError("核验结果已确认，但历史列表刷新失败。可稍后重新打开页面查看。");
      }
      return saved;
    } catch (reason) {
      if (currentIdRef.current === comparisonId) {
        setError(reason instanceof Error ? reason.message : "确认失败");
      }
      return null;
    } finally {
      savingRef.current = false;
      setBusy(false);
    }
  }

  function editChart(next: ComparisonChart) {
    if (!current || current.status === "confirmed") return;
    setChartDraft(next);
    setChartError("");
    setChartNotice("");
  }

  async function saveChart(): Promise<Comparison | null> {
    if (!current || current.status === "confirmed" || chartSaving) return null;
    const comparisonId = current.id;
    setChartSaving(true);
    setChartError("");
    setChartNotice("");
    try {
      const payload = JSON.parse(JSON.stringify(displayedChart ?? {})) as ComparisonChart;
      delete payload.view;
      if (payload.series && payload.series.paper.rows.length === 0 && payload.series.run.rows.length === 0) {
        delete payload.series;
      }
      if (payload.images && !payload.images.paper?.page_number && !payload.images.paper?.figure_label && !payload.images.paper?.crop
        && !payload.images.run?.stored_name && !payload.images.paper?.note && !payload.images.run?.note) {
        delete payload.images;
      }
      const saved = await api<Comparison>(`/research/comparisons/${comparisonId}/chart`, {
        method: "PUT",
        body: JSON.stringify(payload),
      });
      if (currentIdRef.current !== comparisonId) return null;
      setCurrent(saved);
      setChartDraft(saved.chart ?? undefined);
      setChartNotice("图表对照已保存。");
      window.dispatchEvent(new Event("research-history-changed"));
      return saved;
    } catch (reason) {
      if (currentIdRef.current === comparisonId) {
        setChartError(reason instanceof Error ? reason.message : "图表对照保存失败");
      }
      return null;
    } finally {
      setChartSaving(false);
    }
  }

  return <div className="mx-auto max-w-6xl space-y-5 pb-12">
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900 sm:text-3xl">实验核验</h1>
        <p className="mt-1.5 text-sm text-slate-500">比对论文报告与本地实验记录，核实条件差异与结果原文。</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {current && <button type="button" onClick={backToSetup} disabled={busy || savingField !== undefined} className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-blue-700 disabled:opacity-40"><FileSearch className="size-4" />新建实验核验</button>}
        <button type="button" onClick={() => { void refreshWorkspace(); }} disabled={busy || loading || !!uploading || savingField !== undefined} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-40"><RefreshCw className="size-4" />刷新</button>
      </div>
    </div>

    {!current && <ResearchTaskNavigation task="comparison" disabled={busy || !!uploading} />}

    {!current && <div className="grid items-stretch gap-4 lg:grid-cols-2">
      <ComparisonSourceStep kind="paper" documents={documents} selectedId={paperId} onSelect={setPaperId} onUpload={uploadSource} uploading={uploading === "paper"} disabled={busy || !!uploading || loading} error={uploadErrors.paper} />
      <ComparisonSourceStep kind="run" documents={documents} selectedId={runId} onSelect={setRunId} onUpload={uploadSource} uploading={uploading === "run"} disabled={busy || !!uploading || loading} error={uploadErrors.run} />
    </div>}

    {!current && <section aria-label="第三步：生成核验结果" className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-2xs sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className="grid size-7 shrink-0 place-items-center rounded-full bg-blue-50 text-xs font-semibold tabular-nums text-blue-700">3</span>
          <h2 className="text-base font-semibold text-slate-900">核验设置</h2>
        </div>
        <span className="text-xs text-slate-500">支持 PDF、DOCX、TXT、MD、CSV · <Link to="/sources" className="font-medium text-blue-700 hover:underline">我的资料</Link></span>
      </div>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <label className="block text-xs font-medium text-slate-700">要核对的指标和实验
          <input value={metric} onChange={(event) => setMetric(event.target.value)} disabled={busy || !!uploading} placeholder="例如 top-1 error" className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 px-3.5 text-sm font-normal text-slate-900 outline-none transition-colors focus:border-blue-400 focus:ring-3 focus:ring-blue-500/10 disabled:bg-slate-50" />
          {metric.trim().length > 120 && <span role="alert" className="mt-1 block text-xs font-normal text-amber-700">当前 {metric.trim().length} 字，最多 120 字。请精简目标描述，系统不会截断输入。</span>}
        </label>
        <label className="block text-xs font-medium text-slate-700">使用的模型
          <select value={providerId} onChange={(event) => { setProviderId(event.target.value); localStorage.setItem(providerStorageKey, event.target.value); }} disabled={busy || !!uploading || loading} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal text-slate-900 outline-none transition-colors focus:border-blue-400 focus:ring-3 focus:ring-blue-500/10 disabled:bg-slate-50">
            <option value="">请选择模型</option>
            {compatible.map((provider) => <option value={provider.id} key={provider.id}>{provider.name} · {provider.model}</option>)}
          </select>
        </label>
      </div>
      <details className="mt-4 rounded-xl border border-slate-200/80 bg-slate-50/50 px-3.5 py-2.5">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-medium text-slate-700 [&::-webkit-details-marker]:hidden">
          <span>目标限定条件（可选：模型 / 表号 / 条件）</span>
          <ChevronDown className="size-4 text-slate-400" />
        </summary>
        <fieldset className="mt-3 grid gap-3 border-t border-slate-200/70 pt-3 sm:grid-cols-3">
          <legend className="sr-only">目标实验信息（可选）</legend>
          <label className="block text-xs font-medium text-slate-600">目标模型
            <input aria-label="目标模型" value={targetModel} maxLength={100} onChange={(event) => setTargetModel(event.target.value)} disabled={busy || !!uploading} placeholder="例如 ResNet-50" className="mt-1.5 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal text-slate-900 outline-none focus:border-blue-400 disabled:bg-slate-50" />
          </label>
          <label className="block text-xs font-medium text-slate-600">表号
            <input aria-label="目标表号" value={targetTable} maxLength={40} onChange={(event) => setTargetTable(event.target.value)} disabled={busy || !!uploading} placeholder="例如 Table 3" className="mt-1.5 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal text-slate-900 outline-none focus:border-blue-400 disabled:bg-slate-50" />
          </label>
          <label className="block text-xs font-medium text-slate-600">限定条件
            <input aria-label="目标限定条件" value={targetQualifier} maxLength={160} onChange={(event) => setTargetQualifier(event.target.value)} disabled={busy || !!uploading} placeholder="例如 10-crop 验证集" className="mt-1.5 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal text-slate-900 outline-none focus:border-blue-400 disabled:bg-slate-50" />
          </label>
        </fieldset>
      </details>
      {targetTable.trim() && !targetModel.trim() && <p role="alert" className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-800">已填写表号但缺少目标模型。请补充目标模型，或在生成后的复核页手动选择目标行。</p>}
      {!compatible.length && !loading && <p className="mt-3 text-sm text-amber-700">当前没有可用的模型预设，请先去<Link to="/settings" className="font-medium underline">模型设置</Link>配置模型。</p>}
      {paperId && runId && paperId === runId && <p role="alert" className="mt-3 text-sm text-amber-700">论文和实验结果必须是两份不同的资料，请重新选择。</p>}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button disabled={!canStart} onClick={() => void createComparison()} className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-blue-700 disabled:opacity-40">
          {busy ? <LoaderCircle className="size-4 animate-spin" /> : <FileSearch className="size-4" />}{busy ? "正在整理实验结果…" : "生成核验结果"}
        </button>
        {creating && <button type="button" onClick={() => createController.current?.abort()} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-50">取消生成</button>}
        <span className="text-xs text-slate-500">选中资料将发送至所选模型整理。</span>
      </div>
    </section>}

    {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs leading-5 text-red-700">{error}</p>}
    {notice && <p role="status" className="rounded-xl border border-blue-200 bg-blue-50 p-3.5 text-xs leading-5 text-blue-800">{notice}</p>}

    {displayed && current && <ComparisonReview comparison={displayed} savedComparison={current}
      hasUnsavedChanges={hasUnsavedChanges}
      onBack={backToSetup}
      onEdit={editField}
      onReview={reviewField}
      reviewError={reviewFeedback?.id === current.id ? reviewFeedback.error : undefined}
      reviewNotice={reviewFeedback?.id === current.id ? reviewFeedback.notice : undefined}
      onConfirm={confirmComparison}
      chart={displayedChart}
      onChartChange={editChart}
      onChartSave={saveChart}
      chartSaving={chartSaving}
      chartDirty={chartDirty}
      chartError={chartError}
      chartNotice={chartNotice}
      busy={busy} savingField={savingField} />}

    {!current && <section aria-label="历史核验" className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-2xs sm:p-6">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-slate-900">已保存的核验记录</h2>
        {history.length > 0 && <span className="text-xs tabular-nums text-slate-500">{history.length} 条记录</span>}
      </div>
      {loading ? <p role="status" className="mt-4 text-xs text-slate-500">正在加载…</p> : !history.length ? <p className="mt-4 text-sm text-slate-500">暂无核验记录。</p> : <div className="mt-4 divide-y divide-slate-100 rounded-xl border border-slate-200/80">
        {history.map((row) => <button key={row.id} disabled={busy || savingField !== undefined || chartSaving} onClick={() => void openComparison(row.id)} className="flex w-full flex-wrap items-center justify-between gap-3 px-4 py-3.5 text-left transition-colors hover:bg-slate-50/80 disabled:opacity-50">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs font-medium tabular-nums text-slate-600">#{row.id}</span>
              <span className="break-words text-sm font-semibold text-slate-900">{row.metric}</span>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
              {(row.target?.model || row.target?.table) && <span className="rounded bg-blue-50 px-1.5 py-0.5 font-medium text-blue-700">{[row.target?.model, row.target?.table].filter(Boolean).join(" · ")}</span>}
              <span className="truncate">论文：{row.paper_name}</span>
              <ArrowRight className="size-3 shrink-0 text-slate-400" />
              <span className="truncate">结果：{row.run_name}</span>
            </div>
          </div>
          <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-medium ${row.status === "confirmed" ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-800"}`}>{row.status === "confirmed" ? "已确认" : "待复核"}</span>
        </button>)}
      </div>}
    </section>}
  </div>;
}
